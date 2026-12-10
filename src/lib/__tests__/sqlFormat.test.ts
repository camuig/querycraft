import { describe, expect, it } from "vitest";
import { formatSql } from "../sqlFormat";

describe("formatSql", () => {
  it("uppercases keywords and splits major clauses with indentation", () => {
    const input =
      "select u.id, u.name from users u left join orders o on o.user_id = u.id where u.active = true and o.total > 10 order by u.id desc limit 50;";
    expect(formatSql(input, "postgres")).toBe(
      [
        "SELECT u.id,",
        "  u.name",
        "FROM users u",
        "LEFT JOIN orders o",
        "ON o.user_id = u.id",
        "WHERE u.active = TRUE",
        "  AND o.total > 10",
        "ORDER BY u.id DESC",
        "LIMIT 50;",
      ].join("\n"),
    );
  });

  it("preserves string literals and comments untouched", () => {
    const input = "select 'select from where' as txt /* keep me */ from t -- end comment\nwhere id = 1";
    const formatted = formatSql(input, "mysql");
    expect(formatted).toContain("'select from where'");
    expect(formatted).toContain("/* keep me */");
    expect(formatted).toContain("-- end comment");
  });

  it("separates multiple statements with a blank line", () => {
    const input = "select 1; update t set a = 2 where id = 1;";
    expect(formatSql(input, "mysql")).toBe(["SELECT 1;", "", "UPDATE t", "SET a = 2", "WHERE id = 1;"].join("\n"));
  });

  it("keeps function calls without a space before parentheses", () => {
    expect(formatSql("select count(*), coalesce(name, 'x') from users", "postgres")).toBe(
      ["SELECT count(*),", "  coalesce(name, 'x')", "FROM users"].join("\n"),
    );
  });
});
