import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import { after, before, describe, it } from 'node:test';
import zlib from 'node:zlib';
import { buildFindings } from '../src/agents/website-analyzer/findings.js';
import { createWebsiteAnalyzer } from '../src/agents/website-analyzer/index.js';
import { extractSignals } from '../src/agents/website-analyzer/signals.js';
import { loadConfig } from '../src/config/env.js';
import { createPageSpeedService, parsePageSpeedResult } from '../src/services/pagespeed.js';
import { createWebFetcher, isBlockedAddress } from '../src/services/webFetcher.js';
import { AppError } from '../src/utils/AppError.js';
import { robotsAllows } from '../src/utils/robots.js';

describe('robotsAllows', () => {
  const token = 'naty-leadanalyzer';
  it('applies the wildcard group and longest match', () => {
    const txt = 'User-agent: *\nDisallow: /admin\nAllow: /admin/public\n';
    assert.equal(robotsAllows(txt, token, '/'), true);
    assert.equal(robotsAllows(txt, token, '/admin/x'), false);
    assert.equal(robotsAllows(txt, token, '/admin/public/page'), true);
  });
  it('blocks the homepage on Disallow: /', () => {
    assert.equal(robotsAllows('User-agent: *\nDisallow: /', token, '/'), false);
  });
  it('prefers a group naming our agent and handles empty or invalid files', () => {
    const txt = 'User-agent: *\nDisallow: /\n\nUser-agent: NATY-LeadAnalyzer\nAllow: /\n';
    assert.equal(robotsAllows(txt, token, '/'), true);
    assert.equal(robotsAllows('User-agent: *\nDisallow:', token, '/'), true);
    assert.equal(robotsAllows('', token, '/'), true);
    assert.equal(robotsAllows('<html>not robots</html>', token, '/'), true);
  });
  it('supports wildcards and end anchors', () => {
    const txt = 'User-agent: *\nDisallow: /*.pdf$\n';
    assert.equal(robotsAllows(txt, token, '/files/a.pdf'), false);
    assert.equal(robotsAllows(txt, token, '/files/a.pdf?x=1'), true);
  });
});

