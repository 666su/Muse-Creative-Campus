/** Only send cloud-owner credentials to a configured HTTPS host (or loopback
 * development server). A URL fragment is not transmitted in the HTTP request. */
export function cloudOfficeFrameUrl(server: string, token: string, parentOrigin?: string): string | null {
  try {
    const base = new URL(server);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname);
    if (!token || base.username || base.password || base.search || base.hash ||
        !(base.protocol==="https:" || (local && base.protocol==="http:"))) return null;
    base.pathname = base.pathname.replace(/\/+$/, "") + "/cloud-office.html";
    const fragment: Record<string, string> = { token };
    const cleanParentOrigin = normalizeOfficeParentOrigin(parentOrigin);
    if (cleanParentOrigin) fragment.officeParentOrigin = cleanParentOrigin;
    base.hash = new URLSearchParams(fragment).toString();
    return base.toString();
  } catch { return null; }
}

/** Accept only an explicit desktop origin, never a full URL with path/query/credentials. */
function normalizeOfficeParentOrigin(raw: string | undefined): string | null {
  if (typeof raw !== "string" || !raw.trim()) return null;
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password || url.search || url.hash) return null;
    if (url.pathname !== "/" && url.pathname !== "") return null;
    if (url.origin === "null") return null;
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}
