// A strict loopback allowlist prevents maintenance scripts from reaching AWS.
export function assertLocalEndpoint(value: string): string {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw new Error('DynamoDB Local requires an HTTP loopback endpoint without credentials or a path');
  }
  return url.href;
}
