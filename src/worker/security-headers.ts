/**
 * What a browser may do with an answer of the API: show it, and nothing else. The pages themselves
 * get theirs from `src/web/public/_headers`, because Cloudflare serves those without the Worker.
 */
const HEADERS: Record<string, string> = {
  // Client details are never kept on the phone or the computer.
  "cache-control": "no-store",
  // The browser's own style for a photo that is opened by itself, and no script at all.
  "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  "cross-origin-resource-policy": "same-origin",
  "referrer-policy": "no-referrer",
  "strict-transport-security": "max-age=31536000",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
};

export function setSecurityHeaders(headers: Headers) {
  for (const [name, value] of Object.entries(HEADERS)) headers.set(name, value);
}
