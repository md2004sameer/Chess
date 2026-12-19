import { test, expect } from "@playwright/test";

const square = (page, id) => page.locator('[data-square="' + id + '"]');
async function center(page, id) {
  const { x, y, width, height } = await square(page, id).boundingBox();
  return [x + width / 2, y + height / 2];
}

async function drag(page, from, to) {
  await page.mouse.move(...await center(page, from));
  await page.mouse.down();
  await page.mouse.move(...await center(page, to), { steps: 5 });
  await expect(page.locator(".drag-piece")).toHaveCount(1);
  await expect(square(page, to)).toHaveClass(/drop-target/);
  await page.mouse.up();
  await expect(page.locator(".drag-piece")).toHaveCount(0);
}

async function appearance(page) {
  await page.locator("#open-more").click();
  await page.locator("#open-appearance").click();
  await expect(page.locator("#appearance")).toBeVisible();
}

test("piece and board themes preview independently, persist and reset", async ({ page }) => {
  await page.setViewportSize({width: 320, height: 640});
  await page.goto("/play.html");
  await expect(page.locator('#board [data-set="signature"]')).toHaveCount(32);
  await appearance(page);
  await expect(page.locator("#pieces option")).toHaveText([
    "Standard", "Ivory & Walnut", "Frost & Navy", "Rose & Plum", "Bold"
  ]);
  const preview = page.locator(".appearance-preview .piece");
  const palette = () => preview.evaluateAll(icons => icons.map(icon => {
    const { fill, stroke, strokeWidth } = getComputedStyle(icon);
    return [fill, stroke, strokeWidth].join("/");
  }).join(","));
  const finishes = new Set([await palette()]);
  await expect(page.locator("#board-theme option")).toHaveCount(6);
  for (const [set, board] of [["ivory","walnut"], ["rose","sandstone"], ["bold","ocean"], ["frost","midnight"]]) {
    await page.selectOption("#pieces", set);
    await page.selectOption("#board-theme", board);
    await expect(page.locator('.appearance-preview [data-set="' + set + '"]')).toHaveCount(12);
    await expect(page.locator(".appearance-preview")).toHaveAttribute("data-board", board);
    expect(await preview.evaluateAll(icons => icons.every(icon =>
      icon.querySelector("use").getAttribute("href") === "signature.svg#" + icon.dataset.type
    ))).toBe(true);
    finishes.add(await palette());
    await expect(page.locator("#board [data-set=signature]")).toHaveCount(32);
  }
  expect(finishes.size).toBe(5);
  await page.locator("#appearance [type=submit]").click();
  await expect(page.locator("#more-dialog")).toBeHidden();
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-board", "midnight");
  await expect(page.locator('#board [data-set="frost"]')).toHaveCount(32);
  await appearance(page);
  await page.locator("#reset-appearance").click();
  await page.keyboard.press("Escape");
  await expect(page.locator("html")).toHaveAttribute("data-board", "midnight");
  await page.keyboard.press("Escape");
  await page.locator("#home-link").click();
  await expect(page.locator("#preview [data-set=frost]")).toHaveCount(32);
  await page.locator("#play-local").click();
  await appearance(page);
  await page.locator("#reset-appearance").click();
  await page.locator("#appearance [type=submit]").click();
  await expect(page.locator("html")).toHaveAttribute("data-board", "forest");
  await expect(page.locator("#board [data-set=signature]")).toHaveCount(32);
});

test("retired piece designs fall back to Standard and preserve the board and speed", async ({ page }) => {
  await page.goto("/");
  for (const pieces of ["classic", "wooden", "glass", "minimal"]) {
    await page.evaluate(pieces => localStorage.setItem("square-one.appearance",
      JSON.stringify({ pieces, board: "ocean", speed: "slow" })), pieces);
    await page.reload();
    await expect(page.locator("#preview [data-set=signature] use[href^='signature.svg#']")).toHaveCount(32);
    await expect(page.locator("html")).toHaveAttribute("data-board", "ocean");
    await expect(page.locator("html")).toHaveAttribute("data-speed", "slow");
  }
  await page.locator("#play-local").click();
  await appearance(page);
  await expect(page.locator("#pieces")).toHaveValue("signature");
  await expect(page.locator("#animation-speed")).toHaveValue("slow");
  await expect(page.locator("#board-theme")).toHaveValue("ocean");
});

test("drag, cancel, illegal drop and captures respect board orientation", async ({ page }) => {
  await page.goto("/play.html");
  await expect(page.locator(".square")).toHaveCount(64);
  await page.mouse.move(...await center(page, "e2"));
  await page.mouse.down();
  await page.mouse.move(...await center(page, "e4"), { steps: 4 });
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect(page.locator(".drag-piece, .selected, .move-cell")).toHaveCount(0);
  await drag(page, "e2", "e5");
  await expect(page.locator("#feedback")).toContainText("not legal");
  await expect(square(page, "e5")).toHaveClass(/illegal-target/);
  await expect(page.locator(".move-cell")).toHaveCount(0);
  await drag(page, "e2", "e4");
  await expect(page.locator("#turn-pill")).toHaveText("Black to move");
  await page.locator("#flip-board").click();
  await drag(page, "d7", "d5");
  await expect(page.locator("#turn-pill")).toHaveText("White to move");
  await drag(page, "e4", "d5");
  await expect(page.locator(".move-cell").last()).toHaveText("exd5");
  await expect(square(page, "d5")).toHaveAccessibleName(/White pawn/);
  await expect(page.locator("#white-strip .captured-group .piece")).toHaveCount(1);
  await expect(page.locator(".placed-piece, .drag-source, .drop-target")).toHaveCount(0);
});

