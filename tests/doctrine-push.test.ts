/**
 * `eris doctrine push`, over the gates client (docs/dev/GATES-CLIENT.md).
 *
 * The seam is the doctrine handler with a loopback `Bun.serve` standing in for the gateway's
 * `/v1/gates/policy` (GET and PUT) and `/settings` routes, and a sandbox HOME (under .scratch/) holding
 * the login and the pulled tree. Every request crosses real HTTP; the server counts them and keeps the
 * live bundle, so a save changes what the next read returns. The bearer is assembled at runtime so no
 * literal trips a secret scanner. The PUT body, reply and refusal codes are those the gateway's own
 * tests assert (apps/gates test/gates.test.ts); the live route is probed separately.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it, setDefaultTimeout } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parse, stringify } from "yaml";
import { bundleChanges, computeGatesBundleSha, type GatesOrgBundle, type GatesSettings } from "eris/gates-contract";
import { obtainGatesApproval } from "../plugins/doctrine/approval";
import { doctrineHandler } from "../plugins/doctrine/doctrine";
import { type PullDeps, pulledTree } from "../plugins/doctrine/pull";
import { CliExit } from "../src/cli/ts-verb";
import { makeMandateFake, type MandateFake } from "./helpers/mandate-fake";
import { mandateGatewayAnswer, mandateGatewayState, type MandateGatewayState } from "./helpers/mandate-gateway";

setDefaultTimeout(60_000);

const REPO = resolve(import.meta.dir, "..");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const LOGIN = ["sib", ORG, "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const APPROVAL = ["mnd", ORG, "ZyXwVuTsRqPoNmLkJiHgFeDcBa9876543210_-ZyXwV"].join("_");

const BUNDLE: GatesOrgBundle = {
  active: "business-as-usual",
  postures: {
    "rapid-prototype": { name: "Rapid prototype", bullets: ["Ship small experiments quickly."], policy: { profile_default: "spine", gates: { "premise-gate": "off" } } },
    "business-as-usual": { name: "Business as usual", bullets: ["The default.", "The established process."], policy: { profile_default: "deep" } },
  },
  profiles: { spine: ["understand-scope", "premise-gate", "plan-review", "final-gates"], deep: { require: ["understand-scope", "premise-gate", "sdk-check", "plan-review", "final-gates"] } },
  loops: { "one-shot": "# One shot\n\nRun the issue to a ready PR.\n" },
} as GatesOrgBundle;
const SETTINGS: GatesSettings = { staleness: "soft", ci: { check_profile_in_ci: "on", untracked_prs: "block", bot_allowlist: ["dependabot[bot]"] } };

let sandbox: string;
let home: string;
let server: ReturnType<typeof Bun.serve>;
let live: GatesOrgBundle;
let liveSettings: GatesSettings;
let liveSha: string;
let puts: { auth: string | null; body: unknown }[];
let hits: string[];
let putAnswer: ((body: Record<string, unknown>) => Response | null) | null;
let mandateFake: MandateFake | null;
let mandateState: MandateGatewayState | null;
let mandateRequestBodies: Record<string, unknown>[];
let signUrlOverride: string | null = null;
let policyGetAnswer: (() => Response | null) | null = null;

const problem = (status: number, code: string) => Response.json({ type: "about:blank", status, code }, { status, headers: { "content-type": "application/problem+json" } });

beforeAll(() => {
  mkdirSync(join(REPO, ".scratch"), { recursive: true });
  sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "doctrine-push-")));
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const url = new URL(req.url);
      hits.push(`${req.method} ${url.pathname}${url.search}`);
      if (req.method === "GET" && url.pathname === "/v1/gates/policy") {
        const forced = policyGetAnswer?.() ?? null;
        if (forced !== null) return forced;
        return Response.json({ contract: "gates-contract/v1.5", bundle: live, bundle_sha: liveSha });
      }
      if (req.method === "GET" && url.pathname === "/v1/gates/settings") return Response.json({ contract: "gates-contract/v1.5", settings: liveSettings, bundle_sha: liveSha });
      if (req.method === "PUT" && url.pathname === "/v1/gates/policy") {
        const body = (await req.json()) as { bundle: GatesOrgBundle; mandate_handle?: string };
        puts.push({ auth: req.headers.get("authorization"), body });
        const answer = putAnswer?.(body) ?? null;
        if (answer !== null) return answer;
        live = body.bundle;
        liveSha = await computeGatesBundleSha(live, liveSettings);
        const passkey = body.mandate_handle !== undefined;
        return Response.json({
          contract: "gates-contract/v1.5",
          version: 7,
          bundle_sha: liveSha,
          saved_at: "2026-11-17T12:30:00.000Z",
          widened: passkey,
          reasons: passkey ? ["loop one-shot edited", "posture business-as-usual loosened"] : [],
          auth_mode: passkey ? "mandate_passkey" : "cli",
        });
      }
      if (url.pathname.startsWith("/v1/mandates") && mandateState !== null) {
        const bodyText = req.method === "GET" || req.method === "HEAD" ? "" : await req.text();
        if (req.method === "POST" && url.pathname === "/v1/mandates/requests") {
          try {
            mandateRequestBodies.push(JSON.parse(bodyText) as Record<string, unknown>);
          } catch {
            // malformed body handled by gateway answer
          }
        }
        const headers: Record<string, string> = {};
        req.headers.forEach((v, k) => (headers[k.toLowerCase()] = v));
        const ans = await mandateGatewayAnswer(mandateState)({
          method: req.method,
          path: `${url.pathname}${url.search}`,
          body: bodyText,
          authorization: req.headers.get("authorization") ?? "",
          contentType: req.headers.get("content-type") ?? "",
          headers,
        });
        if (ans === null) return new Response(null, { status: 502 });
        if (req.method === "POST" && url.pathname === "/v1/mandates/requests" && signUrlOverride !== null && ans.status === 200) {
          const parsed = JSON.parse(ans.body ?? "{}") as Record<string, unknown>;
          return new Response(JSON.stringify({ ...parsed, sign_url: signUrlOverride }), { status: ans.status, headers: ans.headers });
        }
        return new Response(ans.body ?? "", { status: ans.status, headers: ans.headers });
      }
      return problem(404, "not_found");
    },
  });
});

afterAll(() => {
  server.stop(true);
  rmSync(sandbox, { recursive: true, force: true });
});

beforeEach(async () => {
  home = realpathSync(mkdtempSync(join(sandbox, "home-")));
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify({ url: `http://127.0.0.1:${server.port}`, token: LOGIN }), { mode: 0o600 });
  live = BUNDLE;
  liveSettings = SETTINGS;
  liveSha = await computeGatesBundleSha(live, liveSettings);
  puts = [];
  hits = [];
  putAnswer = null;
  mandateFake = null;
  mandateState = null;
  mandateRequestBodies = [];
  signUrlOverride = null;
  policyGetAnswer = null;
});

async function doctrine(args: string[], format: "text" | "json" = "text", env: Record<string, string> = {}, extraDeps: Partial<PullDeps> = {}) {
  let stdout = "";
  let stderr = "";
  let rc: number;
  try {
    rc = await doctrineHandler({}, () => "", {
      home,
      cwd: sandbox,
      now: () => new Date("2026-11-17T12:00:00.000Z"),
      pollMs: 1,
      isTTY: () => false,
      ...extraDeps,
    })(args, {
      erisDir: REPO,
      env: { PATH: process.env.PATH, HOME: home, ...env },
      format,
      stdout: { write: (s: string) => ((stdout += s), true) },
      stderr: { write: (s: string) => ((stderr += s), true) },
    });
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  return { rc, stdout, stderr };
}

const slugOf = (stderr: string) => /^slug: (\S+)$/m.exec(stderr)?.[1];
const linked = () => join(home, ".eris", "doctrine", ORG);

/** Every file under the org's tree with its bytes, and the directory the link names. */
function treeState(): { dir: string; files: Record<string, string> } {
  const dir = realpathSync(linked());
  const files: Record<string, string> = {};
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) for (const l of readdirSync(join(dir, e.name))) files[`${e.name}/${l}`] = readFileSync(join(dir, e.name, l), "utf8");
    else files[e.name] = readFileSync(join(dir, e.name), "utf8");
  }
  return { dir, files };
}

