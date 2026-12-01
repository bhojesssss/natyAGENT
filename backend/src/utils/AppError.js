export class AppError extends Error {
  constructor(message, { status = 500, code = 'INTERNAL_ERROR', details, cause } = {}) {
    super(message, cause ? { cause } : undefined);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
  }

  static badRequest(message, details) {
    return new AppError(message, { status: 400, code: 'BAD_REQUEST', details });
  }

  static unauthorized(message = 'Authentication required') {
    return new AppError(message, { status: 401, code: 'UNAUTHORIZED' });
  }

  static notFound(message = 'Resource not found') {
    return new AppError(message, { status: 404, code: 'NOT_FOUND' });
  }

  static conflict(message, code = 'CONFLICT', details) {
    return new AppError(message, { status: 409, code, details });
  }

  static notConfigured(service) {
    return new AppError(`${service} is not configured`, {
      status: 503,
      code: 'SERVICE_NOT_CONFIGURED',
      details: { service },
    });
  }
}
