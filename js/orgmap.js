// orgmap.js: circular maps of circular organelle contigs, after OGDRAW and
// Circos. Genes on the forward strand sit outside the circle and genes on the
// reverse strand inside it, coloured by function. The contig's path through
// the assembly graph gives a plastome's inverted repeats and single-copy
// regions (or a mitogenome's repeats), whose copies are joined across the
// middle by ribbons; chords join the exons of trans-spliced genes; and an
// inner ring shows GC content.
import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm";
import { classOf } from "./bandage.js";

const TAU = Math.PI * 2;
const HALF = 300; // the map is drawn on a 600-unit square centred on 0,0

// Radii, from the outside in
const R = {
  label: 224, // gene names start here
  elbow: 207, // and their leaders bend here
  plusOut: 197,
  plusIn: 183,
  backbone: 182,
  minusOut: 181,
  minusIn: 167,
  scale: 161, // kb ticks point inward from here
  tickLabel: 150,
  bandOut: 139,
  bandIn: 125,
  repLabel: 116, // repeat names, just inside the band
  gc: 98, // the contig's mean GC; windows rise or fall from it
  gcGain: 200, // units per unit of GC: 10 points = 20 units
  gcMax: 23,
  chord: 70,
};
const LABEL_GAP = 12;

// --- data ---

// Contigs in a GFF3, with their lengths and whether they are circular
export function contigsOf(gff) {
  const out = new Map();
  for (const line of gff.split("\n")) {
    if (line.startsWith("##sequence-region")) {
      const [, id, , end] = line.trim().split(/\s+/);
      if (!out.has(id)) out.set(id, { id, len: +end, circular: false });
    } else if (line.includes("\tregion\t")) {
      const f = line.split("\t");
      if (f[2] !== "region") continue;
      const c = out.get(f[0]) || { id: f[0] };
      c.len = +f[4];
      c.circular = /(^|;)Is_circular=true(;|$)/.test(f[8].trim());
      out.set(f[0], c);
    }
  }
  return [...out.values()];
}

// FASTA records, with the key=value tags on each header (Oatk writes the
// contig's path through the graph as path=u1+,u0+,...)
export function parseFasta(text) {
  const recs = new Map();
  let cur = null,
    chunks = [];
  const flush = () => {
    if (cur) recs.set(cur.id, { ...cur, seq: chunks.join("") });
  };
  for (const line of text.split("\n")) {
    if (line[0] === ">") {
      flush();
      chunks = [];
      const [id, ...rest] = line.slice(1).trim().split(/\s+/);
      const tags = Object.fromEntries(
        rest.map((t) => t.split("=")).filter((kv) => kv.length === 2),
      );
      cur = { id, tags };
    } else if (cur) chunks.push(line.trim());
  }
  flush();
  return recs;
}

const flip = (o) => (o === "+" ? "-" : "+");
// a contig's length from its placed steps
const len0 = (steps) => steps.reduce((t, s) => t + s.len - s.ovPrev, 0);
// text along the circle at angle a, upright in the bottom half
const along = (r, a) => {
  const [x, y] = polar(r, a);
  const deg = (a * 180) / Math.PI,
    bottom = Math.cos(a) < 0;
  return `translate(${x},${y}) rotate(${bottom ? deg + 180 : deg})`;
};

// Where each step of a contig's path lies on the contig. Each graph segment
// overlaps the one before it, and the contig drops that overlap from the
// start of each step, so step i begins at c_i - overlap_i, where c_i sums
// (length - overlap) over the steps before it. Overlaps are split between
// the two steps that share them. Returns null unless the steps add up to
// the contig exactly.
export function placePath(pathTag, graph, len) {
  const path = (pathTag || "")
    .split(",")
    .filter(Boolean)
    .map((t) => ({ id: t.slice(0, -1), o: t.slice(-1) }));
  if (!path.length || !graph || path.some((p) => !/[+-]/.test(p.o))) return null;
  const ov = new Map();
  for (const l of graph.links) {
    ov.set(`${l.from}${l.fromOrient}>${l.to}${l.toOrient}`, l.overlap || 0);
    ov.set(`${l.to}${flip(l.toOrient)}>${l.from}${flip(l.fromOrient)}`, l.overlap || 0);
  }
  const n = path.length;
  const prev = path.map((p, i) => {
    const q = path[(i - 1 + n) % n];
    return ov.get(`${q.id}${q.o}>${p.id}${p.o}`);
  });
  if (prev.some((v) => v == null)) return null;
  const steps = [];
  let c = 0;
  for (let i = 0; i < n; i++) {
    const s = graph.byId.get(path[i].id);
    if (!s?.len) return null;
    steps.push({ ...path[i], len: s.len, off: c - prev[i], ovPrev: prev[i], from: c - prev[i] / 2 });
    c += s.len - prev[i];
  }
  if (c !== len) return null;
  steps.forEach((s, i) => (s.to = i + 1 < n ? steps[i + 1].from : len + steps[0].from));
  return steps;
}

