import { tab } from "./storage.js";
import { secureFetch, session, sendOnLeave, watchSession } from "./session.js";
import { onReturn, onSync, publish } from "./sync.js";
import { setupDrag } from "./drag.js";
import { pieceIcon, setupAppearance, animationScale } from "./board-ui.js";
import { exportGame, setupSound } from "./game-tools.js";
import { Stockfish, levels } from "./stockfish.js";
import { COMPUTER_GAME_KEY, connectRoom, LAST_ROOM_KEY, LOCAL_GAME_KEY, rememberGame, normalizeRoomId, randomRoomId, newInviteId, roomCode, roomUrl } from "./room.js";

const LOCAL_NAMES_KEY = "square-one.local-names";
const PROMOTIONS = { q: "QUEEN", r: "ROOK", b: "BISHOP", n: "KNIGHT" };
const CAPTURE_ORDER = ["QUEEN", "ROOK", "BISHOP", "KNIGHT", "PAWN"];
const END_REASONS = {
  CHECKMATE: "Checkmate",
  RESIGNED: "Resignation",
  TIMEOUT: "Time expired",
  DRAW_TIMEOUT: "Time expired · Insufficient mating material",
  STALEMATE: "Stalemate",
  DRAW_FIFTY_MOVE: "Fifty-move rule",
  DRAW_THREEFOLD_REPETITION: "Threefold repetition",
  DRAW_INSUFFICIENT_MATERIAL: "Insufficient material",
  DRAW_SEVENTY_FIVE_MOVE: "Seventy-five-move rule",
  DRAW_FIVEFOLD_REPETITION: "Fivefold repetition"
};

const $ = (selector) => document.querySelector(selector);
const elements = {
  board: $("#board"),
  feedback: $("#feedback"),
  turn: $("#turn-pill"),
  more: $("#more-dialog"),
  invite: $("#invite-dialog"),
  moves: $("#moves-dialog"),
  history: $("#move-history"),
  count: $("#move-count"),
  draw: $("#claim-draw"),
  resign: $("#resign"),
  newGame: $("#new-game"),
  flip: $("#flip-board"),
  promotion: $("#promotion-dialog"),
  result: $("#game-result")
};
const playSound = setupSound($("#sound"));
setupAppearance();
const players = [
  { color: "WHITE", strip: $("#white-strip"), indicator: $("#white-state"), name: $("#white-name") },
  { color: "BLACK", strip: $("#black-strip"), indicator: $("#black-state"), name: $("#black-name") }
];

const state = {
  game: null, moves: [], legal: [],
  names: { WHITE: "", BLACK: "" },
  busy: false, error: false, flipped: false,
  selected: null, drop: null, focus: null, destination: null, premove: null,
  reviewPly: null, reviewFrame: null, replaying: false, replayTimer: null,
  historyKey: "", resultShown: null,
  generation: 0, cancelAnimation: null, feedbackTimer: null
};
const query = new URLSearchParams(window.location.search);
const fragment = new URLSearchParams(window.location.hash.slice(1));
const rejoining = fragment.has("rejoin");
const creating = query.get("online") === "new" && !rejoining;
const room = creating || rejoining || query.has("room") ? {
  id: creating && !query.has("room") ? newInviteId() : normalizeRoomId(query.get("room")),
  creating, rejoining, token: normalizeRoomId(fragment.get("rejoin")),
  connection: "connecting", color: null,
  opponentJoined: false, opponentConnected: false, resignedColor: null,
  transport: null, revision: null, pending: null, epoch: 0,
  messages: Promise.resolve()
} : null;
const computer = !room && query.has("computer") ? { engine: new Stockfish() } : null;
const API = computer ? "api/computer" : "api/games";
if (!room && fragment.has("board")) {
  const id = normalizeRoomId(fragment.get("board"));
  if (id) tab.setItem(computer ? COMPUTER_GAME_KEY : LOCAL_GAME_KEY, id);
  history.replaceState(null, "", location.pathname + location.search);
}


