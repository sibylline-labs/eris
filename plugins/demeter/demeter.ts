/**
 * demeter.ts — `eris demeter <command>`: bind GitHub, manage templates,
 * triggers and connectors (connectors.ts), dispatch, list, read and cancel cloud agent runs, and attach OpenCode to one.
 *
 * Exit status: 0 only when the server answered a 2xx that decodes; 2 `demeter-usage` (bad arguments,
 * nothing sent); 3 a refusal or failure, with empty stdout. `attach` returns OpenCode's own status
 * once it has started. No call is retried.
 */

import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { heraCtx, sanitizeDisplay } from "../../src/cli/gateway";
import {
  DEMETER_ACTIONS_MAX,
  DEMETER_COOLDOWN_DEFAULT_S,
  DEMETER_LABELS_MAX,
  DEMETER_SUBJECT_MAX,
  DEMETER_SUBJECTS_MAX,
  DEMETER_COOLDOWN_MAX_S,
  DEMETER_COOLDOWN_MIN_S,
  DEMETER_IDEMPOTENCY_KEY_MAX,
  DEMETER_PROMPT_MAX,
  DEMETER_RUN_STATUSES,
  DEMETER_RUNS_LIMIT_MAX,
  DEMETER_TRIGGER_EVENT_TYPES,
  DEMETER_TRIGGER_PRESETS,
  DemeterAdapter,
  type DemeterAdapterShape,
  type DemeterGithubView,
  type DemeterRun,
  type DemeterSettings,
  type DemeterTemplate,
  type DemeterTriggerRecord,
  PRESET_DEFAULTS,
  githubInstallationsOf,
  resolveLabels,
  type ResolvedLabel,
  demeterTriggerNotFound,
  liveOpencode,
} from "./adapter";
import { parseSubjectPattern } from "eris/bus-contract";
import { call, type DemeterDeps, IntText, layerOf, OnOff, present, Repeated, Repo, rows, Text, Ulid, usageError } from "./call";
import { runConnectors } from "./connectors";
import { changeRow, type DryRun } from "./edit";
import { BUDGET_EXPECTED, budgetMicroUsd, START_CAPS, startTooLarge } from "./run-start";
import { LABEL_ID, updateTrigger, UpdateTriggerArgs } from "./trigger-edit";
import { groupArgs, readVerbArgs, usageLine, type SubOf, type VerbPath } from "./verbs";
import type { VerbContext } from "../../src/cli/gateway";

export type { DemeterDeps } from "./call";

const groupUsage = (group: string, intro: string, lines: ReadonlyArray<VerbPath>): string =>
  `Usage: eris ${group} <command>\n\n${intro}\n\nCommands:\n${lines.map((p) => `  ${usageLine(p)}`).join("\n")}\n`;

const usage = () =>
  groupUsage("demeter", "Operate Demeter cloud agent runs. Sign in with 'eris login'. See docs/DEMETER.md.", [
    "demeter connect-github status",
    "demeter connect-github start",
    "demeter connect-github exchange",
    "demeter connect-github repos",
    "demeter connect-github unbind",
    "demeter templates list",
    "demeter templates warm",
    "demeter templates refresh",
    "demeter settings get",
    "demeter settings set",
    "demeter triggers list",
    "demeter triggers create",
    "demeter triggers update",
    "demeter triggers enable",
    "demeter triggers disable",
    "demeter triggers delete",
    "demeter connectors list",
    "demeter connectors get",
    "demeter connectors create",
    "demeter connectors update",
    "demeter connectors rotate-secret",
    "demeter connectors test",
    "demeter connectors delete",
    "demeter run",
    "demeter runs",
    "demeter get",
    "demeter cancel",
    "demeter attach",
  ]);

// --- argument schemas ------------------------------------------------------------------

const BudgetUsd = Schema.String.check(Schema.makeFilter((s: string) => budgetMicroUsd(s) !== null, { expected: BUDGET_EXPECTED }));

const lowered = (s: string | undefined): string | undefined => s?.toLowerCase();

// --- text renderings -----------------------------------------------------------------------

const usd = (micro: number): string => `$${(micro / 1_000_000).toFixed(2)}`;

