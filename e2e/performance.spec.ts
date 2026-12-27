import { mkdirSync, writeFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { seed } from "../scripts/seed";

const COUNT = 2000;

/** Pans with the Hand tool while counting frames. */
async function panFrames(page: Page) {
  await page.evaluate(() => {
    const times: number[] = [];
    const w = window as unknown as { frames_: number[]; stop_: boolean };
    w.frames_ = times;
    w.stop_ = false;
    const tick = (t: number) => {
      times.push(t);
      if (!w.stop_) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await page.mouse.move(1000, 600);
  await page.mouse.down();
  for (let i = 0; i < 3; i++) {
    await page.mouse.move(300, 200, { steps: 60 });
    await page.mouse.move(1000, 600, { steps: 60 });
  }
  await page.mouse.up();
  const times = await page.evaluate(() => {
    const w = window as unknown as { frames_: number[]; stop_: boolean };
    w.stop_ = true;
    return w.frames_;
  });
  const gaps = times.slice(1).map((t, i) => t - times[i]!).sort((a, b) => a - b);
  const seconds = (times.at(-1)! - times[0]!) / 1000;
  return {
    fps: Math.round(gaps.length / seconds),
    p95FrameMs: Math.round(gaps[Math.floor(gaps.length * 0.95)]!),
    worstFrameMs: Math.round(gaps.at(-1)!),
  };
}

test(`a ${COUNT}-object board loads in under 2 s and pans smoothly`, async ({ browser, baseURL }) => {
  test.setTimeout(300_000);
  const session = await seed(baseURL!, COUNT);
  const url = `/board/${session.board_id}?token=${session.editor_token}`;
  const canvas = (page: Page) => page.locator("canvas");

  // The first visit only warms up the dev server, which builds pages when they are first asked for.
  const warm = await (await browser.newContext()).newPage();
  await warm.goto(url);
  await expect(canvas(warm)).toHaveAccessibleName(`Board with ${COUNT} objects`, { timeout: 60_000 });
  await warm.context().close();

  // Each load is a new visitor: a new browser context, so nothing is cached in memory.
  const loads: number[] = [];
  let page: Page | undefined;
  for (let run = 0; run < 3; run++) {
    await page?.context().close();
    page = await (await browser.newContext()).newPage();
    const started = Date.now();
    await page.goto(url);
    await expect(canvas(page)).toHaveAccessibleName(`Board with ${COUNT} objects`, { timeout: 10_000 });
    loads.push(Date.now() - started);
  }
  const loadMs = [...loads].sort((a, b) => a - b)[1]!;
  console.log(`Load times (ms): ${loads.join(", ")}; median ${loadMs}`);
  expect(loadMs).toBeLessThan(2000);
  page = page!;

  mkdirSync("docs", { recursive: true });
  await page.keyboard.press("h");
  const closeUp = await panFrames(page);
  // Ctrl + wheel zooms around the mouse: each 100 of wheel scales by e^-0.2.
  // Zooming around the top left keeps the whole board (it starts at 0, 0) in view.
  await page.mouse.move(40, 80);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 700);
  await page.keyboard.up("Control");
  const quarter = await panFrames(page);
  await page.mouse.move(40, 80);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, 450);
  await page.keyboard.up("Control");
  const whole = await panFrames(page);
  await page.screenshot({ path: "docs/performance-zoom-0.1.png" });
  // The same pan on a CPU four times slower, like an older laptop. Recorded, not checked.
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
  const slowWhole = await panFrames(page);
  await page.mouse.move(40, 80);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -700);
  await page.keyboard.up("Control");
  const slowQuarter = await panFrames(page);
  await cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 });

  const results = { objects: COUNT, loadMs, loads, pan: { "zoom 1": closeUp, "zoom 0.25": quarter, "zoom 0.1": whole, "zoom 0.1, 4x slower CPU": slowWhole, "zoom 0.25, 4x slower CPU": slowQuarter } };
  console.log(JSON.stringify(results, null, 2));
  writeFileSync("docs/performance-results.json", `${JSON.stringify({ at: new Date().toISOString(), baseURL, ...results }, null, 2)}\n`);
  for (const run of [closeUp, quarter, whole]) expect(run.fps).toBeGreaterThan(30);
});
