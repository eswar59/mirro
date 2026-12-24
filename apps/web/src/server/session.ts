export const SESSION_COOKIE = "mirro_session";
export const SESSION_DAYS = 7;

const isHttps = (request: Request) =>
  new URL(request.url).protocol === "https:" || request.headers.get("x-forwarded-proto") === "https";

/**
 * HttpOnly: page scripts cannot read it, so an injected script cannot steal it.
 * SameSite=Lax: other sites cannot make the browser send it with a POST.
 * Secure (on HTTPS): never sent over plain HTTP.
 */
export function sessionCookie(request: Request, token: string, maxAgeSeconds = SESSION_DAYS * 86_400): string {
  const parts = [`${SESSION_COOKIE}=${token}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAgeSeconds}`];
  if (isHttps(request)) parts.push("Secure");
  return parts.join("; ");
}

export const clearedSessionCookie = (request: Request) => sessionCookie(request, "", 0);

export function readCookie(header: string | null, name: string): string | null {
  for (const part of (header ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return decodeURIComponent(value.join("="));
  }
  return null;
}

/** Only a path on this site, so a crafted ?next= cannot send people to another site. */
export function safeNext(next: string | null | undefined, fallback = "/boards"): string {
  return next && next.startsWith("/") && !next.startsWith("//") && !next.startsWith("/\\") ? next : fallback;
}
