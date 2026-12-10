// Mock IPC for UI development in a plain browser (without Tauri): `pnpm dev` and open http://localhost:1420.
// Activated only when window.__TAURI_INTERNALS__ is absent. Not used in the application build.
import { applyRedisMockChanges, mockRedisKeys, runRedisMockQuery } from "./mockRedis";
import type {
  AiChatRequest,
  AiEndpoint,
  AiEvent,
  AiModel,
  AiProtocol,
  ColumnInfo,
  ColumnMeta,
  ConnectionConfig,
  ConnectionInput,
  ExecuteRequest,
  ParamStatement,
  StatementResult,
  TableInfo,
} from "./types";

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

let connections: ConnectionConfig[] = [
  {
    id: "mock-1",
    name: "local (mock)",
    kind: "mysql",
    host: "localhost",
    port: 3306,
    user: "root",
    database: "shop",
    ssl: false,
    sslVerify: true,
    sslCaPath: null,
    color: "#3574f0",
    path: null,
    ssh: null,
    hasPassword: true,
    hasSshSecret: false,
    aiAccess: "schema",
    readOnly: false,
  },
  {
    id: "mock-2",
    name: "prod (mock)",
    kind: "postgres",
    host: "db.example.com",
    port: 5432,
    user: "app",
    database: null,
    ssl: true,
    sslVerify: true,
    sslCaPath: null,
    color: "#e55765",
    path: null,
    ssh: { host: "bastion.example.com", port: 22, user: "deploy", auth: "key", keyPath: "~/.ssh/id_ed25519" },
    hasPassword: false,
    hasSshSecret: true,
    aiAccess: "schema",
    readOnly: false,
  },
  {
    id: "mock-3",
    name: "cache (mock)",
    kind: "redis",
    host: "localhost",
    port: 6379,
    user: "",
    database: "0",
    ssl: false,
    sslVerify: true,
    sslCaPath: null,
    color: "#5fad65",
    path: null,
    ssh: null,
    hasPassword: false,
    hasSshSecret: false,
    aiAccess: "schema",
    readOnly: false,
  },
  {
    id: "mock-4",
    name: "reporting (mock)",
    kind: "mssql",
    host: "localhost",
    port: 1433,
    user: "sa",
    database: null,
    ssl: false,
    sslVerify: true,
    sslCaPath: null,
    color: "#4a9ede",
    path: null,
    ssh: null,
    hasPassword: true,
    hasSshSecret: false,
    aiAccess: "schema",
    readOnly: false,
  },
];

const tables: Record<string, TableInfo[]> = {
  shop: [
    { name: "customers", kind: "table", engine: "InnoDB", rows: 3, comment: "Customers" },
    { name: "orders", kind: "table", engine: "InnoDB", rows: 3, comment: "" },
    { name: "products", kind: "table", engine: "InnoDB", rows: 3, comment: "" },
    { name: "big_table", kind: "table", engine: "InnoDB", rows: 100000, comment: "" },
    { name: "active_customers", kind: "view", engine: null, rows: null, comment: "" },
  ],
  information_schema: [{ name: "TABLES", kind: "view", engine: null, rows: null, comment: "" }],
  // SQL Server: tables are listed schema-qualified (see docs/ARCHITECTURE.md).
  AdventureWorks: [
    { name: "dbo.customers", kind: "table", engine: null, rows: 3, comment: "" },
    { name: "sales.invoice", kind: "table", engine: null, rows: 3, comment: "" },
  ],
};

