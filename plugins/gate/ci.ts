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
  type GateProfile,
  type GateReceipt,
  type GatesCiSettings,
  type GatesOrgBundle,
  readDoctrine,
  renderBundle,
  ROUTING_PROFILES,
  type RoutingProfile,
} from "eris/gates-contract";
import { block, precondition } from "./failure";
import { effectiveClass } from "./floor";
import { evidenceLines } from "./shape";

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

const SCOPE_GATE = "understand-scope";
const PROFILE_LINE = /^\*{0,2}profile\*{0,2}:\s*\*{0,2}\s*(.+)$/i;
const KEBAB_NAME = /^[a-z0-9]+(-[a-z0-9]+)*$/;

/** Parse `profile: <name>` declarations from already-cleaned evidence lines (first kebab-case token, lowercased). */
export function parseProfileLines(lines: ReadonlyArray<string>): string[] {
  const names: string[] = [];
  for (const line of lines) {
    const m = PROFILE_LINE.exec(line);
    if (m === null) continue;
    const tok = m[1]!.trim().split(/[\s(:,;).—–]+/)[0]?.toLowerCase() ?? "";
    if (KEBAB_NAME.test(tok)) names.push(tok);
  }
  return names;
}

/**
 * Whether `candidate` is strictly stricter than `base`:
 * - when both are built-in routing work profiles (`ROUTING_PROFILES`: `spine` < `deep`), by rank;
 * - otherwise, when both exist in `profiles`, when `candidate` requires every gate `base` requires,
 *   forbids every gate `base` forbids, and strictly adds at least one required or forbidden gate.
 * Close profiles (e.g. `terminus`) and unknown custom names therefore never replace a work profile.
 */
export function profileStrictlyHigher(candidate: string, base: string, profiles: Readonly<Record<string, GateProfile>>): boolean {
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
  const coversReq = [...baseReq].every((g) => candReq.has(g));
  const coversForbid = [...baseForbid].every((g) => candForbid.has(g));
  return coversReq && coversForbid && (candReq.size > baseReq.size || candForbid.size > baseForbid.size);
}

export interface CiProfileInput {
  readonly issue: string;
  readonly policy: GateDoctrinePolicy | null | undefined;
  readonly profiles: Readonly<Record<string, GateProfile>>;
  /** Issue receipts ordered oldest-first by server `created_at` (tie-broken by listing order). */
  readonly receipts: ReadonlyArray<GateReceipt>;
  readonly receiptAt?: ReadonlyMap<GateReceipt, string> | undefined;
  /** Optional verified artifact bytes per `understand-scope` receipt, read only when its inline text evidence carries no `profile:` line. */
  readonly artifactBytes?: ReadonlyMap<GateReceipt, Uint8Array> | undefined;
  readonly proseCutoverAt?: string | undefined;
  readonly requireMandate?: boolean | undefined;
}

export interface ResolvedCiProfile {
  readonly name: string;
  readonly source: "default" | "understand-scope" | "escalate-on";
}

/**
 * Resolve the effective work profile for `eris gate ci`'s `profile` leg: starts from the active
 * posture's `profile_default` (default `spine`), raises to any stricter profile recorded on a
 * non-SKIPPED `understand-scope` receipt for `issue` (monotone: never lowers below `profile_default`
 * or an earlier escalation), and escalates to `deep` when `understand-scope`'s effective
 * `user_impact` matches `policy.escalate_on`.
 */
export function resolveCiProfile(input: CiProfileInput): ResolvedCiProfile {
  const defaultName = input.policy?.profile_default ?? "spine";
  let best: ResolvedCiProfile = { name: defaultName, source: "default" };
  const scopeReceipts = input.receipts.filter((r) => r.issue === input.issue && r.gate === SCOPE_GATE && r.verdict !== "SKIPPED");
  for (const r of scopeReceipts) {
    const inlineTexts = r.evidence.flatMap((e) => (e.kind === "text" ? [e.content] : []));
    let names = parseProfileLines(evidenceLines(inlineTexts));
    if (names.length === 0) {
      const bytes = input.artifactBytes?.get(r);
      if (bytes !== undefined) names = parseProfileLines(evidenceLines([], bytes));
    }
    for (const candidate of names) {
      if (profileStrictlyHigher(candidate, best.name, input.profiles)) {
        best = { name: candidate, source: "understand-scope" };
      }
    }
  }
  const escalateOn: ReadonlyArray<GateEscalation> = input.policy?.escalate_on ?? [];
  const scopeClassed = scopeReceipts.filter((r) => r.user_impact !== undefined);
  if (scopeClassed.length > 0 && escalateOn.length > 0) {
    const { cls } = effectiveClass(scopeClassed, {
      issue: input.issue,
      receiptAt: input.receiptAt,
      proseCutoverAt: input.proseCutoverAt,
      requireMandate: input.requireMandate,
    });
    if (cls !== undefined && cls !== "U0" && (escalateOn as readonly string[]).includes(cls)) {
      if (profileStrictlyHigher("deep", best.name, input.profiles)) {
        best = { name: "deep", source: "escalate-on" };
      }
    }
  }
  return best;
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
