// kalimba_highway: Canvas 2D note highway for a 21-tine kalimba (F3-E6).
//
// Renders an instrument-specific highway: neon notes fall down a subtly
// perspective-projected lane and land on a rendered kalimba tine bar laid out
// in the authentic alternating physical arrangement (lowest note in the centre,
// pitch rising outward to both edges). Per-instance (splitscreen-safe),
// idempotent under re-hydration.

import {
  MIDI_F3,
  MIDI_E6,
  TINE_MIDI,
  midiToName,
  neonRGB,
  rgbStr,
  isBassTine,
} from './layout.js';

const VISIBLE_SECONDS = 3.0;
// Minimum on-screen length (seconds) for a non-sustained note, so plain single
// tines render as long, readable bars — the same presence as sustained notes
// and chord clusters — instead of ~zero-height stripes.
const HIT_TOLERANCE = 0.10;   // seconds
// Kalimba tines: MIDI 53..88 (F3..E6). Anything outside the highway is ignored
// for tine lighting, but we still score within a small window around the tines.
const MIDI_LO = MIDI_F3;
const MIDI_HI = MIDI_E6;

// Settings persist through the Host's applySetting contract (it owns storage and
// replays values to every per-panel instance). We only keep live defaults here.
const DEFAULT_CFG = {
  showNoteNames: true,
  showNoteDots: true,   // octave dots above (C5/C6) / below (C3) the note name
  hitDetection: true,
  showThumbLanes: true,
  laneDepth: 0.55,      // 0 = flat vertical, 1 = extreme perspective
  midiChannel: -1,      // -1 = all channels
  noteLength: 0.5,      // min bar length in seconds (shorter separates consecutive notes)
  noteBorder: true,     // draw a light border around each note for contrast
};

// Module-level live config, shared across panels (a palette/global concern).
let _cfg = Object.assign({}, DEFAULT_CFG);

// ---------------------------------------------------------------------------
// MIDI input (module-level, one shared session per browser, like the piano
// plugin). Uses the core `midi-input` capability domain when present; otherwise
// degrades to no MIDI rather than grabbing the wrong device.
// ---------------------------------------------------------------------------
let _midiReady = false;
let _midiHandle = null;
let _midiListener = null;
let _midiInput = null;            // selected descriptor
let _midiActive = false;
let _midiStateSub = false;
let _activeInstance = null;       // currently-focused panel receives MIDI
const _instances = new Set();

function _mi() {
  const m = window.slopsmith && window.slopsmith.midiInput;
  return (m && m.version === 1) ? m : null;
}

async function midiInit() {
  const mi = _mi();
  if (!mi) return;
  if (_midiReady) { if (!_midiHandle) midiAutoConnect(); return; }
  try {
    const r = await mi.discover();
    if (!r || r.outcome !== 'handled') return;
    _midiReady = true;
    if (!_midiStateSub && window.slopsmith && typeof window.slopsmith.on === 'function') {
      _midiStateSub = true;
      window.slopsmith.on('midi-input:sources-changed', () => midiReconcile());
    }
    midiAutoConnect();
  } catch (_) { /* permission denied — fail soft */ }
}

function midiSources() {
  const mi = _mi();
  return mi ? mi.listSources().map(s => ({ id: s.sourceId, name: s.label, key: s.logicalSourceKey })) : [];
}

function midiAutoConnect() {
  const srcs = midiSources();
  if (!srcs.length || !_instances.size) return;
  const saved = localStorage.getItem('kalimba_highway_midi') || '';
  const pick = saved ? srcs.find(s => s.key === saved) : srcs[0];
  midiConnect(pick ? pick.key : '');
}

function midiReconcile() {
  if (_midiInput && !midiSources().some(s => s.key === _midiInput.key)) {
    if (_midiHandle && _midiListener) { try { _midiHandle.removeListener(_midiListener); } catch (_) {} }
    _midiHandle = null; _midiListener = null; _midiInput = null;
    for (const inst of _instances) inst._releaseAllHeld();
  }
  if (!_midiInput) {
    const srcs = midiSources();
    const saved = localStorage.getItem('kalimba_highway_midi') || '';
    if (saved) { const k = srcs.find(s => s.key === saved); if (k) midiConnect(k.key); }
    else if (srcs.length) midiConnect(srcs[0].key);
  }
}

async function midiConnect(key) {
  const mi = _mi();
  if (_midiHandle && _midiListener) { try { _midiHandle.removeListener(_midiListener); } catch (_) {} }
  if (mi && _midiInput) { try { mi.close({ requester: 'kalimba_highway', logicalSourceKey: _midiInput.key }); } catch (_) {} }
  _midiHandle = null; _midiListener = null; _midiInput = null;
  for (const inst of _instances) inst._releaseAllHeld();
  if (key) localStorage.setItem('kalimba_highway_midi', key);
  else localStorage.removeItem('kalimba_highway_midi');

  if (!key || !mi || !_instances.size) return;
  const src = midiSources().find(s => s.key === key);
  if (!src) return;
  _midiInput = { id: src.id, name: src.name, key: src.key };
  try {
    await mi.select(src.key);
    const res = await mi.open({ requester: 'kalimba_highway', logicalSourceKey: src.key });
    if (res && res.handle) {
      _midiHandle = res.handle;
      _midiListener = (data) => _midiOnMessage(data);
      if (_midiActive) _midiHandle.addListener(_midiListener);
    }
  } catch (_) { /* fail soft */ }
}

