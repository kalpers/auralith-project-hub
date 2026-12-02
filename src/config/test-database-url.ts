const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** Refuses any database that is not on loopback or whose name does not end in _test. */
export function assertSafeTestDatabaseUrl(value: string): void {
  const url = new URL(value);

  // Connection options could redirect the connection to another host.
  if (!LOOPBACK_HOSTS.has(url.hostname) || url.search !== "") {
    throw new Error("The test database must be on loopback, without connection options");
  }

  if (!/^\/[a-z0-9_]+_test$/.test(url.pathname)) {
    throw new Error("The test database name must end in _test");
  }
}
