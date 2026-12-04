// newick.js: reads Newick and NEXUS trees as people paste them, and the edits
// the tree drawer makes to them (moving the root, flipping, sorting, writing
// back out). No DOM here, so it also runs under node for testing.
//
// A node is { id, parent, children, name, length, support, supportText }.
// `name` is a tip's name, or the name of an internal node when its label is
// not a number; `support` holds the numbers of a numeric internal label
// ("95", "0.98", or IQ-TREE's "80.5/97"), or the posterior from a BEAST or
// MrBayes comment. Support describes the branch above a node, so it moves
// with that branch when the tree is re-rooted.

export class TreeError extends Error {
  constructor(message, pos = null) {
    super(message);
    this.pos = pos;
  }
}

let nextId = 1;
export function makeNode(parent = null) {
  return {
    id: nextId++,
    parent,
    children: [],
    name: "",
    length: null,
    support: null,
    supportText: null,
  };
}

// ---------- Reading ----------

// Index of the next unquoted, uncommented `ch` at or after `from`, or -1.
// Throws if a quote or comment is never closed.
function scan(text, from, ch) {
  for (let i = from; i < text.length; i++) {
    const c = text[i];
    if (c === ch) return i;
    if (c === "'" || c === '"') {
      const j = closeQuote(text, i);
      if (j < 0)
        throw new TreeError(
          `A quote mark ( ${c} ) opens a name here but is never closed.`,
          i,
        );
      i = j;
    } else if (c === "[") {
      const j = text.indexOf("]", i);
      if (j < 0)
        throw new TreeError(
          "A comment starts with ‘[’ here but has no closing ‘]’.",
          i,
        );
      i = j;
    }
  }
  return -1;
}

function closeQuote(text, i) {
  const q = text[i];
  for (let j = i + 1; j < text.length; j++) {
    if (text[j] === q) {
      if (text[j + 1] === q) j++;
      else return j;
    }
  }
  return -1;
}

const NUM = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;

// "95", "0.98", "80.5/97" → numbers; anything else → null
export function supportOf(text) {
  const t = text.trim().replace(/%$/, "");
  if (!t) return null;
  const parts = t.split("/").map((p) => p.trim());
  if (!parts.every((p) => NUM.test(p))) return null;
  return parts.map(Number);
}

function readComment(n, body) {
  // BEAST/FigTree "&posterior=0.99,...", MrBayes "&prob=1.0e+00,..."
  const m =
    /(?:^|[&,])\s*(posterior|prob|support|bootstrap)\s*=\s*"?([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/i.exec(
      body,
    );
  if (m) n.commentSupport = Number(m[2]);
}

