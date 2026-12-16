import { Hono } from "hono";
import type { Adapters } from "./adapters";
import { authRoutes, requireUser, type User } from "./auth";
import type { Env } from "./env";
import { contactRoutes } from "./contacts";
import { jobRoutes, type JobTransitionListener } from "./jobs";
import { itemRoutes } from "./ledger";
import { liveRoutes } from "./live";
import { jobPartRoutes, partRoutes } from "./parts";
import { picklistRoutes } from "./picklists";
import { myRoutes } from "./my";
import { photoRoutes } from "./photos";
import { statsRoutes } from "./stats";
import { settingsRoutes } from "./travel";
import { userRoutes } from "./users";
import { jobVisitRoutes, visitRoutes } from "./visits";
import { jobWarrantyRoutes, warrantyRoutes } from "./warranty";

export interface Clock {
  now(): number;
}

/** Everything the API depends on from outside: adapters for other systems, and the clock. */
export type Deps = Adapters & { clock: Clock };

export type AppContext = { Bindings: Env; Variables: { deps: Deps; user: User; jobListeners: JobTransitionListener[] } };

/** Builds the API. Dependencies are passed in so tests can use recording fakes and a fixed clock. */
export function createApp(deps: Deps) {
  const app = new Hono<AppContext>().basePath("/api");

  // Modules that react to Job status changes register here (Partner Updates, claim readiness, ...).
  const jobListeners: JobTransitionListener[] = [];

  app.use(async (c, next) => {
    c.set("deps", deps);
    c.set("jobListeners", jobListeners);
    await next();
  });

  app.get("/health", async (c) => {
    const row = await c.env.DB.prepare("SELECT value FROM app_setting WHERE key = 'app_name'").first<{
      value: string;
    }>();
    return c.json({ ok: true, appName: row?.value ?? null });
  });

  app.route("/", authRoutes());

  // Everything below needs a signed-in, active user.
  app.use("*", requireUser);
  app.get("/me", (c) => c.json(c.var.user));
  app.route("/users", userRoutes());
  app.route("/my", myRoutes());
  // Before the routers mounted at "/", whose Office-only guards would otherwise catch /items.
  app.route("/items", itemRoutes());
  app.route("/photos", photoRoutes());
  app.route("/stats", statsRoutes());
  app.route("/contacts", contactRoutes());
  app.route("/settings", settingsRoutes());
  app.route("/warranty", warrantyRoutes());
  app.route("/jobs", jobWarrantyRoutes());
  app.route("/jobs", jobVisitRoutes());
  app.route("/jobs", jobPartRoutes());
  app.route("/jobs", jobRoutes());
  app.route("/", visitRoutes());
  app.route("/", liveRoutes());
  app.route("/", partRoutes());
  app.route("/picklists", picklistRoutes());

  app.notFound((c) => c.json({ error: "not_found" }, 404));

  return app;
}
