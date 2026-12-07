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

export function parseRoomLink(value) {
  const input = value.trim();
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