const col = (
  name: string,
  dataType: string,
  columnType: string,
  key = "",
  nullable = true,
  ordinal = 1,
): ColumnInfo => ({
  name,
  dataType,
  columnType,
  nullable,
  key,
  defaultValue: null,
  extra: key === "PRI" ? "auto_increment" : "",
  comment: "",
  ordinal,
});
const columns: Record<string, ColumnInfo[]> = {
  customers: [
    col("id", "int", "int unsigned", "PRI", false, 1),
    col("email", "varchar", "varchar(255)", "UNI", false, 2),
    col("name", "varchar", "varchar(100)", "", false, 3),
    col("balance", "decimal", "decimal(12,2)", "", false, 4),
    col("birth_date", "date", "date", "", true, 5),
    col("meta", "json", "json", "", true, 6),
  ],
  orders: [
    col("id", "bigint", "bigint", "PRI", false, 1),
    col("customer_id", "int", "int unsigned", "MUL", false, 2),
    col("status", "enum", "enum('new','paid')", "", false, 3),
    col("total", "decimal", "decimal(12,2)", "", false, 4),
  ],
  products: [
    col("id", "int", "int", "PRI", false, 1),
    col("title", "varchar", "varchar(200)", "", false, 2),
    col("price", "decimal", "decimal(10,2)", "", false, 3),
  ],
  big_table: [
    col("id", "int", "int", "PRI", false, 1),
    col("v", "int", "int", "", true, 2),
    col("s", "varchar", "varchar(50)", "", true, 3),
    col("d", "datetime", "datetime", "", true, 4),
  ],
  active_customers: [
    col("id", "int", "int unsigned", "", false, 1),
    col("email", "varchar", "varchar(255)", "", false, 2),
  ],
  "dbo.customers": [
    col("id", "int", "int", "PRI", false, 1),
    col("email", "nvarchar", "nvarchar(255)", "", false, 2),
    col("name", "nvarchar", "nvarchar(100)", "", false, 3),
  ],
  "sales.invoice": [
    col("id", "bigint", "bigint", "PRI", false, 1),
    col("customer_id", "int", "int", "MUL", false, 2),
    col("total", "decimal", "decimal(12,2)", "", false, 3),
  ],
};

const meta = (name: string, typeName: string, extra: Partial<ColumnMeta> = {}): ColumnMeta => ({
  name,
  table: null,
  database: "shop",
  typeName,
  unsigned: false,
  nullable: true,
  primaryKey: false,
  binary: false,
  ...extra,
});

const customerRows = [
  [1, "alice@example.com", "Alice", "100.50", "1990-05-01", '{"vip": true}'],
  [2, "bob@example.com", "Bob", "0.00", null, null],
  [3, "carol@example.com", "Carol", "-12.25", "1985-12-31", "[1,2,3]"],
];

function rowsResult(
  sql: string,
  cols: ColumnMeta[],
  rows: StatementResult["rows"],
  truncated = false,
): StatementResult {
  return {
    sql,
    kind: "rows",
    columns: cols,
    rows,
    truncated,
    affectedRows: 0,
    lastInsertId: null,
    error: null,
    durationMs: Math.round(Math.random() * 40),
  };
}

/** A plausible execution plan for "Optimize query": exercises `formatResultAsText`'s single-column path. */
function explainResult(sql: string): StatementResult {
  const lines = [
    "-> Nested loop inner join  (cost=2.75 rows=3)",
    "    -> Table scan on c  (cost=0.75 rows=3)",
    "    -> Index lookup on o using idx_customer (customer_id=c.id)  (cost=0.55 rows=1)",
  ];
  return rowsResult(
    sql,
    [meta("EXPLAIN", "TEXT", { nullable: false })],
    lines.map((line) => [line]),
  );
}

