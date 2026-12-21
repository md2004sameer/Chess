import "./board-ui.js";
import { invalidateSession, watchSession, secureFetch, session } from "./session.js";

const $ = selector => document.querySelector(selector);
const params = new URLSearchParams(location.search);
const user = params.get("user");
let own = params.has("me");
let profile;
let page = 0;
let query = "";

async function api(path, method = "GET", body) {
  const multipart = body instanceof FormData;
  const response = await secureFetch("api/v1/users" + path, {
    method, body: multipart ? body : JSON.stringify(body),
    headers: body && !multipart ? { "Content-Type": "application/json" } : {}
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.message || (response.status === 413 ? "Choose a file up to 2 MB." : "Please try again."));
  return data;
}

function notice(message, failed = false) {
  $("#notice").textContent = message;
  $("#notice").classList.toggle("danger", failed);
  if (message) $("#notice").scrollIntoView({ block: "nearest" });
}

function portrait(container, player) {
  container.textContent = player.displayName.slice(0, 1).toUpperCase();
  if (player.avatarUrl) {
    const img = new Image();
    img.alt = "";
    img.src = player.avatarUrl;
    container.replaceChildren(img);
  }
}

function render(data) {
  profile = data;
  $("#profile").hidden = false;
  portrait($("#portrait"), data);
  $("#display").textContent = data.displayName;
  $("#handle").textContent = "@" + data.username + (data.privateProfile ? " · Private" : "");
  $("#about").textContent = data.bio;
  $("#place").textContent = [data.location, "Joined " + new Date(data.createdAt).toLocaleDateString()].filter(Boolean).join(" · ");
  $("#links").replaceChildren(...data.links.map(url => {
    const link = document.createElement("a");
    link.href = link.textContent = url;
    link.rel = "noreferrer nofollow";
    link.target = "_blank";
    return link;
  }));
  $("#followers").textContent = data.followersCount + (data.followersCount === 1 ? " follower" : " followers");
  $("#following").textContent = data.followingCount + " following";
  $("#follow").textContent = data.following ? "Unfollow" : "Follow";
  if (!own) return;
  $("#settings").hidden = false;
  $("#email").textContent = data.email || "Add an email to enable password recovery.";
  const fields = $("#details-form").elements;
  for (const key of ["displayName", "bio", "location"]) fields[key].value = data[key];
  fields.links.value = data.links.join("\n");
  fields.privateProfile.checked = data.privateProfile;
}

async function list(index) {
  const data = await api("?size=10&page=" + index + "&q=" + encodeURIComponent(query));
  page = index;
  $("#directory").hidden = false;
  $("#players").replaceChildren(...data.items.map(player => {
    const link = document.createElement("a");
    link.href = "profile.html?user=" + encodeURIComponent(player.username);
    link.className = "identity-row";
    const photo = document.createElement("span");
    photo.className = "portrait";
    portrait(photo, player);
    const name = document.createElement("strong");
    name.textContent = player.displayName;
    const handle = document.createElement("p");
    handle.textContent = "@" + player.username;
    link.append(photo, name, handle);
    return link;
  }));
  $("#count").textContent = data.total ? data.total + (data.total === 1 ? " player" : " players") : "No players found.";
  $("nav").hidden = data.total <= data.size;
  $("#page").textContent = (page + 1) + " of " + Math.ceil(data.total / data.size);
  $("#previous").disabled = !page;
  $("#next").disabled = (page + 1) * data.size >= data.total;
}

function action(selector, run) {
  const node = $(selector);
  const form = node.matches("form");
  const button = form ? node.querySelector("button") : node;
  node.addEventListener(form ? "submit" : "click", async event => {
    event.preventDefault();
    if (button.disabled) return;
    button.disabled = true;
    notice("");
    try {
      const data = form && new FormData(node);
      await run(form && Object.fromEntries(data), data);
    } catch (error) {
      notice(error.message, true);
    } finally {
      if (!node.matches("#previous, #next") || $("#notice").classList.contains("danger")) button.disabled = false;
    }
  });
}
action("#search", ({ q }) => { query = q.trim(); return list(0); });
action("#previous", () => list(page - 1));
action("#next", () => list(page + 1));
action("#follow", async () => {
  await api("/" + profile.username + "/follow", profile.following ? "DELETE" : "POST");
  render(await api("/" + profile.username));
});
action("#avatar-form", async (_, data) => {
  if (data.get("avatar").size > 2097152) throw new Error("Choose a file up to 2 MB.");
  const updated = await api("/me/avatar", "PATCH", data);
  portrait($("#portrait"), updated);
  $("#avatar-form").reset();
  notice("Avatar updated.");
});
action("#details-form", async values => {
  values.links = values.links.split("\n").map(link => link.trim()).filter(Boolean);
  values.privateProfile = Boolean(values.privateProfile);
  render(await api("/me", "PUT", values));
  notice("Profile saved.");
});
action("#email-form", async values => {
  await api("/me/email", "PATCH", values);
  $("#email-form").reset();
  notice("Check your new email for a verification link. Confirming it will sign you out.");
});
action("#password-form", async values => {
  await api("/me/password", "PATCH", values);
  invalidateSession();
  location.replace("./#signin");
});
action("#delete-form", async values => {
  await api("/me", "DELETE", values);
  invalidateSession();
  location.replace("./");
});

async function load() {
  const { username } = await session(true);
  if (username) {
    $("#account").textContent = "My profile";
    $("#account").href = "profile.html?me";
  }
  own = params.has("me") || Boolean(user && username === user);
  if (own && !username) return location.replace("./#signin");
  if (!own && !user) return list(0);
  render(await api(own ? "/me" : "/" + encodeURIComponent(user)));
  $("#follow").hidden = own || !username;
  $("#history-link").hidden = !own;
  const base = "/" + encodeURIComponent(profile.username);
  const stats = await api(base + "/stats");
  $("#record").textContent = stats.totalGames + " completed · " + stats.wins + " wins · " + stats.losses + " losses · " + stats.draws + " draws";
  if (username && !own) {
    const h = await api(base + "/head-to-head");
    $("#versus").textContent = h.totalGames ? "Your record against this player · " + h.wins + "W / " + h.losses + "L / " + h.draws + "D" : "";
  }
}
window.addEventListener("pageshow", event => {
  if (event.persisted) location.reload();
  else load().catch(error => notice(error.message, true));
});

watchSession(() => location.replace("./"));
