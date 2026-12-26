export type Role = "office" | "technician";
export interface User {
  id: string;
  name: string;
  email: string;
  role: Role;
  isOwner: boolean;
  active: boolean;
}

export const roleName = (user: User) => (user.isOwner ? "Owner" : user.role === "office" ? "Office" : "Technician");

export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
  ) {
    super(code);
  }
}

/** The error code when the server couldn't be reached at all. */
export const NO_CONNECTION = "no_connection";

/** Fired when the server says that the session has ended, so that the app can clear the screen. */
export const SESSION_ENDED = "session-ended";

async function ask<T>(path: string, init: RequestInit): Promise<T> {
  const res = await fetch(`/api${path}`, { credentials: "same-origin", ...init }).catch(() => {
    throw new ApiError(0, NO_CONNECTION);
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && data.error === "unauthenticated") window.dispatchEvent(new Event(SESSION_ENDED));
  if (!res.ok) throw new ApiError(res.status, data.error ?? "error");
  return data;
}

/** With `keepalive`, the request still arrives when the person goes to another app at the same moment. */
export const api = <T>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}, keepalive = false): Promise<T> =>
  ask<T>(path, {
    method,
    keepalive,
    headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...extraHeaders },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

/** A connection that hangs counts as none after two minutes, so that the photo or file can be sent again. */
export const putFile = (path: string, file: Blob) => ask(path, { method: "PUT", headers: { "content-type": file.type }, body: file, signal: AbortSignal.timeout(120_000) });