// Name the regions: a plastome's single-copy regions either side of its
// inverted repeat, or otherwise every graph segment the path uses more than
// once, or shares with another contig (`shared`: segment -> [{id, len}]):
// the repeats across which the genome can recombine
export function regionsOf(steps, org, shared = new Map()) {
  const count = d3.rollup(steps, (v) => v.length, (s) => s.id);
  const rep = (s) => count.get(s.id) > 1 || shared.has(s.id);
  const reps = steps.filter(rep);
  // The overlap where a repeat meets a single-copy step is repeat sequence
  // (it is in the segment that occurs twice), so it goes to the repeat;
  // other overlaps are split
  const n = steps.length;
  const cut = (i) => {
    const a = steps[(i - 1 + n) % n],
      b = steps[i];
    if (rep(b) && !rep(a)) return b.off;
    if (rep(a) && !rep(b)) return b.off + b.ovPrev;
    return b.off + b.ovPrev / 2;
  };
  steps.forEach((s, i) => (s.from = cut(i)));
  steps.forEach((s, i) => (s.to = i + 1 < n ? steps[i + 1].from : len0(steps) + steps[0].from));
  if (
    org === "pltd" &&
    steps.length === 4 &&
    reps.length === 2 &&
    reps[0].id === reps[1].id &&
    reps[0].o !== reps[1].o
  ) {
    const i = steps.indexOf(reps[0]);
    if (count.get(steps[(i + 1) % 4].id) === 1 && count.get(steps[(i + 3) % 4].id) === 1) {
      const single = steps.filter((s) => count.get(s.id) === 1);
      const size = (s) => s.to - s.from;
      const [lsc, ssc] = size(single[0]) >= size(single[1]) ? single : [single[1], single[0]];
      const j = steps.indexOf(lsc);
      Object.assign(lsc, { label: "LSC", kind: "sc", title: "Large single-copy region" });
      Object.assign(ssc, { label: "SSC", kind: "sc", title: "Small single-copy region" });
      Object.assign(steps[(j + 1) % 4], { label: "IRb", kind: "ir", rname: "IR", title: "Inverted repeat B" });
      Object.assign(steps[(j + 3) % 4], { label: "IRa", kind: "ir", rname: "IR", title: "Inverted repeat A" });
      return {
        quadripartite: true,
        steps,
        copies: [[steps[(j + 1) % 4], steps[(j + 3) % 4]]],
        sc: { lsc, ssc },
        shared,
      };
    }
  }
  reps.forEach((s) => (s.kind = "rep"));
  const copies = d3.groups(reps, (s) => s.id).map(([, v]) => v);
  copies
    .sort((a, b) => b[0].len - a[0].len)
    .forEach((v, k) =>
      v.forEach((s) => Object.assign(s, { rname: `R${k + 1}`, title: `Repeat R${k + 1}` })),
    );
  return { quadripartite: false, steps, copies, shared };
}

// What recombination across each repeat would make of a circle of length
// `len`. Between direct copies it splits the circle into two smaller ones,
// each with one copy; between inverted copies it inverts the sequence on one
// side of them relative to the other, giving an isomer of the same size; a
// segment shared with another circle would fuse the two.
export function recombination(regions, len) {
  const mod = (x) => ((x % len) + len) % len;
  return regions.copies.map((cs) => {
    const copies = cs.slice().sort((a, b) => mod(a.off) - mod(b.off));
    const r = copies[0].len;
    const pairs = [];
    for (let i = 0; i < copies.length; i++)
      for (let j = i + 1; j < copies.length; j++) {
        const a = copies[i],
          b = copies[j];
        if (a.o === b.o) {
          const d = mod(b.off - a.off);
          pairs.push({ direct: true, sizes: [d, len - d].sort((x, y) => x - y) });
        } else {
          let g = mod(b.off - (a.off + r));
          if (g + 2 * r > len) g = 0; // copies that overlap
          pairs.push({ direct: false, sizes: [g, len - 2 * r - g].sort((x, y) => x - y) });
        }
      }
    const fuse = (regions.shared.get(copies[0].id) || []).map((o) => ({
      contig: o.id,
      size: len + o.len,
    }));
    return {
      id: copies[0].id,
      name: copies[0].rname,
      len: r,
      copies,
      pairs,
      fuse,
      ir: copies[0].kind === "ir",
    };
  });
}

