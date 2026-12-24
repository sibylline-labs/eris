/** `eris demeter connectors` against a loopback `/v1/demeter/connectors` fixture, through the live gateway adapter. */
import { afterAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";
import { loginBearer } from "../src/cli/gateway";
import { gatewayDemeter } from "../plugins/demeter/adapter";
import { runDemeter } from "../plugins/demeter/demeter";
import { sandbox } from "./helpers/blackbox";

setDefaultTimeout(60_000);

const ORG = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AT = "2026-12-20T10:00:00.000Z";
const SECRET = "k3y-that-must-not-print";
const AUDIENCE = "//iam.googleapis.com/projects/42/locations/global/workloadIdentityPools/pool-one/providers/demeter";
const EMAIL = ["agent-runner", "acme-prod.iam.gserviceaccount.com"].join("@");

const base = { connector_id: ORG, rules: [{ host: "api.example.com", methods: ["GET"], path_prefixes: ["/v1"] }], repos: ["acme/app"], triggers: ["manual"], version: 1, created_at: AT, updated_at: AT };
const held = { ...base, slug: "logs-api", auth: { kind: "static_bearer" }, has_secret: true, secret_version: 2 };
const google = { ...base, slug: "gke-prod", auth: { kind: "gcp_wif", audience: AUDIENCE, service_account_email: EMAIL }, has_secret: false, secret_version: 0 };
const trust = (repo: string) => ({ issuer: "https://api.example.com/oidc/demeter", audience: AUDIENCE, subjects: [`org:${ORG}:repo:${repo}:connector:gke-prod`] });
const passed = { ok: true, checks: [{ check: "config", ok: true, error_code: null, latency_ms: 0 }], repo: "acme/app", hint: null };

interface Seen {
  readonly method: string;
  readonly path: string;
  readonly body: unknown;
}
let seen: Seen[] = [];
let answer: (req: Seen) => Response;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(r) {
    const text = await r.text();
    const req = { method: r.method, path: new URL(r.url).pathname.replace("/v1/demeter", ""), body: text === "" ? undefined : JSON.parse(text) };
    seen.push(req);
    return answer(req);
  },
});
afterAll(() => void server.stop(true));
const url = `http://127.0.0.1:${server.port}`;

const replyFor = ({ method, path }: Seen): unknown => {
  if (path === "/connectors") return method === "GET" ? [held, google] : held;
  if (path.endsWith("/test")) return passed;
  if (method === "DELETE") return { deleted: true };
  return path === "/connectors/gke-prod" ? { ...google, trust: trust("acme/app") } : path.endsWith("/secret") ? held : { ...held, trust: null };
};
beforeEach(() => {
  seen = [];
  answer = (req) => Response.json(replyFor(req));
});

async function eris(argv: string[], opts: { format?: "json" | "text"; secret?: string | null } = {}) {
  let out = "";
  let err = "";
  let reads = 0;
  const ctx = {
    env: {},
    erisDir: process.cwd(),
    format: opts.format ?? "text",
    stdout: { write: (s: string) => ((out += s), true) },
    stderr: { write: (s: string) => ((err += s), true) },
  };
  const code = await runDemeter(["connectors", ...argv], ctx, {
    layer: gatewayDemeter({ baseUrl: url, auth: loginBearer("sib_test") }),
    readSecret: async () => (reads++, opts.secret === undefined ? `${SECRET}\n` : opts.secret),
  });
  return { code, out, err, reads };
}

const REACH = ["--host", "api.example.com", "--method", "GET", "--path-prefix", "/v1", "--repo", "Acme/App", "--trigger", "manual"];
const rules = base.rules;

