import { CITIES, LEVELS } from './cities.js';
import { loadCityData } from './overpass.js';
import { buildGraph, pickChallenge, placeClosures } from './graph.js';
import { MapRenderer } from './render.js';
import { Game } from './game.js';

const $ = (sel) => document.querySelector(sel);

const els = {
  canvas: $('#map'),
  citySelect: $('#city-select'),
  cityBlurb: $('#city-blurb'),
  levelButtons: $('#level-buttons'),
  levelDesc: $('#level-desc'),
  newRoute: $('#new-route'),
  recenter: $('#recenter'),
  giveUp: $('#give-up'),
  undo: $('#undo'),
  statsYou: $('#stat-you'),
  statsPar: $('#stat-par'),
  statsMoves: $('#stat-moves'),
  scalebar: $('#scalebar'),
  scalebarLabel: $('#scalebar-label'),
  toast: $('#toast'),
  overlay: $('#overlay'),
  overlayText: $('#overlay-text'),
  overlayError: $('#overlay-error'),
  retry: $('#retry'),
  modal: $('#modal'),
  modalTitle: $('#modal-title'),
  modalStars: $('#modal-stars'),
  modalStats: $('#modal-stats'),
  modalItinerary: $('#modal-itinerary'),
  modalNew: $('#modal-new'),
  modalReveal: $('#modal-reveal'),
  panel: $('#panel'),
  panelToggle: $('#panel-toggle'),
};

const state = {
  city: CITIES[0],
  level: 1,
  graph: null,
  game: null,
  renderer: new MapRenderer(els.canvas),
};

let toastTimer = null;
function toast(msg, tone = 'info') {
  els.toast.textContent = msg;
  els.toast.dataset.tone = tone;
  els.toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => els.toast.classList.remove('show'), 2400);
}

function fmtKm(m) {
  return m >= 995 ? (m / 1000).toFixed(2) + ' km' : Math.round(m) + ' m';
}

function updateHUD() {
  const g = state.game;
  if (!g) return;
  els.statsYou.textContent = fmtKm(g.dist);
  els.statsPar.textContent = fmtKm(g.challenge.par);
  els.statsMoves.textContent = g.route.length;
}

function updateScalebar() {
  const targetPx = 90;
  const meters = targetPx / state.renderer.cam.z;
  const nice = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000].reduce((a, b) =>
    Math.abs(b - meters) < Math.abs(a - meters) ? b : a
  );
  els.scalebar.style.width = nice * state.renderer.cam.z + 'px';
  els.scalebarLabel.textContent = nice >= 1000 ? nice / 1000 + ' km' : nice + ' m';
}

// ---- round / city management -------------------------------------------

function newRound() {
  if (!state.graph) return;
  for (const e of state.graph.edges) e.closed = false;
  let challenge;
  try {
    challenge = pickChallenge(state.graph, state.level);
  } catch (err) {
    toast('Could not lay out a route here — try another level or city.', 'warn');
    console.error(err);
    return;
  }
  if (state.level === 3) {
    const closures = placeClosures(state.graph, challenge, state.level);
    if (closures.length) toast(`${closures.length} roads closed for works. Detour!`, 'warn');
  }
  state.game = new Game(state.graph, state.level, challenge, {
    onMove: updateHUD,
    onArrive: showSummary,
  });
  els.modal.classList.remove('show');
  els.giveUp.disabled = false;

  const a = state.graph.nodes.get(challenge.start);
  const b = state.graph.nodes.get(challenge.goal);
  state.renderer.fitTo([[a.x, a.y], [b.x, b.y]]);
  state.renderer.follow = false;
  if (window.innerWidth < 720) els.panel.classList.add('collapsed');
  updateHUD();
  updateScalebar();
}

let loadSeq = 0;

