import { create } from "zustand";
import { persist } from "zustand/middleware";
import * as api from "../api/commands";
import { newId } from "../lib/ids";

/** SQL console tab: its own database session (connection). */
export interface ConsoleTab {
  kind: "console";
  id: string;
  title: string;
  connectionId: string;
  database: string | null;
  /** sessionId == tab id — makes it simpler to close the session. */
  sessionId: string;
  sql: string;
  /** Backing `.sql` file path when opened from or saved to disk. */
  filePath?: string | null;
}

/** Table data tab (viewing + editing). */
export interface TableDataTab {
  kind: "table";
  id: string;
  title: string;
  connectionId: string;
  database: string;
  table: string;
  sessionId: string;
}

/** Table DDL tab. */
export interface DdlTab {
  kind: "ddl";
  id: string;
  title: string;
  connectionId: string;
  database: string;
  table: string;
}

/** Redis/Valkey key data tab (viewing + editing one key's value) — the key-value counterpart of TableDataTab. */
export interface KeyDataTab {
  kind: "key";
  id: string;
  title: string;
  connectionId: string;
  database: string;
  key: string;
  /** Redis `TYPE` of the key at the time the tab was opened; drives which edit commands are offered. */
  keyType: string;
  sessionId: string;
}

export type Tab = ConsoleTab | TableDataTab | DdlTab | KeyDataTab;

const MAX_CLOSED_TABS = 20;

interface TabsState {
  tabs: Tab[];
  activeTabId: string | null;
  consoleCounter: number;
  /** Closed tabs stack for "Reopen closed tab" (not persisted). */
  closedTabs: Tab[];
  /** Tabs with unsaved edits or unsaved file changes (not persisted). */
  dirtyTabs: Record<string, boolean>;
  /** Console tabs currently executing a query (not persisted). */
  runningTabs: Record<string, boolean>;

  openConsole: (
    connectionId: string,
    database: string | null,
    initialSql?: string,
    opts?: { title?: string; filePath?: string | null },
  ) => string;
  openTableData: (connectionId: string, database: string, table: string) => string;
  openDdl: (connectionId: string, database: string, table: string) => string;
  openKeyData: (connectionId: string, database: string, key: string, keyType: string) => string;
  closeTab: (id: string, force?: boolean) => void;
  closeOtherTabs: (id: string) => void;
  closeAllTabs: () => void;
  closeTabsToRight: (id: string) => void;
  reopenClosedTab: () => boolean;
  closeTabsForConnection: (connectionId: string) => void;
  pruneOrphanedTabs: (validConnectionIds: Set<string>) => void;
  setActive: (id: string) => void;
  /** Activates the neighbouring tab (wraps around); `delta` is +1 or -1. Returns false when there is nothing to switch to. */
  activateSibling: (delta: 1 | -1) => boolean;
  updateConsole: (id: string, patch: Partial<Pick<ConsoleTab, "sql" | "database" | "title" | "filePath">>) => void;
  setTabDirty: (id: string, dirty: boolean) => void;
  setTabRunning: (id: string, running: boolean) => void;
}

function closeTabSession(tab: Tab) {
  if (tab.kind === "console" || tab.kind === "table" || tab.kind === "key") {
    void api.closeSession(tab.connectionId, tab.sessionId).catch(() => undefined);
  }
}

function omitTabFlags(map: Record<string, boolean>, removedIds: Set<string>): Record<string, boolean> {
  const next: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(map)) {
    if (!removedIds.has(k) && v) next[k] = v;
  }
  return next;
}

