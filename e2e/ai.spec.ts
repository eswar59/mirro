import { type Browser, type Page, expect, test } from "@playwright/test";

try {
  process.loadEnvFile(".env");
} catch {
  // No .env: the key may come from the environment instead.
}

type Session = Record<"board_id" | "owner_token" | "editor_token", string>;

async function open(browser: Browser, session: Session, role: "owner" | "editor"): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto(`/board/${session.board_id}?token=${session[`${role}_token`]}`);
  await expect(page.getByRole("status")).toContainText(`(${role}) · Saved`);
  return page;
}
const count = async (page: Page) =>
  Number((await page.locator("canvas").getAttribute("aria-label"))?.match(/\d+/)?.[0]);

test("the AI draws a diagram for two people, and one click undoes it for both", async ({ browser, request }) => {
  test.skip(!process.env.GEMINI_API_KEY, "needs GEMINI_API_KEY in .env");
  test.setTimeout(150_000);
  const session = (await (await request.post("/api/eval/session")).json()) as Session;
  const [ana, ben] = [await open(browser, session, "owner"), await open(browser, session, "editor")];

  await ana.getByRole("button", { name: "AI", exact: true }).click();
  await ana.getByLabel("Describe a diagram").fill("draw the architecture of a URL shortener");
  await ana.getByRole("button", { name: "Generate" }).click();
  await expect(ana.getByText("Done. The diagram is on the board.")).toBeVisible({ timeout: 120_000 });

  // A frame, at least three boxes and some arrows, in both browsers.
  for (const page of [ana, ben]) await expect.poll(() => count(page)).toBeGreaterThanOrEqual(5);
  expect(await count(ben)).toBe(await count(ana));
  await ana.screenshot({ path: test.info().outputPath("diagram.png") });

  await ben.getByRole("button", { name: "AI", exact: true }).click();
  await ben.getByRole("button", { name: "Undo AI edit" }).click();
  for (const page of [ana, ben]) {
    await expect(page.locator("canvas")).toHaveAccessibleName("Board with 0 objects");
    await expect(page.getByText("· undone")).toBeVisible();
  }
});
