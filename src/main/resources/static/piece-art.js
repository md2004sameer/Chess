// Shared vector geometry for the wood and glass finishes. The light falls from the upper left.
const finishes = {
  maple: ["#c88747", "#ffe6ab", "#f6cb85", "#db9d54", "#9c5e2b", "#efbf7b"],
  walnut: ["#3f1c12", "#935636", "#713b27", "#49251c", "#2b120e", "#73402b"],
  frost: ["#c2f1ff", "#ffffff", "#e1f9ff", "#b0d9ef", "#77a8c8", "#f5ffff"],
  cobalt: ["#172749", "#647db5", "#385680", "#1b315d", "#0e1c3d", "#799dd6"]
};

function paints([name, colors]) {
  const wood = name === "maple" || name === "walnut";
  const glass = name === "frost" || name === "cobalt";
  const stops = [0, 21, 38, 65, 89, 100].map((offset, i) =>
    `<stop offset="${offset}%" stop-color="${colors[i]}" stop-opacity="${glass && i > 1 ? .76 : 1}"/>`).join("");
  return `
    <linearGradient id="${name}-body">${stops}</linearGradient>
    <radialGradient id="${name}-orb" cx=".32" cy=".24" r=".8">
      <stop stop-color="${colors[1]}"/><stop offset=".45" stop-color="${colors[2]}"/>
      <stop offset=".9" stop-color="${colors[4]}"/><stop offset="1" stop-color="${colors[5]}"/>
    </radialGradient>
    ${wood ? `<pattern id="${name}-grain" width="1" height="1" viewBox="0 0 100 100" preserveAspectRatio="none">
      <rect width="100" height="100" fill="url(#${name}-body)"/>
      <path d="M-6 27Q13 30 42 18T110 13M-6 35Q18 36 43 23T110 18M-4 49Q23 39 43 37T106 28M-2 59Q13 49 48 50T110 46M-7 64Q13 54 45 54T103 52M-5 74Q13 66 57 69T110 64M-2 90Q22 80 63 82T110 78"
        fill="none" stroke="#622801" stroke-width="2" opacity=".19"/>
    </pattern>` : ""}`;
}

const foot = `
  <path d="M22 73Q50 69 78 73L86 81Q88 83 88 87V91H12V87Q12 83 14 81Z"/>
  <path d="M14 83Q50 79 86 83V90H14Z" stroke="none" fill="#130f17" opacity=".18"/>
  <path d="M16 83Q50 80 84 83" stroke="currentColor" stroke-width="2.2" fill="none"/>
  <path d="M21 78Q39 75 60 76" stroke="white" stroke-width="2.8" opacity=".42" fill="none"/>
  <path d="M22 73Q50 69 78 73" stroke-width="6" fill="none"/>
  <path d="M22 73Q50 69 78 73" stroke="currentColor" stroke-width="2.2" fill="none"/>`;

const stem = `
  <path d="M34 48Q35 61 22 72Q50 68 78 72Q65 61 66 48Z"/>
  <path d="M36 52Q50 56 64 52L65 60Q52 54 35 60Z" fill="#100c19" stroke="none" opacity=".26"/>
  <path d="M41 56 37 65" stroke="white" stroke-width="3.5" opacity=".4"/>`;

const collar = `
  <path d="M29 51Q27 49 30 46Q50 42 70 46Q73 49 71 51Q50 48 29 51Z"/>
  <path d="M33 48Q42 46 52 46" fill="none" stroke="white" stroke-width="2" opacity=".55"/>`;

