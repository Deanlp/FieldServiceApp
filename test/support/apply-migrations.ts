import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { beforeEach } from "vitest";
import { FIRST_BUSINESS } from "../../src/worker/business";

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);

// Each test starts from an empty database (the first business and its pick-lists are kept).
const KEEP = new Set(["d1_migrations", "business", "picklist_item"]);
beforeEach(async () => {
  const { results } = await env.DB.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'",
  ).all<{ name: string }>();
  const tables = results.map((r) => r.name).filter((n) => !KEEP.has(n));
  await env.DB.batch([
    env.DB.prepare("PRAGMA defer_foreign_keys = ON"),
    ...tables.map((t) => env.DB.prepare(`DELETE FROM "${t}"`)),
    // Businesses a test added go, with their lists.
    env.DB.prepare("DELETE FROM picklist_item WHERE business_id != ?").bind(FIRST_BUSINESS),
    env.DB.prepare("DELETE FROM business WHERE id != ?").bind(FIRST_BUSINESS),
  ]);
});
