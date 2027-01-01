/**
 * ci.ts — the pure core of `eris gate ci`: one required check driven by the org's hosted policy and
 * settings, never by a local doctrine file.
 *
 *   - `PullRequestEvent`: the fields of GitHub's `pull_request` event the check reads, decoded
 *     strictly (extra keys allowed), so a malformed event fails closed (`gate-ci-event-invalid`).
 *   - `issueKeyFrom`: the PR's issue key, from the head ref first, then the title.
 *   - `decideCi`: the route. A key runs the ticketed legs (profile when `check_profile_in_ci: on`,
 *     monotone, unlock); no key and an allowlisted author, or `untracked_prs: warn|allow`, runs
 *     the surfaces and monotone legs (no registered surface may change untracked, and no
 *     monotone-governed file — registry, vocabularies, review skills, or ratchets — may widen);
 *     no key under `block` fails `gate-issue-missing`.
 *   - `postureFromBundle`: the hosted bundle's doctrine, read as `readDoctrine` reads a file.
 *   - `getOnlyFetch`: the fetch the verb's one gateway endpoint is built on; a non-GET is refused
 *     before the network and reported to the caller, so the verb cannot write whatever the client exposes.
 */

import * as Schema from "effect/Schema";
import {
  decodeResult,
  type DoctrineRead,
  type GateDoctrinePolicy,
  type GateEscalation,
  gateMode,
  type GateMode,
  type GateProfile,
  type GateReceipt,
  type GatesCiSettings,
  type GatesOrgBundle,
  joinGateMode,
  readDoctrine,
  renderBundle,
  ROUTING_PROFILES,
  type RoutingProfile,
  sha256Hex,
} from "eris/gates-contract";
import { block, precondition, stop } from "./failure";
import { effectiveClass } from "./floor";
import { evidenceLines } from "./shape";
import { SCOPE_GATE } from "./slice";

export { SCOPE_GATE };

const Sha = Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/i, { expected: "a full 40-hex commit sha" }));

/** The `pull_request` event fields `gate ci` reads; every other key is allowed and ignored. */
export const PullRequestEvent = Schema.Struct({
  pull_request: Schema.Struct({
    number: Schema.optionalKey(Schema.Number.check(Schema.isInt(), Schema.isGreaterThanOrEqualTo(1))),
    title: Schema.String,
    head: Schema.Struct({ ref: Schema.String, sha: Sha }),
    base: Schema.Struct({ sha: Sha, repo: Schema.optionalKey(Schema.Struct({ full_name: Schema.String })) }),
    user: Schema.Struct({ login: Schema.String }),
  }),
});
export type PullRequestEvent = typeof PullRequestEvent.Type;

/** Stop with `gate-ci-event-invalid` naming `what`. */
export function eventInvalid(what: string): never {
  return precondition("gate-ci-event-invalid", what, 'Run gate ci on a pull_request event: --event "$GITHUB_EVENT_PATH" from a workflow triggered by pull_request.');
}

/** The event file's text, decoded, or `gate-ci-event-invalid` naming why. */
export function decodeEvent(where: string, text: string): PullRequestEvent {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return eventInvalid(`${where}: not JSON`);
  }
  const decoded = decodeResult(PullRequestEvent, raw);
  if (decoded._tag === "Success") return decoded.success;
  const first = decoded.failure.issues[0];
  return eventInvalid(`${where}: not a pull_request event (${first === undefined ? "undecodable" : `${first.path.join(".") || "event"}: ${first.message}`})`);
}

const REF_KEY = /(?:^|\/)([a-z]{2,5}-[0-9]+)(?:-|$)/i;
const TITLE_KEY = /\b([A-Z]{2,5}-[0-9]+)\b/;

/** Where a PR's issue key came from. */
export type KeySource = "ref" | "title" | "none";

/** The issue key and where it was read: the head ref's `<team>-<n>` segment first, then the title. */
export function issueKeyFrom(ref: string, title: string): { readonly key: string | null; readonly from: KeySource } {
  const r = REF_KEY.exec(ref);
  if (r !== null) return { key: r[1]!.toUpperCase(), from: "ref" };
  const t = TITLE_KEY.exec(title);
  return t !== null ? { key: t[1]!, from: "title" } : { key: null, from: "none" };
}