describe('isBlockedAddress', () => {
  for (const address of ['127.0.0.1', '10.1.2.3', '172.20.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', 'fd00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:a9fe:a9fe', 'not-an-ip']) {
    it(`blocks ${address}`, () => assert.equal(isBlockedAddress(address), true));
  }
  for (const address of ['8.8.8.8', '104.16.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
    it(`allows ${address}`, () => assert.equal(isBlockedAddress(address), false));
  }
});

describe('createWebFetcher', () => {
  let server;
  let base;

  before(async () => {
    server = http.createServer((req, res) => {
      const route = req.url;
      if (route === '/page') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
        res.end('<html><title>Héllo</title></html>');
      } else if (route === '/gzip') {
        res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' });
        res.end(zlib.gzipSync('<title>Compressed</title>'));
      } else if (route === '/r1') {
        res.writeHead(302, { location: '/r2' });
        res.end();
      } else if (route === '/r2') {
        res.writeHead(301, { location: `${base}/page` });
        res.end();
      } else if (route === '/loop') {
        res.writeHead(302, { location: '/loop' });
        res.end();
      } else if (route === '/ftp') {
        res.writeHead(302, { location: 'ftp://example.com/x' });
        res.end();
      } else if (route === '/big') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.end('x'.repeat(50_000));
      } else if (route === '/slow') {
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write('<html>');
        setTimeout(() => res.end('</html>'), 1000);
      } else {
        res.writeHead(404);
        res.end('missing');
      }
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => server.close());

  const local = (options = {}) => createWebFetcher({ allowPrivateNetworks: true, allowAnyPort: true, ...options });

  it('blocks private addresses and non-standard ports by default', async () => {
    await assert.rejects(createWebFetcher().fetchPage('http://127.0.0.1/'), { code: 'WEB_BLOCKED_ADDRESS' });
    await assert.rejects(createWebFetcher().fetchPage('http://[::1]/'), { code: 'WEB_BLOCKED_ADDRESS' });
    await assert.rejects(createWebFetcher().fetchPage('http://169.254.169.254/latest/meta-data'), { code: 'WEB_BLOCKED_ADDRESS' });
    await assert.rejects(createWebFetcher().fetchPage('http://localhost/'), { code: 'WEB_BLOCKED_ADDRESS' });
    await assert.rejects(createWebFetcher().fetchPage(`${base}/page`), { code: 'WEB_BLOCKED_ADDRESS' });
    await assert.rejects(createWebFetcher().fetchPage('http://example.com:8080/'), { code: 'WEB_INVALID_URL' });
    await assert.rejects(createWebFetcher().fetchPage('http://user:pass@example.com/'), { code: 'WEB_INVALID_URL' });
    await assert.rejects(createWebFetcher().fetchPage('file:///etc/passwd'), { code: 'WEB_INVALID_URL' });
  });

  it('fetches and decodes a page', async () => {
    const page = await local().fetchPage(`${base}/page`);
    assert.equal(page.status, 200);
    assert.equal(page.text, '<html><title>Héllo</title></html>');
    assert.equal(page.contentType, 'text/html; charset=utf-8');
    assert.ok(page.firstByteMs >= 0);
    assert.deepEqual(page.redirects, []);
  });

  it('decompresses gzip responses', async () => {
    assert.equal((await local().fetchPage(`${base}/gzip`)).text, '<title>Compressed</title>');
  });

  it('follows and records redirects', async () => {
    const page = await local().fetchPage(`${base}/r1`);
    assert.equal(page.finalUrl, `${base}/page`);
    assert.deepEqual(page.redirects.map((r) => r.status), [302, 301]);
  });

  it('stops redirect loops and unsafe redirect targets', async () => {
    await assert.rejects(local({ maxRedirects: 3 }).fetchPage(`${base}/loop`), { code: 'WEB_TOO_MANY_REDIRECTS' });
    await assert.rejects(local().fetchPage(`${base}/ftp`), { code: 'WEB_INVALID_URL' });
  });

  it('truncates large bodies', async () => {
    const page = await local({ maxBytes: 10_000 }).fetchPage(`${base}/big`);
    assert.equal(page.truncated, true);
    assert.equal(page.body.length, 10_000);
  });

  it('enforces an overall deadline for slow responses', async () => {
    await assert.rejects(local({ timeoutMs: 300 }).fetchPage(`${base}/slow`), { code: 'WEB_TIMEOUT' });
  });

  it('reports unresolvable domains', async () => {
    await assert.rejects(createWebFetcher().fetchPage('https://does-not-exist.invalid/'), { code: 'WEB_DNS_NOT_FOUND' });
  });
});

const SAMPLE_HTML = `<!doctype html>
<html lang="id">
<head>
  <meta charset="utf-8">
  <title>Ocean Dental &amp; Care - Klinik Gigi Jakarta</title>
  <meta name="description" content="Klinik gigi keluarga di Jakarta Selatan.">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta property="og:title" content="Ocean Dental">
  <meta name="generator" content="WordPress 6.5">
  <link rel="canonical" href="https://oceandental.co.id/">
  <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"Dentist"},{"@type":"WebSite"}]}</script>
  <script>document.write('<h1>not real</h1><a href="tel:000">x</a>')</script>
</head>
<body>
  <!-- <form>commented out</form> -->
  <h1>Senyum Sehat</h1>
  <a href="tel:+62211234">Call</a>
  <a href="https://wa.me/62811111111">WhatsApp</a>
  <a href="mailto:halo@oceandental.co.id">Email</a>
  <a href="https://www.instagram.com/oceandental">IG</a>
  <img src="a.jpg" alt="Dokter"><img src="b.jpg"><img src="c.jpg">
  <form action="/booking"><input type="email"></form>
  <footer>&copy; 2021 Ocean Dental</footer>
</body>
</html>`;

describe('extractSignals', () => {
  it('extracts measurable page facts and ignores scripts and comments', () => {
    const signals = extractSignals(SAMPLE_HTML);
    assert.equal(signals.title, 'Ocean Dental & Care - Klinik Gigi Jakarta');
    assert.equal(signals.metaDescription, 'Klinik gigi keluarga di Jakarta Selatan.');
    assert.equal(signals.viewport, 'width=device-width, initial-scale=1');
    assert.equal(signals.lang, 'id');
    assert.equal(signals.canonical, 'https://oceandental.co.id/');
    assert.deepEqual(signals.h1, ['Senyum Sehat']);
    assert.deepEqual(signals.links, { total: 4, phone: 1, email: 1, whatsapp: 1 });
    assert.equal(signals.forms, 1);
    assert.equal(signals.socialProfiles.instagram, 'https://www.instagram.com/oceandental');
    assert.deepEqual(signals.images, { total: 3, missingAlt: 2 });
    assert.deepEqual(signals.structuredDataTypes.sort(), ['Dentist', 'WebSite']);
    assert.equal(signals.copyrightYear, 2021);
    assert.equal(signals.platform, 'wordpress');
    assert.equal(signals.openGraph.title, 'Ocean Dental');
  });

  it('handles empty documents', () => {
    const signals = extractSignals('');
    assert.equal(signals.title, null);
    assert.equal(signals.viewport, null);
    assert.equal(signals.wordCount, 0);
    assert.equal(signals.copyrightYear, null);
  });
});

const page = (overrides = {}) => ({
  status: 200,
  finalUrl: 'https://example.co.id/',
  firstByteMs: 300,
  redirects: [],
  truncated: false,
  ...overrides,
});

const ids = (findings) => findings.map((f) => f.id);

describe('buildFindings', () => {
  const base = { robotsAllowed: true, pageSpeedConfigured: false, countryCode: 'ID', currentYear: 2026 };

  it('reports an unreachable site as a high-severity finding with evidence', () => {
    const fetchError = new AppError('The domain name does not resolve', { code: 'WEB_DNS_NOT_FOUND', details: { reason: 'ENOTFOUND' } });
    const [first] = buildFindings({ ...base, fetchError });
    assert.equal(first.id, 'site_unreachable');
    assert.equal(first.severity, 'high');
    assert.match(first.evidence, /ENOTFOUND/);
  });

  it('flags missing basics on a weak page', () => {
    const signals = extractSignals('<html><body><p>Hi</p><footer>© 2018</footer></body></html>');
    const findings = buildFindings({ ...base, page: page({ finalUrl: 'http://example.co.id/', firstByteMs: 2500 }), signals });
    const found = ids(findings);
    for (const id of ['no_https', 'missing_viewport', 'no_contact_path', 'slow_server_response', 'missing_title', 'missing_meta_description', 'outdated_copyright', 'thin_content', 'pagespeed_unavailable']) {
      assert.ok(found.includes(id), `expected ${id} in ${found}`);
    }
    assert.deepEqual([...new Set(findings.map((f) => f.severity))], ['high', 'medium', 'low', 'info'], 'sorted by severity');
  });

  it('keeps a well-built page mostly clean', () => {
    const findings = buildFindings({ ...base, page: page(), signals: extractSignals(SAMPLE_HTML) });
    const found = ids(findings);
    assert.equal(found.includes('missing_viewport'), false);
    assert.equal(found.includes('no_contact_path'), false);
    assert.equal(found.includes('no_whatsapp_link'), false);
    assert.ok(found.includes('outdated_copyright'), '2021 is two or more years old in 2026');
    assert.ok(found.includes('images_missing_alt'));
  });

  it('only expects WhatsApp for Indonesian leads', () => {
    const signals = extractSignals('<a href="tel:+65123">Call</a>');
    assert.ok(ids(buildFindings({ ...base, page: page(), signals })).includes('no_whatsapp_link'));
    assert.equal(ids(buildFindings({ ...base, countryCode: 'SG', page: page(), signals })).includes('no_whatsapp_link'), false);
  });

  it('treats bot blocking as info rather than a broken site', () => {
    const findings = buildFindings({ ...base, page: page({ status: 403 }) });
    assert.deepEqual(ids(findings).filter((id) => id !== 'pagespeed_unavailable'), ['analyzer_blocked']);
  });

  it('turns PageSpeed metrics into findings', () => {
    const pageSpeed = { scores: { performance: 34, accessibility: 60, bestPractices: 80, seo: 70 }, metrics: { lcpMs: 6200, cls: 0.3 } };
    const found = ids(buildFindings({ ...base, page: page(), pageSpeedConfigured: true, pageSpeed }));
    for (const id of ['poor_performance', 'slow_lcp', 'layout_shift', 'low_seo_score', 'low_accessibility_score']) assert.ok(found.includes(id), id);
  });

  it('records robots.txt refusals', () => {
    assert.ok(ids(buildFindings({ ...base, robotsAllowed: false })).includes('robots_disallowed'));
  });
});

const PSI_SAMPLE = {
  id: 'https://example.co.id/',
  loadingExperience: { overall_category: 'SLOW' },
  lighthouseResult: {
    finalUrl: 'https://example.co.id/',
    lighthouseVersion: '12.0.0',
    fetchTime: '2026-11-21T00:00:00.000Z',
    categories: { performance: { score: 0.42 }, accessibility: { score: 0.9 }, 'best-practices': { score: null }, seo: { score: 0.83 } },
    audits: {
      'first-contentful-paint': { numericValue: 2100.4 },
      'largest-contentful-paint': { numericValue: 5300.7 },
      'total-blocking-time': { numericValue: 410 },
      'cumulative-layout-shift': { numericValue: 0.12 },
      'speed-index': { numericValue: 4800 },
    },
  },
};

describe('PageSpeed service', () => {
  it('parses scores and metrics', () => {
    const result = parsePageSpeedResult(PSI_SAMPLE, 'mobile');
    assert.deepEqual(result.scores, { performance: 42, accessibility: 90, bestPractices: null, seo: 83 });
    assert.deepEqual(result.metrics, { fcpMs: 2100, lcpMs: 5301, tbtMs: 410, cls: 0.12, speedIndexMs: 4800 });
    assert.equal(result.fieldCategory, 'SLOW');
  });

  it('rejects Lighthouse runtime errors', () => {
    const data = { lighthouseResult: { runtimeError: { code: 'FAILED_DOCUMENT_REQUEST', message: 'x' } } };
    assert.throws(() => parsePageSpeedResult(data, 'mobile'), { code: 'PAGESPEED_RUNTIME_ERROR' });
  });

  it('sends the key in a header, never in the URL', async () => {
    const calls = [];
    const fetch = async (url, init) => {
      calls.push({ url: String(url), headers: init.headers });
      return new Response(JSON.stringify(PSI_SAMPLE), { status: 200 });
    };
    const service = createPageSpeedService(loadConfig({ PAGESPEED_API_KEY: 'psi-test-key' }), { fetch });
    const result = await service.run('https://example.co.id/');
    assert.equal(result.scores.performance, 42);
    const url = new URL(calls[0].url);
    assert.equal(url.origin + url.pathname, 'https://www.googleapis.com/pagespeedonline/v5/runPagespeed');
    assert.equal(url.searchParams.get('strategy'), 'MOBILE');
    assert.deepEqual(url.searchParams.getAll('category'), ['PERFORMANCE', 'ACCESSIBILITY', 'BEST_PRACTICES', 'SEO']);
    assert.equal(calls[0].url.includes('psi-test-key'), false);
    assert.equal(calls[0].headers['x-goog-api-key'], 'psi-test-key');
  });

  it('maps API errors', async () => {
    const config = loadConfig({ PAGESPEED_API_KEY: 'psi-test-key' });
    const cases = [
      [429, 'PAGESPEED_QUOTA_EXCEEDED'],
      [403, 'PAGESPEED_AUTH_FAILED'],
      [400, 'PAGESPEED_URL_ERROR'],
      [500, 'PAGESPEED_API_ERROR'],
    ];
    for (const [status, code] of cases) {
      const fetch = async () =>
        new Response(JSON.stringify({ error: { code: status, message: `Quota exceeded for quota metric 'Queries'`, status: 'X' } }), { status });
      await assert.rejects(createPageSpeedService(config, { fetch }).run('https://example.co.id/'), (error) => {
        assert.equal(error.code, code);
        assert.match(error.details.reason, /Quota exceeded/);
        return true;
      });
    }
    await assert.rejects(createPageSpeedService(loadConfig({})).run('https://x.co'), { code: 'SERVICE_NOT_CONFIGURED' });
  });
});

function fakeAudits() {
  const rows = [];
  return {
    rows,
    async create(row) {
      const created = { id: randomUUID(), ...row };
      rows.push(created);
      return created;
    },
  };
}

function fakeFetcher(routes) {
  const calls = [];
  return {
    calls,
    async fetchPage(url) {
      calls.push(url);
      const route = routes[url];
      if (route instanceof Error) throw route;
      if (!route) throw new AppError('not found', { code: 'WEB_FETCH_FAILED' });
      return { requestedUrl: url, finalUrl: url, redirects: [], firstByteMs: 200, totalMs: 300, truncated: false, contentType: 'text/html', ...route };
    },
  };
}

const noPageSpeed = { isConfigured: () => false };

describe('createWebsiteAnalyzer', () => {
  const lead = { id: randomUUID(), website_url: 'https://example.co.id', country_code: 'ID' };

  it('skips leads without a website', async () => {
    const audits = fakeAudits();
    const result = await createWebsiteAnalyzer({ fetcher: fakeFetcher({}), pageSpeed: noPageSpeed, audits }).analyze({ lead: { ...lead, website_url: null } });
    assert.equal(result.output.status, 'no_website');
    assert.equal(audits.rows.length, 0);
  });

  it('audits a reachable site and stores evidence', async () => {
    const fetcher = fakeFetcher({
      'https://example.co.id/robots.txt': { status: 404, text: '' },
      'https://example.co.id': { status: 200, text: SAMPLE_HTML, finalUrl: 'https://example.co.id/' },
    });
    const audits = fakeAudits();
    const runId = randomUUID();
    const { output, audit } = await createWebsiteAnalyzer({ fetcher, pageSpeed: noPageSpeed, audits, now: () => new Date('2026-11-21T00:00:00Z') }).analyze({ lead, runId });

    assert.equal(output.status, 'audited');
    assert.equal(audit.lead_id, lead.id);
    assert.equal(audit.agent_run_id, runId);
    assert.equal(audit.is_reachable, true);
    assert.equal(audit.http_status, 200);
    assert.equal(audit.uses_https, true);
    assert.equal(audit.response_time_ms, 200);
    assert.equal(audit.performance_score, null);
    assert.equal(audit.raw_result.signals.title, 'Ocean Dental & Care - Klinik Gigi Jakarta');
    assert.equal(audit.raw_result.robots_allowed, true);
    assert.ok(audit.findings.every((f) => f.evidence));
    assert.deepEqual(output.pagespeed, { skipped: 'NOT_CONFIGURED' });
  });

  it('respects robots.txt and records unreachable sites', async () => {
    const blocked = fakeFetcher({ 'https://example.co.id/robots.txt': { status: 200, text: 'User-agent: *\nDisallow: /' } });
    const audits = fakeAudits();
    await createWebsiteAnalyzer({ fetcher: blocked, pageSpeed: noPageSpeed, audits }).analyze({ lead });
    assert.deepEqual(blocked.calls, ['https://example.co.id/robots.txt'], 'homepage not fetched');
    assert.equal(audits.rows[0].is_reachable, null);
    assert.ok(audits.rows[0].findings.some((f) => f.id === 'robots_disallowed'));

    const down = fakeFetcher({
      'https://example.co.id': new AppError('The domain name does not resolve', { code: 'WEB_DNS_NOT_FOUND', details: { reason: 'ENOTFOUND' } }),
    });
    const pageSpeedCalls = [];
    const pageSpeed = { isConfigured: () => true, run: async (url) => pageSpeedCalls.push(url) };
    await createWebsiteAnalyzer({ fetcher: down, pageSpeed, audits }).analyze({ lead });
    const audit = audits.rows[1];
    assert.equal(audit.is_reachable, false);
    assert.equal(audit.error, 'WEB_DNS_NOT_FOUND');
    assert.equal(audit.findings[0].id, 'site_unreachable');
    assert.equal(pageSpeedCalls.length, 0, 'no PageSpeed run for a domain that does not resolve');
  });

  it('stores PageSpeed scores and tolerates PageSpeed failures', async () => {
    const fetcher = fakeFetcher({ 'https://example.co.id': { status: 200, text: SAMPLE_HTML } });
    const audits = fakeAudits();
    const ok = { isConfigured: () => true, run: async () => parsePageSpeedResult(PSI_SAMPLE, 'mobile') };
    const { output } = await createWebsiteAnalyzer({ fetcher, pageSpeed: ok, audits }).analyze({ lead });
    assert.equal(audits.rows[0].performance_score, 42);
    assert.equal(audits.rows[0].seo_score, 83);
    assert.equal(audits.rows[0].raw_result.pagespeed.metrics.lcpMs, 5301);
    assert.equal(output.pagespeed.performance, 42);

    const failing = {
      isConfigured: () => true,
      run: async () => {
        throw new AppError('quota', { code: 'PAGESPEED_QUOTA_EXCEEDED', details: { reason: 'Queries per day' } });
      },
    };
    const result = await createWebsiteAnalyzer({ fetcher, pageSpeed: failing, audits }).analyze({ lead });
    assert.equal(result.output.pagespeed.skipped, 'PAGESPEED_QUOTA_EXCEEDED');
    assert.ok(audits.rows[1].findings.some((f) => f.id === 'pagespeed_unavailable' && /Queries per day/.test(f.evidence)));
  });
});
