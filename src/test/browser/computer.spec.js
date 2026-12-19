import { test, expect } from "@playwright/test";

const square = (page, id) => page.locator('[data-square="' + id + '"]');

async function start(page, side, level, minutes = "0") {
  await page.goto("/");
  await page.getByRole("button", { name: "Play vs computer" }).click();
  await expect(page.locator("#difficulty input")).toHaveCount(5);
  await page.check(`#difficulty input[value="${level}"]`);
  await page.locator('[name="side"][value="' + side + '"]').check();
  await page.check(`#minutes input[value="${minutes}"]`);
  await page.getByRole("button", { name: "Start game" }).click();
  await expect(page.locator(".square")).toHaveCount(64);
}

test("Stockfish hints, real reply, separate resume and takeback", async ({ page }) => {
  await page.goto("/play.html");
  await expect(page.locator(".square")).toHaveCount(64);
  const wasm = page.waitForResponse(/stockfish.*\.wasm/);
  await start(page, "WHITE", "2");
  await expect(page.locator("#black-strip")).toContainText("Stockfish · Easy");
  await page.locator("#hint").click();
  expect((await wasm).headers()["content-type"]).toContain("application/wasm");
  await expect(page.locator(".square.hint")).toHaveCount(1, { timeout: 10000 });
  await expect(page.locator(".hint-arrow")).toHaveCount(0);
  await page.getByRole("button", { name: "Reveal" }).click();
  await expect(page.locator(".hint-arrow")).toBeVisible();
  await expect(page.locator(".square.hint")).toHaveCount(2);
  await expect(page.locator(".move-cell")).toHaveCount(0);
  await square(page, "e2").click();
  await square(page, "e4").click();
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await expect(page.locator(".square.hint")).toHaveCount(0);
  await page.locator("#home-link").click();
  await expect(page.locator("#resume-local")).toContainText("0 moves");
  await expect(page.locator("#resume-computer")).toContainText("Easy · White · 2 moves");
  await page.locator("#resume-computer").click();
  await page.locator("#undo").click();
  await expect(page.locator(".move-cell")).toHaveCount(0);
  await expect(square(page, "e2")).toHaveAccessibleName(/White pawn/);
  await expect(page.locator("#undo")).toBeDisabled();
});

test("a quick Stockfish reply pauses after the player's piece lands and glides into place", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await start(page, "WHITE", "1");
  await page.evaluate(() => {
    window.slides = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      const animation = animate.call(this, frames, options);
      if (this.matches(".piece-animation")) {
        const slide = { start: performance.now(), duration: options.duration };
        window.slides.push(slide);
        animation.finished.then(() => { slide.end = performance.now(); });
      }
      return animation;
    };
  });
  await square(page, "e2").click();
  await square(page, "e4").click();
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  const [player, engine] = await page.evaluate(() => window.slides);
  expect(engine.start - player.end).toBeGreaterThanOrEqual(1150);
  for (const slide of [player, engine]) {
    expect(slide.duration).toBeGreaterThanOrEqual(300);
    expect(slide.duration).toBeLessThanOrEqual(480);
  }
});

test("takeback cancels a ready reply during the pause", async ({ page }) => {
  await page.addInitScript(() => {
    window.Worker = class extends Worker {
      constructor(...args) {
        super(...args);
        this.addEventListener("message", event => {
          if (event.data.startsWith("bestmove ")) window.replyReady = true;
        });
      }
    };
  });
  await start(page, "WHITE", "1");
  await square(page, "d2").click();
  await square(page, "d4").click();
  await page.waitForFunction(() => window.replyReady);
  await expect(page.locator("#turn-pill")).toContainText("thinking");
  await page.locator("#undo").click();
  await expect(page.locator(".move-cell")).toHaveCount(0);
  await square(page, "e2").click();
  await square(page, "e4").click();
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator(".move-cell").first()).toHaveText("e4");
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
});

