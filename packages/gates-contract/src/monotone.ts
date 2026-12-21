/**
 * monotone.ts — pure monotone surface bar classification: compares two sides of `.claude/surfaces.yml`,
 * surface vocabularies, registered review-skill checklists and the `eris.yaml`-declared ratchet files
 * (./ratchet.ts), one row per dimension. Zero filesystem
 * or git I/O; the git reader and CLI driver live in the gate plugin.
 */

import { createHash } from "node:crypto";
import { CLASS_HEADING, classIds, effortMeets, GATE_REVIEW_EFFORTS, type GateReviewEffort, scanOutsideFences } from "./review-report";
import { AUDIT_TTL, DEFAULT_AUDIT_TTL, DEFAULT_CHANGE_BUDGET, DEFAULT_SEVERITY_FLOOR, SEVERITY_FLOORS, type SurfaceEntry, type SurfacesFile, UNLOCK_ACTIONS } from "./surfaces";
import { classifyRatchets, type RatchetSide } from "./ratchet";
import { vocabularyPath } from "./surfaces-eval";

export type MonotoneVerdict = "tighter" | "same" | "wider";
export type MonotoneScope = "surface" | "vocabulary" | "review-skill" | "ratchet";

export interface Dim {
  readonly scope: MonotoneScope;
  readonly subject: string;
  readonly field: string;
  readonly verdict: MonotoneVerdict;
  readonly detail: string;
}

/** A file on one side: absent, a symlink (never followed; its target text), or its text. */
export type FileState = { readonly kind: "absent" } | { readonly kind: "symlink"; readonly target: string } | { readonly kind: "text"; readonly text: string };

export interface MonotoneSide {
  readonly registry: SurfacesFile | null;
  /** Every vocabulary and checklist path `neededPaths` names for either side. */
  readonly files: ReadonlyMap<string, FileState>;
  /** Head only: the content of each changed path under a review skill directory (`contentTag`). */
  readonly digests?: ReadonlyMap<string, string>;
  /** The root `eris.yaml`'s declared ratchet files on this side; absent reads as none declared. */
  readonly ratchets?: RatchetSide;
}

/** A human sign-off's gap (null: it holds) and, when it holds, the bytes of the artifact it signed. */
export interface MonotoneSignoff {
  readonly why: string | null;
  readonly bytes?: Uint8Array | undefined;
}

/**
 * The head content a wider row names, so a `surface-widen` artifact approves these bytes and no later
 * edit of the same file: `sha256:<12 hex>`, `deleted`, or `symlink -> <target>`.
 */
export function contentTag(f: FileState | Uint8Array): string {
  if (f instanceof Uint8Array) return `sha256:${createHash("sha256").update(f).digest("hex").slice(0, 12)}`;
  if (f.kind === "absent") return "deleted";
  if (f.kind === "symlink") return `symlink -> ${f.target}`;
  return contentTag(new TextEncoder().encode(f.text));
}

/** The effort qualifiers of an unlock gate, weakest first (shared with `GATE_REVIEW_EFFORTS` and `ROUTING_EFFORTS`). */
export const EFFORTS = GATE_REVIEW_EFFORTS;

const ABSENT: FileState = { kind: "absent" };

/** The tab-separated payload line a row prints as, and the line a `surface-widen` artifact must carry. */
export const rowLine = (d: Dim): string => `${d.scope}\t${d.subject}\t${d.field}\t${d.verdict}\t${d.detail}`;

export const skillDir = (name: string): string => `skills/${name}/`;

/** `path` is the skill's directory itself (replaced by a symlink or a file) or lies under it. */
export const inSkillDir = (path: string, name: string): boolean => path === `skills/${name}` || path.startsWith(skillDir(name));

/** The vocabulary and checklist paths a registry points at. */
export function neededPaths(reg: SurfacesFile | null): string[] {
  if (reg === null) return [];
  const vocab = Object.entries(reg.surfaces).map(([n, s]) => vocabularyPath(n, s));
  const lists = Object.entries(reg.review_skills ?? {}).map(([n, e]) => `${skillDir(n)}${e.checklist}`);
  return [...new Set([...vocab, ...lists])];
}

const ttlHours = (ttl: string): number => {
  if (!AUDIT_TTL.test(ttl)) return NaN;
  const ms = Number(ttl.slice(0, -1)) * (ttl.endsWith("d") ? 86_400_000 : 3_600_000);
  return Number.isSafeInteger(ms) && ms > 0 ? ms / 3_600_000 : NaN;
};

