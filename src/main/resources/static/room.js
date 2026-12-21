import { tab } from "./storage.js";
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const COMPUTER_GAME_KEY = "square-one.computer";
export const LOCAL_GAME_KEY = "square-one.game-id";
export const LAST_ROOM_KEY = "square-one.last-room";

export function normalizeRoomId(value) {
  return UUID_PATTERN.test(value) ? value.toLowerCase() : null;
}

export function rememberGame(game, color, finished, level) {
  const key = level ? COMPUTER_GAME_KEY : color ? LAST_ROOM_KEY : LOCAL_GAME_KEY;
  const side = color || game.activeColor;
  const summary = {
    account: tab.getItem("square-one.account"), id: game.gameId, moves: game.moveCount, finished, level, board: game.board, activity: game.activity,
    color: side[0] + side.slice(1).toLowerCase()
  };
  tab.setItem(key, game.gameId);
  tab.setItem(key + ".summary", JSON.stringify(summary));
}

export function roomUrl(roomId, rejoinToken = null) {
  const url = new URL("play.html", import.meta.url);
  url.searchParams.set("room", roomId);
  if (rejoinToken) url.hash = new URLSearchParams({ rejoin: rejoinToken });
  return url;
}

// Ten base32 characters encode a random 50-bit invite. Seat tokens stay full UUIDs.
const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
const codePrefix = "53514f4e-4500-4000-";

function codeId(bits) {
  const hex = bits.toString(16).padStart(13, "0");
  return codePrefix + "800" + hex.slice(0, 1) + "-" + hex.slice(1);
}

export function newInviteId() {
  const bytes = crypto.getRandomValues(new Uint32Array(2));
  return codeId((BigInt(bytes[0] & 0x3ffff) << 32n) | BigInt(bytes[1]));
}

export function roomCode(id) {
  if (!id.startsWith(codePrefix + "800") || !/[0-3]/.test(id[22])) return id;
  let bits = BigInt("0x" + id[22] + id.slice(24));
  let code = "";
  for (let i = 0; i < 10; i++, bits >>= 5n) code = alphabet[Number(bits & 31n)] + code;
  return code.slice(0, 5) + "-" + code.slice(5);
}

function inviteCharacters(value) {
  const code = value.trim().toUpperCase().replace(/[ -]/g, "");
  return code.length <= 10 && [...code].every(char => alphabet.includes(char)) ? code : "";
}

export function formatRoomInput(value) {
  // A manually typed UUID becomes unambiguous at its first separator.
  if (/^[a-f0-9]{5}-[a-f0-9]{3}-$/i.test(value)) return value.replace("-", "");
  if (/^[a-f0-9]{8}-/i.test(value)) return value;
  const code = inviteCharacters(value);
  return code.length > 5 ? code.slice(0, 5) + "-" + code.slice(5) : value;
}

export function parseRoomLink(value) {
  const input = value.trim();
  const code = inviteCharacters(input);
  if (code.length === 10) {
    return roomUrl(codeId([...code].reduce((n, char) => n * 32n + BigInt(alphabet.indexOf(char)), 0n)));
  }
  const roomId = normalizeRoomId(input);
  if (roomId) return roomUrl(roomId);
  try {
    const invite = new URL(input, window.location.href);
    const target = roomUrl("");
    if (invite.origin !== target.origin || invite.pathname !== target.pathname) return null;
    const id = normalizeRoomId(invite.searchParams.get("room"));
    const fragment = new URLSearchParams(invite.hash.slice(1));
    const token = normalizeRoomId(fragment.get("rejoin"));
    if (!id || (fragment.has("rejoin") && !token)) return null;
    return roomUrl(id, token);
  } catch {
    return null;
  }
}

export function randomRoomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join("-");
}

export function connectRoom(handshake, onStatus, onMessage, onQuality) {
  const endpoint = new URL("ws/chess", import.meta.url);
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  let socket;
  let stopped = false;
  let retries = 0;
  let retryTimer;
  let offset;
  let bestRtt;
  let sampleAt;
  let requestTime = () => {};

  function open() {
    const connection = new WebSocket(endpoint);
    offset = undefined;
    bestRtt = Infinity;
    sampleAt = 0;
    socket = connection;
    let lastMessage = Date.now();
    const joinTimeout = setTimeout(() => connection.close(), 12000);
    let sentAt;
    let quality = 0;
    function ping() {
      if (connection.readyState !== WebSocket.OPEN || sentAt !== undefined) return;
      sentAt = performance.now();
      connection.send(JSON.stringify({ type: "ping", quality }));
    }
    requestTime = ping;
    const heartbeat = setInterval(() => {
      if (connection.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastMessage > 45000) connection.close();
      else ping();
    }, 15000);

    connection.addEventListener("open", () => connection.send(JSON.stringify(handshake())));
    connection.addEventListener("message", (event) => {
      if (stopped) return;
      const message = JSON.parse(event.data);
      lastMessage = Date.now();
      if (message.type === "state") {
        clearTimeout(joinTimeout);
        retries = 0;
        if (!quality) ping();
      }
      if (message.type === "pong") {
        if (sentAt === undefined) return;
        const received = performance.now();
        const elapsed = received - sentAt;
        sentAt = undefined;
        // Approximate the server's wall clock on our monotonic timeline. Prefer
        // low-latency samples, and replace old samples after wake or network changes.
        if (Number.isFinite(message.serverTime) && (elapsed <= bestRtt || received - sampleAt >= 30000)) {
          offset = message.serverTime + elapsed / 2 - received;
          bestRtt = elapsed;
          sampleAt = received;
        }
        const first = quality === 0;
        quality = elapsed < 150 ? 3 : elapsed < 450 ? 2 : 1;
        onQuality(quality, message.quality);
        if (first) ping();
      } else onMessage(message);
    });
    connection.addEventListener("close", () => {
      clearTimeout(joinTimeout);
      clearInterval(heartbeat);
      if (stopped) return;
      onStatus("reconnecting");
      retryTimer = setTimeout(open, Math.min(800 * 2 ** retries, 8000));
      retries += 1;
    });
  }

  onStatus("connecting");
  open();

  return {
    elapsed(startedAt, fallback) {
      const now = performance.now();
      return offset === undefined ? now - fallback : Math.max(0, now + offset - startedAt);
    },
    resync() {
      bestRtt = Infinity;
      requestTime();
    },
    send(command) {
      if (socket.readyState !== WebSocket.OPEN) return false;
      socket.send(JSON.stringify(command));
      return true;
    },
    disconnect() {
      stopped = true;
      clearTimeout(retryTimer);
      socket.close();
    }
  };
}