const runRow = (r: DemeterRun): string[] => [r.run_id, r.status, r.repo, `${usd(r.spent_micro_usd)}/${usd(r.budget_micro_usd)}`, r.error_code ?? "-"];
const freshness = (stale: boolean | undefined): string => (stale === undefined ? "-" : stale ? "stale" : "fresh");
const templateRow = (t: DemeterTemplate): string[] => [t.repo, t.status, t.step ?? "-", t.error_code ?? "-", t.template_id, t.eris_version ?? "-", t.base_image_digest ?? "-", freshness(t.stale)];
const triggerRow = (t: DemeterTriggerRecord): string[] => [t.trigger_id, t.trigger.enabled ? "enabled" : "disabled", t.trigger.preset, t.trigger.repo, t.trigger.name];

const githubText = (view: DemeterGithubView): string => {
  const list = githubInstallationsOf(view);
  if (list.length === 0) return "not connected\n";
  return list
    .map((i) =>
      rows([
        ["account", i.account],
        ["installation", String(i.installation_id)],
        ["suspended", String(i.suspended)],
        ["installed", i.installed_repos.join(",") || "-"],
        ["allowed", i.allowed_repos.join(",") || "-"],
      ]),
    )
    .join("\n");
};

// --- connect-github -------------------------------------------------------------------------

const NoArgs = Schema.Struct({});

async function runConnectGithub(sub: SubOf<"demeter connect-github">, rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  switch (sub) {
    case "status": {
      if (readVerbArgs("demeter connect-github status", rest, ctx) === null) return 0;
      return call(ctx, deps, { path: "demeter connect-github status", args: NoArgs, raw: {}, send: (api) => api.github(), text: githubText });
    }
    case "start": {
      const a = readVerbArgs("demeter connect-github start", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter connect-github start",
        args: Schema.Struct({ mode: Schema.optionalKey(Schema.Literals(["install", "authorize"])) }),
        raw: { mode: a.flags["--mode"] },
        send: (api, p) => api.githubInstallStart(p.mode),
        text: (r) => rows([["authorize_url", r.authorize_url], ["state", r.state]]),
      });
    }
    case "exchange": {
      const a = readVerbArgs("demeter connect-github exchange", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter connect-github exchange",
        args: Schema.Struct({
          code: Text("--code", 2048),
          state: Text("--state", 256),
          cookieState: Text("--cookie-state", 256),
          installationId: Schema.optionalKey(IntText("--installation-id", 1, Number.MAX_SAFE_INTEGER)),
        }),
        raw: {
          code: a.flags["--code"],
          state: a.flags["--state"],
          cookieState: a.flags["--cookie-state"],
          installationId: a.flags["--installation-id"],
        },
        send: (api, p) =>
          api.githubInstallExchange({
            code: p.code,
            state: p.state,
            cookie_state: p.cookieState,
            ...(p.installationId === undefined ? {} : { installation_id: Number(p.installationId) }),
          }),
        text: githubText,
      });
    }
    case "repos": {
      const a = readVerbArgs("demeter connect-github repos", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter connect-github repos",
        args: Schema.Struct({ repos: Schema.Array(Repo), yes: Schema.Boolean }).check(
          Schema.makeFilter((p) => (p.repos.length > 0 && p.repos.length <= 100) || (p.repos.length === 0 && p.yes), {
            expected: "1 to 100 repositories, or --yes with none to clear the allowed list",
          }),
        ),
        raw: { repos: a.pos.map((r) => r.toLowerCase()), yes: a.flags["--yes"] },
        send: (api, p) => api.githubSetRepos(p.repos),
        text: githubText,
      });
    }
    case "unbind": {
      const a = readVerbArgs("demeter connect-github unbind", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter connect-github unbind",
        args: Schema.Struct({
          installationId: Schema.optionalKey(IntText("--installation-id", 1, Number.MAX_SAFE_INTEGER)),
          yes: Schema.Boolean,
        }).check(
          Schema.makeFilter((p) => p.installationId !== undefined || p.yes, {
            expected: "--installation-id <n> to unbind one installation, or --yes to unbind every installation",
          }),
        ),
        raw: { installationId: a.flags["--installation-id"], yes: a.flags["--yes"] },
        send: (api, p) => api.githubUnbind(p.installationId === undefined ? undefined : Number(p.installationId)),
        text: githubText,
      });
    }
  }
}

