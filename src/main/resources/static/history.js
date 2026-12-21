import { tab } from "./storage.js";
import { pieceIcon } from "./board-ui.js";
import { watchSession, secureFetch, session } from "./session.js";
import { COMPUTER_GAME_KEY, LOCAL_GAME_KEY, roomUrl } from "./room.js";

const $ = selector => document.querySelector(selector);
const base = "api/v1/games/";
const filters = $("#filters");
let page = 0, active = false, preview, frameRequest = 0, listRequest = 0;
const labels = { WIN: "Won", LOSS: "Lost", DRAW: "Draw", WHITE_WIN: "White won", BLACK_WIN: "Black won",
  ACTIVE: "In progress", IMPORTED: "Imported", LOCAL: "Local", COMPUTER: "Computer", ONLINE: "Online", IMPORT: "PGN" };

function element(tag, text, className = "") {
  const node = document.createElement(tag);
  node.textContent = text;
  node.className = className;
  return node;
}

function notice(text = "") { $("#notice").textContent = text; }
function report(error) { notice(error.message || "Could not load games."); }

async function request(url, options) {
  const response = await secureFetch(url, options);
  if (response.status === 401) location.replace("./#signin");
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new Error(data?.message || "Could not load games.");
  return data;
}

async function stats(username) {
  const s = await request("api/v1/users/" + encodeURIComponent(username) + "/stats");
  const hours = Math.floor(s.playingTimeMs / 3600000);
  const minutes = Math.floor(s.playingTimeMs / 60000) % 60;
  const values = [[s.totalGames, "Completed"], [s.winPercentage + "%", "Win rate"],
    [s.winningStreak, "Win streak"], [hours + "h " + minutes + "m", "Play time"]];
  $(".metrics").replaceChildren(...values.map(([value, label]) => {
    const item = element("div", "");
    item.append(element("strong", value), element("p", label));
    return item;
  }));
  $("#summary").textContent = s.wins + " wins · " + s.losses + " losses · " + s.draws + " draws · Best streak " + s.longestWinningStreak;
  $("#openings").textContent = s.mostPlayedOpenings.length ? "Top openings · " +
    s.mostPlayedOpenings.map(o => o.name + " (" + o.games + ")").join(" · ") : "Win rate covers online and computer games.";
}

function resume(game) {
  if (game.mode === "ONLINE") return location.assign(roomUrl(game.id));
  const engine = game.mode === "COMPUTER";
  const stored = tab.setItem(engine ? COMPUTER_GAME_KEY : LOCAL_GAME_KEY, game.id);
  if (!engine) tab.removeItem("square-one.local-names");
  const url = new URL(engine ? "play.html?computer" : "play.html", location.href);
  if (!stored) url.hash = new URLSearchParams({ board: game.id });
  location.assign(url);
}

async function replay(game, ply) {
  const current = ++frameRequest;
  const data = await request(base + game.id + "/replay?ply=" + ply);
  if (current !== frameRequest) return;
  const first = preview?.id !== game.id;
  preview = game;
  $("#replay").hidden = false;
  $("#match").textContent = game.white + " vs " + game.black;
  const description = [];
  $("#frame").replaceChildren(...data.position.board.flat().map((piece, i) => {
    const row = Math.floor(i / 8), col = i % 8;
    const tile = element("div", "", "sample-tile " + ((row + col) % 2 ? "dark" : "light"));
    if (piece) {
      tile.append(pieceIcon(piece.type, piece.color));
      description.push("abcdefgh"[col] + (8 - row) + " " + piece.color + " " + piece.type);
    }
    return tile;
  }));
  $("#frame").setAttribute("aria-label", description.join(", "));
  $("#scrub").max = data.san.length;
  $("#scrub").value = ply;
  $("#back").disabled = ply === 0;
  $("#forward").disabled = ply === data.san.length;
  $("#ply").textContent = ply ? ply + " / " + data.san.length + " · " + data.san[ply - 1] : "Start";
  $("#notation").textContent = data.san.map((s, i) => (i % 2 ? "" : (i / 2 + 1) + ". ") + s).join(" ");
  if (first) $("#replay").scrollIntoView({ block: "start" });
}

function card(game) {
  const row = element("article", "");
  const details = element("div", "");
  const date = new Date(game.playedAt).toLocaleDateString(undefined, { timeZone: "UTC" });
  details.append(element("strong", game.white + " vs " + game.black),
    element("p", [date, labels[game.mode], labels[game.result], game.score, game.opening].filter(x => x !== "*" && x !== "Other").join(" · ")));
  const button = element("button", active ? "Resume" : "Replay", "button button-secondary");
  button.onclick = active ? () => resume(game) : () => replay(game, 0).catch(report);
  const link = element("a", "PGN", "text-button");
  link.href = base + game.id + "/pgn";
  link.download = game.id + ".pgn";
  row.append(details, button, link);
  return row;
}

async function list(n) {
  const current = ++listRequest;
  notice();
  const params = new URLSearchParams(new FormData(filters));
  for (const [key, value] of [...params]) if (!value) params.delete(key);
  params.set("page", n);
  const data = await request(base + (active ? "active?" : "history?") + params);
  if (current !== listRequest) return;
  page = data.page;
  $("#results").replaceChildren(...data.items.map(card));
  if (!data.total) $("#results").append(element("p", active ? "No games in progress." : "No games match these filters."));
  $("#paging").hidden = data.total <= data.size;
  $("#page").textContent = (page + 1) + " / " + Math.ceil(data.total / data.size);
  $("#previous").disabled = !page;
  $("#next").disabled = (page + 1) * data.size >= data.total;
}

function closeReplay() {
  frameRequest++;
  preview = null;
  $("#replay").hidden = true;
}

function view(progress) {
  active = progress;
  closeReplay();
  $("#active").setAttribute("aria-pressed", active);
  $("#completed").setAttribute("aria-pressed", !active);
  filters.reset();
  $("#imported").disabled = active;
  for (const input of filters.querySelectorAll("input, select[name=result]")) {
    input.disabled = input.closest("label").hidden = active;
  }
  return list(0);
}

filters.onsubmit = event => { event.preventDefault(); list(0).catch(report); };
$("#previous").onclick = () => list(page - 1).catch(report);
$("#next").onclick = () => list(page + 1).catch(report);
$("#active").onclick = () => view(true).catch(report);
$("#completed").onclick = () => view(false).catch(report);
$("#back").onclick = () => replay(preview, Number($("#scrub").value) - 1).catch(report);
$("#forward").onclick = () => replay(preview, Number($("#scrub").value) + 1).catch(report);
$("#scrub").onchange = event => replay(preview, Number(event.target.value)).catch(report);
$("#close").onclick = closeReplay;
$("#import").onclick = () => $("#file").click();
$("#file").onchange = async event => {
  const file = event.target.files[0];
  if (!file) return;
  event.target.value = "";
  if (file.size > 65536) return notice("Choose a PGN up to 64 KiB.");
  try {
    const game = await request(base + "import", { method: "POST", body: file, headers: { "Content-Type": "application/x-chess-pgn" } });
    await view(false);
    await replay(game, 0);
  } catch (error) { report(error); }
};

window.addEventListener("pageshow", async event => {
  if (event.persisted) return location.reload();
  try {
    const { username } = await session(true);
    if (!username) return location.replace("./#signin");
    await Promise.all([stats(username), list(0)]);
  } catch (error) { report(error); }
});

watchSession(() => location.replace("./"));
