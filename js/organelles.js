// organelles.js: the plant organelle genome atlas. The species index is built
// weekly from the database repo (scripts/build_organelle_index.py); graphs and
// annotation for a species are read from the repo itself when it is opened,
// pinned to the commit the index was built from.
import * as d3 from "https://cdn.jsdelivr.net/npm/d3@7.9.0/+esm";
import * as Plot from "https://cdn.jsdelivr.net/npm/@observablehq/plot@0.6.17/+esm";
import { addDownloads } from "./plot-download.js";
import { parseGFA, parseGFF, draw, CLASSES, classOf } from "./bandage.js";
import { contigsOf, parseFasta, drawMap, exportMap } from "./orgmap.js";

const $ = (id) => document.getElementById(id);
const esc = (s) =>
  String(s).replace(
    /[&<>"]/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c],
  );
const int = d3.format(",");
const kb = (v) =>
  v == null
    ? "–"
    : v >= 1e6
      ? d3.format(".2f")(v / 1e6) + " Mb"
      : d3.format(".1f")(v / 1e3) + " kb";
const pc = (v) => (v == null ? "–" : d3.format(".0%")(v));
const nameOf = (k) => k.replace(/_/g, " ");
const ORGS = { mito: "Mitochondrion", pltd: "Plastid" };
const DIR = { mito: "mito", pltd: "plastid" };
const STATUS = ["pass", "flag", "fail"];
const RANK = { pass: 0, flag: 1, fail: 2 };
const REASONS = {
  size_outlier: "unusual size for its genus",
  non_circular: "no circular path",
  elevated_cross_organelle_alignment:
    "some sequence shared with the other organelle",
  high_cross_organelle_alignment:
    "much sequence shared with the other organelle",
  dead_end_nodes: "dead ends in the graph",
  missing_gfa: "no assembly graph",
  core_gene_pct: "core genes missing",
  fragmented: "fragmented graph",
  no_resolved_ctg_fasta: "graph could not be resolved into contigs",
};
const reason = (r) => {
  const key = r.replace(/[(<>].*$/, "");
  const detail = (r.match(/\(([^)]*)\)/) || [])[1];
  return (
    (REASONS[key] ?? r.replace(/_/g, " ")) +
    (detail ? ` (${detail.replace(/n_fragment_subgraphs/, "subgraphs ")})` : "")
  );
};
const FILES = {
  gfa: ["Assembly graph", "GFA"],
  fasta: ["Resolved contigs", "FASTA"],
  gff: ["Annotation on contigs", "GFF3"],
  ugff: ["Annotation on graph segments", "GFF3"],
  bed: ["Oatk gene hits", "BED"],
  annot: ["Oatk annotation", "TXT"],
  png: ["Bandage plot", "PNG"],
};
// Genes that are trans-spliced across land plants; poa's other trans-splicing
// calls are unusual and may be an exon placed at the wrong locus
const USUAL_TRANS = { mito: ["nad1", "nad2", "nad5"], pltd: ["rps12"] };
const LINEAGES = {
  angiosperm: "Flowering plants",
  fern: "Ferns",
  horsetail: "Horsetails",
  lycophyte: "Lycophytes",
  liverwort: "Liverworts",
  moss: "Mosses",
};
const AA = {
  A: "Ala", C: "Cys", D: "Asp", E: "Glu", F: "Phe", G: "Gly", H: "His",
  I: "Ile", K: "Lys", L: "Leu", M: "Met", N: "Asn", P: "Pro", Q: "Gln",
  R: "Arg", S: "Ser", T: "Thr", V: "Val", W: "Trp", Y: "Tyr", "*": "stop",
};
const plural = (n, one, many = one + "s") => `${int(n)} ${n === 1 ? one : many}`;
const PICKS = [
  ["Acer_campestre", "A clean worked example, from graph to gene models"],
  ["Arabidopsis_thaliana", "Checked against the RefSeq reference"],
  ["Dactylorhiza_fuchsii", "A mitogenome in 14 circular chromosomes"],
  ["Azolla_filiculoides", "A repeat-rich fern mitogenome"],
];

// --- colour ---

const root = document.documentElement;
const dark = matchMedia("(prefers-color-scheme: dark)");
const isDark = () =>
  root.dataset.theme ? root.dataset.theme === "dark" : dark.matches;
const palette = () =>
  isDark()
    ? {
        status: ["#199e70", "#c98500", "#e66767"],
        org: ["#9085e9", "#199e70"],
        ramp: ["#2a4a6b", "#6da7ec", "#e8f1fb"],
      }
    : {
        status: ["#1baf7a", "#eda100", "#e34948"],
        org: ["#6250d6", "#1baf7a"],
        ramp: ["#dbe8f8", "#5d9be3", "#173f73"],
      };
const statusScale = () => ({
  type: "ordinal",
  domain: STATUS,
  range: palette().status,
});

// --- state ---

const state = {
  species: null,
  hidden: new Set(),
  sort: "name",
  dir: 1,
  rows: 15,
  colour: { mito: "genes", pltd: "genes" },
  // the assembly graph, or a circular map of each circular contig
  view: { mito: "graph", pltd: "graph" },
};
let index, all, raw;
const graphs = {};
const maps = {}; // per organelle: the circular map and what it was drawn from
const loads = {}; // per organelle: the graph (or null), once it has loaded
const mapLoads = {};
const pins = {}; // per organelle: the gene pinned from the list or the map

// --- overview ---

function renderOverview() {
  const rows = all.filter((d) => d.mito?.length && d.pltd?.length);
  const w1 = Math.max(260, $("plot1").clientWidth);
  const sel = rows.filter((d) => d.key === state.species);
  const plot1 = Plot.plot({
    width: w1,
    height: 380,
    marginLeft: 56,
    marginBottom: 40,
    grid: true,
    x: {
      type: "log",
      label: "Plastid genome →",
      tickFormat: (d) => kb(d),
      ticks: 4,
    },
    y: {
      type: "log",
      label: "↑ Mitochondrial genome",
      tickFormat: (d) => kb(d),
    },
    color: { ...statusScale(), label: "Mitochondrial QC" },
    marks: [
      Plot.dot(rows, {
        x: (d) => d.pltd.length,
        y: (d) => d.mito.length,
        fill: (d) => d.mito.status,
        r: 2.8,
        fillOpacity: 0.85,
        stroke: "var(--plot-background)",
        strokeWidth: 0.5,
        channels: {
          Species: (d) => nameOf(d.key),
          Mitochondrion: (d) => kb(d.mito.length),
          Plastid: (d) => kb(d.pltd.length),
        },
        tip: { format: { x: false, y: false, fill: true } },
      }),
      Plot.dot(sel, {
        x: (d) => d.pltd.length,
        y: (d) => d.mito.length,
        r: 8,
        stroke: "currentColor",
        strokeWidth: 2,
      }),
      Plot.text(sel, {
        x: (d) => d.pltd.length,
        y: (d) => d.mito.length,
        text: (d) => nameOf(d.key),
        dy: -14,
        fontStyle: "italic",
        fontWeight: 600,
        fill: "currentColor",
        stroke: "var(--plot-background)",
        strokeWidth: 3,
      }),
    ],
  });
  plot1.addEventListener("click", () => plot1.value && open(plot1.value.key));
  $("plot1").replaceChildren(plot1);

  const BINS = ["1", "2–3", "4–7", "8–15", "16–31", "32–63", "64+"];
  const bin = (n) => BINS[Math.min(6, Math.floor(Math.log2(n)))];
  const counts = Object.keys(ORGS).flatMap((o) =>
    d3
      .rollups(
        all.filter((d) => d[o]?.nodes),
        (v) => v.length,
        (d) => bin(d[o].nodes),
      )
      .map(([b, n]) => ({ org: ORGS[o], bin: b, n })),
  );
  const w2 = Math.max(260, $("plot2").clientWidth);
  $("plot2").replaceChildren(
    Plot.plot({
      width: w2,
      height: 380,
      marginLeft: 44,
      marginBottom: 40,
      fx: {
        domain: BINS,
        label: "Segments in the assembly graph →",
        padding: 0.12,
      },
      x: { axis: null, domain: Object.values(ORGS) },
      y: { label: "↑ Species", grid: true },
      color: {
        domain: Object.values(ORGS),
        range: palette().org,
        legend: true,
      },
      marks: [
        Plot.barY(counts, {
          fx: "bin",
          x: "org",
          y: "n",
          fill: "org",
          tip: { format: { fx: true, x: false, fill: true } },
        }),
        Plot.ruleY([0]),
      ],
    }),
  );

  renderEditing();

  const mito = all.filter((d) => d.mito?.nodes),
    pl = all.filter((d) => d.pltd?.nodes);
  const medNodes = (rs, o) => d3.median(rs, (d) => d[o].nodes);
  const ratio = d3.median(rows, (d) => d.mito.length / d.pltd.length);
  $("note1").innerHTML =
    `Plastid genomes are remarkably uniform, a median ${kb(d3.median(pl, (d) => d.pltd.length))} assembled as a graph of ${medNodes(pl, "pltd")} segments. Mitochondrial genomes are typically ${d3.format(".1f")(ratio)} times larger and far more varied, from ${kb(d3.min(mito, (d) => d.mito.length))} to ${kb(d3.max(mito, (d) => d.mito.length))}, with a median of ${medNodes(mito, "mito")} segments as repeats tangle the graph. Click any point to open that species.`;
}

// Predicted RNA edit sites per genome, by the editing profile poa used
function renderEditing() {
  for (const [o, id] of [
    ["mito", "plot3"],
    ["pltd", "plot4"],
  ]) {
    const rows = all.filter((d) => d[o]?.annot && d.lineage);
    const lins = Object.keys(LINEAGES).filter((l) =>
      rows.some((d) => d.lineage === l),
    );
    const n = d3.rollup(rows, (v) => v.length, (d) => d.lineage);
    const lab = (l) => `${LINEAGES[l]} (${int(n.get(l))})`;
    const edits = (d) => d[o].annot.edits ?? 0;
    const sel = rows.filter((d) => d.key === state.species);
    const colour = palette().org[o === "mito" ? 0 : 1];
    const med = d3
      .rollups(rows, (v) => d3.median(v, edits), (d) => d.lineage)
      .map(([lineage, m]) => ({ lineage, m }));
    const plot = Plot.plot({
      width: Math.max(260, $(id).clientWidth),
      height: 46 + lins.length * 34,
      marginLeft: 136,
      marginBottom: 40,
      x: { label: "Predicted RNA edit sites →", grid: true, nice: true },
      y: { domain: lins, label: null, tickFormat: lab, padding: 0.25 },
      marks: [
        Plot.tickX(rows, {
          x: edits,
          y: "lineage",
          stroke: colour,
          strokeOpacity: 0.35,
          channels: {
            Species: (d) => nameOf(d.key),
            "Edit sites": edits,
            "in genes": (d) => d[o].annot.editedGenes ?? 0,
          },
          tip: { format: { x: false, y: false } },
        }),
        Plot.dot(med, {
          x: "m",
          y: "lineage",
          r: 4.5,
          fill: "var(--plot-background)",
          stroke: "currentColor",
          strokeWidth: 2,
        }),
        Plot.tickX(sel, {
          x: edits,
          y: "lineage",
          stroke: "currentColor",
          strokeWidth: 2.5,
        }),
        Plot.text(sel, {
          x: edits,
          y: "lineage",
          text: (d) => nameOf(d.key),
          dy: -15,
          fontStyle: "italic",
          fontWeight: 600,
          fill: "currentColor",
          stroke: "var(--plot-background)",
          strokeWidth: 3,
        }),
      ],
    });
    plot.addEventListener("click", () => plot.value && open(plot.value.key));
    $(id).replaceChildren(plot);
  }
  const ang = all.filter((d) => d.lineage === "angiosperm");
  const medOf = (rs, o) =>
    d3.median(
      rs.filter((d) => d[o]?.annot),
      (d) => d[o].annot.edits ?? 0,
    );
  const fern = all.filter((d) =>
    ["fern", "horsetail", "lycophyte"].includes(d.lineage),
  );
  const moss = all.filter((d) => d.lineage === "moss");
  $("note2").innerHTML =
    `Plant organelles rewrite their own transcripts: before translation, many cytidines are edited to uridine (C→U), changing the amino acid they code for or creating start and stop codons. poa predicts the sites from the genome alone, aligning each gene to a protein profile and allowing a C to be read as a U where that fits the profile better, with a profile chosen for each species' lineage. A typical flowering-plant mitogenome carries ${int(medOf(ang, "mito"))} predicted sites and its plastome ${int(medOf(ang, "pltd"))}. Ferns, horsetails and lycophytes edit far more (a median of ${int(medOf(fern, "mito"))} sites in their mitogenomes) and some also edit U→C, while mosses barely edit at all (${int(medOf(moss, "mito"))}). Each tick is a species, each ring the median; click a tick to open it. These are predictions, not sites seen in RNA.`;
}

function renderTiles() {
  const share = (o) =>
    d3.mean(
      all.filter((d) => d[o]?.status),
      (d) => (d[o].status === "pass" ? 1 : 0),
    );
  const big = d3.greatest(all, (d) => d.mito?.length ?? 0);
  $("tiles").innerHTML = [
    [int(all.length), "species"],
    [
      int(
        all.filter((d) => d.mito?.files?.includes("gfa")).length +
          all.filter((d) => d.pltd?.files?.includes("gfa")).length,
      ),
      "assembly graphs",
    ],
    [pc(share("mito")), "of mitogenomes pass QC"],
    [pc(share("pltd")), "of plastomes pass QC"],
    [kb(d3.median(all, (d) => d.mito?.length)), "median mitogenome"],
    [kb(big.mito.length), `largest: <i>${esc(nameOf(big.key))}</i>`],
    [
      int(
        d3.sum(all, (d) => (d.mito?.annot?.edits ?? 0) + (d.pltd?.annot?.edits ?? 0)),
      ),
      "predicted RNA edit sites",
    ],
  ]
    .map(([a, b]) => `<div class="gs-tile"><b>${a}</b><span>${b}</span></div>`)
    .join("");
}

// --- table ---

const COLS = [
  ["name", "Species", (d) => `<i>${esc(nameOf(d.key))}</i>`, "l"],
  ["mlen", "Mitochondrion", (d) => kb(d.mito?.length)],
  ["mseg", "Segments", (d) => d.mito?.nodes ?? "–"],
  ["mqc", "QC", (d) => badge(d.mito?.status), "l"],
  ["medit", "Mito edits", (d) => (d.mito?.annot ? int(d.mito.annot.edits ?? 0) : "–")],
  ["plen", "Plastid", (d) => kb(d.pltd?.length)],
  ["pseg", "Segments", (d) => d.pltd?.nodes ?? "–"],
  ["pqc", "QC", (d) => badge(d.pltd?.status), "l"],
];
const SORT = {
  name: (d) => d.key,
  mlen: (d) => d.mito?.length,
  mseg: (d) => d.mito?.nodes,
  mqc: (d) => RANK[d.mito?.status],
  medit: (d) => (d.mito?.annot ? (d.mito.annot.edits ?? 0) : undefined),
  plen: (d) => d.pltd?.length,
  pseg: (d) => d.pltd?.nodes,
  pqc: (d) => RANK[d.pltd?.status],
};
const badge = (s) => (s ? `<span class="og-badge ${s}">${s}</span>` : "–");

function renderTable() {
  const shown = all.filter((d) =>
    [d.mito?.status, d.pltd?.status].some((s) => s && !state.hidden.has(s)),
  );
  const key = SORT[state.sort];
  const rows = shown.slice().sort((a, b) => {
    const x = key(a),
      y = key(b);
    if (x == null) return y == null ? 0 : 1;
    if (y == null) return -1;
    return state.dir * d3.ascending(x, y);
  });
  $("thead").innerHTML =
    "<tr>" +
    COLS.map(
      ([k, label, , cls]) =>
        `<th class="${cls ?? ""}" aria-sort="${state.sort === k ? (state.dir > 0 ? "ascending" : "descending") : "none"}"><button type="button" data-k="${k}">${label}${state.sort === k ? (state.dir > 0 ? " ↑" : " ↓") : ""}</button></th>`,
    ).join("") +
    "</tr>";
  $("tbody").innerHTML = rows
    .slice(0, state.rows)
    .map(
      (d) =>
        `<tr data-s="${esc(d.key)}"${d.key === state.species ? ' class="on"' : ""}>` +
        COLS.map(
          ([, , f, cls]) => `<td class="${cls ?? ""}">${f(d)}</td>`,
        ).join("") +
        "</tr>",
    )
    .join("");
  $("more").hidden = rows.length <= 15;
  $("more").textContent =
    state.rows < rows.length ? `Show all ${int(rows.length)}` : "Show fewer";
}

// --- species view ---

const rawUrl = (path) =>
  `https://raw.githubusercontent.com/${index.repo}/${index.commit}/${path}`;
function filePath(key, org, kind) {
  const e = index.species[key][org],
    pre = `data/${DIR[org]}/${key}/${e.prefix ?? key}`;
  return {
    gfa: `${pre}.${org}.gfa`,
    fasta: `${pre}.${org}.ctg.fasta`,
    bed: `${pre}.${org}.bed`,
    annot: `${pre}.annot_${org}.txt`,
    gff: `analysis/gff_export/results/${key}.${org}.gff`,
    ugff: `analysis/gff_export/results/unitig/${key}.${org}.unitig.gff`,
    png: `analysis/topology_plots/results/plots/${org}/${key}.genes.png`,
  }[kind];
}

function open(key, scroll = true) {
  if (!index.species[key]) return;
  state.species = key;
  if (location.hash.slice(1) !== key) history.replaceState(null, "", "#" + key);
  renderSpecies();
  renderOverview();
  renderTable();
  if (scroll)
    $("species").scrollIntoView({ behavior: "smooth", block: "start" });
}

function renderSpecies() {
  const key = state.species,
    sp = index.species[key];
  for (const o of [graphs, maps, loads, mapLoads, pins])
    Object.keys(o).forEach((k) => delete o[k]);
  const genus = key.split("_")[0];
  const congeners = all
    .filter((d) => d.key !== key && d.key.split("_")[0] === genus)
    .map((d) => d.key);
  $("species").innerHTML = `
    <header class="og-head">
      <p class="eyebrow">Species</p>
      <h2><i>${esc(nameOf(key))}</i></h2>
      <p class="og-sub">${
        congeners.length
          ? `Also in <i>${esc(genus)}</i>: ${congeners
              .slice(0, 6)
              .map((k) => `<a href="#${esc(k)}"><i>${esc(nameOf(k))}</i></a>`)
              .join(
                ", ",
              )}${congeners.length > 6 ? ` and ${congeners.length - 6} more` : ""}`
          : "The only species of its genus in the atlas"
      }</p>
    </header>
    <div class="og-pair">${Object.keys(ORGS)
      .map((o) => organelleCard(key, o, sp[o]))
      .join("")}</div>`;
  for (const o of Object.keys(ORGS)) {
    loads[o] = sp[o]?.files?.includes("gfa")
      ? loadGraph(key, o)
      : Promise.resolve(null);
    if (state.view[o] === "map" && canMap(sp[o])) setView(o, "map");
  }
}

const canMap = (e) => !!e?.files?.includes("gff");

function organelleCard(key, org, e) {
  if (!e)
    return `<section class="gs-card og-card"><h3>${ORGS[org]}</h3><p class="gs-status">Not in the database.</p></section>`;
  const row = (k, v) =>
    v == null || v === "–" ? "" : `<dt>${k}</dt><dd>${v}</dd>`;
  const files = (e.files || [])
    .map(
      (k) =>
        `<button type="button" class="og-file" data-path="${esc(filePath(key, org, k))}" title="${esc(filePath(key, org, k))}"><b>${FILES[k][1]}</b>${FILES[k][0]}</button>`,
    )
    .join("");
  return `<section class="gs-card og-card" data-org="${org}">
    <div class="og-cardhead"><h3>${ORGS[org]}</h3>${badge(e.status)}<span class="og-size">${kb(e.length)}</span></div>
    ${e.reasons ? `<p class="og-reasons">Flagged for ${e.reasons.map(reason).join("; ")}.</p>` : ""}
    <div class="og-graph" id="g-${org}">
      ${e.files?.includes("gfa") ? `<svg class="og-gsvg" role="img" aria-label="${ORGS[org]} assembly graph"></svg><p class="og-loading og-gload">Drawing the assembly graph…</p>` : `<p class="og-loading og-gload">No assembly graph for this genome.</p>`}
      ${canMap(e) ? `<svg class="cm-svg" role="img" aria-label="${ORGS[org]} circular map" hidden></svg><p class="og-loading og-mload" hidden>Drawing the circular map…</p>` : ""}
      <div class="og-tools">
        <span class="og-toggle og-colour" role="group" aria-label="Colour by"><button type="button" data-mode="genes" aria-pressed="${state.colour[org] === "genes"}">Genes</button><button type="button" data-mode="random" aria-pressed="${state.colour[org] === "random"}">Random</button><button type="button" data-mode="depth" aria-pressed="${state.colour[org] === "depth"}">Depth</button></span>
        ${canMap(e) ? `<span class="og-toggle og-save" role="group" aria-label="Save the map" hidden><button type="button" data-save="svg" title="Save the map as SVG">SVG</button><button type="button" data-save="png" title="Save the map as PNG">PNG</button></span>` : ""}
        <button type="button" data-act="in" aria-label="Zoom in">+</button><button type="button" data-act="out" aria-label="Zoom out">−</button><button type="button" data-act="reset" aria-label="Reset view">↺</button>
      </div>
      ${canMap(e) ? `<div class="og-tools og-viewtools"><span class="og-toggle" role="group" aria-label="View"><button type="button" data-view="graph" aria-pressed="true">Graph</button><button type="button" data-view="map" aria-pressed="false" title="A circular map of each circular contig">Map</button></span><select class="og-contig" aria-label="Contig to map" hidden></select></div>` : ""}
      <div class="og-tip" hidden></div>
    </div>
    <div class="og-legend" id="l-${org}"></div>
    ${canMap(e) ? `<div class="og-repeats" id="rp-${org}" hidden></div>` : ""}
    <dl class="og-meta">
      ${row("Graph", e.nodes != null ? `${int(e.nodes)} segments, ${int(e.edges)} links` : null)}
      ${row("Resolved into", e.contigs != null ? `${int(e.contigs)} contig${e.contigs === 1 ? "" : "s"}${e.circular ? ", circular" : e.circular === false ? ", not circular" : ""}` : null)}
      ${row("Subgraphs", e.subgraphs)}${row("Dead ends", e.deadEnds)}
      ${row("GC content", e.gc != null ? d3.format(".1%")(e.gc) : null)}${row("Mean depth", e.depth != null ? d3.format(",.0f")(e.depth) + "×" : null)}
      ${row("Core genes found", pc(e.coreGenes))}${row("Shared with the other organelle", pc(e.crossOrganelle))}
      ${annotRows(org, e.annot, index.species[key].lineage, row)}
    </dl>
    <div class="og-genes" id="genes-${org}"></div>
    <div class="og-gd" id="gd-${org}" hidden></div>
    ${files ? `<div class="og-files"><h4>Download</h4><div class="og-filegrid">${files}${canMap(e) ? `<button type="button" class="og-file og-mapfile" data-mapsvg="${org}" title="Every circular contig, drawn as a map with its genes, repeats and GC, in one SVG"><b>SVG</b><span>Circular map${e.contigs > 1 ? "s" : ""}</span></button>` : ""}</div><button type="button" class="og-copy" data-org="${org}">Copy curl commands for all files</button></div>` : ""}
  </section>`;
}

function annotRows(org, a, lineage, row) {
  if (!a) return "";
  const unusual = (a.transGenes || []).filter(
    (g) => !USUAL_TRANS[org].includes(g),
  );
  const trans = (a.transGenes || [])
    .map((g) => `<i>${esc(g)}</i>${unusual.includes(g) ? "*" : ""}`)
    .join(", ");
  return (
    row(
      "Genes",
      `${int(a.genes)}${a.spliced ? `, ${int(a.spliced)} spliced` : ""}`,
    ) +
    row(
      "Trans-spliced",
      trans
        ? trans +
            (unusual.length
              ? `<br><small>* not usually trans-spliced: check where its exons were placed</small>`
              : "")
        : null,
    ) +
    row(
      "RNA editing",
      `${a.edits ? `${plural(a.edits, "predicted site")} in ${plural(a.editedGenes, "gene")}${a.uc ? `, ${int(a.uc)} of them U→C` : ""}` : "no sites predicted"}${lineage ? `<br><small>with the ${esc(lineage)} profile</small>` : ""}`,
    ) +
    row(
      "Frameshifts",
      a.frameshifts
        ? `${plural(a.frameshifts, "site")} in ${plural(a.fsGenes, "gene")}`
        : null,
    ) +
    row(
      "Internal stops",
      a.internalStops
        ? `${plural(a.internalStops, "gene")} still read through a stop, after editing: a pseudogene, or an edit missed`
        : null,
    )
  );
}

async function loadGraph(key, org) {
  const box = $(`g-${org}`);
  const e = index.species[key][org];
  try {
    const want = [
      fetch(rawUrl(filePath(key, org, "gfa"))).then((r) =>
        r.ok ? r.text() : Promise.reject(r.status),
      ),
    ];
    if (e.files.includes("ugff"))
      want.push(
        fetch(rawUrl(filePath(key, org, "ugff")))
          .then((r) => (r.ok ? r.text() : ""))
          .catch(() => ""),
      );
    const [gfa, gff = ""] = await Promise.all(want);
    if (state.species !== key) return null;
    const graph = parseGFA(gfa);
    const annot = gff ? parseGFF(gff) : { parts: [], genes: [] };
    // Let the loading message paint before the layout runs
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    if (state.species !== key) return null;
    const svg = box.querySelector(".og-gsvg");
    const h = draw(svg, graph, annot, { seed: key + org });
    box.querySelector(".og-gload")?.remove();
    graphs[org] = { h, graph, annot };
    if (state.view[org] !== "map") recolour(org);
    renderGenes(org, annot);
    wireGraph(org);
    return graph;
  } catch (err) {
    const msg = box.querySelector(".og-gload");
    if (msg) msg.textContent = "The assembly graph could not be loaded just now.";
    console.error(err);
    return null;
  }
}

// --- circular map ---

// Show the graph or the circular map in an organelle's box
function setView(org, view) {
  const box = $(`g-${org}`);
  if (!box) return;
  const map = view === "map";
  box.classList.toggle("is-map", map);
  const hide = (sel, h) => box.querySelector(sel)?.toggleAttribute("hidden", h);
  hide(".og-gsvg", map);
  hide(".og-gload", map);
  hide(".cm-svg", !map);
  hide(".og-mload", !map);
  hide(".og-colour", map);
  hide(".og-save", !map || !maps[org]?.h);
  hide(".og-contig", !map || !(maps[org]?.contigs.length > 1));
  hide(".og-tip", true);
  $(`rp-${org}`)?.toggleAttribute("hidden", !map || !maps[org]?.h?.structure.length);
  box
    .querySelectorAll("[data-view]")
    .forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.view === view)));
  if (map) {
    if (maps[org]?.h) mapLegend(org);
    else $(`l-${org}`).innerHTML = "";
    if (!mapLoads[org]) mapLoads[org] = loadMap(state.species, org);
  } else if (graphs[org]) recolour(org);
  else $(`l-${org}`).innerHTML = "";
}

