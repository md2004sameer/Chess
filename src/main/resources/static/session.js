import { tab, clearPlayerData } from "./storage.js";
import { publish, onSync, onReturn } from "./sync.js";

const accountKey = "square-one.account";
let generation = 0;
let current = tab.getItem(accountKey);

function remember(username) {
  const previous = current;
  current = username || null;
  if (previous && previous !== current) clearPlayerData();
  if (current) tab.setItem(accountKey, current);
  else tab.removeItem(accountKey);
}

// Reload private views on a change of identity, including revocation on another device.
export function watchSession(onChange) {
  const refresh = force => {
    const before = current;
    session(true).then(data => {
      if (force || before !== data.username) onChange(data.username);
    }).catch(() => { if (force) onChange(null); });
  };
  onSync(event => {
    if (event.kind !== "session") return;
    pendingSession = null;
    if (event.logout) {
      clearPlayerData();
      current = null;
    }
    refresh(true);
  });
  onReturn(() => refresh(false));
}

export function invalidateSession(logout = true) {
  generation++;
  pendingSession = null;
  csrf = null;
  if (logout) {
    clearPlayerData();
    current = null;
  }
  publish({ kind: "session", logout });
}

let csrf;
export function sendOnLeave(url, data) {
  if (!csrf) return;
  return fetch(url, { method: "POST", keepalive: true, mode: "same-origin",
    headers: { "Content-Type": "application/json", "X-CSRF-TOKEN": csrf },
    body: JSON.stringify(data) }).catch(() => {});
}

// Always obtain a fresh masked token after sign-in, sign-out or session expiry.
let pendingSession;

export function session(refresh = false) {
  if (refresh || !pendingSession) {
    const request = ++generation;
    pendingSession = fetch("api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(10000) })
      .then(response => {
        if (!response.ok) throw new Error("Session unavailable");
        return response.json();
      }).then(data => {
        if (generation !== request) {
          if (pendingSession) return pendingSession;
          throw new Error("Session changed");
        }
        csrf = data.csrfToken;
        remember(data.username);
        return data;
      }).catch(error => {
        if (generation === request) pendingSession = null;
        throw error;
      });
  }
  return pendingSession;
}

export async function secureFetch(url, options = {}) {
  if (!options.method || options.method === "GET") return fetch(url, options);
  const headers = new Headers(options.headers);
  const send = async refresh => {
    headers.set("X-CSRF-TOKEN", (await session(refresh)).csrfToken);
    return fetch(url, { ...options, headers, mode: "same-origin" });
  };
  const response = await send(false);
  // Retry only a rejection from the CSRF filter, before the action could have run.
  if (response.status === 403 && (await response.clone().json().catch(() => null))?.code === "CSRF_INVALID") {
    return send(true);
  }
  return response;
}