class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path = "", options = {}) {
  let response;
  try {
    response = await secureFetch(API + path, {
      signal: AbortSignal.timeout(12000),
      ...options,
      headers: { Accept: "application/json", ...options.headers, ...(options.body && { "Content-Type": "application/json" }) }
    });
  } catch {
    throw new ApiError(0, "Can't reach the chess server. Try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new ApiError(response.status, data?.message || "The request could not be completed.");
  return data;
}

function transient(error) {
  return error instanceof ApiError && (!error.status || error.status >= 500 || error.status === 408);
}

async function readPosition(path) {
  try {
    return await api(path);
  } catch (error) {
    if (!transient(error)) throw error;
    showFeedback("Reconnecting… Checking the position.", "notice");
    await new Promise(resolve => setTimeout(resolve, 400));
    return api(path);
  }
}

function text(element, value) {
  if (element.textContent !== value) element.textContent = value;
}

function showFeedback(message = "", kind = "", duration = 0) {
  clearTimeout(state.feedbackTimer);
  text(elements.feedback, message);
  elements.feedback.className = "feedback" + (kind ? " " + kind : "");
  if (duration) state.feedbackTimer = setTimeout(() => showFeedback(), duration);
}

function terminal() {
  return Boolean(END_REASONS[state.game?.status]);
}

function turnAvailable() {
  return Boolean(state.game) && !state.busy && !state.error && state.reviewPly === null && !terminal();
}

function canMove() {
  if (computer) return turnAvailable() && computer.color === state.game.activeColor;
  return turnAvailable() && (!room || (
    room.connection === "connected" && (room.opponentConnected || room.clock?.startedAt) && room.color === state.game.activeColor
  ));
}

function canPremove() {
  return turnAvailable() && room?.connection === "connected" && room.opponentConnected &&
    room.color !== state.game.activeColor;
}

function canResign() {
  return Boolean(state.game) && !state.busy && !state.error && !terminal() &&
    (!room || (room.connection === "connected" && room.opponentJoined));
}

function colorName(color) {
  return color === "WHITE" ? "White" : "Black";
}

function otherColor(color) {
  return color === "WHITE" ? "BLACK" : "WHITE";
}

function fileOf(square) {
  return square.charCodeAt(0) - 97;
}

function squareAt(row, col) {
  return String.fromCharCode(97 + col) + (8 - row);
}

function pieceAtSnapshot(game, square) {
  return game.board[8 - Number(square[1])][fileOf(square)];
}

function viewPosition() {
  return state.reviewFrame || state.game;
}

function pickedColor() {
  return canPremove() ? room.color : state.game.activeColor;
}

function resultDetails() {
  const { status, activeColor } = state.game;
  const reason = END_REASONS[status];
  if (status === "TIMEOUT") {
    return { title: colorName(otherColor(activeColor)) + " wins", reason: colorName(activeColor) + " ran out of time." };
  }
  if (status === "CHECKMATE" || status === "RESIGNED") {
    const losing = status === "RESIGNED" ? room?.resignedColor || computer?.color || activeColor : activeColor;
    const title = colorName(otherColor(losing)) + " wins";
    return { title, reason: status === "RESIGNED" ? colorName(losing) + " resigned." : reason + "." };
  }
  return { title: "Draw", reason: reason + "." };
}

function roomNotice() {
  if (!room) return null;
  if (room.connection === "unavailable") return "Room unavailable";
  if (room.connection === "reconnecting") return room.clock?.startedAt
    ? "Reconnecting… Clock running" : "Reconnecting…";
  if (room.connection === "connecting") {
    if (room.creating) return "Creating room…";
    return room.rejoining ? "Rejoining game…" : "Joining game…";
  }
  if (!room.opponentJoined) return "Waiting for a friend";
  if (!room.opponentConnected && !room.clock?.startedAt) return "Opponent disconnected";
  return null;
}

function renderStatus() {
  const game = state.game;
  const notice = roomNotice();
  let label = notice || (state.error ? "Game unavailable" : "Loading game…");
  const reviewing = state.reviewPly !== null;
  const timedDisconnect = room?.connection === "connected" && room.opponentJoined &&
    !room.opponentConnected && room.clock?.startedAt;
  // Keep a live turn announcement for screen readers. The player row shows it visually.
  const showNotice = !game || (!computer && state.error) || Boolean(notice || timedDisconnect) || terminal();
  if (game && terminal()) {
    label = resultDetails().title + " · " + END_REASONS[game.status];
  } else if (timedDisconnect) {
    label = "Opponent disconnected · Clock running";
  } else if (state.error) {
    label = "Waiting for the latest position";
  } else if (game && !notice) {
    const check = game.status === "CHECK";
    if (computer) {
      label = computer.failure || (computer.color === game.activeColor
        ? (check ? "Your move · In check" : "Your move") : "Stockfish is thinking…");
    } else if (room) {
      label = room.color === game.activeColor ? (check ? "Your move · In check" : "Your move")
        : (check ? "Opponent in check" : "Opponent to move");
    } else {
      label = colorName(game.activeColor) + (check ? " in check" : " to move");
    }
  }
  text(elements.turn, label);
  $(".status-row").classList.toggle("sr-only", !showNotice || (reviewing && terminal()));
  $("#show-result").hidden = !terminal() || reviewing;
}

// Keep the grid and its SVGs connected across selections, server updates and moves.
function createSquare(square, row, col, displayRow, displayCol) {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "square " + ((row + col) % 2 === 0 ? "light" : "dark");
  button.dataset.square = square;
  if (displayRow === 7) addBoardElement(button, "coordinate file-coordinate", square[0]);
  if (displayCol === 0) addBoardElement(button, "coordinate rank-coordinate", square[1]);
  return button;
}

function moveIcon({ from, to }) {
  const icon = boardSquare(from)?.querySelector(".chess-piece");
  const destination = boardSquare(to);
  if (!icon || !destination) return;
  destination.querySelector(".chess-piece")?.remove();
  if (destination.moveBefore) destination.moveBefore(icon, null);
  else destination.append(icon);
}

function syncPiece(button, piece) {
  const icon = button.querySelector(".chess-piece");
  if (icon && piece && icon.dataset.type === piece.type &&
      icon.classList.contains(piece.color === "WHITE" ? "white-piece" : "black-piece")) return;
  icon?.remove();
  if (piece) {
    const next = pieceIcon(piece.type, piece.color);
    next.classList.add("chess-piece");
    button.append(next);
  }
}

function renderBoard() {
  state.cancelAnimation?.();
  resetDrag();
  if (!state.busy) state.drop = null;
  const position = viewPosition();
  elements.board.setAttribute("aria-busy", String(state.busy || (!position && !state.error && room?.connection !== "unavailable")));
  if (!position) {
    elements.board.replaceChildren();
    return;
  }
  const boardFocused = elements.board.contains(document.activeElement);
  const selection = state.selected;
  const targets = new Set(canMove() && selection
    ? state.legal.filter((move) => move.from === selection).map((move) => move.to)
    : []);
  const lastMove = state.reviewPly === null ? state.moves.at(-1) : state.moves[state.reviewFrame?.ply - 1];
  const check = position.status === "CHECK" || position.status === "CHECKMATE";
  const orientationStart = state.flipped ? "h1" : "a8";
  const interactive = canMove() || canPremove();
  const rebuild = elements.board.firstElementChild?.dataset.square !== orientationStart;
  const grid = rebuild ? document.createDocumentFragment() : null;
  // Keep a drop at the release point through every render while awaiting confirmation.
  const drop = state.drop?.game === position && state.reviewPly === null ? state.drop : null;
  if (drop && !rebuild) moveIcon(drop);

  for (let displayRow = 0; displayRow < 8; displayRow++) {
    for (let displayCol = 0; displayCol < 8; displayCol++) {
      const row = state.flipped ? 7 - displayRow : displayRow;
      const col = state.flipped ? 7 - displayCol : displayCol;
      const square = squareAt(row, col);
      const piece = position.board[row][col];
      const checkedKing = check && piece?.type === "KING" && piece.color === position.activeColor;
      const button = rebuild ? createSquare(square, row, col, displayRow, displayCol)
        : elements.board.children[displayRow * 8 + displayCol];
      if (grid) grid.append(button);
      button.tabIndex = (state.focus || orientationStart) === square ? 0 : -1;
      const description = piece ? colorName(piece.color) + " " + piece.type.toLowerCase() + " on " + square : "Empty square " + square;
      const checker = check && position.checkers?.includes(square);
      const checkLabel = checkedKing ? (position.status === "CHECKMATE" ? ", checkmated" : ", in check") : checker ? ", giving check" : "";
      const target = targets.has(square);
      button.setAttribute("aria-label", description + checkLabel + (target ? ", legal destination" : ""));
      button.setAttribute("aria-disabled", String(!interactive));
      if (piece?.color === (interactive ? pickedColor() : null)) {
        button.setAttribute("aria-pressed", String(square === selection));
      } else {
        button.removeAttribute("aria-pressed");
      }
      button.classList.toggle("selected", square === selection);
      button.classList.toggle("last-move", square === lastMove?.from || square === lastMove?.to);
      button.classList.toggle("last-destination", square === lastMove?.to);
      button.classList.toggle("checking-piece", Boolean(checker));
      button.classList.toggle("in-check", checkedKing);
      button.classList.toggle("premove-square", square === state.premove?.from || square === state.premove?.to);
      const marker = button.querySelector(".move-ring, .move-dot");
      const kind = target ? (piece ? "move-ring" : "move-dot") : null;
      if (marker?.className !== kind) {
        marker?.remove();
        if (kind) addBoardElement(button, kind);
      }
      const visible = square === drop?.from ? null : square === drop?.to ? pieceAtSnapshot(position, drop.from) : piece;
      syncPiece(button, visible);
      button.querySelector(".premove-ghost")?.remove();
      if (state.premove?.to === square) {
        const original = pieceAtSnapshot(position, state.premove.from);
        if (original) {
          const ghost = pieceIcon(PROMOTIONS[state.premove.promotion] || original.type, original.color);
          ghost.classList.add("premove-ghost");
          button.append(ghost);
        }
      }
    }
  }
  if (grid) elements.board.replaceChildren(grid);
  renderHint();
  if (boardFocused) boardSquare(state.focus || orientationStart)?.focus({ preventScroll: true });
}

function addBoardElement(parent, className, label = "") {
  const span = document.createElement("span");
  span.className = className;
  span.textContent = label;
  span.setAttribute("aria-hidden", "true");
  parent.append(span);
}

function boardSquare(square) {
  return elements.board.querySelector('[data-square="' + square + '"]');
}

// Count the position on display so promotions, takebacks and review stay accurate.
const materialValues = { PAWN: 1, KNIGHT: 3, BISHOP: 3, ROOK: 5, QUEEN: 9, KING: 0 };
function materialBalance(position) {
  let balance = 0;
  for (const row of position?.board || []) {
    for (const piece of row) {
      if (piece) balance += materialValues[piece.type] * (piece.color === "WHITE" ? 1 : -1);
    }
  }
  return balance;
}

function renderPlayers() {
  const position = viewPosition();
  const balance = materialBalance(position);
  const activeColor = !state.error && state.reviewPly === null && !terminal() && !roomNotice() ? state.game?.activeColor : null;
  const checkColor = position && ["CHECK", "CHECKMATE"].includes(position.status) ? position.activeColor : null;
  for (const { color, strip, indicator } of players) {
    const name = state.names[color] || colorName(color);
    const own = (room || computer)?.color === color;
    const seat = strip.querySelector(".player-role");
    const label = strip.querySelector(".player-name");
    text(label, name);
    label.title = name;
    strip.querySelector(".player-avatar").title = colorName(color);
    strip.setAttribute("aria-label", colorName(color) + " player");
    text(seat, own ? "(You)" : "");
    seat.hidden = !own;
    strip.classList.toggle("thinking", Boolean(computer && !own && color === activeColor && !computer.failure));
    strip.classList.toggle("is-in-check", color === checkColor);
    text(indicator, computer?.failure && !own && color === activeColor ? "Paused" : color === checkColor
      ? (position.status === "CHECKMATE" ? "Checkmated" : "In check")
      : color === activeColor ? (own ? "Your move" : computer ? "Thinking…" : "To move") : "");
    renderCaptures(strip.querySelector(".captured-pieces"), position?.capturedPieces || [], color,
      color === "WHITE" ? balance : -balance);
  }

  const top = players[state.flipped ? 0 : 1].strip;
  const bottom = players[state.flipped ? 1 : 0].strip;
  if (elements.board.previousElementSibling !== top) {
    elements.board.before(top);
    elements.board.after(bottom);
  }
}

function renderCaptures(tray, captures, color, advantage) {
  const victim = otherColor(color);
  const counts = new Map();
  for (const piece of captures) {
    if (piece.color === victim) counts.set(piece.type, (counts.get(piece.type) || 0) + 1);
  }
  const key = CAPTURE_ORDER.map(type => counts.get(type) || 0).join(",") + "/" + Math.max(0, advantage);
  if (tray.dataset.captures === key) return;
  tray.dataset.captures = key;
  tray.replaceChildren();
  tray.hidden = !counts.size && advantage <= 0;
  if (tray.hidden) return;
  const descriptions = [];
  for (const type of CAPTURE_ORDER) {
    const count = counts.get(type);
    if (!count) continue;
    const group = document.createElement("span");
    group.className = "captured-group";
    group.setAttribute("aria-hidden", "true");
    group.append(pieceIcon(type, victim));
    if (count > 1) {
      const amount = document.createElement("small");
      amount.textContent = count;
      group.append(amount);
    }
    tray.append(group);
    descriptions.push(count + " " + colorName(victim).toLowerCase() + " " + type.toLowerCase() + (count > 1 ? "s" : ""));
  }
  if (advantage > 0) {
    const score = document.createElement("span");
    score.className = "material";
    score.textContent = "+" + advantage;
    tray.append(score);
  }
  const summary = descriptions.length ? "Captured by " + colorName(color) + ": " + descriptions.join(", ") + ". " : "";
  tray.setAttribute("aria-label", summary + (advantage > 0 ? colorName(color) + " ahead by " + advantage : ""));
}

function renderHistory() {
  const key = (state.game?.gameId || "") + "/" + state.moves.length;
  if (state.historyKey !== key) {
    const follow = elements.history.scrollHeight - elements.history.scrollTop - elements.history.clientHeight < 48;
    const focused = elements.history.contains(document.activeElement) ? document.activeElement.dataset.ply : null;
    state.historyKey = key;
    elements.history.replaceChildren();
    const count = state.moves.length;
    text(elements.count, String(count));
    if (!count) {
      const note = document.createElement("p");
      note.className = "history-empty";
      note.textContent = "Moves will appear here.";
      elements.history.append(note);
    }
    for (let index = 0; index < count; index += 2) {
      const row = document.createElement("div");
      row.className = "move-row";
      const number = document.createElement("span");
      number.className = "move-number";
      number.textContent = (index / 2 + 1) + ".";
      row.append(number);
      for (let offset = 0; offset < 2 && index + offset < count; offset++) {
        const moveIndex = index + offset;
        const move = state.moves[moveIndex];
        const notation = state.game.sanHistory?.[moveIndex] || move.from + " → " + move.to;
        const cell = document.createElement("button");
        cell.type = "button";
        cell.className = "move-cell";
        cell.dataset.ply = String(moveIndex + 1);
        cell.textContent = notation;
        cell.setAttribute("aria-label", "Review move " + (index / 2 + 1) + ", " +
          (offset === 0 ? "White " : "Black ") + notation);
        row.append(cell);
      }
      elements.history.append(row);
    }
    if (follow) elements.history.scrollTop = elements.history.scrollHeight;
    if (focused) elements.history.querySelector('[data-ply="' + focused + '"]')?.focus({ preventScroll: true });
  }
  const marker = state.reviewPly ?? state.moves.length;
  for (const cell of elements.history.querySelectorAll("button")) {
    cell.setAttribute("aria-current", Number(cell.dataset.ply) === marker ? "step" : "false");
  }
}

function renderReview() {
  const ply = state.reviewPly;
  const box = $("#review-controls");
  box.hidden = ply === null;
  $(".game-actions").hidden = ply !== null;
  if (box.hidden) return;
  $("#review-first").disabled = $("#review-prev").disabled = ply === 0;
  $("#review-last").disabled = $("#review-next").disabled = ply >= state.moves.length;
  $("#review-play").hidden = !terminal() || !state.moves.length;
  text($("#review-play"), state.replaying ? "Pause" : "Replay");
  const live = !terminal() && (room || computer);
  $("#review-live").hidden = !live;
  text($("#review-live"), live ? "Live game · " + colorName(state.game.activeColor) + " to move" : "");
  const notation = state.game?.sanHistory?.[ply - 1];
  const moveNumber = Math.ceil(ply / 2) + (ply % 2 ? ". " : "… ");
  const label = ply === 0 ? "Starting position" : moveNumber + (notation || "Move") + " · " + ply + " of " + state.moves.length;
  text($("#review-position"), state.reviewFrame?.ply === ply ? label : "Loading position…");
  const yourTurn = !terminal() && !roomNotice() && (room || computer)?.color === state.game.activeColor;
  text($("#review-exit"), yourTurn ? "Your turn · Return to game" : "Exit review");
}

function renderMovePreview() {
  const queued = state.premove;
  const { selected, destination } = state;
  let preview = "";
  if (queued) {
    preview = "Premove · " + queued.from + " → " + queued.to + (queued.promotion ? "=" + queued.promotion.toUpperCase() : "");
  } else if (selected) {
    preview = destination && destination !== selected ? selected + " → " + destination : selected + " selected";
  }
  $(".move-preview").classList.toggle("sr-only", !queued);
  text($("#move-preview"), preview);
  $("#cancel-premove").hidden = !queued;
}

const alertToggle = $("#time-alerts");
let alertsEnabled = false;
try { alertsEnabled = localStorage.getItem("square-one.clock-alerts") === "on"; } catch {}
function renderAlerts() {
  alertToggle.setAttribute("aria-pressed", String(alertsEnabled));
  text(alertToggle, "Clock alerts " + (alertsEnabled ? "on" : "off") + " · 30, 10 and 5 seconds");
}
alertToggle.addEventListener("click", () => {
  alertsEnabled = !alertsEnabled;
  try { localStorage.setItem("square-one.clock-alerts", alertsEnabled ? "on" : "off"); } catch {}
  renderAlerts();
});
renderAlerts();
const warned = new Set();
let tick;
function updateClocks(clock, activeColor) {
  state.clock = clock;
  if (room) room.clock = clock;
  clearInterval(tick);
  alertToggle.hidden = !clock;
  $("#disconnect-note").hidden = true;
  if (!clock) return;
  const start = performance.now();
  const running = Boolean(clock.startedAt);
  function paint() {
    for (const { color } of players) {
      const timer = $("#" + color.toLowerCase() + "-clock");
      const active = running && color === activeColor;
      const elapsed = room?.transport?.elapsed(clock.startedAt, start) ?? performance.now() - start;
      const remaining = clock[color.toLowerCase()] - (active ? elapsed : 0);
      const seconds = Math.max(0, Math.ceil(remaining / 1000));
      if (active && color === (room || computer)?.color && [30, 10, 5].includes(seconds) && !warned.has(seconds)) {
        warned.add(seconds);
        if (alertsEnabled) playSound("CLOCK");
      }
      if (active && room && room.connection === "connected" && room.opponentJoined && !room.opponentConnected) {
        $("#disconnect-note").hidden = false;
        text($("#disconnect-note"), (room.color === activeColor ? "Your time" : "Opponent’s time") +
          " remaining · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0"));
      }
      timer.hidden = false;
      timer.classList.toggle("ticking", active);
      timer.classList.toggle("urgent", seconds <= 20);
      text(timer, Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0"));
    }
  }
  paint();
  if (running) tick = setInterval(paint, 200);
}

function renderConnections() {
  if (!room) return;
  for (const { color, strip } of players) {
    let icon = strip.querySelector(".connection");
    if (!icon) {
      icon = document.createElement("span");
      icon.className = "connection";
      icon.setAttribute("role", "img");
      strip.querySelector(".player-avatar").after(icon);
    }
    const own = room.color === color;
    const connected = room.connection === "connected" && (own || room.opponentConnected);
    const quality = connected ? (own ? room.quality : room.peerQuality) || 0 : 0;
    const status = connected ? ["Connected", "Slow", "Fair", "Good"][quality]
      : !own && !room.opponentJoined ? "Waiting" : room.connection === "connected" ? "Disconnected" : "Connecting";
    icon.dataset.quality = connected ? quality : "offline";
    icon.title = (own ? "Your connection · " : "Opponent connection · ") + status;
    icon.setAttribute("aria-label", icon.title);
  }
}

function renderRoom() {
  if (!room) return;
  text($("#game-mode"), "Online chess");
  text(elements.newGame, "New room");
  $("#leave-room").hidden = false;
  const unavailable = room.connection === "unavailable";
  $(".game-layout").hidden = unavailable;
  $("#room-error").hidden = !unavailable;
  if (unavailable) {
    text($("#room-error-title"), room.problem?.code === "ROOM_FULL" ? "Room full"
      : room.problem?.code === "ROOM_NOT_FOUND" ? "Room missing or expired" : "Unable to join");
    text($("#room-error-detail"), room.problem?.message || "Check your invite or ask your friend for a new link.");
  }
  const seat = $("#seat-mode");
  seat.hidden = !room.color;
  text(seat, room.color ? "You play " + colorName(room.color).toLowerCase() : "");
  const waiting = room.connection === "connected" && !room.opponentJoined && !terminal();
  renderConnections();
  $("#waiting-note").hidden = !waiting;
  $("#invite-friend").hidden = !waiting;
  if (!waiting && elements.invite.open) {
    elements.invite.close();
    boardSquare(state.focus || (room.color === "BLACK" ? "h8" : "a1"))?.focus({ preventScroll: true });
  }
  $("#room-rejoin").hidden = !room.color || room.accountResume;
  $("#name-panel").hidden = !room.color;
}

function render() {
  renderStatus();
  $("#retry-local").hidden = Boolean(room || computer || !state.error || state.busy);
  renderRoom();
  renderComputer();
  renderPlayers();
  renderBoard();
  renderHistory();
  renderReview();
  renderMovePreview();
  elements.draw.hidden = !canMove() || !state.game.canClaimDraw;
  elements.resign.hidden = !canResign();
  const showMoves = Boolean(state.game && (!room || room.opponentJoined));
  $("#open-moves").hidden = !showMoves;
  $("#open-moves").disabled = !state.moves.length || state.busy;
  elements.flip.disabled = !state.game || state.busy;
  elements.flip.setAttribute("aria-pressed", String(state.flipped));
  elements.newGame.disabled = !room && state.busy;
  $("#export").disabled = !state.game || state.busy;
  renderResult();
}

function castleRookMove(move, game) {
  const king = pieceAtSnapshot(game, move.from);
  if (king?.type !== "KING" || Math.abs(fileOf(move.to) - fileOf(move.from)) !== 2) return null;
  const rank = move.from[1];
  const kingSide = fileOf(move.to) > fileOf(move.from);
  return {
    from: `${kingSide ? "h" : "a"}${rank}`,
    to: `${kingSide ? "f" : "d"}${rank}`
  };
}

function capturedSquares(previousGame, nextGame, move, rookMove) {
  const movingOrigins = new Set([move.from, rookMove?.from].filter(Boolean));
  const captures = new Set();
  for (let row = 0; row < 8; row += 1) {
    for (let col = 0; col < 8; col += 1) {
      const before = previousGame.board[row][col];
      const after = nextGame.board[row][col];
      if (!before) continue;
      const square = squareAt(row, col);
      if (movingOrigins.has(square)) continue;
      if (!after || (after.color !== before.color && square === move.to)) {
        captures.add(square);
      }
    }
  }
  return captures;
}

async function animateConfirmedMove(move, previousGame, nextGame, committed, reverse = false) {
  const cleanup = [];
  const animations = [];
  const overlayPieces = [];
  let cleaned = false;

  const finish = () => {
    if (cleaned) return;
    cleaned = true;
    animations.forEach(animation => animation.cancel());
    cleanup.forEach(restore => restore());
    overlayPieces.forEach(piece => piece.remove());
    if (state.cancelAnimation === finish) state.cancelAnimation = null;
  };
  state.cancelAnimation = finish;

  const scale = animationScale();
  if (!scale) return finish();
  const rookMove = castleRookMove(move, previousGame);
  const motions = rookMove ? [move, rookMove] : [move];
  const captures = capturedSquares(previousGame, nextGame, move, rookMove);
  const dropped = !committed && state.drop?.from === move.from && state.drop.to === move.to;
  const paced = computer && !computer.timePressure;
  const distance = Math.hypot(fileOf(move.to) - fileOf(move.from), move.to[1] - move.from[1]);
  const duration = scale * (paced ? Math.min(480, 265 + 38 * distance) : rookMove ? 315 : 220);

  for (const motion of motions) {
    if (dropped && motion === move) continue;
    const source = boardSquare(reverse ? motion.to : motion.from);
    const target = boardSquare(reverse ? motion.from : motion.to);
    const icon = (committed ? target : source)?.querySelector(".chess-piece");
    if (!source || !target || !icon?.animate) continue;

    // Animate the real SVG relative to its square. Opponent moves are already
    // playable at their destination, so those start one move behind the board.
    const start = source.getBoundingClientRect();
    const end = target.getBoundingClientRect();
    const dx = end.left - start.left;
    const dy = end.top - start.top;
    const from = committed ? -1 : 0;
    const translate = (progress, lift = 0) =>
      `translate3d(${dx * progress}px, ${dy * progress - start.height * lift}px, 0)`;
    let moving = icon;
    if (committed && motion.promotion) {
      moving = pieceIcon("PAWN", previousGame.activeColor);
      moving.classList.add("capture-overlay");
      target.append(moving);
      overlayPieces.push(moving);
      icon.style.visibility = "hidden";
      cleanup.push(() => { icon.style.visibility = ""; });
    }
    moving.classList.add("piece-animation");
    cleanup.push(() => moving.classList.remove("piece-animation"));
    const frames = [{ transform: translate(from) }];
    if (paced || rookMove) {
      const lift = rookMove ? (motion === move ? .24 : -.08) : .045;
      frames.push({ transform: translate(from + .5, lift) + " scale(1.055)" });
    }
    frames.push({ transform: translate(from + 1) });
    animations.push(moving.animate(frames, {
      duration, easing: "cubic-bezier(.34, .06, .3, 1)", fill: "both"
    }));
  }

  for (const squareName of captures) {
    if (dropped && squareName === move.to) continue;
    const square = boardSquare(squareName);
    let victim = square?.querySelector(".chess-piece");
    if ((committed || reverse) && square) {
      const captured = pieceAtSnapshot(previousGame, squareName);
      victim = pieceIcon(captured.type, captured.color);
      victim.classList.add("capture-overlay");
      square.append(victim);
      overlayPieces.push(victim);
    }
    if (!victim?.animate) continue;
    animations.push(victim.animate([
      { opacity: 1, transform: "scale(1)" }, { opacity: 0, transform: "scale(.72)" }
    ], {
      direction: reverse ? "reverse" : "normal",
      delay: dropped ? 0 : duration * .53,
      duration: dropped ? 125 * scale : duration * .44,
      easing: "ease-in-out", fill: "both"
    }));
  }

  try {
    await Promise.allSettled(animations.map(animation => animation.finished));
  } finally {
    finish();
  }
}

function clearSelection() {
  if (computer) computer.hint = null;
  state.selected = null;
  state.destination = null;
}

function cancelPremove(announce = false) {
  const hadPremove = Boolean(state.premove);
  state.premove = null;
  clearSelection();
  if (announce && hadPremove) showFeedback("Premove cancelled.", "", 2500);
}

function clearGame() {
  warned.clear();
  stopReplay();
  state.generation++;
  state.cancelAnimation?.();
  state.game = null;
  state.moves = [];
  state.legal = [];
  state.reviewPly = null;
  state.reviewFrame = null;
  state.resultShown = null;
  state.focus = null;
  state.error = false;
  cancelPremove();
  if (elements.result.open) elements.result.close();
}

function gameDuration() {
  const { clock, game } = state;
  const activity = game.activity;
  if (!clock && !activity) return "—";
  const elapsed = clock ? clock.minutes * 120000 - clock.white - clock.black
    : activity.startedAt ? activity.lastPlayedAt - activity.startedAt : 0;
  const seconds = Math.max(0, Math.floor(elapsed / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function renderResult() {
  if (!terminal()) return;
  const { title, reason } = resultDetails();
  text($("#result-title"), title);
  text($("#result-reason"), reason);
  const status = state.game.status;
  const kind = status.startsWith("DRAW") || status === "STALEMATE" ? "DRAW" : status;
  elements.result.dataset.kind = kind;
  text($("#result-symbol"), { CHECKMATE: "♚", TIMEOUT: "◷", RESIGNED: "⚑", DRAW: "½" }[kind]);
  text($("#result-moves"), String(state.moves.length));
  text($("#result-duration"), gameDuration());
  text($("#result-captures"), String(state.game.capturedPieces?.length || 0));
  if (room) {
    const ready = room.connection === "connected" && room.opponentConnected;
    const waiting = room.offer === room.color;
    $("#play-again").disabled = !ready;
    text($("#play-again"), waiting ? "Cancel offer" : room.offer ? "Accept rematch" : "Rematch");
    text($("#rematch-status"), !ready ? "Both players must be connected for a rematch."
      : waiting ? "Waiting for your opponent…" : room.offer ? "Your opponent offered a rematch." : "Swap colors for another game.");
  }
  if (state.resultShown !== state.game.gameId) {
    state.resultShown = state.game.gameId;
    if (elements.promotion.open) elements.promotion.close();
    $("#appearance").close();
    elements.more.close();
    elements.moves.close();
    if ($("#confirm-dialog").open) $("#confirm-dialog").close("cancel");
    state.reviewPly = null;
    state.reviewFrame = null;
    renderReview();
    $("#show-result").hidden = false;
    elements.result.showModal();
  }
}

function confirmAction(title, description, label) {
  const dialog = $("#confirm-dialog");
  if (dialog.open) return Promise.resolve(false);
  text($("#confirm-title"), title);
  text($("#confirm-description"), description);
  text($("#confirm-action"), label);
  dialog.returnValue = "cancel";
  return new Promise((resolve) => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), { once: true });
    dialog.showModal();
  });
}

function announceMove(previous, game) {
  const notation = game.sanHistory?.at(-1);
  if (!notation) return;
  playSound(game.status, notation.includes("x"));
  let message = colorName(previous.activeColor) + " played " + notation + ".";
  if (game.capturedPieces?.length > (previous.capturedPieces?.length || 0)) {
    const piece = game.capturedPieces.at(-1);
    message += " Captured " + colorName(piece.color).toLowerCase() + " " + piece.type.toLowerCase() + ".";
  }
  if (terminal()) {
    const result = resultDetails();
    message += " " + result.title + ". " + result.reason;
  } else if (game.status === "CHECK") {
    message += " " + colorName(game.activeColor) + " is in check.";
  }
  showFeedback(message, "sr-only", 5200);
}

async function applyGame(game, moves, legal, announce = false) {
  const previous = state.game;
  const generation = state.generation;
  const sameGame = previous?.gameId === game.gameId;
  const advanced = sameGame && game.moveCount === previous.moveCount + 1;
  const animate = advanced && state.reviewPly === null && moves.length && animationScale();
  // Publish the position immediately when our clock starts. A new selection can
  // finish the visual transition without waiting for the opponent's piece to land.
  const interactive = animate && !END_REASONS[game.status] && game.activeColor === (computer || room)?.color;
  if (advanced) clearSelection();
  if (animate && !interactive) {
    state.busy = true;
    renderBoard();
    await animateConfirmedMove(moves.at(-1), previous, game, false).catch(() => state.cancelAnimation?.());
  }
  if (generation !== state.generation) return false;
  const last = moves.at(-1);
  if (advanced && last && state.reviewPly === null) {
    moveIcon(last);
    const rook = castleRookMove(last, previous);
    if (rook) moveIcon(rook);
  }
  state.game = game;
  if (!sameGame || (terminal() && state.resultShown !== game.gameId)) {
    stopReplay();
    state.reviewFrame = state.reviewPly = null;
  }
  try {
    rememberGame(game, (room || computer)?.color, terminal(), computer?.level);
  } catch {
    showFeedback("Browser storage unavailable. Keep this tab open to play.", "notice", 5000);
  }
  state.moves = moves;
  state.legal = legal;
  state.busy = Boolean(room?.pending);
  if (advanced && announce) announceMove(previous, game);
  if (!sameGame || terminal()) cancelPremove();
  render();
  if (interactive) {
    void animateConfirmedMove(last, previous, game, true).catch(() => state.cancelAnimation?.());
  } else if (animate && last?.promotion && state.reviewPly === null) {
    boardSquare(last.to)?.querySelector(".chess-piece")?.animate?.([
      { transform: "scale(.76)", opacity: .65 },
      { transform: "scale(1.08)", offset: .62 },
      { transform: "scale(1)", opacity: 1 }
    ], { duration: 225 * animationScale(), easing: "ease-out" });
  }
  return true;
}

async function refreshLocal(id, announce = false) {
  const { game, moves, legal } = await readPosition("/" + encodeURIComponent(id) + "/snapshot");
  state.error = false;
  showFeedback();
  await applyGame(game, moves, legal, announce);
}

function localFailure(error) {
  state.busy = false;
  state.error = true;
  showFeedback(error.status === 404 ? "This game expired. Start a new game from More."
    : "Could not sync the position. Reconnect to continue.", "error");
  render();
}

async function loadLocal(fresh = false) {
  if (state.busy) return;
  if (fresh) clearGame();
  state.busy = true;
  showFeedback();
  render();
  try {
    let id = state.game?.gameId;
    if (!fresh && !id) {
      try { id = tab.getItem(LOCAL_GAME_KEY); } catch {}
    }
    if (!id) {
      id = (await api("", { method: "POST" })).gameId;
      try { tab.setItem(LOCAL_GAME_KEY, id); } catch {}
    }
    await refreshLocal(id);
  } catch (error) {
    localFailure(error);
  }
}

async function mutateLocal(type, move) {
  const previous = state.game;
  const path = "/" + encodeURIComponent(previous.gameId);
  state.busy = true;
  clearSelection();
  showFeedback();
  render();
  const target = type === "move" ? "/moves" : "/" + type;
  const options = { method: "POST", headers: { "X-Game-Revision": String(previous.moveCount) },
    ...(move && { body: JSON.stringify(move) }) };
  try {
    const game = await api(path + target, options);
    publish({ kind: "board", id: game.gameId });
    if (type !== "move") return await applyGame(game, state.moves, []);
    await refreshLocal(previous.gameId, true);
  } catch (error) {
    // The server may have accepted a move before the connection was lost.
    // Read back the position instead of submitting an unversioned action twice.
    try {
      await refreshLocal(previous.gameId, true);
      if (error.status === 409 && !terminal()) {
        showFeedback("Another tab changed this board. The latest position is shown.", "error", 4500);
      } else if (state.game.moveCount === previous.moveCount && !terminal()) {
        showFeedback(transient(error) ? "Move not received. Please try again." : error.message, "error", 4500);
      }
    } catch (refreshError) {
      localFailure(refreshError);
    }
  }
}

$("#retry-local").addEventListener("click", () => void loadLocal());
window.addEventListener("online", () => {
  if (!state.error || state.busy || room) return;
  if (computer) void updateComputer();
  else void loadLocal();
});

function renderHint() {
  if (!computer) return;
  elements.board.querySelectorAll(".hint").forEach(square => square.classList.remove("hint"));
  elements.board.querySelector(".hint-arrow")?.remove();
  const hint = state.reviewPly === null && computer.hint;
  if (!hint) return;
  boardSquare(hint.from).classList.add("hint");
  if (!computer.revealed) return;
  boardSquare(hint.to).classList.add("hint");
  const center = square => {
    const index = Array.prototype.indexOf.call(elements.board.children, boardSquare(square));
    return [index % 8 + .5, Math.floor(index / 8) + .5];
  };
  const [x, y] = center(hint.from);
  const [endX, endY] = center(hint.to);
  const arrow = document.createElement("span");
  arrow.className = "hint-arrow";
  arrow.setAttribute("aria-hidden", "true");
  Object.assign(arrow.style, {
    left: x * 12.5 + "%", top: y * 12.5 + "%",
    width: Math.hypot(endX - x, endY - y) * 12.5 + "%",
    transform: "translateY(-50%) rotate(" + Math.atan2(endY - y, endX - x) + "rad)"
  });
  elements.board.append(arrow);
}

function renderComputer() {
  if (!computer) return;
  const { color, minutes, hint, searching, failure } = computer;
  $("#computer-tools").hidden = state.reviewPly !== null || (terminal() && !failure);
  $(".practice-actions").hidden = !state.game || terminal() || minutes !== 0;
  $("#hint").disabled = !canMove() || searching || Boolean(hint && computer.revealed);
  text($("#hint-label"), hint && !computer.revealed ? "Reveal" : "Hint");
  $("#undo").disabled = state.busy || state.error || state.moves.length < (color === "WHITE" ? 1 : 2);
  $("#retry-computer").hidden = !failure || state.busy;
  const suffix = hint?.promotion ? " · Promote to " + PROMOTIONS[hint.promotion].toLowerCase() : "";
  text($("#computer-message"), failure || (hint && !computer.revealed ? "Look at " + hint.from + ". Reveal to see the move."
    : hint ? "Try " + hint.from + " → " + hint.to + suffix
    : searching && state.game?.activeColor === color ? "Finding a hint…" : ""));
}

function replyTime(playerTime, remaining) {
  // Mirror the player's tempo within a comfortable range, even after a long interruption.
  const choices = state.legal.length;
  const tactical = state.legal.filter(move => move.promotion || pieceAtSnapshot(state.game, move.to)).length;
  const complexity = Math.max(0, choices - 22) * 16 + tactical * 65 + (state.game.status === "CHECK" ? 220 : 0);
  const pace = Math.max(1200, Math.min(playerTime, 2300)) + Math.min(750, complexity);
  const target = (choices === 1 ? 750 : pace) + Math.random() * 350;
  // Ease out the extra wait as the engine approaches the last 20 seconds.
  return Math.min(target, Math.max(0, (remaining - 20000) / 15));
}

async function askStockfish(forHint = false, minimumTime = 0) {
  const game = state.game;
  if (!game || terminal() || state.busy || computer.searching || computer.suspended) return;
  if (forHint !== (game.activeColor === computer.color)) return;
  computer.searching = true;
  computer.failure = "";
  renderComputer();
  try {
    const move = await computer.engine.search(state.moves, state.legal, forHint ? 5 : computer.level, minimumTime);
    if (!move || game !== state.game || state.busy) return;
    if (forHint) {
      if (canMove()) {
        computer.hint = move;
        computer.revealed = false;
      }
    } else {
      computer.searching = false;
      void updateComputer("move", move);
    }
  } catch {
    if (state.game !== game || state.busy) return;
    if (!forHint && computer.clockRunning) {
      computer.searching = false;
      void updateComputer("pause-engine");
    } else {
      computer.failure = "Stockfish is unavailable. Retry to continue.";
    }
  } finally {
    computer.searching = false;
    // Hints must not replace a square that currently owns a drag or keyboard focus.
    renderComputer();
    renderStatus();
    renderPlayers();
    if (forHint && computer.hint && state.reviewPly === null) {
      renderHint();
    }
  }
}

async function animateTakeback({ game, moves, undoFrame }) {
  if (!animationScale() || state.reviewPly !== null || state.game?.gameId !== game.gameId) return;
  const frames = undoFrame ? [undoFrame, game] : [game];
  if (state.moves.length - moves.length !== frames.length) return;
  let after = state.game;
  for (const [index, before] of frames.entries()) {
    const move = state.moves.at(-1 - index);
    await animateConfirmedMove(move, before, after, false, true).catch(() => state.cancelAnimation?.());
    if (before === undoFrame) {
      for (const button of elements.board.querySelectorAll(".square")) {
        syncPiece(button, pieceAtSnapshot(before, button.dataset.square));
      }
    }
    after = before;
  }
}

async function updateComputer(type, move, settings, latest) {
  if (state.busy) return;
  const playerTime = type === "move" && state.game.activeColor === computer.color
    ? performance.now() - computer.turnStarted : 1500;
  if (computer.searching || settings) computer.engine.stop();
  clearTimeout(computer.deadline);
  if (settings) computer.newSettings = settings;
  state.busy = true;
  state.error = false;
  computer.failure = "";
  clearSelection();
  showFeedback();
  render();
  try {
    let snapshot;
    if (latest) snapshot = latest;
    else if (computer.newSettings) {
      snapshot = await api("", { method: "POST", body: JSON.stringify(computer.newSettings) });
      computer.newSettings = null;
      clearGame();
      history.replaceState(null, "", location.pathname + "?computer");
    } else {
      const id = state.game?.gameId || tab.getItem(COMPUTER_GAME_KEY);
      if (!id) return window.location.replace("./#computer");
      const path = "/" + encodeURIComponent(id);
      if (!type) snapshot = await readPosition(path);
      else {
        const action = { method: "POST", body: JSON.stringify({ type, move, revision: computer.revision }) };
        try {
          snapshot = await api(path, action);
        } catch (error) {
          if (!transient(error)) throw error;
          showFeedback("Checking whether the move arrived…", "notice");
          snapshot = await readPosition(path);
          // A revision can be applied only once, even if the first request arrives late.
          if (snapshot.revision === computer.revision) snapshot = await api(path, action);
        }
      }
      showFeedback();
    }
    if (type === "undo") await animateTakeback(snapshot);
    const { game, moves, legal, clock, revision } = snapshot;
    if (type && revision !== computer.revision) publish({ kind: "board", id: game.gameId });
    Object.assign(computer, snapshot.settings, { revision });
    const { color, level } = computer;
    if (!state.game) state.flipped = color === "BLACK";
    state.names[color] = colorName(color);
    state.names[otherColor(color)] = "Stockfish · " + levels[level - 1].name;
    computer.clockRunning = Boolean(clock?.startedAt);
    computer.suspended = false;
    computer.engineTurn = game.activeColor !== color && computer.clockRunning ? { id: game.gameId, revision } : null;
    updateClocks(clock, game.activeColor);
    const received = performance.now();
    const budget = clock?.startedAt ? clock[game.activeColor.toLowerCase()] : Infinity;
    computer.timePressure = budget <= 20000;
    await applyGame(game, moves, legal, true);
    const remaining = budget - (performance.now() - received);
    if (clock?.startedAt) {
      computer.deadline = setTimeout(() => void updateComputer(), remaining + 50);
    }
    if (terminal()) computer.engine.stop();
    else if (document.hidden && computer.engineTurn) suspendEngine();
    else if (game.activeColor === color) computer.turnStarted = performance.now();
    else if (type === "pause-engine" && !computer.clockRunning) {
      computer.failure = "Stockfish is unavailable. Clock paused. Retry to continue.";
      renderComputer();
      renderPlayers();
      renderStatus();
    } else {
      const retrying = clock && !computer.clockRunning && game.moveCount > 0;
      if (retrying && !document.hidden) void updateComputer("resume-engine");
      else if (!retrying) void askStockfish(false, replyTime(playerTime, remaining));
    }
  } catch (error) {
    state.busy = false;
    state.error = true;
    if (error.status === 404) {
      try { tab.removeItem(COMPUTER_GAME_KEY); } catch {}
      window.location.replace("./#computer-expired");
      return;
    }
    showFeedback();
    computer.failure = transient(error) ? "Connection lost. Retry to sync the board." : error.message;
    if (computer.clockRunning) computer.failure += " The clock may still be running.";
    render();
  }
}

// Send the revision that actually started the engine clock. Late pagehide requests
// cannot stop the human clock or affect a subsequent turn.
function suspendEngine() {
  const turn = computer.engineTurn;
  if (!turn) return;
  computer.engineTurn = null;
  computer.suspended = true;
  computer.engine.stop();
  clearTimeout(computer.deadline);
  clearInterval(tick);
  computer.pauseRequest = sendOnLeave(API + "/" + turn.id, { type: "pause-engine", revision: turn.revision });
}

function enterComputer() {
  text($("#game-mode"), "Play vs computer");
  text(elements.newGame, "New game & difficulty");
  text($("#rematch-status"), "Swap colors at the same difficulty.");
  $("#change-settings").hidden = $("#engine-info").hidden = false;
  $("#name-panel").hidden = true;
  $("#hint").addEventListener("click", () => {
    if (!computer.hint) return void askStockfish(true);
    computer.revealed = true;
    renderHint();
    renderComputer();
  });
  $("#undo").addEventListener("click", () => void updateComputer("undo"));
  $("#retry-computer").addEventListener("click", () => {
    if (canMove()) void askStockfish(true);
    else void updateComputer();
  });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) suspendEngine();
  });
  window.addEventListener("pagehide", () => {
    suspendEngine();
    computer.engine.stop();
    clearTimeout(computer.deadline);
    clearInterval(tick);
  });
  window.addEventListener("pageshow", event => {
    if (event.persisted) window.location.reload();
  });
  const settings = query.get("computer") === "new" ? {
    color: query.get("color"), level: Number(query.get("level")), minutes: Number(query.get("minutes"))
  } : null;
  void updateComputer(null, null, settings);
}

