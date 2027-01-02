/**
 * shape.ts — the evidence a passing receipt must carry for gates whose verdict alone proves too
 * little. A merged change is not done until it is live: a `zero-downtime` receipt names both skew
 * directions and what enforces the deploy order, a `first-contact` receipt names one real delivery
 * from the real sender, and a `deployed` receipt ties every deployed version to the merge plus a
 * smoke pass.
 *
 * Lines come from the receipt's text evidence and its artifact, trimmed of a list bullet and
 * backticks, keys matched case-insensitively at the line start. A gate with no shape here is
 * judged on its verdict alone.
 */

/** The gate that says what merged is what runs: the issue's last door. */
export const DEPLOYED = "deployed";
/** The gate a declared ingress owes at the `deployed` door, whatever the user-impact class. */
export const FIRST_CONTACT = "first-contact";
/** The evidence line that declares a new public ingress on any receipt of the issue. */
export const INGRESS_LINE = /^ingress:\s*\S/i;
/** The gate a declared replacement owes on the pre-merge floor, whatever the user-impact class. */
export const PARITY = "parity";
/** The evidence line that declares a replaced target (or `none <reason>`, `none; <reason>`, etc.) on a gate's latest receipt. */
export const REPLACES_LINE = /^replaces:\s*\S/i;
/** Comparison modes accepted on a passing `parity` receipt. */
export const PARITY_MODES = ["identical", "redesign"] as const;
/** How a deploy order is enforced: a deploy-path preflight, a caller-side fallback, or one atomic deploy unit. */
export const ENFORCEMENTS = ["preflight", "fallback", "atomic"] as const;

const HEX = /\b([0-9a-f]{7,40})\b/i;
const KEY_REF = /\b[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]*\d[A-Z0-9]*)+\b|\bD\d+\b/;
const NAMED_REF = /\b(?:decision|adr|lbd|issue)\s+#?\d+\b|(?:^|[\s(])#\d+\b|https?:\/\/\S+/i;

