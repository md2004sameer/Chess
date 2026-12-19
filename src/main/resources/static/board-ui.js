const preferencesKey = "square-one.appearance";
const finishes = ["signature", "ivory", "frost", "rose", "bold"];
const boards = ["forest", "walnut", "ocean", "midnight", "sandstone", "contrast"];
let pieceSet = "signature";
const speeds = { off: 0, fast: .65, normal: 1, slow: 1.45 };

export function animationScale() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : speeds[document.documentElement.dataset.speed];
}

function setAppearance({ pieces, board, speed, highlight, legal } = {}) {
  document.documentElement.dataset.highlight = ["blue", "pink"].includes(highlight) ? highlight : "gold";
  document.documentElement.dataset.legal = ["blue", "red"].includes(legal) ? legal : "ink";
  document.documentElement.dataset.speed = Object.hasOwn(speeds, speed) ? speed : "normal";
  pieceSet = finishes.includes(pieces) ? pieces : "signature";
  document.documentElement.dataset.board = boards.includes(board) ? board : "forest";
  for (const svg of document.querySelectorAll(".piece:not(.swatches .piece)")) svg.dataset.set = pieceSet;
}

function restoreAppearance() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(preferencesKey)); } catch {}
  setAppearance(saved || {});
}
restoreAppearance();
window.addEventListener("pageshow", event => {
  if (event.persisted) restoreAppearance();
});

const svgNS = "http://www.w3.org/2000/svg";

export function pieceIcon(type, color) {
  const svg = document.createElementNS(svgNS, "svg");
  svg.classList.add("piece", color === "WHITE" ? "white-piece" : "black-piece");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svgNS, "use");
  svg.dataset.type = type;
  svg.dataset.set = pieceSet;
  use.setAttribute("href", "signature.svg#" + type);
  svg.append(use);
  return svg;
}

const toggle = document.querySelector("#theme");
function syncTheme() {
  const dark = document.documentElement.dataset.theme !== "light";
  toggle.setAttribute("aria-pressed", String(dark));
  toggle.title = dark ? "Use light mode" : "Use dark mode";
  document.querySelector('meta[name="theme-color"]').content = dark ? "#202321" : "#f6f6f1";
}
toggle.addEventListener("click", () => {
  const theme = document.documentElement.dataset.theme === "light" ? "dark" : "light";
  document.documentElement.dataset.theme = theme;
  try { localStorage.setItem("square-one.theme", theme); } catch {}
  syncTheme();
});
syncTheme();

export function setupAppearance() {
  const size = document.querySelector("#board-size");
  try { size.value = localStorage.getItem("square-one.board-size") || "normal"; } catch {}
  function resizeBoard() {
    document.documentElement.dataset.size = size.value || "normal";
  }
  resizeBoard();
  size.addEventListener("change", () => {
    resizeBoard();
    try { localStorage.setItem("square-one.board-size", size.value); } catch {}
  });
  const dialog = document.querySelector("#appearance");
  const form = dialog.querySelector("form");
  const { pieces, board, speed, highlight, legal } = form.elements;
  const preview = dialog.querySelector(".appearance-preview");
  const open = document.querySelector("#open-appearance");

  for (const color of ["BLACK", "WHITE"]) {
    for (const [i, type] of ["ROOK", "KNIGHT", "BISHOP", "QUEEN", "KING", "PAWN"].entries()) {
      const tile = document.createElement("span");
      tile.className = "sample-tile " + ((i % 2 === 0) === (color === "BLACK") ? "light" : "dark");
      tile.append(pieceIcon(type, color));
      preview.append(tile);
    }
  }

  const samples = [];
  for (const select of [pieces, board]) {
    const group = dialog.querySelector(select === pieces ? "#piece-samples" : "#board-samples");
    for (const option of select.options) {
      const button = document.createElement("button");
      button.type = "button";
      button.title = option.text;
      button.setAttribute("aria-label", option.text);
      if (select === pieces) {
        for (const color of ["WHITE", "BLACK"]) {
          const icon = pieceIcon("KNIGHT", color);
          icon.dataset.set = option.value;
          button.append(icon);
        }
      } else button.dataset.board = option.value;
      button.addEventListener("click", () => {
        select.value = option.value;
        updatePreview();
      });
      samples.push({ button, option });
      group.append(button);
    }
  }

  function testMotion() {
    const knight = preview.querySelector('.white-piece[data-type="KNIGHT"]');
    const target = preview.children[3].firstChild;
    for (const icon of [knight, target]) icon.getAnimations().forEach(animation => animation.cancel());
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const duration = reduced ? 0 : speeds[speed.value] * 340;
    const timing = { duration: duration * 2 + 550, easing: "linear" };
    const landing = duration / timing.duration;
    const moved = { transform: "translate(200%, -100%)" };
    knight.animate([{ transform: "none" }, { ...moved, offset: landing },
      { ...moved, offset: 1 - landing }, { transform: "none" }], timing);
    target.animate([{ opacity: 1 }, { opacity: 0, offset: landing },
      { opacity: 0, offset: 1 - landing }, { opacity: 1 }], timing);
  }
  preview.addEventListener("click", testMotion);
  dialog.querySelector("#preview-motion").addEventListener("click", testMotion);

  function updatePreview() {
    for (const { button, option } of samples) button.setAttribute("aria-pressed", String(option.selected));
    preview.dataset.board = board.value;
    preview.dataset.legal = legal.value;
    preview.dataset.highlight = highlight.value;
    for (const svg of preview.querySelectorAll(".piece")) svg.dataset.set = pieces.value;
  }

  open.addEventListener("click", () => {
    dialog.querySelector("details").open = false;
    highlight.value = document.documentElement.dataset.highlight;
    legal.value = document.documentElement.dataset.legal;
    speed.value = document.documentElement.dataset.speed;
    pieces.value = pieceSet;
    board.value = document.documentElement.dataset.board;
    updatePreview();
    dialog.showModal();
  });
  form.addEventListener("change", updatePreview);
  dialog.querySelector(".result-dismiss").addEventListener("click", () => dialog.close());
  dialog.querySelector("#reset-appearance").addEventListener("click", () => {
    highlight.value = "gold";
    legal.value = "ink";
    speed.value = "normal";
    pieces.value = "signature";
    board.value = "forest";
    updatePreview();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    const settings = Object.fromEntries(new FormData(form));
    setAppearance(settings);
    try { localStorage.setItem(preferencesKey, JSON.stringify(settings)); } catch {}
    dialog.close();
    document.querySelector("#more-dialog").close();
  });
}