// A ribbon between two arcs at radius r that joins a0 to b0 and a1 to b1:
// pass each copy's corresponding ends, so a ribbon between copies that run
// the same way (direct) crosses over, and one between inverted copies not
function link(a0, a1, b0, b1, r) {
  const P = (a) => polar(r, a).join(",");
  const sweep = (from, to) => (to > from ? 1 : 0);
  return `M${P(a0)}A${r},${r} 0 0 ${sweep(a0, a1)} ${P(a1)}Q0,0 ${P(b1)}A${r},${r} 0 0 ${sweep(b1, b0)} ${P(b0)}Q0,0 ${P(a0)}Z`;
}

// An arc from angle a0 to a1 between radii rIn and rOut with an arrowhead at
// a1 (dir 1, clockwise) or a0 (dir -1): a repeat copy and its orientation
function arrowPath(a0, a1, rIn, rOut, dir) {
  const rM = (rIn + rOut) / 2;
  const head = Math.min(a1 - a0, (0.85 * (rOut - rIn)) / rM);
  const P = (r, a) => polar(r, a).join(",");
  const big = (x) => (x > Math.PI ? 1 : 0);
  if (dir > 0) {
    const b = a1 - head;
    return `M${P(rOut, a0)}A${rOut},${rOut} 0 ${big(b - a0)} 1 ${P(rOut, b)}L${P(rM, a1)}L${P(rIn, b)}A${rIn},${rIn} 0 ${big(b - a0)} 0 ${P(rIn, a0)}Z`;
  }
  const b = a0 + head;
  return `M${P(rM, a0)}L${P(rOut, b)}A${rOut},${rOut} 0 ${big(a1 - b)} 1 ${P(rOut, a1)}L${P(rIn, a1)}A${rIn},${rIn} 0 ${big(a1 - b)} 0 ${P(rIn, b)}Z`;
}

// GC in n equal windows, as G+C over A+C+G+T
export function gcWindows(seq, n = 360) {
  const L = seq.length,
    w = L / n,
    out = [];
  let GC = 0,
    AT = 0;
  for (let k = 0; k < n; k++) {
    const a = Math.floor(k * w),
      b = Math.floor((k + 1) * w);
    let gc = 0,
      at = 0;
    for (let i = a; i < b; i++) {
      const c = seq.charCodeAt(i) | 32;
      if (c === 103 || c === 99) gc++;
      else if (c === 97 || c === 116) at++;
    }
    GC += gc;
    AT += at;
    out.push({ k, a, b, gc: gc + at ? gc / (gc + at) : null });
  }
  return { windows: out, mean: GC + AT ? GC / (GC + AT) : null };
}

// One model per gene copy on this contig: its exons in order, the introns
// between exons joined in cis, and chords between exons joined in trans
export function models(annot, contig, len) {
  const parts = (annot?.parts || []).filter((p) => p.seg === contig);
  const out = [];
  for (const [id, v] of d3.group(parts, (p) => p.gene)) {
    const name = v[0].name;
    let exons = v.filter((p) => p.type === "CDS" || p.type === "exon");
    let approx = false;
    if (!exons.length) {
      const whole = v[0];
      // A spliced tRNA with no exon rows (trnK, say): its exons are its ends
      if (whole.nExons > 1 && whole.end - whole.start > 120) {
        exons = [
          { ...whole, end: whole.start + 36 },
          { ...whole, start: whole.end - 36 },
        ];
        approx = true;
      } else exons = [whole];
    }
    exons = [...new Map(exons.map((e) => [`${e.start}-${e.end}`, e])).values()];
    const numbered = exons.every((e) => e.exon > 0);
    exons.sort((a, b) =>
      numbered
        ? a.exon - b.exon
        : a.strand === "-"
          ? b.start - a.start
          : a.start - b.start,
    );
    const junctions = (v.find((p) => p.junctions)?.junctions || "").split(",");
    const introns = [],
      chords = [];
    // exons joined in cis share a group, which is what gets a label
    const group = exons.map((_, i) => i);
    const findG = (i) => (group[i] === i ? i : (group[i] = findG(group[i])));
    for (let i = 0; i + 1 < exons.length; i++) {
      const a = exons[i],
        b = exons[i + 1],
        kind = junctions[i] || "cis";
      if (kind === "cis") {
        introns.push(shorterGap(a, b, len));
        group[findG(i + 1)] = findG(i);
      } else if (kind === "trans") chords.push([a, b]);
    }
    const groups = d3
      .groups(exons.map((e, i) => ({ e, g: findG(i) })), (d) => d.g)
      .map(([, ds]) => ds.map((d) => d.e));
    out.push({ id, name, cls: classOf(name), exons, introns, chords, groups, approx });
  }
  // number the copies of each gene along the contig
  for (const [, ms] of d3.group(out, (m) => m.name)) {
    ms.sort((a, b) => d3.min(a.exons, (e) => e.start) - d3.min(b.exons, (e) => e.start));
    ms.forEach((m, i) => Object.assign(m, { copy: i + 1, copies: ms.length }));
  }
  return out;
}