// --- templates ----------------------------------------------------------------------------------

async function runTemplates(sub: SubOf<"demeter templates">, rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  if (sub === "list") {
    if (readVerbArgs("demeter templates list", rest, ctx) === null) return 0;
    return call(ctx, deps, {
      path: "demeter templates list",
      args: NoArgs,
      raw: {},
      send: (api) => api.listTemplates(),
      text: (list) => rows(list.map(templateRow)),
    });
  }
  const path = `demeter templates ${sub}` as const;
  const a = readVerbArgs(path, rest, ctx);
  if (a === null) return 0;
  return call(ctx, deps, {
    path,
    args: Schema.Struct({ repo: Repo }),
    raw: { repo: lowered(a.pos[0]) },
    send: (api, p) => (sub === "warm" ? api.warmTemplate(p.repo) : api.refreshTemplate(p.repo)),
    text: (t) => rows([templateRow(t)]),
  });
}

// --- settings -------------------------------------------------------------------------------------

const settingsText = (s: DemeterSettings): string => rows([["attest_linear_sessions", s.attest_linear_sessions ? "on" : "off"]]);

async function runSettings(sub: SubOf<"demeter settings">, rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  if (sub === "get") {
    if (readVerbArgs("demeter settings get", rest, ctx) === null) return 0;
    return call(ctx, deps, { path: "demeter settings get", args: NoArgs, raw: {}, send: (api) => api.getSettings(), text: settingsText });
  }
  const a = readVerbArgs("demeter settings set", rest, ctx);
  if (a === null) return 0;
  return call(ctx, deps, {
    path: "demeter settings set",
    args: Schema.Struct({ attest: OnOff }),
    raw: { attest: a.flags["--attest-linear-sessions"] },
    send: (api, p) => api.putSettings({ attest_linear_sessions: p.attest === "on" }),
    text: settingsText,
  });
}

// --- triggers -------------------------------------------------------------------------------------

const CREATE_CLEARABLE = ["labels-none", "actions"] as const;

const CreateTriggerArgs = Schema.Struct({
  name: Schema.optionalKey(Text("--name", 80)),
  repo: Repo,
  preset: Schema.Literals(DEMETER_TRIGGER_PRESETS),
  eventTypes: Repeated(Schema.Literals(DEMETER_TRIGGER_EVENT_TYPES), "--event-type", DEMETER_TRIGGER_EVENT_TYPES.length),
  subjects: Repeated(Text("--subject", DEMETER_SUBJECT_MAX), "--subject", DEMETER_SUBJECTS_MAX),
  labels: Repeated(Text("--label", 80), "--label", DEMETER_LABELS_MAX),
  labelsNone: Repeated(Text("--labels-none", 80), "--labels-none", DEMETER_LABELS_MAX),
  team: Schema.optionalKey(Text("--team", 80)),
  projectSlug: Schema.optionalKey(
    Schema.String.check(
      Schema.makeFilter((s: string) => parseSubjectPattern(`logfire:project:${s}`) !== null && !s.endsWith("*"), {
        expected: "--project-slug as a Logfire project slug",
      }),
    ),
  ),
  actions: Repeated(Text("--action", 32), "--action", DEMETER_ACTIONS_MAX),
  cooldown: Schema.optionalKey(IntText("--cooldown-seconds", DEMETER_COOLDOWN_MIN_S, DEMETER_COOLDOWN_MAX_S)),
  clear: Repeated(Schema.Literals(CREATE_CLEARABLE), "--clear", CREATE_CLEARABLE.length),
  attest: Schema.optionalKey(OnOff),
  disabled: Schema.Boolean,
}).check(
  Schema.makeFilter((a) => a.projectSlug === undefined || (a.preset === "logfire-alert-triage" && a.subjects.length < DEMETER_SUBJECTS_MAX), {
    expected: `--project-slug on the logfire-alert-triage preset only, with fewer than ${DEMETER_SUBJECTS_MAX} --subject`,
  }),
  Schema.makeFilter((a) => a.preset !== "logfire-alert-triage" || a.projectSlug !== undefined || a.subjects.length > 0, {
    expected: "--project-slug <slug> or --subject <glob> on the logfire-alert-triage preset",
  }),
  Schema.makeFilter((a) => a.team !== undefined || [...labelRefs(a).any, ...labelRefs(a).none].every((ref) => LABEL_ID.test(ref)), {
    expected: "--team <KEY> to resolve label names (the yak preset's defaults are names), or label ids only",
  }),
);

