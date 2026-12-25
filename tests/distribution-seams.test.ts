/**
 * When a seam `eris/sdk` exports for a distribution's own verbs stops composing: the mandate client, or
 * `eris gate remediate` with the distribution's launcher. Each is composed as a dependent repository
 * would, from `eris/sdk` alone, and driven through `main` over loopback HTTP.
 */

import { afterEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import {
  composeCli,
  definePlugin,
  type ErisPlugin,
  GATE_SUBCOMMAND_ROWS,
  type GateDefaults,
  gatePlugin,
  HANDLERS,
  type LaunchRound,
  main,
  mandateClient,
  PLUGINS,
  REGISTRY,
  remediateHandler,
  type RoundLaunch,
} from "eris/sdk";
import { REPO } from "./helpers/blackbox";
import { type Answer, type Registry, startRegistry } from "./helpers/loopback";
import { makeMandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState } from "./helpers/mandate-gateway";

setDefaultTimeout(60_000);

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const c of cleanups.splice(0).reverse()) await c();
});

function tmp(): string {
  const d = realpathSync(mkdtempSync(join(tmpdir(), "eris-dist-seams-")));
  cleanups.push(() => rmSync(d, { recursive: true, force: true }));
  return d;
}

async function serve(answer: Parameters<typeof startRegistry>[0]): Promise<Registry> {
  const reg = await startRegistry(answer);
  cleanups.push(() => reg.close());
  return reg;
}

/** Run `argv` on core plus this build's plugins, `mine` in place of the one of its name. */
async function run(mine: ErisPlugin, argv: string[], home: string, reg: Registry, env: Record<string, string> = {}) {
  let stdout = "";
  let stderr = "";
  const rc = await main(
    argv,
    { _ERIS_SHIM_DIR: REPO, PATH: process.env.PATH, HOME: home, ERIS_YAKS_TOKEN: "tok", ERIS_YAKS_URL: reg.url, ...env },
    {
      cli: composeCli(REGISTRY, HANDLERS, [...PLUGINS.filter((p) => p.name !== mine.name), mine]),
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
    },
  );
  return { rc, stdout, stderr };
}

describe("a distribution's verb on the SDK's mandate client", () => {
  const ORG = "01JZ8K3M4N5P6Q7R8S9T0V1W2Z";
  const T0 = 1_794_400_000;
  const SCOPE = "sr:us:mandate:surface:widen?surface=auth&work_ref=linear:ABC-1";

  /** A verb of the distribution's own that spends the caller's handle, reading, resolving and calling through the client alone. */
  const spender = definePlugin({
    name: "spender",
    rows: { spend: { impl: "ts", summary: "Spend the caller's mandate" } },
    handlers: {
      spend: async () => async (_args, ctx) => {
        const m = await mandateClient();
        const spend = Effect.gen(function* () {
          const mandateHandle = yield* m.requireMandateHandle(m.mandateHandleFromInput({}, ctx.env), "spend", "ERIS_MANDATE");
          const session = m.resolveMandateSession(undefined, ctx.env)!;
          const api = yield* m.MandateAdapter.current;
          return yield* Effect.mapError(api.use({ mandateHandle, session, scope: SCOPE }), m.toErisError);
        });
        return Effect.runPromise(
          Effect.match(Effect.provide(spend, m.liveLayer(ctx, {})), {
            onSuccess: (granted) => (ctx.stdout.write(`${granted.use_id}\n`), 0),
            onFailure: (e) => (ctx.stderr.write(`${String(e.slug)}\n`), 3),
          }),
        );
      },
    },
  });

  it("spends the caller's handle on the eris login gateway once, then answers the service's refusal slug", async () => {
    /** When the SDK's client loses a name, or its layer, handle reader and adapter tag come from different modules, a distribution must keep a client copy: observed as the use the service recorded and the slug of the next one. */
    const home = tmp();
    const fake = makeMandateFake({ orgId: ORG, now: () => T0 });
    const root = fake.mintRoot({ exp: T0 + 3_600, max_depth: 0, max_uses: 1, scopes: [SCOPE as never] });
    const state = mandateGatewayState(ORG, fake);
    const reg = await serve(mandateGatewayAnswer(state));
    const env = { ERIS_MANDATE: root.handle, CLAUDE_CODE_SESSION_ID: "dist" };

    const first = await run(spender, ["spend"], home, reg, env);
    expect({ rc: first.rc, stderr: first.stderr }).toEqual({ rc: 0, stderr: "" });
    expect(first.stdout).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}\n$/);
    expect(state.uses).toEqual([{ session: "session:dist", scope: SCOPE }]);

    expect(await run(spender, ["spend"], home, reg, env)).toEqual({ rc: 3, stdout: "", stderr: "mandate-exhausted\n" });
    expect(await run(spender, ["spend"], home, reg)).toEqual({ rc: 3, stdout: "", stderr: "mandate-handle-missing\n" });
  });
});

