import { useVirtualizer } from "@tanstack/react-virtual";
import { readText, writeText } from "@tauri-apps/plugin-clipboard-manager";
import type { CSSProperties, KeyboardEvent, MouseEvent as ReactMouseEvent } from "react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CellValue, ColumnMeta } from "../../api/types";
import { registerCommand } from "../../lib/commandBus";
import { type CopyFormat, formatCell, rowsToClipboardText } from "../../lib/format";
import { NO_AUTOCORRECT } from "../../lib/inputProps";
import { expandToRange, parseClipboardTable } from "../../lib/pasteParser";
import { toast } from "../../store/toastStore";
import { PopupMenu } from "../common/PopupMenu";
import { GridCell } from "./GridCell";
import { type GridCellPos, type GridRange, useGridSelection } from "./useGridSelection";
import { ValueViewerModal } from "./ValueViewerModal";
import "../../styles/grid.css";

export type { GridCellPos, GridRange } from "./useGridSelection";

const ROW_HEIGHT = 24;
const HEADER_HEIGHT = 36;
const MIN_COLUMN_WIDTH = 40;
const MAX_COLUMN_WIDTH = 2000;
/** Upper bound for the automatically measured width; wider columns can still be resized by hand. */
const MAX_AUTO_COLUMN_WIDTH = 400;
const MEASURE_FONT = '12.5px "JetBrains Mono", "SF Mono", Menlo, Consolas, "Liberation Mono", monospace';

export interface DataGridProps {
  columns: ColumnMeta[];
  rows: CellValue[][];
  getCellValue?: (row: number, col: number) => CellValue;
  cellClass?: (row: number, col: number) => string | undefined;
  sort?: { column: number; dir: "asc" | "desc" } | null;
  onSort?: (column: number, multi?: boolean) => void;
  selectedCell?: GridCellPos | null;
  onSelectCell?: (cell: GridCellPos | null) => void;
  editable?: boolean;
  onEditCell?: (row: number, col: number, value: CellValue) => void;
  /**
   * Paste from clipboard (⌘/Ctrl+V) starting at cell (row, col): values is a matrix of rows × columns.
   * If not provided, paste is unavailable.
   */
  onPaste?: (row: number, col: number, values: CellValue[][]) => void;
  onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void;
  /** Reports the selected range (null when nothing is selected) whenever it changes. */
  onRangeChange?: (range: GridRange | null) => void;
  /** Extra context-menu items for the selected range, shown after the editing items. */
  contextMenuItems?: (range: GridRange) => GridMenuItem[];
}

export interface GridMenuItem {
  label: string;
  action: () => void;
  disabled?: boolean;
}

async function readClipboardText(): Promise<string> {
  try {
    return await readText();
  } catch {
    return (await navigator.clipboard?.readText()) ?? "";
  }
}

function clamp(v: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, v));
}

let measureCanvasCtx: CanvasRenderingContext2D | null | undefined;
function measureTextWidth(text: string): number {
  if (measureCanvasCtx === undefined) {
    const canvas = document.createElement("canvas");
    measureCanvasCtx = canvas.getContext("2d");
  }
  if (!measureCanvasCtx) return text.length * 7;
  measureCanvasCtx.font = MEASURE_FONT;
  return measureCanvasCtx.measureText(text).width;
}

function measureColumnWidth(col: ColumnMeta, rows: CellValue[][], colIndex: number): number {
  const sampleCount = Math.min(rows.length, 50);
  let max = measureTextWidth(col.name);
  for (let r = 0; r < sampleCount; r++) {
    const raw = formatCell(rows[r]?.[colIndex] ?? null, col);
    const text = raw.length > 60 ? raw.slice(0, 60) : raw;
    const w = measureTextWidth(text);
    if (w > max) max = w;
  }
  return clamp(Math.ceil(max) + 26, 60, MAX_AUTO_COLUMN_WIDTH);
}

function computeColumnWidths(columns: ColumnMeta[], rows: CellValue[][]): number[] {
  return columns.map((col, c) => measureColumnWidth(col, rows, c));
}

