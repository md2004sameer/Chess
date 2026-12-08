import { LAST_ROOM_KEY, parseRoomLink, roomUrl } from "./room.js";

const form = document.querySelector("#room-invite");
const input = document.querySelector("#room-input");
const error = document.querySelector("#join-error");
const resume = document.querySelector("#resume-room");

function showResumeLink() {
  const lastRoom = sessionStorage.getItem(LAST_ROOM_KEY);
  resume.hidden = !lastRoom;
  if (lastRoom) resume.href = roomUrl(lastRoom);
}

window.addEventListener("pageshow", showResumeLink);
showResumeLink();

form.addEventListener("submit", (event) => {
  event.preventDefault();
  const link = parseRoomLink(input.value);
  if (!link) {
    error.textContent = "Enter a Square One invite link, rejoin link, or room ID.";
    input.setAttribute("aria-invalid", "true");
    input.focus();
    return;
  }
  window.location.assign(link);
});

input.addEventListener("input", () => {
  error.textContent = "";
  input.removeAttribute("aria-invalid");
});
