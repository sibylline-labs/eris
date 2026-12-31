/**
 * checks.ts — the check definitions for `eris doctor`:
 *   - `usage.*` (scope: `"usage"`): offline AI-agent quota, prompt, context,
 *     thrash, and project scaffolding checks over local Claude transcripts.
 *   - `install.*` (scope: `"machine"`): env overrides and `~/.eris/yaks.json`
 *     permissions (quietly local-only when the user has never signed in).
 *   - `loop.capacity` (scope: `"machine"`): this machine's loops against its cap, and each Rex host's.
 *   - `identity.*`, `bus.*` & `repo.*` (scope: `"org"` | `"repo"`): run only when
 *     signed in or inside an `eris.yaml` repo.
 */

import { basename, join } from "node:path";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ErisError, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema, type OrgId } from "@sibylline-labs/hera/core";
import {
  type CredentialOutcome,
  nearestErisYaml,
  readEnv,
  resolveOrgSelectionSync,
  type RunResult,
  tokenOrg,
  type UpdateStatus,
  type YaksFileConfig,
  yaksTokenSource,
} from "../../src/cli/gateway";
import { modelTier, type UsageDigest } from "./usage";

export type Scope = "usage" | "machine" | "org" | "repo";
export type Status = "pass" | "warn" | "fail";

export interface NeedsInput {
  readonly action: string;
  readonly link?: string;
}

export interface Finding {
  readonly status: Status;
  readonly summary: string;
  readonly evidence: readonly string[];
  readonly fix?: string;
  readonly needsInput?: NeedsInput;
  readonly repairable?: true;
}

export interface FileStat {
  readonly mode: number;
  readonly isSymlink: boolean;
}

export interface OrgRef {
  readonly id: OrgId;
  readonly isDefault: boolean;
}

export interface WhoamiInfo {
  readonly orgId: OrgId;
  readonly role?: string;
}

export interface OrgFacts extends OrgRef {
  readonly whoami: Result.Result<WhoamiInfo, string>;
}