const edit = () => {
  const file = join(linked(), "doctrine.md");
  writeFileSync(file, readFileSync(file, "utf8").replace("The default.", "The default, edited."));
};

describe("eris doctrine push", () => {
  // admits: boundary-io: a scoped layer the org saved must survive pull -> disk -> offline verify -> push; a tree that drops it refuses every pull (gate-contract-mismatch), which only the real disk round trip shows.
  it("an org policy with overrides pulls to a verified tree, and an edited layer pushes", async () => {
    live = { ...BUNDLE, overrides: { "repo:acme/app": { policy: { gates: { "sdk-check": "on" } } } } };
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull"])).rc).toBe(0);
    expect((await doctrine(["path"])).rc).toBe(0);
    const file = join(linked(), "overrides.yaml");
    const pulled = readFileSync(file, "utf8");

    writeFileSync(file, pulled.replace("sdk-check: on", "sdk-check: on\n    waive: true"));
    expect(slugOf((await doctrine(["push"])).stderr)).toBe("doctrine-push-invalid");
    expect(puts).toHaveLength(0);

    writeFileSync(file, pulled.replace("sdk-check: on", "sdk-check: lite"));
    const res = await doctrine(["push"]);
    expect(res.rc).toBe(0);
    expect(res.stdout + res.stderr).toContain("override repo:acme/app changed");
    expect((puts[0]!.body as { bundle: GatesOrgBundle }).bundle.overrides?.["repo:acme/app"]?.policy?.gates).toEqual({ "sdk-check": "lite" });
    expect((await doctrine(["path"])).rc).toBe(0);
  });

  // admits: boundary-io: policy.ask typed into overrides.yaml must reach the PUT and come back in the re-pulled tree; a schema without it refuses the push as doctrine-push-invalid, seen on exit status and the PUT body.
  it("pushes policy.ask from a layer override and a complete override in overrides.yaml", async () => {
    const complete = { mode: "complete" as const, active: "business-as-usual", postures: BUNDLE.postures };
    live = { ...BUNDLE, overrides: { "repo:acme/app": { policy: { gates: { "sdk-check": "on" } } }, "repo:acme/lab": complete } };
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull"])).rc).toBe(0);
    const ask = { mode: "paused", two_way_timeout: "8h", digest: "daily", session_budget: 2 } as const;
    const file = join(linked(), "overrides.yaml");
    const tree = parse(readFileSync(file, "utf8")) as NonNullable<GatesOrgBundle["overrides"]>;
    writeFileSync(
      file,
      stringify({
        ...tree,
        "repo:acme/app": { policy: { ...tree["repo:acme/app"]!.policy, ask } },
        "repo:acme/lab": { ...tree["repo:acme/lab"], postures: { ...BUNDLE.postures, "business-as-usual": { ...BUNDLE.postures["business-as-usual"]!, policy: { ask } } } },
      }),
    );
    const res = await doctrine(["push"]);
    expect([res.rc, slugOf(res.stderr)]).toEqual([0, undefined]);
    const sent = (puts[0]!.body as { bundle: GatesOrgBundle }).bundle.overrides!;
    expect(sent["repo:acme/app"]?.policy?.ask).toEqual(ask);
    expect(sent["repo:acme/lab"]?.postures?.["business-as-usual"]?.policy.ask).toEqual(ask);
    expect(parse(readFileSync(join(linked(), "overrides.yaml"), "utf8"))).toEqual(sent);
    expect((await doctrine(["path"])).rc).toBe(0);
  });

  it("saves nothing for an unedited tree: no PUT, the same tree, 'unchanged'", async () => {
    /** When push sends the tree it just pulled, every no-op push mints a policy version (and may widen it): observed on the PUT count and the tree bytes. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    const before = treeState();
    hits = [];
    const r = await doctrine(["push"]);
    expect(r).toEqual({ rc: 0, stdout: `org ${ORG}\tbundle_sha ${liveSha}\tversion unchanged\n`, stderr: "" });
    expect(puts).toEqual([]);
    expect(hits.some((h) => h.startsWith("PUT"))).toBe(false);
    expect(treeState().files).toEqual(before.files);
  });

  it("saves an edit once, with the bearer, and swaps in the saved bundle as a tree the offline verbs read", async () => {
    /** When push PUTs a bundle other than the edited files, or swaps in the old tree, the operator's edit is lost or never live: observed on the PUT body, the reply row and 'doctrine check' over the new tree. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(0);
    expect(r.stderr).toBe("INFO changed: posture business-as-usual changed\n");
    expect(puts).toHaveLength(1);
    expect(puts[0]!.auth).toBe(`Bearer ${LOGIN}`);
    expect((puts[0]!.body as { bundle: GatesOrgBundle }).bundle.postures["business-as-usual"]!.bullets).toEqual(["The default, edited.", "The established process."]);
    expect(Object.keys(puts[0]!.body as object)).toEqual(["bundle"]);
    expect(r.stdout).toBe(`org ${ORG}\tbundle_sha ${liveSha}\tversion 7\n`);
    expect(liveSha).not.toBe(await computeGatesBundleSha(BUNDLE, SETTINGS));
    const path = await doctrine(["path"]);
    expect(path.rc).toBe(0);
    expect((await doctrine(["check", "--file", path.stdout.trim()])).rc).toBe(0);
    expect(readFileSync(join(linked(), "doctrine.md"), "utf8")).toContain("The default, edited.");
  });

  it("json: { org, bundle_sha, version, saved_at, dir, pushed, widened, reasons, auth_mode, changed }", async () => {
    /** When json mode prints the text row, a caller parsing the push breaks: observed on stdout. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const r = await doctrine(["push"], "json");
    expect(r.rc).toBe(0);
    expect(JSON.parse(r.stdout)).toEqual({
      org: ORG,
      bundle_sha: liveSha,
      version: 7,
      saved_at: "2026-11-17T12:30:00.000Z",
      dir: realpathSync(linked()),
      pushed: true,
      widened: false,
      reasons: [],
      auth_mode: "cli",
      changed: ["posture business-as-usual changed"],
    });
    expect(r.stderr).toBe("");
  });

  it("refuses a stale base without a PUT and leaves the edited tree byte for byte as it was", async () => {
    /** When push saves over a policy that moved since the pull, the newer save is silently reverted; when it clears the tree on refusal, the operator's edits are gone: observed on the slug, the PUT count and the tree bytes. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const before = treeState();
    live = { ...BUNDLE, active: "rapid-prototype" };
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(r.stdout).toBe("");
    expect(slugOf(r.stderr)).toBe("doctrine-push-stale");
    expect(r.stderr).toContain("eris doctrine pull --force");
    expect(puts).toEqual([]);
    expect(treeState()).toEqual(before);
  });

  it("refuses a secret in the edited tree without a PUT or an approval request, names where it is and never prints it", async () => {
    /** When push does not scan, a credential pasted into a loop or posture is stored in every later version of the org's policy: observed on the slug, the PUT count and the tree bytes. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    const token = ["ghp", "a1B2c3D4".repeat(5)].join("_");
    const path = join(linked(), "doctrine.md");
    writeFileSync(path, readFileSync(path, "utf8").replace("The default.", `The default, with ${token}.`));
    const before = treeState();
    const r = await doctrine(["push"]);
    expect([r.rc, r.stdout, slugOf(r.stderr)]).toEqual([2, "", "gate-secret-detected"]);
    expect(r.stderr).toContain("postures.business-as-usual.bullets.0 holds a secret (github-pat)");
    expect(r.stderr).not.toContain(token);
    expect(puts).toEqual([]);
    expect(hits.some((h) => h.includes("/v1/mandates"))).toBe(false);
    expect(treeState()).toEqual(before);
  });

  it.each([
    [403, "admin_required", "doctrine-push-refused"],
    [403, "policy_widening_requires_passkey", "doctrine-push-needs-approval"],
    [405, "method_not_allowed", "doctrine-push-refused"],
    [409, "policy_version_conflict", "doctrine-push-stale"],
    [409, "bundle_version_unsupported", "doctrine-push-refused"],
    [413, "payload_too_large", "doctrine-push-invalid"],
    [422, "policy_invalid", "doctrine-push-invalid"],
    [401, "unauthorized", "eris-login-required"],
    [503, "unavailable", "gate-store-unreachable"],
    [418, "teapot", "gate-contract-mismatch"],
  ])("maps the gateway's %i %s to %s, sent once, and leaves the tree as it was", async (status, code, slug) => {
    /** When a refusal class maps to the wrong slug, the operator is told to fix the wrong thing (log in, pull, edit); when the client retries a refused save it can land twice: observed on the slug, the PUT count and the tree bytes. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const before = treeState();
    putAnswer = () => problem(status, code);
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe(slug);
    expect(r.stderr).not.toContain("INFO");
    expect(puts).toHaveLength(1);
    expect(treeState()).toEqual(before);
    expect(r.stderr).not.toContain(LOGIN);
  });

  // admits: integration: a widening save without an approval must tell the operator where to get one; the slug, the dash URL and the env var are the whole recovery path, and only the gateway's answer reaches them.
  it("names the approval page and ERIS_GATES_APPROVAL when the gateway wants a passkey approval", async () => {
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(403, "policy_widening_requires_passkey");
    const r = await doctrine(["push"]);
    expect(slugOf(r.stderr)).toBe("doctrine-push-needs-approval");
    expect(r.stderr).toContain("https://dash.sibylline.group/gates/approve");
    expect(r.stderr).toContain("ERIS_GATES_APPROVAL=<handle> eris doctrine push");
    expect(r.stderr).toContain("eris doctrine pull --force");
  });

  // admits: integration: an admin refusal must send the operator to 'eris login' as an admin, never to a per-org switch the gateway no longer reads.
  it("tells a non-admin bearer to sign in as an org admin, naming no flag", async () => {
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(403, "admin_required");
    const r = await doctrine(["push"]);
    expect(slugOf(r.stderr)).toBe("doctrine-push-refused");
    expect(r.stderr).toContain("eris login");
    expect(r.stderr).toContain("eris doctrine pull --force");
    expect(r.stderr.toLowerCase()).not.toContain("flag");
  });

  // admits: boundary-io: the approval must ride in the one PUT as mandate_handle beside bundle, or a widening save never lands; and it is a bearer capability, so no output may echo it.
  it("sends ERIS_GATES_APPROVAL as mandate_handle in the one PUT, saves, and never prints it", async () => {
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);
    const r = await doctrine(["push"], "text", { ERIS_GATES_APPROVAL: APPROVAL });
    expect(r.rc).toBe(0);
    expect(puts).toHaveLength(1);
    expect(Object.keys(puts[0]!.body as object)).toEqual(["bundle", "mandate_handle"]);
    expect((puts[0]!.body as { mandate_handle: string }).mandate_handle).toBe(APPROVAL);
    expect(r.stdout).toBe(`org ${ORG}\tbundle_sha ${liveSha}\tversion 7\n`);
    expect(r.stderr).toBe("INFO changed: posture business-as-usual changed\nINFO widened (mandate_passkey): loop one-shot edited; posture business-as-usual loosened\n");
    const json = await doctrine(["push"], "json", { ERIS_GATES_APPROVAL: APPROVAL });
    expect(`${r.stdout}${r.stderr}${json.stdout}${json.stderr}`).not.toContain(APPROVAL);
  });

  // admits: boundary-io: a mistyped approval must stop before the network, without echoing the value, rather than spend a request on a 400 the server will not explain.
  it("refuses a malformed ERIS_GATES_APPROVAL before any request, without echoing it", async () => {
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const before = treeState();
    hits = [];
    const bad = `mnd_${"x".repeat(20)}-not-a-handle`;
    const r = await doctrine(["push"], "text", { ERIS_GATES_APPROVAL: bad });
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("doctrine-push-needs-approval");
    expect(r.stderr).toContain("eris doctrine pull --force");
    expect(r.stderr).not.toContain(bad);
    expect(hits).toEqual([]);
    expect(treeState()).toEqual(before);
  });

  // admits: integration: when the mandate service refuses the sent approval (401 revoked included), the operator must be sent to approve again, not to 'eris login' or a contract-mismatch dead end.
  it.each([
    [403, "expired"],
    [403, "exhausted"],
    [403, "not_covered"],
    [401, "revoked"],
    [404, "unknown_mandate"],
    [403, "mandate_out_of_path"],
  ])("maps a refusal of the sent approval (%i %s) to doctrine-push-needs-approval, approve again", async (status, code) => {
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const before = treeState();
    putAnswer = () => problem(status, code);
    const r = await doctrine(["push"], "text", { ERIS_GATES_APPROVAL: APPROVAL });
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("doctrine-push-needs-approval");
    expect(r.stderr).toContain("approve again at https://dash.sibylline.group/gates/approve");
    expect(r.stderr).toContain("eris doctrine pull --force");
    expect(r.stderr).not.toContain(APPROVAL);
    expect(treeState()).toEqual(before);
  });

  // admits: integration: a 409 after an approval was sent may have spent it; the stale refusal must say so, or the rerun after a pull fails again on a used approval.
  it("says the approval may have been used when the save is stale after one was sent", async () => {
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(409, "policy_version_conflict");
    const r = await doctrine(["push"], "text", { ERIS_GATES_APPROVAL: APPROVAL });
    expect(slugOf(r.stderr)).toBe("doctrine-push-stale");
    expect(r.stderr).toContain("eris doctrine pull --force");
    expect(r.stderr).toContain("Your approval may have been used; approve again at https://dash.sibylline.group/gates/approve.");
    const plain = await doctrine(["push"]);
    expect(plain.stderr).not.toContain("Your approval");
  });

  it("refuses a file a bundle does not carry before any request, naming it", async () => {
    /** When push drops a stray file the swap would delete it with the old tree; when it reads the network first a broken tree still costs a round trip: observed on the slug, the message and the request log. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    writeFileSync(join(linked(), "notes.txt"), "keep me");
    hits = [];
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("doctrine-push-invalid");
    expect(r.stderr).toContain("notes.txt");
    expect(r.stderr).toContain("eris doctrine pull --force");
    expect(hits).toEqual([]);
    expect(readFileSync(join(linked(), "notes.txt"), "utf8")).toBe("keep me");
  });

  it("refuses an edit that no longer reads as a bundle before any request", async () => {
    /** When push sends a bundle the contract does not decode, the gateway sees a 422 for a mistake the client could name: observed on the slug and the request log. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    const file = join(linked(), "profiles.yaml");
    writeFileSync(file, "spine: [unclosed\n");
    hits = [];
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("doctrine-push-invalid");
    expect(hits).toEqual([]);
  });

  // admits: integration: lax GatesOrgBundle decode strips signoff.waive so push would print unchanged and overwrite the edited tree; observed on exit status, slug, key path, request log and on-disk tree bytes.
  it("refuses a posture policy key the bundle contract does not carry (signoff.waive) before any request, leaving the tree intact", async () => {
    /** When push decodes a posture policy laxly, an unsupported key such as signoff.waive is stripped, bundle_sha still matches live, and push prints unchanged while discarding the edit: observed on the exit status, slug, stderr key path, request log and tree bytes. */
    live = {
      ...BUNDLE,
      postures: {
        ...BUNDLE.postures,
        "business-as-usual": {
          ...BUNDLE.postures["business-as-usual"]!,
          policy: { ...BUNDLE.postures["business-as-usual"]!.policy, signoff: { "one-way": "human", "two-way": "self" } },
        },
      },
    };
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull"])).rc).toBe(0);
    const docPath = join(linked(), "doctrine.md");
    const orig = readFileSync(docPath, "utf8");
    const bauAt = orig.indexOf("## business-as-usual");
    const edited = orig.slice(0, bauAt) + orig.slice(bauAt).replace("two-way: self\n", "two-way: self\n    waive:\n      auth:\n        - posture-check\n");
    expect(edited).not.toBe(orig);
    writeFileSync(docPath, edited);
    const before = treeState();
    hits = [];
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(r.stdout).toBe("");
    expect(slugOf(r.stderr)).toBe("doctrine-push-invalid");
    expect(r.stderr).toContain("doctrine.md: business-as-usual: policy.signoff.waive");
    expect(r.stderr).not.toContain("doctrine check");
    expect(hits).toEqual([]);
    expect(treeState()).toEqual(before);
  });

  // admits: algorithmic: covers nested policy structs (signoff.waive, signoff.raise.<surface>.<unknown>, ask.<unknown>, user_impact.U4), fence-root sibling keys, profiles.yaml union objects and co-occurring valid edits without echoing rejected values.
  it("refuses unknown keys alongside a real edit across policy, fence root and profiles.yaml, naming every key and echoing no value", async () => {
    /** When an unsupported key rides beside a real edit, at the fence root or inside a profiles.yaml object, lax decode would save the rest and drop the key silently; values must never echo in the refusal: observed on stderr, request log and tree bytes. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    const sentinel = "NEVER_ECHO_VALUE_9911";
    const docPath = join(linked(), "doctrine.md");
    const orig = readFileSync(docPath, "utf8");
    const bauAt = orig.indexOf("## business-as-usual");
    const editedDoc =
      orig.slice(0, bauAt) +
      orig
        .slice(bauAt)
        .replace("- The default.", "- The default, edited.")
        .replace(
          "  profile_default: deep\n",
          `  profile_default: deep\n  signoff:\n    one-way: human\n    waive: ${sentinel}\n    raise:\n      auth:\n        ship:\n          - e2e\n  ask:\n    session_budget: 5\n    cadence: ${sentinel}\n  user_impact:\n    U4:\n      - e2e\n`,
        )
        .replace("\n```\n", "\nextra_root: true\n```\n");
    writeFileSync(docPath, editedDoc);
    const profPath = join(linked(), "profiles.yaml");
    writeFileSync(profPath, `${readFileSync(profPath, "utf8")}custom:\n  require:\n    - final-gates\n  extra_prof: ${sentinel}\n`);
    const before = treeState();
    hits = [];
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("doctrine-push-invalid");
    for (const keyPath of [
      "doctrine.md: business-as-usual: extra_root",
      "doctrine.md: business-as-usual: policy.ask.cadence",
      "doctrine.md: business-as-usual: policy.signoff.waive",
      "doctrine.md: business-as-usual: policy.signoff.raise.auth.ship",
      "doctrine.md: business-as-usual: policy.user_impact.U4",
      "profiles.yaml: custom.extra_prof",
    ]) {
      expect(r.stderr).toContain(keyPath);
    }
    expect(`${r.stdout}${r.stderr}`).not.toContain(sentinel);
    expect(hits).toEqual([]);
    expect(treeState()).toEqual(before);
  });

  // admits: boundary-io: exercises YAML quoting of '*' wildcard keys, :qualifier gate tokens, readBundleSections, decodeOrgBundleStrict, computeGatesBundleSha, verifyTree and pulledTree across real HTTP and filesystem boundaries.
  it("round-trips signoff.unlock and signoff.raise (surface and * wildcard with qualifiers) through push, pull, path, check and pulledTree", async () => {
    /** When signoff.unlock or signoff.raise is dropped or mis-serialized across renderBundle, YAML parse and bundle_sha verification, push fails or loses the fields and pulledTree fails doctrine-local-modified: observed on PUT body, live bundle, doctrine path/check and pulledTree. */
    live = {
      ...BUNDLE,
      postures: {
        ...BUNDLE.postures,
        "business-as-usual": {
          ...BUNDLE.postures["business-as-usual"]!,
          policy: { ...BUNDLE.postures["business-as-usual"]!.policy, signoff: { "one-way": "human", "two-way": "self" } },
        },
      },
    };
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull"])).rc).toBe(0);
    const docPath = join(linked(), "doctrine.md");
    const orig = readFileSync(docPath, "utf8");
    const bauAt = orig.indexOf("## business-as-usual");
    expect(bauAt).toBeGreaterThan(-1);
    const edited =
      orig.slice(0, bauAt) +
      orig
        .slice(bauAt)
        .replace(
          "two-way: self\n",
          'two-way: self\n    unlock: on\n    raise:\n      auth:\n        merge:\n          - e2e\n          - audit-surfaces:clean\n      "*":\n        deploy:\n          - adversarial-review:max\n',
        );
    expect(edited).not.toBe(orig);
    writeFileSync(docPath, edited);

    const saved = await doctrine(["push"]);
    expect(saved.rc).toBe(0);
    expect(saved.stdout).toBe(`org ${ORG}\tbundle_sha ${liveSha}\tversion 7\n`);
    expect(puts).toHaveLength(1);
    expect(live.postures["business-as-usual"]?.policy.signoff).toEqual({
      "one-way": "human",
      "two-way": "self",
      unlock: "on",
      raise: {
        auth: { merge: ["e2e", "audit-surfaces:clean"] },
        "*": { deploy: ["adversarial-review:max"] },
      },
    });

    const ctx = {
      erisDir: REPO,
      env: { PATH: process.env.PATH, HOME: home },
      format: "text" as const,
      stdout: { write: () => true },
      stderr: { write: () => true },
    };
    const afterPush = await pulledTree(ctx, { home, cwd: sandbox });
    expect(afterPush.ok && afterPush.value?.bundleSha).toBe(liveSha);

    expect((await doctrine(["pull"])).rc).toBe(0);
    const afterPull = await pulledTree(ctx, { home, cwd: sandbox });
    expect(afterPull.ok && afterPull.value?.bundleSha).toBe(liveSha);
    const path = await doctrine(["path"]);
    expect(path.rc).toBe(0);
    expect((await doctrine(["check", "--file", path.stdout.trim()])).rc).toBe(0);
    const onDisk = readFileSync(join(linked(), "doctrine.md"), "utf8");
    expect(onDisk).toContain("unlock: on");
    expect(onDisk).toContain("audit-surfaces:clean");
    expect(onDisk).toContain("adversarial-review:max");
  });

  // admits: boundary-io: positive control proving strict unknown-key rejection still accepts YAML comments/layout normalization and open Record maps (gates, close).
  it("still accepts YAML comments and custom Record keys (gates, close) when pushing", async () => {
    /** When strict decoding treats open Record maps or YAML comments as unknown keys, legitimate hand-edits break: observed on unchanged and saved push outcomes. */
    expect((await doctrine(["pull"])).rc).toBe(0);
    const docPath = join(linked(), "doctrine.md");
    const orig = readFileSync(docPath, "utf8");
    const bauAt = orig.indexOf("## business-as-usual");
    writeFileSync(docPath, orig.slice(0, bauAt) + orig.slice(bauAt).replace("policy:\n", "# operator note\npolicy:\n"));
    const noop = await doctrine(["push"]);
    expect(noop.rc).toBe(0);
    expect(noop.stdout).toBe(`org ${ORG}\tbundle_sha ${liveSha}\tversion unchanged\n`);
    expect(puts).toEqual([]);
    const nextDoc = readFileSync(join(linked(), "doctrine.md"), "utf8");
    const bau2 = nextDoc.indexOf("## business-as-usual");
    writeFileSync(
      join(linked(), "doctrine.md"),
      nextDoc.slice(0, bau2) + nextDoc.slice(bau2).replace("  profile_default: deep\n", "  profile_default: deep\n  gates:\n    custom-gate: on\n  close:\n    custom-close: off\n"),
    );
    const saved = await doctrine(["push"]);
    expect(saved.rc).toBe(0);
    expect(puts).toHaveLength(1);
    expect(live.postures["business-as-usual"]?.policy.gates?.["custom-gate"]).toBe("on");
    expect(live.postures["business-as-usual"]?.policy.close?.["custom-close"]).toBe("off");
  });

  it("with no pulled policy exits 3, doctrine-file-missing, without a request", async () => {
    /** When push has no base it would save whatever it finds: observed on the slug and the request log. */
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("doctrine-file-missing");
    expect(hits).toEqual([]);
  });

  it("with no login exits 3 and never sends a request", async () => {
    /** When push runs without a bearer it either crashes or sends one anonymously: observed on the slug and the request log. */
    rmSync(join(home, ".eris", "yaks.json"));
    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe("eris-login-required");
    expect(hits).toEqual([]);
  });

  // admits: integration: exercises the full 403 policy_widening_requires_passkey -> POST /v1/mandates/requests (with org TTL and context) -> sign_url on stderr + TTY browser open -> header-only mct_ claim poll -> single resend PUT with claimed mnd_ handle across real loopback HTTP.
  it("opens a passkey approval request with context and org TTL on widening 403, polls claim with Redacted mct_, and resends PUT once without leaking bearers", async () => {
    /** When push drops context, sends mct_ in a URL, prints mnd_/mct_, skips browser open on a TTY or retries PUT more than once, the approval handoff fails or leaks credentials: observed across loopback HTTP, opened URLs and captured streams. */
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    liveSettings = { ...SETTINGS, approval_ttl_seconds: 900 };
    liveSha = await computeGatesBundleSha(live, liveSettings);
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);

    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);

    const openedUrls: string[] = [];
    let polls = 0;
    const r = await doctrine(
      ["push"],
      "text",
      {
        CLAUDE_CODE_SESSION_ID: "ses_push_1",
        REX_BLOCK: "block:01a28c28-5c3d-70e6-ac7c-7a962997dfac",
        REX_SESSION: "session:01a28c1e-80e0-7f3e-b58c-151d81ba91de",
      },
      {
        isTTY: () => true,
        platform: "darwin",
        openBrowser: async (u) => {
          openedUrls.push(u);
        },
        sleep: async () => {
          polls += 1;
          if (polls === 1) mandateFake!.signNext();
        },
      },
    );

    expect(r.rc).toBe(0);
    expect(puts).toHaveLength(2);
    expect((puts[0]!.body as { mandate_handle?: string }).mandate_handle).toBeUndefined();
    const claimedHandle = (puts[1]!.body as { mandate_handle?: string }).mandate_handle!;
    expect(claimedHandle).toMatch(new RegExp(`^mnd_${ORG}_[A-Za-z0-9_-]{43}$`));
    expect(mandateRequestBodies).toEqual([
      {
        terms: {
          exp: nowS + 900,
          max_depth: 0,
          max_uses: 1,
          scopes: ["sr:us:mandate:org:configure?surface=gates"],
        },
        ttl_seconds: 900,
        context: {
          summary: "Push Gates policy: posture business-as-usual changed",
          session: "session:ses_push_1",
          rex_target: "block:01a28c28-5c3d-70e6-ac7c-7a962997dfac",
        },
      },
    ]);
    const req = mandateFake.requests()[0]!;
    expect(openedUrls).toEqual([`https://dash.sibylline.group/mandate/requests/${req.request_id}`]);
    expect(r.stderr).toContain(`https://dash.sibylline.group/mandate/requests/${req.request_id}`);
    expect(r.stdout).toBe(`org ${ORG}\tbundle_sha ${liveSha}\tversion 7\n`);
    expect(r.stderr).toContain("INFO widened (mandate_passkey):");
    expect(mandateState.claims.length).toBeGreaterThanOrEqual(2);
    expect(mandateState.claims.every((c) => c.viaHeader && !c.viaQuery)).toBe(true);
    expect(hits.some((h) => h.includes("mct_") || h.includes("mnd_"))).toBe(false);
    // Neither the claim token, the minted handle, nor their 43-char secrets may ever reach stdout or stderr.
    const claimSecret = req.token.slice(-43);
    const handleSecret = claimedHandle.slice(-43);
    for (const secret of [req.token, claimSecret, claimedHandle, handleSecret]) {
      expect(r.stdout + r.stderr).not.toContain(secret);
    }
  });

  // admits: integration: proves --no-open suppresses browser launch on a TTY, OPENCODE_SESSION_ID/REX_SESSION fallbacks and 300s default TTL work, and --output json keeps stdout clean JSON while sign_url prints to stderr.
  it("respects --no-open on a TTY, defaults TTL to 300s, uses OPENCODE_SESSION_ID and REX_SESSION fallbacks, and keeps --output json stdout pure JSON", async () => {
    /** When --no-open still launches a browser, default TTL drifts from 300s, or sign_url leaks into JSON stdout, scripts and headless terminals break: observed on opened URLs, request body and parsed stdout. */
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);

    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);

    const openedUrls: string[] = [];
    const r = await doctrine(
      ["push", "--no-open"],
      "json",
      {
        OPENCODE_SESSION_ID: "ses_opencode_9",
        REX_BLOCK: "https://evil.example/not-a-rex-target",
        REX_SESSION: "01a28c1e-80e0-7f3e-b58c-151d81ba91de",
      },
      {
        isTTY: () => true,
        openBrowser: async (u) => {
          openedUrls.push(u);
        },
        sleep: async () => {
          mandateFake!.signNext();
        },
      },
    );

    expect(r.rc).toBe(0);
    expect(openedUrls).toEqual([]);
    expect(mandateRequestBodies[0]).toEqual({
      terms: {
        exp: nowS + 300,
        max_depth: 0,
        max_uses: 1,
        scopes: ["sr:us:mandate:org:configure?surface=gates"],
      },
      ttl_seconds: 300,
      context: {
        summary: "Push Gates policy: posture business-as-usual changed",
        session: "session:ses_opencode_9",
        rex_target: "session:01a28c1e-80e0-7f3e-b58c-151d81ba91de",
      },
    });
    const parsed = JSON.parse(r.stdout) as { pushed: boolean; auth_mode: string };
    expect(parsed).toMatchObject({ pushed: true, auth_mode: "mandate_passkey" });
    expect(r.stderr).toContain("https://dash.sibylline.group/mandate/requests/");
  });

  // admits: integration: verifies --no-wait skips POST /v1/mandates/requests, unavailable request endpoints fall back cleanly, timeout exits 124, hostile echoed bearers fail closed, and a refused resend PUT never loops.
  it("handles --no-wait, unavailable request fallback, timeout exit 124, hostile bearer echo, and refused resend without looping", async () => {
    /** When --no-wait still polls, an unavailable request service hides manual approval guidance, a hostile bearer echo falls back instead of failing closed, or a refused resend loops into a second request, operators lose control or secrets leak: observed across loopback request logs and exit codes. */
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);

    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(403, "policy_widening_requires_passkey");

    // 1. --no-wait skips opening any Mandate request and returns manual fallback refusal.
    const noWait = await doctrine(["push", "--no-wait"]);
    expect(noWait.rc).toBe(3);
    expect(slugOf(noWait.stderr)).toBe("doctrine-push-needs-approval");
    expect(mandateRequestBodies).toHaveLength(0);
    expect(puts).toHaveLength(1);

    // 2. Service unavailable (503) and 404 not_found on POST /v1/mandates/requests fall back cleanly to manual refusal.
    for (const fail of [
      { status: 503, code: "mandate_unavailable" },
      { status: 404, code: "not_found" },
    ]) {
      puts = [];
      mandateState.fail = fail;
      const unavailable = await doctrine(["push"]);
      expect(unavailable.rc).toBe(3);
      expect(slugOf(unavailable.stderr)).toBe("doctrine-push-needs-approval");
      expect(unavailable.stderr).toContain("ERIS_GATES_APPROVAL=<handle> eris doctrine push");
      expect(puts).toHaveLength(1);
    }
    mandateState.fail = null;

    // 3. Hostile server echoing claim_token inside sign_url fails closed with mandate-contract-mismatch.
    mandateState.tamper = "request-sign-url";
    const hostile = await doctrine(["push"]);
    expect(hostile.rc).toBe(3);
    expect(hostile.stdout).toBe("");
    expect(slugOf(hostile.stderr)).toBe("mandate-contract-mismatch");
    expect(hostile.stderr).not.toMatch(/[A-Za-z0-9_-]{43}/);
    mandateState.tamper = null;

    // 4. Waiting past request expiry exits 124 with mandate-request-timeout and empty stdout.
    let clockMs = nowS * 1000;
    const timedOut = await doctrine(["push"], "text", {}, {
      now: () => new Date(clockMs),
      sleep: async () => {
        clockMs += 400_000;
      },
    });
    expect(timedOut.rc).toBe(124);
    expect(timedOut.stdout).toBe("");
    expect(slugOf(timedOut.stderr)).toBe("mandate-request-timeout");

    // 5. Resend PUT refusal never loops into a second Mandate request.
    puts = [];
    mandateRequestBodies = [];
    const refusedResend = await doctrine(["push"], "text", {}, {
      sleep: async () => {
        mandateFake!.signNext();
      },
    });
    expect(refusedResend.rc).toBe(3);
    expect(slugOf(refusedResend.stderr)).toBe("doctrine-push-needs-approval");
    expect(mandateRequestBodies).toHaveLength(1);
    expect(puts).toHaveLength(2);
  });

  // admits: integration: pins sign_url origin validation (default https://dash.sibylline.group, invalid port > 65535, and injectable signUrlOrigin) so hostile sign links are never printed, opened, or polled.
  it("rejects hostile sign_url origins and invalid ports before printing, opening a browser, or polling", async () => {
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(403, "policy_widening_requires_passkey");

    for (const badOrigin of ["https://evil.example", "https://dash.sibylline.group:99999"]) {
      mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: badOrigin });
      mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);
      const openedUrls: string[] = [];
      const r = await doctrine(["push"], "text", {}, {
        isTTY: () => true,
        platform: "darwin",
        openBrowser: async (u) => {
          openedUrls.push(u);
        },
      });
      expect(r.rc).toBe(3);
      expect(r.stdout).toBe("");
      expect(slugOf(r.stderr)).toBe("mandate-contract-mismatch");
      expect(r.stderr).not.toContain(badOrigin);
      expect(openedUrls).toEqual([]);
      expect(mandateState.claims).toEqual([]);
    }

    // Reject same-origin sign_url carrying userinfo, query, fragment, or a non-/mandate/requests/ pathname.
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);
    for (const badSignUrl of [
      ["https://user:pass", "dash.sibylline.group/mandate/requests/01JZ8K3M4N0000000000000001"].join("@"),
      "https://dash.sibylline.group/mandate/requests/01JZ8K3M4N0000000000000001?next=https://evil.example",
      "https://dash.sibylline.group/mandate/requests/01JZ8K3M4N0000000000000001#frag",
      "https://dash.sibylline.group/gates/approve",
    ]) {
      signUrlOverride = badSignUrl;
      const openedUrls: string[] = [];
      const r = await doctrine(["push"], "text", {}, {
        isTTY: () => true,
        platform: "darwin",
        openBrowser: async (u) => {
          openedUrls.push(u);
        },
      });
      expect(r.rc).toBe(3);
      expect(r.stdout).toBe("");
      expect(slugOf(r.stderr)).toBe("mandate-contract-mismatch");
      expect(r.stderr).not.toContain(badSignUrl);
      expect(openedUrls).toEqual([]);
      expect(mandateState.claims).toEqual([]);
    }
    signUrlOverride = null;

    // Injectable signUrlOrigin permits an alternate trusted origin in tests, and a sync throw in openBrowser is swallowed cleanly.
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.staging.example" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);
    const r = await doctrine(["push"], "text", {}, {
      signUrlOrigin: "https://dash.staging.example",
      isTTY: () => true,
      platform: "darwin",
      openBrowser: () => {
        throw new Error("sync browser launcher failure");
      },
      sleep: async () => {
        mandateFake!.signNext();
      },
    });
    expect(r.rc).toBe(0);
    expect(r.stderr).toContain("https://dash.staging.example/mandate/requests/");
  });

  // admits: algorithmic: verifies client-side poll deadline cap bounds a server returning year-9999 expires_at to ttlSeconds (exit 124) and invalid ttlSeconds fails closed before any network call.
  it("caps poll deadline client-side against far-future server expires_at and rejects out-of-range ttlSeconds", async () => {
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    mandateFake = makeMandateFake({
      orgId: ORG,
      now: () => nowS,
      signOrigin: "https://dash.sibylline.group",
      expiresAtOverride: 253402300799,
    });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);

    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(403, "policy_widening_requires_passkey");

    let clockMs = nowS * 1000;
    let totalSleptMs = 0;
    const r = await doctrine(["push"], "text", {}, {
      now: () => new Date(clockMs),
      pollMs: 60_000,
      sleep: async (ms) => {
        totalSleptMs += ms;
        clockMs += ms;
      },
    });
    expect(r.rc).toBe(124);
    expect(r.stdout).toBe("");
    expect(slugOf(r.stderr)).toBe("mandate-request-timeout");
    expect(totalSleptMs).toBe(300_000);

    // Invalid ttlSeconds fails closed with mandate-contract-mismatch before any fetch.
    for (const badTtl of [0, 59, 3601, Number.NaN, 120.5, -10]) {
      let called = false;
      const out = await obtainGatesApproval({
        ctx: {
          erisDir: REPO,
          env: { PATH: process.env.PATH, HOME: home },
          format: "text",
          stdout: { write: () => true },
          stderr: { write: () => true },
        },
        bearer: { url: `http://127.0.0.1:${server.port}`, token: LOGIN },
        deps: {
          fetch: (async () => {
            called = true;
            return new Response(null, { status: 500 });
          }) as unknown as typeof globalThis.fetch,
        },
        summary: "Push Gates policy",
        fallbackSummary: "Push Gates policy",
        ttlSeconds: badTtl,
      });
      expect(out.kind).toBe("failed");
      if (out.kind === "failed") expect(out.failure.slug).toBe("mandate-contract-mismatch");
      expect(called).toBe(false);
    }
  });

  // admits: integration: verifies SSH sessions and headless Linux suppress browser auto-open, while desktop sessions pass only an allowlisted env free of unrelated secrets.
  it("suppresses browser auto-open over SSH and headless Linux, and passes only allowlisted env vars", async () => {
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);

    const runWith = async (env: Record<string, string>, platform: NodeJS.Platform) => {
      live = BUNDLE;
      liveSha = await computeGatesBundleSha(live, SETTINGS);
      expect((await doctrine(["pull"])).rc).toBe(0);
      edit();
      putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);
      const calls: Array<{ url: string; env: Readonly<Record<string, string>> }> = [];
      const r = await doctrine(["push"], "text", env, {
        isTTY: () => true,
        platform,
        openBrowser: (url, childEnv) => {
          calls.push({ url, env: childEnv });
        },
        sleep: async () => {
          mandateFake!.signNext();
        },
      });
      expect(r.rc).toBe(0);
      return calls;
    };

    // SSH suppression on macOS desktop TTY
    for (const sshEnv of [
      { SSH_CONNECTION: "10.0.0.1 12345 10.0.0.2 22" },
      { SSH_CLIENT: "10.0.0.1 12345 22" },
      { SSH_TTY: "/dev/pts/0" },
    ] as Record<string, string>[]) {
      expect(await runWith(sshEnv, "darwin")).toEqual([]);
    }

    // Linux headless suppression (no DISPLAY and no WAYLAND_DISPLAY)
    expect(await runWith({}, "linux")).toEqual([]);

    // Linux desktop with DISPLAY opens and receives ONLY allowlisted env keys
    const linuxCalls = await runWith(
      {
        DISPLAY: ":0",
        WAYLAND_DISPLAY: "wayland-0",
        LANG: "en_US.UTF-8",
        LC_ALL: "en_US.UTF-8",
        XDG_RUNTIME_DIR: "/run/user/1000",
        DBUS_SESSION_BUS_ADDRESS: "unix:path=/run/user/1000/bus",
        BROWSER: "firefox",
        TMPDIR: "/var/tmp/custom",
        USER: "alice",
        GH_TOKEN: "ghp_secret",
        ERIS_MANDATE: APPROVAL,
        AWS_SECRET_ACCESS_KEY: "aws_secret",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        ERIS_YAKS_TOKEN: LOGIN,
      },
      "linux",
    );
    expect(linuxCalls).toHaveLength(1);
    const passedEnv = linuxCalls[0]!.env;
    expect(passedEnv.DISPLAY).toBe(":0");
    expect(passedEnv.WAYLAND_DISPLAY).toBe("wayland-0");
    expect(passedEnv.LANG).toBe("en_US.UTF-8");
    expect(passedEnv.LC_ALL).toBe("en_US.UTF-8");
    expect(passedEnv.XDG_RUNTIME_DIR).toBe("/run/user/1000");
    expect(passedEnv.DBUS_SESSION_BUS_ADDRESS).toBe("unix:path=/run/user/1000/bus");
    expect(passedEnv.BROWSER).toBe("firefox");
    expect(passedEnv.TMPDIR).toBe("/var/tmp/custom");
    expect(passedEnv.USER).toBe("alice");
    expect(passedEnv.HOME).toBe(home);
    for (const forbidden of ["GH_TOKEN", "ERIS_MANDATE", "AWS_SECRET_ACCESS_KEY", "ANTHROPIC_API_KEY", "ERIS_YAKS_TOKEN"]) {
      expect(passedEnv[forbidden]).toBeUndefined();
    }
  });

  // admits: integration: proves concurrent bundle_sha drift during passkey wait refuses doctrine-push-stale before sending a second PUT, 409 on resend maps to doctrine-push-stale, and successful post-wait materialize writes a fresh pulled_at timestamp.
  it("refuses concurrent bundle_sha drift during passkey wait, maps resend 409 to doctrine-push-stale, and refreshes pulled_at after wait", async () => {
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);

    // 1. Concurrent save lands while waiting for passkey -> re-fetch detects bundle_sha drift, refuses without a second PUT or handle leak.
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    const beforeDrift = treeState();
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);
    const drifted = await doctrine(["push"], "text", {}, {
      sleep: async () => {
        live = { ...BUNDLE, active: "rapid-prototype" };
        liveSha = await computeGatesBundleSha(live, SETTINGS);
        mandateFake!.signNext();
      },
    });
    expect(drifted.rc).toBe(3);
    expect(slugOf(drifted.stderr)).toBe("doctrine-push-stale");
    expect(drifted.stderr).toContain("claimed and discarded unspent");
    expect(puts).toHaveLength(1);
    expect(treeState()).toEqual(beforeDrift);
    expect(drifted.stdout + drifted.stderr).not.toContain("mnd_");

    // 1b. Post-claim policy re-read fails (503) -> fails with gate-store-unreachable and notes the claimed approval was discarded unspent, no second PUT, no handle leak.
    live = BUNDLE;
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull", "--force"])).rc).toBe(0);
    edit();
    puts = [];
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);
    const postClaimDown = await doctrine(["push"], "text", {}, {
      sleep: async () => {
        policyGetAnswer = () => problem(503, "service_unavailable");
        mandateFake!.signNext();
      },
    });
    policyGetAnswer = null;
    expect(postClaimDown.rc).toBe(3);
    expect(slugOf(postClaimDown.stderr)).toBe("gate-store-unreachable");
    expect(postClaimDown.stderr).toContain("claimed and discarded unspent");
    expect(puts).toHaveLength(1);
    expect(postClaimDown.stdout + postClaimDown.stderr).not.toContain("mnd_");

    // 2. Race right at resend PUT (409 policy_version_conflict) -> doctrine-push-stale with approval-used note, no handle leak.
    live = BUNDLE;
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull", "--force"])).rc).toBe(0);
    edit();
    puts = [];
    putAnswer = (body) =>
      body.mandate_handle === undefined
        ? problem(403, "policy_widening_requires_passkey")
        : problem(409, "policy_version_conflict");
    const conflicted = await doctrine(["push"], "text", {}, {
      sleep: async () => {
        mandateFake!.signNext();
      },
    });
    expect(conflicted.rc).toBe(3);
    expect(slugOf(conflicted.stderr)).toBe("doctrine-push-stale");
    expect(conflicted.stderr).toContain("Your approval may have been used");
    expect(puts).toHaveLength(2);
    const claimed = String((puts[1]!.body as { mandate_handle?: string }).mandate_handle ?? "");
    expect(conflicted.stdout + conflicted.stderr).not.toContain(claimed);
    expect(conflicted.stdout + conflicted.stderr).not.toContain(claimed.slice(-43));

    // 3. Successful post-wait retry refreshes manifest.json pulled_at with post-PUT clock time.
    live = BUNDLE;
    liveSha = await computeGatesBundleSha(live, SETTINGS);
    expect((await doctrine(["pull", "--force"])).rc).toBe(0);
    edit();
    putAnswer = (body) => (body.mandate_handle === undefined ? problem(403, "policy_widening_requires_passkey") : null);
    let clockMs = Date.parse("2026-11-17T12:00:00.000Z");
    const fresh = await doctrine(["push"], "text", {}, {
      now: () => new Date(clockMs),
      sleep: async () => {
        clockMs += 120_000;
        mandateFake!.signNext();
      },
    });
    expect(fresh.rc).toBe(0);
    const manifest = JSON.parse(readFileSync(join(linked(), "manifest.json"), "utf8")) as { pulled_at: string };
    expect(manifest.pulled_at).toBe("2026-11-17T12:02:00.000Z");
  });

  // admits: integration: proves auth, entitlement, rate-limit, and contract errors from POST /v1/mandates/requests fail closed instead of downgrading to manual approval fallback.
  it.each([
    [{ status: 401, code: "unauthorized" }, "eris-login-required"],
    [{ status: 403, code: "forbidden" }, "mandate-store-forbidden"],
    [{ status: 429, code: "rate_limited" }, "mandate-rate-limited"],
  ] as const)("fails closed with %s when POST /v1/mandates/requests returns %o", async (fail, expectedSlug) => {
    const nowS = Math.floor(Date.parse("2026-11-17T12:00:00.000Z") / 1000);
    mandateFake = makeMandateFake({ orgId: ORG, now: () => nowS, signOrigin: "https://dash.sibylline.group" });
    mandateState = mandateGatewayState(ORG, mandateFake, LOGIN);
    expect((await doctrine(["pull"])).rc).toBe(0);
    edit();
    putAnswer = () => problem(403, "policy_widening_requires_passkey");
    if (fail.status === 429) mandateState.rateLimited = true;
    else mandateState.fail = { status: fail.status, code: fail.code };

    const r = await doctrine(["push"]);
    expect(r.rc).toBe(3);
    expect(slugOf(r.stderr)).toBe(expectedSlug);
    expect(puts).toHaveLength(1);
  });
});

