import { describe, expect, it } from "vitest";
import { parseConnectionUrl } from "../connectionUrl";

describe("parseConnectionUrl", () => {
  it("parses PostgreSQL URL with credentials, database, and sslmode", () => {
    expect(parseConnectionUrl("postgresql://app:p%40ss@db.example.com:5433/shop?sslmode=verify-full")).toEqual({
      ok: true,
      value: {
        kind: "postgres",
        host: "db.example.com",
        port: "5433",
        user: "app",
        password: "p@ss",
        database: "shop",
        ssl: true,
        sslVerify: true,
        name: "db.example.com/shop",
      },
    });
  });

  it("parses rediss:// and SQLite URLs", () => {
    expect(parseConnectionUrl("rediss://:secret@cache.internal/2")).toEqual({
      ok: true,
      value: {
        kind: "redis",
        host: "cache.internal",
        port: "6379",
        user: "",
        password: "secret",
        database: "2",
        ssl: true,
        sslVerify: undefined,
        name: "cache.internal/2",
      },
    });
    expect(parseConnectionUrl("sqlite:///tmp/app.db")).toEqual({
      ok: true,
      value: { kind: "sqlite", path: "/tmp/app.db", name: "app.db" },
    });
  });

  it("rejects invalid or unsupported URLs", () => {
    expect(parseConnectionUrl("")).toEqual({ ok: false, error: "Enter a connection URL" });
    expect(parseConnectionUrl("oracle://host/db")).toEqual({ ok: false, error: "Unsupported scheme: oracle://" });
  });
});
