export interface CaldavCredentials {
  serverUrl: string;
  username: string;
  password: string;
}

export interface CaldavDiscoveryResult {
  principalUrl: string;
  calendarHomeUrl: string;
}

export interface RemoteCalendar {
  href: string;
  displayName: string;
  description: string | null;
  color: string;
  timezone: string | null;
  supportsVevent: boolean;
  supportsVtodo: boolean;
  readOnly: boolean;
  ctag: string | null;
  syncToken: string | null;
}

export interface RemoteObjectRef {
  href: string;
  etag: string | null;
}

export interface RemoteObjectData {
  href: string;
  etag: string | null;
  rawIcs: string;
}

export interface SyncCollectionResult {
  syncToken: string | null;
  changed: RemoteObjectRef[];
  deletedHrefs: string[];
}

export interface PutObjectResult {
  href: string;
  etag: string | null;
  /** The ETag was read after the write and may belong to a newer version. */
  etagUncertain?: boolean;
}

export type FetchLike = typeof fetch;