async function loadMap(key, org) {
  const box = $(`g-${org}`);
  const msg = box.querySelector(".og-mload");
  const e = index.species[key][org];
  const get = (kind) =>
    fetch(rawUrl(filePath(key, org, kind))).then((r) =>
      r.ok ? r.text() : Promise.reject(r.status),
    );
  try {
    // the sequence gives GC and, with the graph's overlaps, the repeats
    const [gff, fasta, graph] = await Promise.all([
      get("gff"),
      e.files.includes("fasta") ? get("fasta").catch(() => "") : "",
      loads[org] ?? null,
    ]);
    if (state.species !== key) return;
    const every = contigsOf(gff);
    const contigs = every.filter((c) => c.circular);
    if (!contigs.length) {
      msg.textContent = `No circular contig in this assembly (${plural(every.length, "linear contig")}), so no circular map.`;
      return;
    }
    const records = parseFasta(fasta);
    // each circular contig's graph segments, where its FASTA is this contig
    const paths = new Map();
    for (const c of contigs) {
      const r = records.get(c.id);
      if (r?.seq.length === c.len && r.tags.path)
        paths.set(c.id, new Set(r.tags.path.split(",").map((t) => t.slice(0, -1))));
    }
    maps[org] = {
      annot: parseGFF(gff),
      records,
      paths,
      graph,
      contigs,
      linear: every.length - contigs.length,
      contig: contigs[0].id,
    };
    const sel = box.querySelector(".og-contig");
    sel.innerHTML = contigs
      .map((c) => `<option value="${esc(c.id)}">${esc(c.id)} · ${kb(c.len)}</option>`)
      .join("");
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));
    if (state.species !== key) return;
    drawContig(org);
    msg.remove();
    wireMap(org);
    if (state.view[org] === "map") setView(org, "map");
  } catch (err) {
    msg.textContent = "The circular map could not be loaded just now.";
    console.error(err);
  }
}

