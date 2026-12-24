/** fetch with a JSON body. Returns the parsed reply, or the server's error message. */
export async function send<T = unknown>(
  url: string,
  method: string,
  body?: unknown,
  token?: string,
): Promise<{ ok: true; data: T } | { ok: false; error: string }> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token) headers.authorization = `Bearer ${token}`;
  const response = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => null);
  if (!response) return { ok: false, error: "Could not reach the server. Try again." };
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) return { ok: false, error: (data as { error?: string } | null)?.error ?? `Error ${response.status}` };
  return { ok: true, data: data as T };
}
