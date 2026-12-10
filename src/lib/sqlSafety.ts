// Query safety checks: detects write statements for Read-Only connections
// and flags dangerous destructive queries (DROP, TRUNCATE, DELETE/UPDATE without WHERE).

import type { DbKind } from "../api/types";
import { splitCommands } from "./commandSplit";
import { dialectFor } from "./dialect";
import { splitOptionsFor, splitStatements } from "./sqlSplit";

const SQL_WRITE_VERBS = new Set([
  "INSERT",
  "UPDATE",
  "DELETE",
  "REPLACE",
  "MERGE",
  "UPSERT",
  "DROP",
  "TRUNCATE",
  "ALTER",
  "CREATE",
  "RENAME",
  "GRANT",
  "REVOKE",
  "LOCK",
  "UNLOCK",
  "CALL",
  "EXEC",
  "EXECUTE",
  "VACUUM",
  "REINDEX",
  "COPY",
  "LOAD",
]);

const REDIS_WRITE_CMDS = new Set([
  "SET",
  "MSET",
  "MSETNX",
  "SETNX",
  "SETEX",
  "PSETEX",
  "APPEND",
  "INCR",
  "INCRBY",
  "INCRBYFLOAT",
  "DECR",
  "DECRBY",
  "DEL",
  "UNLINK",
  "EXPIRE",
  "PEXPIRE",
  "EXPIREAT",
  "PERSIST",
  "RENAME",
  "RENAMENX",
  "HSET",
  "HMSET",
  "HSETNX",
  "HDEL",
  "HINCRBY",
  "HINCRBYFLOAT",
  "LPUSH",
  "RPUSH",
  "LPOP",
  "RPOP",
  "LSET",
  "LREM",
  "LTRIM",
  "LINSERT",
  "SADD",
  "SREM",
  "SPOP",
  "ZADD",
  "ZREM",
  "ZINCRBY",
  "ZPOPMIN",
  "ZPOPMAX",
  "XADD",
  "XDEL",
  "XTRIM",
  "FLUSHDB",
  "FLUSHALL",
  "SWAPDB",
  "RESTORE",
  "MOVE",
]);

function stripLeadingComments(sql: string, hashComments: boolean): string {
  let s = sql.trimStart();
  while (s.length > 0) {
    if (s.startsWith("--")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1).trimStart();
      continue;
    }
    if (hashComments && s.startsWith("#")) {
      const nl = s.indexOf("\n");
      s = nl === -1 ? "" : s.slice(nl + 1).trimStart();
      continue;
    }
    if (s.startsWith("/*")) {
      const end = s.indexOf("*/");
      s = end === -1 ? "" : s.slice(end + 2).trimStart();
      continue;
    }
    break;
  }
  return s;
}

function stripStringsAndComments(sql: string, kind: DbKind): string {
  const backslash = dialectFor(kind).backslashEscapes;
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    if (c === "-" && sql[i + 1] === "-") {
      const nl = sql.indexOf("\n", i + 2);
      i = nl === -1 ? n : nl + 1;
      out += " ";
      continue;
    }
    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      i = end === -1 ? n : end + 2;
      out += " ";
      continue;
    }
    if (c === "'" || c === '"' || c === "`") {
      const q = c;
      i++;
      while (i < n) {
        if (sql[i] === "\\" && backslash && i + 1 < n) {
          i += 2;
          continue;
        }
        if (sql[i] === q) {
          if (sql[i + 1] === q) {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += " ";
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

function firstKeyword(stmt: string, kind: DbKind): string {
  const hashComments = kind === "mysql" || kind === "mariadb" || kind === "clickhouse";
  const body = stripLeadingComments(stmt, hashComments);
  const m = /^[A-Za-z_][A-Za-z0-9_]*/.exec(body);
  return m ? m[0].toUpperCase() : "";
}

/** Whether `sql` contains any mutating/DDL statement that should be blocked on a read-only connection. */
export function isWriteSql(sql: string, kind: DbKind): boolean {
  if (dialectFor(kind).queryLanguage === "redis") {
    return splitCommands(sql).some((cmd) => {
      const word = /^\s*(\S+)/.exec(cmd.sql)?.[1]?.toUpperCase() ?? "";
      return REDIS_WRITE_CMDS.has(word);
    });
  }

  for (const stmt of splitStatements(sql, splitOptionsFor(kind))) {
    const kw = firstKeyword(stmt.sql, kind);
    if (SQL_WRITE_VERBS.has(kw)) return true;
    if (kw === "WITH") {
      const scrubbed = stripStringsAndComments(stmt.sql, kind);
      if (/\b(INSERT|UPDATE|DELETE|MERGE)\b/i.test(scrubbed)) return true;
    }
  }
  return false;
}

/**
 * Returns a human-readable warning reason if `sql` contains a high-risk statement
 * (DROP, TRUNCATE, DELETE/UPDATE without WHERE, FLUSHDB/FLUSHALL), or null otherwise.
 */
export function dangerousSqlReason(sql: string, kind: DbKind): string | null {
  if (dialectFor(kind).queryLanguage === "redis") {
    for (const cmd of splitCommands(sql)) {
      const word = /^\s*(\S+)/.exec(cmd.sql)?.[1]?.toUpperCase() ?? "";
      if (word === "FLUSHDB" || word === "FLUSHALL") {
        return `This will run ${word} and wipe keys on the server.`;
      }
    }
    return null;
  }

  for (const stmt of splitStatements(sql, splitOptionsFor(kind))) {
    const kw = firstKeyword(stmt.sql, kind);
    if (kw === "DROP") return "This script contains a DROP statement.";
    if (kw === "TRUNCATE") return "This script contains a TRUNCATE statement.";
    if (kw === "DELETE" || kw === "UPDATE") {
      const scrubbed = stripStringsAndComments(stmt.sql, kind);
      if (!/\bWHERE\b/i.test(scrubbed)) {
        return `This ${kw} statement has no WHERE clause and will affect every row.`;
      }
    }
  }
  return null;
}