export type Leg = "profile" | "monotone" | "unlock" | "surfaces";

/** The route a PR takes: the ticketed legs, the untracked surfaces + monotone legs (with an optional WARN line), or a refusal. */
export type CiRoute =
  | { readonly kind: "ticketed"; readonly key: string; readonly legs: readonly Leg[] }
  | { readonly kind: "untracked"; readonly warn: string | null; readonly why: "bot" | "warn" | "allow"; readonly legs: readonly Leg[] }
  | { readonly kind: "missing" };

export function decideCi(input: { readonly key: string | null; readonly author: string; readonly ci: GatesCiSettings }): CiRoute {
  if (input.key !== null) {
    return { kind: "ticketed", key: input.key, legs: [...(input.ci.check_profile_in_ci === "on" ? (["profile"] as const) : []), "monotone", "unlock"] };
  }
  if (input.ci.bot_allowlist.includes(input.author)) return { kind: "untracked", warn: null, why: "bot", legs: ["surfaces", "monotone"] };
  switch (input.ci.untracked_prs) {
    case "block":
      return { kind: "missing" };
    case "warn":
      return {
        kind: "untracked",
        warn: "WARN gate ci: the PR names no issue key (untracked_prs: warn); only its surfaces and monotone bar are checked",
        why: "warn",
        legs: ["surfaces", "monotone"],
      };
    case "allow":
      return { kind: "untracked", warn: null, why: "allow", legs: ["surfaces", "monotone"] };
  }
}

export function issueMissing(ref: string, title: string): never {
  return precondition(
    "gate-issue-missing",
    `the PR names no issue key (head ref ${ref}, title ${JSON.stringify(title)}), and the org's untracked_prs is block`,
    "Put the issue key in the PR title (ABC-123: ...) or the branch name (<you>/abc-123-...); a title edit re-runs the check.",
  );
}

export interface UntrackedDoorHits {
  readonly reached?: readonly { readonly surface: string; readonly door: string }[] | undefined;
  readonly changed?: readonly string[] | undefined;
}

export function untrackedSurface(author: string, hits: readonly string[], doors: UntrackedDoorHits = {}): never {
  const reached = doors.reached ?? [];
  const changed = doors.changed ?? [];
  const parts: string[] = [];
  if (hits.length > 0) parts.push(`changes ${hits.length} path(s) on a registered surface or its registry: ${hits.join(", ")}`);
  if (reached.length > 0) parts.push(`reaches ${reached.length} linked door(s): ${reached.map((r) => `${r.door} (${r.surface})`).join(", ")}`);
  if (changed.length > 0) parts.push(`alters ${changed.length} linked door(s): ${changed.join(", ")}`);
  const detail = parts.length > 0 ? parts.join("; ") : "touches a registered surface";
  return precondition(
    "gate-ci-bot-surface",
    `the untracked PR by ${author} ${detail}`,
    "A surface change needs an issue: put its key in the PR title or branch so the ticketed legs (profile, monotone, unlock) run.",
  );
}

/** The hosted bundle's doctrine, read exactly as a pulled `doctrine.md` is. */
export function postureFromBundle(bundle: GatesOrgBundle): DoctrineRead {
  return readDoctrine(renderBundle(bundle)["doctrine.md"] ?? "");
}

/** The `understand-scope` escalation trigger that marks a change as a one-way door. */
export const ONE_WAY_DOOR_TRIGGER = "one-way-door" as const;