// Parse one Newick tree, `s` being its text without the final `;`. Positions
// in errors are offsets into the whole pasted text, hence `offset`.
function parseOne(s, offset) {
  let i = 0;
  const fail = (msg, at = i) => {
    throw new TreeError(msg, offset + Math.min(at, s.length));
  };
  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i++;
  };
  const comments = (n) => {
    for (;;) {
      ws();
      if (s[i] !== "[") return;
      const j = s.indexOf("]", i);
      if (j < 0) fail("A comment starts with ‘[’ here but has no closing ‘]’.");
      if (n) readComment(n, s.slice(i + 1, j));
      i = j + 1;
    }
  };
  const label = () => {
    ws();
    if (s[i] === "'" || s[i] === '"') {
      const j = closeQuote(s, i);
      if (j < 0) fail("A quote mark opens a name here but is never closed.");
      const q = s[i];
      const out = s.slice(i + 1, j).split(q + q).join(q);
      i = j + 1;
      return out;
    }
    const start = i;
    while (i < s.length && !"(),:;[".includes(s[i])) i++;
    return s.slice(start, i).trim().replace(/\s+/g, " ");
  };
  const length = () => {
    ws();
    const start = i;
    while (i < s.length && !"(),:;[".includes(s[i]) && !/\s/.test(s[i])) i++;
    const t = s.slice(start, i);
    if (t === "") return null;
    const v = Number(t);
    if (!NUM.test(t) || !Number.isFinite(v))
      fail(
        `‘${t.slice(0, 20)}’ comes after a colon, so it should be a branch length, but it is not a number.`,
        start,
      );
    return v;
  };

  // Iterative, so a very deep tree cannot overflow the call stack
  const root = makeNode(null);
  const opens = [];
  let n = root;
  comments(null); // [&R] or [&U] before the tree
  for (;;) {
    ws();
    if (s[i] === "(") {
      if (n.children.length)
        fail("A ‘(’ comes straight after a ‘)’. Is a comma missing between them?");
      opens.push(i);
      i++;
      const c = makeNode(n);
      n.children.push(c);
      n = c;
      continue;
    }
    // a tip, or the end of a group: read its label, comments and length
    comments(n);
    const text = label();
    comments(n);
    ws();
    if (s[i] === ":") {
      i++;
      comments(n);
      n.length = length();
      comments(n);
    }
    if (n.children.length) {
      const sup = supportOf(text);
      if (sup) {
        n.support = sup;
        n.supportText = text.trim();
      } else n.name = text;
    } else n.name = text;
    ws();
    if (i >= s.length) {
      if (n === root) break;
      fail(
        `The tree ends while ${opens.length} ‘(’ ${opens.length === 1 ? "is" : "are"} still open. Every ‘(’ needs a matching ‘)’; did the end of the tree get cut off?`,
      );
    }
    const c = s[i];
    if (c === ",") {
      if (n === root)
        fail(
          "There is a comma outside all the brackets. A tree must be wrapped in one pair of brackets, like (A,B,C);",
        );
      i++;
      const sib = makeNode(n.parent);
      n.parent.children.push(sib);
      n = sib;
    } else if (c === ")") {
      if (n === root || !n.parent)
        fail("This ‘)’ closes a bracket that was never opened.");
      opens.pop();
      i++;
      n = n.parent;
    } else if (c === "(") {
      fail(
        "A ‘(’ follows a name directly. Is a comma missing between them?",
      );
    } else {
      fail(`Did not expect ‘${c}’ here.`);
    }
  }
  if (!root.children.length)
    fail(
      "This has no brackets, so it is a single name, not a tree. A Newick tree looks like (A,B,(C,D));",
      0,
    );
  for (const m of preorder(root)) {
    if (m.children.length && !m.support && m.commentSupport != null) {
      m.support = [m.commentSupport];
      m.supportText = String(m.commentSupport);
    }
    delete m.commentSupport;
  }
  return root;
}

// Split the text into trees at each unquoted, uncommented `;`
function splitTrees(text, offset = 0) {
  const out = [];
  let from = 0;
  let missingEnd = false;
  for (;;) {
    const j = scan(text, from, ";");
    const end = j < 0 ? text.length : j;
    const chunk = text.slice(from, end);
    if (chunk.trim()) {
      out.push({ text: chunk, offset: offset + from });
      if (j < 0) missingEnd = true;
    }
    if (j < 0) break;
    from = j + 1;
  }
  return { parts: out, missingEnd };
}

