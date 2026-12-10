import { writeText } from "@tauri-apps/plugin-clipboard-manager";
import { useCallback, useEffect, useState } from "react";
import * as api from "../../api/commands";
import { actionTitle } from "../../lib/keymap";
import { selectConnectionKind, useConnectionsStore } from "../../store/connectionsStore";
import { selectResolvedTheme, useSettingsStore } from "../../store/settingsStore";
import type { DdlTab as DdlTabModel } from "../../store/tabsStore";
import { toast } from "../../store/toastStore";
import { SqlEditor } from "../editor/SqlEditor";

/** Table DDL (SHOW CREATE TABLE) — read-only, with refresh and copy buttons. */
export function TableDdlTab({ tab, active }: { tab: DdlTabModel; active: boolean }) {
  const connect = useConnectionsStore((s) => s.connect);
  const kind = useConnectionsStore(selectConnectionKind(tab.connectionId));
  const theme = useSettingsStore(selectResolvedTheme);
  const fontSize = useSettingsStore((s) => s.editorFontSize);
  const [ddl, setDdl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadToken, setReloadToken] = useState(0);

  const reload = useCallback(() => setReloadToken((t) => t + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadToken forces a refetch on demand
  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setError(null);
      try {
        if (useConnectionsStore.getState().runtime[tab.connectionId]?.status !== "connected") {
          await connect(tab.connectionId);
        }
        const text = await api.getTableDdl(tab.connectionId, tab.database, tab.table);
        if (!cancelled) setDdl(text);
      } catch (e) {
        if (!cancelled) {
          setError(String(e));
          toast.error(e);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tab.connectionId, tab.database, tab.table, connect, reloadToken]);

  async function handleCopy() {
    try {
      await writeText(ddl);
    } catch {
      await navigator.clipboard?.writeText(ddl).catch(() => undefined);
    }
    toast.success("Copied to clipboard");
  }

  return (
    <div className="ddl-tab" style={{ display: active ? "flex" : "none" }}>
      <div className="ddl-toolbar">
        <button type="button" className="icon" onClick={reload} title={actionTitle("refresh", "Refresh DDL")}>
          ↻
        </button>
        <button type="button" className="outline" onClick={() => void handleCopy()} disabled={!ddl}>
          Copy
        </button>
        {loading && <span className="muted">Loading…</span>}
      </div>
      <div className="ddl-body">
        {error ? (
          <div className="results-error text-select" style={{ padding: 16 }}>
            <div>{error}</div>
            <button type="button" className="outline" style={{ marginTop: 10 }} onClick={reload}>
              Retry
            </button>
          </div>
        ) : (
          <SqlEditor
            kind={kind}
            value={ddl}
            onChange={() => undefined}
            onExecute={() => undefined}
            readOnly
            fontSize={fontSize}
            theme={theme}
          />
        )}
      </div>
    </div>
  );
}