/** The labels a create asks for: each flag's values, else none when cleared, else the preset's own. */
function labelRefs(a: {
  readonly preset: keyof typeof PRESET_DEFAULTS;
  readonly labels: ReadonlyArray<string>;
  readonly labelsNone: ReadonlyArray<string>;
  readonly clear: ReadonlyArray<string>;
}): { readonly any: ReadonlyArray<string>; readonly none: ReadonlyArray<string> } {
  const preset = PRESET_DEFAULTS[a.preset];
  return {
    any: a.labels.length > 0 ? a.labels : preset.labels_any,
    none: a.labelsNone.length > 0 ? a.labelsNone : a.clear.includes("labels-none") ? [] : preset.labels_none,
  };
}

const createTrigger = (api: DemeterAdapterShape, p: typeof CreateTriggerArgs.Type, resolved: Array<string>) =>
  fn("DemeterCli.createTrigger")(function* () {
    const preset = PRESET_DEFAULTS[p.preset];
    const refs = labelRefs(p);
    let ids = refs;
    if (p.team !== undefined && refs.any.length + refs.none.length > 0) {
      const found = yield* resolveLabels(p.team, refs);
      const line = (field: string) => (l: ResolvedLabel) => `${field}: ${l.name} = ${l.id}`;
      resolved.push(...found.any.map(line("labels_any")), ...found.none.map(line("labels_none")));
      ids = { any: found.any.map((l) => l.id), none: found.none.map((l) => l.id) };
    }
    return yield* api.createTrigger({
      name: p.name ?? preset.name,
      repo: p.repo,
      preset: p.preset,
      event_types: p.eventTypes.length > 0 ? p.eventTypes : [preset.event_type],
      subjects: p.projectSlug === undefined ? p.subjects : [...p.subjects, `logfire:project:${p.projectSlug}`],
      labels_any: ids.any,
      ...(ids.none.length === 0 ? {} : { labels_none: ids.none }),
      actions: p.actions.length > 0 ? p.actions : p.clear.includes("actions") ? [] : preset.actions,
      cooldown_seconds: p.cooldown === undefined ? DEMETER_COOLDOWN_DEFAULT_S : Number(p.cooldown),
      enabled: !p.disabled,
      ...(p.attest === undefined ? {} : { attest_on_complete: p.attest === "on" }),
    });
  })();