function readNexus(text) {
  const begin = /begin\s+trees\s*;/i.exec(text);
  if (!begin)
    throw new TreeError(
      "This is a NEXUS file, but it has no TREES block, so there is no tree in it. (A NEXUS alignment has to be turned into a tree first.)",
      0,
    );
  const start = begin.index + begin[0].length;
  const endM = /\bend(block)?\s*;/i.exec(text.slice(start));
  const block = text.slice(start, endM ? start + endM.index : text.length);
  const trees = [];
  const notes = [];
  let translate = null;
  let i = 0;
  while (i < block.length) {
    // next statement
    const semi = scan(block, i, ";");
    const stmtEnd = semi < 0 ? block.length : semi;
    const stmt = block.slice(i, stmtEnd);
    const kw = /^\s*(?:\[[^\]]*\]\s*)*(\w+)/.exec(stmt);
    const word = kw ? kw[1].toLowerCase() : "";
    if (word === "translate") {
      translate = new Map();
      const body = stmt.slice(kw.index + kw[0].length);
      let k = 0;
      while (k < body.length) {
        const comma = scan(body, k, ",");
        const pair = body.slice(k, comma < 0 ? body.length : comma).trim();
        const m = /^(\S+)\s+([\s\S]+)$/.exec(pair);
        if (m) {
          let v = m[2].trim();
          if (/^'.*'$|^".*"$/s.test(v)) v = v.slice(1, -1);
          translate.set(m[1], v);
        }
        if (comma < 0) break;
        k = comma + 1;
      }
    } else if (word === "tree" || word === "utree") {
      const eq = stmt.indexOf("=");
      if (eq >= 0) {
        const name = stmt
          .slice(kw.index + kw[0].length, eq)
          .replace(/\*/g, "")
          .trim()
          .replace(/^'(.*)'$/, "$1");
        const offset = start + i + eq + 1;
        trees.push({
          name,
          root: parseOne(stmt.slice(eq + 1), offset),
        });
      }
    }
    if (semi < 0) break;
    i = semi + 1;
  }
  if (!trees.length)
    throw new TreeError("The TREES block of this NEXUS file has no trees in it.", start);
  if (translate) {
    for (const t of trees)
      for (const n of tips(t.root))
        if (translate.has(n.name)) n.name = translate.get(n.name);
    notes.push("Read tip names from the file’s TRANSLATE table.");
  }
  return { trees, notes, format: "NEXUS" };
}

// Read every tree in a pasted text. Returns { trees: [{ name, root }], notes,
// warnings, format }, or throws a TreeError whose message is written for
// someone who may never have seen a Newick string before.
export function readTrees(input) {
  const text = String(input ?? "").replace(/^﻿/, "");
  const trimmed = text.trim();
  if (!trimmed) throw new TreeError("empty", null);
  // A tree copied from R's console, [1] "((A,B),C);", or wrapped in quotes
  const wrapped = /^\s*(?:\[\d+\]\s*)?(["'])(\([\s\S]*)\1\s*$/.exec(text);
  if (wrapped && !wrapped[2].includes(wrapped[1]))
    return readTrees(" ".repeat(text.indexOf(wrapped[2])) + wrapped[2]);

  if (trimmed[0] === ">")
    throw new TreeError(
      "This looks like a FASTA file of sequences, not a tree. Build a tree from your alignment first (for example with IQ-TREE or MEGA), then paste the tree file it writes.",
      text.indexOf(">"),
    );
  if (/^#nexus/i.test(trimmed)) {
    const res = readNexus(text);
    return finish(res);
  }
  if (!text.includes("(")) {
    const letters = trimmed.replace(/\s/g, "");
    const seqLike =
      letters.length > 40 && /^[ACGTUNRYKMSWBDHV\-.?]+$/i.test(letters.slice(0, 200));
    throw new TreeError(
      seqLike
        ? "This looks like DNA sequence, not a tree. Build a tree from your alignment first, then paste the tree file here."
        : "There are no brackets here, so this isn’t a Newick tree. A Newick tree looks like (A,B,(C,D)); where each pair of brackets holds a group.",
      0,
    );
  }
  const { parts, missingEnd } = splitTrees(text);
  const notes = [];
  const trees = parts
    .filter((p) => p.text.includes("("))
    .map((p, k) => {
      // Ignore a lead-in such as "tree1 =" or R's [1] " before the bracket
      const at = p.text.indexOf("(");
      const lead = p.text.slice(0, at).replace(/\[[^\]]*\]/g, "").trim();
      if (lead && k === 0)
        notes.push(`Ignored ‘${lead.slice(0, 30)}’ before the tree.`);
      return {
        name: `Tree ${k + 1}`,
        root: parseOne(p.text.slice(at), p.offset + at),
      };
    });
  if (!trees.length)
    throw new TreeError("Couldn’t find a tree in this text.", 0);
  if (missingEnd) notes.push("Added the missing ‘;’ at the end.");
  return finish({ trees, notes, format: "Newick" });
}

function finish(res) {
  res.warnings = [];
  for (const t of res.trees) {
    const ts = tips(t.root);
    if (ts.length < 2)
      throw new TreeError("A tree needs at least two tips to draw.", null);
  }
  const t = res.trees[0].root;
  const ts = tips(t);
  const seen = new Map();
  for (const n of ts) seen.set(n.name, (seen.get(n.name) || 0) + 1);
  const dups = [...seen].filter(([k, v]) => k && v > 1).map(([k]) => k);
  if (dups.length)
    res.warnings.push(
      `${dups.length === 1 ? "One name is" : `${dups.length} names are`} used for more than one tip: ${dups
        .slice(0, 3)
        .join(", ")}${dups.length > 3 ? "…" : ""}.`,
    );
  const blank = ts.filter((n) => !n.name).length;
  if (blank)
    res.warnings.push(
      `${blank} tip${blank === 1 ? " has" : "s have"} no name.`,
    );
  if (preorder(t).some((n) => n.length != null && n.length < 0))
    res.warnings.push(
      "Some branch lengths are negative (neighbour-joining can do this); they are drawn as zero.",
    );
  return res;
}

// ---------- Walking ----------

export function preorder(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const n = stack.pop();
    out.push(n);
    for (let k = n.children.length - 1; k >= 0; k--) stack.push(n.children[k]);
  }
  return out;
}