function midiResume() {
  if (_midiActive) return;
  _midiActive = true;
  if (_midiHandle && _midiListener) { try { _midiHandle.addListener(_midiListener); } catch (_) {} }
}

function midiRelease() {
  if (_midiHandle && _midiListener) { try { _midiHandle.removeListener(_midiListener); } catch (_) {} }
  const mi = _mi();
  if (mi && _midiInput) { try { mi.close({ requester: 'kalimba_highway', logicalSourceKey: _midiInput.key || ('web-midi::' + _midiInput.id) }); } catch (_) {} }
  _midiActive = false; _midiHandle = null; _midiListener = null; _midiInput = null;
}

function _midiOnMessage(data) {
  if (!_activeInstance) return;
  const [status, note, velocity] = data;
  const ch = status & 0x0F;
  if (_cfg.midiChannel >= 0 && ch !== _cfg.midiChannel) return;
  const cmd = status & 0xF0;
  if (cmd === 0x90 && velocity > 0) _activeInstance._handleNoteOn(note, velocity);
  else if (cmd === 0x80 || (cmd === 0x90 && velocity === 0)) _activeInstance._handleNoteOff(note);
}


// ---------------------------------------------------------------------------
// Factory — the Host calls this once per panel to get an independent renderer.
// ---------------------------------------------------------------------------
let _nextInstanceId = 0;

