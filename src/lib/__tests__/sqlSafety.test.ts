import { describe, expect, it } from "vitest";
import { dangerousSqlReason, isWriteSql } from "../sqlSafety";

describe("isWriteSql", () => {
  it("allows SELECT / EXPLAIN / SHOW / WITH ... SELECT", () => {
    expect(isWriteSql("SELECT * FROM users", "postgres")).toBe(false);
    expect(isWriteSql("/* comment */ WITH cte AS (SELECT 1) SELECT * FROM cte", "postgres")).toBe(false);
    expect(isWriteSql("SHOW TABLES; EXPLAIN SELECT 1", "mysql")).toBe(false);
  });

  it("blocks DML and DDL statements including CTE writes", () => {
    expect(isWriteSql("INSERT INTO t VALUES (1)", "mysql")).toBe(true);
    expect(isWriteSql("-- comment\nUPDATE users SET active = false WHERE id = 1", "postgres")).toBe(true);
    expect(isWriteSql("DELETE FROM users WHERE id = 1", "sqlite")).toBe(true);
    expect(isWriteSql("WITH d AS (DELETE FROM logs RETURNING id) SELECT * FROM d", "postgres")).toBe(true);
    expect(isWriteSql("DROP TABLE users", "mysql")).toBe(true);
  });

  it("distinguishes Redis read vs write commands", () => {
    expect(isWriteSql("GET mykey\nHGETALL h", "redis")).toBe(false);
    expect(isWriteSql("SET mykey val", "redis")).toBe(true);
    expect(isWriteSql("DEL mykey", "valkey")).toBe(true);
  });
});

describe("dangerousSqlReason", () => {
  it("flags DROP, TRUNCATE, DELETE/UPDATE without WHERE, and Redis FLUSH*", () => {
    expect(dangerousSqlReason("DROP TABLE orders", "postgres")).toContain("DROP");
    expect(dangerousSqlReason("TRUNCATE TABLE orders", "mysql")).toContain("TRUNCATE");
    expect(dangerousSqlReason("DELETE FROM orders", "postgres")).toContain("no WHERE");
    expect(dangerousSqlReason("UPDATE orders SET status = 'paid'", "mysql")).toContain("no WHERE");
    expect(dangerousSqlReason("FLUSHALL", "redis")).toContain("FLUSHALL");
  });

  it("ignores WHERE inside string literals and allows safe WHERE queries", () => {
    expect(dangerousSqlReason("DELETE FROM logs WHERE id = 5", "postgres")).toBeNull();
    expect(dangerousSqlReason("UPDATE logs SET msg = 'where is it'", "postgres")).toContain("no WHERE");
  });
});
