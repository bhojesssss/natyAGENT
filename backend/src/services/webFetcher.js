import { lookup as dnsLookup } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { AppError } from '../utils/AppError.js';

// Fetches pages of third-party business websites. Every hostname is resolved
// through a lookup that rejects private, loopback and other non-public
// addresses at connection time (covers redirects and DNS rebinding).

export const USER_AGENT = 'Mozilla/5.0 (compatible; NATY-LeadAnalyzer/0.1; +https://natynext.com)';
export const ROBOTS_TOKEN = 'naty-leadanalyzer';

const REDIRECT_STATUS = new Set([301, 302, 303, 307, 308]);
const ALLOWED_PORTS = new Set(['', '80', '443']);

const blockList = new net.BlockList();
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]) {
  blockList.addSubnet(address, prefix, 'ipv4');
}
// IPv4-mapped IPv6 (::ffff:a.b.c.d) is handled in isBlockedAddress: a
// ::ffff:0:0/96 rule in net.BlockList would also match every plain IPv4.
for (const [address, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001::', 32],
  ['2001:db8::', 32], ['2002::', 16], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
]) {
  blockList.addSubnet(address, prefix, 'ipv6');
}

function mappedIpv4(address) {
  const lower = address.toLowerCase();
  const dotted = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (dotted) return dotted[1];
  const hex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (!hex) return null;
  const high = parseInt(hex[1], 16);
  const low = parseInt(hex[2], 16);
  return [high >> 8, high & 255, low >> 8, low & 255].join('.');
}

export function isBlockedAddress(address) {
  const family = net.isIP(address);
  if (family === 0) return true;
  if (family === 4) return blockList.check(address, 'ipv4');
  const v4 = mappedIpv4(address);
  if (v4) return blockList.check(v4, 'ipv4');
  return blockList.check(address, 'ipv6');
}

class FetchFailure extends Error {
  constructor(code, message, reason) {
    super(message);
    this.code = code;
    this.reason = reason;
  }
}

function createSafeLookup(allowPrivateNetworks) {
  return (hostname, options, callback) => {
    dnsLookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error);
      if (!allowPrivateNetworks && addresses.some(({ address }) => isBlockedAddress(address))) {
        return callback(new FetchFailure('WEB_BLOCKED_ADDRESS', 'The website resolves to a non-public network address'));
      }
      if (options?.all) return callback(null, addresses);
      return callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

const NETWORK_ERRORS = {
  ENOTFOUND: ['WEB_DNS_NOT_FOUND', 'The domain name does not resolve'],
  EAI_AGAIN: ['WEB_DNS_NOT_FOUND', 'The domain name could not be resolved'],
  ECONNREFUSED: ['WEB_CONNECTION_REFUSED', 'The server refused the connection'],
  ECONNRESET: ['WEB_CONNECTION_RESET', 'The server reset the connection'],
  EHOSTUNREACH: ['WEB_UNREACHABLE', 'The server is unreachable'],
  ENETUNREACH: ['WEB_UNREACHABLE', 'The server is unreachable'],
};

function toFetchError(error) {
  if (error instanceof AppError) return error;
  if (error instanceof FetchFailure) {
    return new AppError(error.message, { status: 422, code: error.code, details: error.reason ? { reason: error.reason } : undefined });
  }
  const code = error?.code ?? '';
  if (NETWORK_ERRORS[code]) {
    const [appCode, message] = NETWORK_ERRORS[code];
    return new AppError(message, { status: 422, code: appCode, details: { reason: code } });
  }
  if (/CERT|SSL|TLS|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code) || /certificate|ssl|tls/i.test(error?.message ?? '')) {
    return new AppError('The website has an invalid or untrusted TLS certificate', {
      status: 422,
      code: 'WEB_TLS_ERROR',
      details: { reason: code || 'TLS_ERROR' },
    });
  }
  return new AppError('The website could not be fetched', {
    status: 422,
    code: 'WEB_FETCH_FAILED',
    details: { reason: code || error?.name || 'UNKNOWN' },
  });
}

function validateUrl(url, { allowAnyPort, allowPrivateNetworks }) {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new AppError('Only http and https URLs can be fetched', { status: 422, code: 'WEB_INVALID_URL' });
  }
  // Node skips the custom lookup for IP literals, so they are checked here.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!allowPrivateNetworks && net.isIP(host) && isBlockedAddress(host)) {
    throw new AppError('The website resolves to a non-public network address', { status: 422, code: 'WEB_BLOCKED_ADDRESS' });
  }
  if (url.username || url.password) {
    throw new AppError('URLs with credentials are not allowed', { status: 422, code: 'WEB_INVALID_URL' });
  }
  if (!allowAnyPort && !ALLOWED_PORTS.has(url.port)) {
    throw new AppError('Only the standard web ports 80 and 443 are allowed', { status: 422, code: 'WEB_INVALID_URL' });
  }
}

