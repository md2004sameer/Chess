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
levels.forEach(({ name }, i) => difficulty.add(new Option((i + 1) + " · " + name, i + 1)));
difficulty.value = "2";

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

function resumeLink(anchor, key) {
  const id = normalizeRoomId(sessionStorage.getItem(key));
  const online = key === LAST_ROOM_KEY;
  anchor.hidden = true;
  if (!id || (online && !sessionStorage.getItem("square-one.room-token." + id))) return;
  const info = JSON.parse(sessionStorage.getItem(key + ".summary") || "null");
  if (key === LOCAL_GAME_KEY) $("#play-local").href = info?.id === id && info.finished ? "play.html?local=new" : "play.html";
  if (info?.id === id && info.finished) return;
  if (online) anchor.href = roomUrl(id);
  if (info?.id !== id) {
    anchor.querySelector("small").textContent = "Saved in this tab";
    anchor.hidden = false;
    return;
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
  $("#play-local").href = "play.html";
  try {
    resumeLink($("#resume-room"), LAST_ROOM_KEY);
    resumeLink($("#resume-local"), LOCAL_GAME_KEY);
    resumeLink($("#resume-computer"), COMPUTER_GAME_KEY);
  } catch { /* Browsing without session storage still allows a new invite. */ }
}

setupAccount(refreshLinks);

function restoreLanding() {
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
  const timed = $("#minutes").value !== "0";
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
  difficulty.hidden = $('label[for="difficulty"]').hidden = !computer;
  $("#setup-form [type=submit]").textContent = computer ? "Start game" : "Create room";
  updateTimeNote();
  setup.showModal();
  if (computer) difficulty.focus();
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
    const params = new URLSearchParams({ computer: "new", color, level: difficulty.value, minutes: $("#minutes").value });
    setup.close();
    navigate("play.html?" + params, "Starting game…");
    return;
  }
  const id = newInviteId();
  const options = {
    side: event.currentTarget.elements.side.value,
    minutes: Number($("#minutes").value),
    name: $("#host-name").value.trim()
  };
  // Only the creator's tab needs these options. Never put names in invite URLs.
  sessionStorage.setItem("square-one.create." + id, JSON.stringify(options));
  const url = roomUrl(id);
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
