import { secureFetch, session } from "./session.js";
import { COMPUTER_GAME_KEY, LOCAL_GAME_KEY } from "./room.js";

const $ = selector => document.querySelector(selector);
const button = $("#account");
const dialog = $("#account-dialog");
const form = $("#account-form");
const submit = $("#account-submit");
const toggle = $("#account-switch");
const logout = $("#sign-out");
const password = $("#password");
const username = $("#username");
const error = $("#account-error");
let player = null;
let registering = false;

function showForm(create) {
  registering = create;
  error.textContent = "";
  password.value = "";
  password.autocomplete = create ? "new-password" : "current-password";
  password.minLength = create ? 15 : 1;
  $("#account-hint").hidden = !create;
  form.hidden = Boolean(player);
  logout.hidden = !player;
  submit.textContent = create ? "Create account" : "Sign in";
  $("#account-title").textContent = player || submit.textContent;
  $("#account-note").textContent = player
    ? "Your latest local and computer games are available while the server is running, for up to 24 hours of inactivity."
    : "Pick up your latest games on another device. You can always play as a guest.";
  toggle.textContent = create ? "Sign in instead" : "Create account";
}

async function post(path, body, headers) {
  const response = await secureFetch("api/auth/" + path, {
    method: "POST", body, headers, signal: AbortSignal.timeout(15000)
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    error.textContent = data?.message || "Please try again.";
    return false;
  }
  return true;
}

async function restoreBoard(path, key, account) {
  const response = await fetch("api/" + path + "/recent", { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return;
  const game = await response.json().catch(() => null);
  if (!game || player !== account) return;
  game.color = game.color[0] + game.color.slice(1).toLowerCase();
  sessionStorage.setItem(key, game.id);
  sessionStorage.setItem(key + ".summary", JSON.stringify(game));
}

export function setupAccount(refreshLinks) {
  async function refresh() {
    const { username: account } = await session(true);
    const name = $("#host-name");
    if (!name.value || name.value === player) name.value = account || "";
    player = account;
    button.textContent = player || "Sign in";
    if (dialog.open) showForm(false);
    try {
      const previous = sessionStorage.getItem("square-one.account");
      if (previous && previous !== player) {
        for (const key of [LOCAL_GAME_KEY, COMPUTER_GAME_KEY, "square-one.local-names"]) {
          sessionStorage.removeItem(key);
          sessionStorage.removeItem(key + ".summary");
        }
        refreshLinks();
      }
      if (player) {
        sessionStorage.setItem("square-one.account", player);
        Promise.allSettled([
          restoreBoard("games", LOCAL_GAME_KEY, player),
          restoreBoard("computer", COMPUTER_GAME_KEY, player)
        ]).then(refreshLinks);
      } else {
        sessionStorage.removeItem("square-one.account");
      }
    } catch { /* Account access also works without tab storage. */ }
  }

  async function changeAccount(event) {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = toggle.disabled = logout.disabled = button.disabled = true;
    error.textContent = "";
    try {
      if (player) {
        if (!await post("logout")) return;
      } else {
        const credentials = { username: username.value.trim(), password: password.value };
        if (registering) {
          if (!await post("register", JSON.stringify(credentials), { "Content-Type": "application/json" })) return;
          showForm(false);
        }
        if (!await post("login", new URLSearchParams(credentials))) return;
      }
      await refresh();
      dialog.close();
    } catch {
      error.textContent = "Couldn’t reach the server. Try again.";
    } finally {
      submit.disabled = toggle.disabled = logout.disabled = button.disabled = false;
    }
  }

  button.addEventListener("click", () => {
    showForm(false);
    dialog.showModal();
    (player ? logout : username).focus();
  });
  dialog.addEventListener("close", () => form.reset());
  toggle.addEventListener("click", () => { showForm(!registering); username.focus(); });
  form.addEventListener("submit", changeAccount);
  logout.addEventListener("click", changeAccount);
  window.addEventListener("pageshow", () => refresh().catch(() => {}));
}
