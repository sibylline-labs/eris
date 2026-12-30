/**
 * One `eris login` bearer per org in ~/.eris/yaks.json: the org a directory
 * acts as (`ERIS_ORG`, else `repo.org` in the nearest `eris.yaml` that names
 * one, else the default), and the flat view of the file each client reads.
 *
 * The seam is src/runtime/credentials.ts over a sandbox HOME and sandbox
 * checkouts under .scratch/. Bearers are assembled at runtime so no literal
 * trips a secret scanner.
 */

import { afterAll, beforeEach, describe, expect, it } from "bun:test";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  addOrgLogin,
  bearerUrlRefusal,
  readYaksFileConfig,
  readYaksFileConfigSync,
  removeOrgLogin,
  resolveOrgBearer,
  resolveOrgSelection,
  resolveOrgSelectionSync,
  selectOrgConfig,
  tokenOrg,
  writeYaksFileConfig,
  type OrgSelection,
  type YaksFileConfig,
} from "../src/runtime/credentials";

const REPO = resolve(import.meta.dir, "..");
const B64 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
const ORG_A = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const ORG_B = "01J0AAAAAAAAAAAAAAAAAAAAAB";
const ORG_C = "01J0CCCCCCCCCCCCCCCCCCCCCC";
const bearer = (org: string, tail = B64) => ["sib", org, tail].join("_");
const TOKEN_A = bearer(ORG_A);
const TOKEN_B = bearer(ORG_B);
const URL_A = "https://a.example.test";
const URL_B = "https://b.example.test";
const DEFAULT: OrgSelection = { org: null, source: "default" };
const isRoot = process.getuid?.() === 0;

mkdirSync(join(REPO, ".scratch"), { recursive: true });
const sandbox = realpathSync(mkdtempSync(join(REPO, ".scratch", "orgs-")));
let root: string;

afterAll(() => rmSync(sandbox, { recursive: true, force: true }));
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(sandbox, "t-")));
});

/** A checkout at `dir` (a `.git` directory) with an optional root eris.yaml. */
function checkout(dir: string, yaml?: string): string {
  const path = join(root, dir);
  mkdirSync(join(path, ".git"), { recursive: true });
  writeFileSync(join(path, ".git", "HEAD"), "ref: refs/heads/main\n");
  if (yaml !== undefined) writeFileSync(join(path, "eris.yaml"), yaml);
  return path;
}

function writeStore(home: string, body: unknown): void {
  mkdirSync(join(home, ".eris"), { recursive: true, mode: 0o700 });
  writeFileSync(join(home, ".eris", "yaks.json"), JSON.stringify(body), { mode: 0o600 });
}

describe("tokenOrg", () => {
  // admits: a lookalike bearer (case, length, prefix) keyed into an org slot; the shape is a runtime string
  it("reads the org a sib_ bearer claims, and nothing from any other shape", () => {
    expect(tokenOrg(TOKEN_A)).toBe(ORG_A);
    for (const other of [undefined, "", "plain-token", bearer(ORG_A.toLowerCase()), bearer(`${ORG_A}X`), bearer(ORG_A, B64.slice(1)), ["ghp", ORG_A, B64].join("_"), bearer("01HZX3K5Q8W2N4R6T8V0Y2B4DU")]) {
      expect(tokenOrg(other)).toBeNull();
    }
  });
});

