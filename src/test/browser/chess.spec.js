import { test, expect } from "@playwright/test";

const square = (page, id) => page.locator('[data-square="' + id + '"]');
async function move(page, from, to, san) {
  await square(page, from).click();
  await square(page, to).click();
  await expect(page.locator(".move-cell").last()).toHaveText(san);
}

test("local board, keyboard navigation and legal moves", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Play locally").click();
  await expect(page.locator(".square")).toHaveCount(64);
  await square(page, "d2").focus();
  await page.keyboard.press("ArrowRight");
  await expect(square(page, "e2")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(square(page, "e4")).toHaveAccessibleName(/legal destination/);
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.locator("#turn-pill")).toHaveText("Black to move");
  await move(page, "d7", "d5", "d5");
  await move(page, "e4", "d5", "exd5");
  await expect(page.locator("#feedback")).toContainText("Captured");
  await expect(page.locator(".last-move")).toHaveCount(2);
  await page.reload();
  await expect(page.locator(".move-cell")).toHaveCount(3);
});

test("private invite, synchronization, disconnect and rejoin", async ({ page, browser }) => {
  await page.goto("/play.html?online=new");
  await expect(page.locator("#turn-pill")).toHaveText("Waiting for a friend");
  const invite = await page.locator("#invite-link").inputValue();
  expect(invite).not.toContain("rejoin");
  const guest = await browser.newPage({ viewport: { width: 390, height: 844 } });
  await guest.goto(invite);
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await expect(guest.locator("#seat-mode")).toContainText("black");
  await move(page, "e2", "e4", "e4");
  await expect(guest.locator("#turn-pill")).toHaveText("Your move");
  await move(guest, "e7", "e5", "e5");
  await expect(page.locator(".move-cell").last()).toHaveText("e5");
  const link = await guest.locator("#rejoin-link").inputValue();
  await guest.close();
  await expect(page.locator("#turn-pill")).toHaveText("Opponent disconnected");
  const returned = await browser.newPage();
  await returned.goto(link);
  await expect(returned.locator("#seat-mode")).toContainText("black");
  await expect(returned.locator(".move-cell")).toHaveCount(2);
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await returned.close();
});

test("short code, names, resignation and mutually accepted rematch", async ({ page, browser }) => {
  await page.goto("/play.html?online=new");
  await expect(page.locator("#room-code")).toHaveText(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const code = await page.locator("#room-code").innerText();
  const guest = await browser.newPage();
  await guest.goto(new URL("/", page.url()).href);
  await guest.locator("#room-input").fill(code.toLowerCase().replace("-", ""));
  await guest.locator("#room-invite button").click();
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await page.locator("#name-title").click();
  await page.locator("#white-name").fill("River");
  await page.locator("#name-form button").click();
  await expect(guest.locator("#white-strip")).toContainText("River");
  await guest.locator("#resign").click();
  await guest.locator("#confirm-action").click();
  await expect(page.locator("#result-title")).toHaveText("White wins");
  const previous = page.url();
  await page.locator("#play-again").click();
  await expect(guest.locator("#play-again")).toHaveText("Accept rematch");
  expect(page.url()).toBe(previous);
  await guest.locator("#play-again").click();
  await expect(page.locator("#seat-mode")).toContainText("black");
  await expect(guest.locator("#turn-pill")).toHaveText("Your move");
  await expect(guest.locator("#black-strip")).toContainText("River");
  expect(page.url()).not.toBe(previous);
  await guest.close();
});

test("checkmate, review, PGN, sound preference and new game", async ({ page }) => {
  await page.goto("/play.html");
  await page.locator("#sound").click();
  await page.reload();
  await expect(page.locator("#sound")).toHaveAttribute("aria-pressed", "false");
  await move(page, "f2", "f3", "f3");
  await move(page, "e7", "e5", "e5");
  await move(page, "g2", "g4", "g4");
  await move(page, "d8", "h4", "Qh4#");
  await expect(page.locator("#result-title")).toHaveText("Black wins");
  await expect(page.locator(".in-check")).toHaveAttribute("data-square", "e1");
  await page.locator("#review-result").click();
  await expect(page.locator("#review-position")).toHaveText("Starting position");
  await page.locator("#review-next").click();
  await expect(page.locator("#review-position")).toContainText("f3");
  await page.locator("#review-exit").click();
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  const stream = await (await download).createReadStream();
  let pgn = "";
  for await (const chunk of stream) pgn += chunk;
  expect(pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");
  await page.locator("#show-result").click();
  await page.locator("#play-again").click();
  await expect(page.locator("#turn-pill")).toHaveText("White to move");
});

test("small screens and zoomed layouts fit without horizontal scrolling", async ({ page }) => {
  // Exercise responsive reflow without creating a new match for every viewport.
  for (const path of ["/", "/play.html?online=new"]) {
    await page.goto(path);
    for (const width of [320, 390, 640, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      if (path !== "/") {
        await expect(page.locator(".square")).toHaveCount(64);
        await expect(async () => {
          const board = await page.locator("#board").boundingBox();
          expect(board.width).toBeGreaterThan(width < 600 ? width * 0.90 : 380);
          expect(Math.abs(board.width - board.height)).toBeLessThan(2);
        }).toPass({ timeout: 3000 });
      }
      await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
  }
});

test("health, release assets and invalid invite feedback", async ({ page, request }) => {
  expect(await (await request.get("/health")).json()).toEqual({ status: "UP" });
  expect((await request.get("/test.html")).status()).toBe(404);
  for (const asset of ["knight.svg", "chess-hero.webp", "sitemap.xml", "robots.txt"]) {
    expect((await request.get("/" + asset)).ok()).toBeTruthy();
  }
  await page.goto("/");
  await page.locator("#room-input").fill("invalid!");
  await page.locator("#room-invite button").click();
  await expect(page.locator("#room-input")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#join-error")).toContainText("room code");
});
