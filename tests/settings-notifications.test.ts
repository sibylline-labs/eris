/**
 * `eris settings notifications`: one GET of the member's channel preferences, or one PUT of the
 * channels the flags name, and the preferences printed.
 *
 * Drives the group handler in-process against a loopback `Bun.serve` standing in for the gateway, so
 * every request crosses real HTTP. The token is assembled at runtime so no literal trips a secret scanner.
 */

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "bun:test";
import { join, resolve } from "node:path";
import { runSettings } from "../plugins/settings/settings";
import { CliExit } from "../src/cli/ts-verb";

const REPO = resolve(import.meta.dir, "..");
const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");

const ALL_ON = { push: true, slack: true, email: true, devices: 2, push_configured: true };

let server: ReturnType<typeof Bun.serve>;
let stored: typeof ALL_ON;
let forced: Response | null;
const requests: { method: string; path: string; auth: string | null; body: unknown }[] = [];

const problem = (status: number, code: string, detail: string) =>
  Response.json({ type: `urn:hera:error:${code}`, title: code, status, detail, code }, { status, headers: { "content-type": "application/problem+json" } });

beforeAll(() => {
  server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const text = await req.text();
      requests.push({ method: req.method, path: new URL(req.url).pathname, auth: req.headers.get("authorization"), body: text === "" ? null : JSON.parse(text) });
      if (forced !== null) return forced;
      if (req.method === "PUT") stored = { ...stored, ...JSON.parse(text) };
      return Response.json(stored);
    },
  });
});
afterAll(() => server.stop(true));
beforeEach(() => {
  requests.length = 0;
  stored = { ...ALL_ON };
  forced = null;
});

async function drive(args: string[], opts: { format?: "text" | "json" } = {}) {
  let stdout = "";
  let stderr = "";
  const ctx = {
    erisDir: REPO,
    env: { HOME: join(REPO, ".scratch", "no-such-home"), ERIS_YAKS_URL: `http://127.0.0.1:${server.port}`, ERIS_YAKS_TOKEN: TOKEN },
    format: opts.format ?? "text",
    stdout: { write: (s: string) => ((stdout += s), true) },
    stderr: { write: (s: string) => ((stderr += s), true) },
  };
  let rc: number;
  try {
    rc = await runSettings(args, ctx);
  } catch (e) {
    if (!(e instanceof CliExit)) throw e;
    rc = e.code;
  }
  const slug = stderr.split("\n").find((l) => l.startsWith("slug: "))?.slice("slug: ".length);
  return { rc, stdout, stderr, slug };
}

describe("eris settings notifications", () => {
  it("reads the preferences with the login bearer and shows each channel", async () => {
    /** When the method, path or bearer drifts, the gateway refuses the read; observed at the loopback endpoint and on stdout. */
    expect(await drive(["notifications"])).toMatchObject({ rc: 0, stdout: "push   on (2 devices)\nslack  on\nemail  on\n", stderr: "" });
    expect(requests).toEqual([{ method: "GET", path: "/v1/doorbell/preferences", auth: `Bearer ${TOKEN}`, body: null }]);
  });

  it("points at the dash when push is configured and no device is subscribed", async () => {
    /** When the zero-device hint is lost, a member with push on never learns why nothing rings. */
    stored = { ...ALL_ON, devices: 0 };
    const r = await drive(["notifications"]);
    expect(r.stdout).toContain("push   on (0 devices)");
    expect(r.stdout).toContain("https://dash.sibylline.group/settings");
  });

  it("says push is unavailable when the deployment has none, with no device hint", async () => {
    /** When push_configured is ignored, the CLI invites a device registration that cannot work. */
    stored = { ...ALL_ON, push: false, devices: 0, push_configured: false };
    const r = await drive(["notifications"]);
    expect(r.stdout).toBe("push   off (not available here yet)\nslack  on\nemail  on\n");
  });

  it("PUTs only the channels named and prints the stored result", async () => {
    /** When an unnamed channel rides the PUT, a partial change silently flips the others (the server refuses an empty or unknown patch). */
    expect(await drive(["notifications", "--slack", "off", "--push", "on"])).toMatchObject({ rc: 0, stdout: "push   on (2 devices)\nslack  off\nemail  on\n", stderr: "" });
    expect(requests).toEqual([{ method: "PUT", path: "/v1/doorbell/preferences", auth: `Bearer ${TOKEN}`, body: { slack: false, push: true } }]);
  });

  it("--output json prints the preferences as one record, for a read and for a change", async () => {
    /** When json output gains a field or a text line, a script reading it breaks. */
    const read = await drive(["notifications"], { format: "json" });
    expect(read).toMatchObject({ rc: 0, stderr: "" });
    expect(JSON.parse(read.stdout)).toEqual(ALL_ON);
    const changed = await drive(["notifications", "--email", "off"], { format: "json" });
    expect(JSON.parse(changed.stdout)).toEqual({ ...ALL_ON, email: false });
  });

  it("refuses a value other than on or off before any request", async () => {
    /** When a typo like `--push true` reaches the wire, the server's 400 hides the local fix. */
    for (const bad of ["true", "ON", "1"]) {
      expect(await drive(["notifications", "--push", bad])).toMatchObject({ rc: 1, stdout: "", slug: "settings-flag-invalid" });
    }
    expect(requests).toHaveLength(0);
  });

  it("a service-token 403 fails closed and says to sign in as a member", async () => {
    /** When a 403 reads as a generic refusal, an automation cannot tell its token is the problem; nothing reaches stdout. */
    forced = problem(403, "forbidden", "Only a member manages their own notifications");
    const r = await drive(["notifications"]);
    expect(r).toMatchObject({ rc: 1, stdout: "", slug: "settings-refused" });
    expect(r.stderr).toContain("(HTTP 403, forbidden)");
    expect(r.stderr).toContain("a service token cannot read or change a member's notifications");
  });

  it("a 401 says to log in again, and a 503 is a refusal rather than a crash", async () => {
    /** When an expired login reads as a server fault, the user retries instead of running eris login. */
    forced = problem(401, "unauthorized", "Bad token");
    expect((await drive(["notifications"])).stderr).toContain("fix: run 'eris login' to sign this machine in again");
    forced = problem(503, "unavailable", "Try later");
    expect(await drive(["notifications", "--push", "off"])).toMatchObject({ rc: 1, stdout: "", slug: "settings-refused" });
  });

  it("a body that is not preferences is a bad response, never printed", async () => {
    /** When an unrelated 200 body is trusted, the CLI prints the wrong host's JSON as the member's settings. */
    forced = Response.json({ push: "yes" });
    expect(await drive(["notifications"])).toMatchObject({ rc: 1, stdout: "", slug: "settings-bad-response" });
  });

  it("an unknown command and the bare group say what exists", async () => {
    /** When the group swallows an unknown word, a typo like `notification` runs nothing and exits 0. */
    expect(await drive(["notification"])).toMatchObject({ rc: 1, slug: "settings-unknown-verb" });
    expect(await drive([])).toMatchObject({ rc: 0 });
    expect((await drive([])).stdout).toContain("notifications");
  });
});