// The stretch between two exons, the short way round the circle
function shorterGap(a, b, len) {
  const mod = (x) => ((x % len) + len) % len;
  const fwd = { from: a.end, to: a.end + mod(b.start - 1 - a.end), strand: a.strand };
  const back = { from: b.end, to: b.end + mod(a.start - 1 - b.end), strand: a.strand };
  return fwd.to - fwd.from <= back.to - back.from ? fwd : back;
}

// --- labels ---

// Spread labels round a circle at least `gap` apart and as close to their
// genes as they can be: neighbours that would collide merge into a block
// centred on the mean of their genes' angles, until no blocks collide
function spread(items, gap) {
  const xs = items.slice().sort((a, b) => a.t - b.t);
  const n = xs.length;
  if (!n) return items;
  if (n * gap >= TAU) {
    xs.forEach((d, i) => (d.at = xs[0].t + (i * TAU) / n));
    return items;
  }
  xs.forEach((d) => (d.u = d.t));
  let cl = xs.map((d) => ({ items: [d], c: d.u }));
  const first = (k) => k.c - ((k.items.length - 1) * gap) / 2;
  const last = (k) => k.c + ((k.items.length - 1) * gap) / 2;
  const merge = (a, b) => {
    const its = [...a.items, ...b.items];
    return { items: its, c: d3.mean(its, (d) => d.u) };
  };
  for (let guard = 0; guard < 4 * n + 4; guard++) {
    let changed = false;
    for (let i = 0; i + 1 < cl.length; i++) {
      if (first(cl[i + 1]) - last(cl[i]) < gap) {
        cl.splice(i, 2, merge(cl[i], cl[i + 1]));
        changed = true;
        i = Math.max(-1, i - 2);
      }
    }
    if (cl.length > 1) {
      const a = cl[cl.length - 1],
        b = cl[0];
      if (first(b) + TAU - last(a) < gap) {
        b.items.forEach((d) => (d.u += TAU));
        b.c += TAU;
        cl = [...cl.slice(1, -1), merge(a, b)];
        changed = true;
      }
    }
    if (!changed) break;
  }
  for (const k of cl) k.items.forEach((d, i) => (d.at = first(k) + i * gap));
  return items;
}

// --- drawing ---

const polar = (r, a) => [r * Math.sin(a), -r * Math.cos(a)];
const kbFmt = (v) =>
  v === 0 ? "0" : v >= 1e6 ? `${+(v / 1e6).toFixed(2)} Mb` : `${+(v / 1e3).toFixed(1)} kb`;