const shapes = {
  PAWN: `
    <path d="M22 91V86Q22 81 28 78Q38 72 39 53H61Q62 72 72 78Q78 81 78 86V91Z"/>
    <path d="M25 84Q50 79 75 84V89H25Z" stroke="none" fill="#100d17" opacity=".2"/>
    <path d="M26 83Q50 79 74 83" stroke="currentColor" fill="none" stroke-width="2.3"/>
    <path d="M36 74Q42 68 44 60M30 79 37 77" fill="none" stroke="white" opacity=".48" stroke-width="3"/>
    <path d="M34 54Q32 49 37 47H63Q68 49 66 54Q50 51 34 54Z"/>
    <circle cx="50" cy="32" r="18.5" fill="var(--orb)"/>
    <path d="M39 28Q41 22 47 21" fill="none" stroke="white" opacity=".57" stroke-width="3.7"/>`,
  ROOK: `
    <path d="M25 73Q30 61 30 35L17 28V10H31V20H42V10H58V20H69V10H83V28L70 35Q70 61 75 73Z"/>
    <path d="M20 27H80L68 35H32Z" fill="#090713" stroke="none" opacity=".24"/>
    <path d="M22 27H78M32 37H68M30 65H70" fill="none" stroke="currentColor" stroke-width="2.7"/>
    <path d="M38 43 36 60M24 15V21" stroke="white" opacity=".4" stroke-width="4"/>
    <path d="M27 66H73L78 73H22Z"/>${foot}`,
  KNIGHT: `
    <path d="M19 73Q21 62 33 55Q46 48 45 38Q42 44 34 45L24 55Q20 59 15 56L9 50Q7 47 11 42L25 24Q25 18 33 15L34 5L45 13Q62 9 76 24Q87 36 86 58L81 56L82 67L76 64L77 74Z"/>
    <path d="M50 16Q67 18 74 34Q79 46 75 62L70 59L68 68H51Q68 51 58 29Z" fill="#0d121f" opacity=".33" stroke="none"/>
    <path d="M51 17Q74 25 69 54M47 26Q53 44 34 51" fill="none" stroke="currentColor" stroke-width="3"/>
    <path d="M34 18Q30 24 25 32L18 41M49 48Q48 55 38 62" stroke="white" stroke-width="3.5" opacity=".5" fill="none"/>
    <path d="M28 31 38 26Q36 34 28 31Z" fill="currentColor" stroke="currentColor" stroke-width="1.5"/>
    <path d="m16 47 2-2M21 51l5-3M56 19l6 7" fill="none" stroke="currentColor" stroke-width="2.6"/>${foot}`,
  BISHOP: `${stem}
    <path d="M34 48Q21 41 26 28Q29 19 50 10L60 16L47 32L64 20Q84 38 66 48Z"/>
    <circle cx="50" cy="10" r="6" fill="var(--orb)"/>
    <path d="M34 35Q32 29 45 21" fill="none" stroke="white" opacity=".55" stroke-width="4"/>
    <path d="M33 41Q50 35 67 41" stroke="currentColor" fill="none" stroke-width="2.5"/>${collar}${foot}`,
  QUEEN: `${stem}
    <path d="M29 49 11 24 32 36 28 16 43 32 50 10 57 32 72 16 68 36 89 24 71 49Z"/>
    <path d="M27 42Q50 34 73 42" stroke="currentColor" fill="none" stroke-width="2.6"/>
    <g fill="var(--orb)">
      <circle cx="11" cy="23" r="5.5"/><circle cx="28" cy="15" r="5.5"/>
      <circle cx="50" cy="10" r="6"/><circle cx="72" cy="15" r="5.5"/><circle cx="89" cy="23" r="5.5"/>
    </g>${collar}${foot}`,
  KING: `${stem}
    <path d="M46 26V17H37V10H46V4H54V10H63V17H54V26Z"/>
    <path d="M30 50Q8 36 14 24Q20 12 39 26Q50 15 61 26Q80 12 86 24Q92 36 70 50Z"/>
    <path d="M39 26Q46 31 50 39Q54 31 61 26M26 41Q50 34 74 41" fill="none" stroke="currentColor" stroke-width="3"/>
    <path d="M23 34Q17 24 30 25" fill="none" stroke="white" opacity=".54" stroke-width="4"/>${collar}${foot}`
};

const library = document.createElementNS("http://www.w3.org/2000/svg", "svg");
library.setAttribute("aria-hidden", "true");
library.setAttribute("class", "piece-library");
// Only static artwork is interpolated into this sprite.
library.innerHTML = `<defs>${Object.entries(finishes).map(paints).join("")}</defs>` +
  Object.entries(shapes).map(([type, body]) =>
    `<symbol id="sculpted-${type}" viewBox="0 0 100 100">${body}</symbol>`).join("");
document.body.prepend(library);