async function loadCity() {
  const seq = ++loadSeq;
  els.overlay.classList.add('show');
  els.overlayError.classList.remove('show');
  els.overlayText.textContent = `Surveying the streets of ${state.city.name}…`;
  state.game = null;
  try {
    const data = await loadCityData(state.city);
    if (seq !== loadSeq) return; // superseded by a newer city selection
    state.graph = buildGraph(data, state.city.bbox);
    state.renderer.setWorld(state.graph);
    els.overlay.classList.remove('show');
    newRound();
    toast(`${state.city.name} — ${state.city.area}. Drive from A to B.`);
  } catch (err) {
    if (seq !== loadSeq) return;
    console.error(err);
    els.overlayText.textContent = `Could not reach the map archive.`;
    els.overlayError.classList.add('show');
  }
}

function showSummary(s) {
  setTimeout(() => {
    const surrendered = s.state === 'surrendered';
    els.modalTitle.textContent = surrendered ? 'The map wins this one' : 'You have arrived!';
    els.modalStars.innerHTML = [1, 2, 3]
      .map((i) => `<span class="${i <= s.stars ? 'on' : ''}">★</span>`)
      .join('');
    const rank = surrendered
      ? 'Better luck on the next fare.'
      : s.stars === 3
        ? 'Perfect route — you have the Knowledge!'
        : s.stars === 2
          ? 'Seasoned driver. A shortcut escaped you.'
          : 'You got there… the scenic way.';
    els.modalStats.innerHTML =
      `<div class="rank">${rank}</div>` +
      `<dl><div><dt>Your route</dt><dd>${surrendered ? '—' : fmtKm(s.dist)}</dd></div>` +
      `<div><dt>Best route</dt><dd>${fmtKm(s.par)}</dd></div>` +
      `<div><dt>Turns taken</dt><dd>${s.moves}</dd></div>` +
      `<div><dt>Time</dt><dd>${Math.floor(s.seconds / 60)}:${String(s.seconds % 60).padStart(2, '0')}</dd></div></dl>`;
    els.modalItinerary.innerHTML = s.itinerary.length
      ? '<h4>Your itinerary</h4>' +
        s.itinerary
          .map(
            (leg) =>
              `<li><span class="leg-name">${escapeHtml(leg.name)}</span>` +
              `<span class="leg-dots"></span><span class="leg-dist">${fmtKm(leg.meters)}</span></li>`
          )
          .join('')
      : '';
    els.modal.classList.add('show');
    els.giveUp.disabled = true;
  }, 450);
}

function escapeHtml(s) {
  return s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
}

// ---- UI wiring -----------------------------------------------------------

