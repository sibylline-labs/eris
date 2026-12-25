/**
 * The doctrine plugin's manifest: `eris doctrine check`, `schema`, `gates` and `effect` as
 * registry rows plus a handler thunk (docs/dev/PLUGINS.md, docs/DOCTRINE.md). Every verb is
 * offline: it reads a local doctrine file, a profiles file, or stdin.
 *
 * `doctrinePlugin(defaults)` is the same plugin with the files a verb reads when no `--file` or
 * `--profiles` is given: how a distribution points the verbs at its organisation's doctrine. The
 * default export has none, so `check` needs `--file` and the gate map is taken over the built-in
 * profiles.
 */

import { definePlugin, type VerbContext } from "../../src/cli/plugin";

/** The files the verbs read when their flag is absent. */
export interface DoctrineDefaults {
  readonly doctrineFile?: string;
  readonly profilesFile?: string;
}

/** Defaults fixed at composition, or resolved per command line (from its environment, say). */
export type DoctrineDefaultsSource = DoctrineDefaults | ((ctx: VerbContext) => DoctrineDefaults | Promise<DoctrineDefaults>);

const DOCTRINE_FILE = { name: "--file", takesValue: true, file: true, valueName: "path", summary: "The doctrine file to read or change; the org's pulled one when a build supplies it" } as const;
const PROFILES = { name: "--profiles", takesValue: true, file: true, valueName: "file", summary: "A YAML map of profile name to gate list; the org's pulled one when a build supplies it" } as const;
const NO_WAIT = { name: "--no-wait", takesValue: false, summary: "Do not open or wait for a passkey approval request on a widening refusal" } as const;
const NO_OPEN = { name: "--no-open", takesValue: false, summary: "Print the passkey approval link without opening a browser" } as const;

const ROWS = {
  doctrine: { impl: "ts", summary: "Gates: the org's doctrine policy and settings (check, schema, gates, effect, set, pull, push, settings, history, path); the U2/U3 floor cannot be waived" },
  "doctrine check": {
    summary: "Validate every posture's policy: block in a doctrine file",
    json: true,
    flags: [
      DOCTRINE_FILE,
      { name: "--cite", takesValue: false, summary: "Print only the active posture's citation" },
    ],
    usage: "[--file <path>] [--cite]",
  },
  "doctrine schema": { summary: "Print the policy: contract as JSON Schema" },
  "doctrine gates": {
    summary: "Print the active posture's effective gate map (profile, gate, mode)",
    flags: [
      DOCTRINE_FILE,
      PROFILES,
      { name: "--explain", takesValue: false, summary: "Follow each row with lines that say what it means" },
    ],
    usage: "[--file <path>] [--profiles <file>] [--explain]",
  },
  "doctrine effect": {
    summary: "Read a before/after policy or surfaces pair on stdin; print one plain-English sentence per changed knob",
    json: true,
    flags: [PROFILES],
    usage: '[--profiles <file>] < {"contract": "policy"|"surfaces", "before": ..., "after": ...}',
  },
  "doctrine pull": {
    summary: "Fetch the org's hosted policy on the eris login bearer and write it to ~/.eris/doctrine/<orgId>/; an edited tree is kept unless --force",
    json: true,
    flags: [{ name: "--force", takesValue: false, summary: "Replace a tree you edited, discarding the edits" }],
    usage: "[--force]",
  },
  "doctrine push": {
    summary: "Save the org's edited policy tree as its hosted policy (PUT /v1/gates/policy); an unedited tree saves nothing",
    json: true,
    flags: [NO_WAIT, NO_OPEN],
    usage: "[--no-wait] [--no-open]",
  },
  "doctrine settings": {
    summary: "Show the org's Gates settings, or set one (skills repo, staleness, ci.*, spend cap; an org admin's)",
    json: true,
    flags: [NO_WAIT, NO_OPEN],
    pos: ["action?", "key?", "value?"],
    usage: "[show | set <key> <value>] [--no-wait] [--no-open]",
    complete: [["show", "set"]],
  },
  "doctrine history": { summary: "List every saved version of the org's policy, oldest first, with who saved it and whether it loosened the policy", json: true },
  "doctrine set": {
    summary: "Switch a doctrine file's active posture and have the gateway comment every impacted open issue",
    flags: [
      { name: "--reason", takesValue: true, valueName: "why", summary: "Why the doctrine is changing (required)" },
      DOCTRINE_FILE,
      PROFILES,
      { name: "--actor", takesValue: true, valueName: "who", summary: "Who changed the doctrine" },
      { name: "--issues", takesValue: true, valueName: "KEY,...", summary: "Evaluate these issues instead of every open one" },
    ],
    pos: ["posture?"],
    usage: "<posture> --reason <why> --file <path> [--profiles <file>] [--actor <who>] [--issues <KEY,KEY>]",
  },
  "doctrine path": { summary: "Print the pulled doctrine.md of the org this directory acts as, after verifying it" },
} as const;

const JSON_FIX = `  eris doctrine check                      {active, policy_hash, citation, postures: [{slug, name, line,
                                            section, policy, policy_sha256, policy_hash, citation}]}
  eris doctrine effect                     {effects: [{path, knob, before, after, direction, sentence}]}
  eris doctrine pull                       {org, bundle_sha, dir}
  eris doctrine push                       {org, bundle_sha, version, saved_at, dir, pushed}
  eris doctrine settings                   {org, bundle_sha, settings}
  eris doctrine settings set <key> <value> {org, bundle_sha, version, saved_at, pushed, widened, reasons, auth_mode, changed, settings}
  eris doctrine history                    {org, versions: [{version, bundle_sha, saved_at, widened, reasons, auth_mode, settings}]}
`;

/** The doctrine plugin, reading `defaults` when a verb's file flag is absent. */
export function doctrinePlugin(defaults: DoctrineDefaultsSource = {}) {
  return definePlugin({
    name: "doctrine",
    rows: ROWS,
    handlers: {
      doctrine: async () => (await import("./doctrine")).doctrineHandler(defaults),
    },
    jsonFix: JSON_FIX,
  });
}

export default doctrinePlugin();