function seatKey() {
  return "square-one.room-token." + room.id;
}

function enterRoom() {
  if (!room.id || (room.rejoining && !room.token)) {
    room.connection = "unavailable";
    const safe = new URL(window.location.href);
    safe.hash = "";
    window.history.replaceState(null, "", safe);
    room.problem = { message: "This room link is invalid. Check the link or return home." };
    render();
    return;
  }
  const invite = roomUrl(room.id);
  $("#invite-link").value = invite.href;
  text($("#room-code"), roomCode(room.id));
  if (room.creating) {
    const pending = new URL(invite);
    pending.searchParams.set("online", "new");
    window.history.replaceState(null, "", pending);
  }
  if (!room.rejoining) {
    room.token = room.token || tab.getItem(seatKey()) || randomRoomId();
    tab.setItem(seatKey(), room.token);
  }
  const preferences = tab.json("square-one.create." + room.id) || (fragment.has("side") ?
    { side: fragment.get("side"), minutes: Number(fragment.get("minutes")), name: "" } : undefined);
  room.transport = connectRoom(
    () => ({
      type: room.creating ? "create" : room.rejoining ? "resume" : "join",
      roomId: room.id,
      token: room.token,
      preferences: room.creating ? preferences : undefined
    }),
    (connection) => {
      room.epoch++;
      state.generation++;
      state.cancelAnimation?.();
      room.connection = connection;
      room.quality = room.peerQuality = 0;
      $("#disconnect-note").hidden = true;
      room.pending = null;
      room.opponentConnected = false;
      state.busy = false;
      cancelPremove();
      if (elements.promotion.open) elements.promotion.close();
      if (state.reviewPly !== null && state.reviewFrame?.ply !== state.reviewPly) exitReview();
      render();
    },
    (message) => {
      const epoch = room.epoch;
      room.messages = room.messages.then(() => {
        if (epoch === room.epoch) return receiveRoom(message, invite);
      }).catch(() => showFeedback("The room could not be updated. Try reloading.", "error"));
    },
    (quality, peer) => {
      room.quality = quality;
      room.peerQuality = peer;
      renderConnections();
    }
  );
}

