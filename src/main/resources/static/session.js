// Always obtain a fresh masked token after sign-in, sign-out or session expiry.
let pendingSession;

export function session(refresh = false) {
  if (refresh || !pendingSession) {
    pendingSession = fetch("api/auth/session", { cache: "no-store", signal: AbortSignal.timeout(10000) })
      .then(response => {
        if (!response.ok) throw new Error("Session unavailable");
        return response.json();
      }).catch(error => {
        pendingSession = null;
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