async function runTriggers(sub: SubOf<"demeter triggers">, rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  switch (sub) {
    case "list": {
      if (readVerbArgs("demeter triggers list", rest, ctx) === null) return 0;
      return call(ctx, deps, {
        path: "demeter triggers list",
        args: NoArgs,
        raw: {},
        send: (api) => api.listTriggers(),
        text: (list) => rows(list.map(triggerRow)),
      });
    }
    case "create": {
      const a = readVerbArgs("demeter triggers create", rest, ctx);
      if (a === null) return 0;
      const resolved: string[] = [];
      return call(ctx, deps, {
        path: "demeter triggers create",
        args: CreateTriggerArgs,
        raw: {
          name: a.flags["--name"],
          repo: lowered(a.flags["--repo"]),
          preset: a.flags["--preset"],
          eventTypes: a.flags["--event-type"],
          subjects: a.flags["--subject"],
          labels: a.flags["--label"],
          labelsNone: a.flags["--labels-none"],
          team: a.flags["--team"],
          projectSlug: a.flags["--project-slug"],
          actions: a.flags["--action"],
          cooldown: a.flags["--cooldown-seconds"],
          clear: a.flags["--clear"],
          attest: a.flags["--attest-on-complete"],
          disabled: a.flags["--disabled"],
        },
        send: (api, p) => Effect.provideService(createTrigger(api, p, resolved), DemeterAdapter, api),
        text: (t, note) => {
          for (const line of resolved) note(line);
          return rows([triggerRow(t)]);
        },
      });
    }
    case "update": {
      const a = readVerbArgs("demeter triggers update", rest, ctx);
      if (a === null) return 0;
      const f = a.flags;
      return call(ctx, deps, {
        path: "demeter triggers update",
        args: UpdateTriggerArgs,
        raw: {
          id: a.pos[0],
          name: f["--name"],
          repo: lowered(f["--repo"]),
          preset: f["--preset"],
          eventTypes: f["--event-type"],
          subjects: f["--subject"],
          labels: f["--label"],
          labelsNone: f["--labels-none"],
          team: f["--team"],
          actions: f["--action"],
          cooldown: f["--cooldown-seconds"],
          attest: f["--attest-on-complete"],
          clear: f["--clear"],
          dryRun: f["--dry-run"],
        },
        send: (api, p, note): Effect.Effect<DemeterTriggerRecord | DryRun, ErisError> => updateTrigger(api, p, note),
        text: (reply) => rows("dry_run" in reply ? reply.changes.map(changeRow) : [triggerRow(reply)]),
      });
    }
    case "enable":
    case "disable": {
      const path = `demeter triggers ${sub}` as const;
      const a = readVerbArgs(path, rest, ctx, {
        help: `Usage: ${usageLine(path)}\n\nReads the trigger, then replaces it with only 'enabled' changed. The API has no partial update,\nso an edit someone else makes between the two calls is overwritten.\n`,
      });
      if (a === null) return 0;
      const enabled = sub === "enable";
      return call(ctx, deps, {
        path,
        args: Schema.Struct({ id: Ulid }),
        raw: { id: a.pos[0] },
        send: (api, p) =>
          Effect.flatMap(api.listTriggers(), (list): Effect.Effect<DemeterTriggerRecord, ErisError> => {
            const held = list.find((t) => t.trigger_id === p.id);
            if (held === undefined) return Effect.fail(demeterTriggerNotFound(p.id));
            return held.trigger.enabled === enabled ? Effect.succeed(held) : api.replaceTrigger(p.id, { ...held.trigger, enabled });
          }),
        text: (t) => rows([triggerRow(t)]),
      });
    }
    case "delete": {
      const a = readVerbArgs("demeter triggers delete", rest, ctx);
      if (a === null) return 0;
      return call(ctx, deps, {
        path: "demeter triggers delete",
        args: Schema.Struct({ id: Ulid, yes: Schema.Literal(true) }),
        raw: { id: a.pos[0], yes: a.flags["--yes"] },
        // `deleted: false` means nothing was deleted: a write that did not happen exits non-zero.
        send: (api, p) => Effect.flatMap(api.deleteTrigger(p.id), (r) => (r.deleted ? Effect.succeed(r) : Effect.fail(demeterTriggerNotFound(p.id)))),
        text: () => "deleted\n",
      });
    }
  }
}

// --- runs ------------------------------------------------------------------------------------------

const StartRunArgs = Schema.Struct({
  repo: Repo,
  issue: Schema.optionalKey(HeraSchema.LinearIdentifier),
  profile: Schema.optionalKey(
    Schema.String.check(Schema.makeFilter((s: string) => /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(s), { expected: "--profile as a profile name" })),
  ),
  prompt: Schema.optionalKey(Text("--prompt", DEMETER_PROMPT_MAX)),
  budgetUsd: Schema.optionalKey(BudgetUsd),
  idempotencyKey: Schema.optionalKey(Text("--idempotency-key", DEMETER_IDEMPOTENCY_KEY_MAX)),
}).check(Schema.makeFilter((a) => a.prompt !== undefined || a.issue !== undefined, { expected: "--prompt <text> or --issue <KEY>" }));

/** The start-run body has no issue or profile field, so both lead the prompt. */
export function composePrompt(a: { readonly issue?: string; readonly profile?: string; readonly prompt?: string }): string {
  const head = [
    ...(a.issue === undefined ? [] : [`Linear issue: ${a.issue}`]),
    ...(a.profile === undefined ? [] : [`Profile: ${a.profile}`]),
  ].join("\n");
  const body = a.prompt ?? `Work Linear issue ${a.issue}.`;
  return head === "" ? body : `${head}\n\n${body}`;
}

