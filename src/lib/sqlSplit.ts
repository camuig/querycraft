// Splits SQL text into individual statements, accounting for string literals,
// comments, the DELIMITER directive (like the mysql CLI / DataGrip) and,
// for PostgreSQL, dollar-quoted strings ($$ ... $$, $tag$ ... $tag$).

import type { DbKind } from "../api/types";

export interface Statement {
  /** Statement text, trimmed at both ends. */
  sql: string;
  /** Character offset of the start in the source string (before trim). */
  from: number;
  /** Character offset of the end (exclusive), in the source string (before trim). */
  to: number;
}

type ScanState = "normal" | "squote" | "dquote" | "backtick" | "bracket" | "linecomment" | "blockcomment" | "dollar";

export interface SplitOptions {
  /** Treat `$tag$ ... $tag$` as string literals (PostgreSQL). Off for MySQL, where `$` is an identifier character. */
  dollarQuoting?: boolean;
  /** Treat `#` as a line comment (MySQL, MariaDB, ClickHouse). */
  hashComments?: boolean;
  /** Treat `\` as an escape inside quoted literals (MySQL, MariaDB, ClickHouse). */
  backslashEscapes?: boolean;
  /** Treat `[...]` as quoted identifiers (SQL Server). */
  bracketIdentifiers?: boolean;
}

/** Dialect-specific split options for an engine. */
export function splitOptionsFor(kind: DbKind): SplitOptions {
  switch (kind) {
    case "mysql":
    case "mariadb":
    case "clickhouse":
      return { dollarQuoting: false, hashComments: true, backslashEscapes: true, bracketIdentifiers: false };
    case "postgres":
      return { dollarQuoting: true, hashComments: false, backslashEscapes: false, bracketIdentifiers: false };
    case "mssql":
      return { dollarQuoting: false, hashComments: false, backslashEscapes: false, bracketIdentifiers: true };
    default:
      return { dollarQuoting: false, hashComments: false, backslashEscapes: false, bracketIdentifiers: false };
  }
}

const DELIMITER_RE = /^DELIMITER[ \t]+(\S+)/i;
/** A dollar-quote tag at the current position: `$$` or `$identifier$`. */
const DOLLAR_TAG_RE = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/;

function isWhitespaceChar(c: string): boolean {
  return c === " " || c === "\t" || c === "\r";
}

function isPgEscapeStringPrefix(sql: string, quotePos: number): boolean {
  if (quotePos === 0) return false;
  const prefix = sql[quotePos - 1];
  if (prefix !== "e" && prefix !== "E") return false;
  if (quotePos === 1) return true;
  return !/[A-Za-z0-9_$]/.test(sql[quotePos - 2]);
}

/**
 * Splits SQL text into individual statements.
 * Empty statements, and statements consisting only of comments/whitespace, are skipped.
 */
