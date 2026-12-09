// Orbsurv Rail Simulation Module
// Extracted and adapted from the complete HTML demo

// HTML escape helper
const esc = s => String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');

// Config
const CONFIG = Object.freeze({
    limits: { vmax: 0.8, amax: 1.8, jmax: 12.0 }, // Snappier movement
    patrol: [0.08, 0.36, 0.64, 0.92],
    quietHours: { start: 22, end: 7 },
    fov: { scan: 0.22, focus: 0.14 },
    ring: { seconds: 12, fps: 2 },
    nn: { hidden: 12, epochs: 15, lr: 0.05, synth: 800 },
    ui: { vignette: true, maxCandidates: 6 }
});

// Tiny pub/sub store
const createStore = (initial) => {
    let state = structuredClone(initial);
    const subs = new Set();
    return {
        get: () => state,
        set: (patch) => { state = { ...state, ...patch }; subs.forEach(fn => fn(state)); },
        update: (fn) => { state = fn(state); subs.forEach(s => s(state)); },
        sub: (fn) => { subs.add(fn); return () => subs.delete(fn); }
    };
};

const createInitialAppState = () => ({
    world: { width: 1, objects: [], time: 0, doorX: 0.86, pet: null },
    recorder: { moments: [], tracking: false, cur: null },
    tracks: new Map(),
    ring: [],
    faults: { code: null, since: 0 },
    NN: null
});

const createInitialStoreState = () => ({
    mode: 'scan', speed: 1, pos: 0.1, delayedPos: 0.1, fovW: CONFIG.fov.scan,
    target: 0.9, dir: 1, railW: 0, heat: true, motion: true, ai: false,
    patrolIdx: 0, focusTime: 0, _v: 0, _a: 0, nn: false, chaos: 0
});

let appState = createInitialAppState();
const store = createStore(createInitialStoreState());

// Utilities
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const lerp = (a, b, t) => a + (b - a) * t;
const nowStr = () => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const isQuietHours = () => {
    const h = (new Date()).getHours();
    const { start, end } = CONFIG.quietHours;
    return (h >= start || h < end);
};

// Zones
const ZONES = [
    { name: 'Dock', poly: [0.80, 0.95], priority: +2, quietIgnore: false },
    { name: 'Aisle', poly: [0.40, 0.72], priority: +0, quietIgnore: true }
];
const zoneAt = (x) => ZONES.find(z => x >= z.poly[0] && x <= z.poly[1]);

// Neural Network
class TinyMLP {
    constructor(inDim, hidden = 8) {
        this.inDim = inDim;
        this.h = hidden;
        const r = () => (Math.random() * 2 - 1) * 0.2;
        this.W1 = Array.from({ length: hidden }, () => Array.from({ length: inDim }, r));
        this.b1 = Array.from({ length: hidden }, r);
        this.W2 = Array.from({ length: hidden }, r);
        this.b2 = r();
    }
    static sigmoid(x) { return 1 / (1 + Math.exp(-x)); }
    static relu(x) { return x > 0 ? x : 0; }
    forward(x) {
        const h = new Array(this.h);
        for (let i = 0; i < this.h; i++) {
            let s = this.b1[i];
            const w = this.W1[i];
            for (let j = 0; j < this.inDim; j++) s += w[j] * x[j];
            h[i] = TinyMLP.relu(s);
        }
        let y = this.b2;
        for (let i = 0; i < this.h; i++) y += this.W2[i] * h[i];
        return { h, y: TinyMLP.sigmoid(y) };
    }
    trainStep(x, target, lr = 0.02) {
        const { h, y } = this.forward(x);
        const dy = y - target;
        for (let i = 0; i < this.h; i++) {
            this.W2[i] -= lr * dy * h[i];
        }
        this.b2 -= lr * dy;
        for (let i = 0; i < this.h; i++) {
            const reluGrad = h[i] > 0 ? 1 : 0;
            const dHi = dy * this.W2[i] * reluGrad;
            for (let j = 0; j < this.inDim; j++) {
                this.W1[i][j] -= lr * dHi * x[j];
            }
            this.b1[i] -= lr * dHi;
        }
        return y;
    }
    predict(x) { return this.forward(x).y; }
}

const featuresFor = (o, ctx) => {
    const cls = o.cls || o.type || 'unknown';
    const oneHot = [cls === 'person' ? 1 : 0, cls === 'animal' ? 1 : 0, (cls === 'box' || cls === 'package') ? 1 : 0];
    const conf = clamp(o.conf ?? 0, 0, 1);
    const heat = clamp(o.heat ?? 0, 0, 1);
    const z = zoneAt(o.x);
    const zonePriority = z ? (z.priority || 0) : 0;
    const quiet = isQuietHours() ? 1 : 0;
    const vxAbs = Math.min(1, Math.abs(o.vx || 0) / 0.12);
    const fovDist = Math.min(1, Math.abs((o.x || 0) - ctx.pos) / Math.max(0.001, store.get().fovW * 0.5));
    return [...oneHot, conf, heat, zonePriority, quiet, vxAbs, fovDist];
};

const makeSyntheticSet = (n = CONFIG.nn.synth) => {
    const X = [], Y = [];
    for (let i = 0; i < n; i++) {
        const clsPick = Math.random();
        const cls = clsPick < 0.5 ? 'person' : (clsPick < 0.75 ? 'box' : 'animal');
        const conf = Math.random() * 0.5 + (cls === 'person' ? 0.4 : 0.2);
        const heat = Math.random() * 0.5 + (cls === 'person' ? 0.3 : 0.1);
        const x = Math.random();
        const vx = (Math.random() - 0.5) * 0.12;
        const z = zoneAt(x);
        const quiet = Math.random() < 0.35 ? 1 : 0;
        const ctxPos = Math.random();
        const fovW = Math.random() * 0.12 + 0.12;
        const fovDist = Math.min(1, Math.abs(x - ctxPos) / Math.max(0.001, fovW * 0.5));
        let score = 0;
        score += (cls === 'person') ? 1.2 : 0;
        score += (cls === 'box') ? 0.2 : 0;
        score += (cls === 'animal') ? 0.4 : 0;
        if (z && z.name === 'Dock') score += 0.6;
        if (quiet && z && z.name === 'Aisle' && cls !== 'person') score -= 1.0;
        score += 0.6 * conf + 0.3 * heat;
        score += 0.2 * (1 - fovDist);
        score -= 0.1 * Math.abs(vx) / 0.12;
        const target = score > 1.2 ? 1 : 0;
        const fx = [cls === 'person' ? 1 : 0, cls === 'animal' ? 1 : 0, cls === 'box' ? 1 : 0, conf, heat, z ? (z.priority || 0) : 0, quiet, Math.min(1, Math.abs(vx) / 0.12), fovDist];
        X.push(fx);
        Y.push(target);
    }
    return { X, Y };
};