export function tips(root) {
  return preorder(root).filter((n) => !n.children.length);
}

// Number of tips below each node, keyed by node
export function tipCounts(root) {
  const count = new Map();
  const order = preorder(root);
  for (let k = order.length - 1; k >= 0; k--) {
    const n = order[k];
    count.set(
      n,
      n.children.length ? n.children.reduce((s, c) => s + count.get(c), 0) : 1,
    );
  }
  return count;
}

export function hasLengths(root) {
  return preorder(root).some((n) => n.parent && n.length != null && n.length !== 0);
}

// ---------- Editing ----------

// Drawing marks kept on nodes: a branch colour, a folded group, and (on tips)
// the ids of the labels drawn beside them
const UI_FIELDS = ["colour", "collapsed", "tags"];

export function clone(root) {
  const copy = (n, parent) => {
    const m = {
      id: n.id,
      parent,
      children: [],
      name: n.name,
      length: n.length,
      support: n.support ? [...n.support] : null,
      supportText: n.supportText,
    };
    for (const f of UI_FIELDS)
      if (n[f] != null) m[f] = Array.isArray(n[f]) ? [...n[f]] : n[f];
    return m;
  };
  const out = copy(root, null);
  const stack = [[root, out]];
  while (stack.length) {
    const [a, b] = stack.pop();
    for (const c of a.children) {
      const d = copy(c, b);
      b.children.push(d);
      stack.push([c, d]);
    }
  }
  return out;
}

// Save a tree and its drawing marks (colours, collapsed groups, group names)
// as Newick plus marks by preorder position, and read it back. Newick keeps
// this safe for very deep trees, where nested JSON would overflow.
export function snapshot(root) {
  const marks = [];
  preorder(root).forEach((n, k) => {
    const m = {};
    for (const f of UI_FIELDS) if (n[f] != null) m[f] = n[f];
    if (Object.keys(m).length) marks.push([k, m]);
  });
  return { newick: toNewick(root), marks };
}

export function restore(snap) {
  const root = readTrees(snap.newick).trees[0].root;
  const order = preorder(root);
  for (const [k, m] of snap.marks || []) if (order[k]) Object.assign(order[k], m);
  return root;
}

