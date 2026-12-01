import { ZodError } from 'zod';
import { AppError } from '../utils/AppError.js';

export function notFoundHandler(req, _res, next) {
  next(AppError.notFound(`Route ${req.method} ${req.originalUrl.split('?')[0]} not found`));
}

export function createErrorHandler(logger) {
  // Express identifies error middleware by its four-argument signature.
  // eslint-disable-next-line no-unused-vars
  return (err, req, res, _next) => {
    const requestId = req.id;

    if (err instanceof ZodError) {
      return res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: err.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
          requestId,
        },
      });
    }

    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({
        error: { code: 'INVALID_JSON', message: 'Request body is not valid JSON', requestId },
      });
    }

    if (err?.type === 'entity.too.large') {
      return res.status(413).json({
        error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request body is too large', requestId },
      });
    }

    if (err instanceof AppError) {
      const logMethod = err.status >= 500 ? 'error' : 'warn';
      logger[logMethod]('Request failed', {
        requestId,
        method: req.method,
        path: req.originalUrl.split('?')[0],
        status: err.status,
        code: err.code,
        error: err.cause ?? err,
      });
      return res.status(err.status).json({
        error: { code: err.code, message: err.message, details: err.details, requestId },
      });
    }

    logger.error('Unhandled error', { requestId, method: req.method, path: req.originalUrl.split('?')[0], error: err });
    return res.status(500).json({
      error: { code: 'INTERNAL_ERROR', message: 'Internal server error', requestId },
    });
  };
}
