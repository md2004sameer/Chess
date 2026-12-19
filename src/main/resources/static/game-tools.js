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
  // A brief wooden tap for the landing and a lower double knock on captures.
  function note(start, hz, seconds, gain, endHz = hz) {
    const oscillator = context.createOscillator();
    const volume = context.createGain();
    oscillator.type = "sine";
    oscillator.frequency.setValueAtTime(hz, start);
    oscillator.frequency.exponentialRampToValueAtTime(endHz, start + seconds);
    volume.gain.setValueAtTime(0, start);
    volume.gain.linearRampToValueAtTime(gain, start + .003);
    volume.gain.exponentialRampToValueAtTime(.0001, start + seconds);
    oscillator.connect(volume).connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + seconds);
  }

  return (status, capture) => {
    if (!enabled || context?.state !== "running") return;
    const now = context.currentTime;
    if (status === "CLOCK") {
      note(now, 880, .09, .09);
      note(now + .12, 1175, .12, .08);
      return;
    }
    if (capture) {
      note(now, 286, .12, .19, 165);
      note(now, 1250, .05, .06, 930);
      note(now + .046, 427, .11, .13, 264);
    } else {
      note(now, 570, .095, .14, 395);
      note(now, 1430, .058, .065, 980);
      note(now, 2840, .035, .02);
    }
    if (status === "CHECK") {
      note(now + .06, 659, .18, .075);
      note(now + .14, 880, .24, .08);
    } else if (status === "CHECKMATE") {
      [523.25, 392, 329.63, 261.63].forEach((hz, i) =>
        note(now + .06 + i * .105, hz, .48, .085));
    }
  };
}