export function splitStatements(sql: string, options: SplitOptions = {}): Statement[] {
  const hashComments = options.hashComments ?? true;
  const backslashEscapes = options.backslashEscapes ?? true;
  const bracketIdentifiers = options.bracketIdentifiers ?? false;
  const result: Statement[] = [];
  const n = sql.length;

  let delim = ";";
  let i = 0;
  let stmtStart = 0;
  let hasContent = false;
  let lineStart = 0;
  let state: ScanState = "normal";
  let squoteEscape = backslashEscapes;
  /** The opening tag of the current dollar-quoted string; the closing tag must be identical. */
  let dollarTag = "";

  const flush = (endIndex: number): void => {
    if (!hasContent) return;
    const raw = sql.slice(stmtStart, endIndex);
    const trimmed = raw.trim();
    if (trimmed.length === 0) return;
    const leadingWs = raw.length - raw.trimStart().length;
    const trailingWs = raw.length - raw.trimEnd().length;
    const from = stmtStart + leadingWs;
    const to = endIndex - trailingWs;
    result.push({ sql: trimmed, from, to });
  };

  while (i < n) {
    const c = sql[i];

    if (state === "normal") {
      if (c === "\n") {
        i++;
        lineStart = i;
        continue;
      }
      if (isWhitespaceChar(c)) {
        i++;
        continue;
      }

      // The DELIMITER directive is only recognized if the text from the start of
      // the line to the current position is nothing but spaces/tabs.
      const between = sql.slice(lineStart, i);
      if (/^[ \t]*$/.test(between)) {
        const m = DELIMITER_RE.exec(sql.slice(i));
        if (m) {
          // A line with DELIMITER is not part of any statement.
          flush(lineStart);
          let lineEnd = sql.indexOf("\n", i);
          if (lineEnd === -1) lineEnd = n;
          const lineText = sql.slice(i, lineEnd);
          const dm = DELIMITER_RE.exec(lineText);
          if (dm) delim = dm[1];
          stmtStart = lineEnd < n ? lineEnd + 1 : n;
          i = stmtStart;
          lineStart = stmtStart;
          hasContent = false;
          continue;
        }
      }

      if (c === "'") {
        squoteEscape = backslashEscapes || (!!options.dollarQuoting && isPgEscapeStringPrefix(sql, i));
        state = "squote";
        hasContent = true;
        i++;
        continue;
      }
      if (c === '"') {
        state = "dquote";
        hasContent = true;
        i++;
        continue;
      }
      if (c === "`") {
        state = "backtick";
        hasContent = true;
        i++;
        continue;
      }
      if (c === "[" && bracketIdentifiers) {
        state = "bracket";
        hasContent = true;
        i++;
        continue;
      }
      if (c === "$" && options.dollarQuoting) {
        const m = DOLLAR_TAG_RE.exec(sql.slice(i, i + 64));
        if (m) {
          state = "dollar";
          dollarTag = m[0];
          hasContent = true;
          i += m[0].length;
          continue;
        }
      }

      if (sql.startsWith(delim, i)) {
        flush(i);
        i += delim.length;
        stmtStart = i;
        hasContent = false;
        continue;
      }

      if (c === "-" && sql[i + 1] === "-" && (i + 2 >= n || /[ \t\r\n]/.test(sql[i + 2]))) {
        state = "linecomment";
        i += 2;
        continue;
      }
      if (c === "#" && hashComments) {
        state = "linecomment";
        i++;
        continue;
      }
      if (c === "/" && sql[i + 1] === "*") {
        state = "blockcomment";
        i += 2;
        continue;
      }

      hasContent = true;
      i++;
      continue;
    }

    if (state === "squote" || state === "dquote" || state === "backtick") {
      const q = state === "squote" ? "'" : state === "dquote" ? '"' : "`";
      const esc = state === "squote" ? squoteEscape : backslashEscapes;
      if (c === "\\" && esc) {
        i += 2;
        continue;
      }
      if (c === q) {
        if (sql[i + 1] === q) {
          i += 2;
          continue;
        }
        state = "normal";
        i++;
        continue;
      }
      i++;
      continue;
    }

    if (state === "bracket") {
      if (c === "]") {
        if (sql[i + 1] === "]") {
          i += 2;
          continue;
        }
        state = "normal";
        i++;
        continue;
      }
      if (c === "\n") lineStart = i + 1;
      i++;
      continue;
    }

    if (state === "dollar") {
      if (c === "$" && sql.startsWith(dollarTag, i)) {
        state = "normal";
        i += dollarTag.length;
        continue;
      }
      if (c === "\n") lineStart = i + 1;
      i++;
      continue;
    }

    if (state === "linecomment") {
      if (c === "\n") {
        state = "normal";
        lineStart = i + 1;
        i++;
        continue;
      }
      i++;
      continue;
    }

    // state === "blockcomment"
    if (c === "*" && sql[i + 1] === "/") {
      state = "normal";
      i += 2;
      continue;
    }
    if (c === "\n") {
      lineStart = i + 1;
    }
    i++;
  }

  flush(n);
  return result;
}

/**
 * Finds the statement whose [from, to) range contains pos.
 * If pos is in the delimiter/whitespace right after a statement, returns the
 * nearest PRECEDING statement (the cursor is "still inside" it).
 */
export function statementAtCursor(sql: string, pos: number, options: SplitOptions = {}): Statement | null {
  const statements = splitStatements(sql, options);

  for (const s of statements) {
    if (pos >= s.from && pos < s.to) return s;
  }

  let best: Statement | null = null;
  for (const s of statements) {
    if (s.to <= pos && (!best || s.to > best.to)) best = s;
  }
  return best;
}