// Draw one contig into an <svg>. `info` holds the contig ({id, len}), the
// linear-coordinate annotation (parseGFF), the FASTA record (for GC and the
// path, used only if it is this contig) and the graph (for overlaps).
export function drawMap(svgEl, info) {
  const { contig, annot, record, graph, org, species, orgName } = info;
  const len = contig.len;
  const seqOk = record && record.seq.length === len;
  const steps = seqOk ? placePath(record.tags.path, graph, len) : null;
  const regions = steps ? regionsOf(steps, org, info.shared) : null;
  const structure = regions ? recombination(regions, len) : [];
  const gc = seqOk ? gcWindows(record.seq) : null;
  const ms = models(annot, contig.id, len);
  const sites = (annot?.marks || []).filter((m) => m.seg === contig.id);

  const ang = (p) => (TAU * p) / len; // p: 0-based position
  const band = (strand) =>
    strand === "-"
      ? [R.minusIn, R.minusOut]
      : strand === "+"
        ? [R.plusIn, R.plusOut]
        : [R.minusIn, R.plusOut];
  // GFF features are 1-based and inclusive; short ones get a visible width
  const span = (f, r, min = 1.3) => {
    let a = ang(f.start - 1),
      b = ang(f.end);
    const w = min / r;
    if (b - a < w) {
      const m = (a + b) / 2;
      a = m - w / 2;
      b = m + w / 2;
    }
    return [a, b];
  };
  const arc = d3.arc();
  const ring = (r0, r1, a, b) =>
    arc({ innerRadius: r0, outerRadius: r1, startAngle: a, endAngle: b });

  const svg = d3.select(svgEl);
  svg.selectAll("*").remove();
  svg.attr("viewBox", `${-HALF} ${-HALF} ${2 * HALF} ${2 * HALF}`);
  const zoomG = svg.append("g").attr("class", "cm-zoom");

  // GC content, as each window's departure from the contig's mean
  if (gc?.mean != null) {
    const g = zoomG.append("g").attr("class", "cm-gc");
    const pts = gc.windows.map((w) => ({
      a: ang((w.a + w.b) / 2),
      r:
        R.gc +
        Math.max(-R.gcMax, Math.min(R.gcMax, ((w.gc ?? gc.mean) - gc.mean) * R.gcGain)),
    }));
    pts.push({ ...pts[0], a: pts[0].a + TAU });
    g.append("path").attr(
      "d",
      d3
        .areaRadial()
        .angle((d) => d.a)
        .innerRadius(R.gc)
        .outerRadius((d) => d.r)(pts),
    );
    g.append("circle").attr("r", R.gc);
  }

  // Regions from the assembly path
  const bandG = zoomG.append("g").attr("class", "cm-band");
  if (regions) {
    const shown = regions.steps.filter((s) => s.kind);
    if (!regions.quadripartite) bandG.append("circle").attr("r", (R.bandIn + R.bandOut) / 2);
    // Repeat copies are arrows in their orientation, at least long enough
    // to show one: direct copies point the same way, inverted ones not
    const minA = 18 / R.bandIn;
    for (const s of shown) {
      let a = ang(s.from),
        b = ang(s.to);
      if (s.kind !== "sc" && b - a < minA) {
        const m = (a + b) / 2;
        a = m - minA / 2;
        b = m + minA / 2;
      }
      Object.assign(s, { a0: a, a1: b });
    }
    bandG
      .selectAll("path")
      .data(shown)
      .join("path")
      .attr("class", (s) => (s.kind === "sc" ? "sc" : `${s.kind} cm-rep`))
      .attr("data-rep", (s) => (s.kind === "sc" ? null : s.id))
      .attr("d", (s) =>
        s.kind === "sc"
          ? ring(R.bandIn, R.bandOut, s.a0, s.a1)
          : arrowPath(
              s.a0,
              s.a1,
              s.kind === "ir" ? R.bandIn : R.bandIn + 2.5,
              s.kind === "ir" ? R.bandOut : R.bandOut - 2.5,
              s.o === "-" ? -1 : 1,
            ),
      );
    bandG
      .selectAll("text")
      .data(shown.filter((s) => s.label))
      .join("text")
      .attr("class", (s) => s.kind)
      .attr("transform", (s) => along((R.bandIn + R.bandOut) / 2, ang((s.from + s.to) / 2)))
      .text((s) => s.label);
    // and named just inside the band, R1 the longest
    if (!regions.quadripartite) {
      const names = spread(
        shown.map((s) => {
          const t = (s.a0 + s.a1) / 2;
          return { s, t: ((t % TAU) + TAU) % TAU };
        }),
        15 / R.repLabel,
      );
      zoomG
        .append("g")
        .attr("class", "cm-rnames")
        .selectAll("text")
        .data(names)
        .join("text")
        .attr("data-rep", (d) => d.s.id)
        .attr("transform", (d) => along(R.repLabel, d.at))
        .text((d) => d.s.rname);
    }
  }

  // Scale
  const steps10 = [1e3, 2e3, 5e3, 1e4, 2e4, 5e4, 1e5, 2e5, 5e5, 1e6, 2e6];
  const step = steps10.find((s) => len / s <= 12) ?? 5e6;
  const minor = step / (String(step)[0] === "2" ? 4 : 5);
  const scaleG = zoomG.append("g").attr("class", "cm-scale");
  scaleG.append("circle").attr("r", R.scale);
  const ticks = d3.range(0, len, minor).map((v) => ({ v, major: v % step === 0 }));
  scaleG
    .selectAll("line")
    .data(ticks)
    .join("line")
    .attr("class", (d) => (d.major ? "major" : null))
    .each(function (d) {
      const a = ang(d.v),
        [x1, y1] = polar(R.scale, a),
        [x2, y2] = polar(R.scale - (d.major ? 6 : 3), a);
      d3.select(this).attr("x1", x1).attr("y1", y1).attr("x2", x2).attr("y2", y2);
    });
  scaleG
    .selectAll("text")
    .data(ticks.filter((d) => d.major && (d.v === 0 || len - d.v > step * 0.45)))
    .join("text")
    .attr("transform", (d) => along(R.tickLabel, ang(d.v)))
    .text((d) => kbFmt(d.v));

  // Ribbons between the copies of each repeat, joining corresponding ends:
  // crossed between direct copies, open between inverted ones
  const ribData = (regions?.copies || []).flatMap((cs) =>
    cs.slice(1).map((s, i) => ({ a: cs[i], b: s, inverted: cs[i].o !== s.o })),
  );
  const ribG = zoomG.append("g").attr("class", "cm-rib");
  ribG
    .selectAll("path")
    .data(ribData)
    .join("path")
    .attr("class", (d) => (d.inverted ? "inverted" : "direct"))
    .attr("data-rep", (d) => d.a.id)
    .attr("d", ({ a, b, inverted }) =>
      inverted
        ? link(a.a0, a.a1, b.a1, b.a0, R.chord)
        : link(a.a0, a.a1, b.a0, b.a1, R.chord),
    );

  // Chords between exons joined in trans
  const chordData = ms.flatMap((m) =>
    m.chords.map(([a, b]) => ({ m, a, b })),
  );
  const mid = (e) => ang((e.start - 1 + e.end) / 2);
  const chordPath = (d) => {
    const [x1, y1] = polar(R.chord, mid(d.a)),
      [x2, y2] = polar(R.chord, mid(d.b));
    return `M${x1},${y1}Q0,0 ${x2},${y2}`;
  };
  const chordG = zoomG.append("g").attr("class", "cm-chords");
  const chordSel = chordG
    .selectAll("g")
    .data(chordData)
    .join((e) => {
      const g = e.append("g");
      g.append("path").attr("class", "hit");
      g.append("path").attr("class", "line");
      g.append("circle").attr("class", "end a");
      g.append("circle").attr("class", "end b");
      return g;
    })
    .attr("class", (d) => `cm-chord c${d.m.cls}`)
    .attr("data-gene", (d) => d.m.name);
  chordSel.selectAll("path").attr("d", chordPath);
  chordSel
    .select(".end.a")
    .attr("r", 2)
    .attr("transform", (d) => `translate(${polar(R.chord, mid(d.a))})`);
  chordSel
    .select(".end.b")
    .attr("r", 2)
    .attr("transform", (d) => `translate(${polar(R.chord, mid(d.b))})`);

  // Labels: every gene copy if they fit, else all but the tRNAs
  // at the length-weighted circular mean of its largest cis group of exons,
  // so a gene across the origin is labelled where it is
  const anchor = (m) => {
    const g = d3.greatest(m.groups, (es) => d3.sum(es, (e) => e.end - e.start));
    const w = (e) => e.end - e.start + 50;
    const sx = d3.sum(g, (e) => w(e) * Math.sin(mid(e))),
      sy = d3.sum(g, (e) => w(e) * Math.cos(mid(e)));
    const t = Math.atan2(sx, sy);
    return { t: t < 0 ? t + TAU : t, strand: g[0].strand };
  };
  const capacity = (TAU * R.label) / LABEL_GAP;
  let labelled = ms;
  if (labelled.length > capacity * 0.92) labelled = ms.filter((m) => m.cls !== 7);
  if (labelled.length > capacity * 0.92) labelled = labelled.filter((m) => m.cls !== 8);
  const labels = spread(
    labelled.map((m) => ({ m, ...anchor(m) })),
    LABEL_GAP / R.label,
  );
  const leadG = zoomG.append("g").attr("class", "cm-leaders");
  leadG
    .selectAll("path")
    .data(labels)
    .join("path")
    .attr("data-gene", (d) => d.m.name)
    .attr("d", (d) => {
      const p0 = polar(R.plusOut + 1, d.t),
        p1 = polar(R.elbow, d.t),
        p2 = polar(R.label - 3, d.at);
      return `M${p0}L${p1}L${p2}`;
    });

  // Introns as thin lines, exons as blocks
  const geneG = zoomG.append("g").attr("class", "cm-genes");
  const geneSel = geneG
    .selectAll("g")
    .data(ms)
    .join("g")
    .attr("class", (m) => `cm-g c${m.cls}`)
    .attr("data-gene", (m) => m.name);
  geneSel
    .selectAll("path.intron")
    .data((m) => m.introns)
    .join("path")
    .attr("class", "intron")
    .attr("d", (t) => {
      const [r0, r1] = band(t.strand),
        r = (r0 + r1) / 2;
      return ring(r - 0.6, r + 0.6, ang(t.from), ang(t.to));
    });
  geneSel
    .selectAll("path.exon")
    .data((m) => m.exons)
    .join("path")
    .attr("class", "exon")
    .attr("d", (e) => {
      const [r0, r1] = band(e.strand);
      const [a, b] = span(e, r1);
      return ring(r0, r1, a, b);
    });

  zoomG
    .append("circle")
    .attr("class", "cm-backbone")
    .attr("r", R.backbone);

  const labelSel = zoomG
    .append("g")
    .attr("class", "cm-labels")
    .selectAll("text")
    .data(labels)
    .join("text")
    .attr("data-gene", (d) => d.m.name)
    .attr("transform", (d) => {
      const [x, y] = polar(R.label, d.at);
      const deg = (d.at * 180) / Math.PI;
      const left = ((d.at % TAU) + TAU) % TAU > Math.PI;
      return `translate(${x},${y}) rotate(${left ? deg + 90 : deg - 90})`;
    })
    .attr("text-anchor", (d) => (((d.at % TAU) + TAU) % TAU > Math.PI ? "end" : "start"))
    .text((d) => (d.m.name.length > 14 ? d.m.name.slice(0, 13) + "…" : d.m.name));

  // In the middle: what this is
  const centre = zoomG.append("g").attr("class", "cm-centre");
  const name = (species || "").replace(/_/g, " ");
  const nameLines =
    name.length > 20 ? [name.split(" ")[0], name.split(" ").slice(1).join(" ")] : [name];
  const lines = [
    ...nameLines.map((t) => ({ t, cls: "sp" })),
    { t: `${orgName} · ${contig.id}`, cls: "sub" },
    {
      t: `${d3.format(",")(len)} bp${gc?.mean != null ? ` · GC ${d3.format(".1%")(gc.mean)}` : ""}`,
      cls: "sub",
    },
  ];
  centre
    .selectAll("text")
    .data(lines)
    .join("text")
    .attr("class", (d) => d.cls)
    .attr("y", (d, i) => (i - (lines.length - 1) / 2) * 14)
    .text((d) => d.t);

  // A highlighted gene's predicted edits and frameshifts
  const sitesG = zoomG.append("g").attr("class", "cm-sites");

  // Hover targets wider than the marks
  const hitG = zoomG.append("g").attr("class", "cm-hits");
  hitG
    .selectAll("path")
    .data(ms.flatMap((m) => m.exons.map((e) => ({ m, e }))))
    .join("path")
    .attr("d", ({ e }) => {
      const [r0, r1] = band(e.strand);
      const [a, b] = span(e, r1, 7);
      return ring(r0 - 2, r1 + 2, a, b);
    });

  // Pan and zoom
  const zoom = d3
    .zoom()
    .scaleExtent([1, 16])
    .on("zoom", (e) => zoomG.attr("transform", e.transform));
  svg.call(zoom).on("dblclick.zoom", null);

  const exonAt = (m, pos) =>
    m.exons.find((e) => pos >= e.start - 1 && pos <= e.end) || m.exons[0];

  const repOf = (id) => structure.find((x) => x.id === id);

  return {
    models: ms,
    regions,
    structure,
    gc,
    contig,
    sequence: seqOk ? "ok" : record ? "mismatch" : "missing",
    // one repeat's copies, names and ribbons, with the others faded
    highlightRepeat(id) {
      svgEl.classList.toggle("cm-rdim", !!id);
      zoomG.selectAll("[data-rep]").classed("on", function () {
        return this.dataset.rep === id;
      });
    },
    reset: () => svg.transition().duration(350).call(zoom.transform, d3.zoomIdentity),
    zoomBy: (k) => svg.transition().duration(250).call(zoom.scaleBy, k),
    highlight(name) {
      svgEl.classList.toggle("cm-dim", !!name);
      zoomG
        .selectAll("[data-gene]")
        .classed("on", function () {
          return this.dataset.gene === name;
        });
      const own = name ? sites.filter((s) => s.name === name) : [];
      sitesG
        .selectAll("g")
        .data(own)
        .join((e) => {
          const g = e.append("g");
          g.append("path");
          return g;
        })
        .attr("class", (d) => `cm-site ${d.kind}`)
        .select("path")
        .attr("d", (d) => {
          const m = ms.find((x) => x.name === d.name && x.exons.some((e) => d.start >= e.start && d.start <= e.end));
          const e = m ? exonAt(m, d.start - 1) : null;
          const [r0, r1] = band(e?.strand ?? "+");
          const a = ang(d.start - 0.5);
          if (d.kind === "fs") {
            const [x1, y1] = polar(r0 - 2, a),
              [x2, y2] = polar(r1 + 2, a);
            return `M${x1},${y1}L${x2},${y2}`;
          }
          const [x, y] = polar((r0 + r1) / 2, a);
          return `M${x},${y}h0`;
        });
    },
    // What is under the pointer: a gene, a region, a GC window or a ribbon
    pick(event) {
      const t = event.target;
      const chord = t.closest?.(".cm-chord");
      if (chord) return { kind: "chord", ...d3.select(chord).datum() };
      const rib = t.closest?.(".cm-rib path");
      if (rib) {
        const d = d3.select(rib).datum();
        return { kind: "repeat", rep: repOf(d.a.id), s: d.a };
      }
      const arrow = t.closest?.(".cm-rep, .cm-rnames text");
      if (arrow) {
        const d = d3.select(arrow).datum();
        const s = d.s ?? d;
        return { kind: "repeat", rep: repOf(s.id), s };
      }
      const lab = t.closest?.(".cm-labels text");
      if (lab) return { kind: "gene", m: d3.select(lab).datum().m };
      const [x, y] = d3.pointer(event, zoomG.node());
      const r = Math.hypot(x, y);
      let a = Math.atan2(x, -y);
      if (a < 0) a += TAU;
      const pos = (a / TAU) * len;
      if (t.closest?.(".cm-hits path")) return { kind: "gene", ...d3.select(t).datum(), pos };
      if (r >= R.minusIn - 2 && r <= R.plusOut + 2) {
        const strand = r >= R.backbone ? "+" : "-";
        const m = ms.find((m) =>
          m.introns.some(
            (i) =>
              i.strand === strand &&
              [pos, pos + len].some((p) => p >= i.from && p <= i.to),
          ),
        );
        if (m) return { kind: "gene", m, pos, intron: true };
      }
      if (regions && r >= R.bandIn && r <= R.bandOut) {
        const s = regions.steps.find(
          (s) => s.kind && [pos, pos + len, pos - len].some((p) => p >= s.from && p < s.to),
        );
        if (s)
          return s.kind === "sc"
            ? { kind: "region", s, regions }
            : { kind: "repeat", rep: repOf(s.id), s };
      }
      if (gc?.mean != null && Math.abs(r - R.gc) <= R.gcMax + 2) {
        const w = gc.windows[Math.min(gc.windows.length - 1, Math.floor((a / TAU) * gc.windows.length))];
        return { kind: "gc", w, mean: gc.mean };
      }
      return null;
    },
  };
}