/** Virtualized grid (rows and columns) with selection, editing, and copying. */
export function DataGrid(props: DataGridProps) {
  const {
    columns,
    rows,
    getCellValue,
    cellClass,
    sort,
    onSort,
    selectedCell,
    onSelectCell,
    editable,
    onEditCell,
    onPaste,
    onRangeChange,
    contextMenuItems,
  } = props;

  const gridRef = useRef<HTMLDivElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const headerInnerRef = useRef<HTMLDivElement | null>(null);
  const gutterInnerRef = useRef<HTMLDivElement | null>(null);

  const [widths, setWidths] = useState<number[] | null>(null);
  const hasRows = rows.length > 0;
  const colSignature = columns.map((c) => `${c.name}:${c.typeName}`).join("\0");
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-measure only when the column signature changes or the first rows arrive
  useEffect(() => {
    setWidths(computeColumnWidths(columns, rows));
  }, [colSignature, hasRows]);

  const colWidths = widths && widths.length === columns.length ? widths : columns.map(() => 120);
  const gutterWidth = Math.max(44, String(rows.length).length * 9 + 20);

  const getValue = useCallback(
    (r: number, c: number): CellValue => (getCellValue ? getCellValue(r, c) : (rows[r]?.[c] ?? null)),
    [getCellValue, rows],
  );

  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; row: number; col: number } | null>(null);
  const [viewerCell, setViewerCell] = useState<GridCellPos | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [searchIndex, setSearchIndex] = useState(0);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (!contextMenu) return;
    const close = () => setContextMenu(null);
    window.addEventListener("mousedown", close);
    return () => window.removeEventListener("mousedown", close);
  }, [contextMenu]);

  const searchMatches = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchOpen || !q) return [] as GridCellPos[];
    const matches: GridCellPos[] = [];
    for (let r = 0; r < rows.length; r++) {
      for (let c = 0; c < columns.length; c++) {
        const v = getValue(r, c);
        if (v === null) continue;
        if (String(v).toLowerCase().includes(q)) matches.push({ row: r, col: c });
      }
    }
    return matches;
  }, [searchOpen, searchQuery, rows.length, columns.length, getValue]);

  const safeSearchIndex = searchMatches.length > 0 ? searchIndex % searchMatches.length : 0;
  const currentSearchMatch = searchMatches[safeSearchIndex] ?? null;
  const searchMatchKeys = useMemo(() => new Set(searchMatches.map((m) => `${m.row}:${m.col}`)), [searchMatches]);

  const copyRange = useCallback(
    (range: GridRange, format: CopyFormat, withHeaders: boolean) => {
      const cols = columns.slice(range.minCol, range.maxCol + 1);
      const data: CellValue[][] = [];
      for (let r = range.minRow; r <= range.maxRow; r++) {
        const line: CellValue[] = [];
        for (let c = range.minCol; c <= range.maxCol; c++) line.push(getValue(r, c));
        data.push(line);
      }
      const text = rowsToClipboardText(cols, data, format, withHeaders);
      writeText(text).catch(() => {
        navigator.clipboard?.writeText(text).catch(() => undefined);
      });
      const n = data.length * cols.length;
      toast.info(n === 1 ? "Copied" : `Copied cells: ${n}`);
    },
    [getValue, columns],
  );

  const handleCopyRange = useCallback((range: GridRange) => copyRange(range, "tsv", false), [copyRange]);

  const handleSetNullRange = useCallback(
    (range: GridRange) => {
      if (!editable) return;
      for (let r = range.minRow; r <= range.maxRow; r++) {
        for (let c = range.minCol; c <= range.maxCol; c++) {
          if (!columns[c]?.binary) onEditCell?.(r, c, null);
        }
      }
    },
    [editable, columns, onEditCell],
  );

  const sel = useGridSelection({
    rowCount: rows.length,
    colCount: columns.length,
    editable: !!editable,
    selectedCell,
    onSelectCell,
    onEditCell,
    getCellValue: getValue,
    isCellEditable: (_r, c) => !columns[c]?.binary,
    onCopy: handleCopyRange,
    onSetNull: handleSetNullRange,
  });

  const onRangeChangeRef = useRef(onRangeChange);
  onRangeChangeRef.current = onRangeChange;
  const { minRow, maxRow, minCol, maxCol } = sel.range ?? { minRow: -1, maxRow: -1, minCol: -1, maxCol: -1 };
  useEffect(() => {
    onRangeChangeRef.current?.(minRow < 0 ? null : { minRow, maxRow, minCol, maxCol });
  }, [minRow, maxRow, minCol, maxCol]);

  const rowVirtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 10,
  });
  const colVirtualizer = useVirtualizer({
    count: columns.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: (i) => colWidths[i] ?? 120,
    overscan: 3,
    horizontal: true,
  });

  // The virtualizer caches item sizes and does not re-read `estimateSize` on its own,
  // so after a manual resize (or a fresh auto-measure) the cache must be dropped explicitly.
  // biome-ignore lint/correctness/useExhaustiveDependencies: widths is the trigger, measure() is stable
  useEffect(() => {
    colVirtualizer.measure();
  }, [widths]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll only when the focused cell changes
  useEffect(() => {
    if (!sel.selection) return;
    rowVirtualizer.scrollToIndex(sel.selection.focus.row, { align: "auto" });
    colVirtualizer.scrollToIndex(sel.selection.focus.col, { align: "auto" });
  }, [sel.selection?.focus.row, sel.selection?.focus.col]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: scroll to the active search hit
  useEffect(() => {
    if (!currentSearchMatch) return;
    rowVirtualizer.scrollToIndex(currentSearchMatch.row, { align: "auto" });
    colVirtualizer.scrollToIndex(currentSearchMatch.col, { align: "auto" });
  }, [currentSearchMatch?.row, currentSearchMatch?.col]);

  const stepSearch = useCallback(
    (delta: 1 | -1) => {
      if (searchMatches.length === 0) return;
      setSearchIndex((i) => (i + delta + searchMatches.length) % searchMatches.length);
    },
    [searchMatches.length],
  );

  const handleScroll = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (headerInnerRef.current) headerInnerRef.current.style.transform = `translateX(-${el.scrollLeft}px)`;
    if (gutterInnerRef.current) gutterInnerRef.current.style.transform = `translateY(-${el.scrollTop}px)`;
  }, []);

  const resizeStateRef = useRef<{ col: number; startX: number; startWidth: number } | null>(null);
  const handleResizeMouseDown = useCallback(
    (e: ReactMouseEvent, colIndex: number) => {
      e.preventDefault();
      e.stopPropagation();
      resizeStateRef.current = { col: colIndex, startX: e.clientX, startWidth: colWidths[colIndex] ?? 120 };
      const onMove = (ev: MouseEvent) => {
        const st = resizeStateRef.current;
        if (!st) return;
        const nextWidth = clamp(st.startWidth + (ev.clientX - st.startX), MIN_COLUMN_WIDTH, MAX_COLUMN_WIDTH);
        setWidths((w) => {
          const base = w && w.length === columns.length ? w.slice() : columns.map(() => 120);
          base[st.col] = nextWidth;
          return base;
        });
      };
      const onUp = () => {
        resizeStateRef.current = null;
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };
      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    },
    [colWidths, columns],
  );

  const handleResizeDoubleClick = useCallback(
    (e: ReactMouseEvent, colIndex: number) => {
      e.preventDefault();
      e.stopPropagation();
      const col = columns[colIndex];
      if (!col) return;
      const fitted = measureColumnWidth(col, rows, colIndex);
      setWidths((w) => {
        const base = w && w.length === columns.length ? w.slice() : columns.map(() => 120);
        base[colIndex] = fitted;
        return base;
      });
    },
    [columns, rows],
  );

  useEffect(() => {
    if (!editable) return;
    return registerCommand("setNull", () => {
      const el = gridRef.current;
      if (!el?.contains(document.activeElement)) return false;
      if (!sel.range) return false;
      handleSetNullRange(sel.range);
      return true;
    });
  }, [editable, sel.range, handleSetNullRange]);

  const totalWidth = colVirtualizer.getTotalSize();
  const totalHeight = rowVirtualizer.getTotalSize();

  const pasteInFlight = useRef(false);
  const handlePasteText = useCallback(
    (text: string) => {
      if (!onPaste || !editable) return;
      const parsed = parseClipboardTable(text);
      if (parsed.length === 0) return;
      const range = sel.range;
      const start = range ? { row: range.minRow, col: range.minCol } : { row: rows.length, col: 0 };
      // Multiple cells selected — the value at (row, col) is replicated across the whole range, like in DataGrip.
      const values = range
        ? expandToRange(parsed, range.maxRow - range.minRow + 1, range.maxCol - range.minCol + 1)
        : parsed;
      onPaste(start.row, start.col, values);
    },
    [onPaste, editable, sel.range, rows.length],
  );

  const handleKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const mod = e.metaKey || e.ctrlKey;
    if (mod && e.code === "KeyF" && !sel.editingCell) {
      e.preventDefault();
      e.stopPropagation();
      setSearchOpen(true);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 0);
      return;
    }
    if (mod && (e.key === "v" || e.key === "V") && editable && onPaste && !sel.editingCell) {
      e.preventDefault();
      if (pasteInFlight.current) return;
      pasteInFlight.current = true;
      readClipboardText()
        .then(handlePasteText)
        .catch((err) => toast.error(err))
        .finally(() => {
          pasteInFlight.current = false;
        });
      return;
    }
    sel.handleGridKeyDown(e);
    props.onKeyDown?.(e);
  };

  return (
    <div
      ref={gridRef}
      className="data-grid"
      tabIndex={0}
      onMouseDown={(e) => {
        // Prevent the browser from starting native text selection while dragging across cells;
        // we move focus to the grid manually (preventDefault also cancels that).
        if (e.target instanceof HTMLInputElement || e.target === scrollRef.current) return;
        e.preventDefault();
        if (document.activeElement !== e.currentTarget) e.currentTarget.focus();
      }}
      onKeyDown={handleKeyDown}
      onPaste={(e) => {
        // Fallback path: the system's paste event (when reading the clipboard via the API is unavailable).
        if (pasteInFlight.current || sel.editingCell || !editable || !onPaste) return;
        const text = e.clipboardData.getData("text/plain");
        if (!text) return;
        e.preventDefault();
        handlePasteText(text);
      }}
    >
      {searchOpen && (
        <div
          className="grid-search-bar"
          onMouseDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => e.stopPropagation()}
        >
          <input
            ref={searchInputRef}
            {...NO_AUTOCORRECT}
            placeholder="Find in grid…"
            value={searchQuery}
            onChange={(e) => {
              setSearchQuery(e.target.value);
              setSearchIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                stepSearch(e.shiftKey ? -1 : 1);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setSearchOpen(false);
                gridRef.current?.focus();
              }
            }}
          />
          <span className="muted" style={{ fontSize: 12, minWidth: 56 }}>
            {searchQuery.trim()
              ? searchMatches.length > 0
                ? `${safeSearchIndex + 1} / ${searchMatches.length}`
                : "0 / 0"
              : ""}
          </span>
          <button
            type="button"
            className="icon"
            disabled={searchMatches.length === 0}
            onClick={() => stepSearch(-1)}
            title="Previous match (Shift+Enter)"
          >
            ▲
          </button>
          <button
            type="button"
            className="icon"
            disabled={searchMatches.length === 0}
            onClick={() => stepSearch(1)}
            title="Next match (Enter)"
          >
            ▼
          </button>
          <button
            type="button"
            className="icon"
            onClick={() => {
              setSearchOpen(false);
              gridRef.current?.focus();
            }}
            title="Close (Esc)"
          >
            ✕
          </button>
        </div>
      )}
      <div className="grid-header-row">
        <div className="grid-corner" style={{ width: gutterWidth }} />
        <div className="grid-header-viewport">
          <div ref={headerInnerRef} className="grid-header-inner" style={{ width: totalWidth, height: HEADER_HEIGHT }}>
            {colVirtualizer.getVirtualItems().map((vc) => {
              const col = columns[vc.index];
              const sorted = sort?.column === vc.index;
              const colSelected = !!sel.range && vc.index >= sel.range.minCol && vc.index <= sel.range.maxCol;
              const style: CSSProperties = {
                position: "absolute",
                left: vc.start,
                top: 0,
                width: vc.size,
                height: HEADER_HEIGHT,
              };
              return (
                <div
                  key={vc.key}
                  className={`grid-header-cell ${onSort ? "sortable" : ""} ${colSelected ? "col-selected" : ""}`}
                  style={style}
                  title="Click to select column, Shift+click for column range"
                  onMouseDown={(e) => sel.handleHeaderMouseDown(vc.index, e)}
                >
                  <div className="grid-header-name">
                    <span>{col.name}</span>
                    {onSort && (
                      <span
                        className={`sort-indicator ${sorted ? "active" : ""}`}
                        title="Sort"
                        onMouseDown={(e) => e.stopPropagation()}
                        onClick={(e) => {
                          e.stopPropagation();
                          onSort(vc.index, e.shiftKey);
                        }}
                      >
                        {sorted ? (sort!.dir === "asc" ? "▲" : "▼") : "⇅"}
                      </span>
                    )}
                  </div>
                  <div className="grid-header-type muted">{col.typeName.toLowerCase()}</div>
                  <div
                    className="grid-col-resize"
                    onMouseDown={(e) => handleResizeMouseDown(e, vc.index)}
                    onDoubleClick={(e) => handleResizeDoubleClick(e, vc.index)}
                  />
                </div>
              );
            })}
          </div>
        </div>
      </div>

      <div className="grid-body-row">
        <div className="grid-gutter-viewport" style={{ width: gutterWidth }}>
          <div ref={gutterInnerRef} className="grid-gutter-inner" style={{ height: totalHeight }}>
            {rowVirtualizer.getVirtualItems().map((vr) => {
              const rowExtra = cellClass?.(vr.index, 0) ?? "";
              const alt = vr.index % 2 === 1 ? "row-alt" : "";
              const rowSelected = !!sel.range && vr.index >= sel.range.minRow && vr.index <= sel.range.maxRow;
              return (
                <div
                  key={vr.key}
                  className={`grid-row-number ${alt} ${rowExtra.includes("cell-deleted") ? "cell-deleted" : ""} ${rowSelected ? "row-selected" : ""}`}
                  style={{ position: "absolute", top: vr.start, left: 0, width: gutterWidth, height: vr.size }}
                  onMouseDown={(e) => sel.handleRowNumberMouseDown(vr.index, e)}
                  onMouseEnter={() => sel.handleRowNumberMouseEnter(vr.index)}
                >
                  {vr.index + 1}
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid-scroll" ref={scrollRef} onScroll={handleScroll}>
          {rows.length === 0 ? (
            <div className="grid-empty muted">No rows</div>
          ) : (
            <div className="grid-scroll-inner" style={{ width: totalWidth, height: totalHeight }}>
              {rowVirtualizer.getVirtualItems().flatMap((vr) =>
                colVirtualizer.getVirtualItems().map((vc) => {
                  const r = vr.index;
                  const c = vc.index;
                  const alt = r % 2 === 1 ? "row-alt" : "";
                  const cellVal = getValue(r, c);
                  const searchKey = `${r}:${c}`;
                  const isCurrentMatch = currentSearchMatch?.row === r && currentSearchMatch?.col === c;
                  const searchClass = isCurrentMatch
                    ? "cell-search-current"
                    : searchMatchKeys.has(searchKey)
                      ? "cell-search-match"
                      : "";
                  const extra = [alt, cellClass?.(r, c) ?? "", searchClass].filter(Boolean).join(" ");
                  const editingHere = sel.editingCell?.row === r && sel.editingCell?.col === c;
                  const style: CSSProperties = {
                    position: "absolute",
                    top: vr.start,
                    left: vc.start,
                    width: vc.size,
                    height: vr.size,
                  };
                  return (
                    <GridCell
                      key={`${vr.key}:${vc.key}`}
                      value={cellVal}
                      meta={columns[c]}
                      editable={!!editable}
                      editing={editingHere}
                      editingInitialValue={sel.editingInitialValue}
                      focused={sel.isFocused(r, c)}
                      inRange={sel.isInRange(r, c)}
                      extraClassName={extra}
                      style={style}
                      onMouseDown={(e) => sel.handleCellMouseDown(r, c, e)}
                      onMouseEnter={() => sel.handleCellMouseEnter(r, c)}
                      onDoubleClick={() => {
                        const cellEditable = !!editable && !columns[c]?.binary;
                        const multiline = typeof cellVal === "string" && cellVal.includes("\n");
                        if (!cellEditable || multiline) {
                          setViewerCell({ row: r, col: c });
                        } else {
                          sel.handleCellDoubleClick(r, c);
                        }
                      }}
                      onCommit={(v, advance) => sel.commitEdit(v, advance)}
                      onCancel={sel.cancelEdit}
                      onContextMenu={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!sel.isInRange(r, c))
                          sel.setSelection({ anchor: { row: r, col: c }, focus: { row: r, col: c } });
                        setContextMenu({ x: e.clientX, y: e.clientY, row: r, col: c });
                      }}
                    />
                  );
                }),
              )}
            </div>
          )}
        </div>
      </div>

      {contextMenu && (
        <PopupMenu x={contextMenu.x} y={contextMenu.y}>
          {(() => {
            const range = sel.range ?? {
              minRow: contextMenu.row,
              maxRow: contextMenu.row,
              minCol: contextMenu.col,
              maxCol: contextMenu.col,
            };
            const item = (label: string, action: () => void, disabled = false) => (
              <div
                className={`item ${disabled ? "disabled" : ""}`}
                onClick={() => {
                  if (disabled) return;
                  setContextMenu(null);
                  action();
                }}
              >
                {label}
              </div>
            );
            return (
              <>
                {item(editable && !columns[contextMenu.col]?.binary ? "View / Edit value…" : "View value…", () =>
                  setViewerCell({ row: contextMenu.row, col: contextMenu.col }),
                )}
                <div className="divider" />
                {item("Copy", () => copyRange(range, "tsv", false))}
                {item("Copy as CSV", () => copyRange(range, "csv", false))}
                {item("Copy with headers (TSV)", () => copyRange(range, "tsv", true))}
                {item("Copy with headers (CSV)", () => copyRange(range, "csv", true))}
                {editable && (
                  <>
                    <div className="divider" />
                    {onPaste &&
                      item("Paste", () =>
                        readClipboardText()
                          .then(handlePasteText)
                          .catch((err) => toast.error(err)),
                      )}
                    {item("Set NULL", () => handleSetNullRange(range))}
                  </>
                )}
                {contextMenuItems && (
                  <>
                    <div className="divider" />
                    {contextMenuItems(range).map((extra) => (
                      <Fragment key={extra.label}>{item(extra.label, extra.action, extra.disabled)}</Fragment>
                    ))}
                  </>
                )}
                <div className="divider" />
                {item("Select all", () => sel.selectAll())}
              </>
            );
          })()}
        </PopupMenu>
      )}

      {viewerCell && columns[viewerCell.col] && (
        <ValueViewerModal
          column={columns[viewerCell.col]}
          value={getValue(viewerCell.row, viewerCell.col)}
          editable={!!editable && !columns[viewerCell.col].binary}
          onApply={(v) => onEditCell?.(viewerCell.row, viewerCell.col, v)}
          onClose={() => {
            setViewerCell(null);
            gridRef.current?.focus();
          }}
        />
      )}
    </div>
  );
}
