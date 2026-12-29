export class AppError extends Error {
  constructor(
    public readonly statusCode: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export class UnauthorizedError extends AppError {
  constructor(message = 'Authentication required') {
    super(401, 'UNAUTHORIZED', message);
    this.name = 'UnauthorizedError';
  }
}

export class NotFoundError extends AppError {
  constructor(message = 'Resource not found') {
    super(404, 'NOT_FOUND', message);
    this.name = 'NotFoundError';
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: unknown) {
    super(400, 'VALIDATION_ERROR', message, details);
    this.name = 'ValidationError';
  }
}

export class EtagConflictError extends AppError {
  constructor(details: {
    objectId: string;
    uid: string;
    expectedEtag: string | null;
    remoteEtag: string | null;
    remoteSummary?: string | null;
  }) {
    super(
      409,
      'ETAG_CONFLICT',
      'The remote CalDAV object was modified on another client since your last sync.',
      details,
    );
    this.name = 'EtagConflictError';
  }
}

export class BadGatewayError extends AppError {
  constructor(message: string, details?: unknown) {
    super(502, 'CALDAV_UPSTREAM_ERROR', message, details);
    this.name = 'BadGatewayError';
  }
}
