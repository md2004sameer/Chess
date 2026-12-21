import { tab } from "./storage.js";
import { onReturn, onSync } from "./sync.js";
import { invalidateSession, watchSession, secureFetch, session } from "./session.js";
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
const email = $("#email");
const note = $("#account-note");
const labels = { login: "Sign in", signup: "Create account", forgot: "Send reset link",
  resend: "Resend verification", verify: "Verify email", reset: "Reset password" };
let mode = "login";
let google = false;
let linkToken = null;

function showForm(next, message = "") {
  mode = next;
  error.textContent = "";
  const identity = mode === "login" || mode === "signup";
  const signup = mode === "signup";
  const signedIn = player && mode === "login";
  for (const [input, visible] of [[username, identity], [password, identity || mode === "reset"],
    [email, signup || mode === "forgot" || mode === "resend"]]) {
    input.disabled = input.hidden = $('label[for="' + input.id + '"]').hidden = !visible;
  }
  username.maxLength = signup ? 24 : 254;
  $('label[for="username"]').textContent = signup ? "Username" : "Username or email";
  $('label[for="password"]').textContent = mode === "reset" ? "New password" : "Password";
  password.value = "";
  password.autocomplete = mode === "login" ? "current-password" : "new-password";
  password.minLength = mode === "login" ? 1 : 6;
  $("#account-hint").hidden = !signup;
  $("#forgot").hidden = mode !== "login";
  $("#resend").hidden = mode !== "login";
  $("#google-login").hidden = !identity || !google;
  form.hidden = Boolean(signedIn);
  logout.hidden = $("#my-history").hidden = $("#my-profile").hidden = !signedIn;
  submit.textContent = labels[mode];
  $("#account-title").textContent = signedIn ? player : labels[mode];
  note.textContent = message || (signedIn ? "View your profile, edit your details or manage your account."
    : mode === "signup" ? "We’ll send a verification link to your email."
    : mode === "reset" ? "Choose a new password of at least 6 characters."
    : mode === "verify" ? "Confirm this email for your Square One account."
    : identity ? "Resume your games on another device, or keep playing as a guest."
    : "Enter the email address on your account.");
  toggle.textContent = mode === "login" ? "Create account" : "Back to sign in";
}

async function post(path, body, browser = false) {
  const response = await secureFetch((browser ? "api/auth/" : "api/v1/auth/") + path, {
    method: "POST", body: browser ? body : JSON.stringify(body),
    headers: browser ? {} : { "Content-Type": "application/json" }, signal: AbortSignal.timeout(20000)
  });
  if (!response.ok) {
    const data = await response.json().catch(() => null);
    error.textContent = data?.message || "Please try again.";
    return false;
  }
  return true;
}

let refreshId = 0;
async function restoreBoard(path, key, account, request) {
  const response = await fetch("api/" + path + "/recent", { signal: AbortSignal.timeout(8000) });
  if (!response.ok) return;
  const game = await response.json().catch(() => null);
  if (player !== account || request !== refreshId) return;
  if (!game) {
    // Preserve guest games during sign-in. Only discard a server-confirmed stale account card.
    if (tab.json(key + ".summary")?.account === account) {
      tab.removeItem(key);
      tab.removeItem(key + ".summary");
    }
    return;
  }
  game.account = account;
  game.color = game.color[0] + game.color.slice(1).toLowerCase();
  tab.setItem(key, game.id);
  tab.setItem(key + ".summary", JSON.stringify(game));
}

export function setupAccount(refreshLinks) {
  async function refresh() {
    const request = ++refreshId;
    const { username: account, google: enabled } = await session(true);
    if (request !== refreshId) return;
    google = enabled;
    const name = $("#host-name");
    if (!name.value || name.value === player) name.value = account || "";
    player = account;
    button.textContent = player || "Sign in";
    if (dialog.open && mode === "login") showForm("login");
    refreshLinks();
    updateCards();
  }

  async function changeAccount(event) {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = toggle.disabled = logout.disabled = button.disabled = true;
    error.textContent = "";
    try {
      if (mode === "verify" || mode === "reset") {
        const verify = mode === "verify";
        if (!await post(verify ? "verify-email" : "reset-password", { token: linkToken, newPassword: password.value })) return;
        linkToken = null;
        invalidateSession();
        await refresh();
        showForm("login", verify ? "Email verified. You can sign in now." : "Password updated. Sign in again.");
        return;
      }
      if (player) {
        if (!await post("logout", undefined, true)) return;
      } else if (mode === "forgot" || mode === "resend") {
        const path = mode === "forgot" ? "forgot-password" : "resend-verification";
        if (await post(path, { email: email.value })) showForm("login", "If eligible, you’ll receive an email with a link.");
        return;
      } else {
        const credentials = { username: username.value.trim(), password: password.value };
        if (mode === "signup") {
          if (await post("signup", { ...credentials, email: email.value })) {
            showForm("login", "Check your email and verify your address before signing in.");
          }
          return;
        }
        if (!await post("login", new URLSearchParams(credentials), true)) return;
      }
      invalidateSession(Boolean(player));
      await refresh();
      dialog.close();
    } catch {
      error.textContent = "Couldn’t reach the server. Try again.";
    } finally {
      submit.disabled = toggle.disabled = logout.disabled = button.disabled = false;
    }
  }

  button.addEventListener("click", () => {
    showForm("login");
    dialog.showModal();
    (player ? $("#my-profile") : username).focus();
  });
  dialog.addEventListener("close", () => { form.reset(); linkToken = null; });
  toggle.addEventListener("click", () => {
    showForm(mode === "login" ? "signup" : "login");
    (mode === "signup" ? email : username).focus();
  });
  for (const action of ["forgot", "resend"]) {
    $("#" + action).addEventListener("click", () => {
      if (username.value.includes("@")) email.value = username.value;
      showForm(action);
      email.focus();
    });
  }
  form.addEventListener("submit", changeAccount);
  logout.addEventListener("click", changeAccount);
  async function enter() {
    const params = new URLSearchParams(location.hash.slice(1));
    const incoming = ["verify", "reset", "signin", "google-error"].find(key => params.has(key));
    if (incoming) {
      linkToken = params.get(incoming);
      history.replaceState(null, "", location.pathname);
    }
    try { await refresh(); } catch { /* Guest boards remain available. */ }
    if (incoming) {
      showForm(incoming === "verify" || incoming === "reset" ? incoming : "login");
      if (incoming === "google-error") error.textContent = "Google sign-in failed. If you already have an account, use its password.";
      if (!dialog.open) dialog.showModal();
    }
  }
  function updateCards() {
    if (!player) return;
    const request = ++refreshId;
    Promise.allSettled([
      restoreBoard("games", LOCAL_GAME_KEY, player, request),
      restoreBoard("computer", COMPUTER_GAME_KEY, player, request)
    ]).then(() => { if (request === refreshId) refreshLinks(); });
  }
  onReturn(updateCards);
  onSync(event => { if (event.kind === "board") updateCards(); });
  watchSession(() => {
    dialog.close();
    refreshLinks();
    void refresh().catch(() => {});
  });
  window.addEventListener("hashchange", enter);
  window.addEventListener("pageshow", enter);
}
