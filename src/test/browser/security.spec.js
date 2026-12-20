import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";

async function mailLink(page, email, action) {
  const path = "build/browser-rooms/outbox/";
  for (const file of await readdir(path)) {
    const message = await readFile(path + file, "utf8");
    if (message.startsWith("To: " + email + "\n") && message.includes("#" + action + "=")) {
      return new URL("/#" + message.split("#")[1].split("\n")[0], page.url()).href;
    }
  }
  throw new Error("Missing local verification email");
}

const password = "wooden knights in spring";
const cookie = async page => (await page.context().cookies()).find(item => item.name === "CHESSSESSION");

test("optional account, private board, cross-device resume and sign out", async ({ page, browser }) => {
  const user = "player_" + randomUUID().slice(0, 8);
  await page.setViewportSize({ width: 355, height: 660 });
  await page.goto("/");
  await expect(page.locator("#play-local")).toBeVisible();
  await page.locator("#account").click();
  await page.locator("#account-switch").click();
  const email = user + "@example.org";
  await page.locator("#email").fill(email);
  await page.locator("#username").fill(user);
  await page.locator("#password").fill(password);
  await expect.poll(() => cookie(page)).toMatchObject({ httpOnly: true, sameSite: "Lax" });
  const initial = await cookie(page);
  await page.locator("#account-submit").click();
  await expect(page.locator("#account-note")).toContainText("Check your email");
  await page.goto(await mailLink(page, email, "verify"));
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page.locator("#account-note")).toContainText("Email verified");
  await page.fill("#username", email);
  await page.fill("#password", password);
  await page.click("#account-submit");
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
  await page.locator("#my-history").click();
  await page.locator("#active").click();
  await expect(page.locator("#results article")).toHaveCount(2);
  await page.locator("#file").setInputFiles({
    name: "sample.pgn", mimeType: "application/x-chess-pgn",
    buffer: Buffer.from('1. e4 e5 2. Nf3 Nc6 3. Bc4 *')
  });
  await expect(page.locator("#replay")).toBeVisible();
  await page.locator("#forward").click();
  await expect(page.locator("#ply")).toContainText("1 / 5 · e4");
  await expect(page.locator("#frame .piece")).toHaveCount(32);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
  await page.locator("#close").click();
  await page.locator("#active").click();
  await page.locator("#results article").filter({hasText:"Local"}).getByText("Resume").click();
  await expect(page.locator(".move-cell").last()).toHaveText("e4");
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
    headers: {
      "content-type": "application/json",
      "x-csrf-token": "expired"
    }
  }), { times: 1 });
  await page.locator('[data-square="d2"]').click();
  await page.locator('[data-square="d4"]').click();
  await expect(page.locator(".move-cell")).toHaveText("d4");
  expect(statuses).toEqual([403, 200]);
});

test("verified profile, directory privacy, recovery and deletion on a phone", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 740 });
  const username = "queen_" + randomUUID().slice(0, 8);
  const email = username + "@example.org";
  const next = password + " changed";
  await page.goto("/");
  await page.click("#account");
  await page.click("#account-switch");
  await page.fill("#email", email);
  await page.fill("#username", username);
  await page.fill("#password", password);
  await page.click("#account-submit");
  await expect(page.locator("#account-note")).toContainText("Check your email");
  await page.goto(await mailLink(page, email, "verify"));
  await page.getByRole("button", { name: "Verify email" }).click();
  await expect(page.locator("#account-note")).toContainText("Email verified");
  await page.click("#forgot");
  await page.fill("#email", email);
  await page.click("#account-submit");
  await expect(page.locator("#account-note")).toContainText("If eligible");
  await page.goto(await mailLink(page, email, "reset"));
  await page.getByLabel("New password").fill(next);
  await page.click("#account-submit");
  await expect(page.locator("#account-note")).toContainText("Password updated");
  await page.fill("#username", username);
  await page.fill("#password", next);
  await page.click("#account-submit");
  await expect(page.locator("#account")).toHaveText(username);
  await page.click("#account");
  await page.click("#my-profile");
  await page.fill('[name="displayName"]', "Queen on Tour");
  await page.fill('[name="bio"]', "Chess after work.");
  await page.click("#details-form button");
  await expect(page.locator("#display")).toHaveText("Queen on Tour");
  await page.setInputFiles('[name="avatar"]', {
    name: "pawn.png", mimeType: "image/png",
    buffer: Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")
  });
  await page.click("#avatar-form button");
  await expect.poll(() => page.locator("#portrait img").evaluate(img => img.naturalWidth)).toBe(256);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
  await page.getByRole("link", { name: "Players", exact: true }).click();
  await page.fill("#search input", username);
  await page.click("#search button");
  await page.getByRole("link", { name: /Queen on Tour/ }).click();
  await page.check('[name="privateProfile"]');
  await page.click("#details-form button");
  await expect(page.locator("#handle")).toContainText("Private");
  await page.getByText("Delete account", { exact: true }).click();
  await page.fill('#delete-form input[type="password"]', next);
  await page.check('#delete-form input[type="checkbox"]');
  await page.click("#delete-form button");
  await expect(page.locator("#account")).toHaveText("Sign in");
});
