// Parses database connection URLs / DSNs into ConnectionDialog form overrides.

import type { DbKind } from "../api/types";
import { dialectFor } from "./dialect";

export interface ParsedConnectionUrl {
  kind: DbKind;
  host?: string;
  port?: string;
  user?: string;
  password?: string;
  database?: string;
  path?: string;
  ssl?: boolean;
  sslVerify?: boolean;
  name?: string;
}

const SCHEME_TO_KIND: Record<string, { kind: DbKind; ssl?: boolean }> = {
  mysql: { kind: "mysql" },
  mariadb: { kind: "mariadb" },
  postgres: { kind: "postgres" },
  postgresql: { kind: "postgres" },
  clickhouse: { kind: "clickhouse" },
  clickhouses: { kind: "clickhouse", ssl: true },
  redis: { kind: "redis" },
  rediss: { kind: "redis", ssl: true },
  valkey: { kind: "valkey" },
  valkeys: { kind: "valkey", ssl: true },
  mssql: { kind: "mssql" },
  sqlserver: { kind: "mssql" },
  sqlite: { kind: "sqlite" },
};

/** Parses `scheme://[user[:password]@]host[:port][/database][?params]` or `sqlite:///path/to.db`. */
export function parseConnectionUrl(
  raw: string,
): { ok: true; value: ParsedConnectionUrl } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (!trimmed) return { ok: false, error: "Enter a connection URL" };

  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(trimmed);
  if (!schemeMatch) return { ok: false, error: "URL must start with a scheme like postgres:// or mysql://" };
  const scheme = schemeMatch[1].toLowerCase();
  const mapping = SCHEME_TO_KIND[scheme];
  if (!mapping) return { ok: false, error: `Unsupported scheme: ${scheme}://` };

  const { kind } = mapping;
  if (kind === "sqlite") {
    const rest = trimmed.slice(schemeMatch[0].length);
    const filePath = decodeURIComponent(rest.split("?")[0] ?? "");
    if (!filePath) return { ok: false, error: "SQLite URL must include a file path (e.g. sqlite:///path/to.db)" };
    const name = filePath.split(/[/\\]/).pop() || "SQLite";
    return { ok: true, value: { kind, path: filePath, name } };
  }

  let url: URL;
  try {
    // Replace custom schemes with http:// so WHATWG URL parses user/pass/host/port/path/query consistently.
    url = new URL(`http://${trimmed.slice(schemeMatch[0].length)}`);
  } catch {
    return { ok: false, error: "Invalid connection URL" };
  }

  const host = url.hostname;
  if (!host) return { ok: false, error: "URL must include a host" };

  const dialect = dialectFor(kind);
  const port = url.port || String(dialect.defaultPort);
  const user = url.username ? decodeURIComponent(url.username) : dialect.defaultUser;
  const password = url.password ? decodeURIComponent(url.password) : undefined;
  const rawDb = decodeURIComponent(url.pathname.replace(/^\/+/, ""));
  const database = rawDb || dialect.defaultDatabase;

  let ssl = mapping.ssl;
  let sslVerify: boolean | undefined;
  const sslMode = (url.searchParams.get("sslmode") ?? url.searchParams.get("ssl-mode") ?? "").toLowerCase();
  const sslParam = (url.searchParams.get("ssl") ?? url.searchParams.get("tls") ?? "").toLowerCase();
  if (sslMode === "disable") ssl = false;
  else if (sslMode === "require" || sslMode === "prefer") {
    ssl = true;
    sslVerify = false;
  } else if (sslMode === "verify-ca" || sslMode === "verify-full") {
    ssl = true;
    sslVerify = true;
  } else if (sslParam === "true" || sslParam === "1") {
    ssl = true;
  } else if (sslParam === "false" || sslParam === "0") {
    ssl = false;
  }

  return {
    ok: true,
    value: {
      kind,
      host,
      port,
      user,
      password,
      database,
      ssl,
      sslVerify,
      name: database ? `${host}/${database}` : host,
    },
  };
}
