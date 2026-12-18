import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";

const password = "wooden knights in spring";
const cookie = async page => (await page.context().cookies()).find(item => item.name === "CHESSSESSION");

test("optional account, private board, cross-device resume and sign out", async ({ page, browser }) => {
  const user = "player_" + randomUUID().slice(0, 8);
  await page.setViewportSize({ width: 355, height: 660 });
  await page.goto("/");
  await expect(page.locator("#play-local")).toBeVisible();
  await page.locator("#account").click();
  await page.locator("#account-switch").click();
  await page.locator("#username").fill(user);
  await page.locator("#password").fill(password);
  await expect.poll(() => cookie(page)).toMatchObject({ httpOnly: true, sameSite: "Lax" });
  const initial = await cookie(page);
  await page.locator("#account-submit").click();
  await expect(page.locator("#account")).toHaveText(user);
  expect((await cookie(page)).value).not.toBe(initial.value);
  await page.reload();
  await expect(page.locator("#account")).toHaveText(user);
  await page.locator("#create-room").click();
  await expect(page.locator("#host-name")).toHaveValue(user);
  await page.locator("#close-setup").click();
  await page.locator("#play-computer").click();
  await page.locator("#setup-form [type=submit]").click();
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await page.locator("#home-link").click();
  await page.locator("#play-local").click();
  await page.locator('[data-square="e2"]').click();
  await page.locator('[data-square="e4"]').click();
  await expect(page.locator(".move-cell").last()).toHaveText("e4");
  const id = await page.evaluate(() => sessionStorage.getItem("square-one.game-id"));
  await page.locator("#home-link").click();
  await expect(page.locator("#account")).toHaveText(user);
  await page.locator("#account").click();
  await page.locator("#sign-out").click();
  await expect(page.locator("#account")).toHaveText("Sign in");
  await expect(page.locator("#resume-local")).toBeHidden();
  await expect(page.locator("#resume-computer")).toBeHidden();
  expect((await page.request.get("/api/games/" + id)).status()).toBe(404);
  const other = await browser.newPage();
  try {
    await other.goto("/");
    await other.locator("#account").click();
    await other.locator("#username").fill(user);
    await other.locator("#password").fill("wrong password");
    await other.locator("#account-submit").click();
    await expect(other.locator("#account-error")).toHaveText("Incorrect username or password.");
    await other.locator("#password").fill(password);
    await other.locator("#account-submit").click();
    await expect(other.locator("#resume-local")).toContainText("Black to move · 1 move");
    await expect(other.locator("#resume-computer")).toContainText("Easy · White · 0 moves");
    await other.locator("#resume-local").click();
    await expect(other.locator(".move-cell").last()).toHaveText("e4");
  } finally {
    await other.close();
  }
});

test("a stale CSRF token is refreshed before one successful move", async ({ page }) => {
  await page.goto("/play.html");
  await expect(page.locator("#turn-pill")).toHaveText("White to move");
  const statuses = [];
  page.on("response", response => {
    if (response.url().endsWith("/moves") && response.request().method() === "POST") statuses.push(response.status());
  });
  await page.route("**/moves", route => route.continue({
    headers: { ...route.request().headers(), "x-csrf-token": "expired" }
  }), { times: 1 });
  await page.locator('[data-square="d2"]').click();
  await page.locator('[data-square="d4"]').click();
  await expect(page.locator(".move-cell")).toHaveText("d4");
  expect(statuses).toEqual([403, 200]);
});
