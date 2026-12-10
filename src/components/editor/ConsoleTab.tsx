import type { SQLNamespace } from "@codemirror/lang-sql";
import type { EditorView } from "@codemirror/view";
import { save } from "@tauri-apps/plugin-dialog";
import { writeTextFile } from "@tauri-apps/plugin-fs";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import * as api from "../../api/commands";
import type { ExecuteRequest, StatementResult } from "../../api/types";
import { explainSqlFor } from "../../lib/ai/explain";
import { gatherSchemaContext } from "../../lib/ai/gather";
import { buildInlineSystemPrompt, buildInlineUserMessage, cleanCompletion } from "../../lib/ai/inline";
import { dispatchCommand, registerCommand } from "../../lib/commandBus";
import { commandAtCursor } from "../../lib/commandSplit";
import { dialectFor } from "../../lib/dialect";
import { registerConsoleEditor } from "../../lib/editorRegistry";
import { newId } from "../../lib/ids";
import { actionTitle } from "../../lib/keymap";
import { extractReferencedTables, wordAtCursor } from "../../lib/sqlComplete";
import { formatSql } from "../../lib/sqlFormat";
import { dangerousSqlReason, isWriteSql } from "../../lib/sqlSafety";
import { splitOptionsFor, statementAtCursor } from "../../lib/sqlSplit";
import { getInlineAiConfig, useAiStore } from "../../store/aiStore";
import {
  selectConnectionAiAccess,
  selectConnectionKind,
  selectConnectionReadOnly,
  useConnectionsStore,
} from "../../store/connectionsStore";
import { useExplorerStore } from "../../store/explorerStore";
import { selectResolvedTheme, useSettingsStore } from "../../store/settingsStore";
import { type CursorPosition, useStatusStore } from "../../store/statusStore";
import type { ConsoleTab as ConsoleTabModel } from "../../store/tabsStore";
import { useTabsStore } from "../../store/tabsStore";
import { toast } from "../../store/toastStore";
import { ResultsPanel } from "../grid/ResultsPanel";
import { AiAssistBar } from "./AiAssistBar";
import { AiMenuButton } from "./AiMenuButton";
import type { InlineCompletionSource } from "./inlineCompletion";
import { SqlEditor } from "./SqlEditor";
import { useAiAssist } from "./useAiAssist";
import { useAiChatActions } from "./useAiChatActions";