async function runStart(args: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  const a = readVerbArgs("demeter run", args, ctx);
  if (a === null) return 0;
  const f = a.flags;
  return call(ctx, deps, {
    path: "demeter run",
    args: StartRunArgs,
    raw: {
      repo: lowered(f["--repo"]),
      issue: f["--issue"],
      profile: f["--profile"],
      prompt: f["--prompt"],
      budgetUsd: f["--budget-usd"],
      idempotencyKey: f["--idempotency-key"],
    },
    send: (api, p) => {
      const body = {
        repo: p.repo,
        prompt: composePrompt(p),
        ...(p.budgetUsd === undefined ? {} : { budget_micro_usd: budgetMicroUsd(p.budgetUsd)! }),
        ...(p.idempotencyKey === undefined ? {} : { idempotency_key: p.idempotencyKey }),
      };
      if (startTooLarge(body)) return Effect.fail(usageError(`the prompt, with --issue and --profile, exceeds ${START_CAPS}`, "demeter run"));
      return api.startRun(body);
    },
    text: (run) => rows([runRow(run)]),
  });
}

async function runList(args: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  const a = readVerbArgs("demeter runs", args, ctx);
  if (a === null) return 0;
  return call(ctx, deps, {
    path: "demeter runs",
    args: Schema.Struct({
      status: Schema.optionalKey(Schema.Literals(DEMETER_RUN_STATUSES)),
      limit: Schema.optionalKey(IntText("--limit", 1, DEMETER_RUNS_LIMIT_MAX)),
      cursor: Schema.optionalKey(Text("--cursor", 1024)),
    }),
    raw: { status: a.flags["--status"], limit: a.flags["--limit"], cursor: a.flags["--cursor"] },
    send: (api, p) =>
      api.listRuns({
        ...(p.status === undefined ? {} : { status: p.status }),
        ...(p.limit === undefined ? {} : { limit: Number(p.limit) }),
        ...(p.cursor === undefined ? {} : { cursor: p.cursor }),
      }),
    text: (page, note) => {
      if (page.next_cursor !== null) note(`more runs: --cursor ${page.next_cursor}`);
      return rows(page.runs.map(runRow));
    },
  });
}

/** One field a line. The summary is the run's own words and may span lines, so it comes last. */
const runText = (r: DemeterRun): string =>
  rows([
    ["run", r.run_id],
    ["status", r.status],
    ["repo", r.repo],
    ["started by", r.member_id ?? "-"],
    ["spent", `${usd(r.spent_micro_usd)}/${usd(r.budget_micro_usd)}`],
    ["error", r.error_code ?? "-"],
    ["pr", r.pr_url ?? "-"],
    ["created", r.created_at],
    ["updated", r.updated_at],
    ["summary", r.summary ?? "-"],
  ]);

async function runGet(args: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  const a = readVerbArgs("demeter get", args, ctx);
  if (a === null) return 0;
  return call(ctx, deps, { path: "demeter get", args: Schema.Struct({ runId: Ulid }), raw: { runId: a.pos[0] }, send: (api, p) => api.getRun(p.runId), text: runText });
}

async function runCancel(args: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  const a = readVerbArgs("demeter cancel", args, ctx);
  if (a === null) return 0;
  return call(ctx, deps, {
    path: "demeter cancel",
    args: Schema.Struct({ runId: Ulid }),
    raw: { runId: a.pos[0] },
    send: (api, p) => api.cancelRun(p.runId),
    text: (run) => rows([runRow(run)]),
  });
}

