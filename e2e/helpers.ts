import { type APIRequestContext, type Browser, type Page, expect } from "@playwright/test";

export type Role = "owner" | "editor" | "commenter" | "viewer";
export type Session = Record<"board_id" | `${Role}_token`, string>;
export interface Item {
  id: string;
  type: string;
  x: number;
  y: number;
  text: string;
}

export async function newSession(request: APIRequestContext): Promise<Session> {
  const response = await request.post("/api/eval/session");
  expect(response.ok()).toBe(true);
  return (await response.json()) as Session;
}

/** Each person gets a separate browser context, like a separate computer. */
export async function open(browser: Browser, session: Session, role: Role): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/board/${session.board_id}?token=${session[`${role}_token`]}`);
  await expect(page.locator(".status")).toContainText(`(${role}) · Saved`);
  return page;
}

export const auth = (session: Session, role: Role = "editor") => ({
  authorization: `Bearer ${session[`${role}_token`]}`,
});
export async function list(request: APIRequestContext, session: Session): Promise<Item[]> {
  const url = `/api/boards/${session.board_id}/objects`;
  const response = await request.get(url, { headers: auth(session, "viewer") });
  // If this ever fails, show what the server really sent instead of a JSON parse error.
  if (!response.ok()) throw new Error(`GET objects: ${response.status()} ${await response.text()}`);
  return ((await response.json()) as { objects: Item[] }).objects;
}
export const add = (request: APIRequestContext, session: Session, data: object) =>
  request.post(`/api/boards/${session.board_id}/objects`, { headers: auth(session), data });
export const expectCount = (page: Page, count: number) =>
  expect(page.locator("canvas")).toHaveAccessibleName(`Board with ${count} objects`);

export async function draw(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await page.getByRole("button", { name: tool, exact: true }).click();
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

/** The test control port (e2e/servers.ts). Not there when testing a live site. */
const CONTROL = `http://localhost:${process.env.E2E_CONTROL_PORT ?? 4099}`;

/** True when the tests started the sync server themselves, so they may crash it. */
export async function canCrashSync(): Promise<boolean> {
  if (process.env.E2E_BASE_URL) return false;
  const status = await fetch(`${CONTROL}/status`)
    .then((r) => r.json() as Promise<{ managed: boolean }>)
    .catch(() => null);
  return status?.managed === true;
}

/** Kills the sync server at once, without saving, and starts it again after downMs. */
export async function crashSync(downMs: number): Promise<void> {
  const response = await fetch(`${CONTROL}/crash?downMs=${downMs}`, { method: "POST" });
  expect(response.status).toBe(202);
}