// What drawMap needs for one contig, including the graph segments it shares
// with the organelle's other circular contigs
function mapInfo(org, contig) {
  const m = maps[org];
  const shared = new Map(),
    mine = m.paths.get(contig.id);
  for (const [other, segs] of m.paths) {
    if (other === contig.id || !mine) continue;
    for (const s of mine)
      if (segs.has(s)) {
        if (!shared.has(s)) shared.set(s, []);
        shared.get(s).push({ id: other, len: m.contigs.find((c) => c.id === other).len });
      }
  }
  return {
    contig,
    annot: m.annot,
    record: m.records.get(contig.id),
    graph: m.graph,
    shared,
    org,
    species: state.species,
    orgName: ORGS[org],
  };
}

function drawContig(org) {
  const m = maps[org];
  const contig = m.contigs.find((c) => c.id === m.contig);
  m.h = drawMap($(`g-${org}`).querySelector(".cm-svg"), mapInfo(org, contig));
  m.h.highlight(pins[org] ?? null);
  renderRepeats(org);
  if (state.view[org] === "map") mapLegend(org);
}

// What recombination across a repeat would give, in words
function outcome(rep, regions) {
  const sc = regions?.sc;
  const parts = rep.pairs.slice(0, 3).map((p) =>
    p.direct
      ? `two circles of ${kb(p.sizes[0])} and ${kb(p.sizes[1])}`
      : rep.ir && sc
        ? `the SSC (${kb(sc.ssc.to - sc.ssc.from)}) inverted relative to the LSC (${kb(sc.lsc.to - sc.lsc.from)})`
        : `an isomer with the ${kb(p.sizes[0])} between the copies inverted`,
  );
  if (rep.pairs.length > 3) parts.push(`and ${rep.pairs.length - 3} more pairs`);
  for (const f of rep.fuse)
    parts.push(`with ${esc(f.contig)}, one circle of ${kb(f.size)}`);
  return parts.join("; ");
}

