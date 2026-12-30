// Apply the same URL rules to configuration, account URLs and DAV references.
export function parseDavUrl(value: string, base?: URL): URL | null {
  const url = URL.parse(value, base?.href);
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:') || url.username || url.password) {
    return null;
  }
  return url;
}