// --- export ---

const STYLE_PROPS = [
  "fill",
  "fill-opacity",
  "stroke",
  "stroke-width",
  "stroke-opacity",
  "stroke-dasharray",
  "stroke-linecap",
  "opacity",
  "font-family",
  "font-size",
  "font-style",
  "font-weight",
  "paint-order",
  "text-anchor",
  "dominant-baseline",
  "display",
];

// A copy of one drawn map with its styles written in (and without pan or
// zoom), so that it stands alone
function standalone(svgEl) {
  const clone = svgEl.cloneNode(true);
  const src = [...svgEl.querySelectorAll("*")],
    dst = [...clone.querySelectorAll("*")];
  const drop = [];
  // read settled styles, not a fade caught halfway
  svgEl.classList.add("cm-still");
  src.forEach((n, i) => {
    // hover targets are invisible, and only for the page
    if (n.closest(".cm-hits") || n.classList.contains("hit")) {
      drop.push(dst[i]);
      return;
    }
    const cs = getComputedStyle(n);
    const style = STYLE_PROPS.map((p) => `${p}:${cs.getPropertyValue(p)}`).join(";");
    dst[i].setAttribute("style", style);
    dst[i].removeAttribute("class");
  });
  svgEl.classList.remove("cm-still");
  drop.forEach((n) => n.remove());
  clone.removeAttribute("class");
  clone.removeAttribute("style");
  clone.removeAttribute("hidden");
  clone.querySelector("g")?.removeAttribute("transform");
  return clone;
}