async function receiveRoom(message, invite) {
  switch (message.type) {
    case "state":
      await syncRoom(message, invite);
      return;
    case "rematch":
      const stored = tab.setItem("square-one.room-token." + message.roomId, message.token);
      window.location.assign(roomUrl(message.roomId, stored ? null : message.token));
      return;
    case "position":
      acceptReview(message.position);
      return;
    case "name-saved":
      text($("#name-feedback"), "Name saved.");
      return;
    case "error":
      break;
    default:
      return;
  }
  if (terminal() && elements.result.open) {
    text($("#rematch-status"), message.message);
    return;
  }
  if (message.code === "INVALID_NAME" || message.code === "NAME_SAVE_FAILED") {
    text($("#name-feedback"), message.message);
    return;
  }
  if (message.code === "REVIEW_FAILED") {
    exitReview();
    showFeedback(message.message, "error", 6500);
    return;
  }
  if (room.connection !== "connected") {
    room.transport.disconnect();
    room.transport = null;
    room.connection = "unavailable";
    room.problem = message;
    if (room.rejoining) {
      window.history.replaceState(null, "", invite);
    } else if (["ROOM_FULL", "ROOM_NOT_FOUND"].includes(message.code)) {
      tab.removeItem(seatKey());
      if (tab.getItem(LAST_ROOM_KEY) === room.id) tab.removeItem(LAST_ROOM_KEY);
    }
  }
  room.pending = null;
  state.busy = false;
  render();
  if (room.connection !== "unavailable") showFeedback(message.message, "error", 6500);
}