/** Whether a `replaces:` value is an explicit non-replacement declaration (`none <reason>`, `none; <reason>`, or `none (<why>)`), never bare `none`. */
export function isReplacesNone(value: string): boolean {
  const m = /^none(?:\s+(.+)|[:;,.\-–—(](.+))$/i.exec(value.trim());
  if (m === null) return false;
  const reason = (m[1] ?? m[2] ?? "").replace(/[()]/g, "").trim();
  return /[A-Za-z0-9]/.test(reason);
}

/** A line with its bullet, surrounding backticks and whitespace removed. */
function clean(line: string): string {
  return line
    .trim()
    .replace(/^[-*]\s+/, "")
    .replace(/`/g, "")
    .trim();
}

/** Every candidate line: the text evidence, then the artifact's lines. */
export function evidenceLines(texts: ReadonlyArray<string>, bytes?: Uint8Array): string[] {
  const artifact = bytes === undefined ? [] : new TextDecoder().decode(bytes).split(/\r\n|[\r\n\u2028\u2029]/);
  return [...texts.flatMap((t) => t.split(/\r\n|[\r\n\u2028\u2029]/)), ...artifact].map(clean).filter((l) => l !== "");
}

/** The value after `key:` on each line that starts with it (case-insensitive), non-empty only. */
function values(lines: ReadonlyArray<string>, key: string): string[] {
  const lower = `${key.toLowerCase()}:`;
  return lines.filter((l) => l.toLowerCase().startsWith(lower)).map((l) => l.slice(lower.length).trim()).filter((v) => v !== "");
}

/** The lowercased first word of a value, cut at a space, `(`, `:` or `,`, with trailing sentence punctuation (`.`, `;`, `!`) dropped so `atomic.` reads as `atomic` while `atomically` stays a different word. */
function firstWord(value: string): string {
  return value.split(/[\s(:,]/)[0]!.replace(/[.;!]+$/, "").toLowerCase();
}

const missing = (key: string) => `no '${key}:' line`;

function zeroDowntime(lines: ReadonlyArray<string>): string[] {
  const gaps: string[] = [];
  for (const key of ["skew old->new", "skew new->old"]) if (values(lines, key).length === 0) gaps.push(missing(key));
  const enforced = values(lines, "enforced-by");
  if (enforced.length === 0) gaps.push(missing("enforced-by"));
  else if (!enforced.some((v) => (ENFORCEMENTS as readonly string[]).includes(firstWord(v)))) {
    gaps.push(`'enforced-by:' names none of ${ENFORCEMENTS.join(", ")} (a stated deploy order is not enforcement)`);
  }
  return gaps;
}

function firstContact(lines: ReadonlyArray<string>): string[] {
  return ["delivery", "status", "log", "effect"].filter((k) => values(lines, k).length === 0).map(missing);
}

function deployed(lines: ReadonlyArray<string>): string[] {
  if (values(lines, "deploy").some((v) => /^none\b\s*\S/i.test(v))) return [];
  const gaps: string[] = [];
  const merge = values(lines, "merge").map((v) => HEX.exec(v)?.[1]?.toLowerCase()).find((v) => v !== undefined);
  if (merge === undefined) gaps.push(`${missing("merge")} carrying the merge SHA`);
  const versions = values(lines, "version");
  if (versions.length === 0) gaps.push(missing("version"));
  for (const v of versions) {
    const parts = v.split(/\s+/);
    const sha = parts.at(-1)!.toLowerCase();
    const unit = parts.slice(0, -1).join(" ") || "(unnamed)";
    if (!/^[0-9a-f]{7,40}$/.test(sha)) gaps.push(`version ${v} ends in no SHA`);
    else if (merge !== undefined && !(merge.startsWith(sha) || sha.startsWith(merge))) gaps.push(`version ${unit} ${sha} is not the merge ${merge}`);
  }
  if (!values(lines, "smoke").some((v) => /^pass\b/i.test(v))) gaps.push("no 'smoke: pass' line");
  return gaps;
}

function isZeroDiff(value: string): boolean {
  const trimmed = value.trim();
  if (/^0$/.test(trimmed)) return true;
  if (/^0\/[1-9]\d*(?:\s+(?:diffs?|differences?|mismatches?|deltas?|matched))?(?:\s*\([^)]*\))?$/i.test(trimmed)) return true;
  if (/^0\s+(?:diffs?|differences?|mismatches?|deltas?)(?:\s*\([^)]*\))?$/i.test(trimmed)) return true;
  if (/^0\s*\([^)]*\)$/.test(trimmed)) return true;
  return /^none(?:\s*\([^)]*\)|\s*$)/i.test(trimmed);
}

const isWaivedNone = (value: string): boolean => /^none(?:\s*\([^)]*\)|\s*$)/i.test(value.trim());

function hasWaiverCitation(value: string): boolean {
  const arrow = value.includes("->") ? "->" : value.includes("→") ? "→" : null;
  if (arrow === null) return false;
  const idx = value.indexOf(arrow);
  const delta = value.slice(0, idx).trim();
  const citation = value.slice(idx + arrow.length).trim();
  if (delta === "" || citation === "") return false;
  return KEY_REF.test(citation) || NAMED_REF.test(citation);
}

function parity(lines: ReadonlyArray<string>): string[] {
  const gaps: string[] = [];
  const modeVals = values(lines, "mode");
  let mode: (typeof PARITY_MODES)[number] | undefined;
  if (modeVals.length === 0) {
    gaps.push(missing("mode"));
  } else {
    const parsed = new Set<string>();
    const invalid: string[] = [];
    for (const v of modeVals) {
      const tok = firstWord(v);
      if ((PARITY_MODES as readonly string[]).includes(tok)) parsed.add(tok);
      else invalid.push(v);
    }
    if (invalid.length > 0) gaps.push(`'mode:' must be one of ${PARITY_MODES.join(", ")}`);
    else if (parsed.size > 1) gaps.push(`'mode:' names conflicting modes (${[...parsed].sort().join(", ")})`);
    else mode = [...parsed][0] as (typeof PARITY_MODES)[number];
  }
  if (values(lines, "corpus").length === 0) gaps.push(missing("corpus"));
  const diffVals = values(lines, "diff");
  if (diffVals.length === 0) gaps.push(missing("diff"));
  const nonZeroDiff = diffVals.some((v) => !isZeroDiff(v));
  const waivedVals = values(lines, "waived");
  if (waivedVals.length === 0) gaps.push(missing("waived"));
  if (mode === "identical") {
    if (nonZeroDiff) gaps.push("'diff:' must be 0 or none in identical mode");
    if (waivedVals.some((v) => !isWaivedNone(v))) gaps.push("'waived:' must be none in identical mode");
  } else if (mode === "redesign" && nonZeroDiff && waivedVals.length > 0) {
    if (waivedVals.some(isWaivedNone)) {
      gaps.push("'waived:' cannot be none when 'diff:' is non-zero in redesign mode");
    } else if (waivedVals.some((v) => !hasWaiverCitation(v))) {
      gaps.push("'waived:' must map each non-zero diff to a decision or issue reference ('<delta> -> <ref>')");
    }
  }
  if (values(lines, "tests-transferred").length === 0) gaps.push(missing("tests-transferred"));
  if (values(lines, "e2e").length === 0) gaps.push(missing("e2e"));
  return gaps;
}

const SHAPES: Readonly<Record<string, (lines: ReadonlyArray<string>) => string[]>> = {
  "zero-downtime": zeroDowntime,
  [FIRST_CONTACT]: firstContact,
  [DEPLOYED]: deployed,
  [PARITY]: parity,
};

/** Why a passing receipt for `gate` lacks its shape, or null (met, or the gate has no shape). */
export function shapeGap(gate: string, texts: ReadonlyArray<string>, bytes?: Uint8Array): string | null {
  const shape = SHAPES[gate];
  if (shape === undefined) return null;
  const gaps = shape(evidenceLines(texts, bytes));
  return gaps.length === 0 ? null : gaps.join("; ");
}
