// Drag / resize of module containers while the overlay is in edit mode.
// Rects are stored as fractions of the full screen; labels show physical pixels.

const GRID = 8;
const MIN_SIZE = 80;
const SNAP_DISTANCE = 12;

function clamp(v, min, max) {
  return Math.min(max, Math.max(min, v));
}

export function createEditor({ getRect, getMinSize, onCommit }) {
  let active = false;
  let selected = null;
  let drag = null;

  const px = (v) => Math.round(v * window.devicePixelRatio);

  function minSize(el) {
    const custom = getMinSize?.(el.dataset.id);
    return {
      w: Number.isFinite(custom?.w) && custom.w > 0 ? custom.w : MIN_SIZE,
      h: Number.isFinite(custom?.h) && custom.h > 0 ? custom.h : MIN_SIZE,
    };
  }

  function snap(value, size, total, useGrid) {
    const candidates = [0, total / 2 - size / 2, total - size];
    for (const c of candidates) if (Math.abs(value - c) < SNAP_DISTANCE) return c;
    return useGrid ? Math.round(value / GRID) * GRID : value;
  }

  function apply(el, r) {
    el.style.left = `${r.x}px`;
    el.style.top = `${r.y}px`;
    el.style.width = `${r.w}px`;
    el.style.height = `${r.h}px`;
    el.classList.toggle('label-inside', r.y < 32);
    el.classList.toggle('compact-module', r.h < 48);
    const label = el.querySelector('.module-size');
    if (label) label.textContent = `${px(r.w)} × ${px(r.h)} px  ·  x ${px(r.x)}, y ${px(r.y)}`;
  }

  function currentPx(el) {
    return { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
  }

  function commit(el) {
    const r = currentPx(el);
    const W = window.innerWidth;
    const H = window.innerHeight;
    onCommit(el.dataset.id, { x: r.x / W, y: r.y / H, w: r.w / W, h: r.h / H });
  }

  function select(el) {
    document.querySelectorAll('.module.selected').forEach((n) => n.classList.remove('selected'));
    selected = el;
    el?.classList.add('selected');
  }

  function onPointerDown(e) {
    if (!active || e.button !== 0) return;
    const mod = e.target.closest('.module');
    if (!mod) return select(null);
    e.preventDefault();
    select(mod);
    const handle = e.target.closest('.handle');
    drag = {
      el: mod,
      dir: handle ? handle.dataset.dir : 'move',
      startX: e.clientX,
      startY: e.clientY,
      start: currentPx(mod),
    };
    mod.setPointerCapture(e.pointerId);
    mod.classList.add('dragging');
  }

  function onPointerMove(e) {
    if (!drag) return;
    const W = window.innerWidth;
    const H = window.innerHeight;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    const useGrid = !e.altKey;
    const s = drag.start;
    let { x, y, w, h } = s;

    if (drag.dir === 'move') {
      x = snap(clamp(s.x + dx, 0, W - s.w), s.w, W, useGrid);
      y = snap(clamp(s.y + dy, 0, H - s.h), s.h, H, useGrid);
    } else {
      const right = s.x + s.w;
      const bottom = s.y + s.h;
      const min = minSize(drag.el);
      if (drag.dir.includes('e')) w = snap(clamp(right + dx, s.x + min.w, W), 0, W, useGrid) - s.x;
      if (drag.dir.includes('s')) h = snap(clamp(bottom + dy, s.y + min.h, H), 0, H, useGrid) - s.y;
      if (drag.dir.includes('w')) {
        x = snap(clamp(s.x + dx, 0, right - min.w), 0, W, useGrid);
        w = right - x;
      }
      if (drag.dir.includes('n')) {
        y = snap(clamp(s.y + dy, 0, bottom - min.h), 0, H, useGrid);
        h = bottom - y;
      }
    }
    apply(drag.el, { x, y, w, h });
  }

  function onPointerUp() {
    if (!drag) return;
    drag.el.classList.remove('dragging');
    commit(drag.el);
    drag = null;
  }

  function onKeyDown(e) {
    if (!active || !selected) return;
    const step = e.shiftKey ? 10 : 1;
    const moves = { ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step] };
    const m = moves[e.key];
    if (!m) return;
    e.preventDefault();
    const r = currentPx(selected);
    apply(selected, {
      ...r,
      x: clamp(r.x + m[0], 0, window.innerWidth - r.w),
      y: clamp(r.y + m[1], 0, window.innerHeight - r.h),
    });
    commit(selected);
  }

  window.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  window.addEventListener('keydown', onKeyDown);

  return {
    setActive(on) {
      active = on;
      if (!on) select(null);
    },
    refreshLabels() {
      document.querySelectorAll('.module').forEach((el) => apply(el, currentPx(el)));
    },
    place(el) {
      const r = getRect(el.dataset.id);
      const W = window.innerWidth;
      const H = window.innerHeight;
      apply(el, { x: r.x * W, y: r.y * H, w: r.w * W, h: r.h * H });
    },
  };
}
