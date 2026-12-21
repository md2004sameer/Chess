// Only send invalidations. The server supplies the actual identity and position.
const name = "square-one.sync." + new URL(".", import.meta.url).pathname;
const listeners = new Set();
let channel;
try { channel = new BroadcastChannel(name); } catch { /* Use storage events below. */ }

function receive(message) {
  if (message?.kind !== "session" && message?.kind !== "board") return;
  for (const listener of listeners) listener(message);
}
if (channel) channel.onmessage = event => receive(event.data);
else window.addEventListener("storage", event => {
  if (event.key !== name || !event.newValue) return;
  try { receive(JSON.parse(event.newValue)); } catch { /* Ignore invalid messages. */ }
});

export function publish(message) {
  if (channel) channel.postMessage(message);
  else {
    try {
      localStorage.setItem(name, JSON.stringify(message));
      localStorage.removeItem(name);
    } catch { /* Focus also triggers a server refresh. */ }
  }
}

export function onSync(listener) { listeners.add(listener); }

export function onReturn(callback) {
  let timer;
  function schedule() {
    clearTimeout(timer);
    if (!document.hidden) timer = setTimeout(callback, 80);
  }
  window.addEventListener("focus", schedule);
  document.addEventListener("visibilitychange", schedule);
  window.addEventListener("pageshow", event => { if (event.persisted) schedule(); });
}
