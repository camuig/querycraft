// Cell formatting and clipboard text for grid results (TSV, CSV ranges, SQL INSERT).

import type { CellValue, ColumnMeta, DbKind } from "../api/types";
import { qualify, quoteIdent, sqlLiteral } from "./sqlBuilder";

const MAX_CELL_LENGTH = 1000;

/** Type names recognized as numeric across MySQL/MariaDB, PostgreSQL, ClickHouse and SQLite, minus any `(...)` suffix. */
const NUMERIC_TYPE_RE =
  /^(u?int\d*|tinyint|smallint|mediumint|bigint|integer|serial|bigserial|smallserial|decimal\d*|numeric|float\d*|double|real|year|oid|bfloat16)$/i;

/** Whether a column's engine type name (e.g. "INT", "Int32", "NUMERIC(10,2)") should be rendered/aligned as numeric. */
export function isNumericType(typeName: string | null | undefined): boolean {
  if (!typeName) return false;
  const base = typeName.replace(/\(.*\)$/, "").trim();
  return NUMERIC_TYPE_RE.test(base);
}

const EMPTY_TO_NULL_RE = /^(bool(ean)?|bit|uuid|uniqueidentifier)$/i;

/**
 * Converts a string entered into an inline grid cell editor into the typed `CellValue`.
 * For numeric, boolean, UUID, and temporal columns, an empty/whitespace-only string becomes `null`;
 * for text/JSON columns, an empty string is preserved as `""`.
 */
export function coerceCellInput(raw: string, typeName: string | null | undefined, isTemporal = false): CellValue {
  const trimmed = raw.trim();
  if (isTemporal) return trimmed === "" ? null : trimmed;
  if (trimmed === "" && typeName) {
    const base = typeName.replace(/\(.*\)$/, "").trim();
    if (isNumericType(base) || EMPTY_TO_NULL_RE.test(base)) return null;
  }
  return raw;
}

/**
 * Formats a cell value for display in the grid.
 * null -> "" (the grid marks null itself via a CSS class, so we don't write "<null>" here).
 * number -> String(v).
 * boolean -> String(v) ("true"/"false").
 * string -> the string itself; if longer than 1000 characters, truncated to 1000 + "…".
 */
export function formatCell(v: CellValue, _meta?: ColumnMeta): string {
  if (v === null) return "";
  if (typeof v === "string") {
    return v.length > MAX_CELL_LENGTH ? `${v.slice(0, MAX_CELL_LENGTH)}…` : v;
  }
  return String(v);
}

/** Escapes a value for a CSV field: quoted when it contains `,`, `"`, `\n`, `\r`; null -> empty field. */
function csvField(v: CellValue): string {
  if (v === null) return "";
  const s = typeof v === "string" ? v : String(v);
  if (/[",\n\r]/.test(s)) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

/** Escapes a value for a TSV field: tabs and newlines are replaced with a space; null -> "". */
function tsvField(v: CellValue): string {
  if (v === null) return "";
  const s = typeof v === "string" ? v : String(v);
  return s.replace(/\t/g, " ").replace(/\r\n|\r|\n/g, " ");
}

/**
 * TSV: the first row is headers, delimiter is a tab. Tabs and newlines
 * inside values are replaced with a space (\t -> " ", \n/\r -> " "), null -> "".
 */
export function toTsv(columns: ColumnMeta[], rows: CellValue[][]): string {
  const header = columns.map((c) => tsvField(c.name)).join("\t");
  const lines = rows.map((row) => row.map((v) => tsvField(v)).join("\t"));
  return [header, ...lines].join("\n");
}

export type CopyFormat = "tsv" | "csv";

/** Text for the clipboard: a range of values in TSV or CSV, optionally with headers. */
export function rowsToClipboardText(
  columns: ColumnMeta[],
  rows: CellValue[][],
  format: CopyFormat,
  withHeaders: boolean,
): string {
  const field = format === "csv" ? csvField : tsvField;
  const sep = format === "csv" ? "," : "\t";
  const lines = rows.map((row) => row.map((v) => field(v)).join(sep));
  if (withHeaders) lines.unshift(columns.map((c) => field(c.name)).join(sep));
  return lines.join("\n");
}

/** Multi-line dump: one INSERT INTO ... VALUES (...); per line. */
export function toSqlInserts(
  database: string | null,
  table: string,
  columns: ColumnMeta[],
  rows: CellValue[][],
  kind: DbKind,
): string {
  const target = qualify(database, table, kind);
  const colList = columns.map((c) => quoteIdent(c.name, kind)).join(", ");
  const lines = rows.map((row) => {
    const values = row.map((v) => sqlLiteral(v, kind)).join(", ");
    return `INSERT INTO ${target} (${colList}) VALUES (${values});`;
  });
  return lines.join("\n");
}
