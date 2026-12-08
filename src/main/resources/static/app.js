import { connectRoom, LAST_ROOM_KEY, normalizeRoomId, randomRoomId, roomUrl } from "./room.js";

(() => {
  "use strict";

  const API = "api/games";
  const STORAGE_KEY = "square-one.game-id";
  const TERMINAL_STATUSES = new Set([
    "CHECKMATE",
    "RESIGNED",
    "STALEMATE",
    "DRAW_FIFTY_MOVE",
    "DRAW_THREEFOLD_REPETITION",
    "DRAW_INSUFFICIENT_MATERIAL",
    "DRAW_SEVENTY_FIVE_MOVE",
    "DRAW_FIVEFOLD_REPETITION"
  ]);
  const PIECES = {
    WHITE: { KING: "♔", QUEEN: "♕", ROOK: "♖", BISHOP: "♗", KNIGHT: "♘", PAWN: "♙" },
    BLACK: { KING: "♚", QUEEN: "♛", ROOK: "♜", BISHOP: "♝", KNIGHT: "♞", PAWN: "♟" }
  };
  const PROMOTION_LABELS = { q: "Queen", r: "Rook", b: "Bishop", n: "Knight" };
  const CAPTURE_ORDER = ["QUEEN", "ROOK", "BISHOP", "KNIGHT", "PAWN"];

  const elements = {
    appLayout: document.querySelector(".app-layout"),
    board: document.querySelector("#board"),
    mode: document.querySelector("#game-mode"),
    sidebarNote: document.querySelector("#sidebar-note"),
    invite: document.querySelector("#room-invite"),
    inviteLink: document.querySelector("#invite-link"),
    copyInvite: document.querySelector("#copy-invite"),
    inviteFeedback: document.querySelector("#invite-feedback"),
    rejoin: document.querySelector("#room-rejoin"),
    rejoinLink: document.querySelector("#rejoin-link"),
    copyRejoin: document.querySelector("#copy-rejoin"),
    rejoinFeedback: document.querySelector("#rejoin-feedback"),
    feedback: document.querySelector("#feedback"),
    turnPill: document.querySelector("#turn-pill"),
    gameStatus: document.querySelector("#game-status"),
    whiteState: document.querySelector("#white-state"),
    blackState: document.querySelector("#black-state"),
    whiteTurn: document.querySelector("#white-turn"),
    blackTurn: document.querySelector("#black-turn"),
    whiteStrip: document.querySelector("#white-strip"),
    blackStrip: document.querySelector("#black-strip"),
    whiteCard: document.querySelector("#white-card"),
    blackCard: document.querySelector("#black-card"),
    history: document.querySelector("#move-history"),
    moveCount: document.querySelector("#move-count"),
    claimDraw: document.querySelector("#claim-draw"),
    resign: document.querySelector("#resign"),
    newGame: document.querySelector("#new-game"),
    flipBoard: document.querySelector("#flip-board"),
    promotionDialog: document.querySelector("#promotion-dialog"),
    promotionOptions: document.querySelector("#promotion-options")
  };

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
  id: creating && !query.has("room") ? randomRoomId() : normalizeRoomId(query.get("room")),
  creating, rejoining, token: normalizeRoomId(fragment.get("rejoin")),
  connection: "connecting", color: null,
  opponentJoined: false, opponentConnected: false, resignedColor: null,
  transport: null, revision: null, pending: null, epoch: 0,
  rejoinPrompt: false, messages: Promise.resolve()
} : null;
const compact = window.matchMedia("(max-width: 760px)");

  const params = new URLSearchParams(window.location.search);
  const fragment = new URLSearchParams(window.location.hash.slice(1));
  const rejoiningRoom = fragment.has("rejoin");
  const creatingRoom = params.get("online") === "new" && !rejoiningRoom;
  const room = params.has("room") || creatingRoom || rejoiningRoom ? {
    id: params.has("room") ? normalizeRoomId(params.get("room")) : randomRoomId(),
    creating: creatingRoom,
    rejoining: rejoiningRoom,
    token: normalizeRoomId(fragment.get("rejoin")),
    connection: "connecting",
    transport: null,
    color: null,
    opponentJoined: false,
    opponentConnected: false,
    resignedColor: null,
    revision: null,
    pendingRevision: null
  } : null;

  class ApiError extends Error {
    constructor(status, code, message) {
      super(message);
      this.status = status;
      this.code = code;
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

  async function apiRequest(path, options = {}) {
    let response;
    try {
      response = await fetch(path, {
        ...options,
        headers: {
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
          ...options.headers
        },
        signal: options.signal || state.controller?.signal
      });
    } catch (error) {
      if (error.name === "AbortError") throw error;
      throw new ApiError(0, "NETWORK_ERROR", "Can't reach the chess server. Check that it is running and try again.");
    }

    let payload;
    try {
      payload = await response.json();
    } catch {
      throw new ApiError(response.status, "INVALID_RESPONSE", "The server returned a response the game could not understand.");
    }
    if (!response.ok) {
      throw new ApiError(
        response.status,
        typeof payload?.code === "string" ? payload.code : "REQUEST_FAILED",
        typeof payload?.message === "string" ? payload.message : "The request could not be completed."
      );
    }
    return payload;
  }

  function errorMessage(error) {
    if (!(error instanceof ApiError)) return "Something went wrong while updating the game. Please try again.";
    if (error.status === 400) return "That request was invalid. Please select a valid move.";
    if (error.status === 404) return "This game is no longer available. Start a new game to continue.";
    if (error.status === 409) return "The game state changed or the game has ended. The board has been refreshed.";
    if (error.status === 422) return "That move is not legal in the current position.";
    return error.message;
  }

  function showFeedback(message = "", kind = "") {
    elements.feedback.textContent = message;
    elements.feedback.className = `feedback${kind ? ` ${kind}` : ""}`;
  }

  function isTerminal() {
    return state.game && TERMINAL_STATUSES.has(state.game.status);
  }

  function canMove() {
    return Boolean(state.game) && !state.busy && !isTerminal() &&
      (!room || (room.connection === "connected" && room.opponentConnected && state.game.activeColor === room.color));
  }

  function canResign() {
    return Boolean(state.game) && !state.busy && !isTerminal() &&
      (!room || (room.connection === "connected" && room.opponentJoined));
  }

  function colorName(color) {
    return color === "WHITE" ? "White" : "Black";
  }

  function fileOf(square) {
    return square.charCodeAt(0) - 97;
  }

  function rankOf(square) {
    return Number(square[1]);
  }

  function squareAt(row, col) {
    return `${String.fromCharCode(97 + col)}${8 - row}`;
  }

  function pieceAt(square) {
    if (!state.game) return null;
    const row = 8 - rankOf(square);
    const col = fileOf(square);
    return state.game.board[row][col];
  }

  function pieceAtSnapshot(game, square) {
    return game.board[8 - rankOf(square)][fileOf(square)];
  }

  function statusLabel(status) {
    const labels = {
      ACTIVE: "In progress",
      CHECK: "Check",
      CHECKMATE: "Checkmate",
      RESIGNED: "Resignation",
      STALEMATE: "Stalemate",
      DRAW_FIFTY_MOVE: "Draw · 50-move rule",
      DRAW_THREEFOLD_REPETITION: "Draw · repetition",
      DRAW_INSUFFICIENT_MATERIAL: "Draw · insufficient material",
      DRAW_SEVENTY_FIVE_MOVE: "Draw · 75-move rule",
      DRAW_FIVEFOLD_REPETITION: "Draw · repetition"
    };
    return labels[status] || "Game status";
  }

  function statusTone(status) {
    if (status === "CHECK") return "check";
    if (status === "CHECKMATE") return "checkmate";
    if (status === "RESIGNED") return "resigned";
    if (status === "STALEMATE") return "stalemate";
    if (status?.startsWith("DRAW_")) return "draw";
    return "active";
  }

  function renderBoard() {
    if (!state.game) return;
    const focusedSquare = elements.board.contains(document.activeElement) ? document.activeElement.dataset.square : null;
    const moveEnabled = canMove();
    const legalByDestination = new Map();
    if (state.selectedSquare) {
      for (const move of state.legalMoves) {
        if (move.from !== state.selectedSquare) continue;
        const variations = legalByDestination.get(move.to) || [];
        variations.push(move);
        legalByDestination.set(move.to, variations);
      }
    }

    const latestMove = state.history.at(-1);
    const checkSquare = state.game.status === "CHECK" || state.game.status === "CHECKMATE"
      ? findKingSquare(state.game.activeColor)
      : null;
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
      for (let displayCol = 0; displayCol < 8; displayCol += 1) {
        const col = state.flipped ? 7 - displayCol : displayCol;
        const square = squareAt(row, col);
        const piece = pieceAt(square);
        const button = document.createElement("button");
        button.type = "button";
        button.className = `square ${(row + col) % 2 === 0 ? "light" : "dark"}`;
        button.dataset.square = square;
        const check = square === checkSquare ? (state.game.status === "CHECKMATE" ? ", checkmated" : ", in check") : "";
        button.setAttribute("aria-label", describeSquare(square, piece) + check);
        button.setAttribute("aria-selected", String(square === state.selectedSquare));
        button.tabIndex = (focusedSquare || state.selectedSquare || (state.flipped ? "h1" : "a8")) === square ? 0 : -1;
        button.disabled = !moveEnabled;
        if (square === state.selectedSquare) button.classList.add("selected");
        if (latestMove?.from === square) button.classList.add("last-from");
        if (latestMove?.to === square) button.classList.add("last-to");
        if (checkSquare === square) button.classList.add("in-check");

        const options = legalByDestination.get(square);
        if (options) {
          const marker = document.createElement("span");
          marker.className = piece ? "move-ring" : "move-dot";
          marker.setAttribute("aria-hidden", "true");
          button.append(marker);
        }
        if (piece) {
          const glyph = document.createElement("span");
          glyph.className = `chess-piece ${piece.color === "WHITE" ? "white-piece" : "black-piece"}`;
          glyph.textContent = PIECES[piece.color]?.[piece.type] || piece.symbol;
          glyph.setAttribute("aria-hidden", "true");
          button.append(glyph);
        }
        if ((!state.flipped && row === 7) || (state.flipped && row === 0)) {
          const coordinate = document.createElement("span");
          coordinate.className = "coordinate";
          coordinate.textContent = String.fromCharCode(97 + col);
          coordinate.setAttribute("aria-hidden", "true");
          button.append(coordinate);
        }
        if ((!state.flipped && col === 0) || (state.flipped && col === 7)) {
          const coordinate = document.createElement("span");
          coordinate.className = "coordinate";
          coordinate.style.left = "auto";
          coordinate.style.right = "4px";
          coordinate.style.top = "3px";
          coordinate.style.bottom = "auto";
          coordinate.textContent = String(8 - row);
          coordinate.setAttribute("aria-hidden", "true");
          button.append(coordinate);
        }

        button.addEventListener("click", () => handleSquareClick(square));
        button.addEventListener("keydown", handleBoardKeydown);
        elements.board.append(button);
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
    if (moveEnabled && focusedSquare) {
      elements.board.querySelector(`[data-square="${focusedSquare}"]`)?.focus({ preventScroll: true });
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

  function renderPanel() {
    if (!state.game) return;
    const { activeColor, status, moveCount } = state.game;
    const ended = isTerminal();
    elements.appLayout.classList.toggle("game-active", !ended);
    const losingColor = room?.resignedColor || activeColor;
    const side = colorName(activeColor);
    const winner = losingColor === "WHITE" ? "Black" : "White";
    const myTurn = room?.color === activeColor;
    const turnMessage = status === "CHECKMATE"
      ? `${winner} wins · Checkmate`
      : status === "RESIGNED"
        ? `${colorName(losingColor)} resigned · ${winner} wins`
        : status === "STALEMATE"
          ? "Draw · Stalemate"
          : status.startsWith("DRAW_")
            ? statusLabel(status)
            : room
              ? myTurn
                ? (status === "CHECK" ? "Your move · In check" : "Your move")
                : (status === "CHECK" ? "Opponent in check" : "Opponent to move")
              : (status === "CHECK" ? `${side} in check` : `${side} to move`);
    const notice = ended ? null : roomNotice();
    const tone = notice?.tone || statusTone(status);
    elements.turnPill.textContent = notice?.message || turnMessage;
    elements.turnPill.className = `turn-pill ${tone}`;
    elements.gameStatus.textContent = notice?.label || statusLabel(status);
    elements.gameStatus.className = `status-badge ${tone}`;
    const showingTurn = !ended && !notice;
    elements.whiteTurn.classList.toggle("active", showingTurn && activeColor === "WHITE");
    elements.blackTurn.classList.toggle("active", showingTurn && activeColor === "BLACK");
    elements.whiteTurn.setAttribute("aria-label", showingTurn && activeColor === "WHITE" ? "White to move" : "Not to move");
    elements.blackTurn.setAttribute("aria-label", showingTurn && activeColor === "BLACK" ? "Black to move" : "Not to move");
    renderPlayer("WHITE", showingTurn && activeColor === "WHITE", elements.whiteStrip, elements.whiteCard, elements.whiteState);
    renderPlayer("BLACK", showingTurn && activeColor === "BLACK", elements.blackStrip, elements.blackCard, elements.blackState);
    elements.moveCount.textContent = `${moveCount} ${moveCount === 1 ? "move" : "moves"}`;
    elements.claimDraw.disabled = !canMove() || !state.game.canClaimDraw;
    elements.resign.disabled = !canResign();
    elements.newGame.disabled = state.busy && !room;
    elements.flipBoard.disabled = state.busy;
    renderHistory();
  }

  function renderPlayer(color, active, strip, card, indicator) {
    const inCheck = state.game.activeColor === color && ["CHECK", "CHECKMATE"].includes(state.game.status);
    strip.classList.toggle("is-active", active);
    strip.classList.toggle("is-in-check", inCheck);
    card.classList.toggle("is-active", active);
    if (inCheck) {
      indicator.textContent = isTerminal() ? "Checkmated" : "In check";
    } else {
      indicator.textContent = active ? (room?.color === color ? "Your turn" : "To move") : "";
    }

    const captured = strip.querySelector(".captured-pieces");
    captured.replaceChildren();
    const victim = color === "WHITE" ? "BLACK" : "WHITE";
    const counts = new Map();
    for (const piece of state.game.capturedPieces || []) {
      if (piece.color === victim) counts.set(piece.type, (counts.get(piece.type) || 0) + 1);
    }
    captured.hidden = !counts.size;
    if (!counts.size) return;

    const label = [];
    for (const type of CAPTURE_ORDER) {
      const quantity = counts.get(type);
      if (!quantity) continue;
      const group = document.createElement("span");
      group.className = "captured-group";
      group.setAttribute("aria-hidden", "true");
      group.textContent = PIECES[victim][type];
      if (quantity > 1) {
        const count = document.createElement("small");
        count.textContent = quantity;
        group.append(count);
      }
      captured.append(group);
      label.push(`${quantity} ${colorName(victim).toLowerCase()} ${type.toLowerCase()}${quantity > 1 ? "s" : ""}`);
    }
    captured.setAttribute("aria-label", `Captured by ${colorName(color)}: ${label.join(", ")}`);
  }

  function renderHistory() {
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

  function render() {
    if (room) renderRoom();
    const top = state.flipped ? elements.whiteStrip : elements.blackStrip;
    const bottom = state.flipped ? elements.blackStrip : elements.whiteStrip;
    if (elements.board.previousElementSibling !== top) {
      elements.board.before(top);
      elements.board.after(bottom);
      top.classList.remove("player-bottom");
      bottom.classList.add("player-bottom");
    }
    elements.flipBoard.setAttribute("aria-pressed", String(state.flipped));

    if (!state.game) {
      const notice = roomNotice();
      elements.appLayout.classList.remove("game-active");
      const tone = notice?.tone || (state.busy ? "loading" : "unavailable");
      elements.board.setAttribute("aria-busy", String(tone === "loading"));
      elements.turnPill.textContent = notice?.message || (state.busy ? "Loading game…" : "Game unavailable");
      elements.turnPill.className = `turn-pill ${tone}`;
      elements.gameStatus.textContent = notice?.label || (state.busy ? "Connecting" : "Unavailable");
      elements.gameStatus.className = `status-badge ${tone}`;
      elements.claimDraw.disabled = true;
      elements.resign.disabled = true;
      elements.newGame.disabled = state.busy && !room;
      elements.flipBoard.disabled = true;
      return;
    }
    renderBoard();
    renderPanel();
  }

  async function fetchGameData(gameId) {
    const [game, legalMoves, history] = await Promise.all([
      apiRequest(`${API}/${encodeURIComponent(gameId)}`),
      apiRequest(`${API}/${encodeURIComponent(gameId)}/legal-moves`),
      apiRequest(`${API}/${encodeURIComponent(gameId)}/moves`)
    ]);
    return { game, legalMoves, history };
  }

  async function refreshGameData(generation = state.generation) {
    const data = await fetchGameData(state.game.gameId);
    if (generation !== state.generation) return;
    state.game = data.game;
    state.legalMoves = data.legalMoves;
    state.history = data.history;
    state.sanHistory = data.game.sanHistory || [];
    if (state.selectedSquare && !data.legalMoves.some((move) => move.from === state.selectedSquare)) {
      state.selectedSquare = null;
    }
    render();
  }

  function beginGeneration() {
    state.cancelAnimation?.();
    state.controller?.abort();
    state.controller = new AbortController();
    state.generation += 1;
    return state.generation;
  }

  function lockExistingBoard(locked) {
    elements.board.setAttribute("aria-busy", String(locked));
    for (const square of elements.board.querySelectorAll(".square")) {
      square.disabled = locked || !canMove();
    }
  }

  function clearBoardSelection() {
    state.selectedSquare = null;
    for (const square of elements.board.querySelectorAll(".square.selected")) {
      square.classList.remove("selected");
      square.setAttribute("aria-selected", "false");
    }
    elements.board.querySelectorAll(".move-dot, .move-ring").forEach((marker) => marker.remove());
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

    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      return { finish };
    }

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
          duration: 130,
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

  function roomNotice() {
    if (!room) return null;
    if (room.connection === "unavailable") {
      return { message: "Room unavailable", label: "Unavailable", tone: "unavailable" };
    }
    if (room.connection === "reconnecting") {
      return { message: "Reconnecting…", label: "Reconnecting", tone: "loading" };
    }
    if (room.connection === "connecting") {
      const message = room.creating ? "Creating room…" : room.rejoining ? "Rejoining room…" : "Joining room…";
      return { message, label: "Connecting", tone: "loading" };
    }
    if (!room.opponentJoined) {
      return { message: "Waiting for a friend", label: "Waiting", tone: "loading" };
    }
    if (!room.opponentConnected) {
      return { message: "Opponent disconnected", label: "Paused", tone: "unavailable" };
    }
    return null;
  }

  function renderRoom() {
    elements.mode.textContent = room.color ? `ONLINE · YOU PLAY ${room.color}` : "ONLINE GAME";
    elements.sidebarNote.textContent = "Private online room";
    elements.newGame.textContent = "New room";
    elements.invite.hidden = room.connection !== "connected" || room.opponentJoined;
    elements.rejoin.hidden = !room.color;
    for (const [color, strip, card] of [
      ["WHITE", elements.whiteStrip, elements.whiteCard],
      ["BLACK", elements.blackStrip, elements.blackCard]
    ]) {
      const yours = color === room.color;
      const name = colorName(color) + (yours ? " (you)" : "");
      strip.querySelector(".player-name").textContent = name;
      card.querySelector(".card-player-name").textContent = name;
      card.querySelector(".card-player-sub").textContent = yours
        ? (room.connection === "connected" ? "Connected" : "Reconnecting")
        : room.opponentConnected ? "Connected" : room.opponentJoined ? "Disconnected" : "Waiting to join";
      const symbol = PIECES[color].KING;
      strip.querySelector(".player-avatar").textContent = symbol;
      card.querySelector(".player-avatar").textContent = symbol;
    }
  }

  function openRoom() {
    if (!room.id || (room.rejoining && (!params.has("room") || !room.token))) {
      room.connection = "unavailable";
      if (room.rejoining) {
        const safeUrl = new URL(window.location.href);
        safeUrl.hash = "";
        window.history.replaceState(null, "", safeUrl);
      }
      render();
      showFeedback("This room link is invalid. Check the link or return to the lobby.", "error");
      return;
    }
    const invite = roomUrl(room.id);
    elements.inviteLink.value = invite.href;
    if (room.creating) {
      const pendingUrl = new URL(invite);
      pendingUrl.searchParams.set("online", "new");
      window.history.replaceState(null, "", pendingUrl);
    }
    const tokenKey = `square-one.room-token.${room.id}`;
    if (!room.rejoining) {
      room.token = sessionStorage.getItem(tokenKey) || randomRoomId();
      sessionStorage.setItem(tokenKey, room.token);
    }
    room.transport = connectRoom(
      () => ({
        type: room.creating ? "create" : room.rejoining ? "resume" : "join",
        roomId: room.id,
        token: room.token
      }),
      (connection) => {
        beginGeneration();
        room.connection = connection;
        room.pendingRevision = null;
        state.busy = false;
        state.selectedSquare = null;
        closePromotion();
        showFeedback("");
        render();
      },
      (message) => {
        if (message.type === "state") {
          void syncRoom(message, invite, tokenKey);
          return;
        }
        if (message.type !== "error") return;
        if (room.connection !== "connected") {
          room.transport.disconnect();
          room.transport = null;
          room.connection = "unavailable";
          if (room.rejoining) {
            window.history.replaceState(null, "", invite);
          } else if (message.code === "ROOM_FULL" || message.code === "ROOM_NOT_FOUND") {
            if (sessionStorage.getItem(LAST_ROOM_KEY) === room.id) sessionStorage.removeItem(LAST_ROOM_KEY);
            sessionStorage.removeItem(tokenKey);
          }
        }
        room.pendingRevision = null;
        state.busy = false;
        render();
        showFeedback(message.message, "error");
      }
    );
  }

  function closePromotion() {
    if (elements.promotionDialog.open) elements.promotionDialog.close();
  }

  async function syncRoom(message, invite, tokenKey) {
    const generation = beginGeneration();
    const previousGame = state.game;
    const firstConnection = room.color === null;
    const positionChanged = room.revision !== message.revision;
    room.connection = "connected";
    room.color = message.color;
    room.opponentJoined = message.opponentJoined;
    room.opponentConnected = message.opponentConnected;
    room.resignedColor = message.resignedColor;
    room.revision = message.revision;
    if (room.pendingRevision !== message.revision) room.pendingRevision = null;
    if (firstConnection) {
      state.flipped = room.color === "BLACK";
      sessionStorage.setItem(tokenKey, room.token);
      if (room.creating || room.rejoining) window.history.replaceState(null, "", invite);
      room.creating = false;
      room.rejoining = false;
      sessionStorage.setItem(LAST_ROOM_KEY, room.id);
      elements.rejoinLink.value = roomUrl(room.id, room.token).href;
    }
    if (positionChanged || !room.opponentConnected) {
      state.selectedSquare = null;
      closePromotion();
    }
    if (previousGame && message.game.moveCount === previousGame.moveCount + 1) {
      state.busy = true;
      clearBoardSelection();
      lockExistingBoard(true);
      try {
        const animation = await animateConfirmedMove(message.history.at(-1), previousGame, message.game, generation);
        animation.finish(generation !== state.generation);
      } catch {
        if (generation === state.generation) state.cancelAnimation?.();
      }
      if (generation !== state.generation) return;
    }
    state.game = message.game;
    state.history = message.history;
    state.legalMoves = message.legalMoves;
    state.sanHistory = message.game.sanHistory || [];
    state.busy = room.pendingRevision !== null;
    if (!state.busy) showFeedback("");
    render();
  }

  function sendOnline(type, move = {}) {
    if (!room.transport?.send({ ...move, type, revision: room.revision })) return;
    room.pendingRevision = room.revision;
    state.busy = true;
    clearBoardSelection();
    lockExistingBoard(true);
    renderPanel();
    showFeedback({ move: "Sending move…", draw: "Claiming draw…", resign: "Resigning…" }[type]);
  }

  async function copyRoomLink(input, feedback, message) {
    try {
      await navigator.clipboard.writeText(input.value);
      feedback.textContent = message;
    } catch {
      input.focus();
      input.select();
      feedback.textContent = "Copy the selected link.";
    }
  }

  async function initialize() {
    const generation = beginGeneration();
    state.busy = true;
    renderBusy();
    const savedId = sessionStorage.getItem(STORAGE_KEY);
    try {
      if (savedId) {
        try {
          const savedGame = await apiRequest(`${API}/${encodeURIComponent(savedId)}`);
          if (generation !== state.generation) return;
          state.game = savedGame;
        } catch (error) {
          if (generation !== state.generation) return;
          if (!(error instanceof ApiError) || error.status !== 404) throw error;
          sessionStorage.removeItem(STORAGE_KEY);
        }
      }
      if (!state.game) {
        state.game = await apiRequest(API, { method: "POST" });
        if (generation !== state.generation) return;
        sessionStorage.setItem(STORAGE_KEY, state.game.gameId);
      }
      await refreshGameData(generation);
      showFeedback("");
    } catch (error) {
      if (error.name !== "AbortError") showFeedback(errorMessage(error), "error");
    } finally {
      if (generation === state.generation) {
        state.busy = false;
        render();
      }
    }
  }

  function renderBusy() {
    elements.appLayout.classList.remove("game-active");
    elements.board.setAttribute("aria-busy", "true");
    elements.turnPill.textContent = "Loading game…";
    elements.turnPill.className = "turn-pill loading";
    elements.newGame.disabled = true;
    elements.flipBoard.disabled = true;
  }

  function handleBoardKeydown(event) {
    const moves = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
    const delta = moves[event.key];
    if (!delta) return;
    event.preventDefault();
    const current = event.currentTarget.dataset.square;
    let row = 8 - rankOf(current);
    let col = fileOf(current);
    if (state.flipped) { row = 7 - row; col = 7 - col; }
    const nextRow = row + delta[0];
    const nextCol = col + delta[1];
    if (nextRow < 0 || nextRow > 7 || nextCol < 0 || nextCol > 7) return;
    const nextSquare = state.flipped
      ? squareAt(7 - nextRow, 7 - nextCol)
      : squareAt(nextRow, nextCol);
    elements.board.querySelector(`[data-square="${nextSquare}"]`)?.focus();
  }

  async function handleSquareClick(square) {
    if (!canMove()) return;
    if (state.selectedSquare) {
      if (square === state.selectedSquare) {
        state.selectedSquare = null;
        render();
        return;
      }
      const candidates = state.legalMoves.filter((move) => move.from === state.selectedSquare && move.to === square);
      if (candidates.length) {
        if (candidates.some((move) => move.promotion)) {
          openPromotionDialog(candidates);
        } else {
          await submitMove(candidates[0]);
        }
        return;
      }
    }

    const piece = pieceAt(square);
    if (piece?.color === state.game.activeColor && state.legalMoves.some((move) => move.from === square)) {
      state.selectedSquare = square;
    } else {
      state.selectedSquare = null;
    }
    render();
  }

  function openPromotionDialog(candidates) {
    elements.promotionOptions.replaceChildren();
    for (const move of candidates) {
      if (!move.promotion) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "promotion-option";
      button.setAttribute("aria-label", PROMOTION_LABELS[move.promotion] || `Promote to ${move.promotion}`);
      const piece = document.createElement("span");
      piece.textContent = PIECES[state.game.activeColor]?.[({ q: "QUEEN", r: "ROOK", b: "BISHOP", n: "KNIGHT" })[move.promotion]] || move.promotion.toUpperCase();
      piece.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.textContent = PROMOTION_LABELS[move.promotion] || move.promotion.toUpperCase();
      button.append(piece, label);
      button.addEventListener("click", () => {
        elements.promotionDialog.close();
        void submitMove(move);
      });
      elements.promotionOptions.append(button);
    }
    elements.promotionDialog.showModal();
    elements.promotionOptions.querySelector("button")?.focus();
  }

  async function submitMove(move) {
    if (!canMove()) return;
    if (room) {
      sendOnline("move", move);
      return;
    }
    const generation = beginGeneration();
    const previousGame = state.game;
    state.busy = true;
    clearBoardSelection();
    lockExistingBoard(true);
    elements.newGame.disabled = true;
    elements.flipBoard.disabled = true;
    showFeedback("Sending move…");
    try {
      const confirmedGame = await apiRequest(`${API}/${encodeURIComponent(previousGame.gameId)}/moves`, {
        method: "POST",
        body: JSON.stringify({ from: move.from, to: move.to, promotion: move.promotion || null })
      });
      if (generation !== state.generation) return;

      const extraDataPromise = Promise.all([
        apiRequest(`${API}/${encodeURIComponent(confirmedGame.gameId)}`),
        apiRequest(`${API}/${encodeURIComponent(confirmedGame.gameId)}/legal-moves`),
        apiRequest(`${API}/${encodeURIComponent(confirmedGame.gameId)}/moves`)
      ]).then(([game, legalMoves, history]) => ({ game, legalMoves, history }))
        .then((data) => ({ data }), (error) => ({ error }));
      const animation = await animateConfirmedMove(move, previousGame, confirmedGame, generation);
      const extraData = await extraDataPromise;
      if (generation !== state.generation) {
        animation.finish(true);
        return;
      }

      state.game = extraData.data?.game || confirmedGame;
      state.legalMoves = extraData.data?.legalMoves || [];
      state.history = extraData.data?.history || [...state.history, move];
      state.sanHistory = state.game.sanHistory || state.sanHistory;
      animation.finish();
      render();
    }
  }
}

  async function startNewGame() {
    if (room) {
      if (room.opponentJoined && !isTerminal() && !window.confirm("Leave this room and create a new one?")) return;
      window.location.assign("play.html?online=new");
      return;
    }
    if (state.busy) return;
    if (state.game?.moveCount > 0 && !window.confirm("Start a new game? You won't be able to return to this game from this tab.")) return;
    const generation = beginGeneration();
    state.busy = true;
    state.game = null;
    state.legalMoves = [];
    state.history = [];
    state.sanHistory = [];
    state.selectedSquare = null;
    showFeedback("Starting a new game…");
    renderBusy();
    try {
      const game = await apiRequest(API, { method: "POST" });
      if (generation !== state.generation) return;
      state.game = game;
      state.sanHistory = game.sanHistory || [];
      sessionStorage.setItem(STORAGE_KEY, game.gameId);
      await refreshGameData(generation);
      showFeedback("");
    } catch (error) {
      if (error.name !== "AbortError") showFeedback(errorMessage(error), "error");
    } finally {
      if (generation === state.generation) {
        state.busy = false;
        render();
      }
    }
  }

  async function endGame(action) {
    if (action === "draw" && (!canMove() || !state.game.canClaimDraw)) return;
    if (action === "resign" && !canResign()) return;
    if (action === "resign" &&
        !window.confirm(`${colorName(room?.color || state.game.activeColor)} resigns. End this game?`)) return;
    if (room) {
      sendOnline(action);
      return;
    }

    const generation = beginGeneration();
    state.busy = true;
    state.selectedSquare = null;
    lockExistingBoard(true);
    elements.claimDraw.disabled = true;
    elements.resign.disabled = true;
    elements.newGame.disabled = true;
    elements.flipBoard.disabled = true;
    showFeedback(action === "draw" ? "Claiming draw…" : "Resigning…");
    try {
      const game = await apiRequest(`${API}/${encodeURIComponent(state.game.gameId)}/${action}`, {
        method: "POST"
      });
      if (generation !== state.generation) return;
      state.game = game;
      state.sanHistory = game.sanHistory || state.sanHistory;
      state.legalMoves = [];
      render();
      const side = game.activeColor === "WHITE" ? "White" : "Black";
      const opponent = game.activeColor === "WHITE" ? "Black" : "White";
      showFeedback(action === "draw" ? statusLabel(game.status) : `${side} resigned — ${opponent} wins`, "success");
    } catch (error) {
      if (generation !== state.generation) return;
      if (error.name !== "AbortError") {
        const message = action === "draw" && error instanceof ApiError && error.status === 422
          ? "A draw cannot be claimed under the fifty-move or threefold-repetition rules."
          : errorMessage(error);
        showFeedback(message, "error");
      }
    } finally {
      if (generation === state.generation) {
        state.busy = false;
        lockExistingBoard(false);
        render();
      }
    }
  }

  elements.newGame.addEventListener("click", () => void startNewGame());
  elements.claimDraw.addEventListener("click", () => void endGame("draw"));
  elements.resign.addEventListener("click", () => void endGame("resign"));
  elements.flipBoard.addEventListener("click", () => {
    state.flipped = !state.flipped;
    render();
    return;
  }
  const invite = roomUrl(room.id);
  $("#invite-link").value = invite.href;
  text($("#room-code"), room.id);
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

  if (room) {
    elements.copyInvite.addEventListener("click", () =>
      void copyRoomLink(elements.inviteLink, elements.inviteFeedback, "Invite link copied."));
    elements.copyRejoin.addEventListener("click", () =>
      void copyRoomLink(elements.rejoinLink, elements.rejoinFeedback, "Private rejoin link copied."));
    window.addEventListener("pagehide", () => {
      room.transport?.disconnect();
      room.transport = null;
    });
    window.addEventListener("pageshow", (event) => {
      if (event.persisted && room.connection !== "unavailable") openRoom();
    });
    openRoom();
  } else {
    void initialize();
  }
})();
