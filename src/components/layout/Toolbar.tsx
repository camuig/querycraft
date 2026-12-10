import { useCallback } from "react";
import { actionTitle } from "../../lib/keymap";
import { useConnectionsStore } from "../../store/connectionsStore";
import { useExplorerStore } from "../../store/explorerStore";
import { MAX_ROWS_OPTIONS, useSettingsStore } from "../../store/settingsStore";
import { useTabsStore } from "../../store/tabsStore";
import { Logo } from "../common/Logo";

/** Top toolbar in the spirit of DataGrip: connections, new console, row limit, settings. */
export function Toolbar() {
  const openConnectionDialog = useConnectionsStore((s) => s.openDialog);
  const selectedConnectionId = useExplorerStore((s) => s.selectedConnectionId);
  const selectedDatabase = useExplorerStore((s) => s.selectedDatabase);
  const activeTab = useTabsStore((s) => s.tabs.find((t) => t.id === s.activeTabId));
  const openConsole = useTabsStore((s) => s.openConsole);
  const maxRows = useSettingsStore((s) => s.maxRows);
  const setMaxRows = useSettingsStore((s) => s.setMaxRows);
  const openSettings = useSettingsStore((s) => s.openDialog);
  const openHistory = useSettingsStore((s) => s.openHistory);
  const openQuickOpen = useSettingsStore((s) => s.openQuickOpen);
  const explorerOpen = useSettingsStore((s) => s.explorerOpen);
  const setExplorerOpen = useSettingsStore((s) => s.setExplorerOpen);
  const aiChatOpen = useSettingsStore((s) => s.aiChatOpen);
  const setAiChatOpen = useSettingsStore((s) => s.setAiChatOpen);

  const targetConnectionId = activeTab?.connectionId ?? selectedConnectionId;
  const targetDatabase = activeTab ? ("database" in activeTab ? activeTab.database : null) : selectedDatabase;
  const canOpenConsole = targetConnectionId !== null;

  const handleNewConsole = useCallback(() => {
    if (!targetConnectionId) return;
    openConsole(targetConnectionId, targetDatabase);
  }, [targetConnectionId, targetDatabase, openConsole]);

  return (
    <div className="toolbar">
      <div className="brand" title="QueryCraft">
        <Logo size={18} />
      </div>
      <button
        type="button"
        className={`outline${explorerOpen ? " active" : ""}`}
        onClick={() => setExplorerOpen(!explorerOpen)}
        title={actionTitle("focusExplorer", "Database explorer")}
      >
        ☰ Explorer
      </button>
      <button type="button" className="outline" onClick={() => openConnectionDialog("new")} title="New connection">
        + Connection
      </button>
      <button
        type="button"
        onClick={handleNewConsole}
        disabled={!canOpenConsole}
        title={actionTitle("newConsole", "New console")}
      >
        ▤ New console
      </button>
      <button
        type="button"
        className="outline"
        onClick={openHistory}
        title={actionTitle("openHistory", "Query history")}
      >
        ◷ History
      </button>
      <button
        type="button"
        className="outline"
        onClick={openQuickOpen}
        title={actionTitle("openQuickOpen", "Search everywhere")}
      >
        ⌕ Search
      </button>
      <div className="spacer" />
      <label className="muted" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
        Row limit
        <select value={maxRows} onChange={(e) => setMaxRows(Number(e.target.value))}>
          {MAX_ROWS_OPTIONS.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <button
        type="button"
        className={`ai-chat-toggle${aiChatOpen ? " active" : ""}`}
        onClick={() => setAiChatOpen(!aiChatOpen)}
        title={actionTitle("toggleAiChat", "AI chat")}
      >
        ✦ Chat
      </button>
      <button type="button" className="icon" onClick={() => openSettings()} title={actionTitle("openSettings")}>
        ⚙
      </button>
    </div>
  );
}
