/* =========================================================
   13ukasz.github.io — PCB board generator & animations
   No dependencies. Sections:
     1. utils
     2. solder-mask picker
     3. hero board: router (SVG) + signal pulses (canvas)
     4. UART boot log
     5. scroll-drawn bus in content
     6. reveal-on-scroll + active nav
   ========================================================= */
(() => {
  "use strict";

  /* ---------- 1. utils ---------- */
  const SVGNS = "http://www.w3.org/2000/svg";
  const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(SVGNS, tag);
    for (const k in attrs) n.setAttribute(k, attrs[k]);
    if (parent) parent.appendChild(n);
    return n;
  };
  const cssVar = (name) => getComputedStyle(document.body).getPropertyValue(name).trim();
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };

  /* ---------- 2. solder-mask picker ---------- */
  let glowColor = "#ffe08a";
  const setMask = (m) => {
    document.body.dataset.mask = m;
    document.querySelectorAll("[data-set-mask]").forEach((b) =>
      b.setAttribute("aria-pressed", String(b.dataset.setMask === m)));
    store.set("mask", m);
    glowColor = cssVar("--glow") || glowColor;
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = cssVar("--mask-deep");
  };
  document.querySelectorAll("[data-set-mask]").forEach((b) =>
    b.addEventListener("click", () => setMask(b.dataset.setMask)));
  setMask(store.get("mask") || "green");

  /* ---------- 2b. mobile menu ---------- */
  (function menu() {
    const btn = document.getElementById("menu-btn");
    const nav = document.getElementById("nav");
    if (!btn || !nav) return;
    const set = (open) => {
      nav.classList.toggle("open", open);
      btn.setAttribute("aria-expanded", String(open));
    };
    btn.addEventListener("click", () => set(!nav.classList.contains("open")));
    nav.addEventListener("click", (e) => { if (e.target.closest("a")) set(false); });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && nav.classList.contains("open")) { set(false); btn.focus(); }
    });
    document.addEventListener("click", (e) => {
      if (nav.classList.contains("open") && !e.target.closest("#topbar")) set(false);
    });
    matchMedia("(min-width: 821px)").addEventListener("change", (m) => { if (m.matches) set(false); });
  })();

  /* ---------- 3. hero board ---------- */
  const hero = document.querySelector(".hero");
  const svg = document.getElementById("board");
  const canvas = document.getElementById("pulses");
  const ctx = canvas.getContext("2d");
  const chipEl = document.getElementById("chip");

  // 8 directions, index 0 = right, going counter-clockwise in screen space (y down)
  const D = Math.SQRT1_2;
  const DIRS = [[1, 0], [D, -D], [0, -1], [-D, -D], [-1, 0], [-D, D], [0, 1], [D, D]];

  let traces = [];          // { pts:[[x,y]], segLen:[], len, node, main, endVia }
  let W = 0, H = 0, lastW = 0;
  let routedCount = 0;

  /** Occupancy grid so traces don't run into each other. */
  function makeGrid(w, h, cell) {
    const cols = Math.ceil(w / cell) + 1, rows = Math.ceil(h / cell) + 1;
    const g = new Int32Array(cols * rows).fill(0);
    const idx = (x, y) => {
      const c = Math.floor(x / cell), r = Math.floor(y / cell);
      return (c < 0 || r < 0 || c >= cols || r >= rows) ? -1 : r * cols + c;
    };
    return {
      mark(x, y, id) { const i = idx(x, y); if (i >= 0) g[i] = id; },
      // true if free of *other* traces in a 3x3 neighbourhood
      free(x, y, id, r = 1) {
        for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) {
          const i = idx(x + dx * cell, y + dy * cell);
          if (i >= 0 && g[i] !== 0 && g[i] !== id) return false;
        }
        return true;
      },
      markSeg(a, b, id) {
        const n = Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / (cell * 0.5)) || 1;
        for (let i = 0; i <= n; i++) this.mark(a[0] + (b[0] - a[0]) * i / n, a[1] + (b[1] - a[1]) * i / n, id);
      },
      markRect(x0, y0, x1, y1, id) {
        for (let y = y0; y <= y1; y += cell / 2) for (let x = x0; x <= x1; x += cell / 2) this.mark(x, y, id);
      },
    };
  }

  /** Random walk with 45° turns, extending pts in place. Returns 'edge' | 'stop' | 'blocked'. */
  function walk(pts, dirIdx, grid, id, opts) {
    const { step, maxSteps, turnP, stopP, bias, clear = 1 } = opts;
    let cur = pts[pts.length - 1];
    let straight = 0;
    for (let k = 0; k < maxSteps; k++) {
      // candidate directions: keep going, or turn ±45° (stay within 90° of the bias direction)
      const turns = Math.random() < 0.5 ? [dirIdx + 1, dirIdx - 1] : [dirIdx - 1, dirIdx + 1];
      let cands = (straight >= 3 && Math.random() < turnP) ? [...turns, dirIdx] : [dirIdx, ...turns];
      cands = cands.map((d) => (d + 8) % 8)
        .filter((d) => d === dirIdx || bias == null || Math.min((d - bias + 8) % 8, (bias - d + 8) % 8) <= 2);
      let moved = false;
      for (const d of cands) {
        const nx = cur[0] + DIRS[d][0] * step, ny = cur[1] + DIRS[d][1] * step;
        if (nx < -step || ny < -step || nx > W + step || ny > H + step) {
          pts.push([nx, ny]); return "edge";
        }
        const mx = (cur[0] + nx) / 2, my = (cur[1] + ny) / 2;
        if (!grid.free(nx, ny, id, clear) || !grid.free(mx, my, id, clear)) continue;
        if (d !== dirIdx) { straight = 0; dirIdx = d; pts.push(cur); } else straight++;
        grid.markSeg(cur, [nx, ny], id);
        cur = [nx, ny];
        moved = true;
        break;
      }
      if (!moved) { pts.push(cur); return "blocked"; }
      if (k > 4 && Math.random() < stopP) { pts.push(cur); return "stop"; }
    }
    pts.push(cur);
    return "stop";
  }

  /** Drop consecutive duplicates / collinear points. */
  function simplify(pts) {
    const out = [pts[0]];
    for (let i = 1; i < pts.length; i++) {
      const p = pts[i], q = out[out.length - 1];
      if (Math.abs(p[0] - q[0]) < 0.01 && Math.abs(p[1] - q[1]) < 0.01) continue;
      if (out.length >= 2) {
        const o = out[out.length - 2];
        const cross = (q[0] - o[0]) * (p[1] - q[1]) - (q[1] - o[1]) * (p[0] - q[0]);
        if (Math.abs(cross) < 0.5) { out[out.length - 1] = p; continue; }
      }
      out.push(p);
    }
    return out;
  }

  function addTrace(pts, cls, delay, opts = {}) {
    pts = simplify(pts);
    if (pts.length < 2) return null;
    const segLen = [];
    let len = 0;
    for (let i = 1; i < pts.length; i++) {
      const l = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
      segLen.push(l); len += l;
    }
    if (len < 20) return null;
    const d = "M" + pts.map((p) => p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" L");
    const node = el("path", { d, class: "trace " + cls }, svg);
    const dur = clamp(len / 650, 0.35, 1.6);
    if (opts.animate) {
      node.classList.add("draw");
      node.style.setProperty("--len", len.toFixed(0));
      node.style.setProperty("--delay", delay.toFixed(2) + "s");
      node.style.setProperty("--dur", dur.toFixed(2) + "s");
    }
    const t = { pts, segLen, len, node, main: cls.includes("main"), endVia: null, cooldown: 0, endsAt: delay + dur };
    traces.push(t);
    return t;
  }

  function addVia(x, y, r, delay, animate) {
    const c = el("circle", { cx: x.toFixed(1), cy: y.toFixed(1), r, class: "via" }, svg);
    if (animate) c.style.setProperty("--delay", delay.toFixed(2) + "s"); else c.style.animation = "none", c.style.opacity = 1;
    return c;
  }
  function addPad(x, y, w, h, delay, animate, rot = 0) {
    const r = el("rect", { x: (x - w / 2).toFixed(1), y: (y - h / 2).toFixed(1), width: w, height: h, rx: 1.5, class: "pad",
      transform: `rotate(${rot} ${x.toFixed(1)} ${y.toFixed(1)})` }, svg);
    if (animate) r.style.setProperty("--delay", delay.toFixed(2) + "s"); else r.style.animation = "none", r.style.opacity = 1;
  }
  function addSilk(x, y, text, delay, animate) {
    const t = el("text", { x: x.toFixed(1), y: y.toFixed(1), class: "silk" }, svg);
    t.textContent = text;
    if (animate) t.style.setProperty("--delay", delay.toFixed(2) + "s"); else t.style.animation = "none", t.style.opacity = 1;
  }

  function buildBoard(animate) {
    W = hero.clientWidth; H = hero.clientHeight;
    svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
    svg.textContent = "";
    traces = [];
    const anim = animate && !reduceMotion;

    // chip geometry
    const chip = clamp(Math.min(W, H) * 0.42, 220, 320);
    chipEl.style.setProperty("--chip", chip + "px");
    const cx = W / 2, cy = H / 2, half = chip / 2;
    const n = chip >= 280 ? 12 : 8;
    const pitch = (chip * 0.76) / (n - 1);
    const pinLen = 12;

    const cell = 10;
    const grid = makeGrid(W, H, cell);
    grid.markRect(cx - half - pinLen - 6, cy - half - pinLen - 6, cx + half + pinLen + 6, cy + half + pinLen + 6, -1);

    // the four sides: outward dir index, tangent vector
    const sides = [
      { o: 2, t: [1, 0] },   // top    (outward up)
      { o: 0, t: [0, 1] },   // right
      { o: 6, t: [-1, 0] },  // bottom
      { o: 4, t: [0, -1] },  // left
    ];
    let id = 1;
    const mainSpread = pitch * 1.0;

    sides.forEach((side, si) => {
      const o = DIRS[side.o];
      for (let i = 0; i < n; i++) {
        const dOff = i - (n - 1) / 2;
        const bx = cx + o[0] * half + side.t[0] * dOff * pitch;
        const by = cy + o[1] * half + side.t[1] * dOff * pitch;
        // pin (QFP gull-wing lead)
        const pw = pitch * 0.45;
        const isH = o[1] === 0;
        el("rect", {
          x: (isH ? Math.min(bx, bx + o[0] * pinLen) : bx - pw / 2).toFixed(1),
          y: (isH ? by - pw / 2 : Math.min(by, by + o[1] * pinLen)).toFixed(1),
          width: (isH ? pinLen : pw).toFixed(1), height: (isH ? pw : pinLen).toFixed(1),
          class: "chip-pin",
        }, svg);

        // fan-out: short stub, 45° spread proportional to distance from centre, then outward walk
        const start = [bx + o[0] * pinLen, by + o[1] * pinLen];
        const stub = [start[0] + o[0] * 14, start[1] + o[1] * 14];
        const s = Math.abs(dOff) * mainSpread, sg = Math.sign(dOff);
        const fan = [stub[0] + o[0] * s + side.t[0] * sg * s, stub[1] + o[1] * s + side.t[1] * sg * s];
        const pts = [start, stub, fan];
        const tid = id++;
        grid.markSeg(start, stub, tid); grid.markSeg(stub, fan, tid);
        const res = walk(pts, side.o, grid, tid, { step: 14, maxSteps: 400, turnP: 0.07, stopP: 0.012, bias: side.o, clear: 0 });
        const delay = 0.5 + si * 0.05 + Math.abs(dOff) * 0.03;
        const t = addTrace(pts, "main", delay, { animate: anim });
        if (t && res !== "edge") {
          const e = t.pts[t.pts.length - 1];
          t.endVia = addVia(e[0], e[1], 4.5, t.endsAt, anim);
        }
      }
    });

    // background traces: random seeds, shorter, no direction bias
    const count = Math.min(160, Math.floor((W * H) / 7000));
    let silkN = 1;
    for (let k = 0; k < count; k++) {
      const x = rand(10, W - 10), y = rand(10, H - 10);
      if (!grid.free(x, y, -2)) continue;
      const tid = id++;
      const dir = Math.floor(rand(0, 8));
      const pts = [[x, y]];
      grid.mark(x, y, tid);
      const res = walk(pts, dir, grid, tid, { step: 12, maxSteps: Math.floor(rand(5, 26)), turnP: 0.18, stopP: 0.04, bias: dir });
      const delay = 1.0 + rand(0, 1.3);
      const t = addTrace(pts, "bg", delay, { animate: anim });
      if (!t) continue;
      const a = t.pts[0], e = t.pts[t.pts.length - 1];
      // start: either a via or a little SMD footprint with a reference designator
      if (Math.random() < 0.28) {
        const [dx, dy] = [t.pts[1][0] - a[0], t.pts[1][1] - a[1]];
        const rot = Math.atan2(dy, dx) * 180 / Math.PI;
        addPad(a[0], a[1], 8, 9, delay, anim, rot);
        const ux = Math.cos(rot * Math.PI / 180), uy = Math.sin(rot * Math.PI / 180);
        addPad(a[0] - ux * 13, a[1] - uy * 13, 8, 9, delay, anim, rot);
        const label = (Math.random() < 0.5 ? "R" : "C") + (silkN++);
        addSilk(a[0] - ux * 6 + 8, a[1] - uy * 6 - 9, label, delay + 0.3, anim);
        grid.markRect(a[0] - 20, a[1] - 20, a[0] + 20, a[1] + 20, tid);
      } else {
        addVia(a[0], a[1], 3.5, delay, anim);
      }
      if (res !== "edge") t.endVia = addVia(e[0], e[1], 3.5, t.endsAt, anim);
    }

    routedCount = traces.length;
    resizeCanvas();
  }

  /* --- signal pulses --- */
  let pulses = [];
  let bursts = [];
  let pulsesOn = false;
  let heroVisible = true;
  let dpr = 1;

  function resizeCanvas() {
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = W * dpr; canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  function pointAt(t, s) {
    s = clamp(s, 0, t.len);
    for (let i = 0; i < t.segLen.length; i++) {
      if (s <= t.segLen[i] || i === t.segLen.length - 1) {
        const f = t.segLen[i] ? s / t.segLen[i] : 0;
        const a = t.pts[i], b = t.pts[i + 1];
        return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
      }
      s -= t.segLen[i];
    }
    return t.pts[t.pts.length - 1];
  }

  function spawn(t, from, dir, speed) {
    if (pulses.length > 60) return;
    pulses.push({ t, s: from, dir, speed: speed || rand(240, 420), tail: t.main ? 70 : 40 });
  }

  function tick(now) {
    requestAnimationFrame(tick);
    if (!heroVisible || !pulsesOn) return;
    const dt = Math.min(0.05, (now - (tick.last || now)) / 1000);
    tick.last = now;

    // spontaneous traffic: mostly on the main (chip) traces, outward
    if (Math.random() < 0.09) {
      const mains = traces.filter((t) => t.main);
      const t = mains[Math.floor(Math.random() * mains.length)];
      if (t) Math.random() < 0.75 ? spawn(t, 0, 1) : spawn(t, t.len, -1);
    }

    ctx.clearRect(0, 0, W, H);
    ctx.globalCompositeOperation = "lighter";

    for (let i = pulses.length - 1; i >= 0; i--) {
      const p = pulses[i];
      p.s += p.dir * p.speed * dt;
      const done = p.dir > 0 ? p.s - p.tail > p.t.len : p.s + p.tail < 0;
      if (done) {
        pulses.splice(i, 1);
        continue;
      }
      // reaching the end → via flash
      if (!p.flashed && ((p.dir > 0 && p.s >= p.t.len) || (p.dir < 0 && p.s <= 0))) {
        p.flashed = true;
        const e = p.dir > 0 ? p.t.pts[p.t.pts.length - 1] : p.t.pts[0];
        bursts.push({ x: e[0], y: e[1], age: 0 });
      }
      // tail as fading dots
      const N = 10;
      for (let k = N; k >= 0; k--) {
        const s = p.s - p.dir * (p.tail * k / N);
        if (s < 0 || s > p.t.len) continue;
        const [x, y] = pointAt(p.t, s);
        const a = (1 - k / N);
        ctx.globalAlpha = a * a * 0.9;
        ctx.fillStyle = glowColor;
        ctx.beginPath();
        ctx.arc(x, y, (p.t.main ? 2.2 : 1.6) + a * 1.2, 0, Math.PI * 2);
        ctx.fill();
      }
      // head glow
      if (p.s >= 0 && p.s <= p.t.len) {
        const [x, y] = pointAt(p.t, p.s);
        const g = ctx.createRadialGradient(x, y, 0, x, y, 14);
        g.addColorStop(0, glowColor); g.addColorStop(1, "transparent");
        ctx.globalAlpha = 0.9; ctx.fillStyle = g;
        ctx.beginPath(); ctx.arc(x, y, 14, 0, Math.PI * 2); ctx.fill();
        ctx.globalAlpha = 1; ctx.fillStyle = "#fff";
        ctx.beginPath(); ctx.arc(x, y, 1.8, 0, Math.PI * 2); ctx.fill();
      }
    }

    for (let i = bursts.length - 1; i >= 0; i--) {
      const b = bursts[i];
      b.age += dt;
      if (b.age > 0.6) { bursts.splice(i, 1); continue; }
      const f = b.age / 0.6;
      ctx.globalAlpha = (1 - f) * 0.8;
      ctx.strokeStyle = glowColor; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.arc(b.x, b.y, 4 + f * 16, 0, Math.PI * 2); ctx.stroke();
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  }

  /* --- pointer: energize the nearest trace --- */
  function nearest(x, y, maxD) {
    let best = null, bestD = maxD, bestS = 0;
    for (const t of traces) {
      let acc = 0;
      for (let i = 0; i < t.segLen.length; i++) {
        const a = t.pts[i], b = t.pts[i + 1], L = t.segLen[i];
        const u = L ? clamp(((x - a[0]) * (b[0] - a[0]) + (y - a[1]) * (b[1] - a[1])) / (L * L), 0, 1) : 0;
        const px = a[0] + (b[0] - a[0]) * u, py = a[1] + (b[1] - a[1]) * u;
        const d = Math.hypot(x - px, y - py);
        if (d < bestD) { bestD = d; best = t; bestS = acc + u * L; }
        acc += L;
      }
    }
    return best ? { t: best, s: bestS } : null;
  }

  let pendingPointer = null;
  hero.addEventListener("pointermove", (e) => {
    if (reduceMotion) return;
    const r = hero.getBoundingClientRect();
    pendingPointer = [e.clientX - r.left, e.clientY - r.top];
  });
  function pointerLoop(now) {
    requestAnimationFrame(pointerLoop);
    if (!pendingPointer || !pulsesOn) return;
    const [x, y] = pendingPointer; pendingPointer = null;
    const hit = nearest(x, y, 22);
    if (!hit || now < hit.t.cooldown) return;
    hit.t.cooldown = now + 450;
    hit.t.node.classList.add("hot");
    setTimeout(() => hit.t.node.classList.remove("hot"), 500);
    spawn(hit.t, hit.s, 1, 380);
    spawn(hit.t, hit.s, -1, 380);
  }

  // click the chip → every pin fires
  const fireAll = () => {
    if (reduceMotion) return;
    traces.filter((t) => t.main).forEach((t, i) => setTimeout(() => spawn(t, 0, 1, 520), i * 8));
  };
  chipEl.addEventListener("click", fireAll);
  chipEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" || e.key === " ") { e.preventDefault(); fireAll(); }
  });
  chipEl.title = "click me";

  new IntersectionObserver(([e]) => { heroVisible = e.isIntersecting; }).observe(hero);

  buildBoard(true);
  if (!reduceMotion) {
    requestAnimationFrame(tick);
    requestAnimationFrame(pointerLoop);
    setTimeout(() => { pulsesOn = true; }, 2300);
  }

  let rT;
  window.addEventListener("resize", () => {
    clearTimeout(rT);
    rT = setTimeout(() => {
      if (hero.clientWidth !== lastW) { lastW = hero.clientWidth; pulses = []; buildBoard(false); }
      layoutBus();
    }, 150);
  });
  lastW = hero.clientWidth;

  /* ---------- 4. UART boot log ---------- */
  (function bootLog() {
    const out = document.getElementById("uart-log");
    const led = document.getElementById("pwr-led");
    const lines = [
      ["[  0.000] reset cause: POR", false],
      ["[  0.002] SYSCLK: HSE 8 MHz → PLL 168 MHz", true],
      ["[  0.009] init gpio, uart, spi, i2c", true],
      ["[  0.014] mount /dev/coffee", true],
      [`[  0.021] router: ${routedCount} nets routed, 0 DRC errors`, true],
      ["[  0.027] hello, world — welcome aboard.", false],
    ];
    setTimeout(() => led.classList.add("on"), 300);
    if (reduceMotion) {
      out.innerHTML = lines.map(([l, ok]) => l + (ok ? ' <span class="ok">OK</span>' : "")).join("\n");
      return;
    }
    let li = 0, ci = 0, html = "";
    const cursor = '<span class="cursor">&nbsp;</span>';
    (function type() {
      if (li >= lines.length) { out.innerHTML = html + cursor; return; }
      const [line, ok] = lines[li];
      if (ci < line.length) {
        ci += 2;
        out.innerHTML = html + line.slice(0, ci) + cursor;
        setTimeout(type, 16);
      } else {
        html += line + (ok ? ' <span class="ok">OK</span>' : "") + "\n";
        li++; ci = 0;
        out.innerHTML = html + cursor;
        out.scrollTop = out.scrollHeight;
        setTimeout(type, 180);
      }
    })();
  })();

  /* ---------- 5. scroll-drawn bus ---------- */
  const main = document.getElementById("content");
  const bus = document.getElementById("bus");
  let busState = null;

  function layoutBus() {
    const Hm = main.offsetHeight;
    const padL = parseFloat(getComputedStyle(main).paddingLeft);
    const x = Math.round(padL * 0.42);
    bus.setAttribute("viewBox", `0 0 ${main.offsetWidth} ${Hm}`);
    bus.textContent = "";

    const yEnd = Hm - 30;
    el("path", { d: `M${x} 0 L${x} ${yEnd}`, class: "rail" }, bus);
    const lit = el("path", { d: `M${x} 0 L${x} ${yEnd}`, class: "rail-lit" }, bus);
    lit.style.strokeDasharray = `${yEnd} ${yEnd}`;
    lit.style.strokeDashoffset = yEnd;

    const branches = [];
    main.querySelectorAll("[data-pad]").forEach((head) => {
      // measure relative to <main> (sections may be positioned, so offsetTop isn't enough)
      const mr = main.getBoundingClientRect(), hr = head.getBoundingClientRect();
      const y = Math.round(hr.top - mr.top + hr.height / 2);
      const left = Math.round(hr.left - mr.left) - 10;
      const b = clamp(left - x - 8, 4, 18);
      const path = el("path", { d: `M${x} ${y - b} L${x + b} ${y} L${left} ${y}`, class: "branch" }, bus);
      const junction = el("circle", { cx: x, cy: y - b, r: 4, class: "node" }, bus);
      const pad = el("circle", { cx: left, cy: y, r: 6, class: "node" }, bus);
      branches.push({ y: y - b, els: [path, junction, pad], id: head.parentElement.id, on: undefined });
    });
    const endNode = el("circle", { cx: x, cy: yEnd, r: 7, class: "node end" }, bus);

    // comet tail behind the probe while a nav jump is in flight
    const defs = el("defs", {}, bus);
    const grad = el("linearGradient", { id: "bus-trail", x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    el("stop", { offset: 0, "stop-color": "currentColor", "stop-opacity": 0 }, grad);
    el("stop", { offset: 1, "stop-color": "currentColor", "stop-opacity": 0.9 }, grad);
    const trail = el("rect", { x: x - 2, y: 0, width: 4, height: 0, rx: 2, class: "trail", fill: "url(#bus-trail)" }, bus);

    const headDot = el("circle", { cx: x, cy: 0, r: 4, class: "head" }, bus);
    busState = { lit, branches, yEnd, headDot, x, endNode, endOn: undefined, trail, grad, lastProbe: null };
    updateBus();
  }

  /* little ring that expands from a pad and fades */
  function burst(cx, cy) {
    if (reduceMotion) return;
    const r = el("circle", { cx, cy, r: 6, class: "burst" }, bus);
    r.addEventListener("animationend", () => r.remove());
  }

  const navLinks = [...document.querySelectorAll(".nav a")];
  const topbar = document.getElementById("topbar");
  const contactEl = document.getElementById("contact");
  function updateBus() {
    if (!busState) return;
    const s = busState;
    const top = main.getBoundingClientRect().top;
    let probe = clamp(innerHeight * 0.55 - top, 0, s.yEnd);
    // over the last stretch of scrolling, glide the probe down to the end node
    const rem = document.documentElement.scrollHeight - (scrollY + innerHeight);
    const near = 1 - clamp(rem / 320, 0, 1);
    probe += (s.yEnd - probe) * near;

    s.lit.style.strokeDashoffset = s.yEnd - probe;
    s.headDot.setAttribute("cy", probe.toFixed(1));
    s.headDot.style.opacity = probe > 0 && probe < s.yEnd - 1 ? 1 : 0;

    // comet tail: length follows probe speed, points against the direction of travel
    const v = s.lastProbe == null ? 0 : probe - s.lastProbe;
    s.lastProbe = probe;
    const tl = clamp(Math.abs(v) * 5, 0, 110);
    s.trail.setAttribute("height", tl.toFixed(1));
    s.trail.setAttribute("y", (v >= 0 ? probe - tl : probe).toFixed(1));
    s.grad.setAttribute("y1", v >= 0 ? 0 : 1);
    s.grad.setAttribute("y2", v >= 0 ? 1 : 0);

    let active = null;
    for (const b of s.branches) {
      const on = probe >= b.y;
      if (b.on === false && on) burst(b.els[1].getAttribute("cx"), b.els[1].getAttribute("cy"));
      b.on = on;
      b.els.forEach((n) => n.classList.toggle("lit", on));
      if (on) active = b.id;
    }
    const endOn = near > 0.98;
    if (s.endOn === false && endOn) burst(s.x, s.yEnd);
    s.endOn = endOn;
    s.endNode.classList.toggle("lit", endOn);
    navLinks.forEach((a) => a.classList.toggle("active", a.getAttribute("href") === "#" + active));
    topbar.classList.toggle("light", hero.getBoundingClientRect().bottom < 60);
    topbar.classList.toggle("night", contactEl.getBoundingClientRect().top < 60);
  }

  let scrollQueued = false;
  window.addEventListener("scroll", () => {
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => { scrollQueued = false; updateBus(); });
  }, { passive: true });

  /* ---------- 5b. in-page links: glide the probe there, then ping the pad ---------- */
  const easeInOut = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);
  let travel = null;

  function glideTo(y, done) {
    const from = scrollY, dist = y - from;
    if (reduceMotion || Math.abs(dist) < 4) { scrollTo(0, y); done(); return; }
    const dur = clamp(Math.abs(dist) / 2.2, 450, 1100);
    const root = document.documentElement;
    const id = {};
    travel = id;
    root.style.scrollBehavior = "auto";
    bus.classList.add("travel");
    const finish = () => {
      removeEventListener("wheel", cancel);
      removeEventListener("touchstart", cancel);
      root.style.scrollBehavior = "";
      bus.classList.remove("travel");
    };
    const cancel = () => { if (travel === id) { travel = null; finish(); } };
    addEventListener("wheel", cancel, { passive: true });
    addEventListener("touchstart", cancel, { passive: true });
    const t0 = performance.now();
    (function frame(now) {
      if (travel !== id) return;
      const t = clamp((now - t0) / dur, 0, 1);
      scrollTo(0, from + dist * easeInOut(t));
      if (t < 1) requestAnimationFrame(frame);
      else { travel = null; finish(); done(); }
    })(t0);
  }

  function ping(id) {
    if (reduceMotion || !busState) return;
    const b = busState.branches.find((br) => br.id === id);
    const section = document.getElementById(id);
    const eyebrow = section && section.querySelector("[data-pad]");
    if (!b) return;
    const [path, , pad] = b.els;
    const L = path.getTotalLength();
    const dot = el("circle", { r: 3.5, class: "ping" }, bus);
    const t0 = performance.now(), dur = 360;
    (function f(now) {
      const t = clamp((now - t0) / dur, 0, 1);
      const p = path.getPointAtLength(L * t * t);
      dot.setAttribute("cx", p.x.toFixed(1));
      dot.setAttribute("cy", p.y.toFixed(1));
      if (t < 1) { requestAnimationFrame(f); return; }
      dot.remove();
      burst(pad.getAttribute("cx"), pad.getAttribute("cy"));
      if (eyebrow) {
        eyebrow.classList.remove("pinged");
        void eyebrow.offsetWidth;            // restart the animation
        eyebrow.classList.add("pinged");
      }
    })(t0);
  }

  document.addEventListener("click", (e) => {
    const a = e.target.closest('a[href^="#"]');
    if (!a || e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    const id = a.getAttribute("href").slice(1);
    const target = id && document.getElementById(id);
    if (!target) return;                   // bare "#" placeholders keep default behaviour
    e.preventDefault();
    const mt = parseFloat(getComputedStyle(target).scrollMarginTop) || 0;
    const maxY = document.documentElement.scrollHeight - innerHeight;
    const y = clamp(target.getBoundingClientRect().top + scrollY - mt, 0, maxY);
    if (location.hash !== "#" + id) history.pushState(null, "", "#" + id);
    glideTo(y, () => {
      if (!target.hasAttribute("tabindex")) target.setAttribute("tabindex", "-1");
      target.focus({ preventScroll: true });
      ping(id);
    });
  });

  layoutBus();
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(layoutBus);
  window.addEventListener("load", layoutBus);
  // content height changes (code wrapping, terminal opening) → re-route the bus
  let lastMainH = 0;
  new ResizeObserver(() => {
    if (main.offsetHeight !== lastMainH) { lastMainH = main.offsetHeight; layoutBus(); }
  }).observe(main);

  /* ---------- 6. reveal on scroll ---------- */
  const io = new IntersectionObserver((entries) => {
    entries.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    });
  }, { threshold: 0.15 });
  document.querySelectorAll(".reveal").forEach((n) => io.observe(n));

  /* ---------- 7. code editor: type the snippet, then "flash" it ---------- */
  (function editor() {
    const code = document.querySelector("#code code");
    const term = document.getElementById("term");
    const runBtn = document.getElementById("run-btn");
    const led = document.getElementById("status-led");
    if (!code) return;

    // wrap each source line so CSS can number it
    code.innerHTML = code.innerHTML.split("\n").map((l) => `<span class="line">${l}</span>`).join("");

    const caret = document.createElement("span");
    caret.className = "caret";
    let typed = reduceMotion;

    function typeIn() {
      const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
      const nodes = [];
      while (walker.nextNode()) nodes.push([walker.currentNode, walker.currentNode.nodeValue]);
      nodes.forEach(([n]) => { n.nodeValue = ""; });
      let ni = 0, ci = 0;
      (function step() {
        let budget = 3;                       // chars per frame
        while (budget-- > 0 && ni < nodes.length) {
          const [n, full] = nodes[ni];
          ci++;
          n.nodeValue = full.slice(0, ci);
          if (ci >= full.length) { ni++; ci = 0; }
        }
        const cur = nodes[Math.min(ni, nodes.length - 1)][0];
        cur.parentNode.insertBefore(caret, cur.nextSibling);
        if (ni < nodes.length) requestAnimationFrame(step);
        else { typed = true; setTimeout(flash, 500); }
      })();
    }

    let blink = null;
    function flash() {
      if (runBtn.disabled) return;
      runBtn.disabled = true;
      clearInterval(blink); led.classList.remove("on");
      caret.remove();
      const out = [
        '<span class="dim">$</span> make flash',
        "  CC      about_me.c",
        "  LD      build/firmware.elf",
        "  SIZE    text 4212  data 128  bss 1024",
        "FLASH",
        '<span class="ok">[ OK ]</span> verified · resetting target',
        "Hello, world! — Łukasz",
      ];
      term.innerHTML = "";
      term.classList.add("open");
      let i = 0;
      (function next() {
        if (i >= out.length) {
          runBtn.disabled = false;
          let on = false;
          blink = setInterval(() => led.classList.toggle("on", (on = !on)), 500);
          return;
        }
        const line = out[i++];
        if (line === "FLASH") {
          const row = document.createElement("div");
          term.appendChild(row);
          let p = 0;
          const t = setInterval(() => {
            p = Math.min(20, p + 1);
            row.innerHTML = `  FLASH   <span class="bar">${"█".repeat(p)}${"░".repeat(20 - p)}</span> ${p * 5}%`;
            if (p >= 20) { clearInterval(t); setTimeout(next, 200); }
          }, reduceMotion ? 0 : 45);
        } else {
          term.insertAdjacentHTML("beforeend", `<div>${line}</div>`);
          setTimeout(next, reduceMotion ? 0 : 260);
        }
      })();
    }

    runBtn.addEventListener("click", () => { if (typed) flash(); });

    if (reduceMotion) return;
    const eio = new IntersectionObserver(([e]) => {
      if (e.isIntersecting) { eio.disconnect(); typeIn(); }
    }, { threshold: 0.35 });
    eio.observe(document.getElementById("editor"));
  })();

  /* ---------- 8. experience as a logic-analyser capture ---------- */
  (function scope() {
    const ol = document.getElementById("timeline");
    if (!ol) return;
    const items = [...ol.querySelectorAll("li[data-from]")];
    if (!items.length) return;

    const now = new Date();
    const nowY = now.getFullYear() + now.getMonth() / 12;
    const spans = items.map((li) => {
      const live = li.dataset.to === "now";
      return { li, a: +li.dataset.from, b: live ? nowY : +li.dataset.to, live };
    });
    const min = Math.min(...spans.map((s) => s.a));
    const max = nowY + 0.6;
    const VB = 1000, LO = 13, HI = 1, EDGE = 3;
    const X = (y) => ((y - min) / (max - min)) * VB;
    const pct = (y) => (X(y) / VB) * 100;

    const yearsPL = (n) => {
      if (n === 1) return "1 rok";
      const d = n % 10, dd = n % 100;
      return `${n} ${d >= 2 && d <= 4 && !(dd >= 12 && dd <= 14) ? "lata" : "lat"}`;
    };

    // wrapper holds the shared cursors and the time axis
    const wrap = document.createElement("div");
    wrap.className = "scope-wrap";
    ol.parentNode.insertBefore(wrap, ol);
    wrap.appendChild(ol);
    ol.classList.add("scope");

    spans.forEach((s, i) => {
      const xa = X(s.a), xb = X(s.b);
      const w = document.createElementNS(SVGNS, "svg");
      w.setAttribute("class", "wave");
      w.setAttribute("viewBox", `0 0 ${VB} 14`);
      w.setAttribute("preserveAspectRatio", "none");
      w.setAttribute("aria-hidden", "true");
      const rise = `M${xa} ${LO} L${xa + EDGE} ${HI} H${xb}`;
      el("path", { d: `M0 ${LO} H${VB}`, class: "base" }, w);
      el("path", { d: rise + (s.live ? ` V${LO} Z` : ` L${xb + EDGE} ${LO} Z`), class: "shade" }, w);
      el("path", { d: rise + (s.live ? "" : ` L${xb + EDGE} ${LO}`), class: "sig" }, w);
      w.style.transitionDelay = (0.25 + i * 0.12) + "s";
      s.li.prepend(w);
      if (s.live) {
        const dot = document.createElement("span");
        dot.className = "now-dot";
        dot.style.left = pct(s.b) + "%";
        s.li.appendChild(dot);
      }
    });

    // time axis
    const axis = document.createElement("div");
    axis.className = "t-axis";
    axis.setAttribute("aria-hidden", "true");
    for (let y = min; y <= Math.floor(max); y++) {
      const t = document.createElement("span");
      t.className = "tick" + ((y - min) % 2 ? " minor" : "");
      t.style.left = pct(y) + "%";
      t.textContent = y;
      axis.appendChild(t);
    }
    wrap.appendChild(axis);

    // measurement cursors A/B + Δt badge, shown on hover
    const mk = (cls, label) => {
      const d = document.createElement("div");
      d.className = cls;
      if (label) d.dataset.l = label;
      d.setAttribute("aria-hidden", "true");
      wrap.appendChild(d);
      return d;
    };
    const curA = mk("cur", "A"), curB = mk("cur", "B"), delta = mk("delta");
    const show = (s) => {
      curA.style.left = pct(s.a) + "%";
      curB.style.left = pct(s.b) + "%";
      const n = Math.max(1, Math.round(s.b - s.a));
      delta.textContent = `Δt = ${s.live ? "~" : ""}${yearsPL(n)}`;
      delta.style.left = pct((s.a + s.b) / 2) + "%";
      delta.style.top = s.li.offsetTop + "px";
      wrap.classList.add("measuring");
      items.forEach((li) => li.classList.toggle("probed", li === s.li));
    };
    const hide = () => {
      wrap.classList.remove("measuring");
      items.forEach((li) => li.classList.remove("probed"));
    };
    spans.forEach((s) => s.li.addEventListener("pointerenter", () => show(s)));
    wrap.addEventListener("pointerleave", hide);
  })();
})();