describe("resolveOrgSelection", () => {
  // admits: a leaf without repo.org selecting some org; walk results depend on files on disk
  it("is the default with no ERIS_ORG and no repo.org up to the checkout root", async () => {
    const repo = checkout("a", "service: a\nrepo:\n  github: a\n");
    mkdirSync(join(repo, "svc"), { recursive: true });
    writeFileSync(join(repo, "svc", "eris.yaml"), "service: svc\n");
    expect(await resolveOrgSelection({}, join(repo, "svc"))).toEqual({ value: { org: null, source: "default" } });
  });

  // admits: the walk stopping at a leaf that names no org; walk results depend on files on disk
  it("takes repo.org from the nearest manifest that names one, walking past a leaf that does not", async () => {
    const repo = checkout("b", `service: b\nrepo:\n  org: ${ORG_B}\n`);
    mkdirSync(join(repo, "svc", "deep"), { recursive: true });
    writeFileSync(join(repo, "svc", "eris.yaml"), "service: svc\n");
    const path = join(repo, "eris.yaml");
    expect(await resolveOrgSelection({}, join(repo, "svc", "deep"))).toEqual({ value: { org: ORG_B, source: "eris.yaml", path } });
  });

  // admits: the root overriding a leaf that selects its own org; walk order is runtime
  it("lets a leaf's repo.org win over the root's", async () => {
    const repo = checkout("c", `service: c\nrepo:\n  org: ${ORG_A}\n`);
    mkdirSync(join(repo, "svc"), { recursive: true });
    writeFileSync(join(repo, "svc", "eris.yaml"), `service: svc\nrepo:\n  org: ${ORG_B}\n`);
    expect(await resolveOrgSelection({}, join(repo, "svc"))).toEqual({ value: { org: ORG_B, source: "eris.yaml", path: join(repo, "svc", "eris.yaml") } });
  });

  // admits: a manifest above the checkout selecting the org of a nested repo; the boundary is a filesystem fact
  it("stops at the checkout root, never reading a manifest above it", async () => {
    writeFileSync(join(root, "eris.yaml"), `service: outer\nrepo:\n  org: ${ORG_B}\n`);
    const inner = checkout("inner");
    expect(await resolveOrgSelection({}, inner)).toEqual({ value: { org: null, source: "default" } });
    // Control: without the inner checkout boundary the outer manifest is found.
    mkdirSync(join(root, "plain"), { recursive: true });
    const found = await resolveOrgSelection({}, join(root, "plain"));
    expect("value" in found && found.value.org).toBe(ORG_B);
  });

  // Fails (red) when a stray empty `.git` directory halts the walk: the repo.org above it is then never found, so the command acts as the default org. Observed in the org resolution result.
  // admits: a manifest above a stray `.git` selecting the org; the marker is a filesystem fact
  it("walks past a `.git` that is not a checkout (no HEAD, no gitdir:) to the manifest above", async () => {
    const repo = checkout("outer", `service: outer\nrepo:\n  org: ${ORG_B}\n`);
    const stray = join(repo, "services", "api");
    mkdirSync(join(stray, ".git"), { recursive: true });
    const want = { value: { org: ORG_B, source: "eris.yaml" as const, path: join(repo, "eris.yaml") } };
    expect(await resolveOrgSelection({}, stray)).toEqual(want);
    expect(resolveOrgSelectionSync({}, stray)).toEqual(want);
    // A bogus `.git` file (no gitdir: prefix) is no checkout either.
    const bogus = join(repo, "services", "web");
    mkdirSync(bogus, { recursive: true });
    writeFileSync(join(bogus, ".git"), "not a pointer\n");
    expect(await resolveOrgSelection({}, bogus)).toEqual(want);
    // A worktree-style `.git` file with a gitdir: pointer is a checkout root.
    const wt = join(repo, "services", "wt");
    mkdirSync(wt, { recursive: true });
    writeFileSync(join(wt, ".git"), "gitdir: /elsewhere/.git/worktrees/wt\n");
    expect(await resolveOrgSelection({}, wt)).toEqual({ value: { org: null, source: "default" } });
    expect(resolveOrgSelectionSync({}, wt)).toEqual({ value: { org: null, source: "default" } });
  });

  // Fails (red) when an unreadable `.git` reads as "no checkout here": the walk crosses the nested checkout and selects the enclosing manifest's repo.org (NFR-FAILCLOSED-1). Observed in the org resolution result.
  // admits: boundary-io: a parent repo's org lent to a nested checkout whose `.git` cannot be inspected; file modes are a runtime filesystem fact no checker sees
  it.skipIf(isRoot)("fails closed when a nested `.git` directory or pointer file cannot be inspected", async () => {
    const outer = checkout("outer-locked", `service: outer\nrepo:\n  org: ${ORG_B}\n`);
    const dirMarker = checkout("outer-locked/nested-dir");
    const fileMarker = join(outer, "nested-file");
    mkdirSync(fileMarker, { recursive: true });
    writeFileSync(join(fileMarker, ".git"), "gitdir: /elsewhere/.git/worktrees/nested\n");
    chmodSync(join(dirMarker, ".git"), 0o000);
    chmodSync(join(fileMarker, ".git"), 0o000);
    try {
      for (const cwd of [dirMarker, fileMarker]) {
        const async_ = await resolveOrgSelection({}, cwd);
        const sync = resolveOrgSelectionSync({}, cwd);
        expect("slug" in async_ && [async_.slug, async_.reason.includes(join(cwd, ".git"))]).toEqual(["org-selector-invalid", true]);
        expect(sync).toEqual(async_);
      }
    } finally {
      chmodSync(join(dirMarker, ".git"), 0o755);
      chmodSync(join(fileMarker, ".git"), 0o644);
    }
    // Control: once readable, each marker is a checkout root again and the outer org stays out.
    for (const cwd of [dirMarker, fileMarker]) expect(await resolveOrgSelection({}, cwd)).toEqual({ value: { org: null, source: "default" } });
  });

  // admits: a manifest above or at home selecting the org; walk results depend on files on disk
  it("stops at the home directory: a manifest at or above it is never read", async () => {
    writeFileSync(join(root, "eris.yaml"), `service: shared\nrepo:\n  org: ${ORG_B}\n`);
    const home = join(root, "home");
    mkdirSync(join(home, "work", "plain"), { recursive: true });
    writeFileSync(join(home, "eris.yaml"), "service: [unclosed\n");
    const cwd = join(home, "work", "plain");
    expect(await resolveOrgSelection({}, cwd, home)).toEqual({ value: { org: null, source: "default" } });
    expect(resolveOrgSelectionSync({}, cwd, home)).toEqual({ value: { org: null, source: "default" } });
    // Control: with no home bound the same walk reaches the broken manifest at home.
    const unbounded = await resolveOrgSelection({}, cwd, "");
    expect("slug" in unbounded && unbounded.slug).toBe("org-selector-invalid");
    // A manifest below home still selects.
    writeFileSync(join(home, "work", "eris.yaml"), `service: w\nrepo:\n  org: ${ORG_C}\n`);
    expect(await resolveOrgSelection({}, cwd, home)).toEqual({ value: { org: ORG_C, source: "eris.yaml", path: join(home, "work", "eris.yaml") } });
  });

  // admits: a dependency's eris.yaml under node_modules selecting the org the repo acts as; walk results depend on files on disk
  it("ignores a manifest inside node_modules and keeps walking to the repo's", async () => {
    const repo = checkout("nm", `service: nm\nrepo:\n  org: ${ORG_B}\n`);
    const dep = join(repo, "node_modules", "dep");
    mkdirSync(dep, { recursive: true });
    writeFileSync(join(dep, "eris.yaml"), `service: dep\nrepo:\n  org: ${ORG_C}\n`);
    expect(await resolveOrgSelection({}, dep)).toEqual({ value: { org: ORG_B, source: "eris.yaml", path: join(repo, "eris.yaml") } });
  });

  // admits: repo.org overriding an explicit ERIS_ORG; precedence is runtime
  it("puts ERIS_ORG ahead of repo.org", async () => {
    const repo = checkout("d", `service: d\nrepo:\n  org: ${ORG_B}\n`);
    expect(await resolveOrgSelection({ ERIS_ORG: ORG_C }, repo)).toEqual({ value: { org: ORG_C, source: "env" } });
  });

  // admits: a broken selector falling back to the default org (NFR-FAILCLOSED-1); manifest contents are runtime
  it("fails closed on a malformed id and on a manifest it cannot parse", async () => {
    const bad = checkout("e", "service: e\nrepo:\n  org: hypothetical\n");
    const r1 = await resolveOrgSelection({}, bad);
    expect("slug" in r1 && r1.slug).toBe("org-selector-invalid");
    const r2 = await resolveOrgSelection({ ERIS_ORG: "nope" }, bad);
    expect("slug" in r2 && r2.slug).toBe("org-selector-invalid");
    const broken = checkout("f", "service: [unclosed\n");
    const r3 = await resolveOrgSelection({}, broken);
    expect("slug" in r3 && r3.slug).toBe("org-selector-invalid");
  });
});