/** SQL console tab: toolbar (run / cancel / database), editor on top, results below. */
export function ConsoleTab({ tab, active }: { tab: ConsoleTabModel; active: boolean }) {
  const updateConsole = useTabsStore((s) => s.updateConsole);
  const openTableData = useTabsStore((s) => s.openTableData);
  const openDdl = useTabsStore((s) => s.openDdl);
  const setTabDirty = useTabsStore((s) => s.setTabDirty);
  const setTabRunning = useTabsStore((s) => s.setTabRunning);
  const connect = useConnectionsStore((s) => s.connect);
  const kind = useConnectionsStore(selectConnectionKind(tab.connectionId));
  const aiAccess = useConnectionsStore(selectConnectionAiAccess(tab.connectionId));
  const readOnly = useConnectionsStore(selectConnectionReadOnly(tab.connectionId));
  const runtimeStatus = useConnectionsStore((s) => s.runtime[tab.connectionId]?.status ?? "disconnected");
  const databases = useExplorerStore((s) => s.databases[tab.connectionId]);
  const loadDatabases = useExplorerStore((s) => s.loadDatabases);
  const tables = useExplorerStore((s) => s.tables);
  const columnsCache = useExplorerStore((s) => s.columns);
  const loadTables = useExplorerStore((s) => s.loadTables);
  const loadColumns = useExplorerStore((s) => s.loadColumns);
  const maxRows = useSettingsStore((s) => s.maxRows);
  const editorFontSize = useSettingsStore((s) => s.editorFontSize);
  const theme = useSettingsStore(selectResolvedTheme);
  const setStatusMessage = useStatusStore((s) => s.setMessage);
  const setStatusCursor = useStatusStore((s) => s.setCursor);
  const isRedis = dialectFor(kind).queryLanguage === "redis";
  const supportsTx = !isRedis && kind !== "clickhouse";
  const serverVersion = useConnectionsStore((s) => s.runtime[tab.connectionId]?.serverInfo?.serverVersion);
  const aiInlineEnabled = useSettingsStore((s) => s.aiInlineEnabled);
  const aiProviderId = useSettingsStore((s) => s.aiProviderId);
  const aiModels = useSettingsStore((s) => s.aiModels);
  const aiInlineModels = useSettingsStore((s) => s.aiInlineModels);
  const aiKeyStatus = useAiStore((s) => s.keyStatus);

  const editorRef = useRef<EditorView | null>(null);
  const [localSql, setLocalSql] = useState(tab.sql);
  const [savedFileSql, setSavedFileSql] = useState<string | null>(tab.filePath ? tab.sql : null);
  const [manualTx, setManualTx] = useState(false);
  const [inTransaction, setInTransaction] = useState(false);
  const [redisKeys, setRedisKeys] = useState<string[]>([]);
  const [results, setResults] = useState<StatementResult[]>([]);
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const [elapsedMs, setElapsedMs] = useState<number | null>(null);
  const currentQueryId = useRef<string | null>(null);
  const saveTimer = useRef<number | undefined>(undefined);
  const lastCursorRef = useRef<CursorPosition | null>(null);

  const aiAssist = useAiAssist({
    connectionId: tab.connectionId,
    database: tab.database,
    kind,
    aiAccess,
    serverVersion,
    editorRef,
  });

  const aiChatActions = useAiChatActions({
    connectionId: tab.connectionId,
    database: tab.database,
    sessionId: tab.sessionId,
    kind,
    aiAccess,
    serverVersion,
    editorRef,
  });

  // Makes this console's editor reachable from outside the tab tree (the AI chat panel's
  // "Insert into console") without prop-drilling the view through the whole tab hierarchy.
  useEffect(() => {
    const view = editorRef.current;
    if (!view) return;
    return registerConsoleEditor(tab.id, view);
  }, [tab.id]);

  // Persist the editor text to tabsStore with a delay so the store is not updated on every keystroke.
  useEffect(() => {
    window.clearTimeout(saveTimer.current);
    saveTimer.current = window.setTimeout(() => updateConsole(tab.id, { sql: localSql }), 300);
    return () => window.clearTimeout(saveTimer.current);
  }, [localSql, tab.id, updateConsole]);

  useEffect(() => {
    setTabRunning(tab.id, running);
    return () => setTabRunning(tab.id, false);
  }, [tab.id, running, setTabRunning]);

  useEffect(() => {
    const dirty = inTransaction || (tab.filePath ? localSql !== savedFileSql : false);
    setTabDirty(tab.id, dirty);
    return () => setTabDirty(tab.id, false);
  }, [tab.id, tab.filePath, localSql, savedFileSql, inTransaction, setTabDirty]);

  useEffect(() => {
    if (!active) {
      setStatusCursor(null);
      return;
    }
    if (lastCursorRef.current) setStatusCursor(lastCursorRef.current);
    return () => setStatusCursor(null);
  }, [active, setStatusCursor]);

  const handleCursorChange = useCallback(
    (pos: CursorPosition) => {
      lastCursorRef.current = pos;
      if (active) setStatusCursor(pos);
    },
    [active, setStatusCursor],
  );

  useEffect(() => {
    if (runtimeStatus === "connected") loadDatabases(tab.connectionId).catch(() => undefined);
  }, [runtimeStatus, tab.connectionId, loadDatabases]);

  // Load tables for the active database; eagerly load columns for <=150 tables, or lazily as typed for larger schemas.
  useEffect(() => {
    if (!tab.database || runtimeStatus !== "connected" || isRedis) return;
    const db = tab.database;
    loadTables(tab.connectionId, db)
      .then((list) => {
        if (list.length <= 150) {
          for (const t of list) loadColumns(tab.connectionId, db, t.name).catch(() => undefined);
        }
      })
      .catch(() => undefined);
  }, [tab.connectionId, tab.database, runtimeStatus, isRedis, loadTables, loadColumns]);

  // Lazy column loading for large schemas (> 150 tables) based on tables referenced in the editor.
  useEffect(() => {
    if (!tab.database || runtimeStatus !== "connected" || isRedis) return;
    const db = tab.database;
    const list = tables[`${tab.connectionId}/${db}`];
    if (!list || list.length <= 150) return;
    const timer = window.setTimeout(() => {
      const refs = extractReferencedTables(
        localSql,
        list.map((t) => t.name),
      );
      for (const name of refs) {
        if (!columnsCache[`${tab.connectionId}/${db}/${name}`]) {
          loadColumns(tab.connectionId, db, name).catch(() => undefined);
        }
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [localSql, tab.connectionId, tab.database, runtimeStatus, isRedis, tables, columnsCache, loadColumns]);

  // Redis/Valkey: key names of the current database for autocomplete (not cached in explorerStore —
  // this list only feeds the editor and uses its own limit).
  useEffect(() => {
    if (!isRedis || !tab.database || runtimeStatus !== "connected") return;
    const db = tab.database;
    api
      .listKeys(tab.connectionId, db, "*", 500)
      .then((listing) => setRedisKeys(listing.keys.map((k) => k.name)))
      .catch(() => undefined);
  }, [isRedis, tab.connectionId, tab.database, runtimeStatus]);

  const schema = useMemo<SQLNamespace | undefined>(() => {
    if (!tab.database) return undefined;
    if (isRedis) {
      const result: Record<string, string[]> = {};
      for (const name of redisKeys) result[name] = [];
      return result;
    }
    const result: Record<string, SQLNamespace> = {};
    const currentList = tables[`${tab.connectionId}/${tab.database}`] ?? [];
    for (const t of currentList) {
      const cols = columnsCache[`${tab.connectionId}/${tab.database}/${t.name}`];
      result[t.name] = cols ? cols.map((c) => c.name) : [];
    }
    for (const db of databases ?? []) {
      const dbTables = tables[`${tab.connectionId}/${db}`];
      if (!dbTables || dbTables.length === 0) continue;
      const ns: Record<string, string[]> = {};
      for (const t of dbTables) {
        const cols = columnsCache[`${tab.connectionId}/${db}/${t.name}`];
        ns[t.name] = cols ? cols.map((c) => c.name) : [];
      }
      result[db] = ns;
    }
    return result;
  }, [tables, columnsCache, databases, tab.connectionId, tab.database, isRedis, redisKeys]);

  // Schema context for inline completion (aiAccess "schema" only): refreshes when the tables or
  // editor text changes (debounced) so tables beyond the first 40 are included when referenced.
  const tableNamesKey = useMemo(() => {
    if (!tab.database) return "";
    const list = tables[`${tab.connectionId}/${tab.database}`];
    return list ? list.map((t) => t.name).join(",") : "";
  }, [tables, tab.connectionId, tab.database]);

  const [inlineSchema, setInlineSchema] = useState("");
  // biome-ignore lint/correctness/useExhaustiveDependencies: tableNamesKey and localSql trigger a debounced refresh
  useEffect(() => {
    if (aiAccess !== "schema" || isRedis || !tab.database) {
      setInlineSchema("");
      return;
    }
    let cancelled = false;
    const db = tab.database;
    const timer = window.setTimeout(() => {
      gatherSchemaContext(tab.connectionId, db, localSql)
        .then((ctx) => {
          if (!cancelled) setInlineSchema(ctx);
        })
        .catch(() => {
          if (!cancelled) setInlineSchema("");
        });
    }, 500);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [aiAccess, isRedis, tab.connectionId, tab.database, tableNamesKey, localSql]);
  const inlineSchemaRef = useRef(inlineSchema);
  inlineSchemaRef.current = inlineSchema;

  const warnedInlineErrors = useRef<Set<string>>(new Set());

  const inlineRequest = useCallback(
    async (prefix: string, suffix: string, signal: AbortSignal): Promise<string> => {
      const config = getInlineAiConfig();
      if ("error" in config) return "";

      const dialect = dialectFor(kind);
      const system = buildInlineSystemPrompt({
        dialectLabel: dialect.label,
        serverVersion,
        database: tab.database,
        schema: aiAccess === "schema" ? inlineSchemaRef.current : undefined,
      });
      const message = buildInlineUserMessage(prefix, suffix);
      const requestId = newId();
      const onAbort = () => {
        api.aiCancel(requestId).catch(() => undefined);
      };
      signal.addEventListener("abort", onAbort);

      try {
        const full = await api.aiChat(
          {
            requestId,
            endpoint: config.endpoint,
            model: config.model,
            system,
            messages: [{ role: "user", content: message }],
            maxTokens: 256,
          },
          () => undefined,
        );
        return cleanCompletion(full, prefix, suffix);
      } catch (e) {
        const message = e instanceof Error ? e.message : String(e);
        if (message !== "Cancelled" && !warnedInlineErrors.current.has(message)) {
          warnedInlineErrors.current.add(message);
          console.warn("Inline completion request failed:", message);
        }
        return "";
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
    [kind, serverVersion, tab.database, aiAccess],
  );

  // Reactive mirror of getInlineAiConfig()'s "is anything usable configured" check, so the source is
  // only wired up (and the extension armed) once a provider/key/model are actually in place.
  // biome-ignore lint/correctness/useExhaustiveDependencies: intentionally keyed on the settings/key-status slices it reads via getState(), not referenced directly
  const aiConfigured = useMemo(
    () => !("error" in getInlineAiConfig()),
    [aiProviderId, aiModels, aiInlineModels, aiKeyStatus],
  );

  const inlineSource: InlineCompletionSource | null = useMemo(() => {
    if (!aiInlineEnabled || isRedis || aiAccess === "off" || !aiConfigured) return null;
    return { request: inlineRequest };
  }, [aiInlineEnabled, isRedis, aiAccess, aiConfigured, inlineRequest]);

  const ensureConnected = useCallback(async () => {
    if (useConnectionsStore.getState().runtime[tab.connectionId]?.status !== "connected") {
      await connect(tab.connectionId);
    }
  }, [connect, tab.connectionId]);

  const runSql = useCallback(
    async (sql: string, rowsLimit: number, opts?: { skipSafetyCheck?: boolean; skipAutoBegin?: boolean }) => {
      if (!sql.trim() || runningRef.current) return;
      if (!opts?.skipSafetyCheck) {
        if (readOnly && isWriteSql(sql, kind)) {
          toast.error("Read-only connection: write statements are blocked");
          return;
        }
        if (!readOnly) {
          const danger = dangerousSqlReason(sql, kind);
          if (danger && !window.confirm(`${danger} Execute anyway?`)) return;
        }
      }
      runningRef.current = true;
      setRunning(true);
      try {
        await ensureConnected();
      } catch (e) {
        runningRef.current = false;
        setRunning(false);
        toast.error(e);
        return;
      }
      const queryId = newId();
      currentQueryId.current = queryId;
      const started = performance.now();
      try {
        if (supportsTx && manualTx && !inTransaction && !opts?.skipAutoBegin) {
          const beginSql = kind === "mssql" ? "BEGIN TRANSACTION" : "BEGIN";
          const beginRes = await api.executeQuery({
            connectionId: tab.connectionId,
            sessionId: tab.sessionId,
            queryId: newId(),
            sql: beginSql,
            maxRows: 1,
            database: tab.database,
            stopOnError: true,
          });
          if (beginRes[0]?.kind === "error") {
            toast.error(beginRes[0].error ?? "Failed to begin transaction");
            return;
          }
          setInTransaction(true);
        }

        const request: ExecuteRequest = {
          connectionId: tab.connectionId,
          sessionId: tab.sessionId,
          queryId,
          sql,
          maxRows: rowsLimit,
          database: tab.database,
          stopOnError: true,
        };
        const res = await api.executeQuery(request);
        setResults(res);
        const totalRows = res.reduce((sum, r) => sum + (r.kind === "rows" ? r.rows.length : r.affectedRows), 0);
        const totalMs = Math.round(performance.now() - started);
        setStatusMessage(`${totalRows} rows in ${totalMs} ms`);
        const firstError = res.find((r) => r.kind === "error");
        if (firstError) toast.error(firstError.error ?? "Execution error");
      } catch (e) {
        setResults([
          {
            sql,
            kind: "error",
            columns: [],
            rows: [],
            truncated: false,
            affectedRows: 0,
            lastInsertId: null,
            error: String(e),
            durationMs: 0,
          },
        ]);
        toast.error(e);
      } finally {
        runningRef.current = false;
        setRunning(false);
        setElapsedMs(Math.round(performance.now() - started));
        currentQueryId.current = null;
      }
    },
    [
      ensureConnected,
      tab.connectionId,
      tab.sessionId,
      tab.database,
      setStatusMessage,
      readOnly,
      kind,
      supportsTx,
      manualTx,
      inTransaction,
    ],
  );

  const selectedOrCursorSql = useCallback((): string => {
    const view = editorRef.current;
    const text = view ? view.state.doc.toString() : localSql;
    const sel = view?.state.selection.main;
    if (sel && !sel.empty) return text.slice(sel.from, sel.to);
    const pos = sel ? sel.head : text.length;
    if (isRedis) return commandAtCursor(text, pos)?.sql ?? "";
    return statementAtCursor(text, pos, splitOptionsFor(kind))?.sql ?? "";
  }, [localSql, isRedis, kind]);

  const handleExecute = useCallback(
    (mode: "current" | "all") => {
      if (runningRef.current) return;
      const view = editorRef.current;
      const text = view ? view.state.doc.toString() : localSql;
      const sel = view?.state.selection.main;
      const sqlToRun = sel && !sel.empty ? text.slice(sel.from, sel.to) : mode === "all" ? text : selectedOrCursorSql();
      if (!sqlToRun.trim()) return;
      void runSql(sqlToRun, maxRows);
    },
    [localSql, maxRows, runSql, selectedOrCursorSql],
  );

  const handleExplain = useCallback(() => {
    const stmtSql = selectedOrCursorSql().trim();
    if (!stmtSql) {
      toast.info("Place the cursor on a statement to explain");
      return;
    }
    const explainSql = explainSqlFor(kind, stmtSql, serverVersion);
    if (!explainSql) {
      toast.info(`Native EXPLAIN is not available for ${dialectFor(kind).label} or this statement`);
      return;
    }
    void runSql(explainSql, maxRows, { skipSafetyCheck: true });
  }, [selectedOrCursorSql, kind, serverVersion, runSql, maxRows]);

  const handleFormatSql = useCallback(() => {
    const view = editorRef.current;
    if (!view) {
      setLocalSql((prev) => formatSql(prev, kind));
      return;
    }
    const sel = view.state.selection.main;
    const from = sel.empty ? 0 : sel.from;
    const to = sel.empty ? view.state.doc.length : sel.to;
    const source = view.state.sliceDoc(from, to);
    const formatted = formatSql(source, kind);
    if (formatted !== source) {
      view.dispatch({ changes: { from, to, insert: formatted } });
    }
  }, [kind]);

  const handleCommit = useCallback(async () => {
    if (!inTransaction) return;
    await runSql("COMMIT", 1, { skipSafetyCheck: true, skipAutoBegin: true });
    setInTransaction(false);
  }, [inTransaction, runSql]);

  const handleRollback = useCallback(async () => {
    if (!inTransaction) return;
    await runSql("ROLLBACK", 1, { skipSafetyCheck: true, skipAutoBegin: true });
    setInTransaction(false);
  }, [inTransaction, runSql]);

  const navigateSymbolAtCursor = useCallback(
    (target: "data" | "ddl"): boolean => {
      const view = editorRef.current;
      if (!view?.hasFocus) return false;
      const ident = wordAtCursor(view.state.doc.toString(), view.state.selection.main.head);
      if (!ident) return false;
      const candidates: { db: string; table: string }[] = [];
      if (tab.database) {
        for (const t of tables[`${tab.connectionId}/${tab.database}`] ?? []) {
          candidates.push({ db: tab.database, table: t.name });
        }
      }
      for (const db of databases ?? []) {
        if (db === tab.database) continue;
        for (const t of tables[`${tab.connectionId}/${db}`] ?? []) {
          candidates.push({ db, table: t.name });
        }
      }
      const lower = ident.toLowerCase();
      const match = candidates.find((c) => {
        const full = `${c.db}.${c.table}`.toLowerCase();
        return c.table.toLowerCase() === lower || full === lower;
      });
      if (!match) return false;
      if (target === "ddl") openDdl(tab.connectionId, match.db, match.table);
      else openTableData(tab.connectionId, match.db, match.table);
      return true;
    },
    [tab.connectionId, tab.database, tables, databases, openDdl, openTableData],
  );

  const handleCancel = useCallback(() => {
    if (currentQueryId.current) {
      api.cancelQuery(tab.connectionId, currentQueryId.current).catch(() => undefined);
    }
  }, [tab.connectionId]);

  const handleSaveFile = useCallback(async () => {
    const content = editorRef.current ? editorRef.current.state.doc.toString() : localSql;
    try {
      let targetPath = tab.filePath ?? null;
      if (!targetPath) {
        const chosen = await save({
          defaultPath: `${tab.title}.sql`,
          filters: [{ name: "SQL files", extensions: ["sql"] }],
        });
        if (!chosen) return;
        targetPath = chosen;
      }
      await writeTextFile(targetPath, content);
      const title = targetPath.split(/[/\\]/).pop() || tab.title;
      updateConsole(tab.id, { sql: content, filePath: targetPath, title });
      setSavedFileSql(content);
      toast.success(`Saved ${title}`);
    } catch (e) {
      toast.error(e);
    }
  }, [localSql, tab.filePath, tab.id, tab.title, updateConsole]);

  // Menu items and global shortcuts reach the active console through the command bus.
  useEffect(() => {
    if (!active) return;
    const offs = [
      registerCommand("executeStatement", () => {
        if (running) return false;
        handleExecute("current");
      }),
      registerCommand("executeScript", () => {
        if (running) return false;
        handleExecute("all");
      }),
      registerCommand("cancelQuery", () => {
        if (!running) return false;
        handleCancel();
      }),
      registerCommand("saveSqlFile", () => {
        void handleSaveFile();
      }),
      registerCommand("formatSql", () => {
        handleFormatSql();
      }),
      registerCommand("explainStatement", () => {
        if (running) return false;
        handleExplain();
      }),
      registerCommand("goToDdl", () => navigateSymbolAtCursor("ddl")),
      registerCommand("openTableData", () => navigateSymbolAtCursor("data")),
      registerCommand("aiGenerate", () => {
        if (aiAccess === "off") return false;
        aiAssist.openGenerate();
      }),
      registerCommand("aiExplain", () => {
        if (aiAccess === "off") return false;
        aiChatActions.explain();
      }),
      registerCommand("aiOptimize", () => {
        if (aiAccess === "off") return false;
        aiChatActions.optimize();
      }),
    ];
    return () => {
      for (const off of offs) off();
    };
  }, [
    active,
    running,
    handleExecute,
    handleCancel,
    handleSaveFile,
    handleFormatSql,
    handleExplain,
    navigateSymbolAtCursor,
    aiAccess,
    aiAssist.openGenerate,
    aiChatActions.explain,
    aiChatActions.optimize,
  ]);

  const handleLoadMore = useCallback(
    async (index: number) => {
      const r = results[index];
      if (!r || runningRef.current) return;
      const nextLimit = Math.min(Math.max(r.rows.length * 2, maxRows * 2), 20000);
      runningRef.current = true;
      setRunning(true);
      const queryId = newId();
      currentQueryId.current = queryId;
      const started = performance.now();
      try {
        await ensureConnected();
        const res = await api.executeQuery({
          connectionId: tab.connectionId,
          sessionId: tab.sessionId,
          queryId,
          sql: r.sql,
          maxRows: nextLimit,
          database: tab.database,
          stopOnError: true,
        });
        const replacement = res[0];
        if (replacement) {
          setResults((prev) => prev.map((item, i) => (i === index ? replacement : item)));
          const count = replacement.kind === "rows" ? replacement.rows.length : replacement.affectedRows;
          setStatusMessage(`${count} rows in ${Math.round(performance.now() - started)} ms`);
          if (replacement.kind === "error") toast.error(replacement.error ?? "Execution error");
        }
      } catch (e) {
        toast.error(e);
      } finally {
        runningRef.current = false;
        setRunning(false);
        setElapsedMs(Math.round(performance.now() - started));
        currentQueryId.current = null;
      }
    },
    [results, maxRows, ensureConnected, tab.connectionId, tab.sessionId, tab.database, setStatusMessage],
  );

  const handleDatabaseChange = useCallback(
    (db: string) => {
      if (inTransaction && !window.confirm("Switching databases will roll back the active transaction. Continue?")) {
        return;
      }
      const nextDb = db || null;
      setInTransaction(false);
      updateConsole(tab.id, { database: nextDb });
      if (useConnectionsStore.getState().runtime[tab.connectionId]?.status === "connected") {
        // Recreate the tab's dedicated session on the next query so every engine applies the new database/schema cleanly.
        void api.closeSession(tab.connectionId, tab.sessionId).catch(() => undefined);
      }
    },
    [tab.id, tab.connectionId, tab.sessionId, inTransaction, updateConsole],
  );

  const handleFixError = useCallback(
    (index: number) => {
      const r = results[index];
      if (r?.kind !== "error") return;
      aiAssist.openFix({ sql: r.sql, error: r.error ?? "Unknown error" });
    },
    [results, aiAssist.openFix],
  );

  return (
    <div className="console-tab" style={{ display: active ? "flex" : "none" }}>
      <div className="console-toolbar">
        <button
          type="button"
          onClick={() => handleExecute("current")}
          disabled={running}
          title={actionTitle("executeStatement", "Run")}
        >
          ▶ Run
        </button>
        <button
          type="button"
          onClick={() => handleExecute("all")}
          disabled={running}
          title={actionTitle("executeScript", "Run all")}
        >
          ▶▶ Run all
        </button>
        {running && (
          <button type="button" onClick={handleCancel} title={actionTitle("cancelQuery", "Cancel")}>
            ■ Cancel
          </button>
        )}
        {!isRedis && kind !== "mssql" && (
          <button
            type="button"
            className="outline"
            onClick={handleExplain}
            disabled={running}
            title="Show execution plan (EXPLAIN)"
          >
            Explain
          </button>
        )}
        {!isRedis && (
          <button
            type="button"
            className="outline"
            onClick={handleFormatSql}
            title={actionTitle("formatSql", "Format SQL")}
          >
            Format
          </button>
        )}
        {supportsTx && (
          <>
            <div className="sep" />
            <button
              type="button"
              className="outline"
              disabled={inTransaction}
              onClick={() => setManualTx((m) => !m)}
              title={
                inTransaction
                  ? "Commit or rollback the open transaction first"
                  : manualTx
                    ? "Manual transactions (BEGIN before first statement)"
                    : "Auto-commit mode"
              }
            >
              Tx: {manualTx ? "Manual" : "Auto"}
            </button>
            {inTransaction && (
              <>
                <button type="button" className="primary" disabled={running} onClick={() => void handleCommit()}>
                  Commit
                </button>
                <button type="button" className="outline" disabled={running} onClick={() => void handleRollback()}>
                  Rollback
                </button>
              </>
            )}
          </>
        )}
        <div className="sep" />
        <select
          value={tab.database ?? ""}
          onChange={(e) => handleDatabaseChange(e.target.value)}
          disabled={dialectFor(kind).fileBased}
          title={dialectFor(kind).fileBased ? "File-based connection" : "Current database"}
        >
          <option value="">(no database)</option>
          {(databases ?? []).map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <AiMenuButton
          disabled={aiAccess === "off"}
          disabledReason="AI assistant is off for this connection"
          mainButtonTitle={actionTitle("aiGenerate", "Generate SQL with AI")}
          onGenerate={aiAssist.openGenerate}
          onExplain={aiChatActions.explain}
          onOptimize={aiChatActions.optimize}
          onOpenChat={() => useSettingsStore.getState().setAiChatOpen(true)}
          optimizing={aiChatActions.optimizing}
        />
        <div className="sep" />
        <button
          type="button"
          className="outline"
          onClick={() => dispatchCommand("openSqlFile")}
          title={actionTitle("openSqlFile", "Open SQL file")}
        >
          Open
        </button>
        <button
          type="button"
          className="outline"
          onClick={() => void handleSaveFile()}
          title={actionTitle("saveSqlFile", "Save SQL file")}
        >
          Save
        </button>
        <div className="spacer" />
        <div className="status">
          {running && <span className="spinner" />}
          <span>{running ? "Running…" : elapsedMs !== null ? `${elapsedMs} ms` : ""}</span>
        </div>
      </div>
      <AiAssistBar api={aiAssist} />
      <div className="console-split">
        <Group orientation="vertical" id="console-split">
          <Panel defaultSize="60%" minSize="15%">
            <SqlEditor
              kind={kind}
              value={localSql}
              onChange={setLocalSql}
              onExecute={handleExecute}
              schema={schema}
              fontSize={editorFontSize}
              theme={theme}
              editorRef={editorRef}
              inlineSource={inlineSource}
              onCursorChange={handleCursorChange}
            />
          </Panel>
          <Separator className="resize-handle horizontal" />
          <Panel minSize="15%">
            <ResultsPanel
              results={results}
              kind={kind}
              onLoadMore={handleLoadMore}
              session={{ connectionId: tab.connectionId, sessionId: tab.sessionId, database: tab.database }}
              onFixError={aiAccess === "off" || isRedis ? undefined : handleFixError}
            />
          </Panel>
        </Group>
      </div>
    </div>
  );
}
