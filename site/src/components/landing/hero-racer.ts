// Prototype: a racecar that speeds across the hero title just above its
// letters. Each glyph is drawn to a canvas in the title's own font and its
// top edge read column by column; from that the car gets a nearly straight
// road that lifts and dips gently with the letters below. Letters under the
// car dip and flash. A lap starts when the word "Fast" is selected.

type Line = { top: number; baseline: number; x0: number; x1: number; road: Float32Array };

function readGround(h1: HTMLElement) {
  const cs = getComputedStyle(h1);
  const size = parseFloat(cs.fontSize);
  const upper = cs.textTransform === "uppercase";
  const font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
  const probe = document.createElement("canvas").getContext("2d")!;
  probe.font = font;
  const fontAsc = probe.measureText("H").fontBoundingBoxAscent;
  const box = h1.getBoundingClientRect();
  const width = Math.ceil(box.width) + 2;
  const byTop = new Map<number, Line & { ground: Float32Array }>();

  const walker = document.createTreeWalker(h1, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.parentElement?.closest(".hero-racer")) continue;
    const text = node.textContent ?? "";
    for (let i = 0; i < text.length; i++) {
      let ch = text[i];
      if (/[\s ]/.test(ch)) continue;
      if (upper) ch = ch.toUpperCase();
      range.setStart(node, i);
      range.setEnd(node, i + 1);
      const r = range.getBoundingClientRect();
      const ox = r.left - box.left;
      const baseline = r.top - box.top + fontAsc;
      const key = Math.round(r.top - box.top);
      let line = byTop.get(key);
      if (!line) {
        const ground = new Float32Array(width).fill(baseline);
        line = { top: key, baseline, x0: ox, x1: ox, ground, road: ground };
        byTop.set(key, line);
      }
      line.x1 = Math.max(line.x1, r.right - box.left);

      const c = document.createElement("canvas");
      const ctx = c.getContext("2d", { willReadFrequently: true })!;
      ctx.font = font;
      const m = ctx.measureText(ch);
      const pad = 2;
      const left = Math.ceil(m.actualBoundingBoxLeft);
      const asc = Math.ceil(m.actualBoundingBoxAscent);
      const w = Math.ceil(left + m.actualBoundingBoxRight) + pad * 2;
      const h = Math.ceil(asc + m.actualBoundingBoxDescent) + pad * 2;
      c.width = w;
      c.height = h;
      ctx.font = font;
      ctx.fillText(ch, pad + left, pad + asc);
      const data = ctx.getImageData(0, 0, w, h).data;
      for (let cx = 0; cx < w; cx++) {
        for (let cy = 0; cy < h; cy++) {
          if (data[(cy * w + cx) * 4 + 3] > 110) {
            const gx = Math.round(ox + cx - pad - left);
            const gy = baseline + cy - pad - asc;
            if (gx >= 0 && gx < width && gy < line.ground[gx]) line.ground[gx] = gy;
            break;
          }
        }
      }
    }
  }
  return { lines: [...byTop.values()].sort((a, b) => a.top - b.top), size };
}

// The road the car hovers along: nearly straight, just above the tallest
// letters, with a gentle lift and dip that echoes the letters below. Built
// as a heavily smoothed copy of the letter tops, squashed toward the
// tallest point, then nudged (and re-smoothed) until it clears every letter.
function movingAverage(a: Float32Array, half: number): Float32Array {
  const n = a.length;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + a[i];
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const lo = Math.max(0, i - half), hi = Math.min(n - 1, i + half);
    out[i] = (pre[hi + 1] - pre[lo]) / (hi - lo + 1);
  }
  return out;
}

function hoverRoad(ground: Float32Array, x0: number, x1: number, len: number, size: number): Float32Array {
  const n = ground.length;
  const foot = Math.round(len * 0.3);
  const env = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let g = Infinity;
    for (let j = Math.max(0, i - foot); j <= Math.min(n - 1, i + foot); j++) g = Math.min(g, ground[j]);
    env[i] = g;
  }
  let top = Infinity;
  for (let i = Math.max(0, Math.floor(x0)); i < Math.min(n, Math.ceil(x1)); i++) top = Math.min(top, env[i]);
  // Flat road before and after the title.
  for (let i = 0; i < n; i++) if (i < x0 || i > x1) env[i] = top;

  const gap = size * 0.03; // clearance above the letters
  const follow = 0.3; // how much of the letters' shape the road keeps
  const s = movingAverage(env, Math.round(len * 0.9));
  let road = new Float32Array(n);
  for (let i = 0; i < n; i++) road[i] = top - gap + follow * (s[i] - top);
  for (let k = 0; k < 10; k++) {
    for (let i = 0; i < n; i++) road[i] = Math.min(road[i], env[i] - gap);
    road = movingAverage(road, Math.round(len * 0.4));
  }
  for (let i = 0; i < n; i++) road[i] = Math.min(road[i], env[i] - gap);
  return road;
}

