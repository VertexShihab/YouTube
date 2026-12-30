// Tiny AnimatedVectorDrawable player for the RVX splash animations.
// splash-data.js holds the converted vectors + animators (see
// work/rvx-branding/build-splash.cjs); this module builds an SVG from
// the vector tree and drives the animators with requestAnimationFrame.
//
// Supported (the only properties the RVX splash AVDs use):
//   groups: scaleX scaleY rotation translateX translateY translateXY
//   paths:  pathData (morph, same command structure) fillAlpha
//           strokeAlpha strokeColor strokeWidth trimPathStart
//           trimPathEnd trimPathOffset
// Interpolators: cubic-bezier arrays + the framework's accdec (accelerate-
// decelerate), dec (decelerate quad), over (overshoot tension 2), linear.

const NS = "http://www.w3.org/2000/svg";
const NUM_RE = /-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;

function tokenizePath(d) {
  const out = [];
  const re = /[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/gi;
  let m;
  while ((m = re.exec(String(d || "")))) {
    const tok = m[0];
    out.push(/[a-zA-Z]/.test(tok) ? tok : Number(tok));
  }
  return out;
}

const fmtNum = (n) => {
  const v = Math.round(n * 100) / 100;
  return v === 0 ? "0" : String(v);
};

/** Interpolate between two path strings with identical command layout.
 *  Returns `a`/`b` when the structures differ. Pure. */
export function morphPath(a, b, t) {
  if (t <= 0 || a === b) return a;
  if (t >= 1) return b;
  const ta = tokenizePath(a);
  const tb = tokenizePath(b);
  if (ta.length !== tb.length) return t < 0.5 ? a : b;
  let out = "";
  let prevNum = false;
  for (let i = 0; i < ta.length; i++) {
    const x = ta[i];
    const y = tb[i];
    if (typeof x === "string" || typeof y === "string") {
      if (x !== y) return t < 0.5 ? a : b;
      out += x;
      prevNum = false;
    } else {
      if (prevNum) out += " ";
      out += fmtNum(x + (y - x) * t);
      prevNum = true;
    }
  }
  return out;
}

function hexToRgb(hex) {
  const h = String(hex || "#000000").replace("#", "");
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h, 16);
  if (!Number.isFinite(n)) return [0, 0, 0];
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/** Interpolate two #rrggbb colours. Pure. */
export function mixColor(a, b, t) {
  if (t <= 0) return a;
  if (t >= 1) return b;
  const ca = hexToRgb(a);
  const cb = hexToRgb(b);
  let out = "#";
  for (let i = 0; i < 3; i++) {
    const v = Math.round(ca[i] + (cb[i] - ca[i]) * t);
    out += (v < 16 ? "0" : "") + v.toString(16);
  }
  return out;
}

/* --------------------------- interpolators --------------------------- */

function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const sampleX = (t) => ((ax * t + bx) * t + cx) * t;
  const sampleY = (t) => ((ay * t + by) * t + cy) * t;
  const sampleDX = (t) => (3 * ax * t + 2 * bx) * t + cx;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x;
      if (Math.abs(err) < 1e-5) return sampleY(t);
      const d = sampleDX(t);
      if (Math.abs(d) < 1e-6) break;
      t -= err / d;
    }
    let lo = 0;
    let hi = 1;
    t = x;
    for (let i = 0; i < 24; i++) {
      const v = sampleX(t);
      if (Math.abs(v - x) < 1e-5) break;
      if (v < x) lo = t;
      else hi = t;
      t = (lo + hi) / 2;
    }
    return sampleY(t);
  };
}

const NAMED = {
  linear: (t) => t,
  // AccelerateDecelerateInterpolator
  accdec: (t) => Math.cos((t + 1) * Math.PI) / 2 + 0.5,
  // DecelerateInterpolator(factor = 1)
  dec: (t) => 1 - (1 - t) * (1 - t),
  // OvershootInterpolator(tension = 2)
  over: (t) => {
    const s = t - 1;
    return s * s * (3 * s + 2) + 1;
  },
};

