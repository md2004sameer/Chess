import { test, expect } from "@playwright/test";

const square = (page, key) => page.locator('[data-square="' + key + '"]');
async function play(page, move) {
  await square(page, move.slice(0, 2)).click();
  await square(page, move.slice(2)).click();
}

async function startDrag(page) {
  for (const key of ["e2", "e4"]) {
    const { x, y, width, height } = await square(page, key).boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2, { steps: 4 });
    if (key === "e2") await page.mouse.down();
  }
  await expect(page.locator(".drag-piece")).toHaveCount(1);
}

const practice = "/play.html?computer=new&color=WHITE&level=1&minutes=0";
const timed = "/play.html?computer=new&color=WHITE&level=1&minutes=3";

test("a hint arriving during a drag keeps the pawn in hand", async ({ page }) => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/*.wasm", async route => { await gate; await route.continue(); });
  await page.goto(practice);
  await page.locator("#hint").click();
  await startDrag(page);
  release();
  await expect(page.locator(".square.hint")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator(".drag-piece")).toHaveCount(1);
  await page.mouse.up();
  await expect(page.locator(".move-cell").first()).toHaveText("e4");
});

test("renaming an opponent preserves an active online drag", async ({ page, browser }) => {
  await page.goto("/play.html?online=new");
  await expect(page.locator("#invite-friend")).toBeVisible();
  const guest = await browser.newPage();
  try {
    await guest.goto(await page.locator("#invite-link").inputValue());
    await expect(page.locator("#turn-pill")).toHaveText("Your move");
    await guest.locator("#open-more").click();
    await guest.locator("#name-title").click();
    await guest.locator("#black-name").fill("River");
    await startDrag(page);
    await guest.locator("#name-form button").click();
    await expect(page.locator("#black-strip")).toContainText("River");
    await expect(page.locator(".drag-piece")).toHaveCount(1);
    await page.mouse.up();
    await expect(guest.locator(".move-cell")).toHaveText("e4");
  } finally {
    await guest.close();
  }
});

test("local recovery never substitutes an empty legal list after a dropped snapshot", async ({ page }) => {
  await page.goto("/play.html");
  await expect(square(page, "e2")).toBeVisible();
  await page.route("**/snapshot", route => route.abort(), { times: 1 });
  await play(page, "e2e4");
  await expect(page.locator("#turn-pill")).toHaveText("Black to move");
  await play(page, "e7e5");
  await expect(page.locator(".move-cell")).toHaveText(["e4", "e5"]);
  await page.route("**/snapshot", route => route.abort());
  await play(page, "g1f3");
  await expect(page.locator("#retry-local")).toBeVisible();
  await expect(square(page, "b8")).toHaveAttribute("aria-disabled", "true");
  await page.unroute("**/snapshot");
  await page.locator("#retry-local").click();
  await expect(page.locator(".move-cell")).toHaveText(["e4", "e5", "Nf3"]);
  await expect(square(page, "b8")).toHaveAttribute("aria-disabled", "false");
});

test("a computer game recovers lost requests and lost responses exactly once", async ({ page }) => {
  await page.goto(practice);
  await expect(square(page, "e2")).toBeVisible();
  let attempts = 0;
  await page.route("**/api/computer/*", async route => {
    if (route.request().method() === "POST") {
      attempts++;
      if (attempts === 1) return route.abort();
      if (attempts === 3) {
        await route.fetch();
        return route.abort();
      }
    }
    return route.continue();
  });
  await play(page, "e2e4");
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  expect(attempts).toBe(3);
});

test("a failed timed engine really stops the clock, then resumes on a legal reply", async ({ page }) => {
  await page.route("**/stockfish-19-lite-single.js", route => route.abort(), { times: 1 });
  await page.goto(timed);
  await play(page, "e2e4");
  await expect(page.locator("#computer-message")).toContainText("Clock paused");
  await expect(page.locator(".ticking")).toHaveCount(0);
  const id = await page.evaluate(() => sessionStorage.getItem("square-one.computer"));
  const response = await page.request.get("/api/computer/" + id);
  expect((await response.json()).clock.startedAt).toBe(0);
  await page.locator("#retry-computer").click();
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator("#white-clock")).toHaveClass(/ticking/);
});

test("a player can select a piece while Stockfish lands", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(timed);
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      const animation = animate.apply(this, args);
      if (this.matches(".piece-animation.black-piece")) animation.pause();
      return animation;
    };
  });
  await play(page, "e2e4");
  await expect(page.locator(".piece-animation.black-piece")).toHaveCount(1, { timeout: 10000 });
  await expect(page.locator("#white-clock")).toHaveClass(/ticking/);
  await square(page, "g1").click();
  await expect(square(page, "f3")).toHaveAccessibleName(/legal destination/);
  await expect(page.locator(".piece-animation")).toHaveCount(0);
});

test("landscape keeps the board, players and controls within reach", async ({ page }) => {
  await page.goto(practice);
  await expect(square(page, "a1")).toBeVisible();
  for (const [width, height] of [[844, 390], [667, 375], [568, 320]]) {
    await page.setViewportSize({ width, height });
    await expect(async () => {
      for (const id of ["board", "white-strip", "black-strip", "hint", "open-more"]) {
        const box = await page.locator("#" + id).boundingBox();
        expect(box.y).toBeGreaterThanOrEqual(0);
        expect(box.y + box.height).toBeLessThanOrEqual(height);
        expect(box.x + box.width).toBeLessThanOrEqual(width);
        if (id === "board") expect(Math.abs(box.width - box.height)).toBeLessThan(2);
      }
    }).toPass({ timeout: 3000 });
  }
  await page.locator("#open-more").click();
  await page.locator("#open-appearance").click();
  const fits = await page.locator("#appearance").evaluate(dialog =>
    dialog.scrollHeight <= dialog.clientHeight && dialog.scrollWidth <= dialog.clientWidth);
  expect(fits).toBe(true);
});