// Side view of a modern F1 car, facing right; origin on the ground under
// the car's middle, length 1 (so height is about a quarter of that).
const WHEEL = (cx: number) => `
    <circle cx="${cx + 0.012}" cy="-0.08" r="0.074" fill="#060607"/>
    <g class="hero-racer__wheel" data-x="${cx}" data-y="-0.074">
      <circle r="0.074" fill="url(#hr-tyre)"/>
      <circle r="0.066" fill="none" stroke="#2a2c30" stroke-width="0.006"/>
      <circle r="0.046" fill="url(#hr-rim)"/>
      <path class="hero-racer__spokes" d="M0 -0.044 V0.044 M-0.044 0 H0.044 M-0.031 -0.031 L0.031 0.031 M-0.031 0.031 L0.031 -0.031" stroke="#3a3d42" stroke-width="0.007"/>
      <circle r="0.012" fill="#c9a227"/>
    </g>`;

// The far-side wheels peek out above and behind the body, which gives the
// side view a three-quarter feel.
const FAR_WHEEL = (cx: number) => `
    <circle cx="${cx + 0.03}" cy="-0.092" r="0.072" fill="#0b0c0d"/>
    <circle cx="${cx + 0.03}" cy="-0.092" r="0.042" fill="#2b2e33"/>`;