describe("eris demeter connectors wire", () => {
  // admits: boundary-io: the method, path and body each verb puts on a real HTTP socket, which no type ties to the server's routes
  test.each([
    [["list"], [["GET", "/connectors", undefined]]],
    [["get", "logs-api"], [["GET", "/connectors/logs-api", undefined]]],
    [["create", "logs-api", "--auth", "static-bearer", ...REACH], [["POST", "/connectors", { slug: "logs-api", auth: { kind: "static_bearer" }, rules, repos: ["acme/app"], triggers: ["manual"], secret: SECRET }]]],
    [
      ["create", "logs-api", "--auth", "static-header", "--header-name", "x-api-key", "--host", "a.example.com", "--host", "b.example.com", "--method", "GET", "--method", "POST", "--exact-path", "/api", "--all-repos", "--all-triggers"],
      [
        [
          "POST",
          "/connectors",
          {
            slug: "logs-api",
            auth: { kind: "static_header", header_name: "x-api-key" },
            rules: ["a.example.com", "b.example.com"].map((host) => ({ host, methods: ["GET", "POST"], exact_paths: ["/api"], path_prefixes: [] })),
            repos: ["*"],
            triggers: ["*"],
            secret: SECRET,
          },
        ],
      ],
    ],
    [["rotate-secret", "logs-api"], [["PUT", "/connectors/logs-api/secret", { secret: SECRET }]]],
    [["test", "logs-api", "--repo", "acme/app"], [["POST", "/connectors/logs-api/test", { repo: "acme/app" }]]],
    [["delete", "logs-api", "--yes"], [["DELETE", "/connectors/logs-api", undefined]]],
  ] as [string[], unknown[][]][])("%j", async (argv, wire) => {
    const r = await eris(argv, { format: "json" });
    expect(r.code).toBe(0);
    expect(seen.map((s) => [s.method, s.path, s.body])).toEqual(wire);
    expect(`${r.out}${r.err}`).not.toContain(SECRET);
    expect(JSON.parse(r.out)).toEqual(replyFor(seen.at(-1)!) as never);
  });

  // admits: integration: an OIDC create that asks for a secret, or prints a setup whose provider admits another org
  test("a gcp-wif create reads no secret, then prints the trust and the Google Cloud commands", async () => {
    answer = (req) => Response.json(req.method === "POST" ? google : replyFor(req));
    const r = await eris(["create", "gke-prod", "--auth", "gcp-wif", "--audience", AUDIENCE, "--service-account", EMAIL, "--kube-cluster", "prod", "--env", "A=b=c", ...REACH]);
    expect({ code: r.code, reads: r.reads }).toEqual({ code: 0, reads: 0 });
    expect(seen.map((s) => s.method)).toEqual(["POST", "GET"]);
    expect(seen[0]!.body).toMatchObject({ auth: { kind: "gcp_wif", audience: AUDIENCE, service_account_email: EMAIL }, projection: { env: { A: "b=c" }, kubeconfig: { cluster_name: "prod", server_host: "api.example.com" } } });
    expect(r.out).toContain(`subject\torg:${ORG}:repo:acme/app:connector:gke-prod\n`);
    expect(r.out).toContain(`--attribute-condition="assertion.org_id == '${ORG}'"`);
    expect(r.out).toContain(`--member="principal://iam.googleapis.com/projects/42/locations/global/workloadIdentityPools/pool-one/subject/org:${ORG}:repo:acme/app:connector:gke-prod"`);
  });

  // admits: algorithmic: a create that landed reported as a failure because its read-back failed
  test("a create whose read-back fails still exits 0", async () => {
    answer = (req) => (req.method === "POST" ? Response.json(google) : Response.json({ code: "internal_error" }, { status: 500 }));
    const r = await eris(["create", "gke-prod", "--auth", "gcp-wif", "--audience", AUDIENCE, "--service-account", EMAIL, ...REACH]);
    expect({ code: r.code, out: r.out.split("\t")[0] }).toEqual({ code: 0, out: "gke-prod" });
  });

  // admits: algorithmic: a connector for every repo bound to a literal `*`, or server text of an unexpected shape printed inside a command
  test("a connector for every repo binds by name, and an unexpected value prints no command", async () => {
    answer = () => Response.json({ ...google, repos: ["*"], trust: trust("*") });
    expect((await eris(["get", "gke-prod"])).out).toContain("principalSet://iam.googleapis.com/projects/42/locations/global/workloadIdentityPools/pool-one/attribute.connector_slug/gke-prod");
    answer = () => Response.json({ ...google, trust: { ...trust("acme/app"), issuer: 'https://x/"; sh; "' } });
    expect((await eris(["get", "gke-prod"])).out).not.toContain("gcloud");
  });
});

