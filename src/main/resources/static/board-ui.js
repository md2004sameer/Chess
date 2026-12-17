const svgNS = "http://www.w3.org/2000/svg";

export function pieceIcon(type, color) {
  const svg = document.createElementNS(svgNS, "svg");
  svg.classList.add("piece", color === "WHITE" ? "white-piece" : "black-piece");
  svg.setAttribute("aria-hidden", "true");
  const use = document.createElementNS(svgNS, "use");
  use.setAttribute("href", "pieces.svg#" + type);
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