// Put the root on the branch above `target`, `at` from target (default:
// halfway). Returns the new root. Support values travel with their branches;
// names of internal nodes stay on their nodes.
export function reroot(root, target, at = null) {
  if (!target.parent) return root;
  const p = target.parent;
  const len = target.length;
  const below = len == null ? null : Math.min(Math.max(at ?? len / 2, 0), len);
  const r = makeNode(null);

  p.children.splice(p.children.indexOf(target), 1);
  let cur = p;
  let parentNew = r;
  let carryLen = len == null ? null : len - below;
  let carrySup = null;
  let carryText = null;
  while (cur) {
    const up = cur.parent;
    const [L, S, T] = [cur.length, cur.support, cur.supportText];
    if (up) up.children.splice(up.children.indexOf(cur), 1);
    cur.parent = parentNew;
    if (parentNew !== r) parentNew.children.push(cur);
    cur.length = carryLen;
    cur.support = carrySup;
    cur.supportText = carryText;
    [carryLen, carrySup, carryText] = [L, S, T];
    parentNew = cur;
    cur = up;
  }
  r.children = [target, p];
  target.parent = r;
  target.length = below;

  // The old root may now have one child (or none) left: splice it out
  const old = root;
  if (old !== p || old.children.length < 2) {
    const par = old.parent;
    if (par && old.children.length === 1) {
      const only = old.children[0];
      par.children.splice(par.children.indexOf(old), 1, only);
      only.parent = par;
      only.length =
        old.length == null && only.length == null
          ? null
          : (old.length || 0) + (only.length || 0);
      if (!only.support) {
        only.support = old.support;
        only.supportText = old.supportText;
      }
    } else if (par && old.children.length === 0) {
      par.children.splice(par.children.indexOf(old), 1);
    }
  }
  // A new root between a node and one remaining child would be pointless
  if (p.children.length === 0 && p !== old) {
    r.children.splice(r.children.indexOf(p), 1);
  }
  return r;
}

// Root halfway along the longest path between two tips. Without branch
// lengths, every branch counts as one.
export function midpointRoot(root) {
  const useLen = hasLengths(root);
  const w = (n) => (useLen ? Math.max(0, n.length || 0) : 1);
  const far = (from) => {
    const dist = new Map([[from, 0]]);
    const prev = new Map();
    const stack = [from];
    while (stack.length) {
      const n = stack.pop();
      const d = dist.get(n);
      const next = [...n.children.map((c) => [c, w(c)])];
      if (n.parent) next.push([n.parent, w(n)]);
      for (const [m, e] of next)
        if (!dist.has(m)) {
          dist.set(m, d + e);
          prev.set(m, n);
          stack.push(m);
        }
    }
    let best = from;
    for (const [n, d] of dist)
      if (!n.children.length && d > dist.get(best)) best = n;
    return { best, dist, prev };
  };
  const a = far(tips(root)[0]).best;
  const { best: b, dist, prev } = far(a);
  const half = dist.get(b) / 2;
  // walk from b back towards a until we pass the halfway point
  let n = b;
  while (prev.has(n)) {
    const m = prev.get(n);
    const dn = dist.get(n);
    const dm = dist.get(m);
    if (dm <= half && dn >= half) {
      // the edge between n and m holds the midpoint
      if (m.parent === n) return reroot(root, m, useLen ? half - dm : 0.5 * (m.length ?? 0));
      return reroot(root, n, useLen ? dn - half : 0.5 * (n.length ?? 0));
    }
    n = m;
  }
  return root;
}

// Sort each node's children by size: small groups first, or large first
export function ladderize(root, largeFirst = false) {
  const count = tipCounts(root);
  for (const n of preorder(root))
    n.children.sort((x, y) =>
      largeFirst ? count.get(y) - count.get(x) : count.get(x) - count.get(y),
    );
  return root;
}

// ---------- Writing ----------

function quote(name) {
  if (name === "") return "";
  if (/[\s()[\]':;,]/.test(name)) return `'${name.replace(/'/g, "''")}'`;
  return name;
}

export function toNewick(root) {
  const out = [];
  const stack = [[root, 0]];
  while (stack.length) {
    const top = stack[stack.length - 1];
    const [n, k] = top;
    if (k < n.children.length) {
      out.push(k ? "," : "(");
      top[1]++;
      stack.push([n.children[k], 0]);
      continue;
    }
    if (n.children.length)
      out.push(")", n.supportText != null ? n.supportText : quote(n.name));
    else out.push(quote(n.name));
    if (n.length != null) out.push(`:${+n.length.toPrecision(12)}`);
    stack.pop();
  }
  return out.join("") + ";";
}