const CAR = `
  <linearGradient id="hr-body" x1="0" y1="-0.2" x2="0" y2="-0.03" gradientUnits="userSpaceOnUse">
    <stop offset="0" stop-color="#ff4a4f"/>
    <stop offset="0.55" stop-color="#d4202a"/>
    <stop offset="1" stop-color="#7d0f16"/>
  </linearGradient>
  <radialGradient id="hr-rim" cx="0.4" cy="0.35" r="0.7">
    <stop offset="0" stop-color="#9da3aa"/>
    <stop offset="1" stop-color="#4b4f55"/>
  </radialGradient>
  <radialGradient id="hr-tyre" cx="0.4" cy="0.35" r="0.75">
    <stop offset="0" stop-color="#2c2e32"/>
    <stop offset="1" stop-color="#0c0d0e"/>
  </radialGradient>
  <linearGradient id="hr-shine" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#fff" stop-opacity="0"/>
    <stop offset="0.45" stop-color="#fff" stop-opacity="0.75"/>
    <stop offset="1" stop-color="#fff" stop-opacity="0"/>
  </linearGradient>
  <filter id="hr-blur" x="-20%" y="-200%" width="140%" height="500%">
    <feGaussianBlur stdDeviation="0.012"/>
  </filter>
  <!-- motion blur: horizontal only, in car units (1 = car length) -->
  <filter id="hr-motion" x="-60%" y="-20%" width="220%" height="140%">
    <feGaussianBlur stdDeviation="0.2 0"/>
  </filter>
  <filter id="hr-glow" x="-10%" y="-400%" width="120%" height="900%">
    <feGaussianBlur stdDeviation="1.6"/>
  </filter>
  <linearGradient id="hr-trail" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="1" y2="0">
    <stop offset="0" stop-color="#ff4a4f" stop-opacity="0"/>
    <stop offset="0.7" stop-color="#ff4a4f" stop-opacity="0.55"/>
    <stop offset="1" stop-color="#ffd0d1" stop-opacity="0.95"/>
  </linearGradient>
  <linearGradient id="hr-helmet" x1="0" y1="0" x2="0" y2="1">
    <stop offset="0" stop-color="#ffe066"/>
    <stop offset="1" stop-color="#e0a800"/>
  </linearGradient>
  <g id="hero-racer-car">
    <g class="hero-racer__lines" stroke="#d4202a" stroke-linecap="round">
      <line x1="-0.56" y1="-0.15" x2="-1.4" y2="-0.15" stroke-width="0.012" opacity="0.45"/>
      <line x1="-0.56" y1="-0.09" x2="-1.8" y2="-0.09" stroke-width="0.016" opacity="0.55"/>
      <line x1="-0.5" y1="-0.03" x2="-1.15" y2="-0.03" stroke-width="0.01" opacity="0.35"/>
    </g>
    <ellipse cx="0.02" cy="-0.004" rx="0.52" ry="0.022" fill="#000" opacity="0.35" filter="url(#hr-blur)"/>
    <!-- far side: wheels and rear-wing endplate, set back and up -->
    ${FAR_WHEEL(-0.33)}
    ${FAR_WHEEL(0.2)}
    <path d="M-0.475 -0.232 L-0.405 -0.232 L-0.405 -0.12 L-0.475 -0.12 Z" fill="#0e0f11"/>
    <path d="M0.4 -0.038 L0.56 -0.036 L0.555 -0.048 L0.42 -0.05 Z" fill="#0e0f11"/>
    <!-- floor and diffuser -->
    <path d="M-0.47 -0.03 L0.36 -0.026 L0.36 -0.018 L-0.44 -0.02 Z" fill="#17181b"/>
    <!-- main body: engine cover, airbox, cockpit, nose -->
    <path fill="url(#hr-body)" d="
      M-0.46 -0.034
      L0.38 -0.03
      C0.44 -0.032 0.49 -0.036 0.515 -0.04
      C0.5 -0.056 0.42 -0.068 0.3 -0.08
      L0.13 -0.098
      C0.09 -0.104 0.06 -0.112 0.035 -0.12
      L-0.07 -0.122
      L-0.085 -0.168
      C-0.1 -0.18 -0.14 -0.184 -0.17 -0.175
      C-0.26 -0.15 -0.36 -0.112 -0.44 -0.098
      Z"/>
    <!-- sidepod shadow and intake -->
    <path d="M-0.28 -0.06 C-0.2 -0.064 -0.05 -0.068 0.04 -0.076 L0.05 -0.098 C0.0 -0.096 -0.06 -0.094 -0.09 -0.09 C-0.18 -0.08 -0.25 -0.072 -0.28 -0.06 Z" fill="#000" opacity="0.18"/>
    <path d="M0.03 -0.098 L0.06 -0.098 L0.055 -0.075 L0.03 -0.077 Z" fill="#111"/>
    <!-- top-surface highlight along the spine of the car -->
    <path d="M-0.4 -0.105 C-0.3 -0.13 -0.2 -0.165 -0.15 -0.172 L-0.14 -0.164 C-0.2 -0.155 -0.3 -0.122 -0.4 -0.098 Z" fill="url(#hr-shine)" opacity="0.7"/>
    <path d="M0.06 -0.108 C0.15 -0.096 0.3 -0.078 0.48 -0.05 L0.47 -0.046 C0.3 -0.07 0.15 -0.088 0.06 -0.1 Z" fill="url(#hr-shine)" opacity="0.8"/>
    <!-- livery stripe and number -->
    <path d="M-0.42 -0.075 C-0.2 -0.082 0.1 -0.083 0.48 -0.046 L0.48 -0.04 C0.1 -0.07 -0.2 -0.07 -0.42 -0.066 Z" fill="#fff" opacity="0.92"/>
    <text x="-0.235" y="-0.098" font-size="0.05" font-weight="800" font-family="Inter, sans-serif" fill="#fff" font-style="italic">27</text>
    <!-- airbox intake -->
    <path d="M-0.085 -0.168 L-0.07 -0.168 L-0.064 -0.15 L-0.08 -0.15 Z" fill="#111"/>
    <!-- driver helmet and visor -->
    <circle cx="-0.035" cy="-0.128" r="0.026" fill="url(#hr-helmet)"/>
    <path d="M-0.026 -0.137 L-0.01 -0.135 L-0.012 -0.124 L-0.028 -0.126 Z" fill="#1d2a3a"/>
    <!-- halo -->
    <path d="M0.035 -0.12 C0.02 -0.158 -0.04 -0.166 -0.085 -0.158" fill="none" stroke="#1b1c1f" stroke-width="0.011" stroke-linecap="round"/>
    <!-- rear wing: endplate, main plane, flap, pillar -->
    <path d="M-0.505 -0.215 L-0.43 -0.215 L-0.43 -0.1 L-0.47 -0.085 L-0.505 -0.11 Z" fill="#1b1c1f"/>
    <path d="M-0.515 -0.222 L-0.425 -0.226 L-0.395 -0.24 L-0.485 -0.236 Z" fill="#ff5a5f"/>
    <path d="M-0.515 -0.222 L-0.425 -0.226 L-0.428 -0.208 L-0.512 -0.207 Z" fill="#b51a23"/>
    <rect x="-0.47" y="-0.2" width="0.012" height="0.1" fill="#2a2c30"/>
    <!-- front wing -->
    <path d="M0.36 -0.016 L0.545 -0.014 L0.54 -0.03 L0.47 -0.024 L0.38 -0.026 Z" fill="#1b1c1f"/>
    <path d="M0.515 -0.05 L0.545 -0.05 L0.545 -0.012 L0.515 -0.012 Z" fill="#d4202a"/>
    <!-- suspension arms -->
    <path d="M0.2 -0.074 L0.12 -0.084 M0.2 -0.074 L0.13 -0.06 M-0.33 -0.074 L-0.25 -0.08 M-0.33 -0.074 L-0.26 -0.058" stroke="#1b1c1f" stroke-width="0.007"/>
    ${WHEEL(-0.33)}
    ${WHEEL(0.2)}
  </g>`;