export function createFactory() {
  const instanceId = ++_nextInstanceId;

  // Per-instance lifecycle / resources
  let canvas = null;
  let ctx = null;
  let width = 0, height = 0, dpr = 1;
  let destroyed = false;
  let _latestNotes = null, _latestChords = null, _latestTime = 0;
  let _lastBundleIsReady = false;
  let _isReady = false;

  // Held / hit state (per instance)
  const heldTines = new Map();       // midi -> velocity
  const hitKeys = new Set();
  const missedKeys = new Set();
  const wrongFlashes = [];           // {midi, wall}
  let hits = 0, misses = 0, streak = 0, bestStreak = 0;

  // Cached layout (rebuild only when size/range changes)
  let cachedFracs = null;
  let cachedFor = '';

  // -------------------------------------------------------------------------
  // Layout: bottom (near) lane fractions for the 21 tines, left -> right.
  // -------------------------------------------------------------------------
  function fracLayout() {
    return mergeFracs();
  }

  // -------------------------------------------------------------------------
  // Perspective projection. s in [0,1]: 0 = at the vanishing point (top, far),
  // 1 = at the tine bar (near). All lanes converge on the horizon so the scene
  // reads as a 3D lane.
  // -------------------------------------------------------------------------
  function vpY() { return height * 0.16; }
  function tineBarY() { return height * (1 - 0.16); }
  // Where landing notes stop: just above the tine bar's white cap triangles,
  // so notes never slide down behind the tines.
  function hitY() { return tineBarY() - 6; }

  function laneEdgesAt(s) {
    // Screen x of the whole highway's left and right edges at depth s.
    // The near edge (s=1) is anchored to the tine bar (inset by padX) so
    // falling notes land directly over their tines; the far edge converges
    // toward the vanishing centre by `laneDepth` (0 = parallel, 1 = point).
    const padX = Math.max(6, width * 0.02);
    const vpX = width / 2;
    const topL = vpX - (vpX - padX) * _cfg.laneDepth;
    const topR = vpX + ((width - vpX) - padX) * _cfg.laneDepth;
    const botL = padX;
    const botR = width - padX;
    return {
      left: topL + (botL - topL) * s,
      right: topR + (botR - topR) * s,
    };
  }

  // s -> screen y
  function sToY(s) {
    return vpY() + (tineBarY() - vpY()) * s;
  }
  function yToS(y) {
    return (y - vpY()) / (tineBarY() - vpY());
  }

  // time offset dt (note.t - t) -> depth s. dt=0 -> s=1 (hit line); dt=VISIBLE -> top.
  function dtToS(dt) {
    const topS = 0.16;
    if (dt <= 0) return 1 + (-dt / 0.3) * 0.25;
    const frac = 1 - dt / VISIBLE_SECONDS;
    return topS + (1 - topS) * Math.max(0, Math.min(1, frac));
  }

  // -------------------------------------------------------------------------
  // Canvas sizing
  // -------------------------------------------------------------------------
  function applyDims() {
    if (!canvas) return;
    dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth || width;
    const h = canvas.clientHeight || height;
    if (!w || !h) return;
    if (w !== width || h !== height) {
      width = w; height = h;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
  }

  // -------------------------------------------------------------------------
  // Hits / misses (mirrors piano plugin's scoring)
  // -------------------------------------------------------------------------
  // Chart notes use the core "string*fret" encoding; map to absolute MIDI via
  // `midi = string * 24 + fret` so imported kalimba charts line up (F3=53).
  const chartMidi = (sf) => ((sf.s || 0) * 24 + (sf.f || 0));

  function checkHit(played) {
    const t = _latestTime;
    const notes = _latestNotes, chords = _latestChords;
    if ((!notes || !notes.length) && (!chords || !chords.length)) return;

    let found = false;
    for (const n of (notes || [])) {
      if (n.t > t + HIT_TOLERANCE + 0.5) break;
      if (n.t < t - HIT_TOLERANCE - 0.5) continue;
      const m = chartMidi(n);
      const k = n.t.toFixed(3) + '|' + m;
      if (m === played && Math.abs(n.t - t) <= HIT_TOLERANCE && !hitKeys.has(k)) {
        hitKeys.add(k); found = true; break;
      }
    }
    if (!found && chords) {
      for (const c of chords) {
        if (c.t > t + HIT_TOLERANCE + 0.5) break;
        if (c.t < t - HIT_TOLERANCE - 0.5) continue;
        for (const cn of (c.notes || [])) {
          const m = chartMidi(cn);
          const k = c.t.toFixed(3) + '|' + m;
          if (m === played && Math.abs(c.t - t) <= HIT_TOLERANCE && !hitKeys.has(k)) {
            hitKeys.add(k); found = true; break;
          }
        }
        if (found) break;
      }
    }
    if (found) { hits++; streak++; if (streak > bestStreak) bestStreak = streak; }
    else { misses++; streak = 0; wrongFlashes.push({ midi: played, wall: performance.now() }); }
  }

  function updateMissed(t, notes, chords) {
    if (!_cfg.hitDetection) return;
    const cutoff = t - HIT_TOLERANCE - 0.05;
    const mark = (at, m) => {
      const k = at.toFixed(3) + '|' + m;
      if (!hitKeys.has(k) && !missedKeys.has(k) && at < cutoff) missedKeys.add(k);
    };
    for (const n of (notes || [])) {
      if (n.t > cutoff) break;
      mark(n.t, chartMidi(n));
    }
    for (const c of (chords || [])) {
      if (c.t > cutoff) break;
      for (const cn of (c.notes || [])) mark(c.t, chartMidi(cn));
    }
    const now = performance.now();
    while (wrongFlashes.length && now - wrongFlashes[0].wall > 400) wrongFlashes.shift();
  }

  function resetScoring() {
    hits = misses = streak = bestStreak = 0;
    hitKeys.clear(); missedKeys.clear(); wrongFlashes.length = 0;
    heldTines.clear();
  }

  // -------------------------------------------------------------------------
  // Public renderer instance
  // -------------------------------------------------------------------------
  const instance = {
    contextType: '2d',

    init(canvasEl) {
      destroyed = false;
      canvas = canvasEl;
      ctx = canvas.getContext('2d');
      applyDims();
      cachedFracs = mergeFracs();
      cachedFor = '';
      // A fresh mount is a new song session: clear any hit/miss keys left over
      // from a previous playthrough. The host reuses this renderer instance
      // across reopenings without dropping our closure state, so without this
      // the stale missedKeys from the prior song would grey out notes again.
      _lastBundleIsReady = false;
      resetScoring();
      _instances.add(instance);
      if (_activeInstance === null || !_ssIsFocused()) _activeInstance = instance;
      midiInit();
      midiResume();
      // Clicking a panel focuses its MIDI routing (splitscreen-safe).
      canvas.addEventListener('pointerdown', onFocus, { passive: true });
    },

    draw(bundle) {
      if (!canvas || !ctx || destroyed) return;

      applyDims(); // self-detect resize (splitscreen safe per best practices)

      const b = bundle || {};
      if (b.isReady !== undefined && !_lastBundleIsReady && b.isReady) {
        resetScoring();
      }
      _lastBundleIsReady = !!b.isReady;

      _latestNotes = b.notes || null;
      _latestChords = b.chords || null;
      _latestTime =
        (typeof b.currentTime === 'number' && isFinite(b.currentTime)) ? b.currentTime
        : (typeof b.time === 'number') ? b.time
        : (typeof b.t === 'number') ? b.t
        : 0;

      const notes = b.notes || null;
      const chords = b.chords || null;
      const t = _latestTime;
      const beats = b.beats || null;

      updateMissed(t, notes, chords);

      const W = width, H = height;
      ctx.fillStyle = '#050509';
      ctx.fillRect(0, 0, W, H);

      const layout = mergeFracs();

      // Optional per-note judgment from a scorer plugin (feedBack-plugin-
      // notedetect wires this in via highway.setNoteStateProvider). Falls back
      // to our own MIDI hit detection when absent.
      const getNoteState = (typeof b.getNoteState === 'function') ? b.getNoteState : null;

      drawLaneBackground(layout, W, H);
      drawBeatLines(beats, t);
      drawNowLine(layout);
      drawScrollingNotes(notes, chords, t, layout, getNoteState);
      drawTineBar(layout, notes, chords, t, getNoteState);

      if (_cfg.hitDetection && (hits + misses) > 0) drawAccuracyHUD(W);

      if (b.isReady !== undefined && !b.isReady) {
        drawLoading(W, H);
      }
    },

    resize(w, h) {
      width = w; height = h;
      if (canvas) { canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr); }
      if (ctx) ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      cachedFor = '';
    },

    applySetting(key, value) {
      if (key in DEFAULT_CFG) {
        _cfg[key] = value;
        cachedFor = '';
      }
    },

    destroy() {
      destroyed = true;
      if (canvas) canvas.removeEventListener('pointerdown', onFocus);
      if (_activeInstance === instance) _activeInstance = null;
      _instances.delete(instance);
      this._releaseAllHeld();
      if (_instances.size === 0) midiRelease();
      canvas = null;
      ctx = null;
    },
  };

  // Focus: the last-touched panel gets MIDI routing.
  function onFocus() {
    if (destroyed) return;
    if (_activeInstance !== instance) {
      if (_activeInstance) _activeInstance._releaseAllHeld();
      _activeInstance = instance;
    }
  }

  function _ssIsFocused() {
    const ss = window.slopsmithSplitscreen;
    if (!ss || typeof ss.isCanvasFocused !== 'function' || !ss.isActive()) return false;
    return !!ss.isCanvasFocused(canvas);
  }

  // ── Public note handlers (called by the module-level MIDI router) ──
  instance._handleNoteOn = function (rawMidi, velocity) {
    if (rawMidi < MIDI_LO || rawMidi > MIDI_HI) return;
    heldTines.set(rawMidi, velocity);
    if (_cfg.hitDetection) checkHit(rawMidi);
  };
  instance._handleNoteOff = function (rawMidi) {
    heldTines.delete(rawMidi);
  };
  instance._releaseAllHeld = function () {
    heldTines.clear();
  };

  // -------------------------------------------------------------------------
  // Merge static + dynamic layout (all 21 tines always shown for a kalimba,
  // fanned across the lane). Returned array is cached; only re-derived when
  // dimensions or showBass/thumb settings change.
  // -------------------------------------------------------------------------
  function mergeFracs() {
    // Uniform slot fractions across the lane. The near edge of the lane is
    // anchored to the tine bar (see laneEdgesAt), so tine i's centre fraction
    // (i+0.5)/N maps exactly onto tine i's physical centre at the bottom.
    const visible = TINE_MIDI.map((midi, i) => ({
      midi,
      lo: i / TINE_MIDI.length,
      hi: (i + 1) / TINE_MIDI.length,
    }));
    return visible;
  }

  // -------------------------------------------------------------------------
  // Background: perspective lane + faint per-tine lane dividers
  // -------------------------------------------------------------------------
  function drawLaneBackground(layout, W, H) {
    const topS = 0.16;
    const s = yToS;
    // Fading floor gradient (subtle depth)
    const g = ctx.createLinearGradient(0, vpY(), 0, tineBarY());
    g.addColorStop(0, 'rgba(20,22,40,0.0)');
    g.addColorStop(1, 'rgba(40,44,80,0.35)');
    ctx.fillStyle = g;
    const eTop = laneEdgesAt(s(vpY()));
    const eBot = laneEdgesAt(s(tineBarY()));
    ctx.beginPath();
    ctx.moveTo(eTop.left, vpY());
    ctx.lineTo(eTop.right, vpY());
    ctx.lineTo(eBot.right, tineBarY());
    ctx.lineTo(eBot.left, tineBarY());
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.06)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // Per-tine dividers converging to the horizon
    ctx.strokeStyle = 'rgba(255,255,255,0.05)';
    ctx.lineWidth = 1;
    for (const t of layout) {
      const c = (t.lo + t.hi) / 2;
      const xTop = laneXAtDepth(s(vpY()), c);
      const xBot = laneXAtDepth(s(tineBarY()), c);
      ctx.beginPath();
      ctx.moveTo(xTop, vpY());
      ctx.lineTo(xBot, tineBarY());
      ctx.stroke();
    }
  }

  function laneXAtDepth(s, frac) {
    const e = laneEdgesAt(s);
    return e.left + (e.right - e.left) * frac;
  }

  // Build a trapezoid for lane slot `frac` at depth range [s1, s2].
  function laneSlot(frac, s1, s2) {
    const x1a = laneXAtDepth(s1, frac - 0.5 / 21);
    const x1b = laneXAtDepth(s1, frac + 0.5 / 21);
    const x2a = laneXAtDepth(s2, frac - 0.5 / 21);
    const x2b = laneXAtDepth(s2, frac + 0.5 / 21);
    return { x1a, x1b, x2a, x2b, y1: sToY(s1), y2: sToY(s2) };
  }

  function drawBeatLines(beats, t) {
    if (!beats) return;
    for (const b of beats) {
      const dt = b.time - t;
      if (dt < -0.1 || dt > VISIBLE_SECONDS) continue;
      const s = dtToS(dt);
      const y = sToY(s);
      const e = laneEdgesAt(s);
      ctx.strokeStyle = b.measure > 0 ? 'rgba(255,255,255,0.14)' : 'rgba(255,255,255,0.05)';
      ctx.lineWidth = b.measure > 0 ? 1.5 : 0.5;
      ctx.beginPath();
      ctx.moveTo(e.left, y);
      ctx.lineTo(e.right, y);
      ctx.stroke();
    }
  }

  function drawNowLine(layout) {
    const y = hitY();
    const e = laneEdgesAt(1.0);
    const g = ctx.createLinearGradient(e.left, 0, e.right, 0);
    g.addColorStop(0, 'rgba(120,140,255,0)');
    g.addColorStop(0.5, 'rgba(140,160,255,0.7)');
    g.addColorStop(1, 'rgba(120,140,255,0)');
    ctx.strokeStyle = g;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(e.left, y);
    ctx.lineTo(e.right, y);
    ctx.stroke();
  }

  // -------------------------------------------------------------------------
  // Falling notes
  // -------------------------------------------------------------------------
  function collectNotes(notes, chords, t) {
    const out = [];
    const push = (at, sf, sus, accent) => {
      const dt = at - t;
      if (dt > VISIBLE_SECONDS + 1) return;
      // Keep a note up for its true sustain or its minimum visual length, so
      // a plain single tine lingers past the hit line like a sustained note.
      const effLen = Math.max(sus || 0, _cfg.noteLength);
      if (dt < -1 && (at + effLen) < t - 0.5) return;
      out.push({ at, midi: ((sf.s || 0) * 24 + (sf.f || 0)), sus: sus || 0, effLen, accent: !!accent, chart: sf });
    };
    for (const n of (notes || [])) push(n.t, n, n.sus, n.ac);
    for (const c of (chords || [])) {
      for (const cn of (c.notes || [])) push(c.t, cn, cn.sus, cn.ac);
    }
    // nearest-first ordering so later draws sit on top
    out.sort((a, b) => a.at - b.at);
    return out;
  }

  function drawScrollingNotes(notes, chords, t, layout, getNoteState) {
    const list = collectNotes(notes, chords, t);
    if (!list.length) return;

    for (const n of list) {
      const slot = layout.find(l => l.midi === n.midi);
      if (!slot) continue;

      const dt = n.at - t;
      const dtEnd = (n.at + n.sus) - t;

      // All notes — single or chord — draw as sustained-style bars. True
      // sustained notes stretch to their chart sus; plain notes get the same
      // long-bar look via their minimum visual length.
      // The bar is anchored so its BOTTOM edge reaches the hit line exactly
      // at the note's play moment (t = at): the bottom sits at dt=0, and the
      // top extends effLen ahead of it up the lane.
      const sTop_bar = dtToS(dt + n.effLen);
      const sBot_bar = dtToS(dt);
      const sA = sTop_bar;
      const sB = Math.max(sA + 0.003, sBot_bar);

      const y1 = Math.min(sToY(sA), hitY());
      const y2 = Math.min(sToY(sB), hitY());
      if (y2 - y1 < 1) continue;

      // Build the trapezoid in the *drawn* depth range (clamped to the hit
      // line) so a landing note's bottom edge travels exactly down the lane
      // line and settles over its tine instead of sliding off it.
      const c1 = yToS(y1);
      const c2 = yToS(y2);

      const frac = (slot.lo + slot.hi) / 2;
      const slotW = (slot.hi - slot.lo);
      const x1 = laneXAtDepth(c1, frac - slotW * 0.42);
      const x2 = laneXAtDepth(c1, frac + slotW * 0.42);
      const x3 = laneXAtDepth(c2, frac + slotW * 0.42);
      const x4 = laneXAtDepth(c2, frac - slotW * 0.42);

      const isActive = dt <= 0.05 && dtEnd >= -0.05;
      const [cr, cg, cb] = neonRGB(n.midi);
      let r = cr, g = cg, b = cb;

      const k = n.at.toFixed(3) + '|' + n.midi;
      let useHit = false, useMiss = false;
      // note-state provider (feedBack-plugin-notedetect) is the primary
      // source of per-note judgment when present; fall back to our own MIDI
      // hit detection otherwise.
      let ndAlpha = 1, ndActive = false;
      if (typeof getNoteState === 'function') {
        const st = getNoteState(n.chart || { s: 0, f: n.midi }, n.at);
        if (st) {
          if (st.state === 'hit') useHit = true;
          else if (st.state === 'miss') useMiss = true;
          else if (st.state === 'active') ndActive = true;
          if (typeof st.alpha === 'number') ndAlpha = st.alpha;
        }
      }
      // Renderer-side MIDI fallback path (no detector installed).
      if (!useHit && !useMiss && !ndActive && _cfg.hitDetection) {
        if (hitKeys.has(k)) useHit = true;
        else if (missedKeys.has(k)) useMiss = true;
      }
      if (useHit) { r = 0.15; g = 0.95; b = 0.35; }
      else if (ndActive) { r = 0.2; g = 0.9; b = 0.55; /* live sustain */ }
      else if (useMiss) { r = 0.32; g = 0.32; b = 0.40; }

      // Glow
      if (!useMiss) {
        const ga = (ndActive || isActive) ? 0.55 : 0.28;
        const gaMod = ndActive ? ndAlpha : 1;
        for (let i = 2; i >= 0; i--) {
          const spread = (i + 1) * 1.6 * (sB + 0.3);
          ctx.strokeStyle = rgbStr(r, g, b, ga * gaMod * (0.15 + (2 - i) * 0.12));
          ctx.lineWidth = spread;
          ctx.beginPath();
          ctx.moveTo(x1, y1); ctx.lineTo(x2, y1);
          ctx.lineTo(x3, y2); ctx.lineTo(x4, y2);
          ctx.closePath();
          ctx.stroke();
        }
      }

      // Fill (trapezoid with slight rounding handled by gradient)
      ctx.fillStyle = rgbStr(r, g, b, useMiss ? 0.35 : 1);
      ctx.beginPath();
      ctx.moveTo(x1, y1); ctx.lineTo(x2, y1);
      ctx.lineTo(x3, y2); ctx.lineTo(x4, y2);
      ctx.closePath();
      ctx.fill();

      // Top sheen
      if (!useMiss && (y2 - y1) > 6) {
        const sg = ctx.createLinearGradient(0, y1, 0, y1 + Math.min(14, (y2 - y1)));
        sg.addColorStop(0, rgbStr(Math.min(r + 0.3, 1), Math.min(g + 0.3, 1), Math.min(b + 0.3, 1), 0.5));
        sg.addColorStop(1, 'rgba(0,0,0,0)');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y1);
        ctx.lineTo(x3, y2); ctx.lineTo(x4, y2);
        ctx.closePath();
        ctx.fill();
      }

      // Outline border so each note reads as a distinct block even when two
      // land on the same tine back-to-back. Stroke the same trapezoid with a
      // light, semi-opaque line slightly inset from the fill edge.
      if (_cfg.noteBorder) {
        ctx.strokeStyle = useMiss ? 'rgba(255,255,255,0.35)' : 'rgba(255,255,255,0.55)';
        ctx.lineWidth = Math.min(2, Math.max(1, (x2 - x1) * 0.03));
        ctx.beginPath();
        ctx.moveTo(x1, y1); ctx.lineTo(x2, y1);
        ctx.lineTo(x3, y2); ctx.lineTo(x4, y2);
        ctx.closePath();
        ctx.stroke();
      }

      // Note name label (pitch class + octave, e.g. F3 / D4 / B5, plus
      // kalimba-tab octave dots above/below when showNoteDots is on), drawn
      // on a rounded black backing plate sized to the text so it stays
      // legible over the glow.
      if (_cfg.showNoteNames && (y2 - y1) >= 7) {
        const cx = (x1 + x2 + x3 + x4) / 4;
        const cy = (y1 + y2) / 2;
        const fontSize = Math.min(14, (x2 - x1) * 0.9);
        if (fontSize >= 7) {
          drawNoteLabel(ctx, n.midi, cx, cy, fontSize);
        }
      }
    }
  }

  // -------------------------------------------------------------------------
  // Rendered kalimba tine bar at the bottom (near space, full spread).
  // -------------------------------------------------------------------------
  function drawTineBar(layout, notes, chords, t, getNoteState) {
    const H = height, W = width;
    const barTop = tineBarY();
    const barH = H - barTop;
    const padX = Math.max(6, W * 0.02);

    const songActive = new Set();
    const win = 0.06;
    const chartMidi = (sf) => ((sf.s || 0) * 24 + (sf.f || 0));
    for (const n of (notes || [])) {
      if (n.t > t + win) continue;
      const end = n.t + (n.sus || 0);
      if (n.t <= t + win && end >= t - win) songActive.add(chartMidi(n));
    }
    for (const c of (chords || [])) {
      if (c.t > t + win || c.t < t - 1) continue;
      for (const cn of (c.notes || [])) {
        const end = c.t + (cn.sus || 0);
        if (c.t <= t + win && end >= t - win) songActive.add(chartMidi(cn));
      }
    }

    const wrongSet = new Set();
    const now = performance.now();
    for (const wf of wrongFlashes) if (now - wf.wall < 400) wrongSet.add(wf.midi);

    // note-state provider (feedBack-plugin-notedetect): reflect per-tine
    // judgment on the bar so hits/misses/held sustains light the physical tine.
    const nd = new Map(); // midi -> {class, alpha}
    if (typeof getNoteState === 'function') {
      const ndWin = 0.35;
      for (const n of (notes || [])) {
        if (n.t <= t + ndWin && (n.t + (n.sus || 0)) >= t - ndWin) {
          const st = getNoteState(n, n.t);
          if (st) nd.set(chartMidi(n), { c: st.state, a: st.alpha });
        }
      }
      for (const c of (chords || [])) {
        if (c.t <= t + ndWin && (c.t + (c.sus || 0)) >= t - ndWin) {
          for (const cn of (c.notes || [])) {
            const st = getNoteState(cn, c.t);
            if (st) nd.set(chartMidi(cn), { c: st.state, a: st.alpha });
          }
        }
      }
    }

    // Body
    const bodyG = ctx.createLinearGradient(0, barTop, 0, H);
    bodyG.addColorStop(0, '#191b2e');
    bodyG.addColorStop(1, '#0b0c16');
    ctx.fillStyle = bodyG;
    roundRect(ctx, padX, barTop - 2, W - padX * 2, barH + 4, 12);
    ctx.fill();
    ctx.strokeStyle = 'rgba(120,140,255,0.25)';
    ctx.lineWidth = 1;
    roundRect(ctx, padX, barTop - 2, W - padX * 2, barH + 4, 12);
    ctx.stroke();

    const laneW = (W - padX * 2) / TINE_MIDI.length;
    const tineTop = barTop + 6;
    const tineH = Math.max(14, barH - 14);

    // Optional thumb-region lane separation
    if (_cfg.showThumbLanes) {
      const cx = padX + laneW * 10 + laneW / 2;
      ctx.strokeStyle = 'rgba(255,255,255,0.10)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, barTop + 4);
      ctx.lineTo(cx, H - 4);
      ctx.stroke();
      // "L" / "R" thumb labels
      ctx.fillStyle = 'rgba(255,255,255,0.28)';
      ctx.font = 'bold 9px sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText('L thumb', padX + 4, barTop + 4);
      ctx.textAlign = 'right';
      ctx.fillText('R thumb', W - padX - 4, barTop + 4);
    }

    for (let i = 0; i < TINE_MIDI.length; i++) {
      const midi = TINE_MIDI[i];
      const x = padX + i * laneW;
      const slotActive = songActive.has(midi);
      const held = heldTines.has(midi);
      const isWrong = wrongSet.has(midi);
      const pressed = slotActive || held;

      const [nr, ng, nb] = neonRGB(midi);
      let fr, fg, fb;
      const bass = isBassTine(midi);
      const ndState = nd.get(midi);
      if (ndState && ndState.c === 'miss') { fr = 0.32; fg = 0.32; fb = 0.40; }
      else if (ndState && (ndState.c === 'hit' || ndState.c === 'active')) {
        // detection hit / held sustain — green hue with its alpha
        const a = ndState.c === 'active' && typeof ndState.a === 'number' ? ndState.a : 1;
        fr = 0.15 * (2 - a) + 0.2 * a; fg = 0.95; fb = 0.35;
      }
      else if (held && slotActive) { fr = 0.15; fg = 0.95; fb = 0.35; }
      else if (isWrong && held) { fr = 1; fg = 0.25; fb = 0.25; }
      else if (held) { fr = 0.25; fg = 0.5; fb = 0.95; }
      else if (slotActive) { fr = nr; fg = ng; fb = nb; }
      else {
        // idle: dimmed with a hint of its pitch colour; bass slightly warmer
        const dim = bass ? 0.30 : 0.16;
        fr = nr * dim; fg = ng * dim; fb = nb * dim;
        if (bass) { fr += 0.12; fg += 0.06; fb += 0.0; }
      }

      // Tine slot (vertical bar)
      const tw = laneW - Math.max(1, laneW * 0.12);
      const gradient = ctx.createLinearGradient(x, barTop, x + tw, barTop);
      gradient.addColorStop(0, rgbStr(Math.min(fr + 0.1, 1), Math.min(fg + 0.1, 1), Math.min(fb + 0.1, 1)));
      gradient.addColorStop(0.5, rgbStr(fr, fg, fb));
      gradient.addColorStop(1, rgbStr(fr * 0.7, fg * 0.7, fb * 0.7));
      ctx.fillStyle = gradient;
      roundRect(ctx, x + (laneW - tw) / 2, tineTop, tw, tineH, 3);
      ctx.fill();

      ctx.strokeStyle = 'rgba(10,12,22,0.6)';
      ctx.lineWidth = 1;
      roundRect(ctx, x + (laneW - tw) / 2, tineTop, tw, tineH, 3);
      ctx.stroke();

      // Pressed glow
      if (pressed) {
        ctx.shadowColor = rgbStr(fr, fg, fb);
        ctx.shadowBlur = 14;
        ctx.fillStyle = 'rgba(0,0,0,0)';
        roundRect(ctx, x + (laneW - tw) / 2, tineTop, tw, tineH, 3);
        ctx.fill();
        ctx.shadowBlur = 0;
      }

      // Tine cap (the metal tine tip)
      const capY = tineTop - 3;
      const capW = Math.max(1.5, laneW * 0.24);
      const capGrad = ctx.createLinearGradient(x, 0, x + capW, 0);
      capGrad.addColorStop(0, '#f2f4ff');
      capGrad.addColorStop(1, '#9aa0c0');
      ctx.fillStyle = capGrad;
      ctx.beginPath();
      ctx.moveTo(x + (laneW - capW) / 2, capY);
      ctx.lineTo(x + (laneW + capW) / 2, capY);
      ctx.lineTo(x + laneW / 2, capY - Math.min(8, laneW * 0.5));
      ctx.closePath();
      ctx.fill();

      // Label (letter+octave) plus kalimba-tab octave dots above/below when
      // showNoteDots is on. Shift the anchor up when there are below-dots so
      // they sit above the screen edge instead of clipping.
      const label = midiToName(midi);
      const fc = i % 12 === 0 ? 11 : isBassTine(midi) ? 13 : 7; // C/B anchors
      ctx.fillStyle = pressed ? 'rgba(0,0,0,0.7)' : 'rgba(255,255,255,0.55)';
      const lfs = Math.min(9, laneW * 0.5);
      ctx.font = `bold ${lfs}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'bottom';
      const oct = Math.floor(midi / 12) - 1;
      const above = _cfg.showNoteDots && oct > 4 ? oct - 4 : 0;
      const below = _cfg.showNoteDots && oct < 4 ? 4 - oct : 0;
      const cx = x + laneW / 2;
      let by = H - 4;
      if (below > 0) {
        const dotR = Math.max(1.2, lfs * 0.18);
        const dotGap = dotR * 2 + lfs * 0.12;
        const dotPad = lfs * 0.18;
        by = H - 6 - (dotPad + (below - 1) * dotGap + dotR);
      }
      ctx.fillText(label, cx, by);
      if (above > 0 || below > 0) {
        const dotR = Math.max(1.2, lfs * 0.18);
        const dotGap = dotR * 2 + lfs * 0.12;
        const dotPad = lfs * 0.18;
        const half = lfs / 2;
        ctx.beginPath();
        for (let i = 0; i < above; i++) {
          const y = by - half - dotPad - i * dotGap;
          ctx.moveTo(cx + dotR, y);
          ctx.arc(cx, y, dotR, 0, Math.PI * 2);
        }
        for (let i = 0; i < below; i++) {
          const y = by + dotPad + i * dotGap;
          ctx.moveTo(cx + dotR, y);
          ctx.arc(cx, y, dotR, 0, Math.PI * 2);
        }
        ctx.fill();
      }
    }
  }

  function roundRect(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.lineTo(x + w - r, y);
    c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r);
    c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h);
    c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r);
    c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }

  // Note-name label with kalimba-tab octave dots: one dot ABOVE the name per
  // octave above C4 (C5 -> C° , C6 -> C°°), one dot BELOW per octave below C4
  // (B3 -> B̥, A3 -> Ḁ̥ ...), plus the octave number (midiToName). Drawn on a
  // rounded backing plate sized to include the dot bands so it stays legible.
  function drawNoteLabel(ctx, midi, cx, cy, fontSize) {
    const name = midiToName(midi);
    const oct = Math.floor(midi / 12) - 1;
    const above = oct > 4 ? oct - 4 : 0;
    const below = oct < 4 ? 4 - oct : 0;
    const withDots = _cfg.showNoteDots;

    ctx.font = `bold ${fontSize}px sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(name).width;
    const padX = fontSize * 0.4;
    const padY = fontSize * 0.25;

    let topBand = 0, botBand = 0;
    if (withDots) {
      const dotR = Math.max(1.4, fontSize * 0.18);
      const dotGap = dotR * 2 + fontSize * 0.12;
      const dotPad = fontSize * 0.18;
      if (above > 0) topBand = dotPad + (above - 1) * dotGap + dotR;
      if (below > 0) botBand = dotPad + (below - 1) * dotGap + dotR;
    }
    const half = fontSize / 2;
    const topY = cy - (half + topBand) - padY;
    const botY = cy + (half + botBand) + padY;

    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    roundRect(ctx, cx - tw / 2 - padX, topY,
      tw + padX * 2, botY - topY, Math.min(3, fontSize * 0.28));
    ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(name, cx, cy);

    if (withDots && (above > 0 || below > 0)) {
      const dotR = Math.max(1.4, fontSize * 0.18);
      const dotGap = dotR * 2 + fontSize * 0.12;
      const dotPad = fontSize * 0.18;
      ctx.beginPath();
      for (let i = 0; i < above; i++) {
        const y = cy - half - dotPad - i * dotGap;
        ctx.moveTo(cx + dotR, y);
        ctx.arc(cx, y, dotR, 0, Math.PI * 2);
      }
      for (let i = 0; i < below; i++) {
        const y = cy + half + dotPad + i * dotGap;
        ctx.moveTo(cx + dotR, y);
        ctx.arc(cx, y, dotR, 0, Math.PI * 2);
      }
      ctx.fill();
    }
  }

  function drawAccuracyHUD(W) {
    const total = hits + misses;
    const pct = total > 0 ? Math.round((hits / total) * 100) : 0;
    const text = `Kalimba  •  Accuracy ${pct}%  •  Streak ${streak}  •  Best ${bestStreak}  •  ${hits}/${total}`;
    ctx.font = 'bold 11px sans-serif';
    const tw = ctx.measureText(text).width;
    const hudW = tw + 24;
    const hudX = (W - hudW) / 2;
    ctx.fillStyle = 'rgba(8,8,20,0.75)';
    roundRect(ctx, hudX, 8, hudW, 22, 6);
    ctx.fill();
    ctx.fillStyle = pct >= 80 ? '#3ee87a' : pct >= 50 ? '#ffcf4d' : '#ff6a50';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, W / 2, 19);
  }

  function drawLoading(W, H) {
    ctx.fillStyle = 'rgba(5,5,9,0.6)';
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = 'bold 14px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('♩ Kalimba highway…', W / 2, H / 2 - 10);
  }

  return instance;
}

// ---------------------------------------------------------------------------
// Idempotent global registration: re-hydration must not double-swap the Host's
// renderer or install duplicate listeners.
// ---------------------------------------------------------------------------
const GLOBAL = (window.__feedBackKalimbaHighway ||= { installed: false, impl: null });

if (!GLOBAL.installed) {
  GLOBAL.installed = true;
  GLOBAL.impl = { createFactory };
  // Register the factory the Host looks for.
  window.feedBackViz_kalimba_highway = createFactory;
}
