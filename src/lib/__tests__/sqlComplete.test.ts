import { describe, expect, it } from "vitest";
import { extractReferencedTables, wordAtCursor } from "../sqlComplete";

describe("extractReferencedTables", () => {
  it("matches referenced tables by whole identifier without false substring matches", () => {
    const known = ["users", "user_roles", "orders", "dbo.customers"];
    const sql = "SELECT u.id FROM users u JOIN dbo.customers c ON c.id = u.customer_id";
    expect(extractReferencedTables(sql, known)).toEqual(["users", "dbo.customers"]);
  });

  it("matches schema-qualified table by short name too", () => {
    expect(extractReferencedTables("SELECT * FROM customers", ["dbo.customers"])).toEqual(["dbo.customers"]);
  });
});

describe("wordAtCursor", () => {
  it("extracts plain and schema-qualified identifiers and strips quotes", () => {
    expect(wordAtCursor("SELECT * FROM users WHERE id = 1", 16)).toBe("users");
    expect(wordAtCursor('SELECT * FROM "public"."orders"', 25)).toBe("public.orders");
    expect(wordAtCursor("SELECT * FROM [dbo].[Invoice]", 22)).toBe("dbo.Invoice");
    expect(wordAtCursor("   ", 1)).toBeNull();
  });
});