function initUI() {
  for (const c of CITIES) {
    const opt = document.createElement('option');
    opt.value = c.id;
    opt.textContent = `${c.name} · ${c.area}`;
    els.citySelect.appendChild(opt);
  }
  els.citySelect.addEventListener('change', () => {
    state.city = CITIES.find((c) => c.id === els.citySelect.value);
    els.cityBlurb.textContent = state.city.blurb;
    loadCity();
  });
  els.cityBlurb.textContent = state.city.blurb;

  for (const lv of LEVELS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = lv.name;
    btn.dataset.level = lv.id;
    btn.title = lv.title;
    if (lv.id === state.level) btn.classList.add('active');
    btn.addEventListener('click', () => {
      state.level = lv.id;
      els.levelButtons.querySelectorAll('button').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      els.levelDesc.textContent = lv.desc;
      newRound();
    });
    els.levelButtons.appendChild(btn);
  }
  els.levelDesc.textContent = LEVELS[0].desc;

  els.newRoute.addEventListener('click', newRound);
  els.modalNew.addEventListener('click', newRound);
  els.modalReveal.addEventListener('click', () => {
    if (state.game) state.game.revealPar = true;
    els.modal.classList.remove('show');
    toast('Best route shown as a dotted blue line.');
  });
  els.recenter.addEventListener('click', () => {
    state.renderer.follow = true;
  });
  els.undo.addEventListener('click', () => state.game?.undo());
  els.giveUp.addEventListener('click', () => state.game?.surrender());
  els.retry.addEventListener('click', loadCity);
  $('#zoom-in').addEventListener('click', () => {
    state.renderer.zoomAt(state.renderer.w / 2, state.renderer.h / 2, 1.35);
    updateScalebar();
  });
  $('#zoom-out').addEventListener('click', () => {
    state.renderer.zoomAt(state.renderer.w / 2, state.renderer.h / 2, 1 / 1.35);
    updateScalebar();
  });
  els.panelToggle.addEventListener('click', () => els.panel.classList.toggle('collapsed'));

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'SELECT') return;
    const dirs = {
      ArrowUp: [0, -1],
      ArrowDown: [0, 1],
      ArrowLeft: [-1, 0],
      ArrowRight: [1, 0],
    };
    if (dirs[e.key]) {
      e.preventDefault();
      if (state.game?.tryDirection(...dirs[e.key])) state.renderer.follow = true;
      else if (state.game?.state === 'playing') blockedFeedback(null);
    } else if (e.key === 'Backspace' || e.key.toLowerCase() === 'z') {
      e.preventDefault();
      state.game?.undo();
    } else if (e.key.toLowerCase() === 'c') {
      state.renderer.follow = true;
    } else if (e.key.toLowerCase() === 'n') {
      newRound();
    }
  });
}

function blockedFeedback(hit) {
  if (!hit) {
    toast('No street that way.', 'warn');
    return;
  }
  const name = hit.name ? ` on ${hit.name}` : '';
  if (hit.reason === 'closed') toast(`⚠ Road closed${name} — find a detour.`, 'warn');
  else toast(`⬅ One-way${name} — you can't enter from here.`, 'warn');
}

// ---- pointer input: pan / pinch / tap ------------------------------------

function initPointer() {
  const canvas = els.canvas;
  const pointers = new Map();
  let panned = false;
  let pinchDist = 0;

  canvas.addEventListener('pointerdown', (e) => {
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      /* synthetic pointers can't be captured — taps still work */
    }
    pointers.set(e.pointerId, { x: e.offsetX, y: e.offsetY });
    panned = false;
    if (pointers.size === 2) {
      const [p1, p2] = [...pointers.values()];
      pinchDist = Math.hypot(p1.x - p2.x, p1.y - p2.y);
    }
  });

  canvas.addEventListener('pointermove', (e) => {
    const p = pointers.get(e.pointerId);
    if (!p) {
      handleHover(e);
      return;
    }
    const dx = e.offsetX - p.x;
    const dy = e.offsetY - p.y;
    if (pointers.size === 1) {
      if (panned || Math.hypot(dx, dy) > 5) {
        panned = true;
        state.renderer.pan(dx, dy);
        p.x = e.offsetX;
        p.y = e.offsetY;
      }
    } else if (pointers.size === 2) {
      p.x = e.offsetX;
      p.y = e.offsetY;
      const [p1, p2] = [...pointers.values()];
      const d = Math.hypot(p1.x - p2.x, p1.y - p2.y);
      if (pinchDist > 0) {
        state.renderer.zoomAt((p1.x + p2.x) / 2, (p1.y + p2.y) / 2, d / pinchDist);
        updateScalebar();
      }
      pinchDist = d;
      panned = true;
    }
  });

  const endPointer = (e) => {
    const wasTap = pointers.has(e.pointerId) && !panned && pointers.size === 1;
    pointers.delete(e.pointerId);
    pinchDist = 0;
    if (wasTap && state.game) {
      const world = state.renderer.toWorld(e.offsetX, e.offsetY);
      const tol = 22 / state.renderer.cam.z;
      const res = state.game.tryTap(world, tol);
      if (res.type === 'blocked') blockedFeedback(res);
      else if (res.type === 'moved') state.renderer.follow = true;
    }
  };
  canvas.addEventListener('pointerup', endPointer);
  canvas.addEventListener('pointercancel', (e) => pointers.delete(e.pointerId));

  canvas.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      state.renderer.zoomAt(e.offsetX, e.offsetY, Math.exp(-e.deltaY * 0.0016));
      updateScalebar();
    },
    { passive: false }
  );

  function handleHover(e) {
    if (!state.game || state.game.state !== 'playing') return;
    const world = state.renderer.toWorld(e.offsetX, e.offsetY);
    const hit = state.game.probe(world, 18 / state.renderer.cam.z);
    state.game.hover = hit;
    canvas.style.cursor = hit ? (hit.legal ? 'pointer' : 'not-allowed') : 'grab';
  }
}

