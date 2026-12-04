// tree-drawer.js: the "Draw a phylogenetic tree" page (draw-tree.html).
// Reads a pasted tree with newick.js, lays it out as rectangular, circular or
// unrooted, and draws it as SVG with explicit colours and system fonts, so a
// download is exactly what is on screen. Nothing leaves the browser: the tree
// and the settings are kept in localStorage between visits.
import * as nw from "./newick.js";

const $ = (id) => document.getElementById(id);
const NS = "http://www.w3.org/2000/svg";
const INK = "#1a1a1a";
const NUMS = "#4d4d4d";
// Okabe–Ito, without its yellow (too faint on white): distinct for the common
// kinds of colour blindness, in a fixed order
const PALETTE = ["#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9"];
const PALETTE_NAMES = ["blue", "vermilion", "green", "pink", "orange", "sky blue"];
const FONTS = {
  sans: "Arial, Helvetica, sans-serif",
  serif: "'Times New Roman', Times, serif",
};
const DEFAULTS = {
  layout: "rect",
  lengths: true,
  showLengths: false,
  digits: 3,
  scaleBar: true,
  units: "",
  showSupport: true,
  supportStyle: "num",
  supportWhich: "all",
  supportMin: 0,
  tipSize: 14,
  nodeSize: 11,
  font: "sans",
  italic: false,
  spaces: true,
  align: false,
  colourNames: false,
  nodeNames: true,
  width: null, // null = fit the window
  size: null,
  spacing: 1.5,
  lineWidth: 1.5,
  noteStyle: "brace",
};
const KEY = "tree-drawer:v1";

// Made-up branch lengths and support values on real relationships, for practice
const EXAMPLES = {
  primates: {
    label: "Primates",
    note: "Primates, rooted on the lemurs, with bootstrap values. The relationships are real; the branch lengths and support values are made up for practice.",
    text: "((Lemur_catta:0.052,Microcebus_murinus:0.061)100:0.031,(Tarsius_syrichta:0.088,((Callithrix_jacchus:0.024,Saimiri_boliviensis:0.022)96:0.012,(((Macaca_mulatta:0.007,Papio_anubis:0.007)100:0.009,Colobus_guereza:0.015)100:0.010,(Hylobates_lar:0.021,(Pongo_abelii:0.018,(Gorilla_gorilla:0.009,(Homo_sapiens:0.007,(Pan_troglodytes:0.0024,Pan_paniscus:0.0026)100:0.0046)100:0.0022)100:0.0098)100:0.0031)100:0.0133)100:0.0118)100:0.034)74:0.012);",
  },
  grasses: {
    label: "Grasses (IQ-TREE)",
    note: "Grasses as IQ-TREE writes them: unrooted, with two support values per branch (SH-aLRT / UFBoot). Try rooting it on the pineapple, Ananas comosus. The relationships are real; the numbers are made up.",
    text: "(Oryza_sativa:0.0412,(Phyllostachys_edulis:0.0297,(Brachypodium_distachyon:0.0381,(Avena_sativa:0.0335,(Hordeum_vulgare:0.0174,(Triticum_aestivum:0.0102,Secale_cereale:0.0097)72.4/88:0.0061)100/100:0.0158)97.8/99:0.0072)100/100:0.0124)83.1/91:0.0055,((((Zea_mays:0.0286,Sorghum_bicolor:0.0213)100/100:0.0201,(Setaria_italica:0.0247,Panicum_virgatum:0.0231)99.2/100:0.0118)100/100:0.0164,Eragrostis_tef:0.0452)100/100:0.0207,Ananas_comosus:0.1203)100/100:0.0186);",
  },
  angiosperms: {
    label: "Flowering plants",
    note: "Orders of flowering plants, following APG IV. There are no branch lengths, so only the branching order is drawn, and some groups are named. Gentianales, Solanales and Lamiales are left unresolved.",
    text: "(Amborellales,(Nymphaeales,(Austrobaileyales,((Chloranthales,Magnoliids),(Monocots,(Ceratophyllales,(Ranunculales,(Proteales,(Gunnerales,((Saxifragales,(Vitales,((Fabales,(Rosales,Fagales)),(Brassicales,Malvales)))Rosids),(Caryophyllales,(Cornales,(Ericales,((Gentianales,Solanales,Lamiales),(Aquifoliales,(Asterales,(Apiales,Dipsacales))))))Asterids)))))Eudicots))))));",
  },
};

// ---------- State ----------

let s = { ...DEFAULTS };
let parsed = null; // { trees, notes, warnings, format }
let treeIndex = 0;
let root = null;
let scene = null; // the last drawing: positions, scales, lookups
let history = [];
let fileBase = "tree";
let tidyLarge = false;
let selected = null;
// Labels beside runs of tips: { id, label, style: "bar" | "brace" | "box",
// colour }. Which tips carry a label is kept on the tips (tip.tags), so it
// survives re-rooting, flipping and folding.
let notes = [];
let anchor = null; // first tip of a run being picked
let lastTip = null;
let selTips = null; // the tips of a picked run
let selNote = null; // { note, tips } while a label is edited
const BRACE = 9; // depth of a curly bracket, px

const text = $("newick");
const canvas = $("canvas");
const stage = $("stage");
const statusEl = $("status");
const tipEl = $("tip");
const popEl = $("pop");

// ---------- Small helpers ----------

const esc = (t) =>
  String(t)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
const r2 = (v) => Math.round(v * 100) / 100;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const disp = (name) => (s.spaces ? name.replace(/_/g, " ") : name);

const measureCtx = document.createElement("canvas").getContext("2d");
function measure(str, size, { italic = false, bold = false } = {}) {
  measureCtx.font = `${italic ? "italic " : ""}${bold ? "600 " : ""}${size}px ${FONTS[s.font]}`;
  return measureCtx.measureText(str).width;
}

function niceLength(target) {
  if (!(target > 0)) return 1;
  const base = 10 ** Math.floor(Math.log10(target));
  const r = target / base;
  return (r < 1.5 ? 1 : r < 3.5 ? 2 : r < 7.5 ? 5 : 10) * base;
}

// What the support values look like: how many per node, and whether each is a
// probability (0–1) or a percentage
function supportInfo(tree) {
  let n = 0;
  const max = [];
  for (const m of nw.preorder(tree)) {
    if (!m.parent || !m.children.length || !m.support) continue;
    n++;
    m.support.forEach((v, k) => (max[k] = Math.max(max[k] ?? -Infinity, v)));
  }
  return { n, k: max.length, prob: max.map((v) => v <= 1) };
}

function fmtSupport(v, prob) {
  if (prob) return String(+v.toFixed(2));
  return String(Number.isInteger(v) ? v : +v.toFixed(1));
}

// ---------- Layout and drawing ----------

