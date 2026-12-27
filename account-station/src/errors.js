/** An error that maps directly to a JSON HTTP response. */
export class HttpError extends Error {
  constructor(status, code, message, details = undefined) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export function badRequest(code, message, details = undefined) {
  return new HttpError(400, code, message, details);
}

export function unauthorized(message = 'Authentication required.') {
  return new HttpError(401, 'unauthorized', message);
}

export function forbidden(code, message) {
  return new HttpError(403, code, message);
}

export function notFound(code = 'not_found', message = 'Resource not found.') {
  return new HttpError(404, code, message);
}
