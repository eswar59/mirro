import { expect, test } from "@playwright/test";
import { add, newSession, open } from "./helpers";

test("comment with a mention, live notification, reply, resolve; a viewer can only read", async ({ browser, request }) => {
  test.setTimeout(90_000);
  const session = await newSession(request);
  expect((await add(request, session, { type: "sticky", x: 200, y: 200, text: "Launch plan" })).ok()).toBe(true);
  const [commenter, editor] = [await open(browser, session, "commenter"), await open(browser, session, "editor")];
  await expect(editor.getByRole("button", { name: "Inbox", exact: true })).toBeVisible();

  // The commenter selects the note and mentions the editor, picked from the @ list.
  await commenter.mouse.click(280, 280);
  await commenter.getByRole("button", { name: "Comments" }).click();
  await expect(commenter.getByText("On “Launch plan”")).toBeVisible();
  await commenter.getByLabel("New comment").fill("Is March realistic? @Ed");
  await commenter.getByRole("list", { name: "People to mention" }).getByRole("button", { name: /^Editor/ }).click();
  await expect(commenter.getByLabel("New comment")).toHaveValue("Is March realistic? @Editor ");
  await commenter.getByLabel("New comment").press("End");
  await commenter.getByLabel("New comment").pressSequentially("please check");
  await commenter.getByRole("button", { name: "Comment", exact: true }).click();
  await expect(commenter.getByLabel("New comment")).toHaveValue("");
  const thread = commenter.getByRole("article", { name: "Thread on “Launch plan”" });
  await expect(thread.locator(".mention")).toHaveText("@Editor");

  // The editor sees the marker and the unread count at once, without reloading.
  await expect(editor.getByRole("button", { name: "1 comment on “Launch plan”" })).toBeVisible();
  await editor.getByRole("button", { name: "Inbox, 1 unread" }).click();
  await editor.getByRole("button", { name: /Commenter mentioned you/ }).click();
  await expect(editor.getByRole("button", { name: "Inbox", exact: true })).toBeVisible();
  const editorThread = editor.getByRole("article", { name: "Thread on “Launch plan”" });
  await expect(editorThread).toHaveClass(/focused/);
  await editorThread.getByLabel("Reply").fill("Yes, if design is done by Feb.");
  await editorThread.getByRole("button", { name: "Reply", exact: true }).click();

  // The reply reaches the commenter live, as a notification and in the thread.
  await expect(commenter.getByRole("button", { name: "Inbox, 1 unread" })).toBeVisible();
  await expect(thread.getByText("Yes, if design is done by Feb.")).toBeVisible();
  await expect(commenter.getByRole("button", { name: "2 comments on “Launch plan”" })).toBeVisible();
  await commenter.screenshot({ path: test.info().outputPath("comments.png") });

  await editorThread.getByRole("button", { name: "Resolve" }).click();
  await expect(commenter.getByRole("button", { name: /comments? on “Launch plan”/ })).toHaveCount(0);
  await expect(thread).toHaveCount(0);

  const viewer = await open(browser, session, "viewer");
  await viewer.getByRole("button", { name: "Comments" }).click();
  await expect(viewer.getByText("You can read comments here.")).toBeVisible();
  await expect(viewer.getByLabel("New comment")).toHaveCount(0);
  await viewer.getByLabel("Show resolved").check();
  const seen = viewer.getByRole("article", { name: "Thread on “Launch plan”" });
  await expect(seen.getByText("Resolved by Editor")).toBeVisible();
  await expect(seen.getByLabel("Reply")).toHaveCount(0);
  await expect(seen.getByRole("button", { name: "Reopen" })).toHaveCount(0);
});