async function syncRoom(message, invite) {
  const first = room.color === null;
  const changed = message.revision !== room.revision;
  const samePresence = room.connection === "connected" &&
    room.opponentJoined === message.opponentJoined && room.opponentConnected === message.opponentConnected;
  const reconnected = room.connection === "reconnecting";
  room.connection = "connected";
  room.color = message.color;
  room.opponentJoined = message.opponentJoined;
  room.opponentConnected = message.opponentConnected;
  if (!room.opponentConnected) room.peerQuality = 0;
  room.resignedColor = message.resignedColor;
  updateClocks(message.clock, message.game.activeColor);
  room.offer = message.offer;
  text($("#show-result"), room.offer && room.offer !== room.color ? "Accept rematch?" : "Game result");
  room.revision = message.revision;
  room.accountResume = Boolean(message.accountResume);
  if (room.pending?.revision !== room.revision) room.pending = null;
  if (first) {
    state.flipped = room.color === "BLACK";
    tab.setItem(seatKey(), room.token);
    if (room.creating || room.rejoining) window.history.replaceState(null, "", invite);
    room.creating = false;
    room.rejoining = false;
    tab.removeItem("square-one.create." + room.id);
    $("#rejoin-link").value = room.accountResume ? "" : roomUrl(room.id, room.token).href;
    setupNameForm();
  }
  const names = { WHITE: message.whiteName || "", BLACK: message.blackName || "" };
  if (first || players.some(({ color }) => names[color] !== state.names[color])) {
    state.names = names;
    for (const { color, name } of players) {
      if (first || color !== room.color || !$("#name-panel").open) name.value = names[color];
    }
  }

  // A name change or rematch offer carries the same position. Preserve pointer capture.
  if (!changed && samePresence) {
    renderPlayers();
    renderResult();
    return;
  }
  if (changed || !room.opponentConnected) {
    clearSelection();
    if (elements.promotion.open) elements.promotion.close();
  }
  if (!room.opponentConnected) cancelPremove();
  if (!await applyGame(message.game, message.history, message.legalMoves, changed && !first)) return;
  if (reconnected && !terminal()) showFeedback("Reconnected. Board updated.", "notice", 2400);
  if (state.premove && canMove()) {
    const queued = state.premove;
    cancelPremove();
    const legal = state.legal.find((move) =>
      move.from === queued.from && move.to === queued.to && (move.promotion || null) === (queued.promotion || null));
    if (legal) sendMove("move", legal);
    else {
      showFeedback("Premove cancelled. That move is no longer legal.", "notice", 5200);
      render();
    }
  }
}

