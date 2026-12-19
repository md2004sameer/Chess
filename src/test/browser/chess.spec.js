import { test, expect } from "@playwright/test";
import jsQR from "jsqr";

const square = (page, id) => page.locator('[data-square="' + id + '"]');
async function move(page, from, to, san) {
  await square(page, from).click();
  await square(page, to).click();
  await expect(page.locator(".move-cell").last()).toHaveText(san);
}

test("local board, keyboard navigation and legal moves", async ({ page }) => {
  await page.goto("/");
  await page.getByText("Share one device").click();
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
  await page.locator("#home-link").click();
  await expect(page.locator("#resume-local")).toContainText("Black to move · 3 moves");
  await expect(page.locator("#resume-local")).toBeVisible();
  expect((await page.locator("#resume-local").boundingBox()).y).toBeLessThan((await page.locator("#create-room").boundingBox()).y);
  await page.locator("#resume-local").click();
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
  await page.goto("/#create");
  await page.check('#minutes input[value="5"]');
  await page.locator("#setup-form [type=submit]").click();
  await expect(page.locator("#room-code")).toHaveText(/^[A-Z2-9]{5}-[A-Z2-9]{5}$/);
  const code = await page.locator("#room-code").innerText();
  const guest = await browser.newPage();
  await guest.goto(new URL("/", page.url()).href);
  await guest.locator("#open-join").click();
  await guest.locator("#room-input").fill(code.toLowerCase().replace("-", ""));
  await guest.locator("#join").click();
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await page.locator("#open-more").click();
  await page.locator("#name-title").click();
  await page.locator("#white-name").fill("River");
  await page.locator("#name-form button").click();
  await expect(guest.locator("#white-strip")).toContainText("River");
  await guest.locator("#open-more").click();
  await guest.locator("#resign").click();
  await guest.locator("#confirm-action").click();
  await expect(page.locator("#result-title")).toHaveText("White wins");
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem("square-one.last-room.summary")).finished)).toBe(true);
  const previous = page.url();
  await page.locator("#play-again").click();
  await expect(guest.locator("#play-again")).toHaveText("Accept rematch");
  expect(page.url()).toBe(previous);
  await guest.locator("#play-again").click();
  await expect(page.locator("#seat-mode")).toContainText("black");
  await expect(guest.locator("#turn-pill")).toHaveText("Your move");
  await expect(guest.locator("#black-strip")).toContainText("River");
  await expect(guest.locator("#white-clock")).toHaveClass(/ticking/);
  await expect(page.locator("#black-clock")).toHaveText("5:00");
  expect(page.url()).not.toBe(previous);
  await guest.close();
});

