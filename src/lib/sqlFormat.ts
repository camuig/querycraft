// Lightweight SQL formatter (Reformat Code, Cmd+Alt+L / Ctrl+Alt+L).
// Tokenizes SQL while preserving literals and comments, uppercases keywords,
// and indents major clauses across dialects without external dependencies.

import type { DbKind } from "../api/types";
import { dialectFor } from "./dialect";

type TokenKind = "word" | "literal" | "comment" | "symbol" | "ws";

interface Token {
  kind: TokenKind;
  text: string;
}

const UPPERCASE_WORDS = new Set([
  "SELECT",
  "DISTINCT",
  "FROM",
  "WHERE",
  "JOIN",
  "INNER",
  "LEFT",
  "RIGHT",
  "FULL",
  "OUTER",
  "CROSS",
  "ON",
  "USING",
  "GROUP",
  "BY",
  "HAVING",
  "ORDER",
  "ASC",
  "DESC",
  "LIMIT",
  "OFFSET",
  "FETCH",
  "NEXT",
  "ROWS",
  "ONLY",
  "UNION",
  "ALL",
  "EXCEPT",
  "INTERSECT",
  "INSERT",
  "INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE",
  "CREATE",
  "ALTER",
  "DROP",
  "TRUNCATE",
  "TABLE",
  "VIEW",
  "INDEX",
  "IF",
  "EXISTS",
  "NOT",
  "NULL",
  "IS",
  "IN",
  "LIKE",
  "ILIKE",
  "BETWEEN",
  "AND",
  "OR",
  "AS",
  "CASE",
  "WHEN",
  "THEN",
  "ELSE",
  "END",
  "WITH",
  "RETURNING",
  "BEGIN",
  "COMMIT",
  "ROLLBACK",
  "TRUE",
  "FALSE",
]);

const MAJOR_CLAUSES = new Set([
  "SELECT",
  "FROM",
  "WHERE",
  "JOIN",
  "INNER JOIN",
  "LEFT JOIN",
  "RIGHT JOIN",
  "FULL JOIN",
  "LEFT OUTER JOIN",
  "RIGHT OUTER JOIN",
  "FULL OUTER JOIN",
  "CROSS JOIN",
  "ON",
  "GROUP BY",
  "HAVING",
  "ORDER BY",
  "LIMIT",
  "OFFSET",
  "UNION",
  "UNION ALL",
  "INSERT INTO",
  "VALUES",
  "UPDATE",
  "SET",
  "DELETE FROM",
  "RETURNING",
  "WITH",
]);

const MULTI_WORD_CLAUSES: string[][] = [
  ["LEFT", "OUTER", "JOIN"],
  ["RIGHT", "OUTER", "JOIN"],
  ["FULL", "OUTER", "JOIN"],
  ["INNER", "JOIN"],
  ["LEFT", "JOIN"],
  ["RIGHT", "JOIN"],
  ["FULL", "JOIN"],
  ["CROSS", "JOIN"],
  ["GROUP", "BY"],
  ["ORDER", "BY"],
  ["UNION", "ALL"],
  ["INSERT", "INTO"],
  ["DELETE", "FROM"],
];

