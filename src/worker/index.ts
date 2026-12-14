import type { Ledger } from "./adapters";
import { consoleMailer, resendMailer } from "./adapters/mailer";
import { unconfiguredAdapters } from "./adapters/unconfigured";
import { d1TokenStore, zohoBooksLedger } from "./adapters/zoho-books";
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
      accountsUrl: (env.ZOHO_ACCOUNTS_URL || "https://accounts.zoho.com").replace(/\/+$/, ""),
    },
    d1TokenStore(env.DB),
  );
}

function depsFor(env: Env): Deps {
  const base = unconfiguredAdapters();
  const mailer =
    env.RESEND_API_KEY && env.MAIL_FROM
      ? resendMailer(env.RESEND_API_KEY, env.MAIL_FROM)
      : env.DEV_MAIL_TO_CONSOLE === "true"
        ? consoleMailer()
        : base.mailer;
  return { ...base, mailer, ledger: ledgerFor(env, base.ledger), clock: { now: () => Date.now() } };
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