// One self-contained SVG of one or more drawn maps (two to a row), with a
// title, a colour key and a source line
export function exportMap(svgEls, { title, key, source, background, ink, muted }) {
  const NS = "http://www.w3.org/2000/svg";
  const maps = [svgEls].flat();
  const M = 600,
    cols = maps.length > 1 ? 2 : 1,
    rows = Math.ceil(maps.length / cols),
    W = cols * M + 40;
  const el = (tag, attrs = {}, text) => {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    return n;
  };
  const out = el("svg", { xmlns: NS, width: W, "font-family": getComputedStyle(maps[0]).fontFamily, "font-size": 11 });
  out.append(el("rect", { width: "100%", height: "100%", fill: background }));
  out.append(el("text", { x: 16, y: 26, "font-size": 15, "font-weight": 600, "font-style": "italic", fill: ink }, title));
  maps.forEach((svgEl, i) => {
    const clone = standalone(svgEl);
    clone.setAttribute("x", 20 + (i % cols) * M);
    clone.setAttribute("y", 36 + Math.floor(i / cols) * M);
    clone.setAttribute("width", M);
    clone.setAttribute("height", M);
    out.append(clone);
  });
  let x = 16,
    y = 36 + rows * M + 18;
  for (const [label, colour] of key) {
    const w = 18 + label.length * 6.2;
    if (x + w > W - 16) {
      x = 16;
      y += 17;
    }
    out.append(el("rect", { x, y: y - 9, width: 11, height: 11, rx: 2, fill: colour }));
    out.append(el("text", { x: x + 16, y: y + 0.5, fill: ink }, label));
    x += w + 10;
  }
  y += 22;
  out.append(el("text", { x: 16, y, fill: muted, "font-size": 10 }, source));
  const H = y + 12;
  out.setAttribute("height", H);
  out.setAttribute("viewBox", `0 0 ${W} ${H}`);
  return { text: new XMLSerializer().serializeToString(out), width: W, height: H };
}
