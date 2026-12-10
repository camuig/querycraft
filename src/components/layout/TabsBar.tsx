import { useState } from "react";
import { useConnectionsStore } from "../../store/connectionsStore";
import { type Tab, useTabsStore } from "../../store/tabsStore";
import { ContextMenu, type ContextMenuEntry } from "../explorer/ContextMenu";

const icons: Record<string, string> = { console: "▤", table: "▦", ddl: "{ }", key: "⏵" };

export function TabsBar() {
  const tabs = useTabsStore((s) => s.tabs);
  const activeTabId = useTabsStore((s) => s.activeTabId);
  const dirtyTabs = useTabsStore((s) => s.dirtyTabs);
  const runningTabs = useTabsStore((s) => s.runningTabs);
  const setActive = useTabsStore((s) => s.setActive);
  const closeTab = useTabsStore((s) => s.closeTab);
  const closeOtherTabs = useTabsStore((s) => s.closeOtherTabs);
  const closeAllTabs = useTabsStore((s) => s.closeAllTabs);
  const closeTabsToRight = useTabsStore((s) => s.closeTabsToRight);
  const updateConsole = useTabsStore((s) => s.updateConsole);
  const configs = useConnectionsStore((s) => s.configs);

  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameText, setRenameText] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number; tab: Tab } | null>(null);

  if (tabs.length === 0) return null;

  const commitRename = (id: string) => {
    const trimmed = renameText.trim();
    if (trimmed) updateConsole(id, { title: trimmed });
    setRenamingId(null);
  };

  const buildMenuItems = (tab: Tab): ContextMenuEntry[] => {
    const idx = tabs.findIndex((t) => t.id === tab.id);
    const items: ContextMenuEntry[] = [];
    if (tab.kind === "console") {
      items.push({
        label: "Rename",
        onClick: () => {
          setRenamingId(tab.id);
          setRenameText(tab.title);
        },
      });
      items.push("divider");
    }
    items.push(
      { label: "Close", onClick: () => closeTab(tab.id) },
      { label: "Close Others", onClick: () => closeOtherTabs(tab.id), disabled: tabs.length <= 1 },
      {
        label: "Close Tabs to the Right",
        onClick: () => closeTabsToRight(tab.id),
        disabled: idx < 0 || idx === tabs.length - 1,
      },
      { label: "Close All", onClick: () => closeAllTabs() },
    );
    return items;
  };

  return (
    <div className="tabs-bar">
      {tabs.map((t) => {
        const conn = configs.find((c) => c.id === t.connectionId);
        const isDirty = !!dirtyTabs[t.id];
        const isRunning = !!runningTabs[t.id];
        const isRenaming = renamingId === t.id && t.kind === "console";
        const pathNote = t.kind === "console" && t.filePath ? `\n${t.filePath}` : "";
        return (
          <div
            key={t.id}
            className={`tab ${t.id === activeTabId ? "active" : ""}`}
            onClick={() => setActive(t.id)}
            onAuxClick={(e) => {
              if (e.button === 1) closeTab(t.id);
            }}
            onDoubleClick={() => {
              if (t.kind === "console") {
                setRenamingId(t.id);
                setRenameText(t.title);
              }
            }}
            onContextMenu={(e) => {
              e.preventDefault();
              setMenu({ x: e.clientX, y: e.clientY, tab: t });
            }}
            title={
              conn ? `${conn.name}${"database" in t && t.database ? ` / ${t.database}` : ""}${pathNote}` : undefined
            }
          >
            {conn?.color && (
              <span style={{ width: 8, height: 8, borderRadius: 4, background: conn.color, flexShrink: 0 }} />
            )}
            <span className="muted" style={{ fontSize: 11 }}>
              {icons[t.kind]}
            </span>
            {isRenaming ? (
              <input
                value={renameText}
                autoFocus
                onClick={(e) => e.stopPropagation()}
                onChange={(e) => setRenameText(e.target.value)}
                onBlur={() => commitRename(t.id)}
                onKeyDown={(e) => {
                  e.stopPropagation();
                  if (e.key === "Enter") commitRename(t.id);
                  else if (e.key === "Escape") setRenamingId(null);
                }}
                style={{ width: Math.max(60, renameText.length * 7 + 16), padding: "0 4px", height: 18, fontSize: 12 }}
              />
            ) : (
              <span>{t.title}</span>
            )}
            {isRunning && <span className="spinner" title="Running query" />}
            {!isRunning && isDirty && (
              <span title="Unsaved changes" style={{ color: "var(--accent)", fontWeight: 700, fontSize: 13 }}>
                •
              </span>
            )}
            <span
              className="close"
              onClick={(e) => {
                e.stopPropagation();
                closeTab(t.id);
              }}
            >
              ✕
            </span>
          </div>
        );
      })}
      {menu && <ContextMenu x={menu.x} y={menu.y} items={buildMenuItems(menu.tab)} onClose={() => setMenu(null)} />}
    </div>
  );
}