const validBudget = (b: number): number => (Number.isSafeInteger(b) && b >= 1 ? b : NaN);

const cmp = (base: number, head: number, lowerIsTighter: boolean): MonotoneVerdict => {
  if (!Number.isFinite(base) || !Number.isFinite(head)) return "wider";
  return base === head ? "same" : head < base === lowerIsTighter ? "tighter" : "wider";
};

const shown = (v: string | number | undefined, dflt: string | number): string => (v === undefined ? `${dflt} (default)` : String(v));

const list = (xs: readonly string[]): string => (xs.length === 0 ? "[]" : xs.join(","));

function splitGate(token: string): { name: string; q: string | undefined } {
  const i = token.indexOf(":");
  return i === -1 ? { name: token, q: undefined } : { name: token.slice(0, i), q: token.slice(i + 1) };
}

/** Head keeps a base gate: the same token, or the same gate at an effort no lower. */
function gateKept(base: string, head: readonly string[]): boolean {
  if (head.includes(base)) return true;
  const b = splitGate(base);
  if (b.q === undefined) return false;
  return head.some((t) => {
    const h = splitGate(t);
    return h.name === b.name && h.q !== undefined && effortMeets(h.q as GateReviewEffort, b.q as GateReviewEffort);
  });
}

function unlockDim(name: string, action: string, base: readonly string[] | undefined, head: readonly string[] | undefined): Dim {
  const at = (verdict: MonotoneVerdict, detail: string): Dim => ({ scope: "surface", subject: name, field: `one_way_unlock.${action}`, verdict, detail });
  if (base === undefined && head === undefined) return at("same", "human-signed");
  if (base === undefined) return at("wider", `human-signed -> unlockable with ${list([...new Set(head)].sort())}`);
  if (head === undefined) return at("tighter", `unlockable with ${list([...new Set(base)].sort())} -> human-signed`);
  const b = [...new Set(base)].sort();
  const h = [...new Set(head)].sort();
  const lost = b.filter((g) => !gateKept(g, h));
  if (lost.length > 0) return at("wider", `${list(b)} -> ${list(h)} (drops ${lost.join(",")})`);
  return b.join(",") === h.join(",") ? at("same", list(h)) : at("tighter", `${list(b)} -> ${list(h)}`);
}

function setDim(scope: MonotoneScope, subject: string, field: string, base: readonly string[], head: readonly string[]): Dim {
  const removed = [...new Set(base)].filter((p) => !head.includes(p)).sort();
  const added = [...new Set(head)].filter((p) => !base.includes(p)).sort();
  const parts = [...(removed.length > 0 ? [`removed ${removed.join(",")}`] : []), ...(added.length > 0 ? [`added ${added.join(",")}`] : [])];
  const verdict: MonotoneVerdict = removed.length > 0 ? "wider" : added.length > 0 ? "tighter" : "same";
  return { scope, subject, field, verdict, detail: parts.join("; ") || "unchanged" };
}