test("checkmate, review, PGN, sound preference and new game", async ({ page }) => {
  await page.goto("/play.html");
  await page.locator("#open-more").click();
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
  await page.locator("#open-more").click();
  await page.locator("#export").click();
  const stream = await (await download).createReadStream();
  let pgn = "";
  for await (const chunk of stream) pgn += chunk;
  expect(pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");
  await page.locator("#show-result").click();
  await page.locator("#play-again").click();
  await expect(page.locator("#turn-pill")).toHaveText("White to move");
  await page.locator("#open-more").click();
  await page.locator("#resign").click();
  await page.locator("#confirm-action").click();
  await page.locator("#result-home").click();
  await expect(page.locator("#resume-local")).toBeHidden();
  await page.locator("#play-local").click();
  await expect(page.locator("#turn-pill")).toHaveText("White to move");
  await expect(page.locator("#game-result")).toBeHidden();
});

test("small screens and zoomed layouts fit without horizontal scrolling", async ({ page }) => {
  // Exercise responsive reflow without creating a new match for every viewport.
  for (const path of ["/", "/play.html?online=new"]) {
    await page.goto(path);
    for (const width of [320, 390, 640, 1024]) {
      await page.setViewportSize({ width, height: 844 });
      if (path === "/" && width <= 640) {
        const actionWidth = Math.min(width - 40, 420) + "px";
        await expect(page.locator(".landing-actions")).toHaveCSS("width", actionWidth);
        for (const selector of ["#create-room", "#play-computer", "#play-local"]) {
          await expect(page.locator(selector)).toHaveCSS("width", actionWidth);
          await expect(page.locator(selector)).toHaveCSS("height", "48px");
        }
      }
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
  await page.locator("#open-join").click();
  await page.locator("#room-input").fill("invalid!");
  await page.locator("#join").click();
  await expect(page.locator("#room-input")).toHaveAttribute("aria-invalid", "true");
  await expect(page.locator("#join-error")).toContainText("room code");
});

test("room entry formats typed codes and preserves room IDs and private links", async ({ page }) => {
  await page.goto("/");
  await page.locator("#open-join").click();
  const field = page.locator("#room-input");
  await field.pressSequentially("abcdef");
  await expect(field).toHaveValue("ABCDE-F");
  await expect(field).not.toHaveAttribute("aria-invalid", "true");
  await field.pressSequentially("ghjk");
  await expect(field).toHaveValue("ABCDE-FGHJK");
  await expect(page.locator("#join-code")).toHaveText("Room code · ABCDE-FGHJK");
  await field.press("Backspace");
  await expect(page.locator("#join-code")).toBeHidden();
  await expect(page.locator("#join-error")).toBeEmpty();
  await field.fill("");
  const id = "abcdef23-4567-4098-8555-123456789abc";
  await field.pressSequentially(id);
  await expect(page.locator("#join-code")).toContainText(id);
  const link = new URL("/play.html?room=" + id + "#rejoin=abbacafe-4567-4098-8555-123456789abc", page.url()).href;
  await field.fill(link);
  await expect(field).toHaveValue(link);
  await expect(page.locator("#join-code")).toHaveText("Private rejoin link for " + id);
});

test("creation and join show progress through navigation and connection", async ({ page }) => {
  // Hold the connection open without creating real games for this loading-state test.
  await page.routeWebSocket("**/ws/chess", () => {});
  for (const creating of [true, false]) {
    await page.goto("/");
    if (creating) await page.locator("#create-room").click();
    else {
      await page.locator("#open-join").click();
      await page.locator("#room-input").fill("ABCDE-FGHJK");
    }
    const message = creating ? "Creating room…" : "Joining game…";
    const submit = page.locator(creating ? "#setup-form [type=submit]" : "#join");
    // Inspect the departing page synchronously, before the browser commits navigation.
    const progress = await submit.evaluate(button => {
      button.click();
      const status = document.querySelector("#loading");
      return {
        text: status.innerText,
        visible: status.offsetHeight > 0,
        locked: document.querySelector("#create-room").disabled && document.querySelector("#join").disabled
      };
    });
    expect(progress).toEqual({ text: message, visible: true, locked: true });
    await expect(page.locator("#turn-pill")).toHaveText(message);
  }
});

test("landing shortcuts, theme, paste, delayed validation and missing rooms", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, "clipboard", {
    value: { readText: async () => "jkw8j5jec8" }, configurable: true
  }));
  await page.goto("/");
  await expect(page.locator("#preview .piece")).toHaveCount(32);
  await expect(page.locator("#room-input")).toBeHidden();
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Play a friend", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Share one device", exact: true })).toBeVisible();
  await page.locator("#theme").click();
  await page.reload();
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("body")).toHaveCSS("background-color", "rgb(246, 246, 241)");
  await page.locator("#open-join").click();
  const field = page.locator("#room-input");
  await expect(field).toBeFocused();
  await field.fill("A");
  await expect(page.locator("#join-error")).toBeEmpty();
  await page.locator("#paste").click();
  await expect(field).toHaveValue("JKW8J-5JEC8");
  await page.locator("#join").click();
  await expect(page.locator("#room-error-title")).toHaveText("Room missing or expired");
  await expect(page.locator("#board")).toBeHidden();
  await page.getByText("Try another invite").click();
  await expect(field).toBeFocused();
  await page.keyboard.press("Escape");
  await page.locator("#create-room").click();
  await expect(page.locator("#setup")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator("#setup")).toBeHidden();
});

