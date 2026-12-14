import { LAST_ROOM_KEY, parseRoomLink, roomCode, roomUrl } from "./room.js";

const form = document.querySelector("#room-invite");
const input = document.querySelector("#room-input");
const error = document.querySelector("#join-error");
const code = document.querySelector("#join-code");
const resume = document.querySelector("#resume-room");

function showResumeLink() {
  const lastRoom = sessionStorage.getItem(LAST_ROOM_KEY);
  resume.hidden = !lastRoom;
  if (lastRoom) resume.href = roomUrl(lastRoom);
}

window.addEventListener("pageshow", showResumeLink);
showResumeLink();

function validate(required = false) {
  const link = parseRoomLink(input.value);
  const invalid = !link && (required || input.value.trim().length > 0);
  const message = invalid ? "Enter a Square One invite link, rejoin link, or room code." : "";
  if (error.textContent !== message) error.textContent = message;
  if (invalid) {
    input.setAttribute("aria-invalid", "true");
  } else {
    input.removeAttribute("aria-invalid");
  }
  code.hidden = !link;
  if (link) {
    const detail = code.querySelector("code");
    const value = roomCode(link.searchParams.get("room"));
    if (detail.textContent !== value) detail.textContent = value;
  }
  return link;
}

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const link = validate(true);
  if (link) window.location.assign(link);
  else input.focus();
});

input.addEventListener("input", () => validate());