// The repeats as a table: their copies, orientation and what recombination
// across each would make
function renderRepeats(org) {
  const box = $(`rp-${org}`),
    h = maps[org]?.h;
  if (!box) return;
  const reps = h?.structure || [];
  box.toggleAttribute("hidden", !reps.length || state.view[org] !== "map");
  if (!reps.length) {
    box.innerHTML = "";
    return;
  }
  const quad = h.regions?.quadripartite;
  const orient = (r) => {
    const os = new Set(r.copies.map((s) => s.o));
    if (r.copies.length < 2) return "";
    if (os.size === 1) return "direct";
    return r.copies.length > 2 ? "both orientations" : "inverted";
  };
  box.innerHTML = `<h4>${quad ? "Inverted repeat" : `${plural(reps.length, "repeat")} in the assembly path`}</h4>
    <p class="og-ghint">${
      quad
        ? "Recombination between the two copies of the inverted repeat flips the SSC relative to the LSC; plastids carry both orientations."
        : "Graph segments the contig passes through more than once, where the genome can recombine. Across direct copies (arrows pointing the same way, ribbon crossed) recombination splits the circle in two; across inverted copies (arrows pointing opposite ways) it inverts the sequence between them. Large repeats in plant mitochondria recombine often, so these forms can sit alongside the circle drawn here."
    } Point at a row to find it on the map.</p>
    <div class="og-rwrap"><table class="og-rtable">
      <thead><tr><th>Repeat</th><th>Length</th><th>Copies</th><th>Recombination across it would give</th></tr></thead>
      <tbody>${reps
        .map(
          (r) =>
            `<tr data-rep="${esc(r.id)}"><td><b>${esc(r.name)}</b> <small>${esc(r.id)}</small></td><td>${kb(r.len)}</td><td>${r.copies.length}${orient(r) ? `, ${orient(r)}` : ""}${r.fuse.length ? `${r.copies.length ? ", " : ""}also in ${r.fuse.map((f) => esc(f.contig)).join(", ")}` : ""}</td><td>${outcome(r, h.regions) || "–"}</td></tr>`,
        )
        .join("")}</tbody>
    </table></div>`;
}