type Pose = { x: number; y: number; angle: number; sx: number; sy: number };

// Wrap each letter in a span so it can bounce when the car hits it. Words
// are kept whole so the title still wraps only at spaces.
function splitLetters(h1: HTMLElement): HTMLSpanElement[] {
  const text = h1.textContent ?? "";
  h1.setAttribute("aria-label", text.replace(/ /g, " "));
  h1.textContent = "";
  const letters: HTMLSpanElement[] = [];
  for (const part of text.split(/([  ])/)) {
    if (part === " " || part === " ") {
      h1.append(part);
      continue;
    }
    const word = document.createElement("span");
    word.className = "hero-racer-word";
    word.setAttribute("aria-hidden", "true");
    for (const ch of part) {
      const s = document.createElement("span");
      s.className = "hero-racer-letter";
      s.textContent = ch;
      word.append(s);
      letters.push(s);
    }
    h1.append(word);
  }
  return letters;
}

function start(h1: HTMLElement) {
  const letters = splitLetters(h1);
  let spans: { el: HTMLSpanElement; l: number; r: number; top: number; until: number }[] = [];
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.classList.add("hero-racer");
  svg.setAttribute("aria-hidden", "true");
  h1.appendChild(svg);
  svg.innerHTML =
    `<defs>${CAR}</defs>` +
    `<path class="hero-racer__trail" fill="none" stroke="url(#hr-trail)" stroke-linecap="round" filter="url(#hr-glow)"/>` +
    `<path class="hero-racer__trail-core" fill="none" stroke="url(#hr-trail)" stroke-linecap="round"/>` +
    `<g class="hero-racer__smoke"></g>` +
    `<use href="#hero-racer-car" class="hero-racer__blur" filter="url(#hr-motion)"/>` +
    `<use href="#hero-racer-car" class="hero-racer__main"/>`;
  const main = svg.querySelector<SVGUseElement>(".hero-racer__main")!;
  const blur = svg.querySelector<SVGUseElement>(".hero-racer__blur")!;
  const trailGlow = svg.querySelector<SVGPathElement>(".hero-racer__trail")!;
  const trailCore = svg.querySelector<SVGPathElement>(".hero-racer__trail-core")!;
  const trailGrad = svg.querySelector<SVGLinearGradientElement>("#hr-trail")!;
  const smokeLayer = svg.querySelector<SVGGElement>(".hero-racer__smoke")!;
  const speedLines = svg.querySelector<SVGGElement>(".hero-racer__lines")!;
  const wheels = [...svg.querySelectorAll<SVGGElement>(".hero-racer__wheel")];
  const spokes = [...svg.querySelectorAll<SVGPathElement>(".hero-racer__spokes")];

  let lines: Line[] = [];
  let size = 48;
  let exitX = 0; // just past the right edge of the page, in title coordinates
  let li = 0;
  let x = 0, y = 0, vx = 0, angle = 0, spin = 0;
  let phase: "idle" | "go" | "fading" = "idle";
  let phaseT = 0;
  let shakeT = 0;
  const history: Pose[] = [];
  const trail: { x: number; y: number; t: number }[] = [];
  const smoke: { el: SVGCircleElement; t: number; x: number; y: number; vx: number; vy: number }[] = [];

  const L = () => size * 1.45; // car length
  const RAMP = 0.7; // seconds from a slow roll to top speed
  let kicked = false;
  const SHAKE = 0.2;

  const rebuild = () => {
    const r = readGround(h1);
    size = r.size;
    lines = r.lines.map((l) => ({
      ...l,
      road: hoverRoad(l.ground, l.x0, l.x1, L(), r.size),
    }));
    li = Math.min(li, lines.length - 1);
    const box = h1.getBoundingClientRect();
    exitX = document.documentElement.clientWidth - box.left + L();
    spans = letters.map((el) => {
      const r = el.getBoundingClientRect();
      return { el, l: r.left - box.left, r: r.right - box.left, top: r.top - box.top, until: 0 };
    });
  };

  const roadAt = (line: Line, cx: number) => {
    const i = Math.max(0, Math.min(line.road.length - 1, Math.round(cx)));
    return line.road[i];
  };

  const enterLine = (i: number) => {
    li = i;
    const line = lines[li];
    x = line.x0 + L() * 0.5;
    y = roadAt(line, x);
    vx = 0;
    angle = 0;
    history.length = 0;
  };

  const pose = (p: Pose) =>
    `translate(${p.x} ${p.y}) rotate(${(p.angle * 180) / Math.PI}) scale(${p.sx} ${p.sy})`;

  // A point on the car (in car units) in title coordinates.
  const onCar = (p: Pose, lx: number, ly: number) => {
    const c = Math.cos(p.angle), sn = Math.sin(p.angle);
    return { x: p.x + lx * p.sx * c - ly * p.sy * sn, y: p.y + lx * p.sx * sn + ly * p.sy * c };
  };

  const puff = (px: number, py: number, strength: number) => {
    const el = document.createElementNS("http://www.w3.org/2000/svg", "circle");
    el.setAttribute("fill", "#b9bec4");
    smokeLayer.appendChild(el);
    smoke.push({
      el,
      t: 0,
      x: px,
      y: py,
      vx: -size * (1.5 + Math.random() * 2.5) * strength,
      vy: -size * (0.2 + Math.random() * 0.5),
    });
  };

  const setCarVisible = (v: boolean) => {
    main.style.display = blur.style.display = v ? "" : "none";
  };

  let last = 0;
  const tick = (now: number) => {
    const dt = Math.min(1 / 30, (now - last) / 1000);
    last = now;
    phaseT += dt;
    const line = lines[li];
    const len = L();
    const vmax = size * 42; // px/s

    if (line && phase === "go") {
      // Roll away slowly, then pile on speed (an ease-in over RAMP seconds),
      // sitting down on the rear while it accelerates.
      const k = Math.min(1, phaseT / RAMP);
      vx = Math.max(size * 1.2, vmax * Math.pow(k, 2.2));
      x += vx * dt;
      y = roadAt(line, x);
      spin += (vx * dt) / (len * 0.074);
      const squat = k < 1 ? k : Math.max(0, 1 - (phaseT - RAMP) / 0.15);
      if (phaseT < 0.35 && Math.random() < 0.5) {
        const rear = onCar({ x, y, angle, sx: len, sy: len }, -0.36, 0);
        puff(rear.x, rear.y, 0.6);
      }
      // A kick of camera shake as it hits top speed.
      if (k >= 1 && !kicked) {
        kicked = true;
        shakeT = SHAKE;
      }

      // Pitch follows the road's gentle slope, eased so it never twitches.
      const ahead = roadAt(line, x + len * 0.4), behind = roadAt(line, x - len * 0.4);
      const target = Math.max(-0.1, Math.min(0.1, Math.atan2(ahead - behind, len * 0.8)));
      angle += (target - angle) * Math.min(1, dt * 6);

      const s = vx / vmax; // 0..1
      const p: Pose = {
        x,
        y,
        angle: angle - s * 0.03 - squat * 0.05,
        sx: len * (1 + 0.08 * s),
        sy: len * (1 - 0.05 * s - 0.06 * squat),
      };
      main.setAttribute("transform", pose(p));
      history.unshift(p);
      history.length = Math.min(history.length, 6);
      blur.setAttribute("transform", pose(history[Math.min(2, history.length - 1)]));
      blur.style.opacity = String(0.7 * s);
      speedLines.style.opacity = String(Math.max(0, (s - 0.4) / 0.6));
      for (const sp of spokes) sp.style.opacity = String(1 - 0.85 * Math.min(1, s * 1.5));
      for (const w of wheels) {
        w.setAttribute("transform", `translate(${w.dataset.x} ${w.dataset.y}) rotate(${(spin * 180) / Math.PI})`);
      }
      {
        const tail = onCar(p, -0.5, -0.06);
        trail.push({ x: tail.x, y: tail.y, t: now });
      }

      // Letters under the car lean in its wind and flash.
      for (const sp of spans) {
        if (Math.abs(sp.top - line.top) > size * 0.5) continue;
        if (sp.r > x - len * 0.45 && sp.l < x + len * 0.3) sp.until = now + 70;
      }

      // Off the right edge of the page: next line, or leave the trail to fade.
      if (x > exitX) {
        if (li + 1 < lines.length) {
          enterLine(li + 1);
        } else {
          phase = "fading";
          phaseT = 0;
          setCarVisible(false);
        }
      }
    }
    for (const sp of spans) sp.el.classList.toggle("is-hit", sp.until > now);

    // Light trail from the taillight, a little under half a second long.
    while (trail.length && now - trail[0].t > 420) trail.shift();
    if (trail.length > 1) {
      const d = "M" + trail.map((q) => `${q.x.toFixed(1)} ${q.y.toFixed(1)}`).join(" L");
      trailGlow.setAttribute("d", d);
      trailCore.setAttribute("d", d);
      trailGlow.style.strokeWidth = `${size * 0.09}px`;
      trailCore.style.strokeWidth = `${size * 0.025}px`;
      trailGrad.setAttribute("x1", String(trail[0].x));
      trailGrad.setAttribute("x2", String(trail[trail.length - 1].x + 0.01));
    } else {
      trailGlow.setAttribute("d", "");
      trailCore.setAttribute("d", "");
    }

    for (let i = smoke.length - 1; i >= 0; i--) {
      const m = smoke[i];
      m.t += dt;
      const k = m.t / 0.55;
      if (k >= 1) {
        m.el.remove();
        smoke.splice(i, 1);
        continue;
      }
      m.x += m.vx * dt;
      m.y += m.vy * dt;
      m.el.setAttribute("cx", String(m.x));
      m.el.setAttribute("cy", String(m.y));
      m.el.setAttribute("r", String(size * (0.04 + 0.16 * k)));
      m.el.setAttribute("opacity", String(0.45 * (1 - k)));
    }

    // Camera shake at launch: a couple of pixels, dying away.
    if (shakeT > 0) {
      shakeT = Math.max(0, shakeT - dt);
      const a = (shakeT / SHAKE) * size * 0.035;
      h1.style.translate = `${(Math.random() - 0.5) * 2 * a}px ${(Math.random() - 0.5) * 2 * a}px`;
    } else {
      h1.style.translate = "";
    }

    const busy = phase === "go" || trail.length > 0 || smoke.length > 0 || shakeT > 0;
    if (phase === "fading" && !busy) phase = "idle";
    if (busy || spans.some((sp) => sp.el.classList.contains("is-hit"))) requestAnimationFrame(tick);
    else phase = "idle";
  };

  // One lap per call; ignored while a lap is already running.
  const run = () => {
    if (phase !== "idle" || !lines.length) return;
    enterLine(0);
    phase = "go";
    phaseT = 0;
    kicked = false;
    setCarVisible(true);
    requestAnimationFrame((t) => {
      last = t;
      tick(t);
    });
  };

  rebuild();
  new ResizeObserver(() => rebuild()).observe(h1);
  setCarVisible(false);

  // Only selecting the word "Fast" starts a lap.
  const fast = [...h1.querySelectorAll<HTMLElement>(".hero-racer-word")].find(
    (w) => w.textContent?.toLowerCase() === "fast",
  );
  if (fast) {
    document.addEventListener("selectionchange", () => {
      const sel = document.getSelection();
      if (sel && !sel.isCollapsed && sel.containsNode(fast, true)) run();
    });
  }
}

const h1 = document.querySelector<HTMLElement>(".hero h1");
if (h1) {
  document.fonts.ready.then(() => start(h1));
}