describe("bundleChanges", () => {
  // admits: algorithmic: the changed list is the operator's only summary of what a save touched; a missed or misnamed part (a removed posture read as unchanged, a loop edit hidden) misreports the save.
  it("names active, each posture and loop by kind of change, and profiles; none for an equal bundle", () => {
    expect(bundleChanges(BUNDLE, structuredClone(BUNDLE))).toEqual([]);
    const next = structuredClone(BUNDLE) as { -readonly [K in keyof GatesOrgBundle]: GatesOrgBundle[K] } & Record<string, unknown>;
    const postures = next.postures as Record<string, unknown>;
    const loops = next.loops as Record<string, string>;
    next.active = "rapid-prototype";
    delete postures["business-as-usual"];
    postures["lock-in"] = { name: "Lock in", bullets: ["Careful."], policy: {} };
    (postures["rapid-prototype"] as { bullets: string[] }).bullets = ["Faster."];
    (next.profiles as Record<string, unknown>).extra = ["final-gates"];
    loops["one-shot"] = "# One shot\n\nEdited.\n";
    loops["sweep"] = "# Sweep\n";
    expect(bundleChanges(BUNDLE, next as GatesOrgBundle)).toEqual([
      "active",
      "posture business-as-usual removed",
      "posture lock-in added",
      "posture rapid-prototype changed",
      "profiles",
      "loop one-shot edited",
      "loop sweep added",
    ]);
    const dropped = structuredClone(BUNDLE) as GatesOrgBundle;
    delete (dropped.loops as Record<string, string>)["one-shot"];
    expect(bundleChanges(BUNDLE, dropped)).toEqual(["loop one-shot removed"]);
  });

  // admits: algorithmic: a re-rendered tree reorders object keys; reading key order as a change would report every untouched posture as changed.
  it("ignores key order", () => {
    const reversed = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).reverse()) as T;
    const postures = Object.fromEntries(Object.entries(BUNDLE.postures).map(([slug, p]) => [slug, reversed(p)]));
    const reordered = { loops: BUNDLE.loops, profiles: reversed(BUNDLE.profiles), postures, active: BUNDLE.active } as GatesOrgBundle;
    expect(bundleChanges(BUNDLE, reordered)).toEqual([]);
  });
});