describe("a distribution's eris gate remediate", () => {
  const ISSUE = "ABC-9";
  const HEAD = "1".repeat(40);
  const FAILED_REVIEW = {
    schema: "gate-receipt@v2",
    gate: "final-gates",
    issue: ISSUE,
    verdict: "BLOCKING",
    artifact: { _tag: "file", path: "x", sha256: "0".repeat(64) },
    actor: "session:rev",
    recorded_at: "2026-11-18T00:00:00Z",
    evidence: [
      {
        kind: "review-report",
        sha256: "1".repeat(64),
        report: {
          schema: "review-report@1",
          target: { repo: "o/r", pr: 7, head_sha: HEAD, diff_sha256: "2".repeat(64) },
          surface: "secrets",
          effort: "high",
          reviewer: {
            actor: "session:rev",
            model: "model-alpha",
            fresh_context: true,
            skill: { name: "code-quality-review", harness_sha: "f".repeat(40), sha256: "d".repeat(64) },
            vocabulary: { path: "docs/vocabulary/secrets.md", sha256: "e".repeat(64) },
          },
          author: { actor: "session:author" },
          classes_checked: ["secret-in-argv"],
          findings: [{ id: "finding-1", severity: "blocking", class: "secret-in-argv", file: "src/a.ts", line: 3, status: "open", evidence: "checked" }],
        },
      },
    ],
  };

  it("launches the round through the distribution's own launcher and records the session it answers", async () => {
    /** When the SDK drops the launcher a distribution supplies, its remediation rounds start on the public loop defaults, or fall back to a runtime it does not want: observed as what the launcher received and the session in the receipt the gateway stored. */
    const home = tmp();
    const repo = join(home, "repo");
    mkdirSync(repo);
    expect(Bun.spawnSync(["git", "init", "-q", repo]).exitCode).toBe(0);
    writeFileSync(join(home, "doctrine.md"), "active: bau\n\n## bau\nB\n- x\n\n```yaml\npolicy:\n  remediate: { on: [final-gates-fail] }\n```\n");

    const stored: Array<{ comment_id: string; created_at: string; payload: unknown }> = [{ comment_id: "c0", created_at: "2026-11-18T12:00:00.000Z", payload: FAILED_REVIEW }];
    const reg = await serve((r): Answer => {
      const json = (status: number, body: unknown): Answer => ({ status, body: JSON.stringify(body) });
      if (!r.path.startsWith("/v1/gates/receipts")) return json(404, { code: "not_found" });
      if (r.method === "GET") return json(200, { issue: ISSUE, receipts: stored.map((x) => ({ ...x, marker_version: "v2", source: "marker" })), invalid: 0, contract_version: "gates-contract/v1" });
      const body = JSON.parse(r.body) as { comment_id: string; receipt: { gate: string } };
      const created_at = "2026-11-18T12:01:00.000Z";
      stored.push({ comment_id: body.comment_id, created_at, payload: body.receipt });
      return json(201, { comment_id: body.comment_id, issue: ISSUE, gate: body.receipt.gate, created_at, contract_version: "gates-contract/v1" });
    });

    const launches: Array<{ input: RoundLaunch; where: { readonly home: string; readonly cwd: string } }> = [];
    const launch: LaunchRound = async (_ctx, input, where) => {
      launches.push({ input, where });
      return { session: "ses_house" };
    };
    const defaults: GateDefaults = {
      subcommands: { remediate: { row: GATE_SUBCOMMAND_ROWS["gate remediate"], run: (args, ctx) => remediateHandler(defaults, launch, {}, { runtimes: ["claude", "opencode"] })(args, ctx) } },
    };

    const r = await run(gatePlugin(defaults), ["gate", "remediate", "--issue", ISSUE, "--on", "final-gates-fail", "--cwd", repo, "--doctrine", join(home, "doctrine.md")], home, reg);
    expect({ rc: r.rc, stderr: r.rc === 0 ? "" : r.stderr, row: r.stdout.split("\t").slice(0, 4) }).toEqual({ rc: 0, stderr: "", row: ["remediate", "launched", "1/2", "ses_house"] });
    expect(launches).toHaveLength(1);
    expect(launches[0]!.input).toMatchObject({ issue: ISSUE, cwd: repo, runtime: "opencode", runtimeFlags: { "--pool": "vertex" } });
    expect(launches[0]!.where).toEqual({ home, cwd: repo });
    expect(JSON.stringify(stored.at(-1)!.payload)).toContain("ses_house");
  });
});
