export function exportGame(game, names, resignedColor) {
  const losing = resignedColor || game.activeColor;
  const result = ["RESIGNED", "CHECKMATE", "TIMEOUT"].includes(game.status)
    ? (losing === "WHITE" ? "0-1" : "1-0")
    : (game.status.startsWith("DRAW_") || game.status === "STALEMATE" ? "1/2-1/2" : "*");
  const tags = {
    Event: "Square One Chess", Site: location.hostname, Date: "????.??.??", Round: "-",
    White: names.WHITE || "White", Black: names.BLACK || "Black", Result: result
  };
  const headers = Object.entries(tags).map(([key, value]) =>
    '[' + key + ' "' + value.replace(/["\\]/g, "\\$&").replace(/[\r\n]/g, " ") + '"]').join("\n");
  const tokens = game.sanHistory.map((san, index) =>
    index % 2 ? san : (index / 2 + 1) + ". " + san);
  const lines = [""];
  for (const token of [...tokens, result]) {
    if (lines.at(-1).length + token.length > 78) lines.push("");
    lines[lines.length - 1] += (lines.at(-1) ? " " : "") + token;
  }
  const file = new Blob([headers, "\n\n", lines.join("\n"), "\n"], { type: "application/x-chess-pgn" });
  const link = document.createElement("a");
  link.download = "square-one-" + game.gameId + ".pgn";
  link.href = URL.createObjectURL(file);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function setupSound(button) {
  let context;
  let enabled = true;
  try { enabled = localStorage.getItem("square-one.sound") !== "off"; } catch {}
  function update() {
    button.textContent = enabled ? "Sound on" : "Sound off";
    button.setAttribute("aria-pressed", String(enabled));
  }
  function unlock() {
    if (!enabled || !window.AudioContext) return;
    try {
      context ||= new AudioContext();
      if (context.state === "suspended") context.resume().catch(() => {});
    } catch { button.hidden = true; }
  }
  window.addEventListener("pointerdown", unlock);
  window.addEventListener("keydown", unlock);
  button.addEventListener("click", () => {
    enabled = !enabled;
    unlock();
    update();
    try { localStorage.setItem("square-one.sound", enabled ? "on" : "off"); } catch {}
  });
  update();
  return (check, capture) => {
    if (!enabled || context?.state !== "running") return;
    const now = context.currentTime;
    const notes = check ? [520, 740] : [capture ? 175 : 330];
    notes.forEach((frequency, i) => {
      const start = now + i * 0.09;
      const tone = context.createOscillator();
      const volume = context.createGain();
      tone.type = "triangle";
      tone.frequency.setValueAtTime(frequency, start);
      tone.frequency.exponentialRampToValueAtTime(frequency * 0.72, start + 0.08);
      volume.gain.setValueAtTime(0, start);
      volume.gain.linearRampToValueAtTime(0.09, start + 0.005);
      volume.gain.exponentialRampToValueAtTime(0.0001, start + 0.14);
      tone.connect(volume).connect(context.destination);
      tone.start(start);
      tone.stop(start + 0.15);
    });
  };
}