const interpCache = new Map();
/** Resolve a data interpolator spec to a function. Pure/cached. */
export function resolveInterp(spec) {
  if (typeof spec === "function") return spec;
  const key = Array.isArray(spec) ? spec.join(",") : String(spec || "linear");
  if (interpCache.has(key)) return interpCache.get(key);
  let fn;
  if (Array.isArray(spec) && spec.length === 4) fn = bezier(...spec.map(Number));
  else fn = NAMED[key] || NAMED.linear;
  interpCache.set(key, fn);
  return fn;
}

/* -------------------------- translateXY path -------------------------- */

function cubicSegments(d) {
  const toks = tokenizePath(d);
  const segs = [];
  let i = 0;
  let x = 0;
  let y = 0;
  let cmd = "";
  const num = () => (i < toks.length && typeof toks[i] === "number" ? toks[i++] : 0);
  while (i < toks.length) {
    if (typeof toks[i] === "string") cmd = toks[i++];
    if (cmd === "M" || cmd === "m") {
      const nx = num();
      const ny = num();
      x = cmd === "m" ? x + nx : nx;
      y = cmd === "m" ? y + ny : ny;
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      const nx = cmd === "l" ? x + num() : num();
      const ny = cmd === "l" ? y + num() : num();
      segs.push([x, y, x + (nx - x) / 3, y + (ny - y) / 3, x + ((nx - x) * 2) / 3, y + ((ny - y) * 2) / 3, nx, ny]);
      x = nx;
      y = ny;
    } else if (cmd === "C" || cmd === "c") {
      const rel = cmd === "c";
      const x1 = num() + (rel ? x : 0);
      const y1 = num() + (rel ? y : 0);
      const x2 = num() + (rel ? x : 0);
      const y2 = num() + (rel ? y : 0);
      const nx = num() + (rel ? x : 0);
      const ny = num() + (rel ? y : 0);
      segs.push([x, y, x1, y1, x2, y2, nx, ny]);
      x = nx;
      y = ny;
    } else if (cmd === "Q" || cmd === "q") {
      const rel = cmd === "q";
      const qx = num() + (rel ? x : 0);
      const qy = num() + (rel ? y : 0);
      const nx = num() + (rel ? x : 0);
      const ny = num() + (rel ? y : 0);
      segs.push([
        x, y,
        x + ((qx - x) * 2) / 3, y + ((qy - y) * 2) / 3,
        nx + ((qx - nx) * 2) / 3, ny + ((qy - ny) * 2) / 3,
        nx, ny,
      ]);
      x = nx;
      y = ny;
    } else {
      break;
    }
  }
  return segs;
}

function cubicAt(seg, t) {
  const u = 1 - t;
  const a = u * u * u;
  const b = 3 * u * u * t;
  const c = 3 * u * t * t;
  const e = t * t * t;
  return [a * seg[0] + b * seg[2] + c * seg[4] + e * seg[6], a * seg[1] + b * seg[3] + c * seg[5] + e * seg[7]];
}

/** Point on a Lottie/Android translateXY path at arc-length fraction t. Pure. */
export function evalPathPoint(d, t) {
  const segs = cubicSegments(d);
  if (!segs.length) return { x: 0, y: 0 };
  if (segs.length === 1 && segs[0][0] === segs[0][2] && segs[0][1] === segs[0][3] && segs[0][4] === segs[0][6] && segs[0][5] === segs[0][7]) {
    // Degenerate straight control: use plain de Casteljau.
    const p = cubicAt(segs[0], Math.max(0, Math.min(1, t)));
    return { x: p[0], y: p[1] };
  }
  const STEPS = 24;
  let total = 0;
  const samples = [];
  let prev = cubicAt(segs[0], 0);
  for (const seg of segs) {
    for (let i = 1; i <= STEPS; i++) {
      const p = cubicAt(seg, i / STEPS);
      const len = Math.hypot(p[0] - prev[0], p[1] - prev[1]);
      total += len;
      samples.push({ len, at: total, p });
      prev = p;
    }
  }
  if (total <= 0) return { x: segs[0][0], y: segs[0][1] };
  const target = Math.max(0, Math.min(1, t)) * total;
  let before = 0;
  let bp = cubicAt(segs[0], 0);
  for (const s of samples) {
    if (target <= s.at) {
      const f = s.len > 0 ? (target - before) / s.len : 0;
      return { x: bp[0] + (s.p[0] - bp[0]) * f, y: bp[1] + (s.p[1] - bp[1]) * f };
    }
    before = s.at;
    bp = s.p;
  }
  return { x: samples[samples.length - 1].p[0], y: samples[samples.length - 1].p[1] };
}

