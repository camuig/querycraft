import { useEffect, useMemo, useRef, useState } from "react";
import { NO_AUTOCORRECT } from "../../lib/inputProps";
import { useConnectionsStore } from "../../store/connectionsStore";
import { useExplorerStore } from "../../store/explorerStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useTabsStore } from "../../store/tabsStore";

type QuickItem =
  | { kind: "tab"; id: string; title: string; subtitle: string }
  | { kind: "table"; connectionId: string; database: string; table: string; tableKind: string; subtitle: string }
  | { kind: "connection"; connectionId: string; title: string; subtitle: string };

/** Quick Open / Search Everywhere palette (Cmd+K / Ctrl+K). */
export function QuickOpenDialog() {
  const close = useSettingsStore((s) => s.closeQuickOpen);
  const tabs = useTabsStore((s) => s.tabs);
  const setActive = useTabsStore((s) => s.setActive);
  const openTableData = useTabsStore((s) => s.openTableData);
  const openDdl = useTabsStore((s) => s.openDdl);
  const openConsole = useTabsStore((s) => s.openConsole);
  const configs = useConnectionsStore((s) => s.configs);
  const tables = useExplorerStore((s) => s.tables);

  const [query, setQuery] = useState("");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const listRef = useRef<HTMLDivElement | null>(null);

  const connMap = useMemo(() => new Map(configs.map((c) => [c.id, c])), [configs]);

  const items = useMemo<QuickItem[]>(() => {
    const out: QuickItem[] = [];
    for (const t of tabs) {
      const connName = connMap.get(t.connectionId)?.name ?? t.connectionId;
      out.push({
        kind: "tab",
        id: t.id,
        title: t.title,
        subtitle: `Open tab · ${connName}${"database" in t && t.database ? ` / ${t.database}` : ""}`,
      });
    }
    for (const [key, list] of Object.entries(tables)) {
      const slashIdx = key.indexOf("/");
      if (slashIdx < 0) continue;
      const connectionId = key.slice(0, slashIdx);
      const database = key.slice(slashIdx + 1);
      const connName = connMap.get(connectionId)?.name ?? connectionId;
      for (const tbl of list) {
        out.push({
          kind: "table",
          connectionId,
          database,
          table: tbl.name,
          tableKind: tbl.kind,
          subtitle: `${connName} / ${database} · ${tbl.kind}`,
        });
      }
    }
    for (const c of configs) {
      out.push({
        kind: "connection",
        connectionId: c.id,
        title: c.name,
        subtitle: `New console · ${c.kind}${c.database ? ` / ${c.database}` : ""}`,
      });
    }
    const q = query.trim().toLowerCase();
    if (!q) return out.slice(0, 60);
    return out
      .filter((it) => {
        const label = it.kind === "table" ? it.table : it.title;
        return label.toLowerCase().includes(q) || it.subtitle.toLowerCase().includes(q);
      })
      .slice(0, 80);
  }, [tabs, tables, configs, connMap, query]);

  const safeIndex = items.length > 0 ? Math.min(selectedIndex, items.length - 1) : 0;

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [close]);

  const activate = (item: QuickItem | undefined, ddl = false) => {
    if (!item) return;
    if (item.kind === "tab") {
      setActive(item.id);
    } else if (item.kind === "table") {
      if (ddl) openDdl(item.connectionId, item.database, item.table);
      else openTableData(item.connectionId, item.database, item.table);
    } else {
      const conn = connMap.get(item.connectionId);
      openConsole(item.connectionId, conn?.database ?? null);
    }
    close();
  };

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && close()}>
      <div className="modal" style={{ width: 580, maxWidth: "92vw", maxHeight: "70vh" }}>
        <div style={{ padding: "10px 14px", borderBottom: "1px solid var(--border)" }}>
          <input
            {...NO_AUTOCORRECT}
            autoFocus
            style={{ width: "100%", boxSizing: "border-box" }}
            placeholder="Search tables, views, open tabs, or connections… (Cmd/Ctrl+Enter for DDL)"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setSelectedIndex(0);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setSelectedIndex((i) => Math.min(items.length - 1, i + 1));
              } else if (e.key === "ArrowUp") {
                e.preventDefault();
                setSelectedIndex((i) => Math.max(0, i - 1));
              } else if (e.key === "Enter") {
                e.preventDefault();
                activate(items[safeIndex], e.metaKey || e.ctrlKey);
              }
            }}
          />
        </div>
        <div ref={listRef} className="modal-body" style={{ padding: 4, flex: 1 }}>
          {items.length === 0 ? (
            <div className="muted" style={{ padding: 14 }}>
              No matching tabs, loaded tables, or connections
            </div>
          ) : (
            items.map((item, i) => {
              const title = item.kind === "table" ? item.table : item.title;
              const badge = item.kind === "tab" ? "Tab" : item.kind === "table" ? item.tableKind : "Conn";
              return (
                <div
                  key={
                    item.kind === "tab"
                      ? `tab:${item.id}`
                      : item.kind === "table"
                        ? `tbl:${item.connectionId}/${item.database}/${item.table}`
                        : `conn:${item.connectionId}`
                  }
                  onMouseEnter={() => setSelectedIndex(i)}
                  onClick={(e) => activate(item, e.metaKey || e.ctrlKey)}
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    padding: "6px 10px",
                    borderRadius: 4,
                    cursor: "pointer",
                    background: i === safeIndex ? "var(--bg-selected)" : "transparent",
                  }}
                >
                  <span className="muted" style={{ fontSize: 11, minWidth: 36 }}>
                    {badge}
                  </span>
                  <span style={{ fontWeight: 500 }}>{title}</span>
                  <span className="muted" style={{ fontSize: 12, marginLeft: "auto" }}>
                    {item.subtitle}
                  </span>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
