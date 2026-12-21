import { tab } from "./storage.js";
import { setupAccount } from "./account.js";
import { pieceIcon } from "./board-ui.js";
import { levels } from "./stockfish.js";
import { COMPUTER_GAME_KEY, LAST_ROOM_KEY, LOCAL_GAME_KEY, formatRoomInput, newInviteId, normalizeRoomId, parseRoomLink, roomCode, roomUrl } from "./room.js";

const $ = selector => document.querySelector(selector);
const form = $("#room-invite");
const input = $("#room-input");
const error = $("#join-error");
const code = $("#join-code");
const setup = $("#setup");
const loading = $("#loading");
const difficulty = $("#difficulty");
let computerSetup = false;
const setupFields = $("#setup-form").elements;
const descriptions = [
  "Beginner · Try out the pieces and basic moves.",
  "Easy · Practice spotting simple threats.",
  "Intermediate · Watch for tactics and combinations.",
  "Advanced · Plan ahead against a stronger opponent.",
  "Expert · The strongest setting on this board."
];

function choice(group, name, value, label, selected, title) {
  const wrapper = document.createElement("label");
  const input = document.createElement("input");
  Object.assign(input, { type: "radio", name, value, checked: selected });
  const caption = document.createElement("span");
  caption.textContent = label;
  if (title) {
    wrapper.title = title;
    input.setAttribute("aria-label", label + " · " + title);
  }
  wrapper.append(input, caption);
  group.querySelector(".choice-row").append(wrapper);
}
levels.forEach(({ name }, i) => choice(difficulty, "level", i + 1, i + 1, i === 1, name));
for (const time of [0, 3, 5, 10, 15]) choice($("#minutes"), "time", time, time || "Off", time === 0);
function describeLevel() {
  $("#difficulty-detail").textContent = descriptions[setupFields.level.value - 1];
}
difficulty.addEventListener("change", describeLevel);

// A quiet opening position, drawn with the same pieces as the playing board.
const preview = $("#preview");
const types = { r: "ROOK", n: "KNIGHT", b: "BISHOP", q: "QUEEN", k: "KING", p: "PAWN" };
const position = [
  "r.bqk.nr", "pppp.ppp", "..n.....", "..b.p...", "..B.P...", ".....N..", "PPPP.PPP", "RNBQK..R"
];
position.forEach((rank, row) => {
  [...rank].forEach((letter, file) => {
    const tile = document.createElement("span");
    tile.className = "square " + ((file + row) % 2 ? "dark" : "light");
    if (letter !== ".") tile.append(pieceIcon(types[letter.toLowerCase()], letter === letter.toLowerCase() ? "BLACK" : "WHITE"));
    preview.append(tile);
  });
});

const joinDialog = $("#join-dialog");
function openJoin() {
  joinDialog.showModal();
  input.focus();
}

function showThumbnail(anchor, info) {
  const mini = anchor.firstElementChild;
  mini.replaceChildren();
  mini.className = "mini-board";
  const pieces = info.board.flat();
  if (info.color === "Black" && anchor.id !== "resume-local") pieces.reverse();
  for (const piece of pieces) {
    const cell = document.createElement("span");
    if (piece) cell.append(pieceIcon(piece.type, piece.color));
    mini.append(cell);
  }
}

function resumeLink(anchor, key) {
  const id = normalizeRoomId(tab.getItem(key));
  const online = key === LAST_ROOM_KEY;
  anchor.hidden = true;
  anchor.dataset.played = "0";
  anchor.querySelector("time")?.remove();
  anchor.firstElementChild.className = "";
  anchor.firstElementChild.textContent = "♞";
  if (!id || (online && !tab.getItem("square-one.room-token." + id))) return;
  const info = tab.json(key + ".summary");
  if (info?.id === id && info.finished) return;
  if (online) anchor.href = roomUrl(id);
  if (info?.id !== id) {
    anchor.querySelector("small").textContent = "Saved in this tab";
    anchor.hidden = false;
    return;
  }
  if (info.board) showThumbnail(anchor, info);
  anchor.dataset.moves = info.moves;
  const played = info.activity?.lastPlayedAt;
  if (played) {
    anchor.dataset.played = played;
    const date = new Date(played);
    const time = document.createElement("time");
    time.dateTime = date.toISOString();
    time.textContent = (info.moves ? "Played " : "Created ") +
      date.toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
    anchor.querySelector("small").after(time);
  }
  const count = info.moves + (info.moves === 1 ? " move" : " moves");
  anchor.querySelector("small").textContent = key === COMPUTER_GAME_KEY
    ? levels[info.level - 1].name + " · " + info.color + " · " + count
    : online
    ? "You play " + info.color + " · " + count
    : info.color + " to move · " + count;
  anchor.hidden = false;
}

function refreshLinks() {
  try {
    resumeLink($("#resume-room"), LAST_ROOM_KEY);
    resumeLink($("#resume-local"), LOCAL_GAME_KEY);
    resumeLink($("#resume-computer"), COMPUTER_GAME_KEY);
    const games = [...document.querySelectorAll(".resume-room")].sort((a, b) => b.dataset.played - a.dataset.played);
    for (const game of games) {
      game.classList.toggle("latest", game === games[0] && Number(game.dataset.played) > 0);
      $(".resume-list").append(game);
    }
    $("#local-label").textContent = $("#resume-local").hidden ? "Share one device" : "New local game";
  } catch { /* Browsing without session storage still allows a new invite. */ }
}