export interface DoctorDeps {
  readonly runVerb: (argv: readonly string[], opts: { readonly env: Record<string, string | undefined>; readonly timeoutMs: number; readonly cwd?: string }) => Promise<RunResult>;
  readonly stat: (path: string) => FileStat | null;
  readonly chmod: (path: string, mode: number) => void;
  readonly yaks: () => CredentialOutcome<YaksFileConfig, "yak-config-permissive" | "yak-config-malformed">;
  readonly usage: () => UsageDigest;
  /** The update status of this build, looked up when the cache is stale. */
  readonly update: () => Promise<UpdateStatus>;
  readonly now: () => Date;
  readonly home: string;
  readonly cwd: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

export interface CheckCtx {
  readonly deps: DoctorDeps;
  readonly org: OrgFacts | null;
}

export interface Repair {
  readonly describe: (finding: Finding) => string;
  readonly apply: (c: CheckCtx) => Effect.Effect<void, ErisError>;
}

export interface Check {
  readonly id: string;
  readonly surface: string;
  readonly scope: Scope;
  readonly run: (c: CheckCtx) => Effect.Effect<Finding>;
  readonly repair?: Repair;
}

const pass = (summary: string, evidence: readonly string[] = []): Finding => ({ status: "pass", summary, evidence });
const fmtK = (n: number): string => (n >= 1000 ? `${Math.round(n / 1000)}k` : `${n}`);
const modeOf = (mode: number): string => `0${(mode & 0o777).toString(8)}`;
const decodeOrgId = HeraSchema.decodeResult(HeraSchema.OrgId);

export const SIGN_IN_URL = "https://dash.sibylline.group/device";
const OVERRIDES = ["ERIS_YAKS_TOKEN", "ERIS_YAKS_URL", "ERIS_ORG"] as const;
const yaksPath = (deps: DoctorDeps) => join(deps.home, ".eris", "yaks.json");

/** The orgs `~/.eris/yaks.json` signs this machine in to, default first. */
export function signedInOrgs(deps: DoctorDeps): OrgRef[] {
  const file = deps.yaks();
  if ("reason" in file) return [];
  const out: OrgRef[] = [];
  const def = tokenOrg(file.value.token);
  const ids = [...(def !== null ? [def] : []), ...Object.keys(file.value.orgs ?? {}).sort().filter((id) => id !== def)];
  for (const raw of ids) {
    const parsed = decodeOrgId(raw);
    if (Result.isSuccess(parsed)) out.push({ id: parsed.success, isDefault: raw === def });
  }
  return out;
}

// --- Usage checks (offline, zero-account, zero-Linear) -------------------------------------------

const usageModelOverkill: Check = {
  id: "usage.model-overkill",
  surface: "usage",
  scope: "usage",
  run: (c) =>
    Effect.sync((): Finding => {
      const u = c.deps.usage();
      const defaultHeavy = u.settings.defaultModel !== null && modelTier(u.settings.defaultModel) === "heavy";
      const maxEffort = u.settings.effortLevel !== null && /max|high/i.test(u.settings.effortLevel);
      if (u.sessionsScanned === 0 && !defaultHeavy) {
        return pass(`no local Claude sessions found in the last ${u.days} day(s)`);
      }

      const evidence: string[] = [];
      for (const m of u.models.slice(0, 4)) {
        evidence.push(`${m.model} (${m.tier}): ${m.turns} turns, ${m.sharePct}% of quota burn${m.fastTurns > 0 ? `, ${m.fastTurns} fast-mode turns` : ""}`);
      }
      if (u.heavyRoutineTurns > 0) {
        evidence.push(`${u.heavyRoutineTurns} heavy-model turn(s) produced short routine replies (<600 output tokens)`);
      }
      if (defaultHeavy) {
        evidence.push(`~/.claude/settings.json pins default model to ${u.settings.defaultModel}`);
      }
      if (maxEffort || u.settings.alwaysThinking) {
        evidence.push(`settings enable high thinking effort (effortLevel=${u.settings.effortLevel ?? "default"}, alwaysThinking=${u.settings.alwaysThinking})`);
      }

      const severe = u.heavySharePct >= 75 || (defaultHeavy && u.heavySharePct >= 50) || u.fastTurns >= 10;
      const moderate = u.heavySharePct >= 45 || defaultHeavy || u.fastTurns > 0 || (maxEffort && u.heavyRoutineTurns >= 10);

      if (severe) {
        return {
          status: "fail",
          summary: `${u.heavySharePct}% of recent quota burn went to heavy/max models${u.fastTurns > 0 ? ` (${u.fastTurns} fast-mode turns)` : ""}`,
          evidence,
          fix: "Switch your default model to Sonnet with medium effort for everyday edits, and switch up to Opus/Fable only for hard architecture or stuck bugs.",
        };
      }
      if (moderate) {
        return {
          status: "warn",
          summary: `heavy model or high-effort defaults are driving ${u.heavySharePct}% of recent quota burn`,
          evidence,
          fix: "Use Sonnet for routine tweaks and reserve heavy/max models for complex planning or debugging.",
        };
      }
      return pass(`model mix looks balanced (${u.heavySharePct}% heavy-tier burn across ${u.totalTurns} turns)`, evidence.slice(0, 2));
    }),
};

const usageMarathonSessions: Check = {
  id: "usage.marathon-sessions",
  surface: "usage",
  scope: "usage",
  run: (c) =>
    Effect.sync((): Finding => {
      const u = c.deps.usage();
      if (u.sessionsScanned === 0) return pass("no recent sessions to check for context bloat");
      const marathons = u.topSessions.filter(
        (s) => s.turns >= 30 || s.compactions >= 1 || s.peakContext - s.baselineContext >= 80_000 || (s.peakContext >= 150_000 && s.turns >= 10),
      );
      if (u.marathonSessions === 0) {
        return pass(`sessions stay compact across ${u.sessionsScanned} recent session(s)`);
      }

      const evidence = marathons.slice(0, 3).map(
        (s) => `${s.project}: ${s.turns} turns, peak ${fmtK(s.peakContext)} tokens, ${s.compactions} compaction(s), ${s.sharePct}% of total burn`,
      );
      const status: Status = u.marathonSharePct >= 55 || u.totalCompactions >= 3 ? "fail" : "warn";
      return {
        status,
        summary: `${u.marathonSessions} long session(s) caused ${u.marathonSharePct}% of your quota burn (${u.totalCompactions} compaction(s))`,
        evidence,
        fix: "After finishing one feature or reaching ~25-30 turns, ask Claude to write a short HANDOFF.md and start a fresh chat with 'read HANDOFF.md'.",
      };
    }),
};

const usageCacheChurn: Check = {
  id: "usage.cache-churn",
  surface: "usage",
  scope: "usage",
  run: (c) =>
    Effect.sync((): Finding => {
      const u = c.deps.usage();
      if (u.sessionsScanned === 0) return pass("no recent sessions to check for cache churn");
      if (u.coldCacheWrites < 3 && u.coldCacheSharePct < 15) {
        return pass(`prompt cache reuse looks healthy (${u.coldCacheWrites} mid-session cold rewrite(s))`);
      }
      const offenders = u.topSessions.filter((s) => s.coldCacheWrites > 0).slice(0, 3);
      const evidence = [
        `${u.coldCacheWrites} mid-session cold cache rewrite(s) (>=15k tokens) accounted for ${u.coldCacheSharePct}% of total burn`,
        ...offenders.map((s) => `${s.project}: ${s.coldCacheWrites} cold rewrite(s), peak ${fmtK(s.peakContext)} tokens`),
      ];
      const status: Status = u.coldCacheSharePct >= 30 || u.coldCacheWrites >= 12 ? "fail" : "warn";
      return {
        status,
        summary: `${u.coldCacheWrites} mid-session cache rewrites burned ${u.coldCacheSharePct}% of your quota`,
        evidence,
        fix: "When returning to a large chat after a break (especially from mobile), ask for a short HANDOFF.md or start a fresh chat instead of paying full cache rebuild on 100k+ history.",
      };
    }),
};

const usageContextTax: Check = {
  id: "usage.context-tax",
  surface: "usage",
  scope: "usage",
  run: (c) =>
    Effect.sync((): Finding => {
      const u = c.deps.usage();
      const issues: string[] = [];
      if (u.medianBaselineContext >= 40_000) {
        issues.push(`median turn-1 baseline context is ${fmtK(u.medianBaselineContext)} tokens before your first message`);
      }
      if (u.settings.mcpServerCount >= 6) {
        issues.push(`${u.settings.mcpServerCount} MCP servers configured (${u.settings.mcpSources.join(", ")})`);
      }
      if (u.oversizedToolResults >= 3) {
        issues.push(`${u.oversizedToolResults} oversized tool result(s) (>=12k chars) were dumped raw into chat context`);
      }
      if (issues.length === 0) {
        return pass(
          `startup context and tool outputs look lean (median turn-1 ${fmtK(u.medianBaselineContext)} tokens, ${u.settings.mcpServerCount} MCP server(s))`,
        );
      }
      const status: Status = u.medianBaselineContext >= 70_000 || u.oversizedToolResults >= 10 ? "fail" : "warn";
      return {
        status,
        summary: `high per-turn context tax (turn-1 ${fmtK(u.medianBaselineContext)} tokens, ${u.settings.mcpServerCount} MCP server(s), ${u.oversizedToolResults} huge tool dumps)`,
        evidence: issues,
        fix: "Disable MCP servers you are not using on this project, and instruct Claude to filter or tail verbose build/log commands instead of dumping full logs.",
      };
    }),
};

const usageThrashLoops: Check = {
  id: "usage.thrash-loops",
  surface: "usage",
  scope: "usage",
  run: (c) =>
    Effect.sync((): Finding => {
      const u = c.deps.usage();
      if (u.sessionsScanned === 0) return pass("no recent sessions to check for retry loops");
      const errorRatePct = u.toolResults > 0 ? Math.round((u.toolErrors / u.toolResults) * 100) : 0;
      const correctionRatePct = u.totalHumanPrompts > 0 ? Math.round((u.correctionPrompts / u.totalHumanPrompts) * 100) : 0;

      const evidence: string[] = [];
      for (const s of u.topSessions.filter((x) => x.maxSameFileEdits >= 5).slice(0, 3)) {
        evidence.push(`${s.project}: ${s.thrashedFile ?? "a file"} was edited ${s.maxSameFileEdits} times in one session`);
      }
      if (u.correctionPrompts >= 3 && correctionRatePct >= 10) {
        evidence.push(`${u.correctionPrompts} of ${u.totalHumanPrompts} prompts (${correctionRatePct}%) were retry/correction messages ("still broken", "try again", "undo")`);
      }
      if (u.toolErrors >= 5 && errorRatePct >= 15) {
        evidence.push(`${u.toolErrors} of ${u.toolResults} tool calls (${errorRatePct}%) returned errors`);
      }

      if (evidence.length === 0) {
        return pass(`low edit churn and retry rate across ${u.sessionsScanned} session(s)`);
      }
      const status: Status = u.thrashSessions >= 2 || correctionRatePct >= 30 ? "fail" : "warn";
      return {
        status,
        summary: `detected retry/thrash loops in ${u.thrashSessions} session(s) (${u.correctionPrompts} correction prompt(s), ${errorRatePct}% tool errors)`,
        evidence,
        fix: "Add a CLAUDE.md rule requiring a 3-bullet plan before multi-file edits, running the build/game check before claiming 'fixed', and stopping to re-plan after 2 failed attempts.",
      };
    }),
};

const usageProjectScaffolding: Check = {
  id: "usage.project-scaffolding",
  surface: "usage",
  scope: "usage",
  run: (c) =>
    Effect.sync((): Finding => {
      const u = c.deps.usage();
      const missing = u.topProjects.filter((p) => p.path !== null && !p.hasClaudeMd);
      const bloated = u.topProjects.filter((p) => p.hasClaudeMd && p.claudeMdLines > 350);
      const noGit = u.topProjects.filter((p) => p.path !== null && !p.hasGit && p.largestSourceLines > 0);
      const noLintOrCheck = u.topProjects.filter(
        (p) => p.path !== null && p.largestSourceLines > 0 && !p.hasLinter && !p.hasTypecheck && !p.hasVerifyScript,
      );
      const monoliths = u.topProjects.filter((p) => p.largestSourceLines >= 800 && p.largestSourceFile !== null);

      const evidence: string[] = [];
      for (const p of missing.slice(0, 3)) {
        evidence.push(`${p.name} (${p.quotaSharePct}% of burn) has no CLAUDE.md — every new chat re-discovers the codebase`);
      }
      for (const p of bloated.slice(0, 2)) {
        evidence.push(`${p.name} has a ${p.claudeMdLines}-line CLAUDE.md loaded on every single turn`);
      }
      for (const p of noGit.slice(0, 2)) {
        evidence.push(`${p.name} has no git repository — broken edits have no one-step rollback safety net`);
      }
      for (const p of noLintOrCheck.slice(0, 2)) {
        evidence.push(`${p.name} has no linter, typecheck, or verify script — Claude relies on manual trial and error`);
      }
      for (const p of monoliths.slice(0, 2)) {
        evidence.push(`${p.name}: ${p.largestSourceFile} is ${p.largestSourceLines} lines — giant files burn quota and invite regressions`);
      }
      if (!u.settings.hasSessionGuardHook && u.sessionsScanned > 0) {
        evidence.push("no local session-guard hook installed in ~/.claude/settings.json to warn Claude before context bloats or loops");
      }
      if (evidence.length === 0) {
        return pass("top projects have concise CLAUDE.md guidance, lint/verify harness, and session guardrails in place");
      }
      return {
        status: "warn",
        summary: `${missing.length > 0 ? `${missing.length} top project(s) lack CLAUDE.md` : "project harness and agent guardrails can be tightened"}`,
        evidence,
        fix: "Add a concise (<100-line) CLAUDE.md, wire a fast lint/typecheck `check` command (plus git checkpoints), and install the local eris-doctor guard hook.",
      };
    }),
};

// --- Machine / Org / Repo checks (zero-nag when not signed in) -----------------------------------

const installEnvOverrides: Check = {
  id: "install.env-overrides",
  surface: "install",
  scope: "machine",
  run: (c) =>
    Effect.sync((): Finding => {
      const set = OVERRIDES.filter((k) => (readEnv(c.deps.env, k) ?? "") !== "");
      const file = c.deps.yaks();
      const fileHolds = "value" in file && (file.value.token !== undefined || Object.keys(file.value.orgs ?? {}).length > 0);
      if (set.length === 0) return pass("no ERIS_YAKS_TOKEN, ERIS_YAKS_URL or ERIS_ORG overrides the signed-in file");
      if (!fileHolds) return pass(`${set.join(", ")} set; ~/.eris/yaks.json holds no sign-in for them to override`);
      return {
        status: "warn",
        summary: `${set.join(", ")} ${set.length === 1 ? "is" : "are"} set while ~/.eris/yaks.json holds a sign-in`,
        evidence: set.map((k) => `${k} is set (value not shown)`),
        fix: `Unset ${set.join(" and ")} unless you mean every eris command to act on it.`,
      };
    }),
};

const installUpdateAvailable: Check = {
  id: "install.update-available",
  surface: "install",
  scope: "machine",
  run: (c) =>
    Effect.promise(async (): Promise<Finding> => {
      const s = await c.deps.update();
      if (s.skipped === "dev-build" || s.skipped === "local-build") return pass(`eris ${s.current} is a source or local build; there is no release to compare it with`);
      if (s.skipped !== null) return pass(`update check is off (${s.skipped === "ci" ? "CI is set" : "ERIS_NO_UPDATE_CHECK is set"})`);
      if (s.available) {
        return {
          status: "warn",
          summary: `eris ${s.current} is behind the latest release ${s.latest}`,
          evidence: [`checked ${s.checkedAt}`],
          fix: `Run: ${s.command}`,
        };
      }
      if (s.latest === null) return pass(`could not learn the latest release (${s.error ?? "no answer"}); eris ${s.current} is not known to be stale`);
      return pass(`eris ${s.current} is the latest release`);
    }),
};

const installTokenFileMode: Check = {
  id: "install.token-file-mode",
  surface: "install",
  scope: "machine",
  run: (c) =>
    Effect.sync((): Finding => {
      const path = yaksPath(c.deps);
      const st = c.deps.stat(path);
      if (st === null) {
        if (yaksTokenSource({}, { ...c.deps.env }) === "env") return pass(`no ${path}; ERIS_YAKS_TOKEN signs this machine in`);
        return pass("local-only mode (not signed in to an org — no account required for usage checks)");
      }
      if (st.isSymlink) {
        return {
          status: "warn",
          summary: `${path} is a symlink; doctor checks and repairs only a real file`,
          evidence: [`its target is mode ${modeOf(st.mode)}`],
          fix: "Replace the link with the file it points at, then run `eris doctor` again.",
        };
      }
      if ((st.mode & 0o777) !== 0o600) {
        return {
          status: "fail",
          summary: `${path} is mode ${modeOf(st.mode)}; it holds bearer tokens and must be 0600`,
          evidence: [],
          fix: `Run \`eris doctor --fix\`, or chmod 600 ${path}.`,
          repairable: true,
        };
      }
      const file = c.deps.yaks();
      if ("reason" in file) {
        return { status: "fail", summary: `${path} does not read (${file.slug})`, evidence: [file.reason], fix: "Sign in again to rewrite it: `eris login`." };
      }
      return pass(`${path} is mode 0600`);
    }),
  repair: {
    describe: () => "chmod 0600 ~/.eris/yaks.json",
    apply: (c) =>
      c.deps.stat(yaksPath(c.deps))?.isSymlink !== false
        ? Effect.fail(
            ErisError.operational("doctor-repair-failed", {
              what: `${yaksPath(c.deps)} is no longer a regular file, so it was not chmodded`,
              fix: "Run eris doctor again to see its state",
              docs: "docs/ERRORS.md#doctor-repair-failed",
            }),
          )
        : Effect.try({
            try: () => c.deps.chmod(yaksPath(c.deps), 0o600),
            catch: (cause) =>
              ErisError.operational("doctor-repair-failed", {
                what: `chmod 0600 ${yaksPath(c.deps)} failed: ${cause instanceof Error ? cause.message : String(cause)}`,
                fix: `chmod 600 ${yaksPath(c.deps)} by hand`,
                docs: "docs/ERRORS.md#doctor-repair-failed",
              }),
          }),
  },
};

const identityToken: Check = {
  id: "identity.token",
  surface: "identity",
  scope: "org",
  run: (c) =>
    fn("Doctor.identityToken")(function* (): Generator<never, Finding> {
      const org = c.org!;
      if (Result.isFailure(org.whoami)) {
        return {
          status: "fail",
          summary: `could not confirm who this machine is to org ${org.id}`,
          evidence: [org.whoami.failure],
          needsInput: { action: `sign this machine in to org ${org.id} again: \`eris login\``, link: SIGN_IN_URL },
        };
      }
      const w = org.whoami.success;
      if (w.orgId !== org.id) {
        return {
          status: "fail",
          summary: `the bearer signed in for org ${org.id} acts as org ${w.orgId}`,
          evidence: [],
          needsInput: { action: `sign this machine in to org ${org.id} again: \`eris login\``, link: SIGN_IN_URL },
        };
      }
      return pass(`signed in to org ${org.id}${w.role !== undefined ? ` as ${w.role}` : ""}${org.isDefault ? " (default)" : ""}`);
    })(),
};

const BUS_STATUS_TIMEOUT_MS = 10_000;
/** The part of `eris bus status --output json` this check reads; `hub_contested` is there only while two machines share an id. */
const BusStatusJson = Schema.Struct({ hub_contested: Schema.optionalKey(Schema.Struct({ since: Schema.String })) });
const decodeBusStatus = HeraSchema.decodeResult(Schema.fromJsonString(BusStatusJson));

const busMachineId: Check = {
  id: "bus.machine-id",
  surface: "bus",
  scope: "org",
  run: (c) =>
    Effect.promise(async (): Promise<Finding> => {
      const org = c.org!;
      const res = await c.deps.runVerb(["bus", "status", "--output", "json"], {
        env: { ...c.deps.env, ERIS_ORG: org.id },
        timeoutMs: BUS_STATUS_TIMEOUT_MS,
        cwd: c.deps.cwd,
      });
      if (res.kind !== "ok") return pass(`no running bus daemon answered for org ${org.id}, so its machine id was not checked`);
      const status = decodeBusStatus(res.stdout.toString("utf8"));
      if (Result.isFailure(status)) return pass(`the bus daemon for org ${org.id} gave a status doctor does not read, so its machine id was not checked`);
      const contested = status.success.hub_contested;
      if (contested === undefined) return pass(`no other machine uses this machine's bus id in org ${org.id}`);
      return {
        status: "fail",
        summary: `another machine connects to the bus with this machine's id in org ${org.id}, so both miss events`,
        evidence: [`each has been replacing the other's connection since ${contested.since}`, "usual cause: one was restored from a backup of the other, or cloned from its disk"],
        fix: `On the copy, run: ${org.isDefault ? "" : `ERIS_ORG=${org.id} `}eris bus run --new-machine-id --detach`,
      };
    }),
};

/** Longer than `loop capacity` gives a host that does not answer. */
const CAPACITY_TIMEOUT_MS = 60_000;
/** The part of `eris loop capacity --output json` this check reads. */
const CapacityJson = Schema.Struct({
  hosts: Schema.Array(
    Schema.Struct({
      host: Schema.String,
      loops: Schema.optionalKey(Schema.Number),
      max_loops: Schema.optionalKey(Schema.Number),
      memory: Schema.optionalKey(Schema.NullOr(Schema.String)),
      skipped: Schema.optionalKey(Schema.String),
    }),
  ),
});
const decodeCapacity = HeraSchema.decodeResult(Schema.fromJsonString(CapacityJson));

const loopCapacity: Check = {
  id: "loop.capacity",
  surface: "loop",
  scope: "machine",
  run: (c) =>
    Effect.promise(async (): Promise<Finding> => {
      const res = await c.deps.runVerb(["loop", "capacity", "--host", "all", "--output", "json"], { env: { ...c.deps.env }, timeoutMs: CAPACITY_TIMEOUT_MS, cwd: c.deps.cwd });
      if (res.kind === "exit" && res.stderr.toString("utf8").includes("\nslug: loop-hosts-invalid\n")) {
        return { status: "fail", summary: "~/.eris/hosts.json cannot be used, so no loop can be placed with --host auto", evidence: [res.stderr.toString("utf8").split("\n")[0]!.replace(/^ERROR /, "")], fix: "Correct ~/.eris/hosts.json (docs/LOOP.md#capacity shows its shape), or remove it." };
      }
      const reply = res.kind === "ok" ? decodeCapacity(res.stdout.toString("utf8")) : null;
      if (reply === null || Result.isFailure(reply)) return pass("'eris loop capacity' did not answer, so no machine's loops were counted");
      // A sleeping or full host is ordinary, so it is told and never a warning.
      return pass(
        "loops running on this machine and each Rex host",
        reply.success.hosts.map((h) => (h.skipped !== undefined ? `${h.host}: not measured: ${h.skipped}` : `${h.host}: ${h.loops} of ${h.max_loops} loops${h.memory ? `, memory ${h.memory}` : ""}`)),
      );
    }),
};

const identityRepoOrg: Check = {
  id: "identity.repo-org",
  surface: "identity",
  scope: "repo",
  run: (c) =>
    fn("Doctor.repoOrg")(function* (): Generator<never, Finding> {
      const envCopy = { ...c.deps.env };
      const sel = resolveOrgSelectionSync(envCopy, c.deps.cwd, c.deps.home);
      if ("reason" in sel) {
        return { status: "fail", summary: `this directory's org selector is unusable (${sel.slug})`, evidence: [sel.reason], fix: `${sel.fix}.` };
      }
      const trackerSel = resolveOrgSelectionSync(envCopy, c.deps.cwd, c.deps.home, { surface: "tracker" });
      if ("reason" in trackerSel) {
        return { status: "fail", summary: `this directory's tracker org selector is unusable (${trackerSel.slug})`, evidence: [trackerSel.reason], fix: `${trackerSel.fix}.` };
      }
      const signed = signedInOrgs(c.deps);
      const s = sel.value;
      const t = trackerSel.value;
      const trackerClause = (() => {
        if (t.source !== "eris.yaml" || t.field !== "repo.tracker_org") return { ok: true as const, note: "" };
        const tWhy = `repo.tracker_org in ${t.path}`;
        if (!signed.some((o) => o.id === t.org)) {
          return {
            ok: false as const,
            finding: {
              status: "fail" as const,
              summary: `tracker verbs act as org ${t.org} (from ${tWhy}), which this machine is not signed in to`,
              evidence: [`signed in: ${signed.length === 0 ? "none" : signed.map((o) => o.id).join(", ")}`],
              needsInput: { action: `sign in as a member of org ${t.org}: \`eris login\``, link: SIGN_IN_URL },
            },
          };
        }
        return { ok: true as const, note: t.org === s.org ? "" : `; tracker verbs act as org ${t.org} (from ${tWhy})` };
      })();
      if (s.org === null) {
        if (!trackerClause.ok) return trackerClause.finding;
        const def = signed.find((o) => o.isDefault);
        return pass(`acts as the default org${def !== undefined ? ` ${def.id}` : ""} (no ERIS_ORG, no repo.org)${trackerClause.note}`);
      }
      const why = s.source === "env" ? "ERIS_ORG" : `repo.org in ${s.path}`;
      if (!signed.some((o) => o.id === s.org)) {
        return {
          status: "fail",
          summary: `acts as org ${s.org} (from ${why}), which this machine is not signed in to`,
          evidence: [`signed in: ${signed.length === 0 ? "none" : signed.map((o) => o.id).join(", ")}`],
          needsInput: { action: `sign in as a member of org ${s.org}: \`eris login\``, link: SIGN_IN_URL },
        };
      }
      if (!trackerClause.ok) return trackerClause.finding;
      return pass(`acts as org ${s.org} (from ${why})${trackerClause.note}`);
    })(),
};

const repoErisYaml: Check = {
  id: "repo.eris-yaml",
  surface: "repo",
  scope: "repo",
  run: (c) =>
    Effect.promise(async (): Promise<Finding> => {
      const found = await nearestErisYaml(c.deps.cwd);
      if (found === undefined) return pass("no eris manifest governs this directory");
      if (!found.ok) {
        return {
          status: "fail",
          summary: `${found.path} could not be read or parsed`,
          evidence: [found.error],
          fix: `Fix ${found.path} (docs/CONFIG.md): one manifest per directory, and one that parses.`,
        };
      }
      return pass(`${basename(found.path)} parses cleanly (${found.path})`);
    }),
};

export const USAGE_CHECKS: readonly Check[] = [
  usageModelOverkill,
  usageMarathonSessions,
  usageCacheChurn,
  usageContextTax,
  usageThrashLoops,
  usageProjectScaffolding,
];

export const INFRA_CHECKS: readonly Check[] = [
  installUpdateAvailable,
  installEnvOverrides,
  installTokenFileMode,
  loopCapacity,
  identityToken,
  busMachineId,
  identityRepoOrg,
  repoErisYaml,
];

export const ALL_CHECKS: readonly Check[] = [...USAGE_CHECKS, ...INFRA_CHECKS];
