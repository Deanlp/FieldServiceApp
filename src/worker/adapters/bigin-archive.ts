import { CrmError, type ArchiveModule, type BiginArchive, type StreamedFile } from "./index";
import { TIMEOUT_MS, zohoOAuth, type TokenStore, type ZohoOAuthConfig } from "./zoho-oauth";

/** The most that Bigin gives at a time to a question in its query language. */
export const ARCHIVE_PAGE = 200;
/** A photo is a few megabytes, and Bigin's own line can be slow. */
const FILE_TIMEOUT_MS = 90_000;

/**
 * Reads everything in Bigin for the backup (ADR 0029), and only reads. Two of its questions go as a POST, because Bigin takes them no other
 * way: a SELECT in its query language, and "make an export". Neither changes a record, and the key has reading scopes only, so Bigin itself
 * refuses anything else. Never add a call that writes.
 *
 * Notes and files are asked for with a SELECT, by id. Bigin's pages say that it doesn't cover those two. It does: tried on the live account
 * on 26 December 2026, with ids and sizes only. Should Bigin stop that, the backup stops with Bigin's own words on the screen.
 */
export function biginArchive(config: ZohoOAuthConfig, store: TokenStore, opts: { fetch?: typeof fetch; now?: () => number } = {}): BiginArchive {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? (() => Date.now());
  const fail = (message: string, retryable: boolean) => new CrmError(message, retryable);
  const oauth = zohoOAuth(config, store, { fetch: doFetch, now, service: "Bigin", fail });

  async function send(path: string, init: { method: "GET" } | { method: "POST"; json: unknown }, timeout = TIMEOUT_MS): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      const t = await oauth.token();
      let res: Response;
      try {
        res = await doFetch(`${t.apiDomain}${path}`, {
          method: init.method,
          headers: { authorization: `Zoho-oauthtoken ${t.accessToken}`, ...("json" in init && { "content-type": "application/json" }) },
          body: "json" in init ? JSON.stringify(init.json) : undefined,
          signal: AbortSignal.timeout(timeout),
        });
      } catch (e) {
        throw fail(`Couldn't reach Bigin: ${e instanceof Error ? e.message : String(e)}`, true);
      }
      if (res.status === 401 && attempt === 0) {
        await oauth.invalidate();
        continue;
      }
      return res;
    }
  }
  async function refused(res: Response): Promise<{ code: string; message: string }> {
    const body = (await res.json().catch(() => ({}))) as { message?: unknown; code?: unknown };
    const code = typeof body.code === "string" ? body.code : "";
    return { code, message: `Bigin: ${typeof body.message === "string" ? body.message : `HTTP ${res.status}`}${code && ` (${code})`}` };
  }
  const refusal = async (res: Response) => (await refused(res)).message;
  const again = (res: Response) => res.status === 429 || res.status >= 500;
  async function ask(...request: Parameters<typeof send>): Promise<Record<string, unknown>> {
    const res = await send(...request);
    if (res.status === 204) return {};
    if (!res.ok) throw fail(await refusal(res), again(res));
    return (await res.json().catch(() => ({}))) as Record<string, unknown>;
  }
  const select = async (query: string) => ((await ask("/bigin/v2/coql", { method: "POST", json: { select_query: query } })).data ?? []) as Record<string, unknown>[];
  /** Ids are numbers, and anything else would end up in the question. */
  const after = (id: string | null) => {
    if (id !== null && !/^\d+$/.test(id)) throw fail("Bigin: an id that isn't a number", false);
    return id === null ? "id is not null" : `id > ${id}`;
  };
  const streamed = (res: Response): StreamedFile => {
    const length = Number(res.headers.get("content-length") ?? NaN);
    // The length of a packed answer isn't that of the file.
    return { body: res.body!, size: Number.isInteger(length) && !res.headers.get("content-encoding") ? length : null };
  };
  const time = (v: unknown) => {
    const t = Date.parse(String(v ?? ""));
    return Number.isNaN(t) ? 0 : t;
  };
  const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));
  const idOf = (v: unknown) => text((v as { id?: unknown } | null | undefined)?.id ?? (typeof v === "object" ? "" : v));
  const moduleOf = (v: unknown) => {
    const name = text(v) === "Deals" || text(v) === "Potentials" ? "Pipelines" : text(v);
    return /^[A-Za-z_]+$/.test(name) ? (name as ArchiveModule) : null;
  };

  return {
    ready: true,
    async count(module) {
      const { count } = await ask(`/bigin/v2/${module}/actions/count`, { method: "GET" });
      return typeof count === "number" ? count : Number(count ?? 0);
    },
    async startExport(module) {
      // Without a list of fields, all of them are in it.
      const body = await ask("/bigin/bulk/v2/read", { method: "POST", json: { query: { module, page: 1 }, file_type: "csv" } });
      const id = text((body.data as { details?: { id?: unknown } }[] | undefined)?.[0]?.details?.id);
      if (!/^\d+$/.test(id)) throw fail(`Bigin: no export of ${module} was started`, false);
      return id;
    },
    async exported(id) {
      const body = await ask(`/bigin/bulk/v2/read/${id}`, { method: "GET" });
      const job = (body.data as { state?: unknown; result?: { count?: unknown; more_records?: unknown } }[] | undefined)?.[0];
      const state = text(job?.state).toUpperCase();
      if (state === "COMPLETED") {
        // One export holds 200 000 records. The app isn't made for more than that.
        if (job?.result?.more_records === true) throw fail("Bigin: there are more records than one export holds", false);
        return { count: Number(job?.result?.count ?? 0) };
      }
      if (["ADDED", "QUEUED", "IN PROGRESS"].includes(state)) return null;
      throw fail(`Bigin: the export ended as ${state || "unknown"}`, false);
    },
    async exportFile(id) {
      const res = await send(`/bigin/bulk/v2/read/${id}/result`, { method: "GET" }, FILE_TIMEOUT_MS);
      if (!res.ok || !res.body) throw fail(await refusal(res), again(res));
      return streamed(res);
    },
    async notes(from) {
      const rows = await select(`select id, Note_Title, Note_Content, Parent_Id, $se_module, Created_Time, Modified_Time, Created_By from Notes where ${after(from)} order by id asc limit ${ARCHIVE_PAGE}`);
      return rows.map((r) => ({
        id: text(r.id), module: moduleOf(r.$se_module), recordId: idOf(r.Parent_Id), title: text(r.Note_Title), content: text(r.Note_Content),
        madeAt: text(r.Created_Time), changedAt: text(r.Modified_Time), by: text((r.Created_By as { name?: unknown } | null)?.name) || idOf(r.Created_By),
      }));
    },
    async files(from) {
      const rows = await select(`select id, File_Name, Size, Created_Time, Parent_Id, $se_module from Attachments where ${after(from)} order by id asc limit ${ARCHIVE_PAGE}`);
      return rows.map((r) => ({ id: text(r.id), name: text(r.File_Name) || "No name", size: Number(r.Size ?? 0) || 0, madeAt: time(r.Created_Time), module: moduleOf(r.$se_module), recordId: idOf(r.Parent_Id) }));
    },
    async file({ module, recordId, id }) {
      const res = await send(`/bigin/v2/${module}/${encodeURIComponent(recordId)}/Attachments/${encodeURIComponent(id)}`, { method: "GET" }, FILE_TIMEOUT_MS);
      if (res.ok && res.body && res.status !== 204) return streamed(res);
      if (res.status === 204) return { gone: "Bigin has nothing under it" };
      const { code, message } = await refused(res);
      // Only about this one file. Anything else, such as a key that may not read, is about all of them.
      if (res.status === 404 || (res.status === 400 && /^(INVALID_(DATA|ID|MODULE)|NOT_SUPPORTED)$/.test(code))) return { gone: message };
      throw fail(message, again(res));
    },
  };
}
