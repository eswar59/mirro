import { readFileSync } from "node:fs";
import { type Page, expect, test } from "@playwright/test";
import { add, expectCount, newSession, open } from "./helpers";

const NASTY = `<b>bold?</b> & "quotes" 'too'`;

async function exported(page: Page, format: string): Promise<Buffer> {
  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  await page.getByRole("menuitem", { name: format }).click();
  const file = await download;
  expect(file.suggestedFilename()).toBe(`mirro-board.${format.toLowerCase()}`);
  return readFileSync((await file.path())!);
}

test("export PNG, SVG and PDF of the whole board; insert a template and undo it in one step", async ({ browser, request }) => {
  const session = await newSession(request);
  await add(request, session, { type: "sticky", x: 0, y: 0, text: "Near" });
  // Far off screen: the export must still include it.
  await add(request, session, { type: "rect", x: 3000, y: 1500, w: 300, h: 120, text: NASTY });
  const page = await open(browser, session, "editor");
  await expectCount(page, 2);

  const svg = (await exported(page, "SVG")).toString("utf8");
  const parsed = await page.evaluate((text) => {
    const doc = new DOMParser().parseFromString(text, "image/svg+xml");
    return {
      error: doc.querySelector("parsererror")?.textContent ?? null,
      groups: doc.querySelectorAll("g[data-id]").length,
      texts: [...doc.querySelectorAll("text")].map((t) => t.textContent),
      bold: doc.querySelectorAll("b").length,
    };
  }, svg);
  expect(parsed.error).toBeNull();
  expect(parsed.groups).toBe(2);
  expect(parsed.texts).toContain(NASTY);
  expect(parsed.bold).toBe(0);

  const png = await exported(page, "PNG");
  expect([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join("")).toBe("PNG");
  // Width and height are in the IHDR header: the board is 3300 × 1620 units, plus 40 of padding on each side, at 2 pixels each.
  expect(png.readUInt32BE(16)).toBe(3380 * 2);
  expect(png.readUInt32BE(20)).toBe(1700 * 2);

  const pdf = await exported(page, "PDF");
  expect(pdf.subarray(0, 8).toString("latin1")).toBe("%PDF-1.4");
  expect(pdf.subarray(-6).toString("latin1")).toBe("%%EOF\n");

  await page.getByRole("button", { name: "Templates" }).click();
  await page.getByRole("menuitem", { name: "Retrospective" }).click();
  await expectCount(page, 12);
  await page.getByRole("button", { name: "Undo" }).click();
  await expectCount(page, 2);

  const viewer = await open(browser, session, "viewer");
  await expect(viewer.getByRole("button", { name: "Templates" })).toBeDisabled();
  await expect(viewer.getByRole("button", { name: "Export" })).toBeEnabled();
});
