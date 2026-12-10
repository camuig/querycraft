import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useCallback, useEffect, useMemo, useState } from "react";
import * as api from "../../api/commands";
import type { QueryHistoryEntry } from "../../api/types";
import { insertAtCursor } from "../../lib/ai/accept";
import { getConsoleEditor } from "../../lib/editorRegistry";
import { NO_AUTOCORRECT } from "../../lib/inputProps";
import { useConnectionsStore } from "../../store/connectionsStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useTabsStore } from "../../store/tabsStore";
import { toast } from "../../store/toastStore";

type StatusFilter = "all" | "success" | "error";

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("en-US", {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  });
}

/** Modal browser for executed queries (`Cmd+Alt+E` / `Ctrl+Alt+E`). */
export function HistoryDialog() {
  const closeHistory = useSettingsStore((s) => s.closeHistory);
  const configs = useConnectionsStore((s) => s.configs);

  const [entries, setEntries] = useState<QueryHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState("");
  const [connectionFilter, setConnectionFilter] = useState("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [confirmClear, setConfirmClear] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const list = await api.listHistory(500);
      setEntries(list);
    } catch (e) {
      toast.error(e);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        closeHistory();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [closeHistory]);

  const connectionMap = useMemo(() => new Map(configs.map((c) => [c.id, c])), [configs]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((entry) => {
      if (connectionFilter !== "all" && entry.connectionId !== connectionFilter) return false;
      if (statusFilter === "success" && !entry.success) return false;
      if (statusFilter === "error" && entry.success) return false;
      if (q && !entry.sql.toLowerCase().includes(q) && !(entry.database ?? "").toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [entries, search, connectionFilter, statusFilter]);

  const handleCopy = useCallback(async (sql: string) => {
    try {
      await writeText(sql);
    } catch {
      await navigator.clipboard?.writeText(sql).catch(() => undefined);
    }
    toast.info("Copied SQL");
  }, []);

  const handleInsert = useCallback(
    (entry: QueryHistoryEntry) => {
      const { tabs, activeTabId, openConsole, updateConsole } = useTabsStore.getState();
      const active = tabs.find((t) => t.id === activeTabId);
      const targetConsole =
        active?.kind === "console" && active.connectionId === entry.connectionId
          ? active
          : tabs.find((t) => t.kind === "console" && t.connectionId === entry.connectionId);

      if (targetConsole?.kind === "console") {
        useTabsStore.getState().setActive(targetConsole.id);
        const view = getConsoleEditor(targetConsole.id);
        if (view) {
          const doc = view.state.doc.toString();
          const pos = view.state.selection.main.head;
          const edit = insertAtCursor(doc, pos, entry.sql);
          view.dispatch({
            changes: { from: edit.from, to: edit.to, insert: edit.insert },
            selection: { anchor: edit.selectionFrom, head: edit.selectionTo },
          });
          view.focus();
        } else {
          const nextSql = targetConsole.sql ? `${targetConsole.sql}\n${entry.sql}` : entry.sql;
          updateConsole(targetConsole.id, { sql: nextSql });
        }
      } else {
        openConsole(entry.connectionId, entry.database, entry.sql);
      }
      closeHistory();
    },
    [closeHistory],
  );

  const handleClear = useCallback(async () => {
    if (!confirmClear) {
      setConfirmClear(true);
      return;
    }
    try {
      await api.clearHistory();
      setEntries([]);
      setConfirmClear(false);
      toast.info("Query history cleared");
    } catch (e) {
      toast.error(e);
    }
  }, [confirmClear]);

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && closeHistory()}>
      <div className="modal" style={{ width: 780, maxWidth: "92vw", height: "80vh" }}>
        <div className="modal-header" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <span>Query History</span>
          <div style={{ flex: 1 }} />
          <button
            type="button"
            className={confirmClear ? "danger" : "outline"}
            disabled={entries.length === 0}
            onClick={() => void handleClear()}
          >
            {confirmClear ? "Confirm clear?" : "Clear history"}
          </button>
        </div>

        <div
          style={{
            display: "flex",
            gap: 8,
            padding: "10px 16px",
            borderBottom: "1px solid var(--border)",
            alignItems: "center",
          }}
        >
          <input
            {...NO_AUTOCORRECT}
            autoFocus
            style={{ flex: 1 }}
            placeholder="Search SQL or database…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select value={connectionFilter} onChange={(e) => setConnectionFilter(e.target.value)}>
            <option value="all">All connections</option>
            {configs.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select value={statusFilter} onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}>
            <option value="all">All statuses</option>
            <option value="success">Success</option>
            <option value="error">Error</option>
          </select>
        </div>

        <div className="modal-body" style={{ padding: 0, flex: 1 }}>
          {loading ? (
            <div className="muted" style={{ padding: 16 }}>
              Loading…
            </div>
          ) : filtered.length === 0 ? (
            <div className="muted" style={{ padding: 16 }}>
              {entries.length === 0 ? "No executed queries yet" : "No queries match the filter"}
            </div>
          ) : (
            filtered.map((entry) => {
              const conn = connectionMap.get(entry.connectionId);
              const connLabel = conn ? conn.name : entry.connectionId;
              return (
                <div
                  key={entry.id}
                  style={{
                    padding: "10px 16px",
                    borderBottom: "1px solid var(--border)",
                    display: "flex",
                    flexDirection: "column",
                    gap: 6,
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
                    <span
                      style={{
                        color: entry.success ? "var(--success)" : "var(--danger)",
                        fontWeight: 600,
                      }}
                    >
                      {entry.success ? "OK" : "ERR"}
                    </span>
                    <span>
                      {connLabel}
                      {entry.database ? ` / ${entry.database}` : ""}
                    </span>
                    <span className="muted">{entry.durationMs} ms</span>
                    <span className="muted">{formatTimestamp(entry.executedAt)}</span>
                    <div style={{ flex: 1 }} />
                    <button type="button" className="outline" onClick={() => void handleCopy(entry.sql)}>
                      Copy
                    </button>
                    <button type="button" onClick={() => handleInsert(entry)}>
                      Insert
                    </button>
                  </div>
                  <pre
                    className="text-select"
                    style={{
                      margin: 0,
                      fontFamily: '"JetBrains Mono", "SF Mono", Menlo, Consolas, monospace',
                      fontSize: 12,
                      whiteSpace: "pre-wrap",
                      wordBreak: "break-word",
                      maxHeight: 120,
                      overflow: "auto",
                      background: "var(--bg-app)",
                      padding: "6px 8px",
                      borderRadius: 4,
                      border: "1px solid var(--border)",
                    }}
                  >
                    {entry.sql}
                  </pre>
                </div>
              );
            })
          )}
        </div>

        <div className="modal-footer">
          <span className="muted" style={{ marginRight: "auto", fontSize: 12 }}>
            {filtered.length} of {entries.length}
          </span>
          <button type="button" className="outline" onClick={closeHistory}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}
