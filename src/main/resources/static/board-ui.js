import "./piece-art.js";

const preferencesKey = "square-one.appearance";
const pieceSets = ["signature", "classic", "wooden", "glass", "minimal"];
const boards = ["forest", "walnut", "ocean", "midnight", "sandstone"];
let pieceSet = "signature";
const speeds = { off: 0, fast: .65, normal: 1, slow: 1.45 };

export function animationScale() {
  return matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : speeds[document.documentElement.dataset.speed];
}

function setAppearance(pieces, board, speed) {
  document.documentElement.dataset.speed = Object.hasOwn(speeds, speed) ? speed : "normal";
  pieceSet = pieceSets.includes(pieces) ? pieces : "signature";
  document.documentElement.dataset.board = boards.includes(board) ? board : "forest";
  for (const svg of document.querySelectorAll(".piece")) applySet(svg, pieceSet);
}

function restoreAppearance() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(preferencesKey)); } catch {}
  setAppearance(saved?.pieces, saved?.board, saved?.speed);
}
restoreAppearance();
window.addEventListener("pageshow", event => {
  if (event.persisted) restoreAppearance();
});

const svgNS = "http://www.w3.org/2000/svg";

function applySet(svg, set) {
  const file = { signature: "signature.svg#", classic: "classic.svg#", minimal: "pieces.svg#" }[set] || "#sculpted-";
  svg.dataset.set = set;
  svg.firstElementChild.setAttribute("href", file + svg.dataset.type);
}

export function pieceIcon(type, color, set = pieceSet) {
  const svg = document.createElementNS(svgNS, "svg");
  svg.classList.add("piece", color === "WHITE" ? "white-piece" : "black-piece");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svgNS, "use");
  svg.dataset.type = type;
  svg.append(use);
  applySet(svg, set);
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
  const dialog = document.querySelector("#appearance");
  const form = dialog.querySelector("form");
  const { pieces, board, speed } = form.elements;
  const preview = dialog.querySelector(".appearance-preview");
  const open = document.querySelector("#open-appearance");

  function updatePreview() {
    preview.dataset.board = board.value;
    preview.replaceChildren();
    for (const color of ["BLACK", "WHITE"]) {
      for (const [i, type] of ["ROOK", "KNIGHT", "BISHOP", "QUEEN", "KING", "PAWN"].entries()) {
        const tile = document.createElement("span");
        tile.className = "sample-tile " + ((i % 2 === 0) === (color === "BLACK") ? "light" : "dark");
        tile.append(pieceIcon(type, color, pieces.value));
        preview.append(tile);
      }
    }
  }

  open.addEventListener("click", () => {
    speed.value = document.documentElement.dataset.speed;
    pieces.value = pieceSet;
    board.value = document.documentElement.dataset.board;
    updatePreview();
    dialog.showModal();
  });
  form.addEventListener("change", updatePreview);
  dialog.querySelector(".result-dismiss").addEventListener("click", () => dialog.close());
  dialog.querySelector("#reset-appearance").addEventListener("click", () => {
    speed.value = "normal";
    pieces.value = "signature";
    board.value = "forest";
    updatePreview();
  });
  form.addEventListener("submit", event => {
    event.preventDefault();
    setAppearance(pieces.value, board.value, speed.value);
    try { localStorage.setItem(preferencesKey, JSON.stringify({ pieces: pieceSet, board: board.value, speed: speed.value })); } catch {}
    dialog.close();
    document.querySelector("#more-dialog").close();
  });
}
