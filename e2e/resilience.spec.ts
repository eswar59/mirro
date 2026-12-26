import { type Page, expect, test } from "@playwright/test";
import { add, canCrashSync, crashSync, draw, expectCount, list, newSession, open } from "./helpers";

// These crash the sync server, so they run one at a time, after every other test (see playwright.config.ts).
test.describe.configure({ mode: "serial" });
// No action may hang silently until the whole test times out.
test.use({ actionTimeout: 30_000 });

const SOAK_SECONDS = Number(process.env.E2E_SOAK_SECONDS ?? 15);
const SOAK_CLIENTS = Number(process.env.E2E_SOAK_CLIENTS ?? 4);
/** Time between one person's actions. A long run needs it, or the board fills with thousands of shapes. */
const SOAK_PAUSE_MS = Number(process.env.E2E_SOAK_PAUSE_MS ?? 0);

/** A small seeded random generator (mulberry32), so a failing run can be repeated with E2E_SEED. */
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const settled = (page: Page) => expect(page.locator(".status")).toContainText("· Saved", { timeout: 30_000 });

test("everyone reconnects after the sync server crashes, and nothing is lost", async ({ browser, request }) => {
  test.skip(!(await canCrashSync()), "Needs the sync server started by the tests (not npm run dev, not a live site)");
  const session = await newSession(request);
  const ana = await open(browser, session, "owner");
  const ben = await open(browser, session, "editor");
  await draw(ana, "Rectangle", [100, 120], [220, 200]);
  await expectCount(ben, 1);

  // Maybe not in the database yet when the server dies: the browser still has it and sends it again.
  await draw(ben, "Ellipse", [300, 120], [420, 200]);
  await crashSync(3_000);
  await expect(ana.locator(".status")).toContainText(/Offline|Connecting/);
  await expect(ben.locator(".status")).toContainText(/Offline|Connecting/);

  // Both keep working while the server is down.
  await draw(ana, "Rectangle", [100, 320], [220, 400]);
  await draw(ben, "Rectangle", [300, 320], [420, 400]);

  await settled(ana);
  await settled(ben);
  await expectCount(ana, 4);
  await expectCount(ben, 4);
  expect(await list(request, session)).toHaveLength(4);
  // Someone new loads it from the database.
  await expectCount(await open(browser, session, "viewer"), 4);
});

test("a longer run: random edits, people dropping offline, a crash, and everyone ends up the same", async ({
  browser,
  request,
}) => {
  test.setTimeout(SOAK_SECONDS * 1_000 + 120_000 + SOAK_CLIENTS * 30_000);
  const seed = Number(process.env.E2E_SEED ?? Date.now() % 1_000_000_000);
  test.info().annotations.push({ type: "seed", description: String(seed) });
  const session = await newSession(request);
  const pages = await Promise.all(
    Array.from({ length: SOAK_CLIENTS }, (_, i) => open(browser, session, i % 2 ? "editor" : "owner")),
  );
  const crash = await canCrashSync();
  const stopAt = Date.now() + SOAK_SECONDS * 1_000;
  let created = 0;

  async function person(page: Page, random: () => number): Promise<void> {
    while (Date.now() < stopAt) {
      const roll = random();
      const x = 80 + Math.floor(random() * 1_000);
      const y = 110 + Math.floor(random() * 440);
      if (roll < 0.45) {
        await draw(page, "Rectangle", [x, y], [x + 60, y + 40]);
        created++;
      } else if (roll < 0.85) {
        // Moves or resizes whatever is there; an empty spot only draws a selection box.
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x + 40, y + 30, { steps: 3 });
        await page.mouse.up();
        await page.keyboard.press("Escape");
      } else {
        await page.context().setOffline(true);
        await page.waitForTimeout(500 + random() * 1_500);
        await page.context().setOffline(false);
      }
      if (SOAK_PAUSE_MS) await page.waitForTimeout(SOAK_PAUSE_MS * (0.5 + random()));
    }
  }

  async function rest(random: () => number): Promise<void> {
    while (Date.now() < stopAt) {
      const response = await add(request, session, { type: "sticky", x: Math.floor(random() * 1_000), y: 600 });
      // Refused while the server is down: not counted.
      if (response.ok()) created++;
      await new Promise((resolve) => setTimeout(resolve, Math.max(300, SOAK_PAUSE_MS)));
    }
  }

  async function crashHalfway(): Promise<void> {
    if (!crash) return;
    await new Promise((resolve) => setTimeout(resolve, (SOAK_SECONDS * 1_000) / 2));
    await crashSync(2_000);
  }

  await Promise.all([
    ...pages.map((page, i) => person(page, seeded(seed + i))),
    rest(seeded(seed + 99)),
    crashHalfway(),
  ]);

  // Everyone back online, nothing selected, no cursors over the board: then all screens must match.
  for (const page of pages) {
    await page.context().setOffline(false);
    await page.keyboard.press("Escape");
    await page.mouse.move(640, 30);
  }
  for (const page of pages) await settled(page);
  for (const page of pages) await expectCount(page, created);
  expect(await list(request, session)).toHaveLength(created);
  test.info().annotations.push({ type: "objects", description: String(created) });
  await expect
    .poll(async () => {
      // The canvas bitmap itself: a screenshot would also catch the toolbar on top, which differs by role.
      const images = await Promise.all(pages.map((page) => page.locator("canvas").evaluate((c: HTMLCanvasElement) => c.toDataURL())));
      return images.every((image) => image === images[0]);
    }, { timeout: 15_000 })
    .toBe(true);
});
