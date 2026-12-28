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
  readonly ifMatch: string | null;
}
let seen: Seen[] = [];
let answer: (req: Seen) => Response;
const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(r) {
    const text = await r.text();
    const req = { method: r.method, path: new URL(r.url).pathname.replace("/v1/demeter", ""), body: text === "" ? undefined : JSON.parse(text), ifMatch: r.headers.get("if-match") };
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
    [["update", "logs-api", "--auth", "static-bearer", "--secret", SECRET]],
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

describe("eris demeter connectors update", () => {
  const spec = { slug: "logs-api", auth: { kind: "static_bearer" }, rules, repos: ["acme/app"], triggers: ["manual"] };
  const puts = () => seen.filter((s) => s.method === "PUT");
  /** The connector the server holds, answered on every read; a PUT answers it as replaced. */
  const holds = (record: object) => {
    answer = (req) => Response.json(req.method === "PUT" ? { ...record, ...(req.body as object), secret: undefined, version: 8 } : { ...record, trust: null });
  };

  // admits: algorithmic: an edit is a whole-record PUT, so a field no flag names, one this build has never heard of included, must go back as read and server-owned fields must not
  test("changes only the named field, under the version it read, and shows the change and the kept secret first", async () => {
    const deny = [{ ...rules[0], deny_paths: ["/v1/admin"] }];
    holds({ ...held, version: 7, rules: deny, note: "kept" });
    const r = await eris(["update", "logs-api", "--trigger", "manual", "--trigger", "logfire.alert"], { format: "json" });
    expect({ code: r.code, reads: r.reads }).toEqual({ code: 0, reads: 0 });
    expect(puts()).toEqual([{ method: "PUT", path: "/connectors/logs-api", ifMatch: '"7"', body: { ...spec, rules: deny, note: "kept", triggers: ["manual", "logfire.alert"] } }]);
    expect(r.err).toBe("triggers: manual -> manual,logfire.alert\nsecret: kept (v2)\n");
    expect(JSON.parse(r.out)).toMatchObject({ slug: "logs-api", version: 8, triggers: ["manual", "logfire.alert"] });
  });

  // admits: algorithmic: a host edit that gives a kept host another host's paths, or a new host a reach nobody chose, widens what a run may call
  test("a kept host keeps its own rule, and a new host copies the others only when they agree", async () => {
    const a = { host: "a.example.com", methods: ["GET"], exact_paths: ["/api"], path_prefixes: [] };
    const b = { host: "b.example.com", methods: ["POST"], path_prefixes: ["/v2"] };
    holds({ ...held, rules: [a, b] });
    expect((await eris(["update", "logs-api", "--host", "b.example.com"])).code).toBe(0);
    expect(puts()[0]!.body).toMatchObject({ rules: [b] });
    seen = [];
    const mixed = await eris(["update", "logs-api", "--host", "a.example.com", "--host", "c.example.com"]);
    expect({ code: mixed.code, puts: puts().length }).toEqual({ code: 2, puts: 0 });
    expect(mixed.err).toContain("c.example.com");
    expect((await eris(["update", "logs-api", "--host", "a.example.com", "--host", "c.example.com", "--method", "HEAD", "--path-prefix", "/v3"])).code).toBe(0);
    expect(puts()[0]!.body).toMatchObject({ rules: ["a.example.com", "c.example.com"].map((host) => ({ host, methods: ["HEAD"], path_prefixes: ["/v3"] })) });
    expect(JSON.stringify(puts()[0]!.body)).not.toContain("exact_paths");
  });

  // admits: algorithmic: the sandbox settings hold two independent parts, so an edit of one must not lose the other, and a kubeconfig must not point at a host the connector left
  test("env and kubeconfig change apart, and --clear empties one", async () => {
    const kubeconfig = { cluster_name: "prod", server_host: "api.example.com", default_namespace: "web" };
    holds({ ...google, projection: { env: { A: "1", B: "2" }, kubeconfig } });
    expect((await eris(["update", "gke-prod", "--env", "A=3", "--kube-namespace", "ops"])).code).toBe(0);
    expect(puts()[0]!.body).toMatchObject({ projection: { env: { A: "3" }, kubeconfig: { ...kubeconfig, default_namespace: "ops" } } });
    expect((puts()[0]!.body as { projection: { env: object } }).projection.env).toEqual({ A: "3" });
    seen = [];
    expect((await eris(["update", "gke-prod", "--clear", "env", "--clear", "kubeconfig"])).code).toBe(0);
    expect(puts()[0]!.body).not.toHaveProperty("projection");
    seen = [];
    const moved = await eris(["update", "gke-prod", "--host", "new.example.com"]);
    expect({ code: moved.code, puts: puts().length }).toEqual({ code: 2, puts: 0 });
    expect(moved.err).toContain("--kube-host");
  });

  // admits: algorithmic: the service deletes a sealed secret when the sign-in stops using one, and it cannot be read back
  test("a sign-in that drops the sealed secret says so and needs --yes", async () => {
    holds(held);
    const argv = ["update", "logs-api", "--auth", "oidc-bearer", "--audience", "https://api.example.com"];
    const r = await eris(argv);
    expect({ code: r.code, out: r.out, puts: puts().length }).toEqual({ code: 2, out: "", puts: 0 });
    expect(r.err).toContain("secret: v2 will be deleted for good");
    expect(r.err).toContain("--yes");
    // Between two static sign-ins the service keeps the secret, so none is asked for.
    const moved = await eris(["update", "logs-api", "--auth", "static-header", "--header-name", "x-api-key"]);
    expect({ code: moved.code, reads: moved.reads, body: puts()[0]!.body }).toEqual({ code: 0, reads: 0, body: { ...spec, auth: { kind: "static_header", header_name: "x-api-key" } } });
    expect(moved.err).toContain("secret: kept (v2)");
    seen = [];
    expect(await eris([...argv, "--yes"])).toMatchObject({ code: 0, reads: 0 });
    expect(puts()[0]!.body).toEqual({ ...spec, auth: { kind: "oidc_bearer", audience: "https://api.example.com", ttl_seconds: 60 } });
  });

  // admits: integration: a sign-in that starts using a secret must ask for it before the PUT, send it in the body alone, and leave it out of every output
  test("a sign-in that needs a secret says so, reads it, and never prints it", async () => {
    holds(google);
    const argv = ["update", "gke-prod", "--auth", "static-header", "--header-name", "x-api-key"];
    const r = await eris(argv, { format: "json" });
    expect({ code: r.code, reads: r.reads }).toEqual({ code: 0, reads: 1 });
    expect(r.err).toContain("secret: needed");
    expect(puts()[0]!.body).toMatchObject({ auth: { kind: "static_header", header_name: "x-api-key" }, secret: SECRET });
    expect(`${r.out}${r.err}`).not.toContain(SECRET);
    seen = [];
    expect(await eris(argv, { secret: "" })).toMatchObject({ code: 2, out: "" });
    expect(puts()).toEqual([]);
  });

  // admits: algorithmic: --dry-run and an edit that changes nothing must write nothing and still answer
  test("--dry-run prints the change and sends nothing; no difference sends nothing", async () => {
    const dry = await eris(["update", "logs-api", "--all-repos", "--dry-run"], { format: "json" });
    expect(dry).toMatchObject({ code: 0, reads: 0, err: "" });
    expect(JSON.parse(dry.out)).toEqual({ dry_run: true, changes: [{ field: "repos", from: "acme/app", to: "*" }], secret: "kept" });
    const same = await eris(["update", "logs-api", "--repo", "acme/app"]);
    expect(same).toMatchObject({ code: 0, err: "no change: nothing was sent\n" });
    expect(same.out).toStartWith("name\tlogs-api\n");
    expect(puts()).toEqual([]);
  });

  // admits: boundary-io: a record someone else saved after the read must not be overwritten, and the refusal must say to look again
  test("a stale version exits 3 with its own slug", async () => {
    answer = (req) => (req.method === "PUT" ? Response.json({ code: "connector_version_conflict" }, { status: 412 }) : Response.json(replyFor(req)));
    const r = await eris(["update", "logs-api", "--all-repos"]);
    expect({ code: r.code, out: r.out }).toEqual({ code: 3, out: "" });
    expect(r.err).toContain("slug: demeter-version-conflict");
  });

  // admits: boundary-io: arguments that name no edit, or contradict each other, must read and send nothing
  test.each([
    [["update", "logs-api"]],
    [["update", "logs-api", "--dry-run"]],
    [["update", "logs-api", "--repo", "acme/app", "--all-repos"]],
    [["update", "logs-api", "--clear", "repos"]],
    [["update", "../runs", "--all-repos"]],
  ])("%j sends nothing", async (argv) => {
    const r = await eris(argv);
    expect({ code: r.code, out: r.out, sent: seen.length }).toEqual({ code: 2, out: "", sent: 0 });
  });

  // admits: algorithmic: a flag of another sign-in, or one the new sign-in is missing, would be dropped or refused only after the edit was shown
  test.each([
    [["--audience", "x"]],
    [["--auth", "static-header"]],
    [["--auth", "gcp-wif", "--audience", AUDIENCE]],
  ])("sign-in flags that do not fit (%j) write nothing", async (flags) => {
    const r = await eris(["update", "logs-api", ...flags]);
    expect({ code: r.code, out: r.out, puts: puts().length }).toEqual({ code: 2, out: "", puts: 0 });
  });
});