function tokenize(sql: string, kind: DbKind): Token[] {
  const tokens: Token[] = [];
  const backslash = dialectFor(kind).backslashEscapes;
  const dollarQuoting = kind === "postgres";
  const brackets = kind === "mssql";
  const hashComments = kind === "mysql" || kind === "mariadb" || kind === "clickhouse";
  const n = sql.length;
  let i = 0;

  while (i < n) {
    const c = sql[i];

    if (/\s/.test(c)) {
      let j = i + 1;
      while (j < n && /\s/.test(sql[j])) j++;
      tokens.push({ kind: "ws", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (c === "-" && sql[i + 1] === "-") {
      let j = i + 2;
      while (j < n && sql[j] !== "\n") j++;
      tokens.push({ kind: "comment", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (c === "#" && hashComments) {
      let j = i + 1;
      while (j < n && sql[j] !== "\n") j++;
      tokens.push({ kind: "comment", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (c === "/" && sql[i + 1] === "*") {
      const end = sql.indexOf("*/", i + 2);
      const j = end === -1 ? n : end + 2;
      tokens.push({ kind: "comment", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (c === "'" || c === '"' || c === "`") {
      const q = c;
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "\\" && backslash && j + 1 < n) {
          j += 2;
          continue;
        }
        if (sql[j] === q) {
          if (sql[j + 1] === q) {
            j += 2;
            continue;
          }
          j++;
          break;
        }
        j++;
      }
      tokens.push({ kind: "literal", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (c === "[" && brackets) {
      let j = i + 1;
      while (j < n) {
        if (sql[j] === "]" && sql[j + 1] === "]") {
          j += 2;
          continue;
        }
        if (sql[j] === "]") {
          j++;
          break;
        }
        j++;
      }
      tokens.push({ kind: "literal", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (c === "$" && dollarQuoting) {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(sql.slice(i, i + 64));
      if (m) {
        const tag = m[0];
        const end = sql.indexOf(tag, i + tag.length);
        const j = end === -1 ? n : end + tag.length;
        tokens.push({ kind: "literal", text: sql.slice(i, j) });
        i = j;
        continue;
      }
    }

    if (/[A-Za-z_]/.test(c)) {
      let j = i + 1;
      while (j < n && /[A-Za-z0-9_$]/.test(sql[j])) j++;
      tokens.push({ kind: "word", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if (/[0-9]/.test(c)) {
      let j = i + 1;
      while (j < n && /[0-9._eExXa-fA-F]/.test(sql[j])) j++;
      tokens.push({ kind: "literal", text: sql.slice(i, j) });
      i = j;
      continue;
    }

    if ((c === "<" && (sql[i + 1] === "=" || sql[i + 1] === ">")) || (c === ">" && sql[i + 1] === "=")) {
      tokens.push({ kind: "symbol", text: sql.slice(i, i + 2) });
      i += 2;
      continue;
    }
    if ((c === "!" && sql[i + 1] === "=") || (c === ":" && sql[i + 1] === ":") || (c === "|" && sql[i + 1] === "|")) {
      tokens.push({ kind: "symbol", text: sql.slice(i, i + 2) });
      i += 2;
      continue;
    }

    tokens.push({ kind: "symbol", text: c });
    i++;
  }

  return tokens;
}

function isSpaceBefore(prev: Token | undefined, cur: Token): boolean {
  if (!prev) return false;
  if (prev.kind === "symbol" && (prev.text === "(" || prev.text === "." || prev.text === "::")) return false;
  if (
    cur.kind === "symbol" &&
    (cur.text === "," || cur.text === ";" || cur.text === ")" || cur.text === "." || cur.text === "::")
  ) {
    return false;
  }
  if (
    cur.kind === "symbol" &&
    cur.text === "(" &&
    prev.kind === "word" &&
    !UPPERCASE_WORDS.has(prev.text.toUpperCase())
  ) {
    return false;
  }
  return true;
}

/** Formats SQL or Redis script text for readability. Redis commands are left as-is (trimmed per line). */
export function formatSql(sql: string, kind: DbKind): string {
  if (!sql.trim()) return sql;
  if (dialectFor(kind).queryLanguage === "redis") {
    return sql
      .split("\n")
      .map((l) => l.trim())
      .join("\n")
      .trim();
  }

  const raw = tokenize(sql, kind).filter((t) => t.kind !== "ws");
  if (raw.length === 0) return "";

  const tokens: Token[] = [];
  for (let i = 0; i < raw.length; i++) {
    const t = raw[i];
    if (t.kind === "word") {
      let matchedMulti = false;
      for (const phrase of MULTI_WORD_CLAUSES) {
        if (
          i + phrase.length <= raw.length &&
          phrase.every((w, k) => raw[i + k].kind === "word" && raw[i + k].text.toUpperCase() === w)
        ) {
          tokens.push({ kind: "word", text: phrase.join(" ") });
          i += phrase.length - 1;
          matchedMulti = true;
          break;
        }
      }
      if (matchedMulti) continue;
      const upper = t.text.toUpperCase();
      tokens.push({ kind: "word", text: UPPERCASE_WORDS.has(upper) ? upper : t.text });
    } else {
      tokens.push(t);
    }
  }

  const lines: string[] = [];
  let current = "";
  let parenDepth = 0;
  let lastToken: Token | undefined;

  const pushLine = (indentLevel = parenDepth) => {
    if (current.trim().length > 0) lines.push(current.trimEnd());
    current = "  ".repeat(Math.max(0, indentLevel));
    lastToken = undefined;
  };

  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    const upper = t.kind === "word" ? t.text.toUpperCase() : "";

    if (t.kind === "comment") {
      if (lastToken && current.trim().length > 0) current += " ";
      current += t.text;
      if (t.text.startsWith("--") || t.text.startsWith("#")) {
        pushLine(parenDepth);
      } else {
        lastToken = t;
      }
      continue;
    }

    if (t.kind === "symbol" && t.text === ";") {
      current += ";";
      pushLine(0);
      if (i + 1 < tokens.length) lines.push("");
      parenDepth = 0;
      continue;
    }

    if (t.kind === "symbol" && t.text === "(") {
      if (isSpaceBefore(lastToken, t) && current.trim().length > 0) current += " ";
      current += "(";
      parenDepth += 1;
      lastToken = t;
      continue;
    }

    if (t.kind === "symbol" && t.text === ")") {
      parenDepth = Math.max(0, parenDepth - 1);
      current += ")";
      lastToken = t;
      continue;
    }

    if (t.kind === "word" && MAJOR_CLAUSES.has(upper) && current.trim().length > 0) {
      pushLine(parenDepth);
      current += t.text;
      lastToken = t;
      continue;
    }

    if (t.kind === "word" && (upper === "AND" || upper === "OR") && current.trim().length > 0) {
      pushLine(parenDepth + 1);
      current += t.text;
      lastToken = t;
      continue;
    }

    if (t.kind === "symbol" && t.text === "," && parenDepth === 0 && current.trim().length > 0) {
      current += ",";
      pushLine(parenDepth + 1);
      continue;
    }

    if (isSpaceBefore(lastToken, t) && current.trim().length > 0) {
      current += " ";
    }
    current += t.text;
    lastToken = t;
  }

  if (current.trim().length > 0) lines.push(current.trimEnd());
  return lines.join("\n").trim();
}