const trainNN = () => {
    const inDim = 9;
    appState.NN = new TinyMLP(inDim, CONFIG.nn.hidden);
    const { X, Y } = makeSyntheticSet();
    for (let e = 0; e < CONFIG.nn.epochs; e++) {
        for (let i = 0; i < X.length; i++) {
            appState.NN.trainStep(X[i], Y[i], CONFIG.nn.lr);
        }
    }
    console.debug('[NN] trained', X.length, 'samples');
};

const nnScore = (o) => {
    if (!appState.NN) return 0;
    const x = featuresFor(o, { pos: store.get().delayedPos });
    const base = appState.NN.predict(x);
    const c = store.get().chaos;
    if (c <= 0) return base;
    const rnd = Math.random();
    const inv = 1 - base;
    return base * (1 - c) + c * (0.6 * rnd + 0.4 * inv);
};

// Day log
const dayLog = [];
const logEvent = (kind, details = {}) => {
    const entry = { t: nowStr(), kind, sev: details?.sev || 'info', ...details };
    dayLog.push(entry);
    if (dayLog.length > 600) dayLog.shift();
};

// Ring buffer
let lastThumb = 0;
const captureThumb = (canvas) => {
    if (!canvas || !canvas.width || !canvas.height) return '';
    const w = 160, h = Math.round((canvas.height / canvas.width) * w);
    if (isNaN(h) || h <= 0) return '';
    const off = document.createElement('canvas');
    off.width = w;
    off.height = h;
    const ctx = off.getContext('2d');
    if (!ctx) return '';
    ctx.drawImage(canvas, 0, 0, w, h);
    return off.toDataURL('image/jpeg', 0.7);
};
const tickRing = (dt, canvas) => {
    const t = performance.now();
    if (t - lastThumb > 1000 / CONFIG.ring.fps) {
        lastThumb = t;
        appState.ring.push({ t, data: captureThumb(canvas) });
        const oldest = t - CONFIG.ring.seconds * 1000;
        while (appState.ring.length && appState.ring[0].t < oldest) appState.ring.shift();
    }
};

// Recorder
const startMoment = (obj) => {
    if (appState.recorder.tracking) return;
    appState.recorder.tracking = true;
    appState.recorder.cur = {
        startPos: store.get().pos, t0: performance.now(),
        classes: [obj.cls || obj.type], maxConf: obj.conf || 0,
        id: obj.id || null, preRoll: appState.ring.slice(), frames: []
    };
};
const updateMoment = (obj) => {
    if (!appState.recorder.tracking || !appState.recorder.cur) return;
    const cur = appState.recorder.cur;
    cur.classes.push(obj.cls || obj.type);
    cur.maxConf = Math.max(cur.maxConf, obj.conf || 0);
    if (Math.random() < 0.06) cur.frames.push({ t: performance.now(), data: captureThumb(DOM.feedCanvas) });
};
const endMoment = () => {
    if (!appState.recorder.tracking || !appState.recorder.cur) return;
    const cur = appState.recorder.cur;
    cur.t1 = performance.now();
    cur.endPos = store.get().pos;
    cur.classes = Array.from(new Set(cur.classes));
    cur.postRoll = appState.ring.slice();
    appState.recorder.moments.push(cur);
    appState.recorder.tracking = false;
    appState.recorder.cur = null;
};

// Tracking
let nextId = 1;
const matchTrack = (x, cls) => {
    let best = null, bestD = 0.04;
    const now = performance.now();
    for (const [id, t] of appState.tracks) {
        if (now - t.lastSeen > 2500) {
            appState.tracks.delete(id);
            continue;
        }
        const d = Math.abs(t.x - x) + (t.cls === cls ? 0 : 0.01);
        if (d < bestD) {
            bestD = d;
            best = { id, t };
        }
    }
    return best?.id || null;
};
const touchTrack = (id, x, cls, conf) => appState.tracks.set(id, { x, cls, conf, lastSeen: performance.now() });

// Physics
const edgeLimitedVmax = (x) => {
    const edge = Math.min(x, 1 - x);
    const scale = clamp(edge / 0.10, 0.25, 1);
    return CONFIG.limits.vmax * scale * store.get().speed;
};
const stepKinematics = (target, dt) => {
    if (appState.faults.code) return;
    const s = store.get();
    const dx = target - s.pos;
    const dir = Math.sign(dx) || 1;
    const desiredA = dir * CONFIG.limits.amax * s.speed;
    const da = clamp(desiredA - s._a, -CONFIG.limits.jmax * dt, CONFIG.limits.jmax * dt);
    let _a = s._a + da;
    const vmaxLocal = edgeLimitedVmax(s.pos);
    let _v = clamp(s._v + _a * dt, -vmaxLocal, vmaxLocal);
    if (Math.abs(dx) < Math.abs(_v * dt)) {
        _v = dx / dt;
        _a = 0;
    }
    store.set({ pos: clamp(s.pos + _v * dt, 0.0, 1.0), _v, _a });
};

// Watchdog
let targetDemandTimer = 0;
const watchdog = (dt) => {
    if (appState.faults.code) return;
    const s = store.get();
    const demand = Math.abs(s.target - s.pos);
    targetDemandTimer = demand > 0.12 ? targetDemandTimer + dt : 0;
    if (targetDemandTimer > 2.0) {
        appState.faults.code = 'E201_STALL';
        appState.faults.since = performance.now();
        logEvent('fault', { sev: 'error', msg: 'stall detected: demand > capability', type: appState.faults.code });
    }
};