function markRepeat(org, id) {
  maps[org]?.h?.highlightRepeat(id);
  $(`rp-${org}`)
    ?.querySelectorAll("tr[data-rep]")
    .forEach((tr) => tr.classList.toggle("on", tr.dataset.rep === id));
}

function mapLegend(org) {
  const m = maps[org],
    h = m?.h;
  if (!h) return;
  const present = new Set(h.models.map((x) => x.cls));
  const notes = [
    "Forward-strand genes outside the circle, reverse-strand inside",
    h.regions?.quadripartite
      ? "the grey band marks the inverted repeats (IRa, IRb, arrows pointing opposite ways) between the single-copy regions (LSC, SSC), joined by a ribbon"
      : h.regions?.copies.length
        ? `black arrows mark ${plural(h.regions.copies.length, "repeat")} (R1 the longest) in their orientation, with ribbons joining the copies, crossed where they run the same way (direct)`
        : null,
    h.models.some((x) => x.chords.length) ? "chords join trans-spliced exons" : null,
    h.gc
      ? "the inner ring is GC content, against the contig's mean (dashed)"
      : h.sequence === "mismatch"
        ? "GC and repeats are not shown, as the contig FASTA does not match this annotation"
        : "GC and repeats are not shown, as there is no contig FASTA",
    h.gc && !h.regions
      ? "repeats are not shown, as the contig's path through the graph is not recorded"
      : null,
    m.linear ? `${plural(m.linear, "linear contig")} not drawn` : null,
  ].filter(Boolean);
  $(`l-${org}`).innerHTML =
    CLASSES.map(([label], i) =>
      present.has(i) ? `<span><i class="og-sw c${i}"></i>${label}</span>` : "",
    ).join("") + `<span class="og-mapnote">${notes.join("; ")}.</span>`;
}