/** Every dimension of one surface present on both sides. */
export function classifySurface(name: string, base: SurfaceEntry, head: SurfaceEntry): Dim[] {
  const at = (field: string, verdict: MonotoneVerdict, detail: string): Dim => ({ scope: "surface", subject: name, field, verdict, detail });
  const rows: Dim[] = [setDim("surface", name, "paths", base.paths, head.paths)];
  for (const action of UNLOCK_ACTIONS) rows.push(unlockDim(name, action, base.one_way_unlock?.[action], head.one_way_unlock?.[action]));
  const ttlB = base.audit_ttl ?? DEFAULT_AUDIT_TTL;
  const ttlH = head.audit_ttl ?? DEFAULT_AUDIT_TTL;
  rows.push(at("audit_ttl", cmp(ttlHours(ttlB), ttlHours(ttlH), true), `${shown(base.audit_ttl, DEFAULT_AUDIT_TTL)} -> ${shown(head.audit_ttl, DEFAULT_AUDIT_TTL)}`));
  const budB = validBudget(base.change_budget ?? DEFAULT_CHANGE_BUDGET);
  const budH = validBudget(head.change_budget ?? DEFAULT_CHANGE_BUDGET);
  rows.push(at("change_budget", cmp(budB, budH, true), `${shown(base.change_budget, DEFAULT_CHANGE_BUDGET)} -> ${shown(head.change_budget, DEFAULT_CHANGE_BUDGET)}`));
  // SEVERITY_FLOORS runs critical..low, so a larger index is a lower floor, which grades more findings.
  const rank = (s: string): number => {
    const idx = (SEVERITY_FLOORS as readonly string[]).indexOf(s);
    return idx < 0 ? NaN : idx;
  };
  const sevB = rank(base.severity_floor ?? DEFAULT_SEVERITY_FLOOR);
  const sevH = rank(head.severity_floor ?? DEFAULT_SEVERITY_FLOOR);
  rows.push(at("severity_floor", cmp(sevB, sevH, false), `${shown(base.severity_floor, DEFAULT_SEVERITY_FLOOR)} -> ${shown(head.severity_floor, DEFAULT_SEVERITY_FLOOR)}`));
  const vB = vocabularyPath(name, base);
  const vH = vocabularyPath(name, head);
  rows.push(at("class_taxonomy", vB === vH ? "same" : "wider", vB === vH ? vB : `${vB} -> ${vH}`));
  const lB = base.ledger ?? "none";
  const lH = head.ledger ?? "none";
  rows.push(at("ledger", lB === lH ? "same" : "wider", lB === lH ? lB : `${lB} -> ${lH}`));
  // A linked door owes the surface's bar to the changes it reaches: a link added tightens, one removed widens.
  rows.push(setDim("surface", name, "entrypoints", base.entrypoints ?? [], head.entrypoints ?? []));
  return rows;
}