// Rules engine
let rulesEnabled = true;
const applyRules = (cands) => {
    if (!cands?.length) return cands;
    const s = store.get();
    if (s.nn && appState.NN) {
        for (const c of cands) {
            c.score = nnScore(c);
        }
        cands.sort((a, b) => (b.score || 0) - (a.score || 0));
        return cands;
    }
    if (!rulesEnabled) return cands;
    const quiet = isQuietHours();
    for (const c of cands) {
        const z = zoneAt(c.x);
        // Sensor Fusion Score: Combine Confidence + Heat + Priority Class + Zone
        const classWeight = (c.cls === 'person' || c.cls === 'unknown') ? 0.45 : (c.cls === 'animal' ? 0.15 : 0.1);
        const heatWeight = (c.heat || 0) * 0.3; // Give heat sensing significant weight

        c.score = (c.conf || 0) * 0.4 + heatWeight + classWeight + (z ? z.priority * 0.15 : 0);

        if (quiet && z && z.quietIgnore && (c.cls !== 'person')) c.score -= 2.0;
        if (z && z.name === 'Dock' && c.cls === 'box') c.score += 0.5;
    }
    cands.sort((a, b) => (b.score || 0) - (a.score || 0));
    return cands;
};

// Event spawning
const spawnEvent = (kind, absX, absY, DOM) => {
    const rail = DOM.rail;
    const stage = DOM.stage;
    const rect = stage.getBoundingClientRect();
    const r = rail.getBoundingClientRect();
    const vx = absX ?? (r.left + Math.random() * r.width);
    const vy = absY ?? (rect.top + 40 + Math.random() * Math.max(20, rect.height - 80));
    const norm = clamp((vx - r.left) / r.width, 0, 1);
    const leftPx = (r.left - rect.left) + norm * r.width;
    const topPx = vy - rect.top;

    const dot = document.createElement('div');
    dot.style.cssText = 'position:absolute;width:10px;height:10px;border-radius:50%;box-shadow:0 0 12px rgba(255,93,115,.7)';
    dot.style.left = (leftPx - 5) + 'px';
    dot.style.top = (topPx - 5) + 'px';
    dot.style.background = '#ff5d73';
    dot.style.animation = 'orbsurv-dot-pop .25s ease-out both';
    dot.style.zIndex = '100';
    stage.appendChild(dot);
    setTimeout(() => dot.remove(), 900);

    let cls = 'unknown', conf = 0.6 + Math.random() * 0.35;
    if (kind === 'motion') {
        const rdm = Math.random();
        cls = rdm < 0.5 ? 'animal' : (rdm < 0.8 ? 'box' : 'person');
        if (cls === 'person') conf = 0.75 + Math.random() * 0.2;
    } else if (kind === 'manual') {
        cls = 'poi';
        conf = 0.9;
    }

    addMotion(norm, cls, conf);
    if (store.get().ai && cls === 'person') {
        store.set({ target: norm, mode: 'focus', focusTime: 1.6 });
    }
    logEvent('event', { type: cls, x: norm, msg: kind, conf: conf.toFixed(2) });
};

const addMotion = (x, cls, conf) => {
    const id = matchTrack(x, cls) || nextId++;
    appState.world.objects.push({
        id, type: 'motion', x, vx: (Math.random() - 0.5) * 0.08, y: 0.5, r: 0.02,
        cls: cls || 'unknown', heat: cls === 'person' ? 0.7 : 0.3,
        conf: conf ?? (0.6 + Math.random() * 0.35), life: 1.8
    });
    touchTrack(id, x, cls, conf);
};

const addPackage = (x) => {
    spawnHandCarrier(x);
    const id = matchTrack(x, 'box') || nextId++;
    appState.world.objects.push({
        id, type: 'package', x, y: 0.65, w: 0.08, h: 0.06, vx: -0.06, heat: 0.4, conf: 0.7, life: 10
    });
    touchTrack(id, x, 'box', 0.7);
    logEvent('event', { type: 'box', id, x, msg: 'unattended object', conf: 0.70 });
};

const spawnHandCarrier = (x) => {
    const id = matchTrack(x, 'hand') || nextId++;
    appState.world.objects.push({
        id, type: 'hand', x: x + 0.04, vx: 0.10, y: 0.58, life: 1.0, heat: 0.9, conf: 0.8
    });
    touchTrack(id, x, 'hand', 0.8);
    logEvent('event', { type: 'hand', id, msg: 'person detected', conf: 0.80 });
};

const ensurePet = () => {
    if (appState.world.pet) return;
    const id = nextId++;
    appState.world.pet = {
        id, type: 'motion', cls: 'animal', x: 0.3, vx: 0, y: 0.5, heat: 0.5, conf: 0.65, life: 9999
    };
    appState.world.objects.push(appState.world.pet);
    touchTrack(id, 0.3, 'animal', 0.65);
};

// Scenarios
let scenarioTimer = null;
const runScenario = (steps) => {
    if (scenarioTimer) {
        clearInterval(scenarioTimer);
        scenarioTimer = null;
    }
    let idx = 0, t = 0;
    const tick = () => {
        t += 0.1;
        const cur = steps[Math.min(idx - 1, steps.length - 1)];
        if (cur && t > (cur.wait || 1)) step();
    };
    const step = () => {
        if (idx >= steps.length) {
            clearInterval(scenarioTimer);
            scenarioTimer = null;
            return;
        }
        const s = steps[idx++];
        t = 0;
        if (s.mode) store.set({ mode: s.mode });
        if (s.focus !== undefined) store.set({ target: clamp(s.focus, 0, 1), focusTime: s.dwell || 1.2 });
        if (s.event) {
            for (let j = 0; j < (s.count || 1); j++) {
                setTimeout(() => spawnEvent(s.event, null, null, DOM), (j * 120));
            }
        }
        if (s.drop) addPackage(s.drop);
    };
    step();
    scenarioTimer = setInterval(tick, 100);
};

// Privacy masks
const masks = [];
let maskEditing = false, dragStart = null;

// Canvas rendering
const roundRect = (ctx, x, y, w, h, r, fill, stroke) => {
    if (w < 2 * r) r = w / 2;
    if (h < 2 * r) r = h / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    if (fill) ctx.fill();
    if (stroke) ctx.stroke();
};

let DOM = {};
let animationFrameId = null;
let lastTime = performance.now();
let fps = 0, fpsA = 0;
let simulationActive = false;
let cleanupFns = [];
let resizeObserver = null;
let intersectionObserver = null;
let unsubscribeStore = null;