function mapTip(org, hit) {
  const len = maps[org].h.contig.len;
  const at = (p) => int((((Math.round(p) % len) + len) % len) + 1);
  if (hit.kind === "gene" || hit.kind === "chord") {
    const m = hit.m;
    const g = graphs[org]?.annot.genes.find((x) => x.name === m.name);
    const strands = new Set(m.exons.map((e) => e.strand));
    const lo = d3.min(m.exons, (e) => e.start),
      hi = d3.max(m.exons, (e) => e.end);
    const head = `<b><i>${esc(m.name)}</i></b>${m.copies > 1 ? ` · copy ${m.copy} of ${m.copies}` : ""}`;
    if (hit.kind === "chord")
      return `${head} · trans-spliced<br>exon ${hit.a.exon || "?"} (${int(hit.a.start)}–${int(hit.a.end)}) joins exon ${hit.b.exon || "?"} (${int(hit.b.start)}–${int(hit.b.end)})`;
    const notes = g ? geneNotes(org, g).filter((n) => !/copies$/.test(n)) : [];
    return `${head}<br>${m.exons.length > 1 && m.chords.length ? `exons from ${int(lo)} to ${int(hi)}` : `${int(lo)}–${int(hi)}`} · ${strands.size > 1 ? "both strands" : strands.has("-") ? "reverse strand" : "forward strand"}${m.exons.length > 1 ? ` · ${m.exons.length} exons${m.approx ? " (exon ends not given)" : ""}` : ""}${notes.length ? `<br><span>${esc(notes.join(" · "))}</span>` : ""}`;
  }
  if (hit.kind === "repeat" && hit.rep) {
    const { rep, s } = hit;
    const os = new Set(rep.copies.map((c) => c.o));
    const k = rep.copies.indexOf(s) + 1;
    return `<b>${esc(rep.ir ? `${s.label}: inverted repeat` : `Repeat ${rep.name}`)}</b> · ${kb(rep.len)}<br>${
      rep.copies.length > 1
        ? `copy ${k} of ${rep.copies.length}, ${os.size === 1 ? "direct" : rep.copies.length > 2 ? "both orientations" : "inverted"} · ${at(s.from)}–${at(s.to - 1)}`
        : `${at(s.from)}–${at(s.to - 1)}`
    }<br><span>Recombination would give ${outcome(rep, maps[org].h.regions)}</span>`;
  }
  if (hit.kind === "region") {
    const s = hit.s;
    const n = hit.regions.steps.filter((x) => x.id === s.id).length;
    return `<b>${s.label ? `${s.label}: ` : ""}${esc(s.title)}</b><br>${at(s.from)}–${at(s.to - 1)} · ${kb(s.to - s.from)}<br><span>graph segment ${esc(s.id)}${s.o}${n > 1 ? `, one of ${n} copies` : ""}</span>`;
  }
  if (hit.kind === "gc")
    return `GC ${d3.format(".1%")(hit.w.gc ?? hit.mean)} in ${int(hit.w.a + 1)}–${int(hit.w.b)}<br><span>contig mean ${d3.format(".1%")(hit.mean)}</span>`;
  return null;
}

function wireMap(org) {
  const box = $(`g-${org}`);
  const svg = box.querySelector(".cm-svg"),
    tip = box.querySelector(".og-tip");
  if (svg.dataset.wired) return;
  svg.dataset.wired = "1";
  let rep = null;
  const setRep = (id) => {
    if (id !== rep) markRepeat(org, (rep = id));
  };
  svg.addEventListener("pointermove", (e) => {
    const hit = maps[org]?.h?.pick(e);
    setRep(hit?.kind === "repeat" ? hit.rep?.id ?? null : null);
    const html = hit && mapTip(org, hit);
    if (!html) {
      tip.hidden = true;
      return;
    }
    tip.innerHTML = html;
    const r = box.getBoundingClientRect();
    tip.style.left = Math.max(4, Math.min(r.width - 224, e.clientX - r.left + 12)) + "px";
    tip.style.top = e.clientY - r.top + 12 + "px";
    tip.hidden = false;
  });
  svg.addEventListener("pointerleave", () => {
    tip.hidden = true;
    setRep(null);
  });
  // the table's rows find their repeat on the map
  const table = $(`rp-${org}`);
  table.addEventListener("mouseover", (e) =>
    setRep(e.target.closest("tr[data-rep]")?.dataset.rep ?? null),
  );
  table.addEventListener("mouseleave", () => setRep(null));
  // click a gene on the map to pin it, as in the list
  svg.addEventListener("click", (e) => {
    const hit = maps[org]?.h?.pick(e);
    if (hit?.m) togglePin(org, hit.m.name);
  });
}

function saveBlob(blob, name) {
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(blob),
    download: name,
  });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// One SVG of the given drawn maps, with the colour key for their genes
function mapFile(org, svgs, models) {
  const box = $(`g-${org}`);
  const css = getComputedStyle(svgs[0]);
  const present = [...new Set(models.map((x) => x.cls))].sort((a, b) => a - b);
  return exportMap(svgs, {
    title: `${nameOf(state.species)}, ${ORGS[org].toLowerCase()}`,
    key: present.map((i) => [CLASSES[i][0], css.getPropertyValue(`--c${i}`).trim()]),
    source: `${location.host}/organelles.html#${state.species} · data: ${index.repo} at ${index.commit.slice(0, 7)}`,
    background: getComputedStyle(box).backgroundColor,
    ink: css.color,
    muted: css.getPropertyValue("--ink-3").trim(),
  });
}

// The Download card: every circular contig of the organelle in one SVG,
// drawn afresh off screen (so whatever is pinned or zoomed is left alone)
async function downloadMaps(org, button) {
  const key = state.species;
  const label = button.querySelector("span");
  const was = label.textContent;
  label.textContent = "Drawing…";
  try {
    if (!mapLoads[org]) mapLoads[org] = loadMap(key, org);
    await mapLoads[org];
    const m = maps[org];
    if (state.species !== key) return;
    if (!m) {
      label.textContent = "No circular contig";
      return;
    }
    const box = $(`g-${org}`);
    const NS = "http://www.w3.org/2000/svg";
    const drawn = m.contigs.map((c) => {
      const svg = document.createElementNS(NS, "svg");
      svg.setAttribute("class", "cm-svg cm-off");
      box.append(svg);
      return { svg, h: drawMap(svg, mapInfo(org, c)) };
    });
    try {
      const { text } = mapFile(
        org,
        drawn.map((d) => d.svg),
        drawn.flatMap((d) => d.h.models),
      );
      saveBlob(
        new Blob([text], { type: "image/svg+xml;charset=utf-8" }),
        `${key}-${org}-circular-map.svg`,
      );
    } finally {
      drawn.forEach((d) => d.svg.remove());
    }
    label.textContent = was;
  } catch (err) {
    label.textContent = "Could not draw it just now";
    console.error(err);
  }
}