function sendMove(type, move) {
  if (computer) {
    void updateComputer(type, move);
    return;
  }
  if (!room) {
    void mutateLocal(type, move);
    return;
  }
  if (!room.transport?.send({ ...move, type, revision: room.revision })) {
    showFeedback("Waiting for the room to reconnect.", "error", 4500);
    return;
  }
  room.pending = { type, revision: room.revision };
  state.busy = true;
  clearSelection();
  render();
}

function stopReplay() {
  clearTimeout(state.replayTimer);
  state.replaying = false;
}

function acceptReview(frame) {
  if (frame.ply !== state.reviewPly) return;
  state.reviewFrame = frame;
  if (frame.ply === state.moves.length) stopReplay();
  render();
  if (elements.moves.open) scrollToCurrentMove();
  // Advance only once the current position has actually arrived.
  if (state.replaying) {
    clearTimeout(state.replayTimer);
    state.replayTimer = setTimeout(() => reviewPosition(frame.ply + 1, false, true), 1200);
  }
}

async function reviewPosition(ply, scroll = false, autoplay = false) {
  if (!state.game || state.busy || ply < 0 || ply > state.moves.length) return;
  if (!autoplay) stopReplay();
  const gameId = state.game.gameId;
  state.reviewPly = ply;
  cancelPremove();
  render();
  if (scroll) {
    $("#review-controls").scrollIntoView({ block: "nearest" });
    $("#review-position").focus({ preventScroll: true });
  }
  if (room) {
    if (room.transport?.send({ type: "review", ply })) return;
    exitReview();
    showFeedback("Reconnect to review this position.", "error", 4500);
    return;
  }
  try {
    const frame = await api("/" + encodeURIComponent(gameId) + "/positions/" + ply);
    if (state.game?.gameId === gameId) acceptReview(frame);
  } catch (error) {
    if (state.game?.gameId !== gameId || state.reviewPly !== ply) return;
    exitReview();
    showFeedback(error.message, "error", 6500);
  }
}

