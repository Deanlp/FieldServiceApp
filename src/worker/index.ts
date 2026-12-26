import { FEATURES } from "../domain/features";
import type { Crm, Ledger } from "./adapters";
import { biginCrm } from "./adapters/bigin";
import { geoapifyDistance } from "./adapters/geoapify";
import { consoleMailer, resendMailer } from "./adapters/mailer";
import { unconfiguredAdapters } from "./adapters/unconfigured";
import { zohoBooksLedger } from "./adapters/zoho-books";
import { askWorkersAi, READER_MODELS, workersAiReader } from "./adapters/workers-ai";
import { d1TokenStore } from "./adapters/zoho-oauth";
import { createApp, type Deps } from "./app";
import type { Env } from "./env";
import { runScheduled } from "./scheduled";

/** Zoho Books, once its secrets are set on the Worker (see README, "Connect Zoho Books"). */
function ledgerFor(env: Env, fallback: Ledger): Ledger {
  if (!env.ZOHO_CLIENT_ID || !env.ZOHO_CLIENT_SECRET || !env.ZOHO_REFRESH_TOKEN || !env.ZOHO_ORGANIZATION_ID) return fallback;
  return zohoBooksLedger(
    {
      clientId: env.ZOHO_CLIENT_ID,
      clientSecret: env.ZOHO_CLIENT_SECRET,
      refreshToken: env.ZOHO_REFRESH_TOKEN,
      organizationId: env.ZOHO_ORGANIZATION_ID,
      accountsUrl: accountsUrl(env),
    },
    d1TokenStore(env.DB, "zoho_books"),
  );
}

/** Bigin, once its refresh token is set: it is only read. It can share the Zoho Books Self Client (see README, "Connect Bigin"). */
function crmFor(env: Env, fallback: Crm): Crm {
  const clientId = env.BIGIN_CLIENT_ID || env.ZOHO_CLIENT_ID;
  const clientSecret = env.BIGIN_CLIENT_SECRET || env.ZOHO_CLIENT_SECRET;
  if (!clientId || !clientSecret || !env.BIGIN_REFRESH_TOKEN) return fallback;
  return biginCrm({ clientId, clientSecret, refreshToken: env.BIGIN_REFRESH_TOKEN, accountsUrl: accountsUrl(env) }, d1TokenStore(env.DB, "bigin"));
}

const accountsUrl = (env: Env) => (env.ZOHO_ACCOUNTS_URL || "https://accounts.zoho.com").replace(/\/+$/, "");

function depsFor(env: Env): Deps {
  const base = unconfiguredAdapters();
  const { AI: ai, JOB_READER_MODEL: model } = env;
  const mailer =
    env.RESEND_API_KEY && env.MAIL_FROM
      ? resendMailer(env.RESEND_API_KEY, env.MAIL_FROM)
      : env.DEV_MAIL_TO_CONSOLE === "true"
        ? consoleMailer()
        : base.mailer;
  return { ...base, mailer, ledger: ledgerFor(env, base.ledger), crm: crmFor(env, base.crm),
    distance: env.GEOAPIFY_API_KEY ? geoapifyDistance({ apiKey: env.GEOAPIFY_API_KEY }) : base.distance,
    jobReader: ai && model ? workersAiReader(ai, model) : base.jobReader,
    readerTrial: ai && { models: READER_MODELS, ask: (m, question) => askWorkersAi(ai, m, question) },
    clock: { now: () => Date.now() }, features: FEATURES };
}

let app: ReturnType<typeof createApp> | undefined;

export default {
  fetch(request, env, ctx) {
    app ??= createApp(depsFor(env));
    return app.fetch(request, env, ctx);
  },

  async scheduled(controller, env) {
    await runScheduled(controller.cron, env, depsFor(env));
  },
} satisfies ExportedHandler<Env>;