async function runAttach(args: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number> {
  const a = readVerbArgs("demeter attach", args, ctx);
  if (a === null) return 0;
  const opencode = deps.opencode ?? liveOpencode;
  let childStatus = 0;
  const verb = HeraCli.verb({
    name: "eris demeter attach",
    slug: "demeter-usage",
    args: Schema.Struct({ runId: Ulid }),
    layer: layerOf(ctx, deps),
    handler: ({ runId }, hctx) =>
      fn("DemeterCli.attach")(function* () {
        const missing = () =>
          ErisError.precondition("demeter-opencode-missing", {
            what: "eris demeter attach could not start 'opencode'",
            fix: "Install OpenCode V2 (https://opencode.ai) so 'opencode' is on PATH, then run the command again.",
            docs: "docs/ERRORS.md#demeter-opencode-missing",
          });
        if (!opencode.available(ctx.env)) return yield* missing();
        const api = yield* DemeterAdapter.current;
        const attach = yield* api.attachRun(runId);
        hctx.stderr(`attaching to run ${runId}; the attach password expires ${attach.expiresAt}\n`);
        const status = opencode.run({ argv: ["opencode", "--server", attach.serverUrl], env: ctx.env, password: attach.password });
        if (status === null) return yield* missing();
        childStatus = status;
      })(),
  });
  const code = await verb.run(present({ runId: a.pos[0] }), heraCtx(ctx, deps.cwd));
  return code === 0 ? childStatus : code;
}

// --- dispatch ----------------------------------------------------------------------------------------

type NestedGroup = "demeter connect-github" | "demeter settings" | "demeter templates" | "demeter triggers" | "demeter connectors";

const NESTED_VERBS: Readonly<Record<NestedGroup, ReadonlyArray<VerbPath>>> = {
  "demeter connect-github": [
    "demeter connect-github status",
    "demeter connect-github start",
    "demeter connect-github exchange",
    "demeter connect-github repos",
    "demeter connect-github unbind",
  ],
  "demeter settings": ["demeter settings get", "demeter settings set"],
  "demeter templates": ["demeter templates list", "demeter templates warm", "demeter templates refresh"],
  "demeter triggers": ["demeter triggers list", "demeter triggers create", "demeter triggers update", "demeter triggers enable", "demeter triggers disable", "demeter triggers delete"],
  "demeter connectors": [
    "demeter connectors list",
    "demeter connectors get",
    "demeter connectors create",
    "demeter connectors update",
    "demeter connectors rotate-secret",
    "demeter connectors test",
    "demeter connectors delete",
  ],
};

function unknown(group: string, sub: string, ctx: VerbContext, help: string): number {
  ctx.stderr.write(`ERROR Unknown ${group} command: ${sanitizeDisplay(sub)}\n`);
  ctx.stderr.write(help);
  return 2;
}

/** A nested group's sub and its words, or the exit code once its help or refusal is written. */
function nested<G extends NestedGroup>(group: G, argv: string[], ctx: VerbContext): { readonly sub: SubOf<G>; readonly rest: string[] } | number {
  const help = groupUsage(group, "See docs/DEMETER.md.", NESTED_VERBS[group]);
  const g = groupArgs(group, argv);
  switch (g.kind) {
    case "sub":
      return g;
    case "bare":
    case "help":
      ctx.stdout.write(help);
      return 0;
    case "unknown":
      return unknown(group, g.sub, ctx, help);
  }
}

export async function runDemeter(args: string[], ctx: VerbContext, deps: DemeterDeps = {}): Promise<number> {
  const g = groupArgs("demeter", args);
  if (g.kind === "bare" || g.kind === "help") {
    ctx.stdout.write(usage());
    return 0;
  }
  if (g.kind === "unknown") return unknown("demeter", g.sub, ctx, usage());
  switch (g.sub) {
    case "connect-github": {
      const n = nested("demeter connect-github", g.rest, ctx);
      return typeof n === "number" ? n : runConnectGithub(n.sub, n.rest, ctx, deps);
    }
    case "settings": {
      const n = nested("demeter settings", g.rest, ctx);
      return typeof n === "number" ? n : runSettings(n.sub, n.rest, ctx, deps);
    }
    case "templates": {
      const n = nested("demeter templates", g.rest, ctx);
      return typeof n === "number" ? n : runTemplates(n.sub, n.rest, ctx, deps);
    }
    case "triggers": {
      const n = nested("demeter triggers", g.rest, ctx);
      return typeof n === "number" ? n : runTriggers(n.sub, n.rest, ctx, deps);
    }
    case "connectors": {
      const n = nested("demeter connectors", g.rest, ctx);
      return typeof n === "number" ? n : runConnectors(n.sub, n.rest, ctx, deps);
    }
    case "run":
      return runStart(g.rest, ctx, deps);
    case "runs":
      return runList(g.rest, ctx, deps);
    case "get":
      return runGet(g.rest, ctx, deps);
    case "cancel":
      return runCancel(g.rest, ctx, deps);
    case "attach":
      return runAttach(g.rest, ctx, deps);
  }
}