function build() {
  const fam = FONTS[s.font];
  const fs = s.tipSize;
  const ns = s.nodeSize;
  const lw = s.lineWidth;
  const sup = supportInfo(root);
  const hasLen = nw.hasLengths(root);
  const phylo = s.lengths && hasLen;
  const all = nw.preorder(root);
  const count = nw.tipCounts(root);

  // Depth of every node: summed branch lengths, or (lined up) levels from the tips
  const X = new Map();
  if (phylo) {
    for (const n of all)
      X.set(n, n.parent ? X.get(n.parent) + Math.max(0, n.length || 0) : 0);
  } else {
    const h = new Map();
    for (let k = all.length - 1; k >= 0; k--) {
      const n = all[k];
      let m = -1;
      for (const c of n.children) m = Math.max(m, h.get(c));
      h.set(n, m + 1);
    }
    const H = h.get(root);
    for (const n of all) X.set(n, H - h.get(n));
  }
  const far = new Map(); // deepest tip below each node
  for (let k = all.length - 1; k >= 0; k--) {
    const n = all[k];
    let m = X.get(n);
    for (const c of n.children) m = Math.max(m, far.get(c));
    far.set(n, m);
  }

  // What is drawn: collapsed groups stand in for their tips
  const vis = [];
  const leaves = [];
  const isLeaf = (n) => !n.children.length || n.collapsed;
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    vis.push(n);
    if (isLeaf(n)) leaves.push(n);
    else for (let k = n.children.length - 1; k >= 0; k--) stack.push(n.children[k]);
  }
  let maxX = 0;
  for (const n of leaves) maxX = Math.max(maxX, far.get(n));
  if (!(maxX > 0)) maxX = 1;

  const col = new Map();
  for (const n of vis)
    col.set(n, n.colour != null ? n.colour : n.parent ? col.get(n.parent) : null);
  const colourOf = (n) => {
    const c = col.get(n);
    return c == null || c < 0 ? INK : PALETTE[c];
  };

  // Which labels each drawn leaf carries, and how many tips carry each label
  const tagsOf = new Map();
  const noteSize = new Map();
  for (const l of leaves) {
    const set = new Set();
    for (const t of l.children.length ? nw.tips(l) : [l])
      for (const id of t.tags || []) set.add(id);
    tagsOf.set(l, set);
  }
  for (const t of nw.tips(root))
    for (const id of t.tags || []) noteSize.set(id, (noteSize.get(id) || 0) + 1);
  const live = notes.filter((nt) => noteSize.get(nt.id));
  // a folded group whose tips are exactly a label's takes that label as its name
  const named = new Map();
  for (const l of leaves)
    if (l.collapsed) {
      const nt = live.find((x) => noteSize.get(x.id) === count.get(l) && nw.tips(l).every((t) => t.tags?.includes(x.id)));
      if (nt) named.set(l, nt);
    }

  const leafText = (n) => {
    if (!n.collapsed) return disp(n.name);
    const base = named.get(n)?.label || (n.name ? disp(n.name) : "");
    const k = count.get(n);
    if (base) return `${base} (${k} tips)`;
    const first = nw.tips(n)[0].name;
    return first ? `${disp(first)} and ${k - 1} more` : `${k} tips`;
  };
  const lab = new Map();
  let maxLab = 0;
  for (const n of leaves) {
    const t = leafText(n);
    const w = t ? measure(t, fs, { italic: s.italic && !n.collapsed }) : 0;
    lab.set(n, { t, w });
    maxLab = Math.max(maxLab, w);
  }

  // Each label is drawn beside every unbroken run of its tips. Short runs sit
  // nearest the names; runs that overlap never share a column.
  const runs = [];
  for (const nt of live) {
    let i = 0;
    while (i < leaves.length) {
      if (!tagsOf.get(leaves[i]).has(nt.id)) {
        i++;
        continue;
      }
      let j = i;
      while (j + 1 < leaves.length && tagsOf.get(leaves[j + 1]).has(nt.id)) j++;
      if (!(i === j && named.get(leaves[i]) === nt))
        runs.push({ nt, i0: i, i1: j, w: measure(nt.label, fs, { bold: true }) });
      i = j + 1;
    }
  }
  runs.sort((a, b) => a.i1 - a.i0 - (b.i1 - b.i0) || a.i0 - b.i0);
  runs.forEach((r, k) => {
    r.col = 0;
    for (const q of runs.slice(0, k)) if (q.i0 <= r.i1 && r.i0 <= q.i1) r.col = Math.max(r.col, q.col + 1);
  });
  const nCols = runs.length ? Math.max(...runs.map((r) => r.col)) + 1 : 0;
  const markW = (st) => (st === "brace" ? BRACE + 2 : st === "bar" ? 2 : 0);
  const colW = Array.from({ length: nCols }, (_, c) =>
    Math.max(0, ...runs.filter((r) => r.col === c).map((r) => markW(r.nt.style) + 7 + r.w)),
  );
  const notesW = colW.reduce((t, w) => t + w + 18, 0);
  const ringStep = BRACE + fs * 1.3 + 14;

  // Positions
  const P = new Map();
  const layout = s.layout;
  const stageW = Math.max(280, canvas.clientWidth - 34);
  let auto = 0;
  let k = 1; // pixels per unit of depth
  const dy = fs * s.spacing;
  const nL = leaves.length;
  const step = (2 * Math.PI) / nL;

  if (layout === "rect") {
    leaves.forEach((n, i) => P.set(n, { y: i * dy }));
    for (let i = vis.length - 1; i >= 0; i--) {
      const n = vis[i];
      if (isLeaf(n)) continue;
      const a = P.get(n.children[0]).y;
      const b = P.get(n.children[n.children.length - 1]).y;
      P.set(n, { y: (a + b) / 2 });
    }
    auto = clamp(Math.round(stageW - maxLab - 24 - notesW), 160, 1000);
    k = (s.width ?? auto) / maxX;
    for (const n of vis) P.get(n).x = X.get(n) * k;
  } else if (layout === "circle") {
    const start = -Math.PI / 2;
    leaves.forEach((n, i) => P.set(n, { a: start + i * step }));
    for (let i = vis.length - 1; i >= 0; i--) {
      const n = vis[i];
      if (isLeaf(n)) continue;
      const a = P.get(n.children[0]).a;
      const b = P.get(n.children[n.children.length - 1]).a;
      P.set(n, { a: (a + b) / 2 });
    }
    // big enough that names don't overlap, and filling the window when that is bigger
    const fit = stageW / 2 - maxLab - 24 - nCols * ringStep;
    auto = Math.round(clamp(Math.max((nL * fs * 1.2) / (2 * Math.PI), Math.min(fit, 360)), 120, 2400));
    k = (s.size ?? auto) / maxX;
    for (const n of vis) {
      const p = P.get(n);
      p.r = X.get(n) * k;
      p.x = p.r * Math.cos(p.a);
      p.y = p.r * Math.sin(p.a);
    }
  } else {
    // unrooted: equal-angle, each group getting a wedge in proportion to its tips
    const w = new Map();
    for (let i = vis.length - 1; i >= 0; i--) {
      const n = vis[i];
      w.set(n, isLeaf(n) ? 1 : n.children.reduce((t, c) => t + w.get(c), 0));
    }
    P.set(root, { ux: 0, uy: 0, a0: 0, a1: 2 * Math.PI, a: 0 });
    for (const n of vis) {
      if (isLeaf(n)) continue;
      const p = P.get(n);
      let a = p.a0;
      for (const c of n.children) {
        const span = ((p.a1 - p.a0) * w.get(c)) / w.get(n);
        const mid = a + span / 2;
        const L = phylo ? Math.max(0, c.length || 0) : 1;
        P.set(c, {
          a0: a,
          a1: a + span,
          a: mid,
          ux: p.ux + L * Math.cos(mid),
          uy: p.uy + L * Math.sin(mid),
        });
        a += span;
      }
    }
    let maxD = 0;
    for (const n of vis) {
      const p = P.get(n);
      const reach = isLeaf(n) ? far.get(n) - X.get(n) : 0;
      maxD = Math.max(maxD, Math.hypot(p.ux, p.uy) + reach);
    }
    const fit = stageW / 2 - maxLab - 24;
    auto = Math.round(clamp(Math.max(nL * fs * 0.35, Math.min(fit, 380)), 150, 1400));
    k = (s.size ?? auto) / (maxD || 1);
    for (const n of vis) {
      const p = P.get(n);
      p.x = p.ux * k;
      p.y = p.uy * k;
    }
  }

  // Drawing
  const box = { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity };
  const add = (x, y) => {
    box.x0 = Math.min(box.x0, x);
    box.y0 = Math.min(box.y0, y);
    box.x1 = Math.max(box.x1, x);
    box.y1 = Math.max(box.y1, y);
  };
  const out = { boxes: [], tris: [], edges: [], guides: [], tips: [], nums: [], dots: [], groups: [], extra: [], hits: [] };
  const polar = (r, a) => [r * Math.cos(a), r * Math.sin(a)];
  const pt = (x, y) => `${r2(x)},${r2(y)}`;

  // Text along a direction from a point, turned over on the left so it never
  // reads upside down. Returns the SVG and records its extent.
  const along = (x, y, th, gap, str, size, w, attrs = "") => {
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    const px = x + ux * gap;
    const py = y + uy * gap;
    add(px, py - size * 0.6);
    add(px, py + size * 0.6);
    add(px + ux * w, py + uy * w - size * 0.6);
    add(px + ux * w, py + uy * w + size * 0.6);
    if (Math.abs(th) < 1e-9)
      return `<text x="${r2(px)}" y="${r2(py + size * 0.35)}"${attrs}>${esc(str)}</text>`;
    const flip = ux < -1e-9;
    const deg = r2((th * 180) / Math.PI + (flip ? 180 : 0));
    return `<text transform="translate(${pt(px, py)}) rotate(${deg})" y="${r2(size * 0.35)}"${flip ? ' text-anchor="end"' : ""}${attrs}>${esc(str)}</text>`;
  };

  // Text on a branch, from A to B: at its end (near the node) or its middle,
  // above or below the line
  const onBranch = (A, B, where, side, str, size, th0, bold = false) => {
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const th = len > 1e-6 ? Math.atan2(B[1] - A[1], B[0] - A[0]) : th0;
    const ux = Math.cos(th);
    const uy = Math.sin(th);
    const flip = ux < -1e-9;
    const [px, py] =
      where === "end" ? [B[0] - ux * 3, B[1] - uy * 3] : [(A[0] + B[0]) / 2, (A[1] + B[1]) / 2];
    const anchor = where === "mid" ? "middle" : flip ? "start" : "end";
    const up = side === "above";
    const gap = lw / 2 + 2.5;
    const ly = up !== flip ? -gap : gap + size * 0.75;
    const w = measure(str, size, { bold });
    // extent: generous box around the anchor point
    add(px - w - 4, py - size - 4);
    add(px + w + 4, py + size + 4);
    // a white backing, so a line the label crosses doesn't run through it
    const x0 = anchor === "start" ? -1.5 : anchor === "end" ? -w - 1.5 : -w / 2 - 1.5;
    const mask = `<rect x="${r2(x0)}" y="${r2(ly - size * 0.8)}" width="${r2(w + 3)}" height="${r2(size * 0.92)}" fill="#ffffff" stroke="none"/>`;
    const txt = `<text y="${r2(ly)}" text-anchor="${anchor}"${bold ? ' font-weight="600"' : ""}>${esc(str)}</text>`;
    const deg = Math.abs(th) < 1e-9 ? 0 : r2((th * 180) / Math.PI + (flip ? 180 : 0));
    return `<g transform="translate(${pt(px, py)})${deg ? ` rotate(${deg})` : ""}">${mask}${txt}</g>`;
  };

  // Each branch, and the stretch of it that labels sit on
  const seg = new Map();
  for (const n of vis) {
    const p = P.get(n);
    add(p.x, p.y);
    if (!n.parent) continue;
    const q = P.get(n.parent);
    let d;
    let A;
    let B;
    let th;
    if (layout === "rect") {
      d = `M${pt(q.x, q.y)}V${r2(p.y)}H${r2(p.x)}`;
      A = [q.x, p.y];
      B = [p.x, p.y];
      th = 0;
    } else if (layout === "circle") {
      const [ax, ay] = polar(q.r, q.a);
      const [bx, by] = polar(q.r, p.a);
      const da = p.a - q.a;
      d =
        q.r > 1e-6 && Math.abs(da) > 1e-9
          ? `M${pt(ax, ay)}A${r2(q.r)},${r2(q.r)} 0 ${Math.abs(da) > Math.PI ? 1 : 0},${da > 0 ? 1 : 0} ${pt(bx, by)}L${pt(p.x, p.y)}`
          : `M${pt(bx, by)}L${pt(p.x, p.y)}`;
      A = [bx, by];
      B = [p.x, p.y];
      th = p.a;
    } else {
      d = `M${pt(q.x, q.y)}L${pt(p.x, p.y)}`;
      A = [q.x, q.y];
      B = [p.x, p.y];
      th = p.a;
    }
    seg.set(n, { A, B, th });
    const c = colourOf(n);
    out.edges.push(`<path data-e="${n.id}" d="${d}"${c !== INK ? ` stroke="${c}"` : ""}/>`);
    out.hits.push(`<path data-id="${n.id}" d="${d}" stroke="transparent" stroke-width="${Math.max(12, lw + 8)}" fill="none"/>`);
  }

  // Collapsed groups: a triangle out to the depth of their deepest tip
  const tipEnd = new Map(); // where each leaf's label starts, and its direction
  let alignAt = 0;
  for (const n of leaves) {
    const p = P.get(n);
    const reach = (far.get(n) - X.get(n)) * k;
    if (layout === "rect") alignAt = Math.max(alignAt, p.x + reach);
    else if (layout === "circle") alignAt = Math.max(alignAt, p.r + reach);
  }
  for (const n of leaves) {
    const p = P.get(n);
    const reach = (far.get(n) - X.get(n)) * k;
    const c = colourOf(n);
    let end;
    let th = 0;
    if (n.collapsed) {
      let poly;
      if (layout === "rect") {
        const h = Math.min(dy * 0.42, 14);
        poly = `M${pt(p.x, p.y)}L${pt(p.x + reach, p.y - h)}L${pt(p.x + reach, p.y + h)}Z`;
        end = [p.x + reach, p.y];
        add(p.x + reach, p.y - h);
        add(p.x + reach, p.y + h);
      } else if (layout === "circle") {
        const R = p.r + reach;
        const da = Math.min(step * 0.42, 14 / Math.max(R, 1));
        const [ax, ay] = polar(R, p.a - da);
        const [bx, by] = polar(R, p.a + da);
        poly = `M${pt(p.x, p.y)}L${pt(ax, ay)}A${r2(R)},${r2(R)} 0 0,1 ${pt(bx, by)}Z`;
        end = polar(R, p.a);
        th = p.a;
        add(ax, ay);
        add(bx, by);
      } else {
        th = p.a;
        const ux = Math.cos(th);
        const uy = Math.sin(th);
        const h = 10;
        const fx = p.x + ux * reach;
        const fy = p.y + uy * reach;
        poly = `M${pt(p.x, p.y)}L${pt(fx - uy * h, fy + ux * h)}L${pt(fx + uy * h, fy - ux * h)}Z`;
        end = [fx, fy];
        add(fx - uy * h, fy + ux * h);
        add(fx + uy * h, fy - ux * h);
      }
      // a folded group named by a coloured label takes that colour as its fill
      const nc = named.get(n)?.colour;
      const fc = c === INK && nc != null ? PALETTE[nc] : c;
      out.tris.push(
        `<path data-e="${n.id}" d="${poly}" fill="${fc === INK ? "#d9d9d9" : fc}" fill-opacity="${fc === INK ? 1 : 0.3}" stroke="${c}"/>`,
      );
      out.hits.push(`<path data-id="${n.id}" d="${poly}" fill="transparent"/>`);
    } else {
      end = [p.x, p.y];
      th = layout === "rect" ? 0 : p.a;
    }
    // Lined-up names, with a dotted guide back to the tip
    if (s.align && layout !== "unrooted") {
      const to = layout === "rect" ? [alignAt, p.y] : polar(alignAt, p.a);
      if (Math.hypot(to[0] - end[0], to[1] - end[1]) > 6)
        out.guides.push(
          `<path d="M${pt(end[0] + Math.cos(th) * 3, end[1] + Math.sin(th) * 3)}L${pt(to[0], to[1])}"/>`,
        );
      end = to;
    }
    tipEnd.set(n, { end, th });
  }

  // Tip names
  let labelOuter = 0; // furthest extent of any name: x (rect) or radius (circle)
  for (const n of leaves) {
    const { t, w } = lab.get(n);
    if (!t) continue;
    const { end, th } = tipEnd.get(n);
    const c = colourOf(n);
    const attrs =
      ` data-id="${n.id}" class="td-lab"` +
      (n.collapsed && s.italic ? ' font-style="normal"' : "") +
      (n.collapsed ? ' font-weight="600"' : "") +
      (s.colourNames && c !== INK ? ` fill="${c}"` : "");
    out.tips.push(along(end[0], end[1], th, 4 + (n.collapsed ? 2 : 0), t, fs, w, attrs));
    if (layout === "rect") labelOuter = Math.max(labelOuter, end[0] + 4 + w);
    else if (layout === "circle")
      labelOuter = Math.max(labelOuter, Math.hypot(end[0], end[1]) + 4 + w);
  }

  // Support values, branch lengths and internal names
  let dotsShown = 0;
  const which = s.supportWhich === "all" ? null : +s.supportWhich;
  const passes = (n) => {
    if (!n.support) return false;
    const idx = which == null ? n.support.map((_, i) => i) : [which];
    return idx.every((i) => {
      const v = n.support[i];
      if (v == null) return false;
      return (sup.prob[i] ? v * 100 : v) >= s.supportMin;
    });
  };
  const supportText = (n) => {
    const idx = which == null ? n.support.map((_, i) => i) : [which];
    return idx
      .filter((i) => n.support[i] != null)
      .map((i) => fmtSupport(n.support[i], sup.prob[i]))
      .join("/");
  };
  for (const n of vis) {
    if (!n.parent) continue;
    const g = seg.get(n);
    const internal = n.children.length > 0;
    const parts = [];
    if (internal && s.nodeNames && n.name && layout !== "unrooted") parts.push(disp(n.name));
    if (internal && s.showSupport && n.support && passes(n)) {
      if (s.supportStyle === "num") parts.push(supportText(n));
      else {
        const p = P.get(n);
        const r = Math.max(3.2, lw * 1.9);
        out.dots.push(`<circle cx="${r2(p.x)}" cy="${r2(p.y)}" r="${r2(r)}"/>`);
        dotsShown++;
      }
    }
    if (parts.length) out.nums.push(onBranch(g.A, g.B, "end", "above", parts.join(" · "), ns, g.th));
    if (s.showLengths && n.length != null && hasLen)
      out.nums.push(onBranch(g.A, g.B, "mid", "below", n.length.toFixed(s.digits), ns, g.th));
  }
  if (layout === "unrooted" && s.nodeNames)
    for (const n of vis)
      if (n.children.length && n.name && !n.collapsed && n.parent) {
        const g = seg.get(n);
        out.nums.push(onBranch(g.A, g.B, "end", "above", disp(n.name), ns, g.th));
      }

  // Labels beside the tips: a bar, a curly bracket or a shaded box
  const mrca = (ns) => {
    let m = ns[0];
    for (const n of ns.slice(1)) {
      const anc = new Set();
      for (let x = m; x; x = x.parent) anc.add(x);
      let y = n;
      while (!anc.has(y)) y = y.parent;
      m = y;
    }
    return m;
  };
  // A curly bracket of length L and depth d, as points (t along it, u out)
  const bracePts = (L, d) => {
    const q = Math.min(d, L / 4);
    const pts = [];
    const quad = (a, c, b) => {
      for (let i = 1; i <= 10; i++) {
        const t = i / 10;
        const m = 1 - t;
        pts.push([m * m * a[0] + 2 * m * t * c[0] + t * t * b[0], m * m * a[1] + 2 * m * t * c[1] + t * t * b[1]]);
      }
    };
    const line = (a, b) => {
      const n = Math.max(1, Math.ceil(Math.abs(b[0] - a[0]) / 6));
      for (let i = 1; i <= n; i++) pts.push([a[0] + ((b[0] - a[0]) * i) / n, a[1]]);
    };
    pts.push([0, 0]);
    quad([0, 0], [0, d / 2], [q, d / 2]);
    line([q, d / 2], [L / 2 - q, d / 2]);
    quad([L / 2 - q, d / 2], [L / 2, d / 2], [L / 2, d]);
    quad([L / 2, d], [L / 2, d / 2], [L / 2 + q, d / 2]);
    line([L / 2 + q, d / 2], [L - q, d / 2]);
    quad([L - q, d / 2], [L, d / 2], [L, 0]);
    return pts;
  };
  const colX = [];
  let cx = labelOuter + 12;
  for (let c = 0; c < nCols; c++) {
    colX.push(cx);
    cx += colW[c] + 18;
  }
  const noteAttr = (nt) => ` data-note="${nt.id}"`;
  for (const r of layout === "unrooted" ? [] : runs) {
    const { nt } = r;
    const c = nt.colour != null ? PALETTE[nt.colour] : null;
    const stroke = c || INK;
    const run = leaves.slice(r.i0, r.i1 + 1);
    const mw = markW(nt.style);
    const hit = (d) => out.hits.push(`<path${noteAttr(nt)} d="${d}" stroke="transparent" stroke-width="12" fill="none"/>`);
    if (layout === "rect") {
      const ya = P.get(run[0]).y;
      const yb = P.get(run[run.length - 1]).y;
      const x = colX[r.col];
      if (nt.style === "box") {
        const m = mrca(run);
        const pm = P.get(m);
        const left = isLeaf(m) && m.parent ? (P.get(m.parent).x + pm.x) / 2 : pm.x - Math.min(8, dy * 0.4);
        const right = x + colW[r.col] + 6;
        const y0 = ya - dy / 2 + 1;
        const y1 = yb + dy / 2 - 1;
        out.boxes.push(
          `<rect${noteAttr(nt)} x="${r2(left)}" y="${r2(y0)}" width="${r2(right - left)}" height="${r2(y1 - y0)}" rx="4" fill="${c || "#8c8c8c"}" fill-opacity="${c ? 0.16 : 0.14}"/>`,
        );
        add(left, y0);
        add(right, y1);
      } else {
        const y0 = ya - dy * 0.38;
        const y1 = yb + dy * 0.38;
        const d =
          nt.style === "brace"
            ? `M${bracePts(y1 - y0, BRACE).map(([t, u]) => pt(x + u, y0 + t)).join("L")}`
            : `M${pt(x, y0)}V${r2(y1)}`;
        out.groups.push(
          `<path${noteAttr(nt)} d="${d}" stroke="${stroke}" stroke-width="${nt.style === "brace" ? 1.6 : 2.5}" fill="none" stroke-linejoin="round"/>`,
        );
        hit(d);
        add(x, y0);
        add(x + mw, y1);
      }
      out.groups.push(along(x + mw, (ya + yb) / 2, 0, 7, nt.label, fs, r.w, ` font-weight="600"${noteAttr(nt)}`));
    } else {
      // circular: arcs outside the names, the label along them
      const pad = nt.style === "box" ? 0.5 : 0.38;
      const a0 = P.get(run[0]).a - step * pad;
      const a1 = Math.min(P.get(run[run.length - 1]).a + step * pad, a0 + 2 * Math.PI - 0.02);
      const R = labelOuter + 12 + r.col * ringStep;
      const big = a1 - a0 > Math.PI ? 1 : 0;
      if (nt.style === "box") {
        const m = mrca(run);
        const pm = P.get(m);
        const rin = Math.max(0, isLeaf(m) && m.parent ? (P.get(m.parent).r + pm.r) / 2 : pm.r - 8);
        const rout = R + fs * 1.3 + 10;
        const d = `M${pt(...polar(rin, a0))}L${pt(...polar(rout, a0))}A${r2(rout)},${r2(rout)} 0 ${big},1 ${pt(...polar(rout, a1))}L${pt(...polar(rin, a1))}A${r2(rin)},${r2(rin)} 0 ${big},0 ${pt(...polar(rin, a0))}Z`;
        out.boxes.push(`<path${noteAttr(nt)} d="${d}" fill="${c || "#8c8c8c"}" fill-opacity="${c ? 0.16 : 0.14}"/>`);
        for (let a = a0; a < a1; a += 0.04) add(...polar(rout, a));
        add(...polar(rout, a1));
      } else {
        const d =
          nt.style === "brace"
            ? `M${bracePts((a1 - a0) * R, BRACE).map(([t, u]) => pt(...polar(R + u, a0 + t / R))).join("L")}`
            : `M${pt(...polar(R, a0))}A${r2(R)},${r2(R)} 0 ${big},1 ${pt(...polar(R, a1))}`;
        out.groups.push(
          `<path${noteAttr(nt)} d="${d}" stroke="${stroke}" stroke-width="${nt.style === "brace" ? 1.6 : 2.5}" fill="none" stroke-linejoin="round"/>`,
        );
        hit(d);
        for (let a = a0; a < a1; a += 0.04) add(...polar(R + mw, a));
        add(...polar(R + mw, a1));
      }
      const am = (a0 + a1) / 2;
      const th = am + Math.PI / 2;
      const flip = Math.cos(th) < -1e-9;
      const off = mw + 6 + (flip ? fs * 0.75 : 0);
      const [mx, my] = polar(R + off, am);
      const deg = r2((th * 180) / Math.PI + (flip ? 180 : 0));
      out.groups.push(
        `<text${noteAttr(nt)} transform="translate(${pt(mx, my)}) rotate(${deg})" text-anchor="middle" font-weight="600">${esc(nt.label)}</text>`,
      );
      const tx = -Math.sin(am);
      const ty = Math.cos(am);
      for (const sgn of [-1, 1])
        for (const rr of [R + mw + 6, R + mw + 6 + fs * 1.1]) {
          const [ox, oy] = polar(rr, am);
          add(ox + (tx * r.w * sgn) / 2, oy + (ty * r.w * sgn) / 2);
        }
    }
  }
  if (layout === "unrooted")
    for (const nt of live) {
      // the label sits just beyond the far ends of its tips' names, outward
      // from the root and centred on them
      const ends = [];
      for (const m of leaves)
        if (tagsOf.get(m).has(nt.id)) {
          const { end, th } = tipEnd.get(m);
          const w = lab.get(m).w + 4;
          ends.push([end[0] + Math.cos(th) * w, end[1] + Math.sin(th) * w]);
        }
      const cx = ends.reduce((t, e) => t + e[0], 0) / ends.length;
      const cy = ends.reduce((t, e) => t + e[1], 0) / ends.length;
      const a = Math.atan2(cy, cx);
      const ux = Math.cos(a);
      const uy = Math.sin(a);
      const reach = Math.max(...ends.map((e) => e[0] * ux + e[1] * uy)) - (cx * ux + cy * uy);
      const x = cx + ux * (reach + fs);
      const y = cy + uy * (reach + fs);
      const w = measure(nt.label, fs, { bold: true });
      const anchor = ux > 0.35 ? "start" : ux < -0.35 ? "end" : "middle";
      const x0 = anchor === "start" ? x : anchor === "end" ? x - w : x - w / 2;
      const by = y + (Math.abs(ux) > 0.35 ? fs * 0.35 : uy > 0 ? fs * 0.8 : 0);
      out.groups.push(
        `<text${noteAttr(nt)} x="${r2(x)}" y="${r2(by)}" text-anchor="${anchor}" font-weight="600"${nt.colour != null ? ` fill="${PALETTE[nt.colour]}"` : ""}>${esc(nt.label)}</text>`,
      );
      add(x0, by - fs);
      add(x0 + w, by + fs * 0.3);
    }

  // Root: a clickable spot, and a dot marking it in the unrooted layout
  const rp = P.get(root);
  out.hits.push(`<circle data-id="${root.id}" cx="${r2(rp.x)}" cy="${r2(rp.y)}" r="8" fill="transparent"/>`);
  for (const n of vis)
    if (n.parent && !isLeaf(n)) {
      const p = P.get(n);
      out.hits.push(`<circle data-id="${n.id}" cx="${r2(p.x)}" cy="${r2(p.y)}" r="7" fill="transparent"/>`);
    }

  // Scale bar and key, below the tree
  let keyY = box.y1 + 14 + ns;
  let keyX = layout === "rect" ? 0 : box.x0;
  if (phylo && s.scaleBar) {
    const L = niceLength((maxX * 0.25 * (layout === "rect" ? 1 : 0.8)) || 1);
    const px = L * k;
    const y = keyY;
    out.extra.push(
      `<path d="M${pt(keyX, y - 4)}V${r2(y + 4)}M${pt(keyX, y)}H${r2(keyX + px)}M${pt(keyX + px, y - 4)}V${r2(y + 4)}" stroke="${INK}" stroke-width="1.2" fill="none"/>`,
    );
    const label = `${+L.toPrecision(3)}${s.units ? ` ${s.units}` : ""}`;
    const w = measure(label, ns);
    out.extra.push(
      `<text x="${r2(keyX + px / 2)}" y="${r2(y + 6 + ns)}" text-anchor="middle" font-size="${ns}" fill="${INK}">${esc(label)}</text>`,
    );
    add(keyX + Math.max(px, px / 2 + w / 2), y + 10 + ns);
    add(keyX + px / 2 - w / 2, y);
    keyX += Math.max(px, px / 2 + w / 2) + 28;
  }
  if (dotsShown) {
    const kind = sup.k > 1 && which == null ? (sup.k === 2 ? "both values" : "all values") : "support";
    const th = sup.prob[which ?? 0] ? +(s.supportMin / 100).toFixed(2) : s.supportMin;
    const label = s.supportMin > 0 ? `${kind} ≥ ${th}` : "has a support value";
    const r = Math.max(3.2, lw * 1.9);
    const y = keyY;
    out.extra.push(`<circle cx="${r2(keyX + r)}" cy="${r2(y)}" r="${r2(r)}" fill="${INK}"/>`);
    out.extra.push(
      `<text x="${r2(keyX + 2 * r + 5)}" y="${r2(y + ns * 0.35)}" font-size="${ns}" fill="${INK}">${esc(label)}</text>`,
    );
    add(keyX + 2 * r + 5 + measure(label, ns), y + ns);
  }

  const m = 14;
  const vx = Math.floor(box.x0 - m);
  const vy = Math.floor(box.y0 - m);
  const W = Math.ceil(box.x1 + m - vx);
  const H = Math.ceil(box.y1 + m - vy);
  const nTips = count.get(root);
  const svg =
    `<svg xmlns="${NS}" width="${W}" height="${H}" viewBox="${vx} ${vy} ${W} ${H}" font-family="${esc(fam)}" role="img" aria-label="Phylogenetic tree of ${nTips} tips">` +
    `<rect class="td-bg" x="${vx}" y="${vy}" width="${W}" height="${H}" fill="#ffffff"/>` +
    (out.boxes.length ? `<g>${out.boxes.join("")}</g>` : "") +
    `<g stroke-width="${lw}" stroke-linejoin="round">${out.tris.join("")}</g>` +
    `<g fill="none" stroke="${INK}" stroke-width="${lw}" stroke-linecap="round" stroke-linejoin="round">${out.edges.join("")}</g>` +
    (out.guides.length
      ? `<g fill="none" stroke="#9a9a9a" stroke-width="0.8" stroke-dasharray="1.5 2.5">${out.guides.join("")}</g>`
      : "") +
    `<g font-size="${fs}" fill="${INK}"${s.italic ? ' font-style="italic"' : ""}>${out.tips.join("")}</g>` +
    (out.nums.length ? `<g font-size="${ns}" fill="${NUMS}">${out.nums.join("")}</g>` : "") +
    (out.dots.length ? `<g fill="${INK}" stroke="#ffffff" stroke-width="1">${out.dots.join("")}</g>` : "") +
    (out.groups.length ? `<g font-size="${fs}" fill="${INK}">${out.groups.join("")}</g>` : "") +
    out.extra.join("") +
    `<g class="td-hits">${out.hits.join("")}</g></svg>`;

  return { svg, W, H, auto, X, phylo, count, vis, leaves, isLeaf, noteSize };
}

