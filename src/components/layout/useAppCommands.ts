import { open } from "@tauri-apps/plugin-dialog";
import { readTextFile } from "@tauri-apps/plugin-fs";
import { useEffect } from "react";
import { onMenuAction } from "../../api/menu";
import { dispatchCommand, registerCommand } from "../../lib/commandBus";
import { type AppAction, actionsForEvent, detectPlatform } from "../../lib/keymap";
import { useConnectionsStore } from "../../store/connectionsStore";
import { useExplorerStore } from "../../store/explorerStore";
import { useSettingsStore } from "../../store/settingsStore";
import { useTabsStore } from "../../store/tabsStore";
import { toast } from "../../store/toastStore";
import { useUpdateStore } from "../../store/updateStore";

/** Actions that are safe to trigger while the focus is inside a text field or the SQL editor. */
const ALLOWED_IN_TEXT_FIELDS = new Set<AppAction>([
  "executeStatement",
  "executeScript",
  "cancelQuery",
  "newConsole",
  "newConnection",
  "openSqlFile",
  "saveSqlFile",
  "reopenClosedTab",
  "openHistory",
  "openQuickOpen",
  "formatSql",
  "explainStatement",
  "refresh",
  "submitChanges",
  "revertChanges",
  "nextPage",
  "prevPage",
  "closeTab",
  "nextTab",
  "prevTab",
  "focusExplorer",
  "openSettings",
  "aiGenerate",
  "toggleAiChat",
]);

function isTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  )
    return true;
  return target.isContentEditable;
}

function isModalOpen(): boolean {
  return document.querySelector(".modal-backdrop") !== null;
}

function resolveConsoleTarget(): { connectionId: string; database: string | null } | null {
  const { tabs, activeTabId } = useTabsStore.getState();
  const activeTab = tabs.find((t) => t.id === activeTabId);
  const explorer = useExplorerStore.getState();
  if (activeTab) {
    const db = "database" in activeTab ? activeTab.database : null;
    return { connectionId: activeTab.connectionId, database: db };
  }
  if (explorer.selectedConnectionId) {
    return { connectionId: explorer.selectedConnectionId, database: explorer.selectedDatabase };
  }
  return null;
}

/**
 * Wires the DataGrip-style keymap and the native menu to the command bus and
 * registers the application-level commands (tabs, console, settings).
 */
export function useAppCommands() {
  const platform = detectPlatform();

  useEffect(() => {
    const offs = [
      registerCommand("openSettings", () => useSettingsStore.getState().openDialog()),
      registerCommand("openHistory", () => useSettingsStore.getState().openHistory()),
      registerCommand("openQuickOpen", () => useSettingsStore.getState().openQuickOpen()),
      registerCommand("checkForUpdates", () => void useUpdateStore.getState().check(true)),
      registerCommand("newConnection", () => useConnectionsStore.getState().openDialog("new")),
      registerCommand("newConsole", () => {
        const target = resolveConsoleTarget();
        if (!target) return false;
        useTabsStore.getState().openConsole(target.connectionId, target.database);
      }),
      registerCommand("openSqlFile", () => {
        const target =
          resolveConsoleTarget() ??
          (() => {
            const first = useConnectionsStore.getState().configs[0];
            return first ? { connectionId: first.id, database: first.database } : null;
          })();
        if (!target) {
          toast.info("Create a connection first before opening a SQL file");
          return false;
        }
        void (async () => {
          try {
            const selected = await open({
              multiple: false,
              directory: false,
              filters: [{ name: "SQL files", extensions: ["sql", "txt"] }],
            });
            if (typeof selected !== "string") return;
            const sql = await readTextFile(selected);
            const title = selected.split(/[/\\]/).pop() || selected;
            useTabsStore.getState().openConsole(target.connectionId, target.database, sql, {
              title,
              filePath: selected,
            });
          } catch (e) {
            toast.error(e);
          }
        })();
      }),
      registerCommand("reopenClosedTab", () => useTabsStore.getState().reopenClosedTab()),
      registerCommand("closeTab", () => {
        const { activeTabId, closeTab } = useTabsStore.getState();
        if (!activeTabId) return false;
        closeTab(activeTabId);
      }),
      registerCommand("nextTab", () => useTabsStore.getState().activateSibling(1)),
      registerCommand("prevTab", () => useTabsStore.getState().activateSibling(-1)),
      registerCommand("toggleAiChat", () => {
        const s = useSettingsStore.getState();
        s.setAiChatOpen(!s.aiChatOpen);
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, []);

  useEffect(() => {
    function onKeyDown(e: KeyboardEvent) {
      // A component (editor, grid, dialog) already consumed the key, or a modal dialog is open.
      if (e.defaultPrevented || isModalOpen()) return;
      const actions = actionsForEvent(e, platform);
      if (actions.length === 0) return;
      const inText = isTextField(e.target);
      for (const action of actions) {
        if (inText && !ALLOWED_IN_TEXT_FIELDS.has(action)) continue;
        if (dispatchCommand(action, platform)) {
          e.preventDefault();
          return;
        }
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [platform]);

  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | undefined;
    onMenuAction((id) => {
      if (id.startsWith("theme:")) {
        useSettingsStore.getState().setTheme(id.slice("theme:".length) as "system" | "light" | "dark");
        return;
      }
      if (isModalOpen()) return;
      dispatchCommand(id as AppAction, platform);
    }).then((off) => {
      if (disposed) off();
      else unlisten = off;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [platform]);
}
