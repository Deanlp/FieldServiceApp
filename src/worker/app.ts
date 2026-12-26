import { Hono, type MiddlewareHandler } from "hono";
import type { Features } from "../domain/features";
import type { Adapters } from "./adapters";
import { authRoutes, requireUser, type User } from "./auth";
import { biginBackupRoutes, jobFileRoutes } from "./bigin-backup";
import { switchRoutes } from "./switch";
import { biginCopyRoutes } from "./bigin-copy";
import { bookLinkRoutes } from "./book-links";
import { hasOutsideAccounts, type BusinessDb } from "./business";
import type { Env } from "./env";
import { claimRoutes } from "./claim";
import { contactRoutes } from "./contacts";
import type { ReaderTrial } from "./reader-trial";
import { jobReaderRoutes } from "./job-reader";
import { jobRoutes, unlessFromBigin, type JobTransitionListener } from "./jobs";
import { itemRoutes } from "./ledger";
import { logProblem } from "./log";
import { jobMessageRoutes, myMessageRoutes } from "./messages";
import { jobBookRoutes } from "./books";
import { jobPartRoutes, partRoutes } from "./parts";
import { picklistRoutes } from "./picklists";
import { myRoutes } from "./my";
import { jobPhotoRoutes, myPhotoRoutes, photoRoutes } from "./photos";
import { mySeenBeforeRoutes, seenBeforeRoutes } from "./seen-before";
import { onePersonRoutes } from "./one-person";
import { oldRecordRoutes } from "./old-records";
import { testRecordRoutes } from "./test-records";
import { setSecurityHeaders } from "./security-headers";
import { statsRoutes } from "./stats";
import { partnerRoutes, settingsRoutes } from "./settings";
import { jobAssignedRoutes, myTodoRoutes, staffRoutes, todoRoutes } from "./todos";
import { baseAddressRoutes } from "./travel";
import { userRoutes } from "./users";
import { jobVisitRoutes, visitRoutes } from "./visits";
import { jobWarrantyRoutes, warrantyRoutes } from "./warranty";

export interface Clock {
  now(): number;
}

/** Everything the API depends on from outside: adapters for other systems, the clock, and which parts are switched on. */
export type Deps = Adapters & { clock: Clock; features: Features; readerTrial?: ReaderTrial };

export type AppContext = { Bindings: Env; Variables: { deps: Deps; user: User; db: BusinessDb; jobListeners: JobTransitionListener[] } };

/** The routes of each part that can be switched off. `/*` covers the path itself too. */
const FEATURE_ROUTES: Record<keyof Features, string[]> = {
  warranty: ["/warranty/*", "/jobs/:id/warranty"],
  travelKm: ["/settings/base-address", "/visits/:id/km"],
  stats: ["/stats/*"],
  itemSearch: ["/items/*"],
  contactPush: ["/contacts/:id/sync/*"],
  biginCopy: ["/bigin-copy/*"],
  biginBackup: ["/bigin-backup/*"],
  biginSwitch: ["/switch/*"],
  booksLinks: ["/books-links/*"],
  jobReader: ["/job-reader/read"],
  oldRecords: ["/old-records/*", "/contacts/:id/everything"],
};

/** Parts that use the business's own account somewhere else. */
const OUTSIDE = new Set<string>(["contactPush", "itemSearch", "biginCopy", "biginBackup", "biginSwitch", "booksLinks", "jobReader"] satisfies (keyof Features)[]);

const notFound: MiddlewareHandler<AppContext> = async (c) => c.json({ error: "not_found" }, 404);
const withOutsideAccounts: MiddlewareHandler<AppContext> = async (c, next) => (hasOutsideAccounts(c.var.db) ? next() : c.json({ error: "not_found" }, 404));

/** Builds the API. Dependencies are passed in so tests can use recording fakes and a fixed clock. */
export function createApp(deps: Deps) {
  const app = new Hono<AppContext>().basePath("/api");

  // Modules that react to Job status changes register here.
  const jobListeners: JobTransitionListener[] = [];

  app.use(async (c, next) => {
    c.set("deps", deps);
    c.set("jobListeners", jobListeners);
    await next();
    setSecurityHeaders(c.res.headers);
  });

  app.get("/health", async (c) => {
    await c.env.DB.prepare("SELECT 1 FROM business LIMIT 1").first();
    return c.json({ ok: true });
  });

  app.route("/", authRoutes());

  // Everything below needs a signed-in, active user.
  app.use("*", requireUser);
  app.get("/me", (c) => c.json(c.var.user));
  // First, so that a part that is off answers the same to everyone, whatever their role.
  for (const [feature, paths] of Object.entries(FEATURE_ROUTES)) {
    if (!deps.features[feature as keyof Features]) for (const path of paths) app.use(path, notFound);
    else if (OUTSIDE.has(feature)) for (const path of paths) app.use(path, withOutsideAccounts);
  }
  // A Job that is still copied from Bigin can't be changed here, by any route.
  app.use("/jobs/:id/*", unlessFromBigin("job"));
  app.use("/visits/:id/*", unlessFromBigin("visit"));
  app.use("/my/visits/:id/*", unlessFromBigin("visit"));
  app.use("/my/jobs/:id/*", unlessFromBigin("job"));
  app.use("/parts/:id/*", unlessFromBigin("part"));
  app.route("/users", userRoutes());
  app.route("/my", myRoutes());
  app.route("/my", myMessageRoutes());
  app.route("/my", myPhotoRoutes());
  app.route("/my", myTodoRoutes());
  app.route("/my", mySeenBeforeRoutes());
  // Before the routers mounted at "/", whose Office-only guards would otherwise catch /items.
  app.route("/items", itemRoutes());
  app.route("/photos", photoRoutes());
  app.route("/stats", statsRoutes());
  app.route("/contacts", contactRoutes());
  app.route("/contacts", onePersonRoutes());
  app.route("/old-records", oldRecordRoutes());
  app.route("/test-records", testRecordRoutes());
  app.route("/todos", todoRoutes());
  app.route("/staff", staffRoutes());
  app.route("/bigin-copy", biginCopyRoutes());
  app.route("/bigin-backup", biginBackupRoutes());
  app.route("/switch", switchRoutes());
  app.route("/books-links", bookLinkRoutes());
  app.route("/job-reader", jobReaderRoutes());
  app.route("/partners", partnerRoutes());
  app.route("/settings/base-address", baseAddressRoutes());
  app.route("/settings", settingsRoutes());
  app.route("/warranty", warrantyRoutes());
  app.route("/jobs", jobWarrantyRoutes());
  app.route("/jobs", jobVisitRoutes());
  app.route("/jobs", jobPartRoutes());
  app.route("/jobs", jobMessageRoutes());
  app.route("/jobs", jobPhotoRoutes());
  app.route("/jobs", jobFileRoutes());
  app.route("/jobs", jobAssignedRoutes());
  app.route("/jobs", jobBookRoutes());
  // Before the routes for one Job, which would take its name for a number.
  app.route("/jobs", claimRoutes());
  app.route("/jobs", seenBeforeRoutes());
  app.route("/jobs", jobRoutes());
  app.route("/", visitRoutes());
  app.route("/", partRoutes());
  app.route("/picklists", picklistRoutes());

  app.notFound((c) => c.json({ error: "not_found" }, 404));
  app.onError((err, c) => {
    logProblem(`${c.req.method} ${c.req.path.replace(/[0-9a-f-]{36}/g, ":id")}`, err);
    return c.json({ error: "server_error" }, 500);
  });

  return app;
}