// ---- tutorial -------------------------------------------------------------

function initTutorial() {
  const SEEN_KEY = 'citymaze:tutorial:seen';
  const tut = $('#tutorial');
  const card = $('#tutorial-card');
  const steps = [...tut.querySelectorAll('.t-step')];
  const dots  = [...tut.querySelectorAll('.t-dot')];
  const prevBtn  = $('#tut-prev');
  const nextBtn  = $('#tut-next');
  const startBtn = $('#tut-start');
  const skipBtn  = $('#tut-skip');

  let current = 0;

  function goTo(next) {
    if (next < 0 || next >= steps.length) return;
    steps[current].classList.remove('active');
    dots[current].classList.remove('active');
    current = next;
    steps[current].classList.add('active');
    dots[current].classList.add('active');
    card.dataset.step = String(current + 1);

    // last step: swap Next → Start
    if (current === steps.length - 1) {
      nextBtn.style.display  = 'none';
      startBtn.style.display = '';
    } else {
      nextBtn.style.display  = '';
      startBtn.style.display = 'none';
    }
    // first step: hide Back
    prevBtn.style.visibility = current === 0 ? 'hidden' : '';
  }

  function close() {
    tut.classList.remove('show');
    try { localStorage.setItem(SEEN_KEY, '1'); } catch {}
  }

  prevBtn.addEventListener('click',  () => goTo(current - 1));
  nextBtn.addEventListener('click',  () => goTo(current + 1));
  startBtn.addEventListener('click', close);
  skipBtn.addEventListener('click',  close);

  // keyboard nav inside tutorial
  tut.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowRight' || e.key === 'Enter') goTo(current + 1);
    if (e.key === 'ArrowLeft')  goTo(current - 1);
    if (e.key === 'Escape')     close();
  });

  // click outside the card closes
  tut.addEventListener('click', (e) => {
    if (e.target === tut) close();
  });

  // show on first visit
  const seen = (() => { try { return !!localStorage.getItem(SEEN_KEY); } catch { return false; } })();
  if (!seen) {
    goTo(0);
    // slight delay so the map renders first (looks better)
    setTimeout(() => tut.classList.add('show'), 700);
  }

  // expose a way to re-open it from the UI (used by a "?" button below)
  return () => { goTo(0); tut.classList.add('show'); };
}

// ---- boot -----------------------------------------------------------------

function frame() {
  state.renderer.render(state.game, performance.now() / 1000);
  requestAnimationFrame(frame);
}

window.addEventListener('resize', () => {
  state.renderer.resize();
  if (state.graph) {
    const { minX, minY, maxX, maxY } = state.graph.bounds;
    state.renderer.fitZ =
      Math.min(state.renderer.w / (maxX - minX), state.renderer.h / (maxY - minY)) * 0.92;
  }
  updateScalebar();
});

initUI();
initPointer();
const openTutorial = initTutorial();
$('#tut-reopen').addEventListener('click', openTutorial);
loadCity();
window.__citymaze = state; // console access for curious players & debugging
window.__openTutorial = openTutorial;
requestAnimationFrame(frame);
