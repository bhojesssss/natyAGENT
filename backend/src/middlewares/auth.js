import { createHash, timingSafeEqual } from 'node:crypto';
import { AppError } from '../utils/AppError.js';

const digest = (value) => createHash('sha256').update(value, 'utf8').digest();

function extractKey(req) {
  const headerKey = req.get('x-api-key');
  if (headerKey) return headerKey;
  const authorization = req.get('authorization');
  if (authorization?.startsWith('Bearer ')) return authorization.slice('Bearer '.length).trim();
  return undefined;
}

export function requireApiKey(config) {
  const expected = config.internalApiKey ? digest(config.internalApiKey) : null;

  return (req, _res, next) => {
    if (!expected) {
      return next(
        new AppError('API authentication is not configured on this server', {
          status: 503,
          code: 'AUTH_NOT_CONFIGURED',
        }),
      );
    }
    const provided = extractKey(req);
    if (!provided || !timingSafeEqual(digest(provided), expected)) {
      return next(AppError.unauthorized('Invalid or missing API key'));
    }
    return next();
  };
}
