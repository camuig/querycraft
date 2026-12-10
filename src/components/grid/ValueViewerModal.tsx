import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { CellValue, ColumnMeta } from "../../api/types";
import { NO_AUTOCORRECT } from "../../lib/inputProps";
import { toast } from "../../store/toastStore";

export interface ValueViewerModalProps {
  column: ColumnMeta;
  value: CellValue;
  editable: boolean;
  onApply?: (value: CellValue) => void;
  onClose: () => void;
}

function initialText(value: CellValue): string {
  if (value === null) return "";
  return typeof value === "string" ? value : String(value);
}

function tryParseJson(text: string): { ok: true; parsed: unknown } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed || (trimmed[0] !== "{" && trimmed[0] !== "[")) return { ok: false };
  try {
    return { ok: true, parsed: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}

/** Modal viewer/editor for long text, multiline values, and JSON cells. */
export function ValueViewerModal({ column, value, editable, onApply, onClose }: ValueViewerModalProps) {
  const [text, setText] = useState(() => initialText(value));
  const [isNull, setIsNull] = useState(value === null);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  const jsonCheck = useMemo(() => (isNull ? { ok: false as const } : tryParseJson(text)), [isNull, text]);
  const looksLikeJson =
    !isNull &&
    (column.typeName.toUpperCase().includes("JSON") ||
      text.trimStart().startsWith("{") ||
      text.trimStart().startsWith("["));

  const handleFormatJson = useCallback(() => {
    if (!jsonCheck.ok) {
      toast.error("Content is not valid JSON");
      return;
    }
    setText(JSON.stringify(jsonCheck.parsed, null, 2));
  }, [jsonCheck]);

  const handleCompactJson = useCallback(() => {
    if (!jsonCheck.ok) {
      toast.error("Content is not valid JSON");
      return;
    }
    setText(JSON.stringify(jsonCheck.parsed));
  }, [jsonCheck]);

  const handleCopy = useCallback(async () => {
    const out = isNull ? "NULL" : text;
    try {
      await writeText(out);
    } catch {
      await navigator.clipboard?.writeText(out).catch(() => undefined);
    }
    toast.info("Copied");
  }, [isNull, text]);

  const handleApply = useCallback(() => {
    if (!editable || !onApply) return;
    onApply(isNull ? null : text);
    onClose();
  }, [editable, onApply, isNull, text, onClose]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ width: 680, maxWidth: "90vw", height: "72vh" }}>
        <div className="modal-header" style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <span>{column.name}</span>
          <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
            {column.typeName.toLowerCase()}
          </span>
          <span className="muted" style={{ fontWeight: 400, fontSize: 12 }}>
            {isNull ? "NULL" : `${text.length} chars`}
          </span>
          {looksLikeJson && (
            <span
              style={{
                fontSize: 11,
                fontWeight: 500,
                color: jsonCheck.ok ? "var(--success)" : "var(--danger)",
              }}
            >
              {jsonCheck.ok ? "Valid JSON" : "Invalid JSON"}
            </span>
          )}
          <div style={{ flex: 1 }} />
          {looksLikeJson && (
            <>
              <button
                type="button"
                className="outline"
                disabled={!editable || !jsonCheck.ok}
                onClick={handleFormatJson}
              >
                Format JSON
              </button>
              <button
                type="button"
                className="outline"
                disabled={!editable || !jsonCheck.ok}
                onClick={handleCompactJson}
              >
                Compact JSON
              </button>
            </>
          )}
        </div>

        <div className="modal-body" style={{ flex: 1, display: "flex", flexDirection: "column", gap: 8 }}>
          <textarea
            {...NO_AUTOCORRECT}
            autoFocus
            readOnly={!editable}
            value={isNull ? "" : text}
            placeholder={isNull ? "NULL" : undefined}
            onChange={(e) => {
              setIsNull(false);
              setText(e.target.value);
            }}
            onKeyDown={(e) => {
              if (editable && (e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                handleApply();
              }
            }}
            style={{
              flex: 1,
              width: "100%",
              resize: "none",
              fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
              fontSize: 12.5,
              lineHeight: 1.5,
              padding: 10,
              boxSizing: "border-box",
            }}
          />
        </div>

        <div className="modal-footer">
          <button type="button" className="outline" onClick={() => void handleCopy()} style={{ marginRight: "auto" }}>
            Copy
          </button>
          {editable && (
            <button type="button" className="outline" onClick={() => setIsNull(true)}>
              Set NULL
            </button>
          )}
          <button type="button" className="outline" onClick={onClose}>
            {editable ? "Cancel" : "Close"}
          </button>
          {editable && (
            <button type="button" className="primary" onClick={handleApply}>
              Apply
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