describe("selectOrgConfig", () => {
  const file: YaksFileConfig = { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } };
  const sel = (org: string): OrgSelection => ({ org, source: "env" });

  // admits: the zero-touch migration changing what a single-org file resolves to; behaviour over data
  it("reads a single-org file exactly as before for the default selection", () => {
    expect(selectOrgConfig({ url: URL_A, token: "legacy" }, DEFAULT, {})).toEqual({ value: { config: { url: URL_A, token: "legacy" }, org: null, isDefault: true } });
    expect(selectOrgConfig(file, DEFAULT, {})).toEqual({ value: { config: { url: URL_A, token: TOKEN_A }, org: ORG_A, isDefault: true } });
  });

  // admits: a selected org reading the wrong slot; slot choice depends on the token inside the data
  it("gives a selected org its own entry, and the default org the top-level one", () => {
    expect(selectOrgConfig(file, sel(ORG_B), {})).toEqual({ value: { config: { url: URL_B, token: TOKEN_B }, org: ORG_B, isDefault: false } });
    expect(selectOrgConfig(file, sel(ORG_A), {})).toEqual({ value: { config: { url: URL_A, token: TOKEN_A }, org: ORG_A, isDefault: true } });
  });

  // admits: an orgs entry written by hand without a url; the file is data
  it("sends an orgs entry that holds no url to the default org's url, with the entry's own bearer", () => {
    const hand: YaksFileConfig = { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { token: TOKEN_B } } };
    expect(selectOrgConfig(hand, sel(ORG_B), {})).toEqual({ value: { config: { url: URL_A, token: TOKEN_B }, org: ORG_B, isDefault: false } });
  });

  // admits: a selected org silently borrowing the default org's bearer; the store's contents are data
  it("refuses an org this machine is not signed in to, never lending the default's bearer", () => {
    const r = selectOrgConfig(file, sel(ORG_C), {});
    expect("slug" in r && r.slug).toBe("org-not-signed-in");
    expect(JSON.stringify(r)).not.toContain(B64);
  });

  // admits: an env bearer for org A acting in an org B repo; the token's org is inside a runtime string
  it("lets ERIS_YAKS_TOKEN act only as its own org", () => {
    expect(selectOrgConfig(file, sel(ORG_B), { ERIS_YAKS_TOKEN: TOKEN_B })).toEqual({ value: { config: { url: URL_B }, org: ORG_B, isDefault: false } });
    for (const envToken of [TOKEN_A, "not-a-sib-token"]) {
      const r = selectOrgConfig(file, sel(ORG_B), { ERIS_YAKS_TOKEN: envToken });
      expect("slug" in r && r.slug).toBe("org-token-mismatch");
      expect(JSON.stringify(r)).not.toContain(B64);
    }
    expect(selectOrgConfig(file, DEFAULT, { ERIS_YAKS_TOKEN: TOKEN_B })).toEqual({ value: { config: { url: URL_A, token: TOKEN_A }, org: ORG_B, isDefault: true } });
  });
});