const resetRuntimeState = () => {
    appState = createInitialAppState();
    store.set(createInitialStoreState());
    masks.length = 0;
    maskEditing = false;
    dragStart = null;
    rulesEnabled = true;
    dayLog.length = 0;
    lastThumb = 0;
    targetDemandTimer = 0;
    nextId = 1;
    DOM = {};
    fps = 0;
    fpsA = 0;
};

const addCleanup = (fn) => {
    cleanupFns.push(fn);
};

const bindListener = (target, eventName, handler, options) => {
    if (!target) return;
    target.addEventListener(eventName, handler, options);
    addCleanup(() => target.removeEventListener(eventName, handler, options));
};

const drawFeed = (dt, canvas, ctx) => {
    const rect = canvas.getBoundingClientRect();
    const w = rect.width, h = 160;
    ctx.clearRect(0, 0, w, h);

    // Latency & FOV
    const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const baseLatency = prefersReducedMotion ? 0.06 : 0.14 + 0.06 * Math.sin(appState.world.time);
    const a = clamp(dt / baseLatency, 0, 1);
    const s = store.get();
    const delayedPos = lerp(s.delayedPos, s.pos, a);
    const targetW = s.mode === 'focus' ? CONFIG.fov.focus : CONFIG.fov.scan;
    const fovW = lerp(s.fovW, targetW, 0.08);
    store.set({ delayedPos, fovW });

    // Background
    const day = (Math.sin(appState.world.time * 0.05) + 1) / 2;
    const base = lerp(16, 36, day) + (s.mode === 'focus' ? 8 : 0);
    ctx.fillStyle = `rgba(${base},${base + 5},${base + 10},0.45)`;
    ctx.fillRect(0, 0, w, h);

    // Lines
    ctx.save();
    ctx.fillStyle = `rgba(255,255,255,${lerp(0.02, 0.06, day).toFixed(3)})`;
    for (let i = 0; i < 6; i++) {
        const y = lerp(40, h - 30, i / 5);
        ctx.fillRect(0, y, w, 1);
    }
    ctx.restore();

    const cx = lerp(60, w - 60, delayedPos);
    const leftF = delayedPos - fovW * 0.5;
    const rightF = delayedPos + fovW * 0.5;

    // Door
    const doorXPix = lerp(0, w, appState.world.doorX);
    ctx.fillStyle = '#2d3748';
    ctx.fillRect(doorXPix - 10, h * 0.42, 20, 50);
    ctx.fillStyle = '#475569';
    ctx.fillRect(doorXPix - 11, h * 0.42, 2, 50);

    // Update objects
    appState.world.time += dt;
    const objs = [];
    for (const o of appState.world.objects) {
        const oo = o;
        if (oo.type === 'package') {
            oo.x += (oo.vx || -0.06) * dt;
            oo.life -= dt;
            touchTrack(oo.id, oo.x, 'box', oo.conf || 0.7);
        }
        if (oo.type === 'motion') {
            if (oo.cls === 'animal') oo.vx = 0.06 * Math.sin(appState.world.time * 0.6);
            oo.x += (oo.vx || 0) * dt;
            oo.conf = clamp((oo.conf || 0.6) - 0.04 * dt, 0, 1);
            oo.heat = clamp((oo.heat || 0.3) - 0.02 * dt + (s.heat ? 0.01 * dt : 0), 0, 1);
            if (oo.conf > 0.55 && oo.heat > 0.7 && oo.cls !== 'person') {
                oo.cls = 'person';
                oo.conf = Math.max(oo.conf, 0.75);
            }
            oo.life -= dt;
            touchTrack(oo.id, oo.x, oo.cls, oo.conf);
        }
        if (oo.type === 'hand') {
            oo.x += (oo.vx || 0.1) * dt;
            oo.life -= dt * 1.3;
            touchTrack(oo.id, oo.x, 'hand', oo.conf || 0.8);
        }
        if (oo.life > 0) objs.push(oo);
    }
    appState.world.objects = objs;

    // Draw visible objects
    for (const o of appState.world.objects) {
        if (o.x < leftF || o.x > rightF) continue;
        const xPix = lerp(0, w, o.x);
        if (o.type === 'package') {
            const y = lerp(h * 0.55, h * 0.75, 1.0);
            ctx.fillStyle = 'rgba(0,0,0,.35)';
            ctx.beginPath();
            ctx.ellipse(xPix, y + 16, 28, 10, 0, 0, Math.PI * 2);
            ctx.fill();
            ctx.fillStyle = '#caa46a';
            ctx.strokeStyle = '#9a7b46';
            ctx.lineWidth = 2;
            roundRect(ctx, xPix - 30, y - 40, 60, 40, 6, true, true);
            ctx.fillStyle = 'rgba(255,255,255,.5)';
            ctx.fillRect(xPix - 6, y - 40, 12, 40);
        } else {
            const rs = clamp((o.vx || 0) * 260, -10, 10);
            const y = h * 0.58 + (rs * 0.15);
            const r = o.cls === 'person' ? 13 : 11;
            const hue = o.cls === 'person' ? 200 : (o.cls === 'animal' ? 120 : 40);
            ctx.fillStyle = `hsla(${hue},70%,60%,0.28)`;
            ctx.beginPath();
            ctx.arc(xPix, y, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.font = '10px Inter';
            ctx.fillStyle = 'rgba(255,255,255,.85)';
            ctx.fillText(`${o.cls || o.type} ${(o.conf || 0).toFixed(2)} id:${o.id}`, xPix - 30, y - 16);
        }
    }

    // Masks
    if (masks.length) {
        ctx.save();
        ctx.fillStyle = 'rgba(0,0,0,0.85)';
        masks.forEach(m => {
            const a = lerp(0, w, m.a), b = lerp(0, w, m.b);
            ctx.fillRect(a, 0, b - a, h);
        });
        ctx.restore();
    }

    // Noise
    for (let i = 0; i < 6; i++) {
        const nx = Math.random() * w, ny = Math.random() * h * 0.8;
        ctx.fillStyle = `rgba(255,255,255,${Math.random() * 0.02})`;
        ctx.fillRect(nx, ny, 1, 1);
    }

    // Reticle
    ctx.strokeStyle = 'rgba(255,255,255,.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, h * 0.6, 18, 0, Math.PI * 2);
    ctx.stroke();

    // HUD text
    const mm = Math.floor(appState.world.time / 60).toString().padStart(2, '0');
    const ss = Math.floor(appState.world.time % 60).toString().padStart(2, '0');
    const visible = appState.world.objects.filter(o => o.x >= leftF && o.x <= rightF && o.type !== 'hand');
    const best = visible.slice().sort((a, b) => (b.cls === 'person') - (a.cls === 'person') || (b.conf || 0) - (a.conf || 0))[0];
    const z = zoneAt(delayedPos);
    let status = appState.faults.code ? `FAULT ${appState.faults.code}` : (best ? (s.focusTime > 0 ? `LOCK-ON: ${best.cls} [id:${best.id}]` : `TRACKING: ${best.cls} [id:${best.id}]`) : 'READY // SCANNING');
    if (z) {
        status += ` | ZONE: ${z.name.toUpperCase()}`;
        if (isQuietHours() && z.quietIgnore) status += ' [QUIET]';
    }
    const nnTag = s.nn ? ' | NN_COGNITION' : '';
    const chaosTag = s.chaos > 0 ? ` | NOISE:${(s.chaos * 100).toFixed(0)}%` : '';
    if (DOM.feedHUD) {
        DOM.feedHUD.textContent = `${mm}:${ss} | ${s.mode.toUpperCase()}${s.ai ? ' | AI_DRIVEN' : ''}${nnTag}${chaosTag} | ${status}`;
    }

    if (best && (s.mode === 'focus' || s.ai)) {
        if (!appState.recorder.tracking) startMoment(best);
        else updateMoment(best);
    } else if (appState.recorder.tracking) {
        endMoment();
    }
    tickRing(dt, canvas);
};

const placeCar = () => {
    const s = store.get();
    const railRect = DOM.rail.getBoundingClientRect();
    const stageRect = DOM.stage.getBoundingClientRect();
    const offsetWithinStage = DOM.rail.offsetLeft;
    const x = offsetWithinStage + s.pos * s.railW;
    DOM.car.style.left = x + 'px';
    const open = s.focusTime > 0 ? 0.55 : 1;
    DOM.beam.style.borderLeftWidth = (220 * open) + 'px';
    DOM.beam.style.borderRightWidth = (220 * open) + 'px';
    DOM.beam.style.animation = s.focusTime > 0 ? 'orbsurv-beam-flicker 1.2s ease-in-out infinite' : 'none';
    DOM.beamGlow.style.opacity = s.focusTime > 0 ? 0.6 : 0.35;
    const hitX = (railRect.left - stageRect.left) + s.pos * railRect.width;
    DOM.floor.style.left = hitX + 'px';
};

const drawTicks = () => {
    DOM.rail.querySelectorAll('.orbsurv-tick').forEach(el => el.remove());
    const step = 64;
    const r = DOM.rail.getBoundingClientRect();
    const n = Math.floor(r.width / step);
    for (let i = 0; i <= n; i++) {
        const d = document.createElement('div');
        d.className = 'orbsurv-tick';
        d.style.left = (i * step) + 'px';
        DOM.rail.appendChild(d);
    }
};

const layout = () => {
    const r = DOM.rail.getBoundingClientRect();
    store.update(s => ({ ...s, railW: r.width }));
    drawTicks();
    placeCar();
    const canvas = DOM.feedCanvas;
    if (canvas) {
        const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
        const rect = canvas.getBoundingClientRect();
        canvas.width = Math.round(rect.width * dpr);
        canvas.height = Math.round(rect.height * dpr);
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
};

const renderCandidates = (list = []) => {
    if (!DOM.candList) return;
    DOM.candList.innerHTML = '';
    if (!list.length) {
        const p = document.createElement('div');
        p.className = 'orbsurv-ops hint';
        p.textContent = 'No candidates in FOV.';
        DOM.candList.appendChild(p);
        return;
    }
    list.slice(0, CONFIG.ui.maxCandidates).forEach((c, i) => {
        const wrap = document.createElement('div');
        wrap.className = 'orbsurv-ops cand';
        const z = zoneAt(c.x);
        const zName = z ? z.name : 'n/a';
        const score = (c.score ?? 0).toFixed(2);
        wrap.innerHTML = `
                <div class="orbsurv-row" style="justify-content:space-between">
                    <div><b>#${i + 1}</b> ${c.cls || c.type} <span class="orbsurv-ops meta">id:${c.id}</span></div>
                    <div class="orbsurv-ops meta">x:${(c.x || 0).toFixed(2)}</div>
                </div>
                <div class="orbsurv-ops meta">conf:${(c.conf || 0).toFixed(2)} | heat:${(c.heat || 0).toFixed(2)} | zone:${zName}</div>
                <div class="orbsurv-ops bar" aria-label="score"><span style="width:${clamp((c.score || 0), 0, 1) * 100}%"></span></div>
                <div class="orbsurv-ops meta">score:${score}${store.get().nn ? ' (NN)' : ' (rules)'} </div>
            `;
        DOM.candList.appendChild(wrap);
    });
};

const mirrorButtons = () => {
    const s = store.get();
    const on = (b, active) => {
        if (!b) return;
        b.classList.toggle('active', active);
        b.setAttribute('aria-pressed', String(active));
    };
    on(DOM.btnScan, s.mode === 'scan');
    on(DOM.btnPatrol, s.mode === 'patrol');
    on(DOM.btnFocus, s.mode === 'focus');
    if (DOM.btnHeat) DOM.btnHeat.setAttribute('aria-pressed', String(s.heat));
    if (DOM.btnMotion) DOM.btnMotion.setAttribute('aria-pressed', String(s.motion));
    if (DOM.btnZones) DOM.btnZones.setAttribute('aria-pressed', String(rulesEnabled));
    if (DOM.btnAi) {
        DOM.btnAi.setAttribute('aria-pressed', String(s.ai));
        DOM.btnAi.textContent = s.ai ? 'Stop AI Mode' : 'Start AI Mode';
    }
    if (DOM.btnNN) {
        DOM.btnNN.setAttribute('aria-pressed', String(s.nn));
        DOM.btnNN.textContent = s.nn ? 'NN On' : 'NN';
    }
    if (DOM.modeLabel) DOM.modeLabel.textContent = `mode: ${s.mode}`;
    if (DOM.opMode) DOM.opMode.textContent = s.mode;
    if (DOM.opAI) DOM.opAI.textContent = s.ai ? 'on' : 'off';
    if (DOM.opNN) DOM.opNN.textContent = s.nn ? 'on' : 'off';
};

const loop = (now) => {
    if (!simulationActive) return;

    try {
        const dt = Math.min(0.033, (now - lastTime) / 1000);
        lastTime = now;
        const inst = 1 / Math.max(dt, 1e-6);
        fpsA = fpsA ? lerp(fpsA, inst, 0.1) : inst;
        fps = Math.round(fpsA);

        const s = store.get();

        // Random events
        if (s.heat || s.motion) {
            if (Math.random() < dt * (s.heat ? 0.35 : 0)) spawnEvent('heat', null, null, DOM);
            if (Math.random() < dt * (s.motion ? 0.50 : 0)) spawnEvent('motion', null, null, DOM);
        }
        if (s.focusTime > 0) store.set({ focusTime: s.focusTime - dt });

        // Target selection
        if (s.focusTime > 0) {
            // hold
        } else if (s.ai) {
            const left = s.delayedPos - s.fovW * 0.5;
            const right = s.delayedPos + s.fovW * 0.5;

            // Sensor Fusion Logic: Sense objects outside FOV if they are high priority
            const allVisible = appState.world.objects.filter(o => o.type !== 'hand');
            const ranked = applyRules(allVisible.slice());
            renderCandidates(ranked.filter(o => o.x >= left && o.x <= right));

            const topTarget = ranked[0];
            if (topTarget) {
                // If target is high priority (person/unknown), snap focused attention
                const isHighPriority = topTarget.cls === 'person' || topTarget.cls === 'unknown';
                const targetMode = isHighPriority ? 'focus' : 'scan';
                store.set({
                    target: clamp(topTarget.x, 0.02, 0.98),
                    mode: targetMode,
                    focusTime: isHighPriority ? 2.0 : 0
                });
            } else {
                const goal = CONFIG.patrol[s.patrolIdx];
                const stepDone = Math.abs(s.pos - goal) < 0.012;
                store.set({
                    mode: 'patrol', target: goal,
                    patrolIdx: stepDone ? (s.patrolIdx + 1) % CONFIG.patrol.length : s.patrolIdx
                });
            }
        } else {
            // Main Loop: Scan/Patrol (Manual Mode)
            renderCandidates([]);

            // --- AUTO-FOLLOW OVERRIDE START ---
            // Even in manual/scan mode, if we see an unknown entity (person) in current FOV, snap to it.
            // This implements the requested "override to follow" behavior.
            const left = s.delayedPos - s.fovW * 0.5;
            const right = s.delayedPos + s.fovW * 0.5;
            const visible = appState.world.objects.filter(o => o.x >= left && o.x <= right && o.type !== 'hand');
            const interesting = visible.find(o => (o.cls === 'person' || o.cls === 'unknown') && (o.conf || 0) > 0.6);

            if (interesting) {
                // Override!
                const t = clamp(interesting.x, 0.02, 0.98);
                // Smoothly nudge target to interesting object center
                store.set({ target: t });
                // Visual indicator in HUD that we constitute a 'soft lock'
                if (DOM.feedHUD) {
                    const prev = DOM.feedHUD.textContent.split('|').pop();
                    // Hacky way to update status without breaking the full HUD string logic
                    // Ideally we rely on the main drawing loop to update HUD, but we set a marker
                }
            } else {
                // Standard behaviors
                if (s.mode === 'scan') {
                    let t = s.target + 0.22 * dt * s.dir * s.speed;
                    let dir = s.dir;
                    if (t > 0.98) { t = 0.98; dir = -1; }
                    if (t < 0.02) { t = 0.02; dir = 1; }
                    store.set({ target: t, dir });
                } else if (s.mode === 'patrol') {
                    const goal = CONFIG.patrol[s.patrolIdx];
                    const stepDone = Math.abs(s.pos - goal) < 0.012;
                    store.set({
                        target: goal,
                        patrolIdx: stepDone ? (s.patrolIdx + 1) % CONFIG.patrol.length : s.patrolIdx
                    });
                }
            }
            // --- AUTO-FOLLOW OVERRIDE END ---
        }

        // Beam + motion
        const ss = store.get();
        const dist = Math.abs(ss.target - ss.pos);
        const alpha = clamp(0.20 - dist * 0.15, 0.06, 0.24);
        if (DOM.beam) DOM.beam.style.borderTopColor = `rgba(13,110,253,${alpha})`;
        watchdog(dt);
        stepKinematics(ss.target, dt);
        placeCar();
        if (DOM.feedCanvas) {
            const ctx = DOM.feedCanvas.getContext('2d');
            drawFeed(dt, DOM.feedCanvas, ctx);
        }

        // Ops vitals
        if (DOM.opFPS) DOM.opFPS.textContent = String(fps);
        if (DOM.opPos) DOM.opPos.textContent = `${store.get().pos.toFixed(2)} -> ${store.get().target.toFixed(2)}`;
        const z = zoneAt(store.get().delayedPos);
        if (DOM.opZone) DOM.opZone.textContent = z ? z.name : 'n/a';
        if (DOM.opFault) DOM.opFault.textContent = appState.faults.code || 'none';

        if (simulationActive) {
            animationFrameId = requestAnimationFrame(loop);
        }
    } catch (err) {
        console.error('[Simulation]', err);
        if (DOM.err) {
            DOM.err.textContent = `[error] ${err?.stack || String(err)}`;
            DOM.err.classList.remove('hidden');
        }
        if (simulationActive) {
            animationFrameId = requestAnimationFrame(loop);
        }
    }
};

const simulation = {
    init: (domRefs) => {
        simulation.cleanup();
        resetRuntimeState();

        DOM = domRefs;
        simulationActive = true;

        // Auto-play Observer (Added Phase 3)
        if (DOM.stage && 'IntersectionObserver' in window) {
            intersectionObserver = new IntersectionObserver((entries) => {
                entries.forEach(entry => {
                    if (entry.isIntersecting) {
                        // Run a short engagement scenario
                        if (store.get().mode === 'scan' && !store.get().ai) {
                            runScenario([
                                { mode: 'scan', wait: 0.8 },
                                { event: 'motion', count: 1, wait: 0.5 },
                                { focus: 0.55, dwell: 1.2, wait: 1.0 },
                                { mode: 'scan', wait: 1.0 }
                            ]);
                        }
                        intersectionObserver.disconnect();
                        intersectionObserver = null;
                    }
                });
            }, { threshold: 0.4 });
            intersectionObserver.observe(DOM.stage);
            addCleanup(() => {
                if (intersectionObserver) {
                    intersectionObserver.disconnect();
                    intersectionObserver = null;
                }
            });
        }

        // Initialize
        ensurePet();
        trainNN();
        layout();
        mirrorButtons();

        // Set up event handlers
        bindListener(DOM.btnScan, 'click', () => store.update(s => ({ ...s, ai: false, mode: 'scan' })));
        bindListener(DOM.btnPatrol, 'click', () => store.update(s => ({ ...s, ai: false, mode: 'patrol' })));
        bindListener(DOM.btnFocus, 'click', () => store.update(s => ({ ...s, ai: false, mode: 'focus', focusTime: 1.5 })));
        bindListener(DOM.btnReset, 'click', () => {
            Object.assign(appState.faults, { code: null, since: 0 });
            store.set({ pos: 0.1, delayedPos: 0.1, dir: 1, patrolIdx: 0, focusTime: 0, _v: 0, _a: 0, mode: 'scan', ai: false });
            placeCar();
            logEvent('system', { msg: 'reset' });
        });
        bindListener(DOM.btnHeat, 'click', () => store.update(s => ({ ...s, heat: !s.heat })));
        bindListener(DOM.btnMotion, 'click', () => store.update(s => ({ ...s, motion: !s.motion })));
        bindListener(DOM.btnZones, 'click', () => {
            rulesEnabled = !rulesEnabled;
            logEvent('system', { msg: rulesEnabled ? 'rules on' : 'rules off' });
            mirrorButtons();
        });
        bindListener(DOM.speed, 'input', e => store.update(s => ({ ...s, speed: parseFloat(e.target.value) })));
        bindListener(DOM.btnAi, 'click', () => store.update(s => ({ ...s, ai: !s.ai, mode: s.ai ? s.mode : 'scan' })));
        bindListener(DOM.btnNN, 'click', () => store.update(s => ({ ...s, nn: !s.nn })));
        bindListener(DOM.chaos, 'input', e => {
            if (DOM.chaosVal) DOM.chaosVal.textContent = parseFloat(e.target.value).toFixed(2);
            store.update(s => ({ ...s, chaos: parseFloat(e.target.value) }));
        });
        bindListener(DOM.btnDrop, 'click', () => addPackage(appState.world.doorX));
        bindListener(DOM.btnMasks, 'click', () => {
            maskEditing = !maskEditing;
            DOM.btnMasks.setAttribute('aria-pressed', String(maskEditing));
            logEvent('system', { msg: maskEditing ? 'mask edit on' : 'mask edit off' });
        });

        if (DOM.feedCanvas) {
            bindListener(DOM.feedCanvas, 'mousedown', (e) => {
                if (!maskEditing) return;
                const rect = DOM.feedCanvas.getBoundingClientRect();
                dragStart = (e.clientX - rect.left) / rect.width;
                DOM.feedCanvas.setPointerCapture?.(e.pointerId || 0);
            });
            bindListener(window, 'mouseup', (e) => {
                if (!maskEditing || dragStart === null) return;
                const rect = DOM.feedCanvas.getBoundingClientRect();
                let a = dragStart, b = (e.clientX - rect.left) / rect.width;
                if (a > b) [a, b] = [b, a];
                a = clamp(a, 0, 1);
                b = clamp(b, 0, 1);
                if (b - a > 0.03) {
                    masks.push({ a, b });
                    logEvent('privacy', { msg: 'mask added', a: a.toFixed(2), b: b.toFixed(2) });
                }
                dragStart = null;
            });
            bindListener(DOM.feedCanvas, 'dblclick', () => {
                if (!maskEditing) return;
                masks.length = 0;
                logEvent('privacy', { msg: 'masks cleared' });
            });
        }

        if (DOM.stage) {
            bindListener(DOM.stage, 'mousemove', (e) => {
                if (maskEditing) return; // Don't interfere with mask editing
                const r = DOM.rail.getBoundingClientRect();
                // Define a vertical "active zone" around the rail + carriage
                const gate = 120; // Expanded for easier interaction
                if (e.clientY < r.top - gate || e.clientY > r.bottom + gate) return;

                const x = clamp((e.clientX - r.left) / r.width, 0, 1);

                // Smoothly update target if mouse is active over the rail area
                // This creates the "Follow Mouse" behavior without fully hijacking AI mode (unless clicked)
                if (!store.get().ai) {
                    store.set({ target: x });
                }
            });

            bindListener(DOM.stage, 'click', (e) => {
                if (maskEditing) return;
                const r = DOM.rail.getBoundingClientRect();
                const gate = 100;
                if (e.clientY < r.top - gate || e.clientY > r.bottom + gate) return;
                const x = clamp((e.clientX - r.left) / r.width, 0, 1);

                // Force focus on click
                store.set({ target: x, mode: 'focus', focusTime: 2.5, ai: false });
                spawnEvent('manual', e.clientX, e.clientY, DOM);
                logEvent('manual', { msg: 'manual override: focus lock', x });
            });
        }
        bindListener(DOM.scnQuiet, 'click', () => runScenario([
            { mode: 'scan', wait: 2.0 },
            { event: 'heat', count: 1, wait: 1.2 },
            { focus: 0.72, dwell: 1.6, wait: 1.8 },
            { mode: 'scan', wait: 2.2 }
        ]));
        bindListener(DOM.scnPackage, 'click', () => runScenario([
            { mode: 'patrol', wait: 1.0 },
            { drop: appState.world.doorX, wait: 0.6 },
            { event: 'motion', count: 2, wait: 0.8 },
            { focus: appState.world.doorX, dwell: 1.4, wait: 1.2 },
            { mode: 'patrol', wait: 1.6 }
        ]));
        bindListener(DOM.scnPet, 'click', () => {
            ensurePet();
            runScenario([
                { mode: 'scan', wait: 0.8 },
                { event: 'motion', count: 1, wait: 0.6 },
                { focus: 0.55, dwell: 1.2, wait: 0.9 },
                { focus: 0.65, dwell: 0.9, wait: 0.9 },
                { focus: 0.45, dwell: 0.9, wait: 0.9 },
                { mode: 'scan', wait: 1.4 }
            ]);
        });
        bindListener(DOM.btnSummary, 'click', () => {
            if (!DOM.logBody) return;
            DOM.logBody.innerHTML = '';
            const evSection = document.createElement('div');
            evSection.innerHTML = `<div style="font-weight:700;margin:8px 0">Events (${dayLog.length})</div>` +
                (dayLog.length
                    ? dayLog.map(e => `<div class="orbsurv-logRow"><div><span class="orbsurv-pill">${esc(e.t)}</span><br><span class="orbsurv-pill">${esc(e.sev)}</span></div><div><strong>${esc(e.kind)}</strong> - ${esc(e.msg || '')} ${e.type ? `<span class="orbsurv-pill">${esc(e.type)}</span>` : ''} ${e.id ? `<span class="orbsurv-pill">id:${esc(e.id)}</span>` : ''} ${e.conf !== undefined ? `<span class="orbsurv-pill">conf:${typeof e.conf === 'number' ? e.conf.toFixed(2) : esc(e.conf)}</span>` : ''}</div></div>`).join('')
                    : '<div class="pad">No events yet.</div>');
            DOM.logBody.appendChild(evSection);

            const mom = appState.recorder.moments;
            const clipSection = document.createElement('div');
            clipSection.innerHTML = `<div style="font-weight:700;margin:16px 0 8px">Clips (${mom.length})</div>`;
            DOM.logBody.appendChild(clipSection);

            if (mom.length) {
                const grid = document.createElement('div');
                grid.className = 'orbsurv-thumbGrid';
                mom.forEach((m, i) => {
                    const anyThumb = (m.frames[0]?.data) || (m.preRoll[m.preRoll.length - 1]?.data) || '';
                    const dur = ((m.t1 - m.t0) / 1000).toFixed(1);
                    const wrap = document.createElement('div');
                    wrap.className = 'orbsurv-thumb';
                    wrap.innerHTML = `<img alt="clip ${i}" src="${esc(anyThumb)}"><a download="clip_${i}.jpg" href="${esc(anyThumb)}">dl thumb | ${dur}s | id:${esc(m.id ?? 'n')}</a>`;
                    grid.appendChild(wrap);
                });
                DOM.logBody.appendChild(grid);
            } else {
                const none = document.createElement('div');
                none.className = 'pad';
                none.textContent = 'No clips yet.';
                DOM.logBody.appendChild(none);
            }

            const maskInfo = document.createElement('div');
            maskInfo.style.marginTop = '16px';
            maskInfo.innerHTML = `<div style="font-weight:700;margin:8px 0">Privacy masks (${masks.length})</div>` +
                (masks.length ? masks.map(m => `<span class="orbsurv-pill">[${m.a.toFixed(2)}, ${m.b.toFixed(2)}]</span>`).join(' ') : '<div class="pad">No masks defined. Click "Masks" and drag on the feed to add one. Double-click feed to clear.</div>');
            DOM.logBody.appendChild(maskInfo);

            if (DOM.summaryDialog) DOM.summaryDialog.showModal();
        });
        bindListener(DOM.closeSummary, 'click', () => {
            if (DOM.summaryDialog) DOM.summaryDialog.close();
        });
        bindListener(DOM.exportLog, 'click', () => {
            const cfg = { ZONES, rulesEnabled, limits: CONFIG.limits, quietHours: CONFIG.quietHours, masks };
            const blob = new Blob([JSON.stringify({ config: cfg, events: dayLog, moments: appState.recorder.moments }, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = 'orbsurv_daylog.json';
            a.click();
            URL.revokeObjectURL(url);
        });

        // Keyboard shortcuts
        bindListener(window, 'keydown', e => {
            const tag = document.activeElement?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            const s = store.get();
            if (e.key === 'ArrowLeft') store.set({ target: clamp(s.pos - 0.05, 0.02, 0.98), mode: 'focus', focusTime: 0.8 });
            if (e.key === 'ArrowRight') store.set({ target: clamp(s.pos + 0.05, 0.02, 0.98), mode: 'focus', focusTime: 0.8 });
            if (e.key === 'a' || e.key === 'A') store.set({ ai: !s.ai });
            if (e.key === 'n' || e.key === 'N') store.set({ nn: !s.nn });
            if (e.key === 'f' || e.key === 'F') store.set({ mode: 'focus', focusTime: 1.0 });
            if (e.key === 'r' || e.key === 'R') DOM.btnReset?.click();
            if (e.key === 'm' || e.key === 'M') DOM.btnMasks?.click();
            if (e.key === '?') {
                if (DOM.ops) DOM.ops.classList.toggle('orbsurv-opsHide');
            }
        }, { passive: true });

        // ResizeObserver
        resizeObserver = 'ResizeObserver' in window ? new ResizeObserver(() => layout()) : null;
        if (resizeObserver && DOM.rail) resizeObserver.observe(DOM.rail);
        if (resizeObserver && DOM.feed) resizeObserver.observe(DOM.feed);
        addCleanup(() => {
            if (resizeObserver) {
                resizeObserver.disconnect();
                resizeObserver = null;
            }
        });
        bindListener(window, 'resize', layout, { passive: true });
        bindListener(window, 'load', layout, { passive: true });

        // Subscribe to store changes
        unsubscribeStore = store.sub(mirrorButtons);
        addCleanup(() => {
            if (unsubscribeStore) {
                unsubscribeStore();
                unsubscribeStore = null;
            }
        });

        // Start animation loop
        lastTime = performance.now();
        animationFrameId = requestAnimationFrame(loop);
    },
    cleanup: () => {
        simulationActive = false;

        if (animationFrameId) {
            cancelAnimationFrame(animationFrameId);
            animationFrameId = null;
        }
        if (scenarioTimer) {
            clearInterval(scenarioTimer);
            scenarioTimer = null;
        }
        cleanupFns.forEach(fn => {
            try {
                fn();
            } catch (error) {
                console.warn('[Simulation cleanup]', error);
            }
        });
        cleanupFns = [];
        if (DOM.summaryDialog?.open) {
            DOM.summaryDialog.close();
        }
        resetRuntimeState();
    },
    getStore: () => store,
    getAppState: () => appState
};

export const OrbsurvSimulation = simulation;
export default simulation;

// Expose globally for compatibility
if (typeof window !== 'undefined') {
    window.OrbsurvSimulation = simulation;
}