function exitReview() {
  stopReplay();
  state.reviewPly = null;
  state.reviewFrame = null;
  render();
}

function handleBoardKey(event) {
  const square = event.target.closest(".square");
  if (!square) return;
  if (event.key === "Escape" && (state.premove || state.selected)) {
    event.preventDefault();
    cancelPremove(true);
    render();
    return;
  }
  const arrows = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
  const delta = arrows[event.key];
  if (!delta) return;
  event.preventDefault();
  const index = Array.prototype.indexOf.call(elements.board.children, square);
  const row = Math.floor(index / 8) + delta[0];
  const col = index % 8 + delta[1];
  if (row < 0 || row > 7 || col < 0 || col > 7) return;
  elements.board.children[row * 8 + col]?.focus();
}

function activateSquare(square, dragged = false) {
  const premoving = canPremove();
  if (state.error) return;
  if (!premoving && !canMove()) {
    if (!state.busy) showFeedback(state.reviewPly !== null ? "Exit review to return to the game."
      : terminal() ? "Game over. Open Game result for a rematch or review."
      : roomNotice() || "Wait for your turn.", "notice", 3000);
    return;
  }
  const piece = pieceAtSnapshot(state.game, square);
  const color = pickedColor();
  state.focus = square;
  if (state.selected === square) {
    clearSelection();
    render();
    return;
  }
  if (!dragged && piece?.color === color) {
    showFeedback();
    if (computer) computer.hint = null;
    state.selected = square;
    state.destination = null;
    render();
    return;
  }
  if (!state.selected) return;

  const from = state.selected;
  const to = square;
  const promotes = pieceAtSnapshot(state.game, from)?.type === "PAWN" && to[1] === (color === "WHITE" ? "8" : "1");
  const moves = premoving
    ? (promotes ? Object.keys(PROMOTIONS).map((promotion) => ({ from, to, promotion })) : [{ from, to }])
    : state.legal.filter((move) => move.from === from && move.to === to);
  if (!moves.length) {
    const target = boardSquare(to);
    target?.classList.add("illegal-target");
    setTimeout(() => target?.classList.remove("illegal-target"), 850);
    const explanation = state.game.status === "CHECK" ? " Protect your king." : " Choose a highlighted square.";
    showFeedback(from + " → " + to + " is not legal." + explanation, "error", 3600);
    return;
  }
  const choose = (move) => {
    if (premoving && canPremove()) {
      state.premove = move;
      clearSelection();
      showFeedback();
      render();
    } else if (!premoving && canMove()) {
      if (dragged) state.drop = { from, to, game: state.game };
      sendMove("move", move);
    }
  };
  if (moves[0].promotion) openPromotion(moves, color, choose);
  else choose(moves[0]);
}

function openPromotion(moves, color, choose) {
  const options = $("#promotion-options");
  options.replaceChildren();
  for (const move of moves) {
    const button = document.createElement("button");
    const piece = PROMOTIONS[move.promotion];
    button.type = "button";
    button.className = "promotion-option";
    button.append(pieceIcon(piece, color));
    const label = document.createElement("span");
    label.textContent = piece[0] + piece.slice(1).toLowerCase();
    button.append(label);
    button.addEventListener("click", () => {
      elements.promotion.close();
      choose(move);
    });
    options.append(button);
  }
  elements.promotion.showModal();
  options.firstElementChild.focus();
}

function leaveReminder() {
  if (room.accountResume) return (room.clock?.startedAt ? "The clock will keep running. " : "") +
    "Return through Game history while signed in.";
  return room.clock?.startedAt ? "The clock will keep running. Save your private rejoin link to return."
    : "Save your private rejoin link if you want to return later.";
}

async function startNewGame() {
  if (state.busy && !room) return;
  cancelPremove();
  render();
  if (room) {
    if (room.color && !terminal() && !await confirmAction("Create a new room?", leaveReminder(), "Create room")) return;
    window.location.assign("./#create");
  } else {
    if (state.game && !terminal() && !await confirmAction("Start a new game?",
      "The current board will be replaced in this tab.", "Start game")) return;
    if (computer) window.location.assign("./#computer");
    else await loadLocal(true);
  }
}