$("#play-local").addEventListener("click", event => {
  const local = $("#resume-local");
  if (!local.hidden && Number(local.dataset.moves) > 0 && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
    event.preventDefault();
    $("#replace-local").showModal();
  }
});
setupAccount(refreshLinks);

function restoreLanding() {
  $("#replace-local").close();
  loading.hidden = true;
  form.removeAttribute("aria-busy");
  $("#join").disabled = false;
  $("#create-room").disabled = $("#play-computer").disabled = false;
  checkInput();
  refreshLinks();
  if (location.hash === "#room-input") {
    history.replaceState(null, "", location.pathname);
    openJoin();
  } else if (location.hash === "#computer-expired") {
    history.replaceState(null, "", location.pathname);
    openSetup(true);
    $("#setup-help").textContent = "Your previous game expired. Choose settings for a new game.";
  } else if (["#create", "#computer"].includes(location.hash)) {
    const computer = location.hash === "#computer";
    history.replaceState(null, "", location.pathname);
    openSetup(computer);
  }
}
window.addEventListener("pageshow", restoreLanding);

function navigate(url, message) {
  if (!loading.hidden) return;
  joinDialog.close();
  loading.textContent = message;
  loading.hidden = false;
  $("#join").disabled = true;
  $("#create-room").disabled = $("#play-computer").disabled = true;
  window.location.assign(url);
}

function updateTimeNote() {
  const timed = setupFields.time.value !== "0";
  $("#clock-note").hidden = !timed;
  $("#clock-note").textContent = computerSetup
    ? "The clock starts after White’s first move and keeps running if you leave. Hints and takebacks are off."
    : "The clock starts when both players connect and keeps running if you leave.";
  $("#practice-note").hidden = !computerSetup || timed;
}

function openSetup(computer) {
  computerSetup = computer;
  $("#setup-title").textContent = computer ? "Play vs computer" : "Play a friend";
  $("#setup-help").textContent = computer ? "Stockfish 19" : "Start a private room and send an invite.";
  $("#close-setup").ariaLabel = computer ? "Close computer setup" : "Close room setup";
  $("#host-name").hidden = $('label[for="host-name"]').hidden = computer;
  difficulty.hidden = !computer;
  describeLevel();
  $("#setup-form [type=submit]").textContent = computer ? "Start game" : "Create room";
  updateTimeNote();
  setup.showModal();
  if (computer) difficulty.querySelector(":checked").focus();
}

$("#play-computer").addEventListener("click", () => openSetup(true));
$("#create-room").addEventListener("click", () => openSetup(false));
$("#close-setup").addEventListener("click", () => setup.close());
$("#minutes").addEventListener("change", updateTimeNote);
$("#setup-form").addEventListener("submit", event => {
  event.preventDefault();
  if (computerSetup) {
    const side = event.currentTarget.elements.side.value;
    const color = side === "RANDOM" ? (Math.random() < 0.5 ? "WHITE" : "BLACK") : side;
    const params = new URLSearchParams({ computer: "new", color, level: setupFields.level.value, minutes: setupFields.time.value });
    setup.close();
    navigate("play.html?" + params, "Starting game…");
    return;
  }
  const id = newInviteId();
  const options = {
    side: event.currentTarget.elements.side.value,
    minutes: Number(setupFields.time.value),
    name: $("#host-name").value.trim()
  };
  // Only the creator's tab needs these options. Never put names in invite URLs.
  const url = roomUrl(id);
  if (!tab.setItem("square-one.create." + id, JSON.stringify(options))) {
    url.hash = new URLSearchParams({ side: options.side, minutes: options.minutes });
  }
  url.searchParams.set("online", "new");
  setup.close();
  navigate(url, "Creating room…");
});

$("#open-join").addEventListener("click", openJoin);

function feedback(message, invalid = false) {
  error.textContent = message;
  if (invalid) input.setAttribute("aria-invalid", "true");
  else input.removeAttribute("aria-invalid");
  $("#join-hint").hidden = Boolean(message) || !code.hidden;
}

function checkInput(submit = false) {
  // Keep the caret stable during edits in the middle of a code or link.
  if (input.selectionStart === input.value.length) {
    const formatted = formatRoomInput(input.value);
    if (formatted !== input.value) input.value = formatted;
  }
  const link = parseRoomLink(input.value);
  code.hidden = !link;
  if (link) {
    const id = link.searchParams.get("room");
    const formatted = roomCode(id);
    code.textContent = (link.hash ? "Private rejoin link for " : "Room code · ") + formatted;
  } else {
    code.textContent = "";
  }
  const invalid = !link && submit;
  feedback(invalid ? "Enter a 10-character room code or a Square One invite link." : "", invalid);
  return link;
}

input.addEventListener("input", event => {
  if (!event.isComposing) checkInput();
});
form.addEventListener("submit", event => {
  event.preventDefault();
  const link = checkInput(true);
  if (!link) return input.focus();
  form.setAttribute("aria-busy", "true");
  input.value = "";
  navigate(link, link.hash ? "Rejoining game…" : "Joining game…");
});

$("#paste").hidden = !navigator.clipboard?.readText;
$("#paste").addEventListener("click", async () => {
  input.focus();
  try {
    input.value = (await navigator.clipboard.readText()).trim();
    checkInput();
  } catch {
    feedback("Clipboard unavailable. Paste the link or code into the field.");
  }
});