test("dragging in computer mode sends one human move and gets one reply", async ({ page }) => {
  await page.goto("/play.html?computer=new&color=WHITE&level=2&minutes=0");
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
  await drag(page, "e2", "e4");
  await expect(page.locator(".move-cell")).toHaveCount(2, { timeout: 10000 });
  await expect(page.locator("#turn-pill")).toHaveText("Your move");
});

test("drag promotion honors the selected piece and animates it", async ({ page }) => {
  await page.goto("/play.html");
  await expect(page.locator(".square")).toHaveCount(64);
  const moves = ["a2a4", "b7b5", "a4b5", "a7a6", "b5a6", "g7g6", "a6a7", "g6g5"];
  for (const [i, move] of moves.entries()) {
    await square(page, move.slice(0, 2)).click();
    await square(page, move.slice(2)).click();
    await expect(page.locator(".move-cell")).toHaveCount(i + 1);
  }
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.evaluate(() => {
    const animate = Element.prototype.animate;
    Element.prototype.animate = function (...args) {
      if (this.matches('.chess-piece[data-type=KNIGHT].white-piece')) window.promoted = true;
      return animate.apply(this, args);
    };
  });
  await drag(page, "a7", "b8");
  await expect(page.locator("#promotion-dialog [data-set=signature]")).toHaveCount(4);
  await page.getByRole("button", { name: "Knight", exact: true }).click();
  await expect(square(page, "b8")).toHaveAccessibleName(/White knight/);
  await expect(page.locator("#white-strip .material")).toHaveText("+7");
  expect(await page.evaluate(() => window.promoted)).toBe(true);
});

test("touch dragging still allows tap-to-move", async ({ page, browserName }) => {
  test.skip(browserName !== "chromium", "Uses Chromium touch input dispatch");
  const client = await page.context().newCDPSession(page);
  await client.send("Emulation.setTouchEmulationEnabled", { enabled: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/play.html");
  await expect(page.locator(".square")).toHaveCount(64);
  async function touch(type, id) {
    const [x, y] = id ? await center(page, id) : [];
    await client.send("Input.dispatchTouchEvent", { type, touchPoints: id ? [{ x, y }] : [] });
  }
  await touch("touchStart", "e2");
  await touch("touchMove", "e3");
  await touch("touchMove", "e4");
  await expect(page.locator(".drag-piece")).toHaveCount(1);
  await touch("touchEnd");
  await expect(page.locator("#turn-pill")).toHaveText("Black to move");
  for (const id of ["d7", "d5"]) {
    await touch("touchStart", id);
    await touch("touchEnd");
  }
  await expect(page.locator(".move-cell")).toHaveCount(2);
});

test("multiplayer drag supports premoves and keeps appearance private", async ({ page, browser }) => {
  await page.goto("/play.html?online=new");
  await expect(page.locator("#turn-pill")).toHaveText("Waiting for a friend");
  const guest = await browser.newPage({ reducedMotion: "reduce" });
  try {
    await guest.goto(await page.locator("#invite-link").inputValue());
    await expect(page.locator("#turn-pill")).toHaveText("Your move");
    await expect(guest.locator("#turn-pill")).toHaveText("Opponent to move");
    await appearance(guest);
    await guest.selectOption("#pieces", "ivory");
    await guest.locator("#appearance [type=submit]").click();
    await drag(guest, "e7", "e5");
    await expect(guest.locator(".premove-square")).toHaveCount(2);
    await expect(square(guest, "e5").locator(".premove-ghost")).toBeVisible();
    await expect(guest.locator(".connection")).toHaveCount(2);
    await drag(page, "e2", "e4");
    await expect(page.locator(".move-cell")).toHaveCount(2);
    await expect(guest.locator(".move-cell")).toHaveCount(2);
    await expect(square(guest, "e5").locator(".piece")).toHaveAttribute("data-set", "ivory");
    await expect(square(page, "e5").locator(".piece")).toHaveAttribute("data-set", "signature");
  } finally {
    await guest.close();
  }
});

test("move, capture, check and mate have distinct audio cues that obey mute", async ({ page }) => {
  await page.goto("/");
  const cues = await page.evaluate(async () => {
    const { setupSound } = await import("./game-tools.js");
    const button = document.createElement("button");
    let notes;
    window.AudioContext = class {
      state = "running";
      currentTime = 0;
      createOscillator() {
        return { frequency: { setValueAtTime: hz => notes.push(hz), exponentialRampToValueAtTime() {} },
          connect: node => node, start() {}, stop() {} };
      }
      createGain() {
        return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} }, connect() {} };
      }
    };
    const play = setupSound(button);
    window.dispatchEvent(new Event("pointerdown"));
    function cue(status, capture = false) {
      notes = [];
      play(status, capture);
      return notes;
    }
    const sounds = [cue("ACTIVE"), cue("ACTIVE", true), cue("CHECK"), cue("CHECKMATE"), cue("CLOCK")];
    button.click();
    return [...sounds, cue("CHECKMATE"), cue("CLOCK")];
  });
  expect(new Set(cues.slice(0, 5).map(notes => notes.join(","))).size).toBe(5);
  expect(cues.slice(5)).toEqual([[], []]);
});