test("animation preference persists and captured material follows the reviewed position", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/play.html");
  await page.locator("#open-more").click();
  await page.locator("#open-appearance").click();
  await page.selectOption("#animation-speed", "off");
  await page.locator("#appearance [type=submit]").click();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-speed", "off");
  for (const [index, move] of ["e2e4", "d7d5", "e4d5"].entries()) {
    await play(page, move);
    await expect(page.locator(".move-cell")).toHaveCount(index + 1);
  }
  await expect(page.locator("#white-strip .material")).toHaveText("+1");
  await page.locator("#open-moves").click();
  await page.locator(".move-cell").first().click();
  await expect(page.locator("#review-position")).toContainText("e4");
  await expect(page.locator(".material")).toHaveCount(0);
  await page.locator("#review-exit").click();
  await expect(page.locator(".material")).toHaveText("+1");
});

test("castling moves both pieces together at the saved speed", async ({ page }) => {
  await page.goto("/play.html");
  for (const [index, move] of ["e2e4", "e7e5", "g1f3", "b8c6", "f1c4", "f8c5"].entries()) {
    await play(page, move);
    await expect(page.locator(".move-cell")).toHaveCount(index + 1);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.locator("#open-more").click();
  await page.locator("#open-appearance").click();
  await page.selectOption("#animation-speed", "slow");
  await page.locator("#appearance [type=submit]").click();
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    window.castle = [];
    Element.prototype.animate = function (frames, options) {
      if (this.matches(".piece-animation")) window.castle.push([this.dataset.type, options.duration]);
      return animate.call(this, frames, options);
    };
  });
  await play(page, "e1g1");
  await expect(page.locator(".move-cell").last()).toHaveText("O-O");
  const slides = await page.evaluate(() => window.castle);
  expect(slides.map(([type]) => type)).toEqual(["KING", "ROOK"]);
  expect(slides[0][1]).toBeGreaterThan(400);
  expect(slides[1][1]).toBe(slides[0][1]);
  await expect(square(page, "g1")).toHaveAccessibleName(/White king/);
  await expect(square(page, "f1")).toHaveAccessibleName(/White rook/);
  await expect(page.locator(".piece-animation")).toHaveCount(0);
});

test("a timeout draw is shown and exported as a draw", async ({ page }) => {
  await page.route("**/api/computer", async route => {
    const response = await route.fetch();
    const json = await response.json();
    json.game.status = "DRAW_TIMEOUT";
    json.legal = [];
    await route.fulfill({ response, json });
  });
  await page.goto(timed);
  await expect(page.locator("#result-title")).toHaveText("Draw");
  await expect(page.locator("#result-reason")).toContainText("Insufficient mating material");
  await page.locator("#game-result .result-dismiss").click();
  await page.locator("#open-more").click();
  const download = page.waitForEvent("download");
  await page.locator("#export").click();
  let pgn = "";
  for await (const chunk of await (await download).createReadStream()) pgn += chunk;
  expect(pgn).toContain('[Result "1/2-1/2"]');
});

test("moves keep the board, pieces and turn indicator visible through confirmation", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto(practice);
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await page.evaluate(() => {
    const board = document.querySelector("#board");
    const observe = () => {
      if (!document.querySelector(".player-state:not(:empty)")) window.turnDisappeared = true;
      if (board.querySelector(".confirmed")) window.flashed = true;
    };
    new MutationObserver(observe).observe(document.querySelector(".board-column"), {
      childList: true, subtree: true, attributeFilter: ["class"]
    });
    window.grid = [...board.children];
    window.icons = [...board.querySelectorAll(".chess-piece")];
    window.pawn = board.querySelector('[data-square="e2"] .chess-piece');
  });
  await play(page, "e2e4");
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator(".piece-animation")).toHaveCount(0);
  await expect(page.locator(".last-move")).toHaveCount(2);
  expect(await page.evaluate(() => ({
    stableGrid: window.grid.every((square, i) => document.querySelector("#board").children[i] === square),
    stablePieces: window.icons.every(icon => icon.isConnected),
    pawnLanded: window.pawn === document.querySelector('[data-square="e4"] .chess-piece'),
    blink: Boolean(window.flashed || window.turnDisappeared)
  }))).toEqual({ stableGrid: true, stablePieces: true, pawnLanded: true, blink: false });
});

test("a dropped capture stays on its square while waiting for the server", async ({ page }) => {
  await page.goto("/play.html");
  await play(page, "e2e4");
  await expect(page.locator(".move-cell")).toHaveCount(1);
  await play(page, "d7d5");
  await expect(page.locator(".move-cell")).toHaveCount(2);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/moves", async route => { await gate; await route.continue(); }, { times: 1 });
  const pawn = await square(page, "e4").locator(".chess-piece").elementHandle();
  try {
    await square(page, "e4").dragTo(square(page, "d5"));
    await expect(page.locator("#board")).toHaveAttribute("aria-busy", "true");
    await expect(square(page, "e4").locator(".piece")).toHaveCount(0);
    await expect(square(page, "d5").locator(".piece")).toHaveCount(1);
    expect(await pawn.evaluate(icon => icon.parentElement?.dataset.square)).toBe("d5");
  } finally {
    release();
  }
  await expect(page.locator(".move-cell").last()).toHaveText("exd5");
  expect(await pawn.evaluate(icon => icon.parentElement?.dataset.square)).toBe("d5");
  await expect(square(page, "d5").locator(".white-piece")).toBeVisible();
});