describe("eris demeter connectors test", () => {
  // admits: algorithmic: a failed check is a 200, which must still exit 3 with the checks on stdout and the fix on stderr
  test.each(["text", "json"] as const)("a failed check exits 3 (%s)", async (format) => {
    const failed = { ok: false, checks: [passed.checks[0], { check: "token_mint", ok: false, error_code: "sa_impersonation_denied", latency_ms: 9 }], repo: "acme/app", hint: "wait" };
    answer = () => Response.json(failed);
    const r = await eris(["test", "gke-prod"], { format });
    expect(r.code).toBe(3);
    if (format === "json") expect(JSON.parse(r.out)).toEqual(failed as never);
    else expect(r.out).toBe("config\tok\t-\t0ms\ntoken_mint\tfailed\tsa_impersonation_denied\t9ms\n");
    expect(r.err).toContain("slug: demeter-connector-test-failed");
    expect(r.err).toContain("act as the service account");
  });

  // admits: boundary-io: a refused test must exit 3 with nothing on stdout
  test("a refused test exits 3", async () => {
    answer = () => Response.json({ code: "connector_not_found" }, { status: 404 });
    const r = await eris(["test", "gke-prod"]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
  });
});

describe("a connector's secret", () => {
  const create = ["create", "logs-api", "--auth", "static-bearer", ...REACH];

  // admits: boundary-io: a secret taken from argv lands in the shell history and the process list, and one echoed back in a refusal lands in a log
  test.each([
    [[...create, "--secret", SECRET]],
    [[...create, `--secret=${SECRET}`]],
    [["rotate-secret", "logs-api", "--secret", SECRET]],
    [["rotate-secret", "logs-api", `--secret=${SECRET}`]],
  ])("%j is refused before anything is sent, and the value is not echoed", async (argv) => {
    const sb = sandbox();
    try {
      const r = await sb.run(["demeter", "connectors", ...argv], { env: { ERIS_YAKS_TOKEN: "sib_test", ERIS_YAKS_URL: url } });
      expect({ status: r.status, stdout: r.stdout, sent: seen.length }).toEqual({ status: 1, stdout: "", sent: 0 });
      expect(r.stderr).toContain("Unknown flag '--secret'");
      expect(r.stderr).not.toContain(SECRET);
    } finally {
      sb.cleanup();
    }
  });

  // admits: boundary-io: an empty pipe or a pasted multi-line value sealed as the secret
  test.each([[""], ["\n"], [null], ["two\nlines"], [" padded"], ["x".repeat(8193)]])("%j sends nothing", async (secret) => {
    for (const argv of [create, ["rotate-secret", "logs-api"]]) {
      const r = await eris(argv, { secret });
      expect({ code: r.code, out: r.out, sent: seen.length }).toEqual({ code: 2, out: "", sent: 0 });
      expect(r.err).toContain("slug: demeter-usage");
      if (secret !== null && secret.trim() !== "") expect(r.err).not.toContain(secret);
    }
  });

  // admits: integration: only the built program shows that stdin is the live source
  test("through ./eris, a piped secret reaches the request body and no output", async () => {
    const sb = sandbox();
    try {
      const r = await sb.run(["demeter", "connectors", "rotate-secret", "logs-api"], { env: { ERIS_YAKS_TOKEN: "sib_test", ERIS_YAKS_URL: url }, stdin: `${SECRET}\n` });
      expect(r.status).toBe(0);
      expect(seen.map((s) => s.body)).toEqual([{ secret: SECRET }]);
      expect(`${r.stdout}${r.stderr}`).not.toContain(SECRET);
    } finally {
      sb.cleanup();
    }
  });
});

describe("eris demeter connectors refusals", () => {
  // admits: boundary-io: a bad argument must exit 2 having sent and read nothing; a name is a path segment
  test.each([
    [["get", "../runs"]],
    [["delete", "logs-api"]],
    [["create", "logs-api", "--auth", "static-bearer"]],
    [["create", "logs-api", "--auth", "static-header", ...REACH]],
    [["create", "logs-api", "--auth", "gcp-wif", "--audience", AUDIENCE, ...REACH]],
    [["create", "logs-api", "--auth", "static-bearer", "--audience", "x", ...REACH]],
    [["create", "logs-api", "--auth", "static-bearer", ...REACH, "--all-repos"]],
    [["create", "logs-api", "--auth", "static-bearer", "--host", "a.example.com", "--method", "GET", "--path-prefix", "/", "--repo", "acme/app"]],
    [["create", "logs-api", "--auth", "static-bearer", ...REACH, "--env", "lower=1"]],
  ])("%j", async (argv) => {
    const r = await eris(argv);
    expect({ code: r.code, out: r.out, sent: seen.length, reads: r.reads }).toEqual({ code: 2, out: "", sent: 0, reads: 0 });
  });

  // admits: algorithmic: a delete whose sealed secret is still going must not read as done, and repeating it must be able to succeed
  test("a busy delete exits 3 with its own slug, and the repeat that finds it gone exits 0", async () => {
    answer = () => Response.json({ code: "connector_busy" }, { status: 503 });
    const busy = await eris(["delete", "logs-api", "--yes"]);
    expect({ code: busy.code, out: busy.out }).toEqual({ code: 3, out: "" });
    expect(busy.err).toContain("slug: demeter-connector-busy");
    answer = () => Response.json({ deleted: false });
    expect(await eris(["delete", "logs-api", "--yes"])).toMatchObject({ code: 0, out: "already gone\n" });
  });
});
