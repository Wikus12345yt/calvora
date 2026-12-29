export class CaldavError extends Error {
  constructor(
    message: string,
    public readonly statusCode: number = 502,
    public readonly code: string = 'CALDAV_ERROR',
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'CaldavError';
  }
}

export class CaldavAuthError extends CaldavError {
  constructor(message = 'Invalid CalDAV credentials or unauthorized access') {
    super(message, 401, 'CALDAV_AUTH_FAILED');
    this.name = 'CaldavAuthError';
  }
}

export class CaldavPreconditionError extends CaldavError {
  constructor(
    public readonly href: string,
    public readonly expectedEtag: string | null,
    message = 'Remote resource changed (HTTP 412 Precondition Failed)',
  ) {
    super(message, 412, 'ETAG_CONFLICT', { href, expectedEtag });
    this.name = 'CaldavPreconditionError';
  }
}

export class CaldavNotFoundError extends CaldavError {
  constructor(public readonly href: string, message = 'CalDAV resource not found') {
    super(message, 404, 'CALDAV_NOT_FOUND', { href });
    this.name = 'CaldavNotFoundError';
  }
}

export class CaldavSyncTokenExpiredError extends CaldavError {
  constructor(message = 'CalDAV sync-token expired or unsupported') {
    super(message, 412, 'SYNC_TOKEN_EXPIRED');
    this.name = 'CaldavSyncTokenExpiredError';
  }
}

export class CaldavNetworkError extends CaldavError {
  constructor(message: string, cause?: unknown) {
    super(message, 502, 'CALDAV_UNREACHABLE', cause ? { cause: String(cause) } : undefined);
    this.name = 'CaldavNetworkError';
  }
}
