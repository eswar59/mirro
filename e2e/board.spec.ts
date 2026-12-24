import { type APIRequestContext, type Browser, type Page, expect, test } from "@playwright/test";

type Role = "owner" | "editor" | "commenter" | "viewer";
type Session = Record<"board_id" | `${Role}_token`, string>;
interface Item {
  id: string;
  type: string;
  x: number;
  y: number;
  text: string;
}

async function newSession(request: APIRequestContext): Promise<Session> {
  const response = await request.post("/api/eval/session");
  expect(response.ok()).toBe(true);
  return (await response.json()) as Session;
}

/** Each person gets a separate browser context, like a separate computer. */
async function open(browser: Browser, session: Session, role: Role): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/board/${session.board_id}?token=${session[`${role}_token`]}`);
  await expect(page.locator(".status")).toContainText(`(${role}) · Saved`);
  return page;
}

const auth = (session: Session, role: Role = "editor") => ({
  authorization: `Bearer ${session[`${role}_token`]}`,
});
async function list(request: APIRequestContext, session: Session): Promise<Item[]> {
  const url = `/api/boards/${session.board_id}/objects`;
  const response = await request.get(url, { headers: auth(session, "viewer") });
  // If this ever fails, show what the server really sent instead of a JSON parse error.
  if (!response.ok()) throw new Error(`GET objects: ${response.status()} ${await response.text()}`);
  return ((await response.json()) as { objects: Item[] }).objects;
}
const add = (request: APIRequestContext, session: Session, data: object) =>
  request.post(`/api/boards/${session.board_id}/objects`, { headers: auth(session), data });
const expectCount = (page: Page, count: number) =>
  expect(page.locator("canvas")).toHaveAccessibleName(`Board with ${count} objects`);

async function draw(page: Page, tool: string, from: [number, number], to: [number, number]) {
  await page.getByRole("button", { name: tool, exact: true }).click();
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(...to, { steps: 5 });
  await page.mouse.up();
}

test("two people draw, type, undo and refresh", async ({ browser, request }, info) => {
  const session = await newSession(request);
  const [ana, ben] = [await open(browser, session, "owner"), await open(browser, session, "editor")];
  expect(ana.url()).not.toContain("token");

  await draw(ana, "Sticky", [200, 200], [360, 360]);
  await ana.keyboard.type("Hello Ben");
  await ana.keyboard.press("Escape");
  await draw(ben, "Ellipse", [600, 200], [760, 320]);
  await draw(ben, "Connector", [280, 280], [680, 260]);
  await draw(ben, "Frame", [150, 130], [820, 450]);
  await expectCount(ana, 4);
  await expectCount(ben, 4);

  const objects = await list(request, session);
  const byType = (type: string) => objects.find((o) => o.type === type)!;
  expect(byType("sticky").text).toBe("Hello Ben");
  expect(byType("connector")).toMatchObject({ from: byType("sticky").id, to: byType("ellipse").id });

  await ben.mouse.move(700, 260);
  await ana.screenshot({ path: info.outputPath("ana.png") });

  // Ana's undo removes her typing, and never Ben's shapes.
  await ana.getByRole("button", { name: "Undo" }).click();
  await expect.poll(async () => (await list(request, session)).find((o) => o.type === "sticky")?.text).toBe("");
  await expectCount(ben, 4);

  await expect(ana.locator(".status")).toContainText("Saved");
  await ana.reload();
  await expectCount(ana, 4);
});

test("a viewer sees changes live but cannot edit", async ({ browser, request }) => {
  const session = await newSession(request);
  const viewer = await open(browser, session, "viewer");
  await add(request, session, { type: "rect", x: 300, y: 300, w: 200, h: 100, text: "From REST" });
  await expectCount(viewer, 1);
  await expect(viewer.getByRole("button", { name: "Sticky" })).toBeDisabled();
  await viewer.mouse.move(400, 350);
  await viewer.mouse.down();
  await viewer.mouse.move(600, 500);
  await viewer.mouse.up();
  await viewer.keyboard.press("Delete");
  expect((await list(request, session))[0]).toMatchObject({ x: 300, y: 300 });
});

test("box select, move a group, copy and paste, colour, and delete with connectors", async ({
  browser,
  request,
}) => {
  const session = await newSession(request);
  const ana = await open(browser, session, "owner");
  const ben = await open(browser, session, "editor");
  await draw(ana, "Rectangle", [200, 200], [320, 280]);
  await draw(ana, "Rectangle", [450, 200], [570, 280]);
  await draw(ana, "Connector", [260, 240], [510, 240]);
  await expectCount(ben, 3);

  // An empty spot: a box around all three selects them.
  await ana.mouse.move(150, 150);
  await ana.mouse.down();
  await ana.mouse.move(650, 330, { steps: 5 });
  await ana.mouse.up();
  await expect(ana.getByRole("toolbar", { name: "Selection" })).toContainText("3 objects");

  // Dragging one of them moves the group.
  await ana.mouse.move(260, 240);
  await ana.mouse.down();
  await ana.mouse.move(260, 400, { steps: 5 });
  await ana.mouse.up();
  await expect.poll(async () => (await list(request, session)).filter((o) => o.type === "rect").map((o) => o.y)).toEqual([360, 360]);

  await ana.keyboard.press("Control+C");
  await ana.keyboard.press("Control+V");
  await expectCount(ben, 6);
  await ana.getByRole("button", { name: "Colour: Red" }).click();
  await expect.poll(async () => (await list(request, session)).filter((o) => (o as Item & { color?: string }).color === "#ffa8a8").length).toBe(3);

  // Deleting one original rectangle also deletes the arrow attached to it.
  await ana.keyboard.press("Escape");
  await ana.mouse.click(205, 365);
  await ana.keyboard.press("Delete");
  await expectCount(ben, 4);
  await ana.keyboard.press("Control+Z");
  await expectCount(ben, 6);
});

/** Rows the page has kept in IndexedDB for this board. Only call it after the app opened the database. */
const storedRows = (page: Page, boardId: string) =>
  page.evaluate(
    (id) =>
      new Promise<number>((resolve, reject) => {
        const open = indexedDB.open("mirro");
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const count = db.transaction("updates").objectStore("updates").index("board").count(IDBKeyRange.only(id));
          count.onsuccess = () => {
            db.close();
            resolve(count.result);
          };
          count.onerror = () => reject(count.error);
        };
      }),
    boardId,
  );

test("an edit made offline survives a closed tab, and merges when the board is opened again", async ({
  browser,
  request,
}) => {
  const session = await newSession(request);
  const ana = await open(browser, session, "owner");
  const ben = await open(browser, session, "editor");
  const before = await storedRows(ben, session.board_id);

  await ben.context().setOffline(true);
  await expect(ben.locator(".status")).toContainText("Offline");
  await draw(ben, "Rectangle", [300, 300], [420, 380]);
  await expect(ben.locator(".status")).toContainText("Offline · Your changes are kept on this device");
  // The write to IndexedDB takes a few milliseconds. Wait for it, then close the tab.
  await expect.poll(() => storedRows(ben, session.board_id)).toBeGreaterThan(before);
  const context = ben.context();
  await ben.close();
  await context.setOffline(false);
  await expectCount(ana, 0);

  const again = await context.newPage();
  await again.goto(`/board/${session.board_id}?token=${session.editor_token}`);
  await expectCount(again, 1);
  await expectCount(ana, 1);
  await expect(again.locator(".status")).toContainText("(editor) · Saved");
  expect(await list(request, session)).toHaveLength(1);
});

test("6 browsers and REST edit at once, one of them offline, and nothing is lost", async ({
  browser,
  request,
}) => {
  const session = await newSession(request);
  const pages = await Promise.all(
    Array.from({ length: 6 }, (_, i) => open(browser, session, i % 2 ? "editor" : "owner")),
  );
  const offline = pages[5]!;
  await offline.context().setOffline(true);
  await expect(offline.locator(".status")).toContainText("Offline");

  await Promise.all([
    ...pages.map(async (page, i) => {
      for (let n = 0; n < 5; n++) {
        const x = 80 + i * 180;
        const y = 120 + n * 100;
        await draw(page, "Rectangle", [x, y], [x + 120, y + 60]);
      }
    }),
    ...Array.from({ length: 30 }, async (_, i) => {
      const response = await add(request, session, { type: "sticky", x: i * 10, y: 700, text: `r${i}` });
      expect(response.ok()).toBe(true);
    }),
  ]);
  await expect(offline.locator(".status")).toContainText("Offline");
  await offline.context().setOffline(false);

  for (const page of pages) await expectCount(page, 60);
  expect(await list(request, session)).toHaveLength(60);
});
