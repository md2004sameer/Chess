import { exportGame, setupSound } from "./game-tools.js";
import { connectRoom, LAST_ROOM_KEY, normalizeRoomId, randomRoomId, newInviteId, roomCode, roomUrl } from "./room.js";

const API = "api/games";
const LOCAL_GAME_KEY = "square-one.game-id";
const LOCAL_NAMES_KEY = "square-one.local-names";
const PIECES = {
  WHITE: { KING: "♔", QUEEN: "♕", ROOK: "♖", BISHOP: "♗", KNIGHT: "♘", PAWN: "♙" },
  BLACK: { KING: "♚", QUEEN: "♛", ROOK: "♜", BISHOP: "♝", KNIGHT: "♞", PAWN: "♟" }
};
const PROMOTIONS = { q: "QUEEN", r: "ROOK", b: "BISHOP", n: "KNIGHT" };
const CAPTURE_ORDER = ["QUEEN", "ROOK", "BISHOP", "KNIGHT", "PAWN"];
const END_REASONS = {
  CHECKMATE: "Checkmate",
  RESIGNED: "Resignation",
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
  status: $("#game-status"),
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
const players = [
  { color: "WHITE", strip: $("#white-strip"), card: $("#white-card"), indicator: $("#white-state"), name: $("#white-name") },
  { color: "BLACK", strip: $("#black-strip"), card: $("#black-card"), indicator: $("#black-state"), name: $("#black-name") }
];

const state = {
  game: null, moves: [], legal: [],
  names: { WHITE: "", BLACK: "" },
  busy: false, error: false, flipped: false,
  selected: null, focus: null, destination: null, premove: null,
  reviewPly: null, reviewFrame: null,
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
  rejoinPrompt: false, messages: Promise.resolve()
} : null;
const compact = window.matchMedia("(max-width: 760px)");

class ApiError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function api(path = "", options = {}) {
  let response;
  try {
    response = await fetch(API + path, {
      ...options,
      headers: { Accept: "application/json", ...(options.body && { "Content-Type": "application/json" }) }
    });
  } catch {
    throw new ApiError(0, "Can't reach the chess server. Try again.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) throw new ApiError(response.status, data?.message || "The request could not be completed.");
  return data;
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
  return Boolean(state.game) && !state.busy && state.reviewPly === null && !terminal();
}

function canMove() {
  return turnAvailable() && (!room || (
    room.connection === "connected" && room.opponentConnected && room.color === state.game.activeColor
  ));
}

function canPremove() {
  return turnAvailable() && room?.connection === "connected" && room.opponentConnected &&
    room.color !== state.game.activeColor;
}

function canResign() {
  return Boolean(state.game) && !state.busy && !terminal() &&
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
  if (status === "CHECKMATE" || status === "RESIGNED") {
    const losing = status === "RESIGNED" ? room?.resignedColor || activeColor : activeColor;
    const title = colorName(otherColor(losing)) + " wins";
    return { title, reason: status === "RESIGNED" ? colorName(losing) + " resigned." : reason + "." };
  }
  return { title: "Draw", reason: reason + "." };
}

function roomNotice() {
  if (!room) return null;
  if (room.connection === "unavailable") return "Room unavailable";
  if (room.connection === "reconnecting") return "Reconnecting…";
  if (room.connection === "connecting") {
    if (room.creating) return "Creating room…";
    return room.rejoining ? "Rejoining room…" : "Joining room…";
  }
  if (!room.opponentJoined) return "Waiting for a friend";
  if (!room.opponentConnected) return "Opponent disconnected";
  return null;
}

function renderStatus() {
  const game = state.game;
  const notice = roomNotice();
  let label = notice || (state.error ? "Game unavailable" : "Loading game…");
  let status = notice || (state.error ? "Unavailable" : "Connecting");
  let tone = room?.connection === "unavailable" || state.error ? "unavailable" : "muted";
  if (game && terminal()) {
    const result = resultDetails();
    label = result.title + " · " + END_REASONS[game.status];
    status = "Game over";
    tone = result.title === "Draw" ? "draw" : "check";
  } else if (game && state.reviewPly !== null) {
    label = "Reviewing moves";
    status = "In review";
  } else if (game && !notice) {
    const check = game.status === "CHECK";
    const ownTurn = room?.color === game.activeColor;
    if (room) {
      label = ownTurn ? (check ? "Your move · In check" : "Your move") : (check ? "Opponent in check" : "Opponent to move");
    } else {
      label = colorName(game.activeColor) + (check ? " in check" : " to move");
    }
    status = check ? "Check" : "In progress";
    tone = check ? "check" : "active";
  }
  text(elements.turn, label);
  text(elements.status, status);
  elements.turn.className = "turn-pill " + tone;
  elements.status.className = "status-badge " + tone;
  $("#panel-status").hidden = terminal();
}

function renderBoard() {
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
  const board = document.createDocumentFragment();

  for (let displayRow = 0; displayRow < 8; displayRow++) {
    for (let displayCol = 0; displayCol < 8; displayCol++) {
      const row = state.flipped ? 7 - displayRow : displayRow;
      const col = state.flipped ? 7 - displayCol : displayCol;
      const square = squareAt(row, col);
      const piece = position.board[row][col];
      const checkedKing = check && piece?.type === "KING" && piece.color === position.activeColor;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "square " + ((row + col) % 2 === 0 ? "light" : "dark");
      button.dataset.square = square;
      button.tabIndex = (state.focus || orientationStart) === square ? 0 : -1;
      const description = piece ? colorName(piece.color) + " " + piece.type.toLowerCase() + " on " + square : "Empty square " + square;
      const checkLabel = checkedKing ? (position.status === "CHECKMATE" ? ", checkmated" : ", in check") : "";
      const target = targets.has(square);
      button.setAttribute("aria-label", description + checkLabel + (target ? ", legal destination" : ""));
      button.setAttribute("aria-disabled", String(!interactive));
      if (piece?.color === (interactive ? pickedColor() : null)) {
        button.setAttribute("aria-pressed", String(square === selection));
      }
      button.classList.toggle("selected", square === selection);
      button.classList.toggle("last-move", square === lastMove?.from || square === lastMove?.to);
      button.classList.toggle("in-check", checkedKing);
      button.classList.toggle("premove-square", square === state.premove?.from || square === state.premove?.to);
      if (target) addBoardElement(button, piece ? "move-ring" : "move-dot");
      if (piece) {
        addBoardElement(button, "chess-piece " + (piece.color === "WHITE" ? "white-piece" : "black-piece"), PIECES[piece.color][piece.type]);
      }
      if (displayRow === 7) addBoardElement(button, "coordinate file-coordinate", square[0]);
      if (displayCol === 7) addBoardElement(button, "coordinate rank-coordinate", square[1]);
      board.append(button);
    }
  }
  elements.board.replaceChildren(board);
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

function renderPlayers() {
  const position = viewPosition();
  const activeColor = state.reviewPly === null && !terminal() && !roomNotice() ? state.game?.activeColor : null;
  const checkColor = position && ["CHECK", "CHECKMATE"].includes(position.status) ? position.activeColor : null;
  for (const { color, strip, card, indicator } of players) {
    const name = state.names[color] || colorName(color);
    const role = room?.color ? (room.color === color ? "You" : "Opponent") : "";
    const seat = strip.querySelector(".player-role");
    const customName = name !== colorName(color);
    text(strip.querySelector(".player-name"), name);
    text(card.querySelector(".card-player-name"), name);
    text(seat, [role, customName && colorName(color)].filter(Boolean).join(" · "));
    seat.hidden = !role && !customName;
    text(card.querySelector(".card-player-sub"), [role, customName && colorName(color)].filter(Boolean).join(" · "));
    const active = color === activeColor;
    strip.classList.toggle("is-active", active);
    strip.classList.toggle("is-in-check", color === checkColor);
    card.classList.toggle("is-active", active);
    text(indicator, color === checkColor
      ? (position.status === "CHECKMATE" ? "Checkmated" : "In check")
      : (active ? (room?.color === color ? "Your turn" : "To move") : ""));
    renderCaptures(strip.querySelector(".captured-pieces"), position?.capturedPieces || [], color);
  }

  const top = players[state.flipped ? 0 : 1].strip;
  const bottom = players[state.flipped ? 1 : 0].strip;
  if (elements.board.previousElementSibling !== top) {
    elements.board.before(top);
    elements.board.after(bottom);
  }
}

function renderCaptures(tray, captures, color) {
  const victim = otherColor(color);
  const counts = new Map();
  for (const piece of captures) {
    if (piece.color === victim) counts.set(piece.type, (counts.get(piece.type) || 0) + 1);
  }
  tray.replaceChildren();
  tray.hidden = !counts.size;
  if (!counts.size) return;
  const descriptions = [];
  for (const type of CAPTURE_ORDER) {
    const count = counts.get(type);
    if (!count) continue;
    const group = document.createElement("span");
    group.className = "captured-group";
    group.setAttribute("aria-hidden", "true");
    group.textContent = PIECES[victim][type];
    if (count > 1) {
      const amount = document.createElement("small");
      amount.textContent = count;
      group.append(amount);
    }
    tray.append(group);
    descriptions.push(count + " " + colorName(victim).toLowerCase() + " " + type.toLowerCase() + (count > 1 ? "s" : ""));
  }
  tray.setAttribute("aria-label", "Captured by " + colorName(color) + ": " + descriptions.join(", "));
}

function renderHistory() {
  const key = (state.game?.gameId || "") + "/" + state.moves.length;
  if (state.historyKey !== key) {
    const follow = elements.history.scrollHeight - elements.history.scrollTop - elements.history.clientHeight < 48;
    const focused = elements.history.contains(document.activeElement) ? document.activeElement.dataset.ply : null;
    state.historyKey = key;
    elements.history.replaceChildren();
    const count = state.moves.length;
    text(elements.count, count + (count === 1 ? " move" : " moves"));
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
  if (box.hidden) return;
  $("#review-prev").disabled = ply === 0;
  $("#review-next").disabled = ply >= state.moves.length;
  const notation = state.game?.sanHistory?.[ply - 1];
  const label = ply === 0 ? "Starting position" : (notation || "Position " + ply) + " · " + ply + " of " + state.moves.length;
  text($("#review-position"), state.reviewFrame?.ply === ply ? label : "Loading position…");
}

function renderMovePreview() {
  const queued = state.premove;
  const { selected, destination } = state;
  let preview = "";
  if (queued) {
    preview = "Premove · " + queued.from + " → " + queued.to + (queued.promotion ? "=" + queued.promotion.toUpperCase() : "");
  } else if (selected) {
    preview = destination && destination !== selected ? selected + " → " + destination : selected + " selected";
  } else if (canPremove()) {
    preview = "Select a piece to queue a premove.";
  }
  text($("#move-preview"), preview);
  $("#cancel-premove").hidden = !queued;
}

function renderRoom() {
  if (!room) return;
  text($("#game-mode"), "Online chess");
  text($("#new-game-label"), "New room");
  $("#leave-room").hidden = false;
  $("#room-info").hidden = false;
  const seat = $("#seat-mode");
  seat.hidden = !room.color;
  text(seat, room.color ? "You play " + colorName(room.color).toLowerCase() : "");
  const connection = { connecting: "Connecting", connected: "Connected", reconnecting: "Reconnecting", unavailable: "Unavailable" };
  text($("#connection-state"), "Connection · " + connection[room.connection]);
  const presence = room.opponentConnected ? "Connected" : room.opponentJoined ? "Disconnected" : "Waiting to join";
  text($("#opponent-state"), "Opponent · " + presence);
  $("#saved-seat").hidden = !room.color || room.connection === "unavailable";
  const inviteVisible = room.connection === "connected" && !room.opponentJoined && !terminal();
  $("#room-invite").hidden = !inviteVisible;
  $("#copy-invite").hidden = !inviteVisible;
  $("#rejoin-prompt").hidden = !room.rejoinPrompt || room.connection !== "connected";
  $("#room-rejoin").hidden = !room.color;
  $("#name-panel").hidden = !room.color;
  elements.newGame.disabled = false;
}

function render() {
  renderStatus();
  renderRoom();
  renderPlayers();
  renderBoard();
  renderHistory();
  renderReview();
  renderMovePreview();
  elements.draw.disabled = !canMove() || !state.game.canClaimDraw;
  elements.resign.disabled = !canResign();
  elements.flip.disabled = !state.game || state.busy;
  elements.flip.setAttribute("aria-pressed", String(state.flipped));
  elements.newGame.disabled = !room && state.busy;
  $("#export").disabled = !state.game || state.busy;
  $("#show-result").hidden = !terminal();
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

async function animateConfirmedMove(move, previousGame, nextGame, generation) {
  const cleanup = [];
  const animations = [];
  const overlayPieces = [];
  let cleaned = false;

  const finish = (cancel = false) => {
    if (cleaned) return;
    cleaned = true;
    if (cancel) animations.forEach((animation) => animation.cancel());
    cleanup.forEach((restore) => restore());
    overlayPieces.forEach((piece) => piece.remove());
    if (state.cancelAnimation === cancelAnimation) state.cancelAnimation = null;
  };
  const cancelAnimation = () => finish(true);
  state.cancelAnimation = cancelAnimation;

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rookMove = castleRookMove(move, previousGame);
  const motions = [move, ...(rookMove ? [rookMove] : [])];
  const movingOrigins = new Set(motions.map((motion) => motion.from));
  const captures = capturedSquares(previousGame, nextGame, move, rookMove);
  const duration = 220;

  for (const motion of motions) {
    const sourceSquare = elements.board.querySelector(`[data-square="${motion.from}"]`);
    const targetSquare = elements.board.querySelector(`[data-square="${motion.to}"]`);
    const sourcePiece = sourceSquare?.querySelector(".chess-piece");
    if (!sourceSquare || !targetSquare || !sourcePiece) continue;
    if (reducedMotion) {
      if (typeof targetSquare.animate === "function") {
        animations.push(targetSquare.animate([{ filter: "brightness(1.15)" }, { filter: "brightness(1)" }], { duration: 65 }));
      }
      continue;
    }

    const pieceRect = sourcePiece.getBoundingClientRect();
    const sourceRect = sourceSquare.getBoundingClientRect();
    const targetRect = targetSquare.getBoundingClientRect();
    const width = pieceRect.width || sourceRect.width * 0.8;
    const height = pieceRect.height || sourceRect.height * 0.8;
    const startX = sourceRect.left + sourceRect.width / 2 - width / 2;
    const startY = sourceRect.top + sourceRect.height / 2 - height / 2;
    const endX = targetRect.left + targetRect.width / 2 - width / 2;
    const endY = targetRect.top + targetRect.height / 2 - height / 2;
    const animatedPiece = sourcePiece.cloneNode(true);
    animatedPiece.classList.add("piece-animation");
    animatedPiece.style.width = `${width}px`;
    animatedPiece.style.height = `${height}px`;
    animatedPiece.style.fontSize = getComputedStyle(sourcePiece).fontSize;
    animatedPiece.style.left = "0";
    animatedPiece.style.top = "0";
    animatedPiece.style.transform = `translate3d(${startX}px, ${startY}px, 0)`;
    document.body.append(animatedPiece);
    overlayPieces.push(animatedPiece);

    const oldVisibility = sourcePiece.style.visibility;
    sourcePiece.style.visibility = "hidden";
    cleanup.push(() => { sourcePiece.style.visibility = oldVisibility; });

    if (typeof animatedPiece.animate === "function") {
      animations.push(animatedPiece.animate([
        { transform: `translate3d(${startX}px, ${startY}px, 0)` },
        { transform: `translate3d(${endX}px, ${endY}px, 0)` }
      ], {
        duration,
        easing: "cubic-bezier(0.22, 0.72, 0.24, 1)",
        fill: "forwards"
      }));
    } else {
      animatedPiece.style.transform = `translate3d(${endX}px, ${endY}px, 0)`;
    }
  }

  for (const squareName of captures) {
    if (movingOrigins.has(squareName)) continue;
    const capturedPiece = elements.board
      .querySelector(`[data-square="${squareName}"]`)
      ?.querySelector(".chess-piece");
    if (!capturedPiece) continue;
    if (typeof capturedPiece.animate === "function") {
      animations.push(capturedPiece.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: reducedMotion ? 55 : 130,
        easing: "ease-out",
        fill: "forwards"
      }));
    } else {
      const oldVisibility = capturedPiece.style.visibility;
      capturedPiece.style.visibility = "hidden";
      cleanup.push(() => { capturedPiece.style.visibility = oldVisibility; });
    }
  }

  try {
    await Promise.all(animations.map((animation) => animation.finished.catch(() => undefined)));
    if (generation !== state.generation) finish(true);
    return { finish };
  } catch (error) {
    finish(true);
    throw error;
  }
}


function clearSelection() {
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

function renderResult() {
  if (!terminal()) return;
  const { title, reason } = resultDetails();
  text($("#result-title"), title);
  text($("#result-reason"), reason);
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
    if ($("#confirm-dialog").open) $("#confirm-dialog").close("cancel");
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
  playSound(["CHECK", "CHECKMATE"].includes(game.status), notation.includes("x"));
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
  showFeedback(message, terminal() || game.status === "CHECK" ? "notice" : "success", 5200);
}

async function applyGame(game, moves, legal, announce = false) {
  const previous = state.game;
  const generation = state.generation;
  const sameGame = previous?.gameId === game.gameId;
  const advanced = sameGame && game.moveCount === previous.moveCount + 1;
  if (advanced && state.reviewPly === null && moves.length) {
    state.busy = true;
    clearSelection();
    renderBoard();
    try {
      const animation = await animateConfirmedMove(moves.at(-1), previous, game, generation);
      animation.finish(generation !== state.generation);
    } catch {
      state.cancelAnimation?.();
    }
  }
  if (generation !== state.generation) return false;
  state.game = game;
  state.moves = moves;
  state.legal = legal;
  state.busy = Boolean(room?.pending);
  if (advanced && announce) announceMove(previous, game);
  if (!sameGame || terminal()) cancelPremove();
  render();
  return true;
}

async function loadLocal(fresh = false) {
  if (state.busy) return;
  if (fresh) clearGame();
  state.busy = true;
  showFeedback();
  render();
  try {
    let game;
    const saved = !fresh && sessionStorage.getItem(LOCAL_GAME_KEY);
    if (saved) {
      try {
        game = await api("/" + encodeURIComponent(saved));
      } catch (error) {
        if (error.status !== 404) throw error;
      }
    }
    game ||= await api("", { method: "POST" });
    sessionStorage.setItem(LOCAL_GAME_KEY, game.gameId);
    const path = "/" + encodeURIComponent(game.gameId);
    const [moves, legal] = await Promise.all([api(path + "/moves"), api(path + "/legal-moves")]);
    await applyGame(game, moves, legal);
  } catch (error) {
    state.error = true;
    state.busy = false;
    showFeedback(error.message, "error");
    render();
  }
}

async function mutateLocal(type, move) {
  const path = "/" + encodeURIComponent(state.game.gameId);
  const previous = state.game;
  state.busy = true;
  clearSelection();
  render();
  const target = type === "move" ? "/moves" : "/" + type;
  const options = { method: "POST", ...(move && { body: JSON.stringify(move) }) };
  try {
    const game = await api(path + target, options);
    if (type !== "move") {
      await applyGame(game, state.moves, []);
      const result = resultDetails();
      showFeedback(result.title + ". " + result.reason, "notice", 5200);
      return;
    }
    const [moves, legal] = await Promise.allSettled([api(path + "/moves"), api(path + "/legal-moves")]);
    await applyGame(game, moves.value || [...state.moves, move], legal.value || [], true);
    if (!legal.value) showFeedback("Move accepted. Reload to refresh the available moves.", "error");
  } catch (error) {
    state.busy = false;
    showFeedback(error.message, "error", 6500);
    if (state.game === previous && [0, 409].includes(error.status)) {
      try {
        const [game, moves, legal] = await Promise.all([api(path), api(path + "/moves"), api(path + "/legal-moves")]);
        await applyGame(game, moves, legal);
      } catch {
        render();
      }
    } else {
      render();
    }
  }
}

function seatKey() {
  return "square-one.room-token." + room.id;
}

function reminderKey() {
  return seatKey() + ".rejoin-reminder." + room.color;
}

function enterRoom() {
  if (!room.id || (room.rejoining && !room.token)) {
    room.connection = "unavailable";
    const safe = new URL(window.location.href);
    safe.hash = "";
    window.history.replaceState(null, "", safe);
    showFeedback("This room link is invalid. Check the link or return home.", "error");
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
    room.token = sessionStorage.getItem(seatKey()) || randomRoomId();
    sessionStorage.setItem(seatKey(), room.token);
  }
  room.transport = connectRoom(
    () => ({
      type: room.creating ? "create" : room.rejoining ? "resume" : "join",
      roomId: room.id,
      token: room.token
    }),
    (connection) => {
      room.epoch++;
      state.generation++;
      state.cancelAnimation?.();
      room.connection = connection;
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
    }
  );
}

async function receiveRoom(message, invite) {
  switch (message.type) {
    case "state":
      await syncRoom(message, invite);
      return;
    case "rematch":
      sessionStorage.setItem("square-one.room-token." + message.roomId, message.token);
      window.location.assign(roomUrl(message.roomId));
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
    if (room.rejoining) {
      window.history.replaceState(null, "", invite);
    } else if (["ROOM_FULL", "ROOM_NOT_FOUND"].includes(message.code)) {
      sessionStorage.removeItem(seatKey());
      if (sessionStorage.getItem(LAST_ROOM_KEY) === room.id) sessionStorage.removeItem(LAST_ROOM_KEY);
    }
  }
  room.pending = null;
  state.busy = false;
  render();
  showFeedback(message.message, "error", room.connection === "unavailable" ? 0 : 6500);
}

async function syncRoom(message, invite) {
  const first = room.color === null;
  const changed = message.revision !== room.revision;
  const wasTerminal = terminal();
  room.connection = "connected";
  room.color = message.color;
  room.opponentJoined = message.opponentJoined;
  room.opponentConnected = message.opponentConnected;
  room.resignedColor = message.resignedColor;
  room.offer = message.offer;
  text($("#show-result"), room.offer && room.offer !== room.color ? "Accept rematch?" : "Game result");
  room.revision = message.revision;
  if (room.pending?.revision !== room.revision) room.pending = null;
  if (first) {
    state.flipped = room.color === "BLACK";
    sessionStorage.setItem(seatKey(), room.token);
    if (room.creating || room.rejoining) window.history.replaceState(null, "", invite);
    room.creating = false;
    room.rejoining = false;
    sessionStorage.setItem(LAST_ROOM_KEY, room.id);
    $("#rejoin-link").value = roomUrl(room.id, room.token).href;
    room.rejoinPrompt = !sessionStorage.getItem(reminderKey());
    setupNameForm();
  }
  const names = { WHITE: message.whiteName || "", BLACK: message.blackName || "" };
  if (first || players.some(({ color }) => names[color] !== state.names[color])) {
    state.names = names;
    for (const { color, name } of players) name.value = names[color];
  }

  if (changed || !room.opponentConnected) {
    clearSelection();
    if (elements.promotion.open) elements.promotion.close();
  }
  if (!room.opponentConnected) cancelPremove();
  const sameMoveCount = state.game?.moveCount === message.game.moveCount;
  if (!await applyGame(message.game, message.history, message.legalMoves, changed && !first)) return;
  if (changed && sameMoveCount && !wasTerminal && terminal()) {
    const result = resultDetails();
    showFeedback(result.title + ". " + result.reason, "notice", 5200);
  }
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

function acceptReview(frame) {
  if (frame.ply !== state.reviewPly) return;
  state.reviewFrame = frame;
  render();
}

async function reviewPosition(ply, scroll = false) {
  if (!state.game || ply < 0 || ply > state.moves.length) return;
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

function activateSquare(square) {
  const premoving = canPremove();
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
  if (piece?.color === color) {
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
    showFeedback("That move is not legal from " + from + " to " + to + ".", "error", 4800);
    return;
  }
  const choose = (move) => {
    if (premoving && canPremove()) {
      state.premove = move;
      clearSelection();
      showFeedback("Premove queued. It will play if legal on your turn.", "notice", 3800);
      render();
    } else if (!premoving && canMove()) {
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
    addBoardElement(button, "promotion-piece", PIECES[color][piece]);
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

async function startNewGame() {
  if (state.busy && !room) return;
  cancelPremove();
  render();
  if (room) {
    if (room.color && !terminal() && !await confirmAction("Create a new room?",
      "This leaves the current room. Your private rejoin link can bring you back.", "Create room")) return;
    window.location.assign("play.html?online=new");
  } else {
    if (state.game && !terminal() && !await confirmAction("Start a new game?",
      "The current board will be replaced in this tab.", "Start game")) return;
    await loadLocal(true);
  }
}

async function leaveRoom(event) {
  if (!room?.color || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  const destination = event.currentTarget.href;
  cancelPremove();
  render();
  if (await confirmAction("Leave this room?", "Save your private rejoin link if you want to return later.", "Leave room")) {
    window.location.assign(destination);
  }
}

async function resign() {
  if (!canResign()) return;
  const side = room?.color || state.game.activeColor;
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

function dismissRejoinPrompt() {
  sessionStorage.setItem(reminderKey(), "seen");
  room.rejoinPrompt = false;
  renderRoom();
  const next = $("#copy-invite").hidden ? $("#room-rejoin summary") : $("#copy-invite");
  next.focus({ preventScroll: true });
}

function setupNameForm() {
  text($("#name-title"), room ? "Your display name" : "Player names");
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
elements.newGame.addEventListener("click", () => void startNewGame());
elements.resign.addEventListener("click", () => void resign());
elements.draw.addEventListener("click", () => {
  if (canMove() && state.game.canClaimDraw) {
    void confirmAction("Claim a draw?", "This ends the game with a draw.", "Claim draw")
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
$("#export").addEventListener("click", () => exportGame(state.game, state.names, room?.resignedColor));
$("#show-result").addEventListener("click", () => elements.result.showModal());
$("#play-again").addEventListener("click", () => {
  if (room) {
    room.transport?.send({ type: room.offer === room.color ? "cancel-rematch" : "rematch" });
    return;
  }
  elements.result.close();
  void startNewGame();
});
$("#review-result").addEventListener("click", () => {
  elements.result.close();
  $("#history-panel").open = true;
  void reviewPosition(0, true);
});
$("#review-prev").addEventListener("click", () => void reviewPosition(state.reviewPly - 1));
$("#review-next").addEventListener("click", () => void reviewPosition(state.reviewPly + 1));
$("#review-exit").addEventListener("click", () => {
  exitReview();
  (boardSquare(state.focus) || elements.board.querySelector(".square"))?.focus();
});
elements.history.addEventListener("click", (event) => {
  const move = event.target.closest("[data-ply]");
  if (move) void reviewPosition(Number(move.dataset.ply), true);
});
$("#review-position").tabIndex = -1;
function updateCompactHistory() {
  $("#history-panel").open = !compact.matches;
}
compact.addEventListener("change", updateCompactHistory);
updateCompactHistory();

if (room) {
  const invite = $("#invite-link");
  const inviteFeedback = $("#invite-feedback");
  const rejoin = $("#rejoin-link");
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
    void copyValue(rejoin.value, $("#rejoin-feedback"), "Private rejoin link copied.", () => selectInput(rejoin)));
  $("#copy-rejoin-once").addEventListener("click", async () => {
    const copied = await copyValue(rejoin.value, inviteFeedback, "Private rejoin link copied.", () => {
      $("#room-rejoin").open = true;
      selectInput(rejoin);
    });
    if (copied) dismissRejoinPrompt();
  });
  $("#dismiss-rejoin").addEventListener("click", dismissRejoinPrompt);
  window.addEventListener("pagehide", () => {
    room.epoch++;
    room.transport?.disconnect();
    room.transport = null;
  });
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && room.connection !== "unavailable") enterRoom();
  });
  enterRoom();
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
  void loadLocal();
}
