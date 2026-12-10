import { useVirtualizer } from "@tanstack/react-virtual";
import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { dialectFor } from "../../lib/dialect";
import { keyMatchPattern, keyPreviewCommand } from "../../lib/redisCommands";
import { buildSelect, qualify, quoteIdent } from "../../lib/sqlBuilder";
import { type ConnectionStatus, useConnectionsStore } from "../../store/connectionsStore";
import { dbKey, tableKey, useExplorerStore } from "../../store/explorerStore";
import { useTabsStore } from "../../store/tabsStore";
import { toast } from "../../store/toastStore";
import type { ContextMenuEntry } from "./ContextMenu";
import { buildTree, type TreeNode } from "./treeModel";
import { useExplorerKeyboard } from "./useExplorerKeyboard";

export const ROW_HEIGHT = 22;

/** Debounce for reloading Redis keys of expanded databases when the explorer filter changes. */
const KEY_FILTER_DEBOUNCE_MS = 300;

/** All explorer tree logic: data, visible nodes, virtualization, handlers. */
export function useExplorerTree() {
  const connections = useConnectionsStore((s) => s.configs);
  const runtime = useConnectionsStore((s) => s.runtime);
  const connect = useConnectionsStore((s) => s.connect);
  const disconnect = useConnectionsStore((s) => s.disconnect);
  const saveConnection = useConnectionsStore((s) => s.save);
  const removeConnection = useConnectionsStore((s) => s.remove);
  const openConnectionDialog = useConnectionsStore((s) => s.openDialog);

  const explorer = useExplorerStore();
  const openConsole = useTabsStore((s) => s.openConsole);
  const openTableData = useTabsStore((s) => s.openTableData);
  const openDdl = useTabsStore((s) => s.openDdl);
  const openKeyData = useTabsStore((s) => s.openKeyData);
  const closeTabsForConnection = useTabsStore((s) => s.closeTabsForConnection);

  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; node: TreeNode } | null>(null);

  const runtimeStatus = useMemo(() => {
    const out: Record<string, ConnectionStatus> = {};
    for (const c of connections) out[c.id] = runtime[c.id]?.status ?? "disconnected";
    return out;
  }, [connections, runtime]);

  const runtimeErrors = useMemo(() => {
    const out: Record<string, string | null> = {};
    for (const c of connections) out[c.id] = runtime[c.id]?.error ?? null;
    return out;
  }, [connections, runtime]);

  const nodes = useMemo(
    () =>
      buildTree({
        connections,
        runtimeStatus,
        runtimeErrors,
        databases: explorer.databases,
        tables: explorer.tables,
        columns: explorer.columns,
        indexes: explorer.indexes,
        foreignKeys: explorer.foreignKeys,
        keys: explorer.keys,
        loading: explorer.loading,
        errors: explorer.errors,
        expanded: explorer.expanded,
        filter: explorer.filter,
      }),
    [
      connections,
      runtimeStatus,
      runtimeErrors,
      explorer.databases,
      explorer.tables,
      explorer.columns,
      explorer.indexes,
      explorer.foreignKeys,
      explorer.keys,
      explorer.loading,
      explorer.errors,
      explorer.expanded,
      explorer.filter,
    ],
  );

  const parentRef = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: nodes.length,
    getScrollElement: () => parentRef.current,
    estimateSize: () => ROW_HEIGHT,
    overscan: 20,
  });

  const isRedisConnection = useCallback(
    (connectionId: string) => {
      const kind = connections.find((c) => c.id === connectionId)?.kind;
      return !!kind && dialectFor(kind).queryLanguage === "redis";
    },
    [connections],
  );

  const handleSelect = useCallback(
    (node: TreeNode) => explorer.selectNode(node.key, node.connectionId, node.database ?? null),
    [explorer],
  );

  const loadNodeData = useCallback(
    async (node: TreeNode) => {
      try {
        switch (node.kind) {
          case "connection": {
            if (runtimeStatus[node.connectionId] !== "connected") {
              try {
                await connect(node.connectionId);
              } catch (e) {
                toast.error(e);
                return;
              }
            }
            await explorer.loadDatabases(node.connectionId);
            break;
          }
          case "database":
            if (isRedisConnection(node.connectionId)) {
              await explorer.loadKeys(node.connectionId, node.database!, keyMatchPattern(explorer.filter));
            } else {
              await explorer.loadTables(node.connectionId, node.database!);
            }
            break;
          case "group-keys":
            await explorer.loadKeys(node.connectionId, node.database!, keyMatchPattern(explorer.filter));
            break;
          case "table":
          case "view":
            await explorer.loadColumns(node.connectionId, node.database!, node.table!);
            break;
          case "group-indexes":
            await explorer.loadIndexes(node.connectionId, node.database!, node.table!);
            break;
          case "group-fks":
            await explorer.loadForeignKeys(node.connectionId, node.database!, node.table!);
            break;
          default:
            break;
        }
      } catch {
        // the error is already stored in explorerStore.errors and will render in the tree
      }
    },
    [connect, explorer, runtimeStatus, isRedisConnection],
  );

  // Reload keys of every expanded Redis database when the explorer filter changes (server-side MATCH).
  // biome-ignore lint/correctness/useExhaustiveDependencies: only re-runs when the filter text changes, not on every expand/collapse
  useEffect(() => {
    // A bare "database" node key is exactly `${connectionId}/${database}` (no further "/" or "#" —
    // that would be a table or a group-keys node key instead).
    const expandedRedisDatabases = Object.keys(explorer.expanded).filter((key) => {
      if (!explorer.expanded[key] || key.includes("#")) return false;
      const slashIdx = key.indexOf("/");
      if (slashIdx < 0 || key.indexOf("/", slashIdx + 1) >= 0) return false;
      return isRedisConnection(key.slice(0, slashIdx));
    });
    if (expandedRedisDatabases.length === 0) return;

    const timer = window.setTimeout(() => {
      const pattern = keyMatchPattern(explorer.filter);
      for (const key of expandedRedisDatabases) {
        const slashIdx = key.indexOf("/");
        const connectionId = key.slice(0, slashIdx);
        const database = key.slice(slashIdx + 1);
        void explorer.loadKeys(connectionId, database, pattern, true).catch(() => undefined);
      }
    }, KEY_FILTER_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [explorer.filter]);

  const handleToggleExpand = useCallback(
    (node: TreeNode) => {
      const isExpanded = !!explorer.expanded[node.key];
      explorer.toggle(node.key, !isExpanded);
      if (!isExpanded) void loadNodeData(node);
    },
    [explorer, loadNodeData],
  );

  const handleDefaultAction = useCallback(
    (node: TreeNode) => {
      switch (node.kind) {
        case "table":
        case "view":
          openTableData(node.connectionId, node.database!, node.table!);
          break;
        case "key":
          openKeyData(node.connectionId, node.database!, node.label, node.keyType ?? "");
          break;
        case "connection":
        case "database":
        case "group-tables":
        case "group-views":
        case "group-indexes":
        case "group-fks":
        case "group-keys":
          handleToggleExpand(node);
          break;
        default:
          break;
      }
    },
    [openTableData, openKeyData, handleToggleExpand],
  );

  const reloadExpandedChildren = useCallback(
    async (connectionId: string, databasesList?: string[]) => {
      const state = useExplorerStore.getState();
      const dbs = databasesList ?? state.databases[connectionId] ?? [];
      const redis = isRedisConnection(connectionId);
      const pattern = keyMatchPattern(state.filter);
      await Promise.all(
        dbs.map(async (db) => {
          const dKey = dbKey(connectionId, db);
          if (!state.expanded[dKey]) return;
          if (redis) {
            await state.loadKeys(connectionId, db, pattern, true).catch(() => undefined);
            return;
          }
          const tableList = await state.loadTables(connectionId, db, true).catch(() => [] as { name: string }[]);
          await Promise.all(
            tableList.map(async (t) => {
              const tKey = tableKey(connectionId, db, t.name);
              if (!state.expanded[tKey]) return;
              await state.loadColumns(connectionId, db, t.name, true).catch(() => undefined);
              if (state.expanded[`${tKey}#indexes`]) {
                await state.loadIndexes(connectionId, db, t.name, true).catch(() => undefined);
              }
              if (state.expanded[`${tKey}#fks`]) {
                await state.loadForeignKeys(connectionId, db, t.name, true).catch(() => undefined);
              }
            }),
          );
        }),
      );
    },
    [isRedisConnection],
  );

  const refreshConnection = useCallback(
    async (connectionId: string) => {
      explorer.invalidate(connectionId);
      if (!explorer.expanded[connectionId]) return;
      const dbs = await explorer.loadDatabases(connectionId, true).catch(() => [] as string[]);
      await reloadExpandedChildren(connectionId, dbs);
    },
    [explorer, reloadExpandedChildren],
  );

  const handleRefreshNode = useCallback(
    (node: TreeNode) => {
      switch (node.kind) {
        case "connection":
          void refreshConnection(node.connectionId);
          break;
        case "database": {
          const key = dbKey(node.connectionId, node.database!);
          explorer.invalidate(key);
          if (!explorer.expanded[key]) break;
          void reloadExpandedChildren(node.connectionId, [node.database!]);
          break;
        }
        case "group-keys": {
          const key = dbKey(node.connectionId, node.database!);
          explorer.invalidate(key);
          void explorer.loadKeys(node.connectionId, node.database!, keyMatchPattern(explorer.filter), true);
          break;
        }
        case "table":
        case "view": {
          const key = tableKey(node.connectionId, node.database!, node.table!);
          explorer.invalidate(key);
          if (explorer.expanded[key]) {
            void explorer.loadColumns(node.connectionId, node.database!, node.table!, true);
            if (explorer.expanded[`${key}#indexes`]) {
              void explorer.loadIndexes(node.connectionId, node.database!, node.table!, true);
            }
            if (explorer.expanded[`${key}#fks`]) {
              void explorer.loadForeignKeys(node.connectionId, node.database!, node.table!, true);
            }
          }
          break;
        }
        default:
          break;
      }
    },
    [explorer, refreshConnection, reloadExpandedChildren],
  );

  const handleRefreshSelected = useCallback(() => {
    const cid = explorer.selectedConnectionId;
    if (!cid) return;
    void refreshConnection(cid);
  }, [explorer.selectedConnectionId, refreshConnection]);

  const handleConnect = useCallback(
    async (cid: string) => {
      try {
        await connect(cid);
        await explorer.loadDatabases(cid);
        explorer.toggle(cid, true);
      } catch (e) {
        toast.error(e);
      }
    },
    [connect, explorer],
  );

  const handleDisconnect = useCallback(
    async (cid: string) => {
      try {
        await disconnect(cid);
      } catch (e) {
        toast.error(e);
      }
    },
    [disconnect],
  );

  const handleDeleteConnection = useCallback(
    async (cid: string, label: string) => {
      if (!window.confirm(`Delete connection "${label}"?`)) return;
      try {
        await removeConnection(cid);
        closeTabsForConnection(cid);
      } catch (e) {
        toast.error(e);
      }
    },
    [removeConnection, closeTabsForConnection],
  );

  const handleDuplicateConnection = useCallback(
    async (cid: string) => {
      const src = connections.find((c) => c.id === cid);
      if (!src) return;
      try {
        const created = await saveConnection({
          id: null,
          name: `${src.name} (copy)`,
          kind: src.kind,
          host: src.host,
          port: src.port,
          user: src.user,
          password: null,
          savePassword: true,
          database: src.database,
          ssl: src.ssl,
          sslVerify: src.sslVerify,
          sslCaPath: src.sslCaPath,
          color: src.color,
          path: src.path,
          ssh: src.ssh,
          sshSecret: null,
          aiAccess: src.aiAccess,
          readOnly: src.readOnly,
        });
        openConnectionDialog(created.id);
      } catch (e) {
        toast.error(e);
      }
    },
    [connections, saveConnection, openConnectionDialog],
  );

  const generateTableSql = useCallback(
    async (kindType: "select" | "insert" | "update" | "delete", cid: string, db: string, table: string) => {
      const nodeKind = connections.find((c) => c.id === cid)?.kind ?? "mysql";
      if (kindType === "select") {
        openConsole(cid, db, `${buildSelect({ database: db, table, kind: nodeKind, limit: 500 })};`);
        return;
      }
      try {
        const cols = await explorer.loadColumns(cid, db, table);
        const target = qualify(db, table, nodeKind);
        const colNames = cols.map((c) => quoteIdent(c.name, nodeKind));
        const pks = cols.filter((c) => c.key === "PRI");
        const whereClause =
          pks.length > 0
            ? pks.map((c) => `${quoteIdent(c.name, nodeKind)} = ?`).join(" AND ")
            : `${quoteIdent(cols[0]?.name ?? "id", nodeKind)} = ?`;
        let sql = "";
        if (kindType === "insert") {
          const vals = cols.map(() => "?").join(", ");
          sql = `INSERT INTO ${target} (${colNames.join(", ")}) VALUES (${vals});`;
        } else if (kindType === "update") {
          const nonPk = cols.filter((c) => c.key !== "PRI");
          const sets = (nonPk.length > 0 ? nonPk : cols).map((c) => `${quoteIdent(c.name, nodeKind)} = ?`).join(", ");
          sql = `UPDATE ${target} SET ${sets} WHERE ${whereClause};`;
        } else {
          sql = `DELETE FROM ${target} WHERE ${whereClause};`;
        }
        openConsole(cid, db, sql);
      } catch (e) {
        toast.error(e);
      }
    },
    [connections, explorer, openConsole],
  );

  const copyName = useCallback((name: string) => {
    void writeText(name).catch(() => undefined);
  }, []);

  const buildContextMenuItems = useCallback(
    (node: TreeNode): ContextMenuEntry[] | null => {
      switch (node.kind) {
        case "connection": {
          const connected = runtimeStatus[node.connectionId] === "connected";
          return [
            connected
              ? { label: "Disconnect", onClick: () => void handleDisconnect(node.connectionId) }
              : { label: "Connect", onClick: () => void handleConnect(node.connectionId) },
            { label: "New console", onClick: () => openConsole(node.connectionId, null), disabled: !connected },
            "divider",
            { label: "Edit…", onClick: () => openConnectionDialog(node.connectionId) },
            { label: "Duplicate", onClick: () => void handleDuplicateConnection(node.connectionId) },
            { label: "Refresh", onClick: () => handleRefreshNode(node) },
            { label: "Delete", onClick: () => void handleDeleteConnection(node.connectionId, node.label) },
          ];
        }
        case "database":
          return [
            { label: "New console", onClick: () => openConsole(node.connectionId, node.database!) },
            { label: "Refresh", onClick: () => handleRefreshNode(node) },
            { label: "Copy name", onClick: () => copyName(node.database!) },
          ];
        case "group-keys":
          return [{ label: "Refresh", onClick: () => handleRefreshNode(node) }];
        case "key":
          return [
            {
              label: "Open",
              onClick: () => openKeyData(node.connectionId, node.database!, node.label, node.keyType ?? ""),
            },
            {
              label: "Open in console",
              onClick: () =>
                openConsole(node.connectionId, node.database!, keyPreviewCommand(node.label, node.keyType ?? "")),
            },
            { label: "Copy name", onClick: () => copyName(node.label) },
          ];
        case "table":
        case "view": {
          const nodeKind = connections.find((c) => c.id === node.connectionId)?.kind ?? "mysql";
          return [
            { label: "Open data", onClick: () => openTableData(node.connectionId, node.database!, node.table!) },
            { label: "DDL", onClick: () => openDdl(node.connectionId, node.database!, node.table!) },
            {
              label: "New console",
              onClick: () =>
                openConsole(
                  node.connectionId,
                  node.database!,
                  // buildSelect picks the right row-limit syntax per dialect (LIMIT vs OFFSET/FETCH).
                  `${buildSelect({ database: node.database ?? null, table: node.table!, kind: nodeKind, limit: 500 })};`,
                ),
            },
            {
              label: "Generate SELECT",
              onClick: () => void generateTableSql("select", node.connectionId, node.database!, node.table!),
            },
            {
              label: "Generate INSERT",
              onClick: () => void generateTableSql("insert", node.connectionId, node.database!, node.table!),
            },
            {
              label: "Generate UPDATE",
              onClick: () => void generateTableSql("update", node.connectionId, node.database!, node.table!),
            },
            {
              label: "Generate DELETE",
              onClick: () => void generateTableSql("delete", node.connectionId, node.database!, node.table!),
            },
            "divider",
            { label: "Copy name", onClick: () => copyName(node.table!) },
            { label: "Refresh", onClick: () => handleRefreshNode(node) },
          ];
        }
        default:
          return null;
      }
    },
    [
      connections,
      runtimeStatus,
      handleDisconnect,
      handleConnect,
      openConsole,
      openKeyData,
      openConnectionDialog,
      handleRefreshNode,
      handleDuplicateConnection,
      handleDeleteConnection,
      generateTableSql,
      copyName,
      openTableData,
      openDdl,
    ],
  );

  const handleContextMenu = useCallback(
    (e: React.MouseEvent, node: TreeNode) => {
      const items = buildContextMenuItems(node);
      if (!items) return;
      e.preventDefault();
      handleSelect(node);
      setContextMenu({ x: e.clientX, y: e.clientY, node });
    },
    [buildContextMenuItems, handleSelect],
  );

  const handleKeyDown = useExplorerKeyboard({
    nodes,
    expanded: explorer.expanded,
    selectedKey: explorer.selectedKey,
    virtualizer,
    onSelect: handleSelect,
    onToggleExpand: handleToggleExpand,
    onCollapse: (node) => explorer.toggle(node.key, false),
    onDefaultAction: handleDefaultAction,
    onOpenData: (node) => openTableData(node.connectionId, node.database!, node.table!),
    onOpenDdl: (node) => openDdl(node.connectionId, node.database!, node.table!),
  });

  return {
    explorer,
    nodes,
    parentRef,
    virtualizer,
    contextMenu,
    setContextMenu,
    openConnectionDialog,
    handleSelect,
    handleToggleExpand,
    handleDefaultAction,
    handleRefreshSelected,
    handleContextMenu,
    handleKeyDown,
    buildContextMenuItems,
  };
}