async function leaveRoom(event) {
  if (!room?.color || terminal() || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const destination = event.currentTarget.href;
  cancelPremove();
  render();
  if (await confirmAction("Leave this room?", leaveReminder(), "Leave room")) {
    window.location.assign(destination);
  }
}

async function resign() {
  if (!canResign()) return;
  const side = (room || computer)?.color || state.game.activeColor;
  cancelPremove();
  render();
  const agreed = await confirmAction("Resign the game?",
    colorName(otherColor(side)) + " will win the match.", "Resign");
  if (agreed && canResign()) sendMove("resign");
}

async function copyValue(value, feedback, success, fallback) {
  try {
    await navigator.clipboard.writeText(value);
    text(feedback, success);
    return true;
  } catch {
    fallback();
    text(feedback, "Copy the selected text.");
    return false;
  }
}

function selectInput(input) {
  input.hidden = false;
  input.focus();
  input.select();
}

function setupNameForm() {
  text($("#name-title"), room ? "Edit display name" : "Edit player names");
  for (const player of players) {
    const label = player.name.closest("label");
    label.hidden = Boolean(room && room.color !== player.color);
    label.firstChild.textContent = room ? "Display name " : colorName(player.color) + " ";
    player.name.value = state.names[player.color];
  }
}

$("#name-form").addEventListener("submit", (event) => {
  event.preventDefault();
  if (room) {
    const value = players.find(({ color }) => color === room.color)?.name.value.trim();
    text($("#name-feedback"), room.transport?.send({ type: "name", name: value }) ? "Saving…" : "Reconnect to save your name.");
  } else {
    for (const player of players) state.names[player.color] = player.name.value.trim();
    renderPlayers();
    try {
      localStorage.setItem(LOCAL_NAMES_KEY, JSON.stringify(state.names));
      text($("#name-feedback"), "Names saved.");
    } catch {
      text($("#name-feedback"), "Names updated for this session.");
    }
  }
});

elements.board.addEventListener("pointerdown", () => {
  if (!state.busy) state.cancelAnimation?.();
});
const resetDrag = setupDrag(elements.board, from => {
  if (state.selected !== from) activateSquare(from);
  return boardSquare(from);
}, to => activateSquare(to, true), () => {
  clearSelection();
  render();
});

elements.board.addEventListener("click", (event) => {
  const square = event.target.closest(".square");
  if (square) activateSquare(square.dataset.square);
});
elements.board.addEventListener("keydown", handleBoardKey);
elements.board.addEventListener("focusin", (event) => {
  const square = event.target.closest(".square");
  if (!square) return;
  const previous = elements.board.querySelector('[tabindex="0"]');
  if (previous && previous !== square) previous.tabIndex = -1;
  square.tabIndex = 0;
  state.focus = square.dataset.square;
  state.destination = state.focus;
  renderMovePreview();
});
elements.board.addEventListener("pointerover", (event) => {
  const square = event.target.closest(".square");
  if (!square || !state.selected) return;
  state.destination = square.dataset.square;
  renderMovePreview();
});
elements.board.addEventListener("pointerleave", () => {
  state.destination = null;
  renderMovePreview();
});
elements.board.addEventListener("contextmenu", (event) => {
  if (!state.premove && !state.selected) return;
  event.preventDefault();
  cancelPremove(true);
  render();
});
$("#cancel-premove").addEventListener("click", () => {
  cancelPremove(true);
  render();
  boardSquare(state.focus)?.focus({ preventScroll: true });
});
$("#open-more").addEventListener("click", () => elements.more.showModal());
elements.more.addEventListener("close", () => {
  $("#name-panel").open = false;
  $("#rejoin-link").hidden = true;
  text($("#name-feedback"), "");
  text($("#rejoin-feedback"), "");
});
for (const dialog of [elements.more, elements.moves, elements.invite, $("#appearance")]) {
  dialog.addEventListener("click", event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right ||
        event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
}
elements.newGame.addEventListener("click", () => {
  elements.more.close();
  void startNewGame();
});
elements.resign.addEventListener("click", () => {
  elements.more.close();
  void resign();
});
elements.draw.addEventListener("click", () => {
  if (canMove() && state.game.canClaimDraw) {
    elements.more.close();
    void confirmAction("Claim a draw?", "This position qualifies under the threefold repetition or 50-move rule. Claiming ends the game.", "Claim draw")
      .then(agreed => { if (agreed && canMove() && state.game.canClaimDraw) sendMove("draw"); });
  }
});
elements.flip.addEventListener("click", () => {
  state.flipped = !state.flipped;
  render();
});
for (const link of [$("#home-link"), $("#leave-room"), $("#result-home")]) {
  link.addEventListener("click", (event) => void leaveRoom(event));
}
function downloadGame() {
  exportGame(state.game, state.names, room?.resignedColor || (state.game.status === "RESIGNED" && computer?.color));
  elements.more.close();
}
$("#export").addEventListener("click", downloadGame);
$("#result-export").addEventListener("click", downloadGame);
// Keep the final position above a phone's result sheet, including wrapped actions.
new ResizeObserver(() => {
  if (elements.result.open) {
    $(".page-shell").style.setProperty("--result-height", elements.result.offsetHeight + "px");
  }
}).observe(elements.result);
$("#show-result").addEventListener("click", () => elements.result.showModal());
$("#play-again").addEventListener("click", () => {
  if (room) {
    room.transport?.send({ type: room.offer === room.color ? "cancel-rematch" : "rematch" });
    return;
  }
  elements.result.close();
  if (computer) {
    const { color, level, minutes } = computer;
    void updateComputer(null, null, { color: otherColor(color), level, minutes });
  } else void startNewGame();
});
$("#review-result").addEventListener("click", () => {
  elements.result.close();
  void reviewPosition(0, true);
});
$("#review-first").addEventListener("click", () => void reviewPosition(0));
$("#review-last").addEventListener("click", () => void reviewPosition(state.moves.length));
$("#review-play").addEventListener("click", () => {
  if (state.replaying) {
    stopReplay();
    renderReview();
  } else {
    state.replaying = true;
    void reviewPosition(state.reviewPly >= state.moves.length ? 0 : state.reviewPly + 1, false, true);
  }
});
document.addEventListener("keydown", event => {
  if (state.reviewPly === null || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey ||
      document.querySelector("dialog:modal") || elements.board.contains(event.target)) return;
  const steps = { ArrowLeft: "prev", ArrowRight: "next", Home: "first", End: "last", Escape: "exit" };
  if (!Object.hasOwn(steps, event.key)) return;
  event.preventDefault();
  $("#review-" + steps[event.key]).click();
});
$("#review-prev").addEventListener("click", () => void reviewPosition(state.reviewPly - 1));
$("#review-next").addEventListener("click", () => void reviewPosition(state.reviewPly + 1));
$("#review-exit").addEventListener("click", () => {
  exitReview();
  (boardSquare(state.focus) || elements.board.querySelector(".square"))?.focus();
});
elements.history.addEventListener("click", (event) => {
  const move = event.target.closest("[data-ply]");
  if (move) {
    if (!wideHistory.matches) elements.moves.close();
    void reviewPosition(Number(move.dataset.ply), true);
  }
});
$("#review-position").tabIndex = -1;
function scrollToCurrentMove() {
  const cell = elements.history.querySelector('[aria-current="step"]');
  if (cell) elements.history.scrollTop = cell.offsetTop - (elements.history.clientHeight - cell.offsetHeight) / 2;
}

const wideHistory = matchMedia("(min-width: 960px) and (min-height: 601px)");
wideHistory.addEventListener("change", () => elements.moves.close());
elements.moves.addEventListener("close", () => $("#open-moves").setAttribute("aria-expanded", "false"));
$("#open-moves").addEventListener("click", () => {
  if (elements.moves.open) return elements.moves.close();
  if (wideHistory.matches) elements.moves.show();
  else elements.moves.showModal();
  $("#open-moves").setAttribute("aria-expanded", "true");
  scrollToCurrentMove();
});
render();

if (room) {
  const invite = $("#invite-link");
  const inviteFeedback = $("#invite-feedback");
  const rejoin = $("#rejoin-link");
  $("#share-invite").hidden = typeof navigator.share !== "function";
  $("#share-invite").addEventListener("click", async () => {
    try {
      await navigator.share({ title: "Square One Chess", text: "Play chess with me", url: invite.value });
    } catch (error) {
      if (error.name !== "AbortError") text(inviteFeedback, "Unable to share. Copy the invite link instead.");
    }
  });
  $("#invite-friend").addEventListener("click", async () => {
    text(inviteFeedback, "");
    invite.hidden = true;
    elements.invite.showModal();
    const image = $("#invite-qr");
    if (image.src) return;
    try {
      const { renderSVG } = await import("./vendor/uqr.js");
      const svg = renderSVG(invite.value, { ecc: "M", border: 4 });
      image.src = "data:image/svg+xml," + encodeURIComponent(svg);
      image.hidden = false;
    } catch {
      text(inviteFeedback, "QR code unavailable. Copy the invite link instead.");
    }
  });
  $("#copy-invite").addEventListener("click", () =>
    void copyValue(invite.value, inviteFeedback, "Invite link copied.", () => selectInput(invite)));
  $("#copy-room-code").addEventListener("click", () =>
    void copyValue(roomCode(room.id), inviteFeedback, "Room code copied.", () => {
      const range = document.createRange();
      range.selectNodeContents($("#room-code"));
      window.getSelection().removeAllRanges();
      window.getSelection().addRange(range);
    }));
  $("#copy-rejoin").addEventListener("click", () =>
    void copyValue(rejoin.value, $("#rejoin-feedback"), "Copied. Keep this link private to protect your seat.", () => selectInput(rejoin)));
  window.addEventListener("pagehide", () => {
    room.epoch++;
    room.transport?.disconnect();
    room.transport = null;
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && room.connection !== "unavailable") enterRoom();
  });
  enterRoom();
} else if (computer) {
  enterComputer();
} else {
  try {
    const saved = JSON.parse(localStorage.getItem(LOCAL_NAMES_KEY));
    for (const { color } of players) {
      if (typeof saved?.[color] === "string") state.names[color] = saved[color].slice(0, 24);
    }
  } catch {
    // The game remains usable when preferences are unavailable.
  }
  setupNameForm();
  const fresh = query.get("local") === "new";
  if (fresh) history.replaceState(null, "", location.pathname);
  void loadLocal(fresh);
}

// Reconcile only the board this tab already owns. Never replace an in-flight move
// with an older response, and keep selections intact on an unchanged position.
let syncTimer;
let syncSequence = 0;
async function syncBoard() {
  if (room) {
    room.transport?.resync();
    return;
  }
  const previous = state.game;
  if (!previous || document.hidden || terminal()) return;
  if (state.busy) {
    clearTimeout(syncTimer);
    syncTimer = setTimeout(syncBoard, 250);
    return;
  }
  const sequence = ++syncSequence;
  try {
    if (computer?.pauseRequest) await computer.pauseRequest;
    const snapshot = await readPosition("/" + encodeURIComponent(previous.gameId) + (computer ? "" : "/snapshot"));
    if (sequence !== syncSequence || state.game !== previous || state.busy || document.hidden) return;
    const { game, moves, legal } = snapshot;
    if (computer) {
      if (!computer.suspended && !state.error && snapshot.revision === computer.revision) return;
    } else if (!state.error && game.moveCount === previous.moveCount && game.status === previous.status) return;
    clearSelection();
    if (elements.promotion.open) elements.promotion.close();
    if (state.reviewPly !== null) exitReview();
    state.error = false;
    if (computer) await updateComputer(null, null, null, snapshot);
    else await applyGame(game, moves, legal);
  } catch (error) {
    if (state.game !== previous || state.busy) return;
    if (error.status === 404) {
      tab.removeItem(computer ? COMPUTER_GAME_KEY : LOCAL_GAME_KEY);
      location.replace("./");
    } else if (computer?.suspended) {
      void updateComputer();
    } else {
      showFeedback("Couldn’t refresh the board. Check your connection.", "error", 4000);
    }
  }
}

void session().catch(() => {});
watchSession(() => {
  room?.transport?.disconnect();
  computer?.engine.stop();
  clearTimeout(syncTimer);
  state.generation++;
  document.body.hidden = true;
  location.replace("./");
});
onReturn(syncBoard);
onSync(event => {
  if (event.kind === "board" && event.id === state.game?.gameId) void syncBoard();
});
