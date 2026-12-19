import { test, expect } from "@playwright/test";

async function play(page, ...moves) {
  for (const [index, move] of moves.entries()) {
    for (const square of move.match(/../g)) await page.locator('[data-square="' + square + '"]').click();
    await expect(page.locator(".move-cell")).toHaveCount(index + 1);
  }
}

test("board size, checking piece, notation and replay follow the position", async ({ page }) => {
  await page.goto("/play.html");
  await page.click("#open-more");
  await page.selectOption("#board-size", "compact");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-size", "compact");
  await play(page, "f2f3", "e7e5", "g2g4", "d8h4");
  await expect(page.locator(".checking-piece.last-destination")).toHaveAttribute("data-square", "h4");
  await expect(page.locator(".in-check")).toHaveAttribute("data-square", "e1");
  await page.click("#review-result");
  await expect(page.locator("#review-position")).toHaveText("Starting position");
  await page.keyboard.press("End");
  await expect(page.locator("#review-position")).toContainText("2… Qh4#");
  await expect(page.locator(".checking-piece")).toHaveCount(1);
  await page.keyboard.press("ArrowLeft");
  await expect(page.locator("#review-position")).toContainText("2. g4");
  await expect(page.locator(".checking-piece")).toHaveCount(0);
  await page.keyboard.press("Home");
  await page.click("#review-play");
  await expect(page.locator("#review-position")).toContainText("1. f3");
  await page.click("#review-play");
  await expect(page.locator("#review-play")).toHaveText("Replay");
  await page.click("#review-play");
  await expect(page.locator("#review-position")).toContainText("Qh4#");
  await expect(page.locator("#review-play")).toHaveText("Replay");
});

test("wide move history stays beside the playable board and collapses on demand", async ({ page }) => {
  await page.goto("/play.html");
  await play(page, "e2e4");
  await page.click("#open-moves");
  const board = await page.locator("#board").boundingBox();
  expect((await page.locator("#moves-dialog").boundingBox()).x).toBeGreaterThan(board.x + board.width);
  await page.click('[data-square="e7"]');
  await page.click('[data-square="e5"]');
  await expect(page.locator(".move-cell")).toHaveCount(2);
  await page.click("#open-moves");
  await expect(page.locator("#moves-dialog")).toBeHidden();
});

test("resume thumbnail, starting fresh and result export", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/play.html");
  await play(page, "e2e4", "d7d5", "e4d5");
  await page.click("#home-link");
  await expect(page.locator("#resume-local.latest .mini-board .piece")).toHaveCount(31);
  await expect(page.locator("#resume-local time")).toContainText("Played");
  await expect(page.locator("#play-local")).toContainText("New local game");
  await page.click("#play-local");
  await page.getByRole("button", { name: "Cancel" }).click();
  await page.click("#resume-local");
  await page.click("#open-more");
  await page.click("#resign");
  await page.click("#confirm-action");
  await expect(page.locator("#result-moves")).toHaveText("3");
  await expect.poll(async () => {
    const board = await page.locator("#board").boundingBox();
    const result = await page.locator("#game-result").boundingBox();
    return board.y + board.height <= result.y;
  }).toBe(true);
  await expect(page.locator("#result-captures")).toHaveText("1");
  await expect(page.locator("#result-duration")).toHaveText(/^\d+:\d\d$/);
  const download = page.waitForEvent("download");
  await page.click("#result-export");
  expect((await download).suggestedFilename()).toMatch(/\.pgn$/);
  await page.click("#result-home");
  await page.click("#play-local");
  await expect(page.locator("#turn-pill")).toHaveText("White to move");
  await expect(page.locator(".move-cell")).toHaveCount(0);
});

test("appearance swatches, animation sample and move colors are independent", async ({ page }) => {
  await page.goto("/play.html");
  await page.click("#open-more");
  await page.click("#open-appearance");
  await page.click('#piece-samples [aria-label="Bold"]');
  await page.click('#board-samples [aria-label="High contrast"]');
  await page.click("#preview-motion");
  await expect(page.locator(".appearance-preview")).toHaveAttribute("data-board", "contrast");
  await page.click("#marker-options summary");
  await page.selectOption("#legal-color", "red");
  await page.selectOption("#highlight-color", "blue");
  await page.click("#appearance [type=submit]");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-legal", "red");
  await expect(page.locator("html")).toHaveAttribute("data-highlight", "blue");
  await expect(page.locator("html")).toHaveAttribute("data-board", "contrast");
  await expect(page.locator("#board [data-set=bold]")).toHaveCount(32);
});

test("review shows the live turn and only a timed disconnect counts down", async ({ page, browser }) => {
  await page.goto("/#create");
  await page.check('#minutes input[value="3"]');
  await page.click("#setup-form [type=submit]");
  await expect(page.locator("#waiting-note")).toBeVisible();
  const guest = await browser.newPage({ reducedMotion: "reduce" });
  try {
    await guest.goto(await page.inputValue("#invite-link"));
    await expect(page.locator("#turn-pill")).toHaveText("Your move");
    await expect(page.locator("#white-strip .connection")).toHaveAttribute("data-quality", /^[123]$/);
    await page.click("#open-more");
    await page.click("#time-alerts");
    await expect(page.locator("#time-alerts")).toHaveAttribute("aria-pressed", "true");
    await page.keyboard.press("Escape");
    await play(page, "e2e4");
    await page.click("#open-moves");
    await page.click(".move-cell");
    await expect(page.locator("#review-live")).toContainText("Black to move");
    await expect(guest.locator("#turn-pill")).toHaveText("Your move");
    await guest.click('[data-square="e7"]');
    await guest.click('[data-square="e5"]');
    await expect(page.locator("#review-exit")).toContainText("Your turn");
    await expect(page.locator("#review-live")).toContainText("White to move");
    await page.click("#review-exit");
    await expect(page.locator('[data-square="e5"]')).toHaveAccessibleName(/Black pawn/);
  } finally {
    await guest.close();
  }
  await expect(page.locator("#disconnect-note")).toContainText("Your time remaining");
});

test("a two-capture takeback animates both plies and restores both pawns", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(async () => {
    const { secureFetch } = await import("/session.js");
    async function post(path, body) {
      const response = await secureFetch("/api/computer" + path, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body)
      });
      return response.json();
    }
    const { game } = await post("", { color: "WHITE", level: 1, minutes: 0 });
    for (const [revision, move] of ["e2e4", "d7d5", "e4d5", "d8d5"].entries()) {
      await post("/" + game.gameId, { type: "move", revision, move: { from: move.slice(0, 2), to: move.slice(2) } });
    }
    sessionStorage.setItem("square-one.computer", game.gameId);
  });
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/play.html?computer");
  await expect(page.locator(".move-cell")).toHaveCount(4);
  await page.evaluate(() => {
    window.restored = [];
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (frames, options) {
      if (options.direction === "reverse") window.restored.push(this.dataset.type);
      return animate.call(this, frames, options);
    };
  });
  await page.click("#undo");
  await expect(page.locator(".move-cell")).toHaveCount(2);
  expect(await page.evaluate(() => window.restored)).toEqual(["PAWN", "PAWN"]);
  await expect(page.locator('[data-square="e4"]')).toHaveAccessibleName(/White pawn/);
  await expect(page.locator('[data-square="d5"]')).toHaveAccessibleName(/Black pawn/);
  await expect(page.locator(".capture-overlay")).toHaveCount(0);
});