function decoderFor(encoding) {
  switch ((encoding ?? '').trim().toLowerCase()) {
    case 'gzip':
    case 'x-gzip':
      return zlib.createGunzip();
    case 'deflate':
      return zlib.createInflate();
    case 'br':
      return zlib.createBrotliDecompress();
    default:
      return null;
  }
}

function charsetOf(contentType, body) {
  const fromHeader = /charset=["']?([\w-]+)/i.exec(contentType ?? '')?.[1];
  if (fromHeader) return fromHeader;
  const head = body.subarray(0, 2048).toString('latin1');
  return /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1] ?? 'utf-8';
}

export function decodeBody(body, contentType) {
  try {
    return new TextDecoder(charsetOf(contentType, body)).decode(body);
  } catch {
    return new TextDecoder('utf-8').decode(body);
  }
}

export function createWebFetcher({
  timeoutMs = 15_000,
  maxBytes = 2_000_000,
  maxRedirects = 5,
  // Test-only switches; production code never enables them.
  allowPrivateNetworks = false,
  allowAnyPort = false,
} = {}) {
  const lookup = createSafeLookup(allowPrivateNetworks);

  function requestOnce(url, { accept, limit, deadline }) {
    return new Promise((resolve, reject) => {
      const started = Date.now();
      const remaining = deadline - started;
      if (remaining <= 0) {
        reject(new AppError('The website did not respond in time', { status: 422, code: 'WEB_TIMEOUT' }));
        return;
      }
      const lib = url.protocol === 'https:' ? https : http;
      let settled = false;
      const finish = (fn, value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fn(value);
      };

      const req = lib.request(
        url,
        {
          method: 'GET',
          lookup,
          headers: {
            'user-agent': USER_AGENT,
            accept,
            'accept-encoding': 'gzip, deflate, br',
            'accept-language': 'id,en;q=0.8',
          },
        },
        (res) => {
          const firstByteMs = Date.now() - started;
          const base = { status: res.statusCode, headers: res.headers, firstByteMs };
          if (REDIRECT_STATUS.has(res.statusCode)) {
            res.resume();
            finish(resolve, { ...base, body: Buffer.alloc(0), truncated: false });
            return;
          }

          const decoder = decoderFor(res.headers['content-encoding']);
          const stream = decoder ? res.pipe(decoder) : res;
          const chunks = [];
          let size = 0;
          let truncated = false;
          stream.on('data', (chunk) => {
            if (truncated) return;
            const room = limit - size;
            if (chunk.length > room) {
              chunks.push(chunk.subarray(0, room));
              size = limit;
              truncated = true;
              res.destroy();
              finish(resolve, { ...base, body: Buffer.concat(chunks), truncated: true });
              return;
            }
            chunks.push(chunk);
            size += chunk.length;
          });
          stream.on('end', () => finish(resolve, { ...base, body: Buffer.concat(chunks), truncated }));
          stream.on('error', (error) => finish(reject, toFetchError(error)));
        },
      );

      const timer = setTimeout(() => {
        req.destroy();
        finish(reject, new AppError('The website did not respond in time', { status: 422, code: 'WEB_TIMEOUT' }));
      }, remaining);
      req.on('error', (error) => finish(reject, toFetchError(error)));
      req.end();
    });
  }

  async function fetchPage(input, { accept = 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.5', limit = maxBytes } = {}) {
    let url;
    try {
      url = new URL(input);
    } catch {
      throw new AppError('The URL is not valid', { status: 422, code: 'WEB_INVALID_URL' });
    }
    const started = Date.now();
    const deadline = started + timeoutMs;
    const redirects = [];

    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      validateUrl(url, { allowAnyPort, allowPrivateNetworks });
      const response = await requestOnce(url, { accept, limit, deadline });
      const location = response.headers.location;
      if (REDIRECT_STATUS.has(response.status) && location) {
        const next = new URL(location, url);
        redirects.push({ from: url.href, to: next.href, status: response.status });
        url = next;
        continue;
      }
      const contentType = response.headers['content-type'] ?? null;
      return {
        requestedUrl: String(input),
        finalUrl: url.href,
        status: response.status,
        headers: response.headers,
        contentType,
        redirects,
        firstByteMs: response.firstByteMs,
        totalMs: Date.now() - started,
        truncated: response.truncated,
        body: response.body,
        text: decodeBody(response.body, contentType),
      };
    }
    throw new AppError(`The website redirected more than ${maxRedirects} times`, {
      status: 422,
      code: 'WEB_TOO_MANY_REDIRECTS',
      details: { redirects },
    });
  }

  return { fetchPage, isConfigured: () => true };
}
