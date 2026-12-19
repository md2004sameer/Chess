// Leave taps and keyboard activation to the normal square click handler. Capture
// on the board (which survives square redraws) only after a real drag starts.
export function setupDrag(board, select, drop, deselect) {
  let pointer;
  let ignoreClick = false;

  function reset() {
    if (!pointer) return;
    const { id, ghost, source, target } = pointer;
    pointer = null;
    if (board.hasPointerCapture(id)) board.releasePointerCapture(id);
    ghost?.remove();
    source.classList.remove("drag-source");
    target?.classList.remove("drop-target");
    board.classList.remove("dragging");
  }

  function cancel() {
    const active = pointer?.ghost;
    reset();
    if (active) deselect();
  }

  board.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0 || pointer) return;
    ignoreClick = false;
    const source = event.target.closest(".square[aria-pressed]");
    if (!source) return;
    pointer = { id: event.pointerId, source, x: event.clientX, y: event.clientY };
  });

  function targetAt(event) {
    const square = document.elementFromPoint(event.clientX, event.clientY)?.closest(".square");
    return board.contains(square) ? square : null;
  }

  window.addEventListener("pointermove", event => {
    if (event.pointerId !== pointer?.id) return;
    if (!(event.buttons & 1)) return cancel();
    const { clientX: x, clientY: y } = event;
    if (!pointer.ghost) {
      if (Math.hypot(x - pointer.x, y - pointer.y) < 6) return;
      const drag = pointer;
      pointer = null;
      board.setPointerCapture(drag.id);
      ignoreClick = true;
      const from = drag.source.dataset.square;
      drag.source = select(from);
      drag.ghost = drag.source.querySelector(".chess-piece").cloneNode(true);
      drag.ghost.classList.add("drag-piece");
      const size = drag.source.getBoundingClientRect().width;
      drag.ghost.style.width = drag.ghost.style.height = size + "px";
      drag.offset = event.pointerType === "touch" ? size * .55 : 0;
      drag.source.classList.add("drag-source");
      board.classList.add("dragging");
      document.body.append(drag.ghost);
      pointer = drag;
    }
    const target = targetAt(event);
    if (target !== pointer.target) {
      pointer.target?.classList.remove("drop-target");
      target?.classList.add("drop-target");
      pointer.target = target;
    }
    pointer.ghost.style.transform = `translate3d(${x}px, ${y - pointer.offset}px, 0) translate(-50%, -50%) scale(1.15)`;
  });

  window.addEventListener("pointerup", event => {
    if (event.pointerId !== pointer?.id) return;
    if (!pointer.ghost) return reset();
    const target = targetAt(event);
    const { source } = pointer;
    reset();
    if (!target || source === target) return deselect();
    drop(target.dataset.square);
  });
  board.addEventListener("click", event => {
    if (ignoreClick && event.detail) {
      event.stopImmediatePropagation();
      event.preventDefault();
    }
    ignoreClick = false;
  }, true);
  board.addEventListener("pointercancel", event => {
    if (pointer?.id === event.pointerId) cancel();
  });
  board.addEventListener("lostpointercapture", event => {
    if (pointer?.id === event.pointerId && event.target === board) cancel();
  });
  for (const type of ["blur", "resize", "pagehide"]) window.addEventListener(type, cancel);
  window.addEventListener("keydown", event => {
    if (event.key === "Escape" && pointer?.ghost) {
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }
  }, true);
  return reset;
}