test("host preferences, invite-only QR and sharing, timers, resume and occupied room", async ({ page, browser }) => {
  await page.setViewportSize({width: 320, height: 740});
  await page.addInitScript(() => Object.defineProperty(navigator, "share", {
    value: async data => { window.shared = data; }, configurable: true
  }));
  await page.goto("/");
  await page.locator("#create-room").click();
  await page.fill("#host-name", "Sage");
  await page.locator('[name="side"][value="BLACK"]').check();
  await page.check('#minutes input[value="3"]');
  await expect(page.locator("#clock-note")).toBeVisible();
  await page.locator("#setup-form [type=submit]").click();
  await expect(page.locator("#seat-mode")).toContainText("black");
  await expect(page.locator("#black-strip")).toContainText("Sage");
  await expect(page.locator("#white-clock")).toHaveText("3:00");
  await expect(page.locator(".ticking")).toHaveCount(0);
  const url = await page.locator("#invite-link").inputValue();
  expect(url).not.toMatch(/Sage|rejoin|online=new/);
  await page.locator("#invite-friend").click();
  await page.locator("#share-invite").click();
  expect(await page.evaluate(() => window.shared.url)).toBe(url);
  await expect(page.locator("#invite-dialog")).toBeVisible();
  await expect.poll(() => page.locator("#invite-qr").evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  const pixels = await page.locator("#invite-qr").evaluate(img => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 300;
    const ctx = canvas.getContext("2d");
    ctx.drawImage(img, 0, 0, 300, 300);
    return Array.from(ctx.getImageData(0, 0, 300, 300).data);
  });
  expect(jsQR(Uint8ClampedArray.from(pixels), 300, 300)?.data).toBe(url);
  const guest = await browser.newPage();
  await guest.goto(url);
  await expect(guest.locator("#seat-mode")).toContainText("white");
  await expect(page.locator("#invite-dialog")).toBeHidden();
  await expect(page.locator("#white-clock")).toHaveClass(/ticking/);
  await move(guest, "e2", "e4", "e4");
  await expect(page.locator("#black-clock")).toHaveClass(/ticking/);
  await page.locator("#leave-room").click();
  await expect(page.locator("#confirm-description")).toContainText("clock will keep running");
  await page.locator("#confirm-action").click();
  await expect(page.locator("#resume-room")).toContainText("You play Black · 1 move");
  await page.locator("#resume-room").click();
  await expect(page.locator("#black-clock")).toHaveClass(/ticking/);
  await expect(page.locator("#black-strip")).toContainText("Sage");
  const extra = await browser.newPage();
  await extra.goto(url);
  await expect(extra.locator("#room-error-title")).toHaveText("Room full");
  await extra.close();
  await guest.close();
});


test("board keeps controls together and opens history on demand", async ({ page }) => {
  await page.goto("/");
  await page.locator("#theme").click();
  await page.locator("#play-local").click();
  await expect(page.locator("#theme")).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#board .piece")).toHaveCount(32);
  await expect(page.locator("#history-panel")).toBeHidden();
  await expect(page.locator("#open-moves")).toBeDisabled();
  await move(page, "e2", "e4", "e4");
  await expect(page.locator("#history-panel")).toBeHidden();
  for (const width of [1280, 390, 320]) {
    await page.setViewportSize({ width, height: width === 320 ? 568 : 800 });
    const board = await page.locator("#board").boundingBox();
    const actions = await page.locator(".game-actions").boundingBox();
    expect(Math.abs(board.x + board.width / 2 - width / 2)).toBeLessThan(1);
    expect(actions.y).toBeGreaterThan(board.y + board.height);
    expect(actions.y + actions.height).toBeLessThanOrEqual(await page.evaluate(() => innerHeight));
    await page.locator("#open-moves").click();
    await expect(page.locator("#history-panel")).toBeVisible();
    await page.getByRole("button", { name: "Review move 1, White e4" }).click();
    if (width >= 960) await expect(page.locator("#moves-dialog")).toBeVisible();
    else await expect(page.locator("#moves-dialog")).toBeHidden();
    await expect(page.locator("#review-position")).toContainText("e4");
    await page.locator("#review-exit").click();
  }
});