function isDesc(m, n) {
  for (let x = m; x; x = x.parent) if (x === n) return true;
  return false;
}

// ---------- Rendering, hover and the node menu ----------

let edgeEls = new Map();
let labelEls = new Map();
let byId = new Map();
let frame = 0;

function render() {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
}

function draw() {
  closePop();
  hideTip();
  if (!root) {
    canvas.innerHTML = `<div class="td-empty"><p>Your tree will appear here.</p><p>Paste a tree in the box above, open a file, or try one of the examples.</p></div>`;
    $("rootnote").hidden = true;
    scene = null;
    syncControls();
    return;
  }
  scene = build();
  canvas.innerHTML = scene.svg;
  $("rootnote").hidden = root.children.length < 3;
  byId = new Map(nw.preorder(root).map((n) => [n.id, n]));
  edgeEls = new Map();
  canvas.querySelectorAll("[data-e]").forEach((el) => {
    const id = +el.dataset.e;
    if (!edgeEls.has(id)) edgeEls.set(id, []);
    edgeEls.get(id).push(el);
  });
  labelEls = new Map([...canvas.querySelectorAll("text.td-lab")].map((el) => [+el.dataset.id, el]));
  if (anchor && !scene.leaves.includes(anchor)) anchor = null;
  showAnchor();
  syncControls();
  save();
}

