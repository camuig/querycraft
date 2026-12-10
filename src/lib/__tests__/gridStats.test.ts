import { describe, expect, it } from "vitest";
import type { CellValue } from "../../api/types";
import { computeSelectionStats, formatSelectionStats } from "../gridStats";

describe("computeSelectionStats", () => {
  const rows: CellValue[][] = [
    [10, "20.5", "alice"],
    [30, null, "bob"],
  ];
  const get = (r: number, c: number) => rows[r]?.[c] ?? null;

  it("returns null for null or single-cell selection", () => {
    expect(computeSelectionStats(null, get)).toBeNull();
    expect(computeSelectionStats({ minRow: 0, maxRow: 0, minCol: 0, maxCol: 0 }, get)).toBeNull();
  });

  it("computes counts and numeric aggregates across numbers and numeric strings", () => {
    const stats = computeSelectionStats({ minRow: 0, maxRow: 1, minCol: 0, maxCol: 1 }, get);
    expect(stats).toEqual({
      count: 4,
      nonNull: 3,
      numericCount: 3,
      sum: 60.5,
      avg: 60.5 / 3,
      min: 10,
      max: 30,
    });
    expect(formatSelectionStats(stats)).toBe("Selected: 4 · Sum: 60.5 · Avg: 20.1667 · Min: 10 · Max: 30");
  });

  it("omits numeric metrics when no selected cells are numeric", () => {
    const stats = computeSelectionStats({ minRow: 0, maxRow: 1, minCol: 2, maxCol: 2 }, get);
    expect(stats?.numericCount).toBe(0);
    expect(formatSelectionStats(stats)).toBe("Selected: 2");
  });
});