async function saveMap(org, format) {
  const m = maps[org];
  if (!m?.h) return;
  const svg = $(`g-${org}`).querySelector(".cm-svg");
  const { text, width, height } = mapFile(org, [svg], m.h.models);
  const name = `${state.species}-${org}-${m.contig}-map`;
  const blob = new Blob([text], { type: "image/svg+xml;charset=utf-8" });
  if (format === "svg") return saveBlob(blob, name + ".svg");
  // PNG at three times the drawing's size
  const img = new Image();
  img.src = URL.createObjectURL(blob);
  await img.decode();
  const canvas = Object.assign(document.createElement("canvas"), {
    width: width * 3,
    height: height * 3,
  });
  const ctx = canvas.getContext("2d");
  ctx.scale(3, 3);
  ctx.drawImage(img, 0, 0, width, height);
  URL.revokeObjectURL(img.src);
  canvas.toBlob((b) => saveBlob(b, name + ".png"), "image/png");
}

function depthScale(graph) {
  const v = graph.segs.map((s) => s.depth).filter((x) => x > 0);
  const [lo, hi] = d3.extent(v);
  return d3
    .scaleSequentialLog(d3.piecewise(d3.interpolateRgb, palette().ramp))
    .domain([lo || 1, hi > lo ? hi : (lo || 1) * 2]);
}

function recolour(org) {
  const g = graphs[org];
  if (!g) return;
  const mode = state.colour[org];
  const scale = depthScale(g.graph);
  g.h.colour(mode, scale, isDark());
  const present = new Set(g.annot.parts.map((p) => classOf(p.name)));
  const c = isDark() ? "dark" : "light";
  $(`l-${org}`).innerHTML =
    mode === "genes"
      ? CLASSES.map(([label], i) =>
          present.has(i)
            ? `<span><i class="og-sw c${i}"></i>${label}</span>`
            : "",
        ).join("") +
        (g.annot.parts.length
          ? ""
          : "<span>No gene annotation for this graph.</span>")
      : mode === "random"
        ? `<span>Each segment in its own colour, as in Bandage. Wider segments have higher read depth.</span>`
        : `<span class="og-ramp"><i style="background:linear-gradient(90deg,${palette().ramp.join(",")})"></i>Read depth, ${d3.format(",.0f")(scale.domain()[0])}× to ${d3.format(",.0f")(scale.domain()[1])}×</span>`;
  $(`l-${org}`).dataset.theme = c;
}

function geneNotes(org, g) {
  const trans = index.species[state.species][org].annot?.transGenes?.includes(
    g.name,
  );
  return [
    g.copies > 1 && `${g.copies} copies`,
    g.exons > 1 &&
      `${g.exons} exons${trans ? ", trans-spliced" : ""}${g.approx ? " (boundaries approximate)" : ""}`,
    g.spans > 1 && `spans ${g.spans} graph segments`,
    g.edits &&
      `${plural(g.edits, "predicted RNA edit")}${g.uc ? ` (${g.uc} U→C)` : ""}${g.stopEdits ? `, ${g.stopEdits === 1 ? "one creates" : `${g.stopEdits} create`} a stop codon` : ""}`,
    g.frameshifts.length &&
      `${plural(g.frameshifts.length, "frameshift")} (${g.frameshifts.map((f) => `${f.bases} bp${f.nearEnd ? ", near the end" : ""}`).join("; ")})`,
    g.internalStops && "an internal stop codon remains",
    g.partial && "partial",
    g.tier && g.tier !== "raw" && `${g.tier} model`,
  ].filter(Boolean);
}

function geneDetail(org, name) {
  const box = $(`gd-${org}`);
  const g = graphs[org]?.annot.genes.find((x) => x.name === name);
  if (!g) {
    box.hidden = true;
    return;
  }
  const edits = (graphs[org].annot.marks || []).filter(
    (m) => m.name === name && m.kind === "edit",
  );
  const aa = d3
    .rollups(edits, (v) => v.length, (m) => m.aa)
    .filter(([a]) => a)
    .sort((a, b) => b[1] - a[1]);
  const notes = geneNotes(org, g);
  box.innerHTML = `<p><b><i>${esc(g.name)}</i></b> · ${esc(notes.join(" · ") || "single exon, no edits predicted")}</p>${
    aa.length
      ? `<p class="og-gdaa">Edited codons now read ${aa.map(([a, n]) => `${AA[a] ?? esc(a)} ×${n}`).join(", ")}</p>`
      : ""
  }${
    edits.length || g.frameshifts.length
      ? `<p class="og-gdkey">${edits.length ? `<span><i class="og-key-edit"></i>predicted edit</span>` : ""}${g.frameshifts.length ? `<span><i class="og-key-fs"></i>frameshift</span>` : ""} marked on the ${state.view[org] === "map" ? "map" : "graph"}</p>`
      : ""
  }`;
  box.hidden = false;
}

function renderGenes(org, annot) {
  const box = $(`genes-${org}`);
  if (!annot.genes.length) {
    box.innerHTML = "";
    return;
  }
  const groups = d3
    .groups(annot.genes, (g) => classOf(g.name))
    .sort((a, b) => a[0] - b[0]);
  const nEdit = d3.sum(annot.genes, (g) => g.edits);
  box.innerHTML =
    `<h4>${int(annot.genes.length)} genes</h4><p class="og-ghint">${nEdit ? "Small numbers count each gene's predicted RNA edits; a" : "A"} red edge marks a frameshift or a remaining stop codon. Point at a gene to find it on the graph or map, click to pin it.</p>` +
    groups
      .map(
        ([c, gs]) =>
          `<div class="og-group"><span class="og-glabel"><i class="og-sw c${c}"></i>${CLASSES[c][0]}</span>${gs
            .sort((a, b) => d3.ascending(a.name, b.name))
            .map((g) => {
              const notes = geneNotes(org, g);
              const flag = g.frameshifts.length || g.internalStops;
              return `<button type="button" class="og-gene${g.partial ? " partial" : ""}${flag ? " flag" : ""}" data-gene="${esc(g.name)}" title="${esc(notes.join(", ") || g.name)}">${esc(g.name)}${g.copies > 1 ? `<sup>×${g.copies}</sup>` : ""}${g.edits ? `<small>${g.edits}</small>` : ""}</button>`;
            })
            .join("")}</div>`,
      )
      .join("");
}

// A gene highlighted on the graph and the map at once
function setGene(org, name) {
  graphs[org]?.h.highlight(name);
  maps[org]?.h?.highlight(name);
  geneDetail(org, name);
}

function togglePin(org, name) {
  pins[org] = pins[org] === name ? null : name;
  document
    .querySelectorAll(`.og-card[data-org="${org}"] .og-gene`)
    .forEach((x) =>
      x.setAttribute("aria-pressed", String(x.dataset.gene === pins[org])),
    );
  setGene(org, pins[org]);
}

