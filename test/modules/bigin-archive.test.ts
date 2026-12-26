import { describe, expect, it } from "vitest";
import { biginArchive } from "../../src/worker/adapters/bigin-archive";
import type { AccessToken, TokenStore } from "../../src/worker/adapters/zoho-oauth";

/** The real adapter against a scripted `fetch`. Not a substitute for a check against the live account (README, "Bring the photos across"). */

type Reply = { status?: number; body?: unknown; raw?: string };
function setup(...replies: Reply[]) {
  const seen: { method: string; path: string; body: any }[] = [];
  let token: AccessToken | null = null;
  const store: TokenStore = { get: async () => token, put: async (t) => void (token = t) };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    if (url.pathname === "/oauth/v2/token") return Response.json({ access_token: "tok", api_domain: "https://www.zohoapis.com", expires_in: 3600 });
    seen.push({ method: init?.method ?? "GET", path: url.pathname + url.search, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    const { status = 200, body, raw } = replies.shift() ?? { status: 204 };
    return status === 204 ? new Response(null, { status }) : raw !== undefined ? new Response(raw, { status, headers: { "content-length": String(raw.length) } }) : Response.json(body, { status });
  }) as typeof globalThis.fetch;
  return { archive: biginArchive({ clientId: "cid", clientSecret: "secret", refreshToken: "refresh", accountsUrl: "https://accounts.zoho.com" }, store, { fetch, now: () => 1_000_000 }), seen };
}
const PHOTO = { module: "Events", recordId: "20", id: "30" } as const;

describe("reading everything in Bigin", () => {
  it("only asks: every question is a GET, a SELECT or a request for an export", async () => {
    const { archive, seen } = setup(
      { body: { count: 12 } }, { body: { data: [{ status: "success", details: { id: "77" } }] } }, { body: { data: [{ state: "IN PROGRESS" }] } },
      { body: { data: [{ state: "COMPLETED", result: { count: 12, more_records: false } }] } }, { raw: "PK" }, { status: 204 }, { status: 204 }, { raw: "photo" },
    );
    expect(await archive.count("Pipelines")).toBe(12);
    expect(await archive.startExport("Pipelines")).toBe("77");
    expect([await archive.exported("77"), await archive.exported("77")]).toEqual([null, { count: 12 }]);
    expect((await archive.exportFile("77")).size).toBe(2);
    expect([await archive.notes(null), await archive.files("5")]).toEqual([[], []]);
    expect(await new Response(((await archive.file(PHOTO)) as { body: ReadableStream }).body).text()).toBe("photo");
    expect(seen.map((s) => `${s.method} ${s.path}`)).toEqual([
      "GET /bigin/v2/Pipelines/actions/count", "POST /bigin/bulk/v2/read", "GET /bigin/bulk/v2/read/77", "GET /bigin/bulk/v2/read/77", "GET /bigin/bulk/v2/read/77/result",
      "POST /bigin/v2/coql", "POST /bigin/v2/coql", "GET /bigin/v2/Events/20/Attachments/30",
    ]);
    expect(seen[1]!.body).toEqual({ query: { module: "Pipelines", page: 1 }, file_type: "csv" });
    expect(seen[5]!.body.select_query).toBe("select id, Note_Title, Note_Content, Parent_Id, $se_module, Created_Time, Modified_Time, Created_By from Notes where id is not null order by id asc limit 200");
    expect(seen[6]!.body.select_query).toBe("select id, File_Name, Size, Created_Time, Parent_Id, $se_module from Attachments where id > 5 order by id asc limit 200");
  });

  it("knows what a file and a note are on, by either of Bigin's names for a job", async () => {
    const { archive } = setup(
      { body: { data: [{ id: "1", File_Name: "a.jpg", Size: "120", Created_Time: "2026-11-02T10:00:00+02:00", Parent_Id: { id: "9", name: "Somebody" }, $se_module: "Deals" }, { id: 2, Parent_Id: "8" }] } },
      { body: { data: [{ id: "3", Note_Content: "Gate sticks", Parent_Id: { id: "9" }, $se_module: "Contacts", Created_Time: "2026-11-02T10:00:00+02:00", Created_By: { name: "Office", id: "4" } }] } },
    );
    expect(await archive.files(null)).toEqual([
      { id: "1", name: "a.jpg", size: 120, madeAt: Date.parse("2026-11-02T08:00:00Z"), module: "Pipelines", recordId: "9" },
      { id: "2", name: "No name", size: 0, madeAt: 0, module: null, recordId: "8" },
    ]);
    expect(await archive.notes(null)).toMatchObject([{ id: "3", module: "Contacts", recordId: "9", title: "", content: "Gate sticks", by: "Office" }]);
  });

  it("tells one file that is gone from a key that may read none", async () => {
    const { archive } = setup({ status: 404, body: { code: "INVALID_URL_PATTERN", message: "wrong" } }, { status: 204 }, { status: 400, body: { code: "AUTHORIZATION_FAILED", message: "no privilege" } }, { status: 429, body: {} });
    expect(await archive.file(PHOTO)).toEqual({ gone: "Bigin: wrong (INVALID_URL_PATTERN)" });
    expect(await archive.file(PHOTO)).toEqual({ gone: "Bigin has nothing under it" });
    await expect(archive.file(PHOTO)).rejects.toMatchObject({ message: "Bigin: no privilege (AUTHORIZATION_FAILED)", retryable: false });
    await expect(archive.file(PHOTO)).rejects.toMatchObject({ retryable: true });
  });

  it("stops when an export fails, and never puts anything but an id in a question", async () => {
    const { archive, seen } = setup({ body: { data: [{ state: "FAILED" }] } });
    await expect(archive.exported("77")).rejects.toThrow("the export ended as FAILED");
    await expect(archive.files("1 or 1 = 1")).rejects.toThrow("isn't a number");
    expect(seen).toHaveLength(1);
  });
});