// Highlight a node's branch and everything below it, or a list of nodes
// (hover or selection). A selection also tints the names.
const lit = { "td-hl": [], "td-sel": [] };
function light(target, cls) {
  for (const el of lit[cls]) el.classList.remove(cls);
  lit[cls] = [];
  if (!target || !scene) return;
  const stack = Array.isArray(target) ? [...target] : [target];
  while (stack.length) {
    const m = stack.pop();
    const els = [...(edgeEls.get(m.id) || [])];
    if (cls === "td-sel" && labelEls.has(m.id)) els.push(labelEls.get(m.id));
    for (const el of els) {
      el.classList.add(cls);
      lit[cls].push(el);
    }
    if (!m.collapsed) stack.push(...m.children);
  }
}

let hoverId = null;
canvas.addEventListener("pointermove", (e) => {
  if (!popEl.hidden) return;
  const t = e.target.closest?.("[data-id]");
  const id = t ? +t.dataset.id : null;
  if (id !== hoverId) {
    hoverId = id;
    const n = id != null ? byId.get(id) : null;
    light(n, "td-hl");
    if (n) showTip(n);
    else hideTip();
  }
  if (hoverId != null) placeAt(tipEl, e, 14);
});
canvas.addEventListener("pointerleave", () => {
  if (!popEl.hidden) return;
  hoverId = null;
  light(null, "td-hl");
  hideTip();
});