function wireGraph(org) {
  const card = document.querySelector(`.og-card[data-org="${org}"]`);
  const g = graphs[org];
  const tip = card.querySelector(".og-tip");
  const svg = card.querySelector(".og-gsvg");
  card.querySelector(".og-genes").addEventListener("mouseover", (e) => {
    const b = e.target.closest(".og-gene");
    if (b && !pins[org]) setGene(org, b.dataset.gene);
  });
  card.querySelector(".og-genes").addEventListener("mouseout", () => {
    if (!pins[org]) setGene(org, null);
  });
  card.querySelector(".og-genes").addEventListener("click", (e) => {
    const b = e.target.closest(".og-gene");
    if (b) togglePin(org, b.dataset.gene);
  });
  svg.addEventListener("pointermove", (e) => {
    const el = e.target.closest(".bd-seg, .bd-gene");
    if (!el) {
      tip.hidden = true;
      return;
    }
    const d = d3.select(el).datum(),
      s = d.s ?? d;
    const genes = [
      ...new Set(
        g.annot.parts.filter((p) => p.seg === s.id).map((p) => p.name),
      ),
    ];
    tip.innerHTML = `<b>${esc(s.id)}</b> · ${kb(s.len)}${s.depth ? ` · ${d3.format(",.0f")(s.depth)}× depth` : ""}${d.name ? `<br>Gene: <i>${esc(d.name)}</i>` : ""}${genes.length ? `<br><span>${genes.slice(0, 14).map(esc).join(", ")}${genes.length > 14 ? "…" : ""}</span>` : ""}`;
    const r = card.querySelector(".og-graph").getBoundingClientRect();
    tip.style.left = Math.min(r.width - 220, e.clientX - r.left + 12) + "px";
    tip.style.top = e.clientY - r.top + 12 + "px";
    tip.hidden = false;
  });
  svg.addEventListener("pointerleave", () => (tip.hidden = true));
}

// Downloads go through fetch so they save under their own name
async function save(path) {
  const res = await fetch(rawUrl(path));
  const blob = await res.blob();
  const a = Object.assign(document.createElement("a"), {
    href: URL.createObjectURL(blob),
    download: path.split("/").pop(),
  });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// --- start ---

const res = await fetch("/data/organelles.json").catch(() => null);
if (!res || !res.ok) {
  $("status").textContent =
    "The atlas could not be loaded just now. Please try again later.";
  throw new Error("organelle index unavailable");
}
index = await res.json();
all = Object.entries(index.species).map(([key, v]) => ({ key, ...v }));
$("status").remove();
$("app").hidden = false;

$("names").replaceChildren(
  ...all.map((d) =>
    Object.assign(document.createElement("option"), { value: nameOf(d.key) }),
  ),
);
$("picks").innerHTML = PICKS.filter(([k]) => index.species[k])
  .map(
    ([k, why]) =>
      `<a class="chip" href="#${k}" title="${esc(why)}"><i>${esc(nameOf(k))}</i></a>`,
  )
  .join("");
$("source").innerHTML =
  `Data from <a href="https://github.com/${index.repo}">${index.repo}</a> at commit <a href="https://github.com/${index.repo}/tree/${index.commit}"><code>${index.commit.slice(0, 7)}</code></a> (${new Date(index.committed).toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric" })}). The index is rebuilt every week, and graphs, annotation and downloads come from that same commit. Assemblies are exploratory: check the QC status and its reasons before relying on one.`;
renderTiles();

$("search").addEventListener("change", (e) => {
  const q = e.target.value.trim().toLowerCase().replace(/\s+/g, "_");
  const hit =
    all.find((d) => d.key.toLowerCase() === q) ||
    all.find((d) => d.key.toLowerCase().startsWith(q));
  if (q && hit) {
    open(hit.key);
    e.target.value = "";
  }
});
$("random").addEventListener("click", () => {
  const good = all.filter(
    (d) => d.mito?.files?.includes("gfa") && d.pltd?.files?.includes("gfa"),
  );
  open(good[Math.floor(Math.random() * good.length)].key);
});
document.querySelectorAll(".og-filters .chip").forEach((b) =>
  b.addEventListener("click", () => {
    const s = b.dataset.status,
      on = state.hidden.has(s);
    if (on) state.hidden.delete(s);
    else state.hidden.add(s);
    b.setAttribute("aria-pressed", String(on));
    renderTable();
  }),
);
$("thead").addEventListener("click", (e) => {
  const k = e.target.closest("button")?.dataset.k;
  if (!k) return;
  state.dir = state.sort === k ? -state.dir : k === "name" ? 1 : -1;
  state.sort = k;
  renderTable();
});
$("tbody").addEventListener("click", (e) => {
  const s = e.target.closest("tr")?.dataset.s;
  if (s) open(s);
});
$("more").addEventListener("click", () => {
  state.rows = state.rows === 15 ? Infinity : 15;
  renderTable();
});
$("species").addEventListener("click", (e) => {
  const card = e.target.closest(".og-card");
  if (!card) return;
  const org = card.dataset.org,
    g = graphs[org];
  const mode = e.target.closest("[data-mode]")?.dataset.mode;
  const act = e.target.closest("[data-act]")?.dataset.act;
  const file = e.target.closest(".og-file")?.dataset.path;
  const view = e.target.closest("[data-view]")?.dataset.view;
  const saveAs = e.target.closest("[data-save]")?.dataset.save;
  const mapCard = e.target.closest("[data-mapsvg]");
  if (mapCard) {
    downloadMaps(org, mapCard);
  } else if (view) {
    state.view[org] = view;
    setView(org, view);
  } else if (saveAs) {
    saveMap(org, saveAs).catch((err) => console.error(err));
  } else if (act && state.view[org] === "map") {
    const h = maps[org]?.h;
    if (h) act === "reset" ? h.reset() : h.zoomBy(act === "in" ? 1.6 : 1 / 1.6);
  } else if (mode) {
    state.colour[org] = mode;
    card
      .querySelectorAll("[data-mode]")
      .forEach((b) =>
        b.setAttribute("aria-pressed", String(b.dataset.mode === mode)),
      );
    recolour(org);
  } else if (act && g) {
    if (act === "reset") g.h.reset();
    else g.h.zoomBy(act === "in" ? 1.6 : 1 / 1.6);
  } else if (file) {
    save(file).catch(() => window.open(rawUrl(file), "_blank"));
  } else if (e.target.closest(".og-copy")) {
    const key = state.species,
      cmds = index.species[key][org].files
        .map((k) => `curl -LO ${rawUrl(filePath(key, org, k))}`)
        .join("\n");
    navigator.clipboard?.writeText(cmds).then(() => {
      const b = e.target.closest(".og-copy");
      b.textContent = "Copied";
      setTimeout(
        () => (b.textContent = "Copy curl commands for all files"),
        1500,
      );
    });
  }
});
$("species").addEventListener("change", (e) => {
  const sel = e.target.closest(".og-contig");
  const org = sel?.closest(".og-card")?.dataset.org;
  if (!org || !maps[org]) return;
  maps[org].contig = sel.value;
  drawContig(org);
  $(`g-${org}`).querySelector(".og-tip").hidden = true;
});
addEventListener("hashchange", () => {
  const k = decodeURIComponent(location.hash.slice(1));
  if (k && k !== state.species) open(k);
});

state.species = index.species[decodeURIComponent(location.hash.slice(1))]
  ? decodeURIComponent(location.hash.slice(1))
  : "Acer_campestre";
renderSpecies();
renderOverview();
renderTable();
addDownloads($("app"));

let lastWidth = innerWidth;
addEventListener("resize", () => {
  if (innerWidth !== lastWidth) {
    lastWidth = innerWidth;
    renderOverview();
  }
});
const rethemed = () => {
  renderOverview();
  Object.keys(graphs).forEach(recolour);
};
dark.addEventListener("change", rethemed);
new MutationObserver(rethemed).observe(root, {
  attributes: true,
  attributeFilter: ["data-theme"],
});