function runStatement(sql: string, maxRows: number): StatementResult {
  const s = sql.trim().replace(/;$/, "");
  const lower = s.toLowerCase();
  if (lower.startsWith("explain")) {
    return explainResult(sql);
  }
  if (lower.includes("nope")) {
    return {
      sql,
      kind: "error",
      columns: [],
      rows: [],
      truncated: false,
      affectedRows: 0,
      lastInsertId: null,
      error: "[1146] Table 'shop.nope' doesn't exist",
      durationMs: 1,
    };
  }
  if (/^(insert|update|delete|create|drop|alter|use|set)\b/.test(lower)) {
    return {
      sql,
      kind: "affected",
      columns: [],
      rows: [],
      truncated: false,
      affectedRows: lower.startsWith("insert") ? 1 : 3,
      lastInsertId: lower.startsWith("insert") ? 42 : null,
      error: null,
      durationMs: 3,
    };
  }
  if (lower.includes("count(*)")) {
    return rowsResult(
      sql,
      [meta("COUNT(*)", "BIGINT", { nullable: false })],
      [[lower.includes("big_table") ? 100000 : 3]],
    );
  }
  if (lower.includes("big_table")) {
    const offset = Number(/offset\s+(\d+)/.exec(lower)?.[1] ?? 0);
    const limit = Math.min(maxRows, Number(/limit\s+(\d+)/.exec(lower)?.[1] ?? maxRows));
    const rows = Array.from({ length: limit }, (_, i) => {
      const id = offset + i + 1;
      return [id, id * 7, `row-${id}`, `2024-01-01 12:${String(id % 60).padStart(2, "0")}:00`];
    });
    return rowsResult(
      sql,
      [
        meta("id", "INT", { primaryKey: true, nullable: false, table: "big_table" }),
        meta("v", "INT", { table: "big_table" }),
        meta("s", "VARCHAR", { table: "big_table" }),
        meta("d", "DATETIME", { table: "big_table" }),
      ],
      rows,
      offset + limit < 100000,
    );
  }
  return rowsResult(
    sql,
    [
      meta("id", "INT", { primaryKey: true, nullable: false, unsigned: true, table: "customers" }),
      meta("email", "VARCHAR", { nullable: false, table: "customers" }),
      meta("name", "VARCHAR", { nullable: false, table: "customers" }),
      meta("balance", "DECIMAL", { nullable: false, table: "customers" }),
      meta("birth_date", "DATE", { table: "customers" }),
      meta("meta", "JSON", { table: "customers" }),
    ],
    customerRows,
  );
}

// --- AI assistant ------------------------------------------------------------
// In-memory key store and a fake streaming answer, realistic enough to demo the AI assistant UI
// in `pnpm dev` without a real backend. Resets on reload; not used in the application build.

const aiKeys = new Map<string, string>();
const aiCancelled = new Set<string>();

