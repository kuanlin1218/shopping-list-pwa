export function makeSortable(list, onSort) {
  let drag;
  let frame;

  function saveOrder(row) {
    const order = Array.from(list.children, item => item.dataset.id).filter(Boolean);
    onSort(order, row, order.indexOf(row.dataset.id));
  }

  function handleRow(handle) {
    const row = handle?.closest('[data-id]');
    return row?.parentElement === list ? row : null;
  }

  function moveRow(y) {
    const { row } = drag;
    const previous = row.previousElementSibling;
    const next = row.nextElementSibling;
    if (previous?.dataset.id) {
      const bounds = previous.getBoundingClientRect();
      if (y < bounds.top + bounds.height / 2) {
        list.insertBefore(row, previous);
        return true;
      }
    }
    if (next?.dataset.id) {
      const bounds = next.getBoundingClientRect();
      if (y > bounds.top + bounds.height / 2) {
        next.after(row);
        return true;
      }
    }
    return false;
  }

  function scrollAtEdge() {
    if (!drag?.active) return;
    const { y, row } = drag;
    const edge = 52;
    if (y < edge && row.previousElementSibling?.dataset.id) window.scrollBy(0, -9);
    if (y > window.innerHeight - edge && row.nextElementSibling?.dataset.id) window.scrollBy(0, 9);
    moveRow(y);
    frame = requestAnimationFrame(scrollAtEdge);
  }

  list.addEventListener('pointerdown', event => {
    const row = handleRow(event.target.closest('.handle'));
    if (!row || !event.isPrimary || event.button !== 0 || drag || list.children.length < 2) return;
    drag = { row, id: event.pointerId, y: event.clientY, startY: event.clientY, after: row.nextElementSibling, active: false };
    list.setPointerCapture(event.pointerId);
  });

  list.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    drag.y = event.clientY;
    if (drag.active) {
      moveRow(drag.y);
      return;
    }
    if (Math.abs(drag.y - drag.startY) < 5) return;
    drag.active = true;
    drag.row.classList.add('dragging');
    scrollAtEdge();
  });

  function finish(event) {
    if (drag?.id !== event.pointerId) return;
    if (event.type === 'pointerup' && drag.active) {
      for (let i = 1; i < list.children.length && moveRow(event.clientY); i++) {
        // Apply the final pointer position even when it skips several rows.
      }
    }
    const { row, after, active } = drag;
    drag = undefined;
    cancelAnimationFrame(frame);
    row.classList.remove('dragging');
    if (!active || row.nextElementSibling === after) return;
    if (event.type === 'pointerup') saveOrder(row);
    else list.insertBefore(row, after);
  }

  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture']) {
    list.addEventListener(type, finish);
  }

  list.addEventListener('keydown', event => {
    const handle = event.target.closest('.handle');
    const row = handleRow(handle);
    if (!row || !['ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const sibling = event.key === 'ArrowUp' ? row.previousElementSibling : row.nextElementSibling;
    if (!sibling?.dataset.id) return;
    if (event.key === 'ArrowUp') sibling.before(row);
    else sibling.after(row);
    handle.focus();
    saveOrder(row);
  });
}