/* ------------------------------- player ------------------------------- */

function mixValue(a, eased) {
  if (a.prop === "translateXY") return evalPathPoint(a.from, eased);
  if (typeof a.from === "number") return a.from + (a.to - a.from) * eased;
  if (a.type === 2 || /^[Mm]/.test(String(a.from))) return morphPath(a.from, a.to, eased);
  if (typeof a.from === "string" && a.from.startsWith("#")) return mixColor(a.from, a.to, eased);
  return eased < 0.5 ? a.from : a.to;
}

function endValue(a) {
  if (a.prop === "translateXY") return evalPathPoint(a.from, 1);
  return a.to;
}

function valueAt(list, t, base) {
  let v = base;
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (t < a.start) break;
    if (t >= a.start + a.dur) {
      v = endValue(a);
      continue;
    }
    const f = a.dur > 0 ? (t - a.start) / a.dur : 1;
    v = mixValue(a, a.fn(f));
    break;
  }
  return v;
}

/**
 * Build the animated SVG inside `container` and drive it from `data`
 * ({ w, h, tree, anims }) with the interpolator table from splash-data.js.
 * Returns { svg, total, play(), stop(), seek(ms) }.
 */
export function createSplashPlayer(container, data, interpTable, opts = {}) {
  const doc = container.ownerDocument;
  let uid = 0;
  const svg = doc.createElementNS(NS, "svg");
  svg.setAttribute("viewBox", `0 0 ${data.w} ${data.h}`);
  svg.setAttribute("preserveAspectRatio", "xMidYMid meet");
  svg.setAttribute("class", "splash-svg");
  svg.setAttribute("aria-hidden", "true");
  const defs = doc.createElementNS(NS, "defs");
  svg.appendChild(defs);
  const records = [];
  const byName = new Map();

  const register = (rec) => {
    records.push(rec);
    if (rec.name) {
      const list = byName.get(rec.name);
      if (list) list.push(rec);
      else byName.set(rec.name, [rec]);
    }
  };

  function build(parent, nodes) {
    let host = parent;
    for (const n of nodes) {
      if (n.t === "c") {
        const id = `sp-clip-${++uid}`;
        const cp = doc.createElementNS(NS, "clipPath");
        cp.setAttribute("id", id);
        const p = doc.createElementNS(NS, "path");
        p.setAttribute("d", n.d);
        cp.appendChild(p);
        defs.appendChild(cp);
        host = doc.createElementNS(NS, "g");
        host.setAttribute("clip-path", `url(#${id})`);
        parent.appendChild(host);
        continue;
      }
      if (n.t === "g") {
        const g = doc.createElementNS(NS, "g");
        host.appendChild(g);
        const rec = {
          kind: "g",
          name: n.n || "",
          el: g,
          px: n.px || 0,
          py: n.py || 0,
          tx: n.tx || 0,
          ty: n.ty || 0,
          sx: n.sx === undefined ? 1 : n.sx,
          sy: n.sy === undefined ? 1 : n.sy,
          rot: n.rot || 0,
          props: null,
        };
        register(rec);
        paintGroup(rec, rec.tx, rec.ty, rec.sx, rec.sy, rec.rot);
        build(g, n.c || []);
        continue;
      }
      if (n.t === "p") {
        const p = doc.createElementNS(NS, "path");
        const rec = {
          kind: "p",
          name: n.n || "",
          el: p,
          d: n.d,
          fc: n.fc || "",
          fa: n.fa === undefined ? 1 : n.fa,
          sc: n.sc || "",
          sa: n.sa === undefined ? 1 : n.sa,
          sw: n.sw || 0,
          cap: n.cap || "butt",
          join: n.join || "miter",
          t0: n.t0 || 0,
          t1: n.t1 === undefined ? 1 : n.t1,
          to: n.to || 0,
          eo: !!n.eo,
          length: -1,
          props: null,
        };
        paintPath(rec, rec.d, rec.fc, rec.fa, rec.sc, rec.sa, rec.sw, rec.t0, rec.t1, rec.to);
        host.appendChild(p);
        register(rec);
      }
    }
  }

  function paintGroup(rec, tx, ty, sx, sy, rot) {
    const px = rec.px;
    const py = rec.py;
    let tr = "";
    if (tx || ty || px || py) tr += `translate(${fmtNum(tx + px)} ${fmtNum(ty + py)})`;
    if (rot) tr += ` rotate(${fmtNum(rot)})`;
    if (sx !== 1 || sy !== 1) tr += ` scale(${fmtNum(sx)} ${fmtNum(sy)})`;
    if (px || py) tr += ` translate(${fmtNum(-px)} ${fmtNum(-py)})`;
    if (tr) rec.el.setAttribute("transform", tr.trim());
    else rec.el.removeAttribute("transform");
  }

  function paintPath(rec, d, fc, fa, sc, sa, sw, t0, t1, to) {
    const el = rec.el;
    if (d !== rec.paintedD) {
      el.setAttribute("d", d);
      rec.paintedD = d;
    }
    if (fc) {
      el.setAttribute("fill", fc);
      el.setAttribute("fill-opacity", fmtNum(fa));
    } else {
      el.setAttribute("fill", "none");
      el.removeAttribute("fill-opacity");
    }
    el.setAttribute("fill-rule", rec.eo ? "evenodd" : "nonzero");
    if (sc) {
      el.setAttribute("stroke", sc);
      el.setAttribute("stroke-width", fmtNum(Math.max(0, sw)));
      if (rec.cap !== "butt") el.setAttribute("stroke-linecap", rec.cap);
      else el.removeAttribute("stroke-linecap");
      if (rec.join !== "miter") el.setAttribute("stroke-linejoin", rec.join);
      else el.removeAttribute("stroke-linejoin");
      // Trim paths -> dash pattern along the stroke.
      let hidden = false;
      if (t0 !== 0 || t1 !== 1 || to !== 0) {
        if (rec.length < 0) {
          try {
            // A detached path reports 0; leave it uncached so the first
            // frame after insertion measures again.
            const measured = el.getTotalLength();
            if (measured > 0) rec.length = measured;
          } catch {
            /* not laid out yet */
          }
        }
        const L = rec.length > 0 ? rec.length : 0;
        if (L > 0) {
          const s = (((t0 + to) % 1) + 1) % 1;
          let e = (((t1 + to) % 1) + 1) % 1;
          if (e < s) e = 1;
          const vis = Math.max(0, (e - s) * L);
          if (vis <= 0.001) {
            hidden = true;
          } else {
            el.setAttribute("stroke-dasharray", `${vis.toFixed(2)} ${L.toFixed(2)}`);
            el.setAttribute("stroke-dashoffset", (-s * L).toFixed(2));
            rec.trimmed = true;
          }
        }
      } else if (rec.trimmed) {
        el.removeAttribute("stroke-dasharray");
        el.removeAttribute("stroke-dashoffset");
        rec.trimmed = false;
      }
      el.setAttribute("stroke-opacity", hidden ? "0" : fmtNum(sa));
    } else {
      el.removeAttribute("stroke");
      el.removeAttribute("stroke-opacity");
      el.removeAttribute("stroke-width");
      el.removeAttribute("stroke-dasharray");
      el.removeAttribute("stroke-dashoffset");
    }
  }

  build(svg, data.tree || []);
  container.appendChild(svg);

  // Compile the animators onto the named records.
  let total = 0;
  const animated = [];
  for (const a of data.anims || []) {
    const [target, prop, from, to, start, dur, interpId, pxName, pyName] = a;
    total = Math.max(total, start + dur);
    const recs = byName.get(target);
    if (!recs) continue;
    const fn = resolveInterp(interpTable ? interpTable[interpId] : interpId);
    const isPath = typeof from === "string" && /^[Mm]/.test(from);
    const type = prop === "translateXY" ? 2 : typeof from === "number" ? 0 : isPath ? 2 : typeof from === "string" && from.startsWith("#") ? 3 : 0;
    for (const rec of recs) {
      if (!rec.props) {
        rec.props = new Map();
        animated.push(rec);
      }
      const list = rec.props.get(prop) || [];
      list.push({
        prop,
        from,
        to,
        start,
        dur,
        fn,
        type,
        px: (pxName || "translateX").toLowerCase(),
        py: (pyName || "translateY").toLowerCase(),
      });
      rec.props.set(prop, list);
    }
  }
  for (const rec of animated) {
    for (const list of rec.props.values()) list.sort((a, b) => a.start - b.start);
  }

  function applyAt(t) {
    for (const rec of animated) {
      const props = rec.props;
      if (rec.kind === "g") {
        let tx = rec.tx;
        let ty = rec.ty;
        let sx = rec.sx;
        let sy = rec.sy;
        let rot = rec.rot;
        if (props.has("translateXY")) {
          const pt = valueAt(props.get("translateXY"), t, { x: rec.tx, y: rec.ty });
          tx = pt.x;
          ty = pt.y;
        }
        if (props.has("translateX")) tx = valueAt(props.get("translateX"), t, rec.tx);
        if (props.has("translateY")) ty = valueAt(props.get("translateY"), t, rec.ty);
        if (props.has("scaleX")) sx = valueAt(props.get("scaleX"), t, rec.sx);
        if (props.has("scaleY")) sy = valueAt(props.get("scaleY"), t, rec.sy);
        if (props.has("rotation")) rot = valueAt(props.get("rotation"), t, rec.rot);
        paintGroup(rec, tx, ty, sx, sy, rot);
      } else {
        const d = props.has("pathData") ? valueAt(props.get("pathData"), t, rec.d) : rec.d;
        const fc = props.has("fillColor") ? valueAt(props.get("fillColor"), t, rec.fc) : rec.fc;
        const fa = props.has("fillAlpha") ? valueAt(props.get("fillAlpha"), t, rec.fa) : rec.fa;
        const sc = props.has("strokeColor") ? valueAt(props.get("strokeColor"), t, rec.sc) : rec.sc;
        const sa = props.has("strokeAlpha") ? valueAt(props.get("strokeAlpha"), t, rec.sa) : rec.sa;
        const sw = props.has("strokeWidth") ? valueAt(props.get("strokeWidth"), t, rec.sw) : rec.sw;
        const t0 = props.has("trimPathStart") ? valueAt(props.get("trimPathStart"), t, rec.t0) : rec.t0;
        const t1 = props.has("trimPathEnd") ? valueAt(props.get("trimPathEnd"), t, rec.t1) : rec.t1;
        const to = props.has("trimPathOffset") ? valueAt(props.get("trimPathOffset"), t, rec.to) : rec.to;
        paintPath(rec, d, fc, fa, sc, sa, sw, t0, t1, to);
      }
    }
  }

  let raf = 0;
  let stopped = false;
  let startAt = 0;

  function frame(at) {
    if (stopped) return;
    // The rAF timestamp is the clock (not performance.now()): the two can
    // differ on the first frame in some WebViews, and this keeps elapsed
    // time monotonic from the first presented frame.
    if (!startAt) startAt = at;
    const t = Math.max(0, at - startAt);
    applyAt(Math.min(t, total));
    if (t >= total) {
      stopped = true;
      opts.onDone?.();
      return;
    }
    raf = requestAnimationFrame(frame);
  }

  function play() {
    stopped = false;
    applyAt(0);
    startAt = 0;
    if (typeof requestAnimationFrame === "function") raf = requestAnimationFrame(frame);
  }

  function stop() {
    stopped = true;
    if (raf && typeof cancelAnimationFrame === "function") cancelAnimationFrame(raf);
    raf = 0;
  }

  applyAt(0);
  return { svg, total, play, stop, seek: applyAt };
}