function fakeAiModels(protocol: AiProtocol): AiModel[] {
  const models: AiModel[] =
    protocol === "anthropic"
      ? [
          { id: "claude-haiku-4-5", name: "Claude Haiku 4.5" },
          { id: "claude-opus-5", name: "Claude Opus 5" },
          { id: "claude-sonnet-5", name: "Claude Sonnet 5" },
        ]
      : [
          { id: "gpt-4o", name: null },
          { id: "gpt-5", name: null },
          { id: "gpt-5-mini", name: null },
          { id: "text-embedding-3-small", name: null },
        ];
  return [...models].sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * A short, plausible inline-completion suggestion for the browser demo: looks at the keyword right
 * before the `<CURSOR>` marker in the request and continues with something that keyword would
 * plausibly be followed by. Good enough to show ghost text moving as you type; not a real model.
 */
function fakeInlineCompletion(userMessage: string): string {
  const cursorIndex = userMessage.indexOf("<CURSOR>");
  const before = (cursorIndex === -1 ? userMessage : userMessage.slice(0, cursorIndex)).trimEnd();
  const keyword = /\b(SELECT|FROM|WHERE|JOIN|ORDER BY|GROUP BY|AND|OR)\s*$/i.exec(before)?.[1]?.toUpperCase();
  switch (keyword) {
    case "SELECT":
      return "id, name, email";
    case "FROM":
      return "customers";
    case "WHERE":
    case "AND":
    case "OR":
      return "id = 1";
    case "JOIN":
      return "orders o ON o.customer_id = c.id";
    case "ORDER BY":
      return "id DESC";
    case "GROUP BY":
      return "id";
    default:
      return before.endsWith(",") ? "name" : "";
  }
}

/**
 * A realistic side-chat answer for the browser demo: prose plus a fenced code block and, for SQL
 * connections, a small Markdown table — exercises MarkdownView's code block (Copy/Insert) and table
 * rendering. `system` is the chat system prompt (`buildChatSystemPrompt`), which fences SQL in the
 * connection's query language, so a Redis chat gets a `redis` block instead of `sql` + a table.
 */
function fakeChatAnswer(system: string): string {
  if (system.includes("```redis")) {
    return [
      "That reads the value stored for that key. For example:",
      "",
      "```redis",
      "GET user:1001",
      "```",
      "",
      "If the key holds a hash instead, use `HGETALL user:1001` to see all its fields.",
    ].join("\n");
  }
  return [
    "Here's a query for that, along with the tables it touches:",
    "",
    "```sql",
    "SELECT c.id, c.name, SUM(o.total) AS total_spent",
    "FROM customers c",
    "JOIN orders o ON o.customer_id = c.id",
    "GROUP BY c.id, c.name",
    "ORDER BY total_spent DESC",
    "LIMIT 5;",
    "```",
    "",
    "| Table | Rows | Notes |",
    "|---|---:|---|",
    "| `customers` | 3 | primary key `id` |",
    "| `orders` | 3 | indexed on `customer_id, status` |",
    "",
    "Let me know if you'd like it filtered to a date range.",
  ].join("\n");
}

/** A plausible answer for the console's "Generate SQL" / "Fix with AI" actions. */
function fakeAiAnswer(request: AiChatRequest): string {
  if (/SQL autocomplete engine/.test(request.system)) {
    return fakeInlineCompletion(request.messages[request.messages.length - 1]?.content ?? "");
  }
  if (request.system.includes("chatting with a developer")) {
    return fakeChatAnswer(request.system);
  }
  if (/```redis|redis assistant/i.test(request.system)) {
    return "```redis\nGET user:1001\n```";
  }
  return [
    "```sql",
    "SELECT c.id, c.name, SUM(o.total) AS total_spent",
    "FROM customers c",
    "JOIN orders o ON o.customer_id = c.id",
    "GROUP BY c.id, c.name",
    "ORDER BY total_spent DESC",
    "LIMIT 5;",
    "```",
  ].join("\n");
}

/**
 * Mock streamer used instead of the real Channel-based `ai_chat` in the browser: streams the fake
 * answer a few characters at a time, honoring `aiCancel` the same way the backend does (an
 * in-flight request rejects with "Cancelled").
 */
export async function mockAiChat(request: AiChatRequest, onEvent: (event: AiEvent) => void): Promise<string> {
  aiCancelled.delete(request.requestId);
  const text = fakeAiAnswer(request);
  const chunkSize = 4;
  let sent = "";
  for (let i = 0; i < text.length; i += chunkSize) {
    await delay(30);
    if (aiCancelled.delete(request.requestId)) {
      throw new Error("Cancelled");
    }
    const chunk = text.slice(i, i + chunkSize);
    sent += chunk;
    onEvent({ kind: "delta", text: chunk });
  }
  onEvent({ kind: "done", stopReason: "end_turn" });
  return sent;
}

export async function mockInvoke<T>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
  await delay(cmd === "connect" ? 400 : 60);
  const a = args as Record<string, string>;
  switch (cmd) {
    case "list_connections":
      return connections as T;
    case "save_connection": {
      const input = args.input as ConnectionInput;
      const existing = input.id ? connections.find((c) => c.id === input.id) : undefined;
      const sameSshAuth = existing?.ssh != null && input.ssh != null && existing.ssh.auth === input.ssh.auth;
      const saved: ConnectionConfig = {
        id: input.id ?? `mock-${Date.now()}`,
        name: input.name,
        kind: input.kind,
        host: input.host,
        port: input.port,
        user: input.user,
        database: input.database,
        ssl: input.ssl,
        sslVerify: input.sslVerify,
        sslCaPath: input.sslCaPath,
        color: input.color,
        path: input.path,
        ssh: input.ssh,
        hasPassword: input.savePassword && (!!input.password || (existing?.hasPassword ?? false)),
        hasSshSecret:
          input.ssh !== null &&
          input.ssh.auth !== "agent" &&
          input.savePassword &&
          (!!input.sshSecret || (sameSshAuth && (existing?.hasSshSecret ?? false))),
        aiAccess: input.aiAccess,
        readOnly: input.readOnly,
      };
      connections = connections.some((c) => c.id === saved.id)
        ? connections.map((c) => (c.id === saved.id ? saved : c))
        : [...connections, saved];
      return saved as T;
    }
    case "delete_connection":
      connections = connections.filter((c) => c.id !== a.id);
      return undefined as T;
    case "test_connection":
    case "connect":
      return { serverVersion: "8.0.44-mock", connectionId: 7 } as T;
    case "disconnect":
    case "close_session":
    case "cancel_query":
    case "clear_history":
      return undefined as T;
    case "export_query":
    case "export_rows":
      throw new Error("Export to file is not available in the browser mock");
    case "count_query":
      await delay(400);
      return 12345 as T;
    case "list_databases": {
      const conn = connections.find((c) => c.id === a.connectionId);
      if (conn?.kind === "redis" || conn?.kind === "valkey") {
        return Array.from({ length: 16 }, (_, i) => String(i)) as T;
      }
      if (conn?.kind === "mssql") {
        return ["master", "AdventureWorks"] as T;
      }
      return ["information_schema", "shop"] as T;
    }
    case "list_tables":
      return (tables[a.database] ?? []) as T;
    case "list_keys":
      return mockRedisKeys(a.database, String(args.pattern ?? "*"), Number(args.limit ?? 1000)) as T;
    case "list_columns":
      return (columns[a.table] ?? []) as T;
    case "list_indexes":
      return (
        a.table === "orders"
          ? [
              { name: "PRIMARY", unique: true, columns: ["id"], indexType: "BTREE" },
              { name: "idx_customer", unique: false, columns: ["customer_id", "status"], indexType: "BTREE" },
            ]
          : [{ name: "PRIMARY", unique: true, columns: ["id"], indexType: "BTREE" }]
      ) as T;
    case "list_foreign_keys":
      return (
        a.table === "orders"
          ? [
              {
                name: "fk_orders_customer",
                columns: ["customer_id"],
                refDatabase: "shop",
                refTable: "customers",
                refColumns: ["id"],
                onUpdate: "RESTRICT",
                onDelete: "CASCADE",
              },
            ]
          : []
      ) as T;
    case "get_table_ddl":
      return `CREATE TABLE \`${a.table}\` (\n  \`id\` int NOT NULL AUTO_INCREMENT,\n  PRIMARY KEY (\`id\`)\n) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4` as T;
    case "execute_query": {
      const req = args.request as ExecuteRequest;
      const execConn = connections.find((c) => c.id === req.connectionId)?.kind;
      if (execConn === "redis" || execConn === "valkey") {
        return runRedisMockQuery(req.sql, req.database ?? "0") as T;
      }
      if (req.sql.toLowerCase().includes("sleep")) await delay(5000);
      const parts = req.sql
        .split(";")
        .map((p) => p.trim())
        .filter(Boolean);
      const out: StatementResult[] = [];
      for (const p of parts) {
        const r = runStatement(p, req.maxRows);
        out.push(r);
        if (r.kind === "error" && req.stopOnError) break;
      }
      return out as T;
    }
    case "apply_changes": {
      const applyConn = connections.find((c) => c.id === a.connectionId)?.kind;
      if (applyConn === "redis" || applyConn === "valkey") {
        const affectedRows = applyRedisMockChanges(args.statements as ParamStatement[]);
        return { affectedRows, durationMs: 12 } as T;
      }
      return { affectedRows: (args.statements as unknown[]).length, durationMs: 12 } as T;
    }
    case "list_history":
      return [] as T;
    case "ai_key_status": {
      const providerIds = args.providerIds as string[];
      return Object.fromEntries(providerIds.map((id) => [id, aiKeys.has(id)])) as T;
    }
    case "ai_set_key": {
      const apiKey = String(args.apiKey ?? "").trim();
      if (apiKey) aiKeys.set(a.providerId, apiKey);
      else aiKeys.delete(a.providerId);
      return undefined as T;
    }
    case "ai_delete_key":
      aiKeys.delete(a.providerId);
      return undefined as T;
    case "ai_list_models": {
      const endpoint = args.endpoint as AiEndpoint;
      await delay(300);
      if (endpoint.apiKey !== null && endpoint.apiKey.trim() === "") {
        throw new Error("401 Unauthorized: invalid API key");
      }
      return fakeAiModels(endpoint.protocol) as T;
    }
    case "ai_cancel":
      aiCancelled.add(a.requestId);
      return undefined as T;
    default:
      throw new Error(`mock: unknown command ${cmd}`);
  }
}