function placeAt(el, e, off) {
  const box = stage.getBoundingClientRect();
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let x = e.clientX - box.left + off;
  let y = e.clientY - box.top + off;
  if (x + w > box.width - 4) x = Math.max(4, e.clientX - box.left - w - off);
  if (y + h > box.height - 4) y = Math.max(4, e.clientY - box.top - h - off);
  el.style.left = `${x}px`;
  el.style.top = `${y}px`;
}

function fmtLen(v) {
  if (v == null) return "";
  if (v === 0) return "0";
  return Math.abs(v) < 1e-3 ? v.toExponential(2) : String(+v.toPrecision(4));
}

function describe(n) {
  const sup = supportInfo(root);
  const lines = [];
  const tip = !n.children.length;
  if (tip) lines.push(`<b>${esc(disp(n.name) || "Unnamed tip")}</b>`);
  else {
    const k = scene.count.get(n);
    const title = cladeNote(n)?.label || (n.name ? disp(n.name) : "") || (n.parent ? "A group" : "The whole tree");
    lines.push(`<b>${esc(title)}</b> <span>${k} tips${n.collapsed ? ", folded" : ""}</span>`);
    const ts = nw.tips(n);
    lines.push(`<span>${esc(disp(ts[0].name))} to ${esc(disp(ts[ts.length - 1].name))}</span>`);
  }
  if (!tip && n.support && n.parent) {
    const v = n.support.map((x, i) => fmtSupport(x, sup.prob[i])).join(" / ");
    lines.push(`Support: ${esc(v)}`);
  }
  if (n.parent && n.length != null) lines.push(`Branch length: ${fmtLen(n.length)}`);
  if (tip && scene.phylo) lines.push(`Distance from the root: ${fmtLen(scene.X.get(n))}`);
  return lines.join("<br>");
}

function showTip(n) {
  tipEl.innerHTML = `${describe(n)}<small>Click for options</small>`;
  tipEl.hidden = false;
}
function hideTip() {
  tipEl.hidden = true;
}

const tipsOf = (n) => (n.children.length ? nw.tips(n) : [n]);

