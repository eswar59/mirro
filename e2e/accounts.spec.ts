import { type Browser, type Page, expect, test } from "@playwright/test";

const unique = () => `${Date.now()}${Math.floor(Math.random() * 1000)}`;

async function signUp(page: Page, name: string): Promise<void> {
  await page.getByLabel("Name").fill(name);
  await page.getByLabel("Email").fill(`${name.toLowerCase()}-${unique()}@example.com`);
  await page.getByLabel("Password").fill("a long password");
  await page.getByRole("button", { name: "Create account" }).click();
}
const newPerson = async (browser: Browser) => (await browser.newContext()).newPage();

test("sign up, share a board by link, change a role live, revoke the link", async ({ browser }) => {
  test.setTimeout(90_000);
  const ana = await newPerson(browser);
  await ana.goto("/signup");
  await signUp(ana, "Ana");
  await expect(ana.getByRole("heading", { name: "Your boards" })).toBeVisible();
  await ana.getByLabel("New board title").fill("Team plan");
  await ana.getByRole("button", { name: "New board" }).click();
  await expect(ana.locator(".status")).toContainText("Ana (owner) · Saved");

  await ana.getByRole("button", { name: "Share" }).click();
  await ana.getByLabel("Role for the link").selectOption("editor");
  await ana.getByRole("button", { name: "Create link" }).click();
  const link = await ana.getByLabel("New share link").inputValue();
  expect(link).toMatch(/\/join\/[\w-]{20,}$/);

  // Ben has no account yet: the link sends him to log in, and back to the link afterwards.
  const ben = await newPerson(browser);
  await ben.goto(link);
  await expect(ben).toHaveURL(/\/login\?next=%2Fjoin%2F/);
  await ben.getByRole("link", { name: /Sign up/ }).click();
  await signUp(ben, "Ben");
  await ben.getByRole("button", { name: "Join as editor" }).click();
  await expect(ben.locator(".status")).toContainText("Ben (editor) · Saved");

  await ben.getByRole("button", { name: "Sticky", exact: true }).click();
  await ben.mouse.click(400, 400);
  await ben.keyboard.type("from Ben");
  await ben.keyboard.press("Escape");
  await expect(ana.locator("canvas")).toHaveAccessibleName("Board with 1 objects");

  // Ana demotes Ben while his board is open: his tools lock without a reload.
  await expect(ana.getByText("Joined by link")).toBeVisible();
  await ana.getByLabel("Board role of Ben").selectOption("viewer");
  await expect(ben.locator(".status")).toContainText("Ben (viewer)");
  await expect(ben.getByRole("button", { name: "Sticky", exact: true })).toBeDisabled();

  await ana.getByRole("button", { name: "Revoke" }).click();
  // First call to this route: the dev server compiles it, which can take a while under load.
  await expect(ana.getByText("No active links.")).toBeVisible({ timeout: 20_000 });
  const cy = await newPerson(browser);
  await cy.goto("/signup");
  await signUp(cy, "Cy");
  await expect(cy.getByRole("heading", { name: "Your boards" })).toBeVisible();
  await cy.goto(link);
  await expect(cy.getByRole("heading", { name: "This link does not work any more" })).toBeVisible();

  await ben.goto("/boards");
  await expect(ben.getByRole("link", { name: "Team plan" })).toBeVisible();
});

test("a wrong password is refused, and logging out ends the session", async ({ page }) => {
  await page.goto("/signup");
  const email = `dee-${unique()}@example.com`;
  await page.getByLabel("Name").fill("Dee");
  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("a long password");
  await page.getByRole("button", { name: "Create account" }).click();
  await expect(page.getByRole("heading", { name: "Your boards" })).toBeVisible();

  await page.getByRole("button", { name: "Log out" }).click();
  await expect(page.getByRole("link", { name: "Log in" })).toBeVisible();
  await page.goto("/boards");
  await expect(page).toHaveURL(/\/login/);

  await page.getByLabel("Email").fill(email);
  await page.getByLabel("Password").fill("not the password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("Wrong email or password.")).toBeVisible();
  await page.getByLabel("Password").fill("a long password");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Your boards" })).toBeVisible();
});

test("an edit made offline after losing edit rights is refused, and the person is told", async ({ browser }) => {
  test.setTimeout(90_000);
  const ana = await newPerson(browser);
  await ana.goto("/signup");
  await signUp(ana, "Ana");
  await ana.getByLabel("New board title").fill("Offline plan");
  await ana.getByRole("button", { name: "New board" }).click();
  await expect(ana.locator(".status")).toContainText("Ana (owner) · Saved");
  await ana.getByRole("button", { name: "Share" }).click();
  await ana.getByRole("button", { name: "Create link" }).click();
  const link = await ana.getByLabel("New share link").inputValue();

  const ben = await newPerson(browser);
  await ben.goto("/signup");
  await signUp(ben, "Ben");
  await expect(ben.getByRole("heading", { name: "Your boards" })).toBeVisible();
  await ben.goto(link);
  await ben.getByRole("button", { name: "Join as editor" }).click();
  await expect(ben.locator(".status")).toContainText("Ben (editor) · Saved");

  await ben.context().setOffline(true);
  await expect(ben.locator(".status")).toContainText("Offline");
  await ben.getByRole("button", { name: "Sticky", exact: true }).click();
  await ben.mouse.click(400, 400);
  await ben.keyboard.press("Escape");
  await expect(ben.locator(".status")).toContainText("Your changes are kept on this device");

  await expect(ana.getByText("Joined by link")).toBeVisible();
  await ana.getByLabel("Board role of Ben").selectOption("viewer");
  await expect(ana.getByLabel("Board role of Ben")).toHaveValue("viewer");
  await ben.context().setOffline(false);

  await expect(ben.locator(".notice")).toContainText("You can no longer edit this board");
  await expect(ben.locator("canvas")).toHaveAccessibleName("Board with 0 objects");
  await expect(ben.locator(".status")).toContainText("Ben (viewer) · Saved");
  await expect(ana.locator("canvas")).toHaveAccessibleName("Board with 0 objects");
});