export const useTabsStore = create<TabsState>()(
  persist(
    (set, get) => {
      const removeTabs = (toClose: Tab[], force = false) => {
        if (toClose.length === 0) return;
        const { tabs, activeTabId, dirtyTabs, closedTabs } = get();
        if (!force && toClose.some((t) => dirtyTabs[t.id])) {
          const msg =
            toClose.length === 1
              ? `Tab "${toClose[0].title}" has unsaved changes. Close anyway?`
              : "Some tabs have unsaved changes. Close anyway?";
          if (!window.confirm(msg)) return;
        }
        const closeIds = new Set(toClose.map((t) => t.id));
        for (const t of toClose) closeTabSession(t);

        const firstIdx = tabs.findIndex((t) => closeIds.has(t.id));
        const next = tabs.filter((t) => !closeIds.has(t.id));
        let nextActive = activeTabId;
        if (activeTabId && closeIds.has(activeTabId)) {
          nextActive = next[Math.min(firstIdx, next.length - 1)]?.id ?? null;
        }
        const nextClosed = [...toClose.slice().reverse(), ...closedTabs].slice(0, MAX_CLOSED_TABS);
        set({
          tabs: next,
          activeTabId: nextActive,
          closedTabs: nextClosed,
          dirtyTabs: omitTabFlags(dirtyTabs, closeIds),
          runningTabs: omitTabFlags(get().runningTabs, closeIds),
        });
      };

      return {
        tabs: [],
        activeTabId: null,
        consoleCounter: 0,
        closedTabs: [],
        dirtyTabs: {},
        runningTabs: {},

        openConsole: (connectionId, database, initialSql = "", opts) => {
          const id = newId();
          const nextCount = opts?.title ? get().consoleCounter : get().consoleCounter + 1;
          const tab: ConsoleTab = {
            kind: "console",
            id,
            title: opts?.title ?? `console ${nextCount}`,
            connectionId,
            database,
            sessionId: id,
            sql: initialSql,
            filePath: opts?.filePath ?? null,
          };
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: id, consoleCounter: nextCount }));
          return id;
        },

        openTableData: (connectionId, database, table) => {
          const existing = get().tabs.find(
            (t) =>
              t.kind === "table" && t.connectionId === connectionId && t.database === database && t.table === table,
          );
          if (existing) {
            set({ activeTabId: existing.id });
            return existing.id;
          }
          const id = newId();
          const tab: TableDataTab = { kind: "table", id, title: table, connectionId, database, table, sessionId: id };
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
          return id;
        },

        openDdl: (connectionId, database, table) => {
          const existing = get().tabs.find(
            (t) => t.kind === "ddl" && t.connectionId === connectionId && t.database === database && t.table === table,
          );
          if (existing) {
            set({ activeTabId: existing.id });
            return existing.id;
          }
          const id = newId();
          const tab: DdlTab = { kind: "ddl", id, title: `${table} [DDL]`, connectionId, database, table };
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
          return id;
        },

        openKeyData: (connectionId, database, key, keyType) => {
          const existing = get().tabs.find(
            (t) => t.kind === "key" && t.connectionId === connectionId && t.database === database && t.key === key,
          );
          if (existing) {
            set({ activeTabId: existing.id });
            return existing.id;
          }
          const id = newId();
          const tab: KeyDataTab = { kind: "key", id, title: key, connectionId, database, key, keyType, sessionId: id };
          set((s) => ({ tabs: [...s.tabs, tab], activeTabId: id }));
          return id;
        },

        closeTab: (id, force = false) => {
          const tab = get().tabs.find((t) => t.id === id);
          if (tab) removeTabs([tab], force);
        },

        closeOtherTabs: (id) => {
          removeTabs(get().tabs.filter((t) => t.id !== id));
        },

        closeAllTabs: () => {
          removeTabs(get().tabs);
        },

        closeTabsToRight: (id) => {
          const tabs = get().tabs;
          const idx = tabs.findIndex((t) => t.id === id);
          if (idx >= 0) removeTabs(tabs.slice(idx + 1));
        },

        reopenClosedTab: () => {
          const { closedTabs, tabs } = get();
          if (closedTabs.length === 0) return false;
          const [last, ...rest] = closedTabs;
          const id = newId();
          const restored: Tab =
            last.kind === "console" || last.kind === "table" || last.kind === "key"
              ? { ...last, id, sessionId: id }
              : { ...last, id };
          set({ tabs: [...tabs, restored], activeTabId: id, closedTabs: rest });
          return true;
        },

        closeTabsForConnection: (connectionId) => {
          const { tabs, activeTabId, dirtyTabs, runningTabs } = get();
          const removed = new Set(tabs.filter((t) => t.connectionId === connectionId).map((t) => t.id));
          const next = tabs.filter((t) => t.connectionId !== connectionId);
          const stillActive = next.some((t) => t.id === activeTabId);
          set({
            tabs: next,
            activeTabId: stillActive ? activeTabId : (next[next.length - 1]?.id ?? null),
            dirtyTabs: omitTabFlags(dirtyTabs, removed),
            runningTabs: omitTabFlags(runningTabs, removed),
          });
        },

        pruneOrphanedTabs: (validConnectionIds) => {
          const { tabs, activeTabId } = get();
          const next = tabs.filter((t) => validConnectionIds.has(t.connectionId));
          if (next.length === tabs.length) return;
          const stillActive = next.some((t) => t.id === activeTabId);
          set({
            tabs: next,
            activeTabId: stillActive ? activeTabId : (next[next.length - 1]?.id ?? null),
          });
        },

        setActive: (id) => set({ activeTabId: id }),

        activateSibling: (delta) => {
          const { tabs, activeTabId } = get();
          if (tabs.length < 2) return false;
          const idx = tabs.findIndex((t) => t.id === activeTabId);
          const next = idx < 0 ? 0 : (idx + delta + tabs.length) % tabs.length;
          set({ activeTabId: tabs[next].id });
          return true;
        },

        updateConsole: (id, patch) =>
          set((s) => ({
            tabs: s.tabs.map((t) => (t.id === id && t.kind === "console" ? { ...t, ...patch } : t)),
          })),

        setTabDirty: (id, dirty) =>
          set((s) => {
            if (!!s.dirtyTabs[id] === dirty) return s;
            const next = { ...s.dirtyTabs };
            if (dirty) next[id] = true;
            else delete next[id];
            return { dirtyTabs: next };
          }),

        setTabRunning: (id, running) =>
          set((s) => {
            if (!!s.runningTabs[id] === running) return s;
            const next = { ...s.runningTabs };
            if (running) next[id] = true;
            else delete next[id];
            return { runningTabs: next };
          }),
      };
    },
    {
      name: "querycraft-tabs",
      partialize: (s) => ({
        tabs: s.tabs,
        activeTabId: s.activeTabId,
        consoleCounter: s.consoleCounter,
      }),
    },
  ),
);
