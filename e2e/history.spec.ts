import { type Page, expect, test } from "@playwright/test";
import { add, expectCount, list, newSession, open } from "./helpers";

/** The row of the version with exactly this label, not one that merely mentions it. */
const version = (page: Page, label: string) =>
  page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });

test("name a version, preview it, restore it for everyone, undo the restore; a commenter can only look", async ({
  browser,
  request,
}) => {
  test.setTimeout(90_000);
  const session = await newSession(request);
  for (const [text, x] of [["Alpha", 200], ["Beta", 450]] as const) {
    expect((await add(request, session, { type: "sticky", x, y: 200, text })).ok()).toBe(true);
  }
  const [owner, editor] = [await open(browser, session, "owner"), await open(browser, session, "editor")];
  const texts = async () => (await list(request, session)).map((o) => o.text).sort();

  await owner.getByRole("button", { name: "History" }).click();
  await owner.getByLabel("Version name").fill("Two notes");
  await owner.getByRole("button", { name: "Save version" }).click();
  await expect(version(owner, "“Two notes”")).toBeVisible();

  // The editor deletes Beta and adds two notes.
  await editor.mouse.click(530, 280);
  await editor.keyboard.press("Delete");
  for (const [text, x] of [["Gamma", 700], ["Delta", 950]] as const) {
    expect((await add(request, session, { type: "sticky", x, y: 200, text })).ok()).toBe(true);
  }
  for (const page of [owner, editor]) await expectCount(page, 3);

  // A preview shows the old board on this screen only.
  await version(owner, "“Two notes”").getByRole("button", { name: "Preview" }).click();
  await expect(owner.getByRole("toolbar", { name: "Preview" })).toContainText("Previewing “Two notes”");
  await expectCount(owner, 2);
  await expectCount(editor, 3);
  await owner.screenshot({ path: test.info().outputPath("preview.png") });
  await owner.getByRole("button", { name: "Back to the live board" }).click();
  await expectCount(owner, 3);

  // Restoring is one edit: both screens move to it without a refresh.
  await version(owner, "“Two notes”").getByRole("button", { name: "Preview" }).click();
  await owner.getByRole("button", { name: "Restore this version" }).click();
  await expect(owner.getByRole("status").filter({ hasText: "Restored “Two notes”" })).toBeVisible();
  for (const page of [owner, editor]) await expectCount(page, 2);
  expect(await texts()).toEqual(["Alpha", "Beta"]);
  await expect(version(owner, "Before restoring “Two notes”")).toBeVisible();

  await owner.getByRole("button", { name: "Undo restore" }).click();
  for (const page of [owner, editor]) await expectCount(page, 3);
  expect(await texts()).toEqual(["Alpha", "Delta", "Gamma"]);

  const commenter = await open(browser, session, "commenter");
  await commenter.getByRole("button", { name: "History" }).click();
  await expect(commenter.getByLabel("Version name")).toHaveCount(0);
  await version(commenter, "“Two notes”").getByRole("button", { name: "Preview" }).click();
  await expectCount(commenter, 2);
  await expect(commenter.getByRole("button", { name: "Restore this version" })).toHaveCount(0);
});