// The label whose tips are exactly this group's, if there is one
function cladeNote(n) {
  const ts = tipsOf(n);
  return (
    notes.find(
      (nt) => (scene?.noteSize.get(nt.id) || 0) === ts.length && ts.every((t) => t.tags?.includes(nt.id)),
    ) || null
  );
}

function showAnchor() {
  $("anchornote").hidden = !anchor;
  if (anchor && popEl.hidden) light([anchor], "td-sel");
}

canvas.addEventListener("click", (e) => {
  const noteEl = e.target.closest?.("[data-note]");
  if (noteEl) {
    const nt = notes.find((x) => x.id === +noteEl.dataset.note);
    if (nt) return openNote(nt, null, e);
  }
  const t = e.target.closest?.("[data-id]");
  if (!t) {
    closePop();
    return;
  }
  const n = byId.get(+t.dataset.id);
  if (!n || !scene) return;
  const leaf = scene.leaves.includes(n);
  const from = anchor || (e.shiftKey && lastTip);
  if (from && leaf && scene.leaves.includes(from)) {
    anchor = null;
    showAnchor();
    return openRange(from, n, e);
  }
  if (anchor) {
    anchor = null;
    showAnchor();
  }
  if (leaf) lastTip = n;
  openPop(n, e);
});

const swatches = (act, on) =>
  PALETTE.map(
    (c, i) =>
      `<button type="button" class="td-sw" style="--c:${c}"${act ? ` data-act="${act}"` : ""} data-v="${i}" aria-label="${PALETTE_NAMES[i]}" aria-pressed="${on === i}"></button>`,
  ).join("") +
  `<button type="button" class="td-sw td-sw-none"${act ? ` data-act="${act}"` : ""} data-v="none" aria-label="No colour" title="No colour" aria-pressed="${act ? "false" : String(on == null)}"></button>`;

function showPop(html, e) {
  popEl.innerHTML = `<button type="button" class="td-x" data-act="close" aria-label="Close">×</button>${html}`;
  popEl.hidden = false;
  placeAt(popEl, e, 10);
}

function openPop(n, e) {
  hideTip();
  closePop();
  selected = n;
  light(n, "td-sel");
  const tip = !n.children.length;
  const isRoot = !n.parent;
  const acts = [];
  if (!tip)
    acts.push(
      `<button type="button" data-act="flip"><b>Flip</b> this group<span>Swaps its branches round. The tree means the same: try it.</span></button>`,
    );
  if (!tip && !isRoot)
    acts.push(
      n.collapsed
        ? `<button type="button" data-act="fold"><b>Open up</b> this group</button>`
        : `<button type="button" data-act="fold"><b>Fold</b> into a triangle<span>Hides its tips to tidy a big tree.</span></button>`,
    );
  if (!isRoot)
    acts.push(
      `<button type="button" data-act="root"><b>Put the root here</b><span>Do this on your outgroup.</span></button>`,
    );
  if (tip)
    acts.push(
      `<button type="button" data-act="rename"><b>Rename</b> this tip…</button>`,
      `<button type="button" data-act="range"><b>Pick a run of tips</b> from here…<span>To label tips from one place or with one trait. Then click the last tip (or this one again).</span></button>`,
    );
  else
    acts.push(
      cladeNote(n)
        ? `<button type="button" data-act="label"><b>Change the label</b> of this group…</button>`
        : `<button type="button" data-act="label"><b>Label</b> this group…<span>A bar, curly bracket or shaded box beside its tips.</span></button>`,
    );
  showPop(
    `<div class="td-pop-head">${describe(n)}</div>` +
      `<div class="td-pop-sec"><span>Colour ${tip ? "this branch" : isRoot ? "the whole tree" : "this group"}</span><div class="td-swatches">${swatches("colour", n.colour)}</div></div>` +
      `<div class="td-pop-acts">${acts.join("")}</div>` +
      `<form class="td-pop-form" data-mode="rename" hidden><label><span>New name for this tip</span><input type="text" maxlength="80"></label><div><button type="submit" class="chip">Save</button></div></form>`,
    e,
  );
  popEl.querySelector(".td-x").focus({ preventScroll: true });
}

// A run of tips, from one drawn tip (or folded group) to another
function openRange(a, b, e) {
  hideTip();
  closePop();
  const L = scene.leaves;
  const [i, j] = [L.indexOf(a), L.indexOf(b)].sort((x, y) => x - y);
  const run = L.slice(i, j + 1);
  selTips = run.flatMap(tipsOf);
  light(run, "td-sel");
  const k = selTips.length;
  const names = `${esc(disp(selTips[0].name))}${k > 1 ? ` to ${esc(disp(selTips[k - 1].name))}` : ""}`;
  showPop(
    `<div class="td-pop-head"><b>${k} tip${k === 1 ? "" : "s"} picked</b><br><span>${names}</span></div>` +
      `<div class="td-pop-sec"><span>Colour ${k === 1 ? "its branch" : "their branches"}</span><div class="td-swatches">${swatches("tipcolour")}</div></div>` +
      `<div class="td-pop-acts"><button type="button" data-act="newnote"><b>Label ${k === 1 ? "it" : "them"}</b>…<span>A bar, curly bracket or shaded box beside ${k === 1 ? "it" : "them"}, such as a region.</span></button></div>`,
    e,
  );
  popEl.querySelector(".td-x").focus({ preventScroll: true });
}

// Add a label (to `tips`) or change one
function openNote(nt, tips, e) {
  hideTip();
  closePop();
  const own = nt ? nw.tips(root).filter((t) => t.tags?.includes(nt.id)) : tips;
  selNote = { nt, tips: own };
  light(
    scene.leaves.filter((l) => tipsOf(l).some((t) => own.includes(t))),
    "td-sel",
  );
  const style = nt?.style || s.noteStyle || "brace";
  const styles = [
    ["bar", "Bar"],
    ["brace", "Bracket"],
    ["box", "Box"],
  ]
    .map(([v, l]) => `<button type="button" data-v="${v}" aria-pressed="${v === style}">${l}</button>`)
    .join("");
  const k = own.length;
  showPop(
    `<div class="td-pop-head"><b>${nt ? "Change this label" : "New label"}</b><br><span>beside ${k} tip${k === 1 ? "" : "s"}</span></div>` +
      `<form class="td-pop-form" data-mode="note">` +
      `<label><span>Text</span><input type="text" maxlength="80" placeholder="e.g. Western Europe" value="${esc(nt?.label || "")}"></label>` +
      `<span class="td-pop-lab">Drawn as</span><div class="td-seg" data-pick="style">${styles}</div>` +
      `<span class="td-pop-lab">Colour</span><div class="td-swatches" data-pick="colour">${swatches(null, nt?.colour ?? null)}</div>` +
      (s.layout === "unrooted" ? `<p class="td-pop-note">Bars, brackets and boxes show in the rectangular and circular layouts; here only the text is drawn.</p>` : "") +
      `<div><button type="submit" class="chip td-save">Save</button>${nt ? `<button type="button" class="chip" data-act="unnote">Remove label</button>` : ""}</div></form>`,
    e,
  );
  const input = popEl.querySelector("input");
  input.focus({ preventScroll: true });
  input.select();
}

function closePop() {
  if (popEl.hidden) return;
  popEl.hidden = true;
  selected = null;
  selTips = null;
  selNote = null;
  light(null, "td-sel");
  if (anchor) light([anchor], "td-sel");
}

// "No colour" undoes an inherited colour by marking the branch uncoloured
function setColour(n, v) {
  if (v !== "none") {
    n.colour = +v;
    return;
  }
  let inherited = false;
  for (let x = n.parent; x; x = x.parent)
    if (x.colour != null) {
      inherited = x.colour >= 0;
      break;
    }
  if (inherited) n.colour = -1;
  else delete n.colour;
}

popEl.addEventListener("click", (e) => {
  const pick = e.target.closest("[data-pick] button");
  if (pick) {
    pick.parentElement.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b === pick)));
    return;
  }
  const b = e.target.closest("[data-act]");
  if (!b) return;
  const act = b.dataset.act;
  const n = selected;
  if (act === "close") return closePop();
  if (act === "tipcolour" && selTips) {
    const ts = selTips;
    return edit(() => ts.forEach((t) => setColour(t, b.dataset.v)));
  }
  if (act === "newnote" && selTips) return openNote(null, selTips, e);
  if (act === "unnote" && selNote?.nt) {
    const id = selNote.nt.id;
    return edit(() => {
      notes = notes.filter((x) => x.id !== id);
      for (const t of nw.tips(root))
        if (t.tags?.includes(id)) {
          const rest = t.tags.filter((x) => x !== id);
          if (rest.length) t.tags = rest;
          else delete t.tags;
        }
    });
  }
  if (!n) return;
  if (act === "colour") edit(() => setColour(n, b.dataset.v));
  else if (act === "flip") edit(() => n.children.reverse());
  else if (act === "fold") edit(() => (n.collapsed ? delete n.collapsed : (n.collapsed = true)));
  else if (act === "root") edit(() => (root = nw.reroot(root, n)));
  else if (act === "label") {
    const nt = cladeNote(n);
    openNote(nt, nt ? null : nw.tips(n), e);
  } else if (act === "range") {
    closePop();
    anchor = n;
    showAnchor();
  } else if (act === "rename") {
    const form = popEl.querySelector(".td-pop-form");
    const input = form.querySelector("input");
    form.hidden = false;
    input.value = disp(n.name);
    input.focus();
    input.select();
  }
});