test("Stockfish opens as White, timed game, PGN and rematch on mobile", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await start(page, "BLACK", "3", "5");
  await expect(page.locator(".square").first()).toHaveAttribute("data-square", "h1");
  await expect(page.locator("#white-strip")).toContainText("Stockfish · Intermediate");
  await expect(page.locator("#turn-pill")).toHaveText("Your move", { timeout: 10000 });
  await expect(page.locator("#black-clock")).toHaveClass(/ticking/);
  await expect(page.locator("#hint")).toBeHidden();
  await expect(page.locator("#undo")).toBeHidden();
  await page.reload();
  await expect(page.locator(".move-cell")).toHaveCount(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.locator("#open-more").click();
  await page.locator("#resign").click();
  await page.locator("#confirm-action").click();
  await expect(page.locator("#result-title")).toHaveText("White wins");
  await expect(page.locator(".ticking")).toHaveCount(0);
  await page.locator("#review-result").click();
  await expect(page.locator("#review-position")).toHaveText("Starting position");
  await page.locator("#review-exit").click();
  await page.locator("#open-more").click();
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  let pgn = "";
  for await (const chunk of await (await download).createReadStream()) pgn += chunk;
  expect(pgn).toContain('[White "Stockfish · Intermediate"]');
  expect(pgn).toContain('[Result "1-0"]');
  await page.locator("#show-result").click();
  await page.locator("#play-again").click();
  await expect(page.locator("#black-strip")).toContainText("Stockfish · Intermediate");
  await expect(page.locator(".square").first()).toHaveAttribute("data-square", "a8");
  await expect(page.locator("#black-clock")).toHaveText("5:00");
});

test("computer turn is locked and can be taken back during engine loading", async ({ page }) => {
  let release;
  const hold = new Promise(resolve => { release = resolve; });
  await page.route("**/*.wasm", async route => { await hold; await route.continue(); });
  await start(page, "WHITE", "5");
  await square(page, "d2").click();
  await square(page, "d4").click();
  await expect(page.locator("#turn-pill")).toContainText("thinking");
  await expect(square(page, "d7")).toHaveAttribute("aria-disabled", "true");
  await page.locator("#undo").click();
  release();
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await expect(page.locator(".move-cell")).toHaveCount(0);
  await page.reload();
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await expect(page.locator(".move-cell")).toHaveCount(0);
});

test("Stockfish startup failure can retry the same position and keep playing", async ({ page }) => {
  await page.route("**/stockfish-19-lite-single.js", route => route.abort(), { times: 1 });
  await start(page, "BLACK", "1");
  await expect(page.locator("#computer-message")).toContainText("unavailable");
  await page.locator("#retry-computer").click();
  await expect(page.locator(".move-cell")).toHaveCount(1, { timeout: 10000 });
  await expect(page.locator("#undo")).toBeDisabled();
  await square(page, "e7").click();
  await square(page, "e5").click();
  await expect(page.locator(".move-cell")).toHaveCount(3);
  await page.locator("#undo").click();
  await expect(page.locator(".move-cell")).toHaveCount(1);
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
});

test("random side persists through reload and a new game opens difficulty settings", async ({ page }) => {
  await start(page, "RANDOM", "4");
  const first = page.locator(".square").first();
  const orientation = await first.getAttribute("data-square");
  expect(["a8", "h1"]).toContain(orientation);
  await expect(page.locator(".player-name").filter({ hasText: "Stockfish" })).toHaveText("Stockfish · Advanced");
  if (orientation === "a8") {
    await square(page, "e2").click();
    await square(page, "e4").click();
    await expect(page.locator(".move-cell").first()).toHaveText("e4");
  }
  await page.reload();
  await expect(first).toHaveAttribute("data-square", orientation);
  await expect(page.locator("#turn-pill")).toHaveText("Your move", {timeout: 10000});
  await expect(page.locator(".move-cell")).toHaveCount(orientation === "a8" ? 2 : 1);
  await page.locator("#open-more").click();
  await page.locator("#new-game").click();
  await page.locator("#confirm-action").click();
  await expect(page.locator("#difficulty")).toBeVisible();
});