describe("addOrgLogin / removeOrgLogin", () => {
  // admits: a second org login replacing the default sign-in; merge semantics over data
  it("fills the default slot first, adds another org beside it, and re-login replaces in place", () => {
    const first = addOrgLogin({}, URL_A, TOKEN_A);
    expect(first).toEqual({ config: { url: URL_A, token: TOKEN_A }, org: ORG_A, asDefault: true, replaced: false });
    const second = addOrgLogin(first.config, URL_B, TOKEN_B);
    expect(second).toEqual({ config: { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } }, org: ORG_B, asDefault: false, replaced: false });
    const rotated = bearer(ORG_B, `${B64.slice(0, 42)}Z`);
    const again = addOrgLogin(second.config, URL_B, rotated);
    expect(again.config.orgs).toEqual({ [ORG_B]: { url: URL_B, token: rotated } });
    expect({ asDefault: again.asDefault, replaced: again.replaced }).toEqual({ asDefault: false, replaced: true });
  });

  // admits: a legacy non-sib default being kept beside a new login and shadowing it; data-dependent
  it("replaces a default whose org cannot be read, as a single-org file always did", () => {
    expect(addOrgLogin({ url: URL_A, token: "legacy" }, URL_B, TOKEN_B)).toEqual({ config: { url: URL_B, token: TOKEN_B }, org: ORG_B, asDefault: true, replaced: true });
  });

  // admits: logout removing every org or the wrong one; data-dependent
  it("signs out only the selected org", () => {
    const file: YaksFileConfig = { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } };
    expect(removeOrgLogin(file, { org: ORG_B, source: "env" })).toEqual({ config: { url: URL_A, token: TOKEN_A }, removed: true });
    expect(removeOrgLogin(file, DEFAULT)).toEqual({ config: { url: URL_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } }, removed: true });
    expect(removeOrgLogin(file, { org: ORG_C, source: "env" })).toEqual({ config: file, removed: false });
  });
});