popEl.addEventListener("submit", (e) => {
  e.preventDefault();
  const form = e.target;
  const input = form.querySelector("input");
  const v = input.value.trim();
  if (form.dataset.mode === "rename") {
    const n = selected;
    if (n) edit(() => (n.name = s.spaces ? v.replace(/ /g, "_") : v));
    return;
  }
  if (!selNote) return;
  if (!v) {
    input.focus();
    return;
  }
  const style = form.querySelector('[data-pick="style"] [aria-pressed="true"]')?.dataset.v || "brace";
  const cv = form.querySelector('[data-pick="colour"] [aria-pressed="true"]')?.dataset.v;
  const colour = cv == null || cv === "none" ? null : +cv;
  const { nt, tips } = selNote;
  s.noteStyle = style;
  edit(() => {
    if (nt) notes = notes.map((x) => (x.id === nt.id ? { ...x, label: v, style, colour } : x));
    else {
      const id = notes.reduce((m, x) => Math.max(m, x.id), 0) + 1;
      notes = [...notes, { id, label: v, style, colour }];
      for (const t of tips) t.tags = [...(t.tags || []), id];
    }
  });
});

document.addEventListener("pointerdown", (e) => {
  if (popEl.hidden) return;
  if (popEl.contains(e.target) || canvas.contains(e.target)) return;
  closePop();
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") {
    closePop();
    if (anchor) {
      anchor = null;
      showAnchor();
      light(null, "td-sel");
    }
  }
  if ((e.metaKey || e.ctrlKey) && e.key === "z" && !e.shiftKey) {
    const a = document.activeElement;
    if (a && (a.tagName === "TEXTAREA" || a.tagName === "INPUT")) return;
    e.preventDefault();
    undo();
  }
});

// ---------- Edits and undo ----------

function edit(fn) {
  history.push({ root: nw.clone(root), notes: notes.map((x) => ({ ...x })) });
  if (history.length > 60) history.shift();
  fn();
  render();
}

function undo() {
  if (!history.length) return;
  ({ root, notes } = history.pop());
  render();
}

$("undo").addEventListener("click", undo);
$("midpoint").addEventListener("click", () => {
  if (root) edit(() => (root = nw.midpointRoot(root)));
});
$("tidy").addEventListener("click", () => {
  if (!root) return;
  tidyLarge = !tidyLarge;
  edit(() => nw.ladderize(root, tidyLarge));
});
$("reset").addEventListener("click", () => {
  if (!parsed) return;
  edit(() => {
    root = nw.clone(parsed.trees[treeIndex].root);
    notes = [];
  });
});

// ---------- Reading the pasted text ----------

function lineCol(str, pos) {
  const before = str.slice(0, pos).split("\n");
  return [before.length, before[before.length - 1].length + 1];
}

function showError(err, str) {
  let html = `<p class="td-msg td-bad"><b>Couldn’t read this tree.</b> ${esc(err.message)}</p>`;
  if (err.pos != null && str.length) {
    const pos = clamp(err.pos, 0, str.length);
    const a = Math.max(0, pos - 45);
    const b = Math.min(str.length, pos + 30);
    const flat = (t) => esc(t.replace(/\s/g, " "));
    const at = str[pos] ?? " ";
    const [line, colN] = lineCol(str, pos);
    html +=
      `<pre class="td-snip">${a > 0 ? "…" : ""}${flat(str.slice(a, pos))}<mark>${flat(at)}</mark>${flat(str.slice(pos + 1, b))}${b < str.length ? "…" : ""}</pre>` +
      `<p class="td-msg"><button type="button" class="chip" id="showpos">Show me in the box</button> <span class="td-where">${str.includes("\n") ? `line ${line}, ` : ""}character ${colN}</span></p>`;
  }
  if (root) html += `<p class="td-msg td-dim">The drawing below is the last tree that worked.</p>`;
  statusEl.innerHTML = html;
  statusEl.dataset.state = "error";
  $("showpos")?.addEventListener("click", () => {
    text.focus();
    text.setSelectionRange(err.pos, err.pos + 1);
    const [line] = lineCol(str, err.pos);
    const lh = parseFloat(getComputedStyle(text).lineHeight) || 20;
    text.scrollTop = Math.max(0, (line - 3) * lh);
  });
}

function summary() {
  const t = parsed.trees[treeIndex].root;
  const n = nw.tips(t).length;
  const sup = supportInfo(t);
  const bits = [`<b>${n} tips</b>`];
  const unrooted = t.children.length > 2;
  bits.push(unrooted ? "unrooted" : "rooted");
  bits.push(nw.hasLengths(t) ? "branch lengths" : "no branch lengths");
  if (sup.n)
    bits.push(
      sup.k > 1
        ? `${sup.k} support values per branch`
        : sup.prob[0]
          ? "support values from 0 to 1"
          : "support values from 0 to 100",
    );
  else bits.push("no support values");
  let html = `<p class="td-msg td-good">Read a ${parsed.format} tree: ${bits.join(" · ")}.</p>`;
  if (exampleNote) html += `<p class="td-msg td-dim">${esc(exampleNote)}</p>`;
  for (const note of parsed.notes) html += `<p class="td-msg td-dim">${esc(note)}</p>`;
  for (const w of parsed.warnings) html += `<p class="td-msg td-warn">${esc(w)}</p>`;
  if (parsed.trees.length > 1) {
    const opts = parsed.trees
      .slice(0, 2000)
      .map((t2, i) => `<option value="${i}"${i === treeIndex ? " selected" : ""}>${esc(t2.name || `Tree ${i + 1}`)}</option>`)
      .join("");
    html += `<p class="td-msg">This file holds ${parsed.trees.length} trees. Showing <select id="pick" class="td-pick" aria-label="Which tree">${opts}</select></p>`;
  }
  statusEl.innerHTML = html;
  statusEl.dataset.state = "ok";
  $("pick")?.addEventListener("change", (e) => {
    treeIndex = +e.target.value;
    history = [];
    root = nw.clone(parsed.trees[treeIndex].root);
    notes = [];
    summary();
    render();
  });
}

let exampleNote = "";
function load(str, { keep = null } = {}) {
  try {
    parsed = nw.readTrees(str);
  } catch (err) {
    if (err.message === "empty") {
      parsed = null;
      root = null;
      statusEl.innerHTML = "";
      statusEl.dataset.state = "";
      render();
      return;
    }
    showError(err, str);
    save();
    return;
  }
  treeIndex = keep?.treeIndex != null && keep.treeIndex < parsed.trees.length ? keep.treeIndex : 0;
  history = [];
  root = null;
  notes = [];
  if (keep?.snap) {
    try {
      root = nw.restore(keep.snap);
      notes = Array.isArray(keep.notes) ? keep.notes : [];
    } catch {
      root = null;
    }
  }
  if (!root) {
    root = nw.clone(parsed.trees[treeIndex].root);
    s.width = null;
    s.size = null;
  }
  summary();
  render();
}

let typing = 0;
text.addEventListener("input", () => {
  clearTimeout(typing);
  exampleNote = "";
  fileBase = "tree";
  typing = setTimeout(() => load(text.value), 350);
});

document.querySelectorAll("[data-example]").forEach((b) =>
  b.addEventListener("click", () => {
    const ex = EXAMPLES[b.dataset.example];
    text.value = ex.text;
    exampleNote = ex.note;
    fileBase = b.dataset.example;
    load(ex.text);
  }),
);

$("clear").addEventListener("click", () => {
  text.value = "";
  exampleNote = "";
  fileBase = "tree";
  load("");
  text.focus();
});

function readFile(file) {
  if (!file) return;
  if (file.size > 50e6) {
    statusEl.innerHTML = `<p class="td-msg td-bad">That file is ${(file.size / 1e6).toFixed(0)} MB, too big to draw here.</p>`;
    return;
  }
  file.text().then((t) => {
    text.value = t;
    exampleNote = "";
    fileBase = file.name.replace(/\.[^.]+$/, "") || "tree";
    load(t);
  });
}
$("open").addEventListener("click", () => $("file").click());
$("file").addEventListener("change", (e) => {
  readFile(e.target.files[0]);
  e.target.value = "";
});
for (const zone of [$("drop"), stage]) {
  zone.addEventListener("dragover", (e) => {
    if (![...e.dataTransfer.types].includes("Files")) return;
    e.preventDefault();
    zone.classList.add("is-drag");
  });
  zone.addEventListener("dragleave", () => zone.classList.remove("is-drag"));
  zone.addEventListener("drop", (e) => {
    zone.classList.remove("is-drag");
    if (!e.dataTransfer.files.length) return;
    e.preventDefault();
    readFile(e.dataTransfer.files[0]);
  });
}

