// Selection aggregates for grid footers (Count, Sum, Avg, Min, Max).

import type { CellValue } from "../api/types";
import type { GridRange } from "../components/grid/useGridSelection";

export interface SelectionStats {
  count: number;
  nonNull: number;
  numericCount: number;
  sum: number;
  avg: number;
  min: number;
  max: number;
}

const NUMERIC_VALUE_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function toFiniteNumber(v: CellValue): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!trimmed || !NUMERIC_VALUE_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function formatNum(n: number): string {
  if (Number.isInteger(n)) return n.toLocaleString("en-US");
  return Number(n.toFixed(4)).toLocaleString("en-US", { maximumFractionDigits: 4 });
}

/** Computes cell and numeric aggregates for the selected grid range. */
export function computeSelectionStats(
  range: GridRange | null,
  getValue: (row: number, col: number) => CellValue,
): SelectionStats | null {
  if (!range) return null;
  let count = 0;
  let nonNull = 0;
  let numericCount = 0;
  let sum = 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;

  for (let r = range.minRow; r <= range.maxRow; r++) {
    for (let c = range.minCol; c <= range.maxCol; c++) {
      count += 1;
      const v = getValue(r, c);
      if (v === null) continue;
      nonNull += 1;
      const num = toFiniteNumber(v);
      if (num !== null) {
        numericCount += 1;
        sum += num;
        if (num < min) min = num;
        if (num > max) max = num;
      }
    }
  }

  if (count <= 1) return null;
  return {
    count,
    nonNull,
    numericCount,
    sum,
    avg: numericCount > 0 ? sum / numericCount : 0,
    min: numericCount > 0 ? min : 0,
    max: numericCount > 0 ? max : 0,
  };
}

/** Compact one-line summary for a grid footer; empty string when <= 1 cell is selected. */
export function formatSelectionStats(stats: SelectionStats | null): string {
  if (!stats || stats.count <= 1) return "";
  const parts = [`Selected: ${stats.count}`];
  if (stats.numericCount > 0) {
    parts.push(`Sum: ${formatNum(stats.sum)}`);
    parts.push(`Avg: ${formatNum(stats.avg)}`);
    parts.push(`Min: ${formatNum(stats.min)}`);
    parts.push(`Max: ${formatNum(stats.max)}`);
  }
  return parts.join(" · ");
}