const PROFILE_LINE = /^[*_]{0,3}profile[*_]{0,3}:\s*(.+)$/i;
const TRIGGER_LINE = /^[*_]{0,3}triggers?[*_]{0,3}:\s*(.+)$/i;
const INLINE_TRIGGER = /(?:[\s(,;|—–]+|[\s(,;|—–]-+\s*)[*_]{0,3}triggers?[*_]{0,3}:\s*(.+)$/i;
const KEBAB_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Strip balanced `(...)` parentheticals iteratively and any trailing unmatched `)`. */
function stripParentheticals(s: string): string {
  let prev = s;
  for (;;) {
    const next = prev.replace(/\([^()]*\)/g, " ");
    if (next === prev) break;
    prev = next;
  }
  return prev.replace(/\)+$/g, "");
}

/** Parse kebab-case trigger tokens from the payload after `trigger:` / `triggers:`. */
function parseTriggerValue(raw: string): string[] {
  const withoutParens = stripParentheticals(raw);
  const head = (withoutParens.split(/—|–|\s+--?\s+|:|\./)[0] ?? "").trim().replace(/^[\s*_["']+|[\s*_\]["']+$/g, "");
  if (head === "") return [];
  const out: string[] = [];
  let sawAny = false;
  for (const part of head.split(/[,;+&|/]+/)) {
    const cleaned = part.replace(/^[\s*_["']+/, "");
    const tok = (cleaned.split(/\s+/)[0] ?? "").replace(/[*_\])"']+$/, "").toLowerCase();
    if (tok === "") continue;
    if (!sawAny && (tok === "none" || tok === "no")) return [];
    sawAny = true;
    if (KEBAB_NAME.test(tok)) out.push(tok);
  }
  return out;
}

/**
 * Parse held `trigger:` / `triggers:` declarations from already-cleaned evidence lines, including
 * standalone trigger lines and inline `profile: <name> — trigger: <triggers>` annotations.
 * Returns lowercased kebab-case trigger tokens; `trigger: none ...` / `trigger: no ...` yields none.
 */
export function parseTriggerLines(lines: ReadonlyArray<string>): string[] {
  const triggers: string[] = [];
  for (const line of lines) {
    const direct = TRIGGER_LINE.exec(line);
    if (direct !== null) {
      triggers.push(...parseTriggerValue(direct[1]!));
      continue;
    }
    const prof = PROFILE_LINE.exec(line);
    if (prof !== null) {
      const inline = INLINE_TRIGGER.exec(prof[1]!);
      if (inline !== null) triggers.push(...parseTriggerValue(inline[1]!));
    }
  }
  return triggers;
}

/** Parse `profile: <name>` declarations from already-cleaned evidence lines (first kebab-case token, lowercased, stripping surrounding Markdown emphasis). */
export function parseProfileLines(lines: ReadonlyArray<string>): string[] {
  const names: string[] = [];
  for (const line of lines) {
    const m = PROFILE_LINE.exec(line);
    if (m === null) continue;
    const raw = m[1]!.replace(/^[\s*_]+/, "");
    const tok = (raw.split(/[\s(:,;).—–]+/)[0] ?? "").replace(/[*_]+$/, "").toLowerCase();
    if (KEBAB_NAME.test(tok)) names.push(tok);
  }
  return names;
}

/** Verified inline text evidence on a non-SKIPPED `understand-scope` receipt; fails closed (`gate-check-failed`) if any text item does not match its recorded sha256 digest. */
export function verifiedScopeTexts(r: GateReceipt, issue: string): string[] {
  const texts: string[] = [];
  for (const [i, e] of r.evidence.entries()) {
    if (e.kind !== "text") continue;
    if (sha256Hex(e.content) !== e.sha256) {
      stop(
        block(
          "gate-check-failed",
          `${SCOPE_GATE} receipt on ${issue} has evidence[${i}] (text) that does not match its sha256`,
          `Inspect the ${SCOPE_GATE} receipt on ${issue}; tampered receipt evidence cannot establish the work profile.`,
          3,
        ),
      );
    }
    texts.push(e.content);
  }
  return texts;
}

const modeCovers = (a: GateMode, b: GateMode): boolean => joinGateMode(a, b) === a;

/**
 * Whether `candidate` is strictly stricter than `base`:
 * - when both are built-in routing work profiles (`ROUTING_PROFILES`: `spine` < `deep`), by rank;
 * - otherwise, when both exist in `profiles`, when `candidate` requires every gate `base` requires
 *   at an effective mode (including `policy.profile_gates`) at least as strict as `base`'s, forbids
 *   every gate `base` forbids, and strictly adds at least one required/forbidden gate or stricter
 *   effective gate mode.
 * Close profiles (e.g. `terminus`), custom profiles that lower a `profile_gates` raise on `base`,
 * and unknown custom names therefore never replace a work profile.
 */
export function profileStrictlyHigher(
  candidate: string,
  base: string,
  profiles: Readonly<Record<string, GateProfile>>,
  policy?: GateDoctrinePolicy | null | undefined,
): boolean {
  if (candidate === base) return false;
  const candIdx = ROUTING_PROFILES.indexOf(candidate as RoutingProfile);
  const baseIdx = ROUTING_PROFILES.indexOf(base as RoutingProfile);
  if (candIdx !== -1 && baseIdx !== -1) return candIdx > baseIdx;
  const candP = Object.hasOwn(profiles, candidate) ? profiles[candidate] : undefined;
  const baseP = Object.hasOwn(profiles, base) ? profiles[base] : undefined;
  if (candP === undefined || baseP === undefined) return false;
  const candReq = new Set(candP.require);
  const baseReq = new Set(baseP.require);
  const candForbid = new Set(candP.forbid);
  const baseForbid = new Set(baseP.forbid);
  let modeStricter = false;
  for (const g of baseReq) {
    if (!candReq.has(g)) return false;
    const candMode = gateMode(policy, g, candidate);
    const baseMode = gateMode(policy, g, base);
    if (!modeCovers(candMode, baseMode)) return false;
    if (candMode !== baseMode) modeStricter = true;
  }
  const coversForbid = [...baseForbid].every((g) => candForbid.has(g));
  return coversForbid && (candReq.size > baseReq.size || candForbid.size > baseForbid.size || modeStricter);
}

export interface CiProfileInput {
  readonly issue: string;
  readonly policy: GateDoctrinePolicy | null | undefined;
  readonly profiles: Readonly<Record<string, GateProfile>>;
  /** Issue receipts ordered oldest-first by server `created_at` (tie-broken by listing order). */
  readonly receipts: ReadonlyArray<GateReceipt>;
  readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
  /** Optional verified artifact bytes per `understand-scope` receipt, read only when its inline text evidence carries no `profile:` line (`null` records an unverifiable artifact and fails closed). */
  readonly artifactBytes?: ReadonlyMap<GateReceipt, Uint8Array | null> | undefined;
  readonly proseCutoverAt?: string | undefined;
  readonly requireMandate?: boolean | undefined;
}

export interface ResolvedCiProfile {
  readonly name: string;
  readonly source: "default" | "understand-scope" | "escalate-on";
  /** Every contributing profile (`profile_default`, accepted `understand-scope` escalations, and `"deep"` when `escalate_on` fires), so `profile_gates` raises join monotonically. */
  readonly profiles: readonly string[];
  /** Monotonic union of required gates across `profiles` (empty when `missing` is set). */
  readonly require: readonly string[];
  /** Monotonic union of forbidden gates across `profiles` (empty when `missing` is set). */
  readonly forbid: readonly string[];
  /** First contributing profile absent from `input.profiles`, when the org bundle omits a required default or escalated profile (caller fails closed with `gate-profile-unknown`). */
  readonly missing?: { readonly name: string; readonly source: "default" | "understand-scope" | "escalate-on" } | undefined;
}

/**
 * Resolve the effective work profile and monotonic gate set for `eris gate ci`'s `profile` leg:
 * starts from the active posture's `profile_default` (default `spine`), joins any stricter profile
 * recorded on a non-SKIPPED `understand-scope` receipt for `issue` (failing closed on tampered inline
 * text digests or unverifiable artifact bytes), and unconditionally joins `deep` when the issue's
 * effective `user_impact` (folded across all classed receipts on `issue`) matches `policy.escalate_on`
 * (failing closed if `deep` is absent from `profiles`).
 */
export function resolveCiProfile(input: CiProfileInput): ResolvedCiProfile {
  const defaultName = input.policy?.profile_default ?? "spine";
  const active: Array<{ readonly name: string; readonly source: "default" | "understand-scope" | "escalate-on" }> = [{ name: defaultName, source: "default" }];
  let best: { readonly name: string; readonly source: "default" | "understand-scope" | "escalate-on" } = active[0]!;
  const scopeReceipts = input.receipts.filter((r) => r.issue === input.issue && r.gate === SCOPE_GATE && r.verdict !== "SKIPPED");
  for (const r of scopeReceipts) {
    const inlineTexts = verifiedScopeTexts(r, input.issue);
    let names = parseProfileLines(evidenceLines(inlineTexts));
    if (names.length === 0) {
      if (input.artifactBytes !== undefined) {
        const bytes = input.artifactBytes.get(r);
        if (bytes === null || bytes === undefined) {
          stop(
            block(
              "gate-check-failed",
              `${SCOPE_GATE} receipt on ${input.issue} carries no inline profile: line and its artifact bytes could not be verified`,
              `Re-record ${SCOPE_GATE} on ${input.issue} with an inline 'profile: <name>' evidence line or a stored artifact copy.`,
              3,
            ),
          );
        }
        names = parseProfileLines(evidenceLines([], bytes));
      }
    }
    for (const candidate of names) {
      if (profileStrictlyHigher(candidate, defaultName, input.profiles, input.policy)) {
        if (!active.some((a) => a.name === candidate)) {
          active.push({ name: candidate, source: "understand-scope" });
        }
        if (best.name === defaultName || profileStrictlyHigher(candidate, best.name, input.profiles, input.policy)) {
          best = { name: candidate, source: "understand-scope" };
        }
      }
    }
  }
  const escalateOn: ReadonlyArray<GateEscalation> = input.policy?.escalate_on ?? [];
  const classed = input.receipts.filter((r) => r.issue === input.issue && r.user_impact !== undefined);
  if (classed.length > 0 && escalateOn.length > 0) {
    const { cls } = effectiveClass(classed, {
      issue: input.issue,
      receiptAt: input.receiptAt,
      proseCutoverAt: input.proseCutoverAt,
      requireMandate: input.requireMandate,
    });
    if (cls !== undefined && cls !== "U0" && (escalateOn as readonly string[]).includes(cls)) {
      if (!active.some((a) => a.name === "deep")) {
        active.push({ name: "deep", source: "escalate-on" });
        best = { name: "deep", source: "escalate-on" };
      }
    }
  }
  const profiles = active.map((a) => a.name);
  const missing = active.find((a) => !Object.hasOwn(input.profiles, a.name));
  if (missing !== undefined) {
    return { name: best.name, source: best.source, profiles, require: [], forbid: [], missing };
  }
  const reqSeen = new Set<string>();
  const require: string[] = [];
  const forbidSeen = new Set<string>();
  const forbid: string[] = [];
  for (const a of active) {
    const p = input.profiles[a.name]!;
    for (const g of p.require) {
      if (!reqSeen.has(g)) {
        reqSeen.add(g);
        require.push(g);
      }
    }
    for (const g of p.forbid) {
      if (!forbidSeen.has(g)) {
        forbidSeen.add(g);
        forbid.push(g);
      }
    }
  }
  return { name: best.name, source: best.source, profiles, require, forbid };
}

/** A request the GET-only fetch refused: its method and its URL without the query. */
export interface WriteRefusal {
  readonly method: string;
  readonly url: string;
}

/** The `gate-ci-write-refused` block for `r`. */
export const writeRefused = (r: WriteRefusal) =>
  block(
    "gate-ci-write-refused",
    `gate ci refused a ${r.method} to ${r.url}: it reads the gateway and writes nothing`,
    "Report it: a gate ci leg tried to write. The check's client is GET-only, and nothing was sent.",
    3,
  );

/**
 * `inner` (default the global fetch) for GET only: any other method is told to `onRefuse` and rejected
 * without calling `inner`. The gates client reads any rejection as unreachable, so the caller keeps
 * what `onRefuse` was told and stops with `gate-ci-write-refused` itself.
 */
// lift-candidate: read-only-http — refuse non-GET before the network
export function getOnlyFetch(inner: typeof globalThis.fetch | undefined, onRefuse: (method: string, url: string) => void): typeof globalThis.fetch {
  const base = inner ?? globalThis.fetch;
  const guarded = (input: Parameters<typeof globalThis.fetch>[0], init?: Parameters<typeof globalThis.fetch>[1]): Promise<Response> => {
    const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
    if (method !== "GET") {
      const url = (input instanceof Request ? input.url : String(input)).split("?")[0]!;
      onRefuse(method, url);
      return Promise.reject(new Error(`gate ci refused a ${method} to ${url}`));
    }
    return base(input, init);
  };
  return guarded as typeof globalThis.fetch;
}