// ---------- Controls ----------

const panel = $("panel");

function readValue(el) {
  if (el.type === "checkbox") return el.checked;
  if (el.type === "range" || el.dataset.num != null) return +el.value;
  return el.value;
}

panel.addEventListener("input", (e) => {
  const el = e.target.closest("[data-set]");
  if (!el) return;
  s[el.dataset.set] = readValue(el);
  render();
});
panel.addEventListener("click", (e) => {
  const b = e.target.closest("[data-seg] button");
  if (b) {
    const key = b.closest("[data-seg]").dataset.seg;
    let v = b.dataset.v;
    if (v === "true" || v === "false") v = v === "true";
    s[key] = v;
    // dots with no threshold would mark every branch: start from a usual one
    if (key === "supportStyle" && v === "dot" && s.supportMin === 0) s.supportMin = 70;
    if (key === "layout") s.size = null;
    render();
    return;
  }
  const a = e.target.closest("[data-auto]");
  if (a) {
    s[a.dataset.auto] = null;
    render();
  }
});
$("defaults").addEventListener("click", () => {
  s = { ...DEFAULTS };
  render();
});

function syncControls() {
  const t = root;
  const hasLen = t ? nw.hasLengths(t) : true;
  const sup = t ? supportInfo(t) : { n: 0, k: 0, prob: [] };
  const hasNames = t ? nw.preorder(t).some((n) => n.children.length && n.name) : false;

  panel.querySelectorAll("[data-seg]").forEach((g) => {
    const v = String(s[g.dataset.seg]);
    g.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === v)));
  });
  panel.querySelectorAll("[data-set]").forEach((el) => {
    const key = el.dataset.set;
    let v = s[key];
    if (v == null && scene && (key === "width" || key === "size")) v = scene.auto;
    if (el.type === "checkbox") el.checked = !!v;
    else if (document.activeElement !== el || el.type === "range") el.value = v ?? "";
    const o = panel.querySelector(`output[for="${el.id}"]`);
    if (o) o.textContent = outputText(key, v);
  });
  panel.querySelectorAll("[data-auto]").forEach((b) => {
    const on = s[b.dataset.auto] == null;
    b.setAttribute("aria-pressed", String(on));
  });
  panel.querySelectorAll("[data-layout]").forEach((el) => {
    el.hidden = !el.dataset.layout.split(" ").includes(s.layout);
  });
  panel.querySelectorAll("[data-when]").forEach((el) => {
    el.hidden = !s[el.dataset.when];
  });

  const phylo = s.lengths && hasLen;
  $("g-len").disabled = !hasLen;
  $("len-note").textContent = hasLen
    ? phylo
      ? "Drawn to scale (a phylogram): the longer a branch, the more change along it."
      : "Lined up (a cladogram): only the branching order is drawn."
    : "This tree has no branch lengths, so only the branching order can be drawn.";
  $("g-sup").disabled = !sup.n;
  $("sup-note").innerHTML = !sup.n
    ? "This tree has no support values."
    : sup.k > 1
      ? "Each branch has two numbers. From IQ-TREE they are SH-aLRT / ultrafast bootstrap: a group is usually trusted when SH-aLRT is at least 80 and UFBoot at least 95."
      : sup.prob[0]
        ? "Values from 0 to 1, such as posterior probabilities: 0.95 or more is usually taken as strong support."
        : "Values from 0 to 100, such as bootstrap percentages: 70 or more is often taken as good support.";
  const which = $("sup-which");
  which.hidden = sup.k < 2;
  if (sup.k > 1 && which.children.length !== sup.k + 1) {
    const names = ["First", "Second", "Third", "Fourth"];
    which.innerHTML =
      `<button type="button" data-v="all">All</button>` +
      Array.from({ length: sup.k }, (_, i) => `<button type="button" data-v="${i}">${names[i] || i + 1}</button>`).join("");
  }
  if (sup.k < 2 && s.supportWhich !== "all") s.supportWhich = "all";
  if (s.supportWhich !== "all" && +s.supportWhich >= sup.k) s.supportWhich = "all";
  which.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.v === String(s.supportWhich))));
  $("c-names").hidden = !hasNames;
  $("c-align").hidden = s.layout === "unrooted";

  $("undo").disabled = !history.length;
  for (const id of ["midpoint", "tidy", "reset"]) $(id).disabled = !root;
  document.querySelectorAll("[data-dl]").forEach((b) => (b.disabled = !root));
}

function outputText(key, v) {
  if (v == null) return "";
  if (key === "supportMin") {
    const sup = root ? supportInfo(root) : { prob: [] };
    const idx = s.supportWhich === "all" ? 0 : +s.supportWhich;
    if (v === 0) return "show all";
    return sup.prob[idx] ? (v / 100).toFixed(2) : String(v);
  }
  if (key === "spacing") return `${(+v).toFixed(1)}×`;
  if (key === "lineWidth") return `${v} px`;
  if (key === "tipSize" || key === "nodeSize" || key === "width" || key === "size") return `${v} px`;
  return String(v);
}

$("fit").addEventListener("change", (e) => {
  canvas.classList.toggle("is-fit", e.target.checked);
});
canvas.classList.toggle("is-fit", $("fit").checked);

let lastW = canvas.clientWidth;
new ResizeObserver(() => {
  const w = canvas.clientWidth;
  if (Math.abs(w - lastW) > 30 && root && (s.width == null || s.size == null)) {
    lastW = w;
    render();
  }
}).observe(canvas);

// ---------- Downloads ----------

function exportSVG({ transparent = false } = {}) {
  const svg = canvas.querySelector("svg").cloneNode(true);
  svg.querySelector(".td-hits")?.remove();
  if (transparent) svg.querySelector(".td-bg")?.remove();
  svg.querySelectorAll("*").forEach((el) => {
    el.removeAttribute("class");
    el.removeAttribute("data-e");
    el.removeAttribute("data-id");
    el.removeAttribute("data-note");
  });
  svg.removeAttribute("role");
  return `<?xml version="1.0" encoding="UTF-8"?>\n${new XMLSerializer().serializeToString(svg)}`;
}

function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

document.querySelectorAll("[data-dl]").forEach((b) =>
  b.addEventListener("click", () => {
    if (!root || !scene) return;
    const kind = b.dataset.dl;
    if (kind === "svg") download(new Blob([exportSVG()], { type: "image/svg+xml" }), `${fileBase}.svg`);
    else if (kind === "nwk") download(new Blob([`${nw.toNewick(root)}\n`], { type: "text/plain" }), `${fileBase}.nwk`);
    else if (kind === "png") {
      const transparent = $("transparent").checked;
      const src = exportSVG({ transparent });
      const { W, H } = scene;
      // three times screen size, within what a browser canvas allows
      const scale = Math.max(1, Math.min(3, 16000 / Math.max(W, H), Math.sqrt(2e8 / (W * H))));
      const img = new Image();
      img.onload = () => {
        const c = document.createElement("canvas");
        c.width = Math.round(W * scale);
        c.height = Math.round(H * scale);
        const ctx = c.getContext("2d");
        ctx.scale(scale, scale);
        ctx.drawImage(img, 0, 0, W, H);
        URL.revokeObjectURL(img.src);
        c.toBlob((blob) => download(blob, `${fileBase}.png`), "image/png");
      };
      img.src = URL.createObjectURL(new Blob([src], { type: "image/svg+xml" }));
    }
  }),
);

// ---------- Saving between visits ----------

let saving = 0;
function save() {
  clearTimeout(saving);
  saving = setTimeout(() => {
    try {
      const str = text.value;
      const state = { s, text: str.length < 3e6 ? str : "", treeIndex, fileBase, exampleNote };
      if (root && str.length < 3e6) {
        state.snap = nw.snapshot(root);
        state.notes = notes;
      }
      localStorage.setItem(KEY, JSON.stringify(state));
    } catch {
      /* storage full or blocked: nothing to do */
    }
  }, 400);
}

function start() {
  let saved = null;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) || "null");
  } catch {
    saved = null;
  }
  if (saved && typeof saved.text === "string") {
    s = { ...DEFAULTS, ...(saved.s || {}) };
    fileBase = saved.fileBase || "tree";
    exampleNote = saved.exampleNote || "";
    text.value = saved.text;
    load(saved.text, { keep: saved });
  } else {
    const ex = EXAMPLES.primates;
    text.value = ex.text;
    exampleNote = ex.note;
    fileBase = "primates";
    load(ex.text);
  }
}

start();
