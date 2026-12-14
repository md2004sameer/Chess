const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const LAST_ROOM_KEY = "square-one.last-room";

export function normalizeRoomId(value) {
  return UUID_PATTERN.test(value) ? value.toLowerCase() : null;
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

export function parseRoomLink(value) {
  const input = value.trim();
  const code = input.toUpperCase().replace(/[ -]/g, "");
  if (code.length === 10 && [...code].every(char => alphabet.includes(char))) {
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

export function connectRoom(handshake, onStatus, onMessage) {
  const endpoint = new URL("ws/chess", import.meta.url);
  endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
  let socket;
  let stopped = false;
  let retries = 0;
  let retryTimer;

  function open() {
    const connection = new WebSocket(endpoint);
    socket = connection;
    let lastMessage = Date.now();
    const joinTimeout = setTimeout(() => connection.close(), 12000);
    const heartbeat = setInterval(() => {
      if (connection.readyState !== WebSocket.OPEN) return;
      if (Date.now() - lastMessage > 45000) connection.close();
      else connection.send('{"type":"ping"}');
    }, 15000);

    connection.addEventListener("open", () => connection.send(JSON.stringify(handshake())));
    connection.addEventListener("message", (event) => {
      if (stopped) return;
      const message = JSON.parse(event.data);
      lastMessage = Date.now();
      if (message.type === "state") {
        clearTimeout(joinTimeout);
        retries = 0;
      }
      if (message.type !== "pong") onMessage(message);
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