describe("the store on disk", () => {
  // admits: the orgs map lost on write, a permissive mode, or a mis-keyed entry routing a bearer; fs facts
  it("round-trips orgs at mode 0600 and drops an entry keyed by another org", async () => {
    const home = join(root, "home");
    writeStore(home, { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B }, [ORG_C]: { token: TOKEN_B }, junk: { token: "x" } } });
    const read = await readYaksFileConfig(home);
    expect(read).toEqual({ value: { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } } });
    const written = await writeYaksFileConfig(addOrgLogin({}, URL_A, TOKEN_A).config, home);
    expect("value" in written).toBe(true);
    await writeYaksFileConfig({ url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } }, home);
    expect(statSync(join(home, ".eris", "yaks.json")).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(join(home, ".eris", "yaks.json"), "utf8"))).toEqual({ url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } });
  });

  // admits: the synchronous twins drifting from the async reader (a sync resolver sending another org's bearer); same fs facts
  it("reads the same file and selection synchronously, and refuses a permissive file unread", async () => {
    const home = join(root, "home");
    writeStore(home, { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } });
    expect(readYaksFileConfigSync(home)).toEqual(await readYaksFileConfig(home));
    const b = checkout("repo-b", `service: b\nrepo:\n  org: ${ORG_B}\n`);
    expect(resolveOrgSelectionSync({}, b)).toEqual(await resolveOrgSelection({}, b));
    chmodSync(join(home, ".eris", "yaks.json"), 0o644);
    const r = readYaksFileConfigSync(home);
    expect("slug" in r && r.slug).toBe("yak-config-permissive");
    expect(JSON.stringify(r)).not.toContain(B64);
  });

  // admits: end to end through one call: repo A acting as B or an unknown org lending A; fs + data
  it("resolves each repo's bearer in one call, and fails closed with the login fix", async () => {
    const home = join(root, "home");
    writeStore(home, { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } });
    const a = checkout("repo-a", "service: a\n");
    const b = checkout("repo-b", `service: b\nrepo:\n  org: ${ORG_B}\n`);
    const c = checkout("repo-c", `service: c\nrepo:\n  org: ${ORG_C}\n`);
    const ra = await resolveOrgBearer({ home, env: {}, cwd: a });
    const rb = await resolveOrgBearer({ home, env: {}, cwd: b });
    expect("value" in ra && [ra.value.token, ra.value.url, ra.value.org, ra.value.isDefault]).toEqual([TOKEN_A, URL_A, ORG_A, true]);
    expect("value" in rb && [rb.value.token, rb.value.url, rb.value.org, rb.value.isDefault]).toEqual([TOKEN_B, URL_B, ORG_B, false]);
    const rc = await resolveOrgBearer({ home, env: {}, cwd: c });
    expect("slug" in rc && [rc.slug, rc.fix.includes("eris login")]).toEqual(["org-not-signed-in", true]);
  });
  // admits: a bearer resolved for a cleartext non-loopback URL, which the caller then sends; observed on the resolver's slug, per URL source
  it("refuses a login URL that is not https or loopback http, whichever source named it", async () => {
    const home = join(root, "home");
    const cwd = checkout("repo-a", "service: a\n");
    const refused = ["http://example.invalid", "http://10.0.0.1", "ftp://x", "not a url"];
    const allowed = ["https://gates.example.com", "http://localhost:8080", "http://127.0.0.1:1", "http://[::1]:2"];
    for (const url of refused) {
      writeStore(home, { url, token: TOKEN_A });
      const fromFile = await resolveOrgBearer({ home, env: {}, cwd });
      expect("slug" in fromFile && fromFile.slug).toBe("login-url-refused");
      expect(JSON.stringify(fromFile)).not.toContain(B64);
      writeStore(home, { url: URL_A, token: TOKEN_A });
      const fromEnv = await resolveOrgBearer({ home, env: { ERIS_YAKS_URL: url }, cwd });
      expect("slug" in fromEnv && fromEnv.slug).toBe("login-url-refused");
      const fromFlag = await resolveOrgBearer({ home, env: {}, cwd, flag: url });
      expect("slug" in fromFlag && fromFlag.slug).toBe("login-url-refused");
      const envToken = await resolveOrgBearer({ home, env: { ERIS_YAKS_TOKEN: TOKEN_A, ERIS_YAKS_URL: url }, cwd });
      expect("slug" in envToken && envToken.slug).toBe("login-url-refused");
    }
    for (const url of allowed) {
      writeStore(home, { url, token: TOKEN_A });
      const r = await resolveOrgBearer({ home, env: {}, cwd });
      expect("value" in r && r.value.url).toBe(url);
    }
  });

  // admits: algorithmic: WHATWG URL clears empty userinfo forms (including zero/slash/backslash @) and strips tab/newline; bearerUrlRefusal and resolveOrgBearer must reject all userinfo, query, fragment, and control-char URLs with login-url-refused without echoing secrets.
  it("refuses userinfo (including WHATWG slash/backslash forms), query, fragment, and control chars in bearerUrlRefusal and resolveOrgBearer", async () => {
    /** When bearerUrlRefusal only checks scheme and loopback, login URLs carrying embedded credentials, empty userinfo (@), query strings, fragments, or control characters pass resolveOrgBearer: observed on bearerUrlRefusal and resolveOrgBearer outcomes. */
    const home = join(root, "home");
    const cwd = checkout("repo-a", "service: a\n");
    const bad: ReadonlyArray<readonly [string, string, string]> = [
      ["userinfo with secret", "https://user:supersecret@gates.example.com", "supersecret"],
      ["empty userinfo @", "https://@gates.example.com", "@gates"],
      ["colon-only userinfo :@", "https://:@gates.example.com", ":@"],
      ["zero-slash empty userinfo", "https:@gates.example.com", "@gates"],
      ["zero-slash colon userinfo", "https::@gates.example.com", ":@"],
      ["triple-slash empty userinfo", "https:///@gates.example.com", "@gates"],
      ["single-slash empty userinfo", "https:/@gates.example.com", "@gates"],
      ["backslash empty userinfo", "https:\\\\@gates.example.com", "@gates"],
      ["mixed slash/backslash userinfo", "https://\\@gates.example.com", "@gates"],
      ["loopback with userinfo", "http://user:pw@127.0.0.1:8080", "pw"],
      ["loopback empty userinfo", "http://@localhost:8080", "@localhost"],
      ["query string", "https://gates.example.com/v1?token=leak", "token=leak"],
      ["bare question mark", "https://gates.example.com/?", "?"],
      ["fragment", "https://gates.example.com/#secretfrag", "secretfrag"],
      ["bare hash", "https://gates.example.com/#", "#"],
      ["embedded newline", "https://gates.example.com/\n", "\n"],
      ["embedded tab", "https://gates.example.com/\t", "\t"],
      ["C1 CSI control char", "https://gates.example.com/\u009b2J", "\u009b"],
      ["leading whitespace", " https://gates.example.com", "gates.example.com"],
      ["trailing whitespace", "https://gates.example.com ", "gates.example.com"],
      ["zero-slash scheme", "https:gates.example.com", "gates.example.com"],
      ["single-slash scheme", "https:/gates.example.com", "gates.example.com"],
      ["triple-slash scheme", "https:///gates.example.com", "gates.example.com"],
      ["backslash scheme", "https:\\\\gates.example.com", "gates.example.com"],
      ["backslash in path", "https://gates.example.com\\v1", "gates.example.com"],
      ["plain http with secret-like hostname", "http://mysecretvalue.evil.example", "mysecretvalue"],
    ];
    for (const [label, url, secret] of bad) {
      const reason = bearerUrlRefusal(url);
      expect(reason, label).not.toBeNull();
      expect(reason!, label).not.toContain(secret);
      writeStore(home, { url: URL_A, token: TOKEN_A });
      const fromEnv = await resolveOrgBearer({ home, env: { ERIS_YAKS_URL: url }, cwd });
      expect("slug" in fromEnv && fromEnv.slug, label).toBe("login-url-refused");
      if ("reason" in fromEnv) {
        expect(`${fromEnv.reason} ${fromEnv.fix}`, label).not.toContain(secret);
        expect(`${fromEnv.reason} ${fromEnv.fix}`, label).not.toContain(B64);
      }
    }
    // Positive control: `@` inside the path (not authority) remains valid.
    expect(bearerUrlRefusal("https://gates.example.com/@org")).toBeNull();
    expect(bearerUrlRefusal("http://127.0.0.1:8080/api")).toBeNull();
  });

  // admits: repo.tracker_org ignored on the tracker surface, leaking onto the default surface, or failing open instead of refusing malformed/unsigned-in selectors; observed at resolveOrgSelection and resolveOrgBearer.
  it("routes surface: 'tracker' through repo.tracker_org (falling back to repo.org, overridden by ERIS_ORG, failing closed when invalid or unsigned in)", async () => {
    const home = join(root, "home");
    writeStore(home, { url: URL_A, token: TOKEN_A, orgs: { [ORG_B]: { url: URL_B, token: TOKEN_B } } });

    const split = checkout("split", `service: split\nrepo:\n  org: ${ORG_B}\n  tracker_org: ${ORG_A}\n`);
    mkdirSync(join(split, "sub"), { recursive: true });
    writeFileSync(join(split, "sub", "eris.yaml"), "service: sub\n");
    const splitManifest = join(split, "eris.yaml");

    // Default surface keeps repo.org; tracker surface resolves repo.tracker_org (walking past a leaf without one).
    expect(await resolveOrgSelection({}, join(split, "sub"), home)).toEqual({ value: { org: ORG_B, source: "eris.yaml", path: splitManifest } });
    expect(await resolveOrgSelection({}, join(split, "sub"), home, { surface: "tracker" })).toEqual({
      value: { org: ORG_A, source: "eris.yaml", path: splitManifest, field: "repo.tracker_org" },
    });
    expect(resolveOrgSelectionSync({}, join(split, "sub"), home, { surface: "tracker" })).toEqual({
      value: { org: ORG_A, source: "eris.yaml", path: splitManifest, field: "repo.tracker_org" },
    });

    const defBearer = await resolveOrgBearer({ home, env: {}, cwd: split });
    const trkBearer = await resolveOrgBearer({ home, env: {}, cwd: split, surface: "tracker" });
    expect("value" in defBearer && [defBearer.value.org, defBearer.value.token]).toEqual([ORG_B, TOKEN_B]);
    expect("value" in trkBearer && [trkBearer.value.org, trkBearer.value.token]).toEqual([ORG_A, TOKEN_A]);

    // ERIS_ORG still overrides both surfaces.
    expect(await resolveOrgSelection({ ERIS_ORG: ORG_C }, split, home, { surface: "tracker" })).toEqual({ value: { org: ORG_C, source: "env" } });

    // Without repo.tracker_org, tracker surface falls back to repo.org cleanly.
    const single = checkout("single", `service: single\nrepo:\n  org: ${ORG_B}\n`);
    expect(await resolveOrgSelection({}, single, home, { surface: "tracker" })).toEqual({
      value: { org: ORG_B, source: "eris.yaml", path: join(single, "eris.yaml") },
    });

    // Malformed repo.tracker_org fails closed on tracker surface naming repo.tracker_org.
    const badTracker = checkout("bad-tracker", `service: bad\nrepo:\n  org: ${ORG_B}\n  tracker_org: nope\n`);
    const badRes = await resolveOrgSelection({}, badTracker, home, { surface: "tracker" });
    expect("slug" in badRes && [badRes.slug, badRes.reason.includes("repo.tracker_org")]).toEqual(["org-selector-invalid", true]);

    // Unsigned-in repo.tracker_org fails closed (never lends repo.org or default's bearer, never echoes token secret).
    const unsignedTracker = checkout("unsigned-tracker", `service: u\nrepo:\n  org: ${ORG_B}\n  tracker_org: ${ORG_C}\n`);
    const uRes = await resolveOrgBearer({ home, env: {}, cwd: unsignedTracker, surface: "tracker" });
    expect("slug" in uRes && [uRes.slug, uRes.reason.includes("repo.tracker_org")]).toEqual(["org-not-signed-in", true]);
    expect(JSON.stringify(uRes)).not.toContain(B64);

    // ERIS_YAKS_TOKEN for repo.org is refused as org-token-mismatch on tracker surface naming repo.tracker_org.
    const mismatch = await resolveOrgBearer({ home, env: { ERIS_YAKS_TOKEN: TOKEN_B, ERIS_YAKS_URL: URL_B }, cwd: split, surface: "tracker" });
    expect("slug" in mismatch && [mismatch.slug, mismatch.reason.includes("repo.tracker_org")]).toEqual(["org-token-mismatch", true]);
    expect(JSON.stringify(mismatch)).not.toContain(B64);
  });
});