/** The `#` / `##` (ATX and Setext) heading lines outside CommonMark fenced blocks, plus whether a fence remained unclosed. */
function topHeadings(markdown: string): { readonly headings: string[]; readonly unclosed: boolean } {
  const scan = scanOutsideFences(markdown);
  return {
    headings: [...scan.outside.filter((line) => /^ {0,3}#{1,2}(?:[ \t]|$)/.test(line)), ...scan.setextHeadings],
    unclosed: scan.unclosed,
  };
}

const normalise = (t: string): string => t.replace(/\r\n/g, "\n").replace(/\n+$/, "");

/** An addition-only change to a vocabulary or class checklist is tighter; anything else is wider. */
export function classifyClasses(base: FileState, head: FileState): { verdict: MonotoneVerdict; detail: string } {
  const wide = (why: string) => ({ verdict: "wider" as const, detail: `${why} (head ${contentTag(head)})` });
  if (base.kind === "symlink" || head.kind === "symlink") return wide("a symlink (its target is not compared)");
  if (base.kind === "absent") {
    if (head.kind === "absent") return { verdict: "same", detail: "absent" };
    const normHead = normalise(head.text);
    if (scanOutsideFences(normHead).unclosed) return wide("unclosed fenced block");
    const ids = classIds(normHead);
    const dup = ids.filter((id, i) => ids.indexOf(id) !== i);
    if (dup.length > 0) return wide(`duplicate class ${[...new Set(dup)].join(",")}`);
    return { verdict: "tighter", detail: `added (${ids.join(",") || "no classes"})` };
  }
  if (head.kind === "absent") return wide("deleted");
  const b = normalise(base.text);
  const h = normalise(head.text);
  if (b === h) return { verdict: "same", detail: "unchanged" };
  if (b !== "" && !h.startsWith(`${b}\n`)) return wide("base text changed (not addition-only)");
  if (b !== "" && scanOutsideFences(b).unclosed) return wide("base ends with an unclosed fenced block");
  const tail = (b === "" ? h : h.slice(b.length + 1)).replace(/^\n+/, "");
  const tailScan = topHeadings(tail);
  if (tailScan.unclosed) return wide("unclosed fenced block in appended tail");
  if (!CLASS_HEADING.test(tail.split("\n", 1)[0] ?? "") || tailScan.headings.some((l) => !CLASS_HEADING.test(l))) return wide("text added outside a new class section");
  const all = classIds(h);
  const dup = all.filter((id, i) => all.indexOf(id) !== i);
  if (dup.length > 0) return wide(`duplicate class ${[...new Set(dup)].join(",")}`);
  const addedIds = classIds(tail);
  if (addedIds.length === 0) return wide("no class added");
  return { verdict: "tighter", detail: `classes added ${addedIds.join(",")}` };
}

const NO_RATCHETS: RatchetSide = { declared: [], files: new Map() };

const fileOf = (side: MonotoneSide, path: string): FileState => side.files.get(path) ?? ABSENT;

/**
 * Every dimension across both sides, `same` rows included (callers print only the rest). `changed` is
 * every path the diff names, deletes and untracked files included, git-top-relative.
 */
export function classifyMonotone(base: MonotoneSide, head: MonotoneSide, changed: readonly string[]): Dim[] {
  const rows: Dim[] = [];
  const bS = base.registry?.surfaces ?? {};
  const hS = head.registry?.surfaces ?? {};
  if (base.registry !== null && head.registry === null) rows.push({ scope: "surface", subject: "*", field: "registry", verdict: "wider", detail: "the registry was deleted" });
  for (const name of [...new Set([...Object.keys(bS), ...Object.keys(hS)])].sort()) {
    const b = Object.hasOwn(bS, name) ? bS[name] : undefined;
    const h = Object.hasOwn(hS, name) ? hS[name] : undefined;
    if (b !== undefined && h !== undefined) rows.push(...classifySurface(name, b, h));
    else rows.push({ scope: "surface", subject: name, field: "surface", verdict: b === undefined ? "tighter" : "wider", detail: b === undefined ? "added" : "removed" });
  }
  const vocab = new Set<string>();
  for (const [n, s] of Object.entries(bS)) vocab.add(vocabularyPath(n, s));
  for (const [n, s] of Object.entries(hS)) vocab.add(vocabularyPath(n, s));
  for (const path of [...vocab].sort()) rows.push({ scope: "vocabulary", subject: path, field: "classes", ...classifyClasses(fileOf(base, path), fileOf(head, path)) });
  const bR = base.registry?.review_skills ?? {};
  const hR = head.registry?.review_skills ?? {};
  for (const name of [...new Set([...Object.keys(bR), ...Object.keys(hR)])].sort()) {
    const b = Object.hasOwn(bR, name) ? bR[name] : undefined;
    const h = Object.hasOwn(hR, name) ? hR[name] : undefined;
    const at = (field: string, verdict: MonotoneVerdict, detail: string): Dim => ({ scope: "review-skill", subject: name, field, verdict, detail });
    const dir = skillDir(name);
    if (b === undefined) rows.push(at("entry", "tighter", "registered"));
    else if (h === undefined) rows.push(at("entry", "wider", "unregistered"));
    else if (b.checklist !== h.checklist) rows.push(at("entry", "wider", `checklist ${b.checklist} -> ${h.checklist}`));
    else {
      const c = classifyClasses(fileOf(base, `${dir}${b.checklist}`), fileOf(head, `${dir}${h.checklist}`));
      rows.push(at("checklist", c.verdict, c.detail));
    }
    const lists = new Set([b, h].filter((e) => e !== undefined).map((e) => `${dir}${e!.checklist}`));
    const sameList = b !== undefined && h !== undefined && b.checklist === h.checklist;
    for (const p of [...new Set(changed)].filter((p) => inSkillDir(p, name)).sort()) {
      if (sameList && lists.has(p)) continue;
      const what = p.startsWith(dir) ? p.slice(dir.length) : "the directory itself";
      rows.push(at("file", "wider", `${what} changed (review skills are human-edited; head ${head.digests?.get(p) ?? "unread"})`));
    }
  }
  if (base.ratchets !== undefined || head.ratchets !== undefined) rows.push(...classifyRatchets(base.ratchets ?? NO_RATCHETS, head.ratchets ?? NO_RATCHETS));
  const order: Record<MonotoneScope, number> = { surface: 0, vocabulary: 1, "review-skill": 2, ratchet: 3 };
  // Code-point order, never locale order: a surface-widen artifact matches rows verbatim on any host.
  const byCode = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
  return rows.sort((x, y) => order[x.scope] - order[y.scope] || byCode(x.subject, y.subject) || byCode(x.field, y.field) || byCode(x.detail, y.detail));
}

/** The wider rows a `surface-widen` artifact's lines do not carry verbatim. */
export function uncovered(wider: readonly Dim[], artifact: string): Dim[] {
  const lines = new Set(normalise(artifact).split("\n"));
  return wider.filter((d) => !lines.has(rowLine(d)));
}

/** `rows` named as a reason or a failure lists them: `<subject> <field> (<detail>)`. */
export const named = (rows: readonly Dim[], sep = ", "): string => rows.map((d) => `${d.subject} ${d.field} (${d.detail})`).join(sep);
