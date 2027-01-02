/**
 * Tests for packages/outbound-scan/src/redact.ts — the Yak submission redaction pass.
 *
 * A pure text-transformation pass, applied to `summary` / `body` / `evidence`
 * before key derivation so the Actor's re-derived key agrees with
 * the client's. Every match becomes `«redacted:<class>»`; the count and class
 * breakdown are for stderr — this file only asserts the pure function's
 * contract (`text`, `counts`, `total`), never a rendering concern.
 *
 * TWO HALVES, and the second is the one that matters more:
 *
 *   1. POSITIVE — one realistic case per RedactionClass, asserting the secret
 *      material is gone from `text` AND `counts[class]` reflects it.
 *
 *   2. NEGATIVE — ordinary yak prose that must survive BYTE-IDENTICAL. A scrub
 *      that eats the report is worse than no scrub: the whole point of this
 *      pass is that an agent's honest description of what broke survives
 *      intact. This half is what stops a class regex from being "technically
 *      correct, practically useless."
 *
 * Plus: idempotence (the marker is never re-matched), and a ReDoS guard — this
 * runs on agent-authored text of arbitrary shape, so no class regex may carry
 * nested/ambiguous quantifiers that blow up on pathological input.
 */

import { describe, it, expect } from "bun:test";
import { redact, redactDeep, formatRedactionSummary, type RedactionClass, type RedactionResult } from "../packages/outbound-scan/src/redact";

// --- helpers -------------------------------------------------------------------

// Token-shaped fixtures are assembled at runtime, so the source holds no literal
// a secret scanner matches. Every value is invented to the class's shape, except
// AWS_KEY_ID and AWS_SECRET, which are AWS's own published documentation examples.
const PRIVATE_KEY_MARK = "PRIVATE" + " KEY-----";
const BEGIN_RSA = `-----BEGIN RSA ${PRIVATE_KEY_MARK}`;
const END_RSA = `-----END RSA ${PRIVATE_KEY_MARK}`;
const BEGIN_PK = `-----BEGIN ${PRIVATE_KEY_MARK}`;
const END_PK = `-----END ${PRIVATE_KEY_MARK}`;
const AWS_KEY_ID = "AKIA" + "IOSFODNN7EXAMPLE";
const GH_TOKEN = "ghp" + "_" + "0123456789abcdefghijABCDEFGHIJ012345";
const SLACK_TOKEN = "xoxb" + "-123456789012-123456789012-abcdefGHIJKLmnopQRSTuvwx";
const LIVE_SK = "sk_" + "live_abcdefghijklmnop";
const TEST_SK = "sk_" + "test_abcdefghijklmnop";
const GOOGLE_KEY = "AI" + "za" + "Example-Key_" + "Q".repeat(23);
const ANTHROPIC_KEY = "sk-" + "ant-api03-abcdefghijklmnopqrstuvwxyz0123456789";
const AWS_SECRET = "wJalrXUtnFEMI/K7MDENG/" + "bPxRfiCYEXAMPLEKEY";
const AWS_SESSION = "IQoJb3JpZ2luX2Vj" + "EXAMPLEtoken";
/** A `sib_` service token is `sib_<26-char ULID>_<43-char base64url secret>`.
 *  Both parts are invented to that shape; the secret is sliced so its length is
 *  43 by construction. */
const SIB_ULID = "01HZXK3M5N7P9Q2R4S6T8V0WXY";
const SIB_SECRET = "ExampleSecret_notReal-0123456789abcdefghijklmnopqrstuvwxyz".slice(0, 43);
const sibToken = (secret: string = SIB_SECRET) => "sib" + "_" + SIB_ULID + "_" + secret;
const SIB_TOKEN = sibToken();
/** An sk- key 36 chars past `SK_KEY_RE`'s 120-char body cap, so that pass leaves a tail. */
const OVERLONG_SK = "sk-" + "proj-" + "Z".repeat(156);
/** An object-store URL scheme, assembled so the scrub-check's bucket-path rule does not read it as a
 *  real bucket path. */
const OBJECT_SCHEME = "s3" + "://";
/** Plaintext that must never survive after a marker. */
const TAIL = "PLAINTAILsecret";
/** An HS256 header, the payload {"sub":"example-user","name":"Example User"}, and an
 *  invented signature segment. */
const JWT =
  "ey" + "JhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9." +
  "ey" + "JzdWIiOiJleGFtcGxlLXVzZXIiLCJuYW1lIjoiRXhhbXBsZSBVc2VyIn0." +
  "ExampleSignature_notAnHmac-0123456789abcd";

/** Every class present with a fresh zero, so a forgotten counts[x]++ shows up
 *  as a shape mismatch rather than a silently-absent key. */
const ALL_CLASSES: RedactionClass[] = [
  "pem",
  "jwt",
  "sib-token",
  "sibdc-code",
  "oly-token",
  "mandate-handle",
  "bus-lease",
  "oauth-refresh",
  "oauth-code",
  "attach-token",
  "mandate-claim",
  "aws-key",
  "github-token",
  "slack-token",
  "google-api-key",
  "sk-key",
  "auth-header",
  "gcp-private-key",
  "conn-string",
  "assignment",
];

function assertZeroExcept(result: RedactionResult, ...classes: RedactionClass[]) {
  for (const c of ALL_CLASSES) {
    if (classes.includes(c)) continue;
    expect(result.counts[c]).toBe(0);
  }
}

// --- 1. positive: one case per class --------------------------------------------

describe("redact() — positive corpus, one class each", () => {
  it("when a PEM private-key block is present, it goes red — observed at redact().text", () => {
    const pem = [
      BEGIN_RSA,
      "MIIEpAIBAAKCAQEAexampleRsaBodyLineOneNotARealKey+0123456789/abcdef",
      "exampleRsaBodyLineTwoNotARealKey+ABCDEFGHIJKLMNOPQRSTUVWXYZ/0123",
      END_RSA,
    ].join("\n");
    const body = `see attached\n${pem}\nthanks`;
    const result = redact(body);
    expect(result.text).not.toContain("MIIEpAIBAAKCAQEA");
    expect(result.text).toContain("«redacted:pem»");
    expect(result.counts.pem).toBe(1);
    expect(result.total).toBe(1);
    assertZeroExcept(result, "pem");
  });

  it("when a JWT is present, it goes red — observed at redact().text", () => {
    const jwt = JWT;
    const result = redact(`the request carried ${jwt} on the wire`);
    expect(result.text).not.toContain(jwt);
    expect(result.text).toContain("«redacted:jwt»");
    expect(result.counts.jwt).toBe(1);
    assertZeroExcept(result, "jwt");
  });

  it("when a sib_ service token is present, it goes red — observed at redact().text", () => {
    const result = redact(`rotated ${SIB_TOKEN} twice today`);
    expect(result.text).toBe("rotated «redacted:sib-token» twice today");
    expect(result.counts["sib-token"]).toBe(1);
    expect(result.total).toBe(1);
    assertZeroExcept(result, "sib-token");
  });

  it("when a sib_ token is the value of a governed name, it is classified once as sib-token, not as assignment", () => {
    // The generic `assignment` pass would otherwise claim `ERIS_TOKEN=<value>`
    // and leave the more specific class uncounted.
    const result = redact(`ERIS_TOKEN=${SIB_TOKEN}`);
    expect(result.text).toBe("ERIS_TOKEN=«redacted:sib-token»");
    expect(result.counts["sib-token"]).toBe(1);
    assertZeroExcept(result, "sib-token");
  });

  it("when a sib_ token's secret embeds another class's shape, the whole token is redacted as sib-token", () => {
    // Pre-fix: the `sk-key` pass (`\bsk-` holds after the `-`) and the
    // `github-token` pass (no leading boundary) ran first, replaced only the
    // embedded run, and shipped `sib_<orgId>_<head>` in plaintext:
    // `sib_01HZ…_aaaaaaaa-«redacted:sk-key»`.
    const secrets: Array<[string, string]> = [
      ["an -sk- run followed by 20+ chars", "aaaaaaaa" + "-sk" + "-" + "B".repeat(31)],
      ["a ghp_ run", "abc" + GH_TOKEN],
    ];
    for (const [label, secret] of secrets) {
      expect(secret.length, label).toBe(43);
      const result = redact(`rotated ${sibToken(secret)} today`);
      expect(result.text, label).toBe("rotated «redacted:sib-token» today");
      expect(result.text, label).not.toContain(SIB_ULID);
      expect(result.text, label).not.toContain(secret.slice(0, 8));
      expect(result.counts["sib-token"], label).toBe(1);
      assertZeroExcept(result, "sib-token");
    }
  });

  it("when a sib_ token is lower-cased, the whole token is still redacted", () => {
    // A deliberate widening of the issuer's shape (see SIB_TOKEN_RE): an
    // upper-case-only ULID would leave a lower-cased paste, org id and all, in
    // the report.
    const token = "sib" + "_" + SIB_ULID.toLowerCase() + "_" + SIB_SECRET;
    const result = redact(`rotated ${token} today`);
    expect(result.text).toBe("rotated «redacted:sib-token» today");
    expect(result.counts["sib-token"]).toBe(1);
    assertZeroExcept(result, "sib-token");
  });

  it("when a sibdc_ device code is pasted, the whole code is redacted as sibdc-code, even when its secret embeds another class's shape", () => {
    // A device code is `sibdc_<8-char user code>_<43 base64url>`, and once its
    // login is approved it is the one thing that redeems the minted bearer, so a
    // yak that quotes `eris login` debug output would hand that bearer to whoever
    // polls first. Its secret can embed `-sk-` or `ghp_` (file header, reason 3).
    const secrets: Array<[string, string]> = [
      ["a plain secret", SIB_SECRET],
      ["an -sk- run followed by 20+ chars", "aaaaaaaa" + "-sk" + "-" + "B".repeat(31)],
      ["a ghp_ run", "abc" + GH_TOKEN],
    ];
    for (const [label, secret] of secrets) {
      for (const userCode of ["BCDFGHJK", "bcdfghjk"]) {
        const code = "sibdc" + "_" + userCode + "_" + secret;
        const result = redact(`device_code=${code} polled`);
        expect(result.text, label).toBe("device_code=«redacted:sibdc-code» polled");
        expect(result.counts["sibdc-code"], label).toBe(1);
        assertZeroExcept(result, "sibdc-code");
      }
    }
  });

  // admits: algorithmic: a class run after `sk-key` or `github-token` loses only the embedded run and ships the credential's head, and a wider secret swallows the name of the assignment glued after it; pass order and match extent are visible only in redact()'s output.
  it("when a mandate, lease, OAuth, attach or older login credential is pasted, the whole of it is redacted under its own class", () => {
    // Each has the login token's shape under another prefix, but the claim token carries no id. A
    // secret can embed `-sk-` or `ghp_` (file header, reason 3), and text glued on is left to the
    // later passes, as for `sib_`.
    const formats: Array<[RedactionClass, (secret: string) => string]> = [
      ["oly-token", (x) => ["oly", SIB_ULID, x].join("_")],
      ["mandate-handle", (x) => ["mnd", SIB_ULID, x].join("_")],
      ["bus-lease", (x) => ["obl", SIB_ULID, x].join("_")],
      ["oauth-refresh", (x) => ["sor", SIB_ULID, x].join("_")],
      ["oauth-code", (x) => ["soc", SIB_ULID, x].join("_")],
      ["attach-token", (x) => ["dat", SIB_ULID, x].join("_")],
      ["mandate-claim", (x) => ["mct", x].join("_")],
    ];
    for (const [cls, make] of formats) {
      for (const secret of [SIB_SECRET, "aaaaaaaa" + "-sk" + "-" + "B".repeat(31), "abc" + GH_TOKEN]) {
        const result = redact(`ran with ${make(secret)} and ERIS_X_TOKEN=${make(secret)}`);
        expect(result.text, cls).toBe(`ran with «redacted:${cls}» and ERIS_X_TOKEN=«redacted:${cls}»`);
        expect(result.counts[cls], cls).toBe(2);
        assertZeroExcept(result, cls);
        expect(redact(result.text).total, cls).toBe(0);
      }
      const glued = redact(`${make(SIB_SECRET)}PASSWORD=hunter2-super-secret`);
      expect(glued.text, cls).toBe(`«redacted:${cls}»PASSWORD=«redacted:assignment»`);
    }
  });

  it("when text is glued straight onto a sib_ token, the token is redacted and the glued-on text is left to the later passes", () => {
    // Pre-fix: the secret ran `{43,256}`, so it swallowed the letters glued
    // after a token, the anchor a later pass needs, and that pass's secret
    // shipped: `<token>Authorization: Basic <cred>` gave
    // `«redacted:sib-token»: Basic <cred>`. The issuer only makes 43-char secrets.
    const cases: Array<[string, string, string, RedactionClass]> = [
      ["Authorization header", `${SIB_TOKEN}Authorization: Basic dXNlcjpleGFtcGxlLXBhc3M=`, "«redacted:sib-token»«redacted:auth-header»", "auth-header"],
      ["governed name", `${SIB_TOKEN}PASSWORD=hunter2-super-secret`, "«redacted:sib-token»PASSWORD=«redacted:assignment»", "assignment"],
    ];
    for (const [label, input, expected, cls] of cases) {
      const result = redact(input);
      expect(result.text, label).toBe(expected);
      expect(result.counts["sib-token"], label).toBe(1);
      expect(result.counts[cls], label).toBe(1);
      assertZeroExcept(result, "sib-token", cls);
    }
  });

  it("when an AWS access key id is present, it goes red — observed at redact().text", () => {
    const key = AWS_KEY_ID;
    const result = redact(`credentials: ${key}`);
    expect(result.text).not.toContain(key);
    expect(result.text).toContain("«redacted:aws-key»");
    expect(result.counts["aws-key"]).toBe(1);
    assertZeroExcept(result, "aws-key");
  });

  it("when an aws_secret_access_key assignment is present, it goes red — observed at redact().text", () => {
    const secret = AWS_SECRET;
    const result = redact(`aws_secret_access_key = ${secret}`);
    expect(result.text).not.toContain(secret);
    expect(result.text).toContain("«redacted:aws-key»");
    expect(result.counts["aws-key"]).toBe(1);
    assertZeroExcept(result, "aws-key");
  });

  it("when a GitHub token is present, it goes red — observed at redact().text", () => {
    const tok = GH_TOKEN;
    const result = redact(`auth: ${tok}`);
    expect(result.text).not.toContain(tok);
    expect(result.text).toContain("«redacted:github-token»");
    expect(result.counts["github-token"]).toBe(1);
    assertZeroExcept(result, "github-token");
  });

  it("when a Slack token is present, it goes red — observed at redact().text", () => {
    const tok = SLACK_TOKEN;
    const result = redact(`slack: ${tok}`);
    expect(result.text).not.toContain(tok);
    expect(result.text).toContain("«redacted:slack-token»");
    expect(result.counts["slack-token"]).toBe(1);
    assertZeroExcept(result, "slack-token");
  });

  it("when a Google API key is present, it goes red — observed at redact().text", () => {
    const key = GOOGLE_KEY;
    const result = redact(`key=${key}`);
    expect(result.text).not.toContain(key);
    expect(result.text).toContain("«redacted:google-api-key»");
    expect(result.counts["google-api-key"]).toBe(1);
    assertZeroExcept(result, "google-api-key");
  });

  it("when an sk- style secret key is present, it goes red — observed at redact().text", () => {
    const key = `${ANTHROPIC_KEY}ABCDEFGHIJ`;
    const result = redact(`the client used ${key} to call the API`);
    expect(result.text).not.toContain(key);
    expect(result.text).toContain("«redacted:sk-key»");
    expect(result.counts["sk-key"]).toBe(1);
    assertZeroExcept(result, "sk-key");
  });

  it("when an Authorization: Bearer header is present, it goes red — observed at redact().text", () => {
    const header = "Authorization: Bearer abc123.def456.ghi789";
    const result = redact(`request failed with header ${header} attached`);
    expect(result.text).not.toContain("abc123.def456.ghi789");
    expect(result.text).toContain("«redacted:auth-header»");
    expect(result.counts["auth-header"]).toBe(1);
    assertZeroExcept(result, "auth-header");
  });

  it("when an Authorization: Basic header is present, it goes red — observed at redact().text", () => {
    // Pre-fix: AUTH_HEADER_RE only knew Bearer|Token, so this fell through
    // to the generic `assignment` pass, which eats only the scheme word
    // ("AUTH" is a governed name) and ships the base64 credential verbatim:
    // `Authorization: «redacted:assignment» dXNlcjpleGFtcGxlLXBhc3M=`.
    const header = "Authorization: Basic dXNlcjpleGFtcGxlLXBhc3M=";
    const result = redact(`request failed with header ${header} attached`);
    expect(result.text).not.toContain("dXNlcjpleGFtcGxlLXBhc3M=");
    expect(result.text).toContain("«redacted:auth-header»");
    expect(result.counts["auth-header"]).toBe(1);
    assertZeroExcept(result, "auth-header");
  });

  it("when an Authorization: Bearer credential is a token another class already redacted, the scheme survives and the token is counted once — observed at redact().text and counts", () => {
    // Pre-fix: the token class (github-token, sib-token, jwt) ran first and left
    // `Authorization: Bearer «redacted:<class>»`; AUTH_HEADER_RE's credential
    // group then matched that marker as the credential, so the whole header
    // collapsed to `«redacted:auth-header»` (scheme lost) and BOTH classes were
    // counted.
    const cases: Array<[RedactionClass, string]> = [
      ["github-token", GH_TOKEN],
      ["sib-token", SIB_TOKEN],
      ["jwt", JWT],
    ];
    for (const [cls, token] of cases) {
      const result = redact(`Authorization: Bearer ${token}`);
      expect(result.text, cls).toBe(`Authorization: Bearer «redacted:${cls}»`);
      expect(result.counts[cls], cls).toBe(1);
      expect(result.total, cls).toBe(1);
      assertZeroExcept(result, cls);
      // the marker left behind is not re-matched by a second pass.
      const again = redact(result.text);
      expect(again.text, cls).toBe(result.text);
      expect(again.total, cls).toBe(0);
    }
  });

  it("when a GCP service-account private_key JSON value is present, it goes red — observed at redact().text", () => {
    const json =
      '{"type":"service_account","project_id":"demo",' +
      `"private_key":"${BEGIN_PK}\\nMIIEvQIBADANBgkqhkiG\\n${END_PK}\\n",` +
      '"client_email":"svc@demo.iam.example.com"}';
    const result = redact(`sa file contents: ${json}`);
    expect(result.text).not.toContain("MIIEvQIBADANBgkqhkiG");
    expect(result.text).toContain("«redacted:gcp-private-key»");
    expect(result.counts["gcp-private-key"]).toBe(1);
    // the JSON-embedded PEM is consumed by the more specific class, not the
    // generic PEM pass — same content must not be double-counted.
    expect(result.counts.pem).toBe(0);
    assertZeroExcept(result, "gcp-private-key");
  });

  it("when a connection string with an inline password is present, it goes red — observed at redact().text", () => {
    const conn = "postgres://dbuser:hunter2pw@db.internal.example.com:5432/app";
    const result = redact(`DATABASE_URL was ${conn} in the failing env`);
    expect(result.text).not.toContain("hunter2pw");
    expect(result.text).toContain("«redacted:conn-string»");
    expect(result.counts["conn-string"]).toBe(1);
    assertZeroExcept(result, "conn-string");
  });

  it("when an Authorization credential runs on past an earlier class's marker, the whole header is redacted and no tail survives", () => {
    // Pre-fix: AUTH_HEADER_RE's `(?!«redacted:)` guard declined any credential
    // that STARTED with a marker. A token that ran past its class's length cap,
    // or was followed by `.`, `:`, `%` or another character outside its
    // alphabet, left the rest of the credential after the marker, and the guard
    // shipped it: `Authorization: Bearer «redacted:sk-key»<36 plaintext chars>`.
    // It also shipped a raw key in the scheme position whenever a marker
    // followed it.
    const cases: Array<[string, string, RedactionClass[]]> = [
      ["sk- key past its 120-char cap", `Authorization: Bearer ${OVERLONG_SK}`, ["sk-key", "auth-header"]],
      ["GitHub token in a token:x-oauth pair", `Authorization: token ${GH_TOKEN}:x-oauth-${TAIL}`, ["github-token", "auth-header"]],
      ...[".", "-", "_", "=", ":", "%"].map((d): [string, string, RedactionClass[]] => [
        `GitHub token followed by '${d}'`,
        `Authorization: Bearer ${GH_TOKEN}${d}${TAIL}`,
        ["github-token", "auth-header"],
      ]),
      ["bare marker run into plaintext", `Authorization: Bearer «redacted:github-token»${TAIL}`, ["auth-header"]],
      // A raw key sent with no scheme word sits where the scheme would.
      ["raw key in the scheme position, then a marker", `Authorization: ${LIVE_SK} ${JWT}`, ["jwt", "auth-header"]],
    ];
    for (const [label, input, classes] of cases) {
      const result = redact(input);
      expect(result.text, label).toBe("«redacted:auth-header»");
      for (const c of classes) expect(result.counts[c], label).toBe(1);
      assertZeroExcept(result, ...classes);
    }
    const proxy = redact(`Proxy-Authorization: Basic «redacted:sib-token»${TAIL}`);
    expect(proxy.text).toBe("Proxy-«redacted:auth-header»");
    expect(proxy.total).toBe(1);
  });

  it("when a connection-string password is an earlier class's marker, alone or with a tail, the whole span is redacted and nothing around it survives", () => {
    // Pre-fix: CONN_STRING_RE's `(?!«redacted:)` guard declined any password
    // that STARTED with a marker, so whatever followed the token inside the
    // password shipped: `postgres://user:«redacted:github-token»%21<plaintext>@db…`,
    // as did a password that carried an unescaped `@` after the token. Even an
    // exact-marker password cannot be declined: the scheme and host runs take
    // whatever is pasted against them, so declining shipped that too.
    const cases: Array<[string, string, RedactionClass[]]> = [
      ["exact marker", `postgres://user:${SIB_TOKEN}@db.example.com:5432/app`, ["sib-token", "conn-string"]],
      ["exact marker, key pasted against the host", `postgres://user:${GH_TOKEN}@db${TAIL}/app`, ["github-token", "conn-string"]],
      ["exact marker, key pasted against the scheme", `${TAIL}postgres://user:${GH_TOKEN}@db/app`, ["github-token", "conn-string"]],
      ["GitHub token then a percent-escape", `postgres://user:${GH_TOKEN}%21${TAIL}@db.example.com/app`, ["github-token", "conn-string"]],
      ["sib_ token then a dotted tail", `postgres://user:${sibToken(SIB_SECRET + "." + TAIL)}@db.example.com/app`, ["sib-token", "conn-string"]],
      ["bare marker run into plaintext", `postgres://user:«redacted:sib-token»${TAIL}@db.example.com/app`, ["conn-string"]],
      // A URL parser splits userinfo at the LAST `@`, so `@<rest>` is password.
      ["GitHub token then an unescaped '@'", `postgres://user:${GH_TOKEN}@${TAIL}@db.example.com/app`, ["github-token", "conn-string"]],
    ];
    for (const [label, input, classes] of cases) {
      const result = redact(input);
      expect(result.text, label).toBe("«redacted:conn-string»/app");
      for (const c of classes) expect(result.counts[c], label).toBe(1);
      assertZeroExcept(result, ...classes);
    }
  });

  it("when a key-name assignment (NAME=value) is present, it goes red — observed at redact().text", () => {
    const result = redact("SECRET_KEY=s3cr3t-material-do-not-share");
    expect(result.text).not.toContain("s3cr3t-material-do-not-share");
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
    assertZeroExcept(result, "assignment");
  });

  it("when a key-name assignment (NAME: value) is present in YAML style, it goes red — observed at redact().text", () => {
    const result = redact("password: hunter2-super-secret");
    expect(result.text).not.toContain("hunter2-super-secret");
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
    assertZeroExcept(result, "assignment");
  });

  it("redacts every governed assignment NAME, not just a sample", () => {
    const names = [
      "SECRET",
      "TOKEN",
      "PASSWORD",
      "PASSWD",
      "PRIVATE_KEY",
      "API_KEY",
      "CREDENTIAL",
      "ACCESS_KEY",
      "CLIENT_SECRET",
      "MNEMONIC",
      "SEED",
      "SESSION",
      "COOKIE",
      "AUTH",
    ];
    for (const name of names) {
      const result = redact(`${name}=abcdef0123456789`);
      expect(result.counts.assignment).toBe(1);
      expect(result.text).not.toContain("abcdef0123456789");
    }
  });

  it("redacts a governed word appearing as a SUFFIX or INFIX of a longer identifier, not just a prefix", () => {
    // Pre-fix: ASSIGNMENT_RE anchored the governed word to the start of the
    // name, so `\bTOKEN` never matched the `TOKEN` in `GITHUB_TOKEN` — `_` is
    // a `\w` character, so there is no `\b` between `_` and `T`. This is the
    // DOMINANT real-world shape (`*_TOKEN`/`*_SECRET`/`*_API_KEY`), and every
    // one of these names shipped plaintext on the wire before the fix,
    // including `ERIS_YAKS_TOKEN` — this CLI's own bearer token.
    const cases: Array<[string, string]> = [
      ["DATABASE_PASSWORD", "hunter2-actual-db-password"],
      ["AUTH_PROVIDER_API_KEY", LIVE_SK],
      ["PAYMENTS_API_PRIVATE_KEY", "tk-priv-abcdefghijklmnop"],
      ["ACME_CLIENT_SECRET", "cs-abcdefghijklmnopqrstuv"],
      ["BUNDLER_API_KEY", "pk-abcdefghijklmnopqrstuv"],
      ["INGEST_TOKEN", "ingtok-abcdefghijklmnopqr"],
      ["ERIS_YAKS_TOKEN", "eyt-abcdefghijklmnopqrstu"],
    ];
    for (const [name, value] of cases) {
      const result = redact(`${name}=${value}`);
      expect(result.text).not.toContain(value);
      expect(result.text).toContain("«redacted:assignment»");
      expect(result.counts.assignment).toBe(1);
    }
  });

  it("redacts a secret-shaped value under a prose-colliding name, and any value under a credential name", () => {
    // Fails if the secret-shape requirement reaches too far: a real
    // session id or cookie under AUTH/SESSION/SEED/COOKIE ships in plaintext, or
    // a short password under PASSWORD/TOKEN/SECRET stops being redacted.
    // Observed at redact().text and counts.assignment.
    const cases: Array<[string, string]> = [
      ["session", "x9y8z7w6"],
      ["authorized", "abcdefghijklmnopqr"],
      ["seed", "4815162342"],
      ["cookie", "sid=abcdef0123456789"],
      ["password", "hunter2"],
      ["token", "brief"],
      ["SECRET", "enabled"],
      ["SEED", "1234"],
      ["BASIC_AUTH_PASS", "correcthorse"],
      ["SESSION_KEY", "abcdefghijklmno"],
    ];
    for (const [name, value] of cases) {
      const result = redact(`${name}: ${value} trailing`);
      expect(result.text, name).toBe(`${name}: «redacted:assignment» trailing`);
      expect(result.counts.assignment, name).toBe(1);
    }
  });

  it("redacts a prose-colliding value whole when an earlier marker inside it has a tail", () => {
    // Fails if a marker is discounted from a value's secret shape even when
    // text runs on past it: the tail of an over-long key (SK_KEY_RE stops at
    // 120 chars) ships under `session:`. Observed at both passes' text.
    const tail = "hJkLmNoPqR";
    const input = `session: s.sk-proj-${"a1B2".repeat(30)}${tail} trailing`;
    const once = redact(input);
    expect(once.text).toBe("session: «redacted:assignment» trailing");
    const again = redact(once.text);
    expect(again.text).toBe(once.text);
    expect(again.total).toBe(0);
  });

  it("redacts a credential assignment that sits inside a declined prose-colliding value", () => {
    // Fails if a declined `auth:`/`seed:`/`cookie:` match swallows the text
    // after it: the scan must resume inside the declined value, or the
    // credential assignment there ships in plaintext. Also fails if the inner
    // marker grows the outer value into secret shape, so a second redact()
    // (the server re-redacts client output) swallows it: observed at the
    // second pass's text and total.
    const cases: Array<[string, string]> = [
      ["auth:token=hunter", "auth:token=«redacted:assignment»"],
      ["seed:password=hunter", "seed:password=«redacted:assignment»"],
      ["cookie: secret=abcdefg", "cookie: secret=«redacted:assignment»"],
      ["GET /cb?auth=ok&token=hunter", "GET /cb?auth=ok&token=«redacted:assignment»"],
    ];
    for (const [input, expected] of cases) {
      const result = redact(input);
      expect(result.text, input).toBe(expected);
      expect(result.counts.assignment, input).toBe(1);
      const again = redact(result.text);
      expect(again.text, input).toBe(expected);
      expect(again.total, input).toBe(0);
    }
  });

  it("redacts the lowercase aws_session_token shape, case-insensitively", () => {
    const value = AWS_SESSION;
    const result = redact(`aws_session_token: ${value}`);
    expect(result.text).not.toContain(value);
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
  });

  it("redacts a HYPHENATED two-word governed name — the HTTP-header/YAML spelling", () => {
    // One separator over from the suffix/infix miss above:
    // API_KEY/PRIVATE_KEY/ACCESS_KEY/CLIENT_SECRET are literal strings with a
    // hardcoded underscore, so `x-api-key`/`private-key` — the standard
    // HTTP-header and YAML-config spelling — broke into non-governed halves
    // ("api"/"key", "private"/"key" — neither alone is a governed word) and
    // shipped in plaintext. Unlike the single-word governed terms (SECRET,
    // TOKEN, AUTH, …), which already matched a hyphenated neighbor by
    // accident (they stand alone as their own hyphen-bounded identifier),
    // the two-word phrases need the internal separator widened to `[_-]`.
    const cases: Array<[string, string]> = [
      ["x-api-key", "abcdef0123456789"],
      ["api-key", "abcdef0123456789"],
      ["private-key", "abcdef0123456789"],
      ["x-access-key", "abcdef0123456789"],
      ["x-client-secret", "abcdef0123456789"],
    ];
    for (const [name, value] of cases) {
      const result = redact(`${name}: ${value}`);
      expect(result.text).not.toContain(value);
      expect(result.text).toContain("«redacted:assignment»");
      expect(result.counts.assignment).toBe(1);
    }
  });

  it("redacts a JSON-quoted governed name — the ~/.eris/yaks.json shape (JSON-name fix)", () => {
    // A quoted key puts a `"`/`'` between
    // the identifier and the operator, so the old unquoted-only NAME group
    // never even started a match — `{"token": "…"}`, i.e. exactly
    // ~/.eris/yaks.json's own shape, shipped in plaintext. It survived the
    // corpus only because the one existing JSON fixture happened to hit the
    // hardcoded `"private_key"` GCP rule first — a fixture passing for a
    // reason other than the one it appeared to test.
    const cases: Array<[string, string, string]> = [
      // [input, secretValue, label]
      [
        '{"url": "https://example.com/v0/yaks", "token": "yk_live_9f3a2b8c1d4e5f6a"}',
        "yk_live_9f3a2b8c1d4e5f6a",
        "~/.eris/yaks.json shape, double-quoted, compact",
      ],
      [
        '{"api_key": "abcdef1234567890abcdef"}',
        "abcdef1234567890abcdef",
        "double-quoted key, no surrounding fields",
      ],
      [
        '{ "client_secret" : "shhhhhhhhhhhhhhhh" }',
        "shhhhhhhhhhhhhhhh",
        "arbitrary whitespace around the colon",
      ],
      [
        '"password": "hunter2hunter2hunter2"',
        "hunter2hunter2hunter2",
        "bare quoted-name pair, not wrapped in braces",
      ],
    ];
    for (const [input, secret, label] of cases) {
      const result = redact(input);
      expect(result.text, label).not.toContain(secret);
      expect(result.text, label).toContain("«redacted:assignment»");
      expect(result.counts.assignment, label).toBe(1);
    }
  });

  it("redacts a governed name in a pretty-printed multi-line JSON object", () => {
    const body = [
      "{",
      '  "url": "https://example.com/v0/yaks",',
      '  "token": "yk_live_9f3a2b8c1d4e5f6a"',
      "}",
    ].join("\n");
    const result = redact(body);
    expect(result.text).not.toContain("yk_live_9f3a2b8c1d4e5f6a");
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
    // structure survives — this is a scrub of the VALUE, not a shredder.
    expect(result.text).toContain('"url": "https://example.com/v0/yaks"');
  });

  it("redacts a governed name nested inside an outer JSON object", () => {
    const body = '{"config": {"nested": true, "client_secret": "nested-secret-value-xyz"}}';
    const result = redact(body);
    expect(result.text).not.toContain("nested-secret-value-xyz");
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
    expect(result.text).toContain('"nested": true');
  });

  it("redacts a single-quoted governed name — JS object literal / YAML style", () => {
    const body = `{ 'api_key': '${TEST_SK}' }`;
    const result = redact(body);
    expect(result.text).not.toContain(TEST_SK);
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
  });

  it("redacts every governed name in a JSON array of objects", () => {
    const body = '[{"token": "first-secret-value-aaa"}, {"token": "second-secret-value-bbb"}]';
    const result = redact(body);
    expect(result.text).not.toContain("first-secret-value-aaa");
    expect(result.text).not.toContain("second-secret-value-bbb");
    expect(result.counts.assignment).toBe(2);
  });

  it("fully consumes a long JSON-quoted value — no run of the secret survives (JSON-name fix)", () => {
    const secret = "abc123XYZ".repeat(1112).slice(0, 10_000); // 10,000 non-whitespace chars
    const result = redact(`{"client_secret": "${secret}"}`);
    expect(result.text).not.toContain(secret);
    expect(result.text).not.toContain(secret.slice(5_000, 5_100));
    expect(result.text).not.toContain(secret.slice(9_000));
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
  });

  it("does not swallow the closing brace or a following key past an unquoted JSON-ish value", () => {
    // If the unquoted-value alternative doesn't exclude `,`/`}`/`]`, it
    // greedily eats everything up to the next whitespace — including JSON
    // structural characters and the NEXT key entirely.
    const body = '{"token":abcdef0123456789,"user":"alice"}';
    const result = redact(body);
    expect(result.text).not.toContain("abcdef0123456789");
    expect(result.text).toContain("«redacted:assignment»");
    // the following key/value survives untouched — the match did not eat
    // past the comma.
    expect(result.text).toContain('"user":"alice"}');
  });

  it("redacts a value up to the field max — no plaintext run of the secret survives, even at 10,000 chars", () => {
    // Pre-fix: the value alternative was bounded to {1,4096}. A 10,000-char
    // value was only PARTIALLY replaced — the first 4,096 chars became the
    // marker, and the remaining 5,904 chars survived as plaintext directly
    // after it. That is worse than no redaction: it *looks* handled.
    const secret = "abc123XYZ".repeat(1112).slice(0, 10_000); // 10,000 non-whitespace chars
    expect(secret.length).toBe(10_000);
    const result = redact(`SECRET_KEY=${secret}`);
    expect(result.text).not.toContain(secret);
    // no partial run survives either — check chunks from the middle and the
    // tail, i.e. past the OLD 4,096-char bound, which is exactly where the
    // pre-fix bug left plaintext behind.
    expect(result.text).not.toContain(secret.slice(5_000, 5_100));
    expect(result.text).not.toContain(secret.slice(9_000));
    expect(result.text).toContain("«redacted:assignment»");
    expect(result.counts.assignment).toBe(1);
    assertZeroExcept(result, "assignment");
  });

  it("when an assignment value runs on past an earlier class's marker, the whole value is redacted and no tail survives", () => {
    // Pre-fix: ASSIGNMENT_RE's `(?!['"]?«redacted:)` guard declined any value
    // that STARTED with a marker, so a token cut short by its class's length
    // cap left its tail as plaintext: `SECRET_KEY=«redacted:sk-key»<36 chars>`.
    const cases: Array<[string, string, string, RedactionClass[]]> = [
      ["unquoted, token past its cap", `SECRET_KEY=${OVERLONG_SK}`, "SECRET_KEY=«redacted:assignment»", ["sk-key", "assignment"]],
      ["unquoted, bare marker run into plaintext", `SECRET_KEY=«redacted:sk-key»${TAIL}`, "SECRET_KEY=«redacted:assignment»", ["assignment"]],
      ["quoted, token past its cap", `{"api_key": "${OVERLONG_SK}"}`, '{"api_key": «redacted:assignment»}', ["sk-key", "assignment"]],
      ["quoted, marker then plaintext", `{"api_key": '«redacted:sk-key»${TAIL}'}`, '{"api_key": «redacted:assignment»}', ["assignment"]],
    ];
    for (const [label, input, expected, classes] of cases) {
      const result = redact(input);
      expect(result.text, label).toBe(expected);
      for (const c of classes) expect(result.counts[c], label).toBe(1);
      assertZeroExcept(result, ...classes);
    }
  });

  it("when an assignment value that starts with an earlier class's marker runs straight into another assignment, that one is still redacted", () => {
    // Pre-fix: the marker-plus-tail value ran on to the next whitespace, through
    // an adjacent `"name": ` or `name: ` and into its value, so that assignment
    // never got its own match and its value shipped:
    // `auth: «redacted:assignment» "Basic <secret> <secret>"`. Declining the
    // whole marker-led value had hidden this. The pass now redacts both
    // readings of the run: as one value, and as the assignments inside it.
    const sk130 = "sk-" + "Q".repeat(130);
    const cases: Array<[string, string, string, RedactionClass]> = [
      [
        "a quoted JSON name",
        `auth: ${sk130}"authorization": "Basic ${TAIL} ${TAIL}"`,
        "auth: «redacted:assignment» «redacted:assignment»",
        "sk-key",
      ],
      [
        "an unquoted name",
        `API_KEY: ${sk130}\`auth: "Basic ${TAIL} ${TAIL}"`,
        "API_KEY: «redacted:assignment» «redacted:assignment»",
        "sk-key",
      ],
      // The swallowed assignment's own value runs on past a marker too.
      [
        "a name whose value runs on past a marker",
        `auth: ${GH_TOKEN}.'token: «redacted:sib-token»${TAIL}`,
        "auth: «redacted:assignment» «redacted:assignment»",
        "github-token",
      ],
    ];
    for (const [label, input, expected, token] of cases) {
      const result = redact(input);
      expect(result.text, label).toBe(expected);
      expect(result.counts[token], label).toBe(1);
      expect(result.counts.assignment, label).toBe(2);
      assertZeroExcept(result, token, "assignment");
    }
  });
});

// --- 2. negative: ordinary prose must survive byte-identical -------------------

describe("redact() — negative corpus, prose must survive untouched", () => {
  const proseCases: Array<[string, string]> = [
    [
      "auth-token-missing narrative",
      "the auth token was missing from the environment so the hook failed",
    ],
    [
      "PASSWORD_RESET_ENABLED narrative",
      "I set PASSWORD_RESET_ENABLED to true",
    ],
    [
      "docs anchor link",
      "see docs/ERRORS.md#ingest-token-unset for the slug",
    ],
    [
      "generic mention of secret as an English word",
      "the deployment secret rotation job ran fine, nothing to report here",
    ],
    [
      "generic mention of key as an English word",
      "the key insight from this session was that the hook fires before config is loaded",
    ],
    // --- rebuilt from strings that ACTUALLY broke an earlier version,
    // not from cases pre-selected to pass. The original corpus proved only
    // that "prose without an operator survives" — true by construction,
    // since every original case avoided a `NAME:`/`NAME=` shape entirely.
    // These exercise SK_KEY_RE's word-boundary fix and ASSIGNMENT_RE's
    // minimum-unquoted-value-length fix against the exact strings that
    // broke pre-fix.
    [
      "sk- mid-word in a hyphenated English compound (risk-)",
      "This is a risk-assessment-methodology for agent tasks",
    ],
    [
      "sk- mid-word in a hyphenated path segment (disk-)",
      "at /Users/x/disk-cache-manager-impl/foo.ts:42",
    ],
    [
      "sk- mid-word in a hyphenated English compound (task-)",
      "the task-scheduler-daemon restarted twice during the run",
    ],
    [
      "NAME: <1-char value> progress narrative — too short to be a credential",
      "Session: 3 of 4 workers failed to start",
    ],
    // --- rebuilt again for the JSON-name fix: a quoted rule must not start
    // eating ordinary quoted PROSE just because it contains "token"/"secret"
    // as an English word. The identifier char class has no space in it, so
    // a multi-word sentence can never satisfy the quoted-NAME alternative —
    // only a single hyphen/underscore-joined TOKEN sitting alone between two
    // matching quote characters can.
    [
      "a quoted English sentence containing the word 'token', not a JSON key",
      "\"the auth token was missing from the environment so the hook failed\"",
    ],
    [
      "a quoted English sentence containing the word 'secret', not a JSON key",
      "'the deployment secret rotation job ran fine, nothing to report here'",
    ],
    [
      "a file reference using the word.ext: description shape this file's own comments use",
      "yak-redact.ts: the redaction pass",
    ],
    // --- sib-token is contract-shaped (ULID + 43-char secret), not a generic
    // `sib_` + run: each of these shares the prefix and none is a token.
    [
      "the bare sib_ prefix named as a word",
      "the sib_ prefix marks a service credential format",
    ],
    [
      "a sib_-prefixed snake_case identifier in prose",
      "see the sib_service_token_rotation_policy doc for the cadence",
    ],
    [
      "a sib_ org id with no secret segment",
      `the failing request carried org ${"sib" + "_" + SIB_ULID} only`,
    ],
    // --- yak bodies the assignment rule mangled: an
    // English word ending in `:` that merely CONTAINS a prose-colliding governed
    // word (AUTH, SESSION, SEED, COOKIE), followed by a word that is not
    // secret-shaped.
    [
      "a commit-skill grant phrase: authorized: /pls",
      "the only accepted grants are 'authorized: /pls', '/close-out'",
    ],
    [
      "a commit-skill grant phrase: authorized: brief <issue>",
      "re-ran with 'authorized: brief ABC-2889'",
    ],
    [
      "a session label followed by a verb",
      "End-to-end probe from the TPM session: filing the eris pull request",
    ],
    [
      "a seed label followed by an English word",
      "the fixture seed: deterministic, so replays match",
    ],
    // --- prose naming an empty/omitted env-var assignment followed by
    // whitespace and a lowercase English preposition or stopword.
    [
      "an omitted env var before a lowercase preposition: DST_SEED= from",
      "omitted DST_SEED= from the repro command",
    ],
  ];

  for (const [label, text] of proseCases) {
    it(`"${label}" survives byte-identical`, () => {
      const result = redact(text);
      expect(result.text).toBe(text);
      expect(result.total).toBe(0);
    });
  }

  it("a full realistic yak body paragraph survives byte-identical", () => {
    const body = [
      "Ran `eris config pull local` from services/api and it hung for about 90",
      "seconds before failing with `key-unregistered`. I checked whether the",
      "auth token was missing from the environment so the hook failed, but",
      "ERIS_YAKS_TOKEN and INGEST_TOKEN were both unset on purpose — I set",
      "PASSWORD_RESET_ENABLED to true earlier in this session for an unrelated",
      "test and don't think it's related. See docs/ERRORS.md#ingest-token-unset",
      "for the slug this matches. No credentials were involved, just a slow",
      "config walk. The session key rotated normally afterwards.",
    ].join("\n");
    const result = redact(body);
    expect(result.text).toBe(body);
    expect(result.total).toBe(0);
    for (const c of ALL_CLASSES) {
      expect(result.counts[c]).toBe(0);
    }
  });
});

// --- 2a. code spans and placeholders: Markdown a report is written in -----------

describe("redact() — assignment inside a Markdown code span", () => {
  const V = "«redacted:assignment»";

  // admits: algorithmic: goes red when the unquoted value runs through the closing backtick again:
  // the rest of the report then renders as one open code span.
  it("keeps the backtick that closes the span, and any closing punctuation after it", () => {
    const cases: Array<[string, string]> = [
      ["`token_endpoint_auth_method: private_key_jwt` in", `\`token_endpoint_auth_method: ${V}\` in`],
      ["set `API_KEY=hunter2`", `set \`API_KEY=${V}\``],
      ["(see `API_KEY=hunter2`).", `(see \`API_KEY=${V}\`).`],
      ["`API_KEY=hunter2`, then `token: hunter3`.", `\`API_KEY=${V}\`, then \`token: ${V}\`.`],
      ["``API_KEY=hun`ter2`` ok", `\`\`API_KEY=${V}\`\` ok`],
      ["`API_KEY=\"hunter2\"` ok", `\`API_KEY=${V}\` ok`],
      ["`wrapped\nspan` and `API_KEY=hunter2` ok", `\`wrapped\nspan\` and \`API_KEY=${V}\` ok`],
    ];
    for (const [input, expected] of cases) {
      const once = redact(input);
      expect(once.text, input).toBe(expected);
      expect(redact(once.text), input).toMatchObject({ text: expected, total: 0 });
    }
  });

  // admits: algorithmic: goes red when a backtick alone ends a value: the text after it is the rest
  // of a secret, and it would ship right after the marker.
  it("redacts a backtick that does not close such a span, with the whole value", () => {
    const cases: Array<[string, string]> = [
      ["PASSWORD=ab`cd", `PASSWORD=${V}`],
      ["PASSWORD=abcd` next", `PASSWORD=${V} next`],
      ["`PASSWORD=ab`cd` next", `\`PASSWORD=${V} next`],
      ["`PASSWORD=ab`.cd next", `\`PASSWORD=${V} next`],
      ["``PASSWORD=abcd` next", `\`\`PASSWORD=${V} next`],
      ["a `closed` span, PASSWORD=abcd` next", `a \`closed\` span, PASSWORD=${V} next`],
      ["a stray ` here\n\nPASSWORD=abcd` next", `a stray \` here\n\nPASSWORD=${V} next`],
    ];
    for (const [input, expected] of cases) {
      expect(redact(input).text, input).toBe(expected);
    }
  });

  // admits: algorithmic: goes red when the secret-shape length check reads the value without its
  // backtick: 15 letters and a backtick is redacted, 15 letters is not.
  it("counts a digit-free value under a word name as it did before the backtick was kept", () => {
    expect(redact("`session:abcdefghijklmno` x").text).toBe(`\`session:${V}\` x`);
  });

  // admits: algorithmic: goes red when a marker followed by the closing backtick is read as a
  // marker with a secret's tail, which reclassifies and counts it twice.
  it("leaves an earlier class's marker in a code span as that class", () => {
    for (const value of ["«redacted:sk-key»", "\"«redacted:sk-key»\""]) {
      const text = `\`API_KEY=${value}\`.`;
      expect(redact(text)).toMatchObject({ text, total: 0 });
    }
  });
});

describe("redact() — a credential run inside a Markdown code span", () => {
  // Assembled, so no literal here reads as a connection string with a password.
  const PG = "postgres" + "://u:";

  it("keeps the backtick that closes the span around an Authorization header or a connection string", () => {
    // Fails if either pass takes the closing backtick with the credential: the
    // rest of the report then renders as code. Only the backtick comes back.
    const cases: Array<[string, string]> = [
      ["send `Authorization: Bearer abc123xyz` first", "send `«redacted:auth-header»` first"],
      ["`curl -H 'Authorization: Basic abc123xyz'`", "`curl -H '«redacted:auth-header»`"],
      ["``Authorization: Bearer ab`cd``", "``«redacted:auth-header»``"],
      [`see \`${PG}hunter2@db\`, then`, "see `«redacted:conn-string»` then"],
      [`(\`${PG}hunter2@db:5432\`).`, "(`«redacted:conn-string»`"],
      [`\`DB_SECRET="${PG}hunter2@db"\``, "`DB_SECRET=«redacted:assignment»`"],
      // The span after it opens and closes where its author wrote it.
      ["`Authorization: Bearer abc123xyz` and `TOKEN=hunter2`", "`«redacted:auth-header»` and `TOKEN=«redacted:assignment»`"],
    ];
    for (const [input, expected] of cases) {
      const once = redact(input);
      expect(once.text, input).toBe(expected);
      expect(redact(once.text), input).toEqual({ ...redact(""), text: once.text });
    }
  });

  it("redacts a backtick that may belong to the credential, with the whole run", () => {
    // Fails if a pass hands back a backtick that does not surely close a span:
    // part of a password would ship.
    const cases: Array<[string, string]> = [
      // No span is open.
      ["Authorization: Bearer abc123`", "«redacted:auth-header»"],
      [`${PG}hunter2@db\``, "«redacted:conn-string»"],
      // More of the credential, or a second backtick, follows the first.
      ["`Authorization: Bearer abc`def`", "`«redacted:auth-header»"],
      ["`Authorization: Bearer abc`def", "`«redacted:auth-header»"],
      [`\`${PG}hunter\`2@db\``, "`«redacted:conn-string»"],
      ["`Authorization: Bearer abc123``", "`«redacted:auth-header»"],
      // The backtick that seems to open the span sits in a value that is redacted.
      ["password=ab`cd Authorization: Bearer xyz789`", "password=«redacted:assignment» «redacted:auth-header»"],
      // A blank line inside the match has already ended the span.
      ["`Authorization:\n\nBearer abc123`", "`«redacted:auth-header»"],
    ];
    for (const [input, expected] of cases) expect(redact(input).text, input).toBe(expected);
  });

  it("when a credential longer than its pattern's bound sits in a span, it is hidden whole and only the backtick at its true end is kept", () => {
    /** When the rest of a long run ships, when a backtick is judged at the bound and not at the end of the run, or when a second pass changes the output, a credential leaks or the report renders as code; observed at redact().text. */
    const q = (n: number) => "Q".repeat(n);
    const shapes: Array<[bound: number, text: (run: string) => string, left: string]> = [
      [2048, (run) => `Authorization: Bearer ${run}`, "«redacted:auth-header»"],
      [255, (run) => `${PG}pw@${run}`, "«redacted:conn-string»"],
    ];
    for (const [bound, text, left] of shapes) {
      // The closing backtick falls just inside the bound, on it, just past it, and far past it.
      for (const n of [bound - 1, bound, bound + 1, 2 * bound, 19_000]) {
        for (const fence of ["`", "``"]) {
          const cases: Array<[string, string]> = [
            [`see ${fence}${text(q(n))}${fence} and \`TOKEN=hunter2\``, `see ${fence}${left}${fence} and \`TOKEN=«redacted:assignment»\``],
            [`${fence}${text(q(n))}${fence}).`, `${fence}${left}${fence}`],
            // The first backtick may be the credential's own, wherever the bound falls.
            [`${fence}${text(`${q(n)}${fence}${q(n)}`)}${fence} x`, `${fence}${left} x`],
            [`${text(q(n))}${fence} x`, `${left} x`],
          ];
          for (const [input, expected] of cases) {
            const once = redact(input);
            expect({ n, text: once.text }).toEqual({ n, text: expected });
            expect(redact(once.text)).toEqual({ ...redact(""), text: once.text });
          }
        }
      }
    }
    // The bound of a URL's password falls before its end, so the pattern alone does not match it.
    expect(redact(`\`${PG}${q(300)}@db\`, then`).text).toBe("`«redacted:conn-string»` then");
    // A name past the bound still governs the value after it.
    expect(redact(`\`Authorization: Bearer ${q(2100)}password= ${q(20)}\``).text).toBe("`«redacted:auth-header» «redacted:assignment»`");
  });
});

describe("redact() — documentation placeholders", () => {
  // admits: algorithmic: goes red when a placeholder is read as a value: a report naming a claim
  // pattern or a command's argument loses the part that says what goes there.
  it("keeps a value made only of <placeholder> parts", () => {
    for (const text of [
      "lock to `session:<owning-member>:<grant>` so calls",
      "lock to `token:<placeholder>` so",
      "run eris with API_KEY=<value> set",
      "{\"api_key\": \"<your-key>\"}",
    ]) {
      expect(redact(text), text).toMatchObject({ text, total: 0 });
    }
  });

  // admits: algorithmic: goes red when a placeholder anywhere in a value, or any text in angle
  // brackets, is enough to keep it.
  it("redacts a value with a placeholder and anything else", () => {
    for (const value of [
      "<user>hunter2", "hunter2<user>", "<user>:hunter2", "<user>hunter2<host>", "<hunter2>", "<user_name>",
      `<${"a".repeat(21)}>`, "\"<user>\"hunter2", "\"<user>'", "<user>`hunter2",
    ]) {
      const result = redact(`TOKEN=${value} next`);
      expect(result.text, value).toBe("TOKEN=«redacted:assignment» next");
    }
  });
});

describe("redact() — lowercase English stopwords after assignment whitespace", () => {
  const V = "«redacted:assignment»";

  // admits: algorithmic: goes red when a governed name followed by `=` or `:` and whitespace
  // captures the next English preposition or stopword as its value; observed at redact().text and .total.
  it("keeps a lowercase English preposition or stopword after whitespace following = or :", () => {
    const longName = `${"N".repeat(70)}_SEED`;
    const cases: string[] = [
      "omitted DST_SEED= from the repro command",
      "dropped API_KEY= when building the container",
      "left SECRET_KEY= without a default value",
      "passed GITHUB_TOKEN= into the child env",
      "cleared AUTH_TOKEN= before restarting",
      "stripped PASSWORD= after the flag",
      "ran with CLIENT_SECRET = because it was unset",
      "DST_SEED=\nfrom the repro command",
      "API_KEY: from the staging environment",
      "SECRET_KEY: with no fallback configured",
      "TOKEN: that reproduces the failure",
      "omitted DST_SEED= from, then retried",
      `omitted ${longName}= from the repro command`,
    ];
    for (const text of cases) {
      expect(redact(text), text).toMatchObject({ text, total: 0 });
    }
  });

  // admits: algorithmic: goes red when declining a post-whitespace stopword swallows a real
  // assignment after it, or when the long-text or marker-led assignment scan fails to apply the same rule;
  // observed at redact().text and .counts.
  it("still redacts a real assignment after a declined stopword, in long text, and beside a marker-led value", () => {
    const cases: Array<[string, string, number]> = [
      ["omitted DST_SEED= from TOKEN=secretvalue", `omitted DST_SEED= from TOKEN=${V}`, 1],
      ["DST_SEED= from, API_KEY=secretvalue", `DST_SEED= from, API_KEY=${V}`, 1],
      ["DST_SEED= from\nPASSWORD=hunter2", `DST_SEED= from\nPASSWORD=${V}`, 1],
      [`SECRET=«redacted:sk-key»${TAIL} omitted DST_SEED= from the repro command`, `SECRET=${V} omitted DST_SEED= from the repro command`, 1],
      [`${"x ".repeat(10_500)}omitted DST_SEED= from the repro command`, `${"x ".repeat(10_500)}omitted DST_SEED= from the repro command`, 0],
    ];
    for (const [input, expected, assignmentCount] of cases) {
      const once = redact(input);
      expect(once.text, input.slice(0, 80)).toBe(expected);
      expect(once.counts.assignment, input.slice(0, 80)).toBe(assignmentCount);
      expect(redact(once.text), input.slice(0, 80)).toMatchObject({ text: expected, total: 0 });
    }
  });

  // admits: algorithmic: goes red when the stopword exemption widens to direct assignments without
  // whitespace, quoted values, mixed/upper case, compound tokens, real secrets, recovery phrases, or
  // Authorization headers — a recall regression; observed at redact().text and .counts.
  it("negative controls: still redacts direct assignments, quoted/cased/compound stopwords, real secrets, recovery phrases, and auth headers", () => {
    const cases: Array<[string, string, RedactionClass]> = [
      // Direct attachment (no whitespace after operator)
      ["DST_SEED=from", `DST_SEED=${V}`, "assignment"],
      ["API_KEY=with", `API_KEY=${V}`, "assignment"],
      ["SECRET_KEY=that", `SECRET_KEY=${V}`, "assignment"],
      ["DST_SEED =from", `DST_SEED =${V}`, "assignment"],
      ["DST_SEED:from", `DST_SEED:${V}`, "assignment"],
      ["KEY_SECRET=secretvalue", `KEY_SECRET=${V}`, "assignment"],
      ["API_KEY=secretvalue", `API_KEY=${V}`, "assignment"],
      ["DST_SEED=secretvalue", `DST_SEED=${V}`, "assignment"],
      // Non-stopword values after whitespace
      ["DST_SEED= secretvalue", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED = secretvalue", `DST_SEED = ${V}`, "assignment"],
      ["API_KEY: secretvalue", `API_KEY: ${V}`, "assignment"],
      ["PASSWORD: hunter2", `PASSWORD: ${V}`, "assignment"],
      ["token: brief", `token: ${V}`, "assignment"],
      ["- SECRET_SCANNING: enabled", `- SECRET_SCANNING: ${V}`, "assignment"],
      ["DST_SEED= 4815162342", `DST_SEED= ${V}`, "assignment"],
      // Quoted stopwords after whitespace
      ['DST_SEED= "from"', `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= 'from'", `DST_SEED= ${V}`, "assignment"],
      ['API_KEY: "with"', `API_KEY: ${V}`, "assignment"],
      ['{"api_key": "from"}', `{"api_key": ${V}}`, "assignment"],
      // Uppercase or mixed-case stopwords after whitespace
      ["DST_SEED= From", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= FROM", `DST_SEED= ${V}`, "assignment"],
      ["API_KEY: With", `API_KEY: ${V}`, "assignment"],
      ["TOKEN= THAT", `TOKEN= ${V}`, "assignment"],
      // Stopword prefix with digits, symbols, punctuation, markers, or code-span backtick
      ["DST_SEED= from123", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= from_secret", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= from-token", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= from.key", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= from=secret", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= from!", `DST_SEED= ${V}`, "assignment"],
      ["DST_SEED= from«redacted:sk-key»", `DST_SEED= ${V}`, "assignment"],
      ["`DST_SEED= from`", `\`DST_SEED= ${V}\``, "assignment"],
      // 12-word recovery phrase starting with a stopword
      [
        "SEED= from river candle orbit tunnel velvet garden pencil walnut harbor copper lantern",
        `SEED= ${V}`,
        "assignment",
      ],
      // Authorization header whose credential is a stopword
      ["Authorization: Bearer from", "«redacted:auth-header»", "auth-header"],
    ];
    for (const [input, expected, cls] of cases) {
      const once = redact(input);
      expect(once.text, input).toBe(expected);
      expect(once.counts[cls], input).toBe(1);
      expect(redact(once.text), input).toMatchObject({ text: expected, total: 0 });
    }
  });
});

// --- 2b. documented trade-off: ambiguous NAME: value shapes ---------------------
//
// `seed: 4815162342 (deterministic replay)` and `- SECRET_SCANNING: enabled`
// are syntactically indistinguishable from a real `SEED=<wallet-seed>` or
// `CLIENT_SECRET: <credential>` assignment — this pass has no semantic model
// of "this NAME is a log field, that NAME is a credential," and the
// minimum-unquoted-value-length fix (>= 4 chars) only removes the CHEAPEST
// false positives (single-digit/short values like `Session: 3`), not this
// class. See packages/outbound-scan/src/redact.ts's file header, "THE NAME: VALUE
// TRADE-OFF", for the reasoning: a false positive here costs one line's
// readability; a miss costs a leaked credential. These are pinned as
// INTENDED behavior — a future reader should see this was decided, not
// missed, and should not "fix" it back to a miss without re-opening that
// trade-off deliberately.
describe("redact() — documented trade-off: ambiguous NAME: value shapes are redacted, not left ambiguous", () => {
  it("a deterministic-replay seed line is redacted like a real seed would be", () => {
    const result = redact("seed: 4815162342 (deterministic replay)");
    expect(result.counts.assignment).toBe(1);
    expect(result.text).toContain("«redacted:assignment»");
    // the parenthetical survives — the value alternative is a bounded
    // non-whitespace run, so only "4815162342" is consumed, not the rest of
    // the line.
    expect(result.text).toContain("(deterministic replay)");
  });

  it("a feature-toggle name containing a governed word is redacted like a real one would be", () => {
    const result = redact("- SECRET_SCANNING: enabled");
    expect(result.counts.assignment).toBe(1);
    expect(result.text).toContain("«redacted:assignment»");
  });
});

// --- 3. idempotence & marker safety ---------------------------------------------

describe("redact() — idempotence", () => {
  it("redacting twice equals redacting once", () => {
    const body = "SECRET_KEY=abc123 and Authorization: Bearer xyz789 in the same line";
    const once = redact(body);
    const twice = redact(once.text);
    expect(twice.text).toBe(once.text);
    expect(twice.total).toBe(0);
    for (const c of ALL_CLASSES) {
      expect(twice.counts[c]).toBe(0);
    }
  });

  it("the marker itself is never re-matched: every class's exact marker, as a value, a quoted value or a credential", () => {
    // Goes red when a guard's marker grammar no longer covers a class name
    // (a class renamed outside `[a-z-]{1,40}`), or a guard stops declining an
    // exact marker: the marker is then reclassified and counted a second time.
    for (const cls of ALL_CLASSES) {
      const m = `«redacted:${cls}»`;
      const texts = [
        `context: ${m} appeared in a prior redaction pass`,
        `SECRET_KEY=${m}, next`,
        `{"api_key": "${m}"}`,
        `token: '${m}'`,
        `Authorization: Bearer ${m}`,
        `Proxy-Authorization: Basic ${m} trailing`,
        `{"private_key": "${m}"}`,
      ];
      for (const text of texts) {
        const result = redact(text);
        expect(result.text, text).toBe(text);
        expect(result.total, text).toBe(0);
      }
    }
  });

  it("a QUOTED, already-redacted value under a governed key is not re-redacted and reclassified as 'assignment' (JSON-name fix regression)", () => {
    // The old `(?!«redacted:)` guard only saw a bare marker glyph directly
    // after the operator — the unquoted case. Once ASSIGNMENT_RE could also
    // match a QUOTED value, an earlier, more specific pass's marker sitting
    // inside its ORIGINAL quotes (`"api_key": "«redacted:sk-key»"` — the
    // sk-key pass only ever replaces what's INSIDE the quotes, never the
    // quotes themselves) satisfied the quoted-value alternative whole,
    // because the guard never looked past the opening `"`. The result:
    // every class that can appear as a governed key's JSON/YAML value
    // silently downgraded to the generic `assignment` classification on a
    // SINGLE pass through `redact()` — not just on a second call.
    const sk = redact(`{"api_key": "${ANTHROPIC_KEY}"}`);
    expect(sk.text).toBe('{"api_key": "«redacted:sk-key»"}');
    expect(sk.counts["sk-key"]).toBe(1);
    expect(sk.counts.assignment).toBe(0);

    const jwt = JWT;
    const jwtResult = redact(`{"session_token": "${jwt}"}`);
    expect(jwtResult.counts.jwt).toBe(1);
    expect(jwtResult.counts.assignment).toBe(0);
  });

  it("a quoted value with text glued after its closing quote is redacted whole, so a second pass changes nothing", () => {
    // Goes red when the quoted value's range stops at its closing quote: pass 1
    // leaves `«redacted:assignment»c`, a marker-led run pass 2 redacts again,
    // and the glued text ships. In sh, `token="abc"def` is the one value `abcdef`.
    const cases: Array<[string, string]> = [
      [`token="abc"c`, "token=«redacted:assignment»"],
      [`token="abcdefgh"7`, "token=«redacted:assignment»"],
      [`password='hunter2'abc`, "password=«redacted:assignment»"],
      [`"api_key": "x"tail, next`, `"api_key": «redacted:assignment», next`],
      [`token="a"${ANTHROPIC_KEY}`, "token=«redacted:assignment»"],
    ];
    for (const [input, expected] of cases) {
      const once = redact(input);
      expect(once.text, input).toBe(expected);
      expect(once.counts.assignment, input).toBe(1);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.total, input).toBe(0);
    }
  });

  it("an AWS key id glued before another class's token is redacted on the first pass, not the second", () => {
    // Goes red when aws-key runs before a class whose marker can sit right after
    // a key id: pass 1 finds no word boundary after the id (a word char follows),
    // the later class's marker supplies one, and pass 2 redacts the id.
    // A 31-character scheme is conn-string's longest, so its match starts right after the key id.
    for (const glued of [GH_TOKEN, SLACK_TOKEN, GOOGLE_KEY, "Authorization: Bearer xyz789", `${"a".repeat(31)}://u:p@db`]) {
      const input = `${AWS_KEY_ID}${glued}`;
      const once = redact(input);
      expect(once.text, input).not.toContain(AWS_KEY_ID);
      expect(once.counts["aws-key"], input).toBe(1);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.total, input).toBe(0);
    }
  });

  it("an aws_secret_access_key value is redacted whole even when another class's token sits inside it", () => {
    // Goes red when AWS_SECRET_RE runs after google-api-key: that unanchored pass
    // cuts the value first, AWS_SECRET_RE stops at its marker, and the rest of
    // the value ships with no governed name left for assignment to find.
    const input = `aws_secret_access_key=${"w".repeat(20)}${"AI" + "za" + "B".repeat(35)}${TAIL}`;
    const once = redact(input);
    expect(once.text).not.toContain(TAIL);
    expect(redact(once.text).total).toBe(0);
  });

  it("a key id that is a conn-string's user, or sits inside a secret or a header, is redacted on the first pass", () => {
    // Goes red when the key-id pass runs only after conn-string: its marker
    // carries the `:` conn-string's user:pass split needs, one pass late. Also
    // red when it runs only late: an earlier class takes part of the id and the
    // rest ships (a secret value's tail, a case-insensitive header).
    const inputs = [
      `${OBJECT_SCHEME}${AWS_KEY_ID}@mybucket/key`,
      `aws_secret_access_key=ASIA${"QWERTYUIOPASDFGH"}'${TAIL}`,
      `${AWS_KEY_ID.slice(0, 7)}AUTHORIZATION: Bearer abc123`,
    ];
    for (const input of inputs) {
      const once = redact(input);
      expect(once.text, input).not.toContain(TAIL);
      expect(once.text, input).not.toMatch(/AKIA|ASIA/);
      const twice = redact(once.text);
      expect(twice.text, input).toBe(once.text);
      expect(twice.total, input).toBe(0);
    }
  });

  it("a connection string that only an assignment's marker completes is redacted on the first call", () => {
    // Goes red when redact() stops after one round: assignment replaces the
    // character that stopped conn-string (a slash, a space, a password over its
    // cap), so a server that redacts again gets other text and another count.
    const url = "postgres" + "://u:";
    for (const input of [`${url}token=ab/cd,x@db`, `${url}token="a b",x@db`, `${url}token=${"k".repeat(300)},x@db`]) {
      const once = redact(input);
      expect(once.text, input).toBe("«redacted:conn-string»");
      expect(once.counts, input).toMatchObject({ assignment: 1, "conn-string": 1 });
      expect(redact(once.text), input).toEqual({ ...redact(""), text: once.text });
    }
  });

  it("redacting twice equals redacting once over generated inputs", () => {
    // Goes red when any composition of passes leaves text a second pass matches:
    // a marker that hands a `\b`-anchored class its boundary, a marker that
    // completes a connection string, a marker-led run,
    // a quoted value with a tail. Seeded, so a failure reproduces; the failing
    // input is in the assertion message.
    const pieces = [
      "token", "password", "session", "auth", "SECRET_KEY", "DST_SEED", "x-api-key", `"api_key"`, `"private_key"`, "authorized",
      "=", "= ", ":", ": ", "=\"", "\"", "'", " ", ",", "}", "]", ";", "&", "?", "/", "@", "\n",
      "c", "7", "abc", "from", "with", "hunter2", "abcdefgh1234", "«redacted:sk-key»", "«redacted:assignment»",
      AWS_KEY_ID, GH_TOKEN, SLACK_TOKEN, GOOGLE_KEY, ANTHROPIC_KEY, OVERLONG_SK, SIB_TOKEN, JWT,
      "Authorization: Bearer ", "Authorization: Basic ", "postgres://u:", "@db", `${"a".repeat(31)}://u:p@db`, OBJECT_SCHEME,
      "aws_secret_access_key=", AWS_SECRET,
      "`", "`", "``", "`.", "\n\n", "<grant>", ":<owning-member>",
      "postgres://u:token=", "a/bc,x@db",
    ];
    let state = 20261029;
    const next = (n: number): number => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return (state >>> 8) % n;
    };
    for (let i = 0; i < 20000; i++) {
      let input = "";
      for (let k = 2 + next(8); k > 0; k--) input += pieces[next(pieces.length)];
      const once = redact(input);
      const twice = redact(once.text);
      if (twice.text !== once.text || twice.total !== 0) {
        expect({ input, once: once.text, twice: twice.text, total: twice.total }).toEqual({ input, once: once.text, twice: once.text, total: 0 });
      }
    }
  });
});

// --- 3b. redaction can grow a string past a caller's bound --------
//
// `«redacted:assignment»` is a fixed-length marker. Replacing a value SHORTER
// than the marker makes `redact()`'s OUTPUT LONGER than its INPUT — a summary
// that was exactly at `YAK_SUMMARY_MAX_LENGTH` before redaction can exceed it
// after. This is a real, structural property of any marker-based redaction
// scheme, not a bug in the regexes above, and it is NOT fully solved in this
// module: `redact()` is pure text transformation with no notion of a field's
// max length (that constant lives in @sibylline-labs/yak-contract, a module this file
// deliberately does not import — file header, "PURE"/"VALUE BOUND"). The test
// below PINS the phenomenon so it is a known, asserted property rather than a
// surprise; the actual fix — re-validating (or re-deriving a warning from)
// length AFTER redact() runs, not just before — belongs to whichever caller
// owns the field bound, i.e. yak-submit.ts's submission pipeline (step 5,
// local schema validation), not this module.
describe("redact() — marker length vs. replaced-value length (documented, not resolved here)", () => {
  it("a short redacted value can make the surrounding text LONGER than the input", () => {
    const input = "replay token: 4815 (deterministic)"; // value "4815" is 4 chars — the
    // minimum for the unquoted alternative — well short of the marker's length.
    // A credential name, since `seed` alone needs a secret-shaped value.
    const result = redact(input);
    expect(result.counts.assignment).toBe(1);
    expect(result.text.length).toBeGreaterThan(input.length);
  });
});

// --- 4. ReDoS guard --------------------------------------------------------------

// Speed is asserted as growth, never as a number of milliseconds: a fixed limit
// tracks the machine it was tuned on (a hosted runner takes 13-16x what a laptop
// does), while the ratio of two timings taken on one machine, one after the other,
// does not. A quadratic or exponential pass shows as a ratio far over linear's.
const GROWTH = 4; // the large input is this many times the small one
const MAX_RATIO = 10; // linear gives 4, a quadratic pass 16
const HANG_CEILING_MS = 20_000; // only a hang reaches this, on any runner
const HANG_TEST_TIMEOUT_MS = 60_000; // bun's 5 s default would end a slow runner's test first
const MIN_MS = 2; // a time this short is timer and GC noise, and a ratio over it says nothing

const MIN_ROUNDS = 3;
const MAX_ROUNDS = 12;

/**
 * Redacts `make(1)` and `make(GROWTH)`, an input GROWTH times the size, and asserts the time grew by about
 * GROWTH. Noise only ever adds time, so each size keeps its fastest run, and the two are timed in turn so a
 * busy spell on the machine falls on both. A ratio still too high after MIN_ROUNDS is timed again, up to
 * MAX_ROUNDS: more rounds bring a linear pass down to its own ratio, and a quadratic one stays at 16.
 */
function expectLinearGrowth(make: (scale: number) => string): { small: RedactionResult; large: RedactionResult } {
  const inputs = [make(1), make(GROWTH)] as const;
  const best = [Infinity, Infinity];
  const results: RedactionResult[] = [];
  const ratio = (): number => best[1]! / Math.max(best[0]!, MIN_MS);
  for (let round = 0; round < MIN_ROUNDS || (round < MAX_ROUNDS && ratio() >= MAX_RATIO && best[1]! < HANG_CEILING_MS / MAX_ROUNDS); round++) {
    for (const [i, input] of inputs.entries()) {
      const start = performance.now();
      results[i] = redact(input);
      best[i] = Math.min(best[i]!, performance.now() - start);
    }
  }
  expect(best[1]!).toBeLessThan(HANG_CEILING_MS);
  expect(ratio()).toBeLessThan(MAX_RATIO);
  return { small: results[0]!, large: results[1]! };
}

describe("redact() — pathological input does not hang", () => {
  it("200KB of 'a=' repeats grows linearly", () => {
    /** When a pass rescans from every `=`, the time on a run of `a=` grows faster than the size; observed at the time at 800KB against the time at 200KB. */
    const { small, large } = expectLinearGrowth((k) => "a=".repeat(100_000 * k)); // 200,000 and 800,000 bytes
    expect(small.total).toBe(0);
    expect(large.total).toBe(0);
  }, HANG_TEST_TIMEOUT_MS);

  it("a keyword-dense pathological input (TOKEN= repeated) grows linearly", () => {
    /** When a governed name followed by another governed name makes the assignment pass backtrack, the time grows faster than the size; observed at the time at 4x the input against the time at 1x. */
    // every "TOKEN=" is immediately followed by the next "TOKEN=" token,
    // which is itself a valid (if silly) unquoted value — assert it does not
    // hang, not a specific count.
    const { large } = expectLinearGrowth((k) => "TOKEN=".repeat(60_000 * k));
    expect(large.total).toBeGreaterThanOrEqual(0);
  }, HANG_TEST_TIMEOUT_MS);

  it("a long run of unterminated PEM BEGIN markers with no END completes", () => {
    /** When an unterminated PEM run sends a pass into a loop that does not end, redact() never returns; observed at the time at the hang ceiling (not at growth: the pass is quadratic, see the comment). */
    // Not asserted linear: PEM_RE's lazy body rescans to the end of the text from
    // every BEGIN, so this input is quadratic (it was before every redact() change
    // in this file), and only the hang ceiling holds. The size is the one the
    // old 2000 ms limit was set on.
    const pathological = `${BEGIN_RSA}\n`.repeat(2_000) + "x".repeat(20_000);
    const start = performance.now();
    redact(pathological);
    expect(performance.now() - start).toBeLessThan(HANG_CEILING_MS);
  }, HANG_TEST_TIMEOUT_MS);

  it("200KB adversarial to ASSIGNMENT_RE's bounded-affix NAME group grows linearly", () => {
    /** When near-miss names make the bounded-affix NAME group backtrack more than it moves forward, the time grows faster than the size; observed at the time at 800KB against the time at 200KB. */
    // Stresses the `[A-Za-z0-9_]{0,60}WORD[A-Za-z0-9_]{0,60}`
    // construction specifically: many short, space-separated identifiers,
    // most of which are near-misses of a governed word (close enough to
    // force the alternation check, never long enough to actually match),
    // so the greedy-prefix-then-backtrack path in the file header's
    // complexity argument is exercised at every `\b` position across the
    // whole 200KB, not just the handful of real matches in the other
    // pathological-input tests.
    const nearMisses = ["TOKE", "SECRE", "PASSWOR", "CREDENTIA", "SESSIO", "COOKI", "AUT"];
    const chunk = nearMisses.map((w) => `${w}_${w}_value`).join(" ") + " ";
    const { large } = expectLinearGrowth((k) => chunk.repeat(Math.ceil((200_000 * k) / chunk.length)));
    expect(large.total).toBe(0);
  }, HANG_TEST_TIMEOUT_MS);

  it("200KB of maximal \\b-boundary density (hyphen-separated single chars) stays linear, not exponential", () => {
    /** When a `\\b` at every hyphen gives the engine a fresh start per two bytes and the pass backtracks from each, the time grows faster than the size; observed at the time at 200KB against the time at 50KB. */
    // The hyphen fix added `-` to ASSIGNMENT_RE's prefix/suffix
    // class, but `-` is NOT a `\w` character, so `\b` still fires at every
    // hyphen/letter transition — a hyphen-dense input now creates far MORE
    // candidate starting positions than the same input did before the fix
    // (previously a hyphen just stopped prefix consumption; now it's a
    // fresh `\b` boundary the engine tries a match from). "a-".repeat(n) is
    // close to the worst case for boundary DENSITY: one single-char
    // identifier, and one fresh match attempt, every 2 bytes.
    //
    // This is NOT exponential — scaling asserts LINEAR growth directly,
    // which is the actual safety property (a merely higher constant factor
    // is fine; a changed complexity CLASS is not). Quadrupling the input
    // should about quadruple the time; a quadratic pass shows as 16x and an
    // exponential one as far more. No millisecond figure is asserted but the
    // hang ceiling: the time at 200KB is machine-dependent (about 100 ms on a
    // laptop, over a second on a hosted runner, twice what it was before the
    // second, unbounded assignment scan that runs on text longer than 20,000
    // characters).
    const { small, large } = expectLinearGrowth((k) => "a-".repeat(25_000 * k)); // 50,000 and 200,000 bytes
    expect(small.total).toBe(0);
    expect(large.total).toBe(0);
  }, HANG_TEST_TIMEOUT_MS);
});

// --- long runs: no pattern's bound decides what ships ---------------------------

describe("redact() — a credential of any length", () => {
  const q = (n: number) => "Q".repeat(n);
  const seg = "a".repeat(20);
  /** Each shape as `[the bounds it has, the text for a run of n, what is left of it]`. */
  const shapes: Record<string, [bounds: number[], text: (n: number) => string, left: string]> = {
    "jwt header": [[500], (n) => `eyJ${q(n)}.${seg}.${seg}`, "«redacted:jwt»"],
    "jwt payload": [[500], (n) => `eyJ${seg}.${q(n)}.${seg}`, "«redacted:jwt»"],
    "jwt signature": [[500], (n) => `eyJ${seg}.${seg}.${q(n)}`, "«redacted:jwt»"],
    "aws secret": [[80], (n) => `aws_secret_access_key=${q(n)}`, "«redacted:aws-key»"],
    "aws key id": [[16], (n) => `${"AK" + "IA"}${q(n)}`, "«redacted:aws-key»"],
    "github token": [[255], (n) => `${"gh" + "p_"}${q(n)}`, "«redacted:github-token»"],
    "slack token": [[128], (n) => `${"xox" + "b-"}${q(n)}`, "«redacted:slack-token»"],
    "google api key": [[35], (n) => `${"AI" + "za"}${q(n)}`, "«redacted:google-api-key»"],
    "sk key": [[120], (n) => `${"s" + "k-"}${q(n)}`, "«redacted:sk-key»"],
    "authorization credential": [[2048], (n) => `Authorization: Bearer ${q(n)}`, "«redacted:auth-header»"],
    "authorization scheme": [[41], (n) => `Authorization: ${"s".repeat(n)} ${q(20)}`, "«redacted:auth-header»"],
    "url user": [[255], (n) => `postgres://${q(n)}:pw@db`, "«redacted:conn-string»"],
    "url password": [[255], (n) => `postgres://user:${q(n)}@db`, "«redacted:conn-string»"],
    "url host": [[255], (n) => `postgres://user:pw@${q(n)}`, "«redacted:conn-string»"],
    "bare value": [[20_000], (n) => `TOKEN=${q(n)}`, "TOKEN=«redacted:assignment»"],
    "quoted value": [[20_000], (n) => `TOKEN="${"QQQ ".repeat(n / 4)}${q(n % 4)}"`, "TOKEN=«redacted:assignment»"],
  };
  for (const [name, [bounds, text, left]] of Object.entries(shapes)) {
    const cls = /«redacted:(.+)»/.exec(left)![1] as RedactionClass;
    it(`when the ${name} is longer than its pattern's bound, it is redacted whole, once`, () => {
      /** When any character of a run past its pattern's bound ships, when the run is counted twice, or when a second pass changes the output, a credential leaks or the summary line is wrong; observed at redact().text and .counts. */
      for (const n of bounds.flatMap((b) => [b, b + 1, b + 2, 2 * b, 25_000])) {
        const once = redact(`before ${text(n)} after`);
        expect({ n, text: once.text, count: once.counts[cls] }).toEqual({ n, text: `before ${left} after`, count: 1 });
        expect(redact(once.text)).toMatchObject({ text: once.text, total: 0 });
      }
    });
  }

  it("when a governed name is long on either side of its word, its value is still redacted", () => {
    /** When a name longer than GOVERNED_NAME's bounds stops governing its value, the value ships; observed at redact().text. */
    for (const n of [60, 61, 300]) {
      for (const name of [`${"n".repeat(n)}_TOKEN`, `TOKEN_${"n".repeat(n)}`, `"${"n".repeat(n)}-api-key"`]) {
        expect(redact(`${name}: ${q(20)} after`).text).toBe(`${name}: «redacted:assignment» after`);
        expect(redact(`${name}: "${q(20)} ${q(20)}" after`).text).toBe(`${name}: «redacted:assignment» after`);
      }
    }
  });

  it("when a name is glued to a long credential, the value after the name is still redacted", () => {
    /** When a bound is lifted in place, the longer match swallows the name glued to the credential and the value after it ships; observed at redact().text. */
    const long: Record<string, string> = {
      "auth-header": `Authorization: Bearer ${"a".repeat(2050)}password= `,
      "conn-string": `postgres://user:${"a".repeat(300)}@dbpassword= `,
      "github-token": `${"gh" + "p_"}${"a".repeat(300)}PASSWORD=`,
      "sk-key": `${"s" + "k-"}${"a".repeat(200)}-api-key=`,
      "aws-key": `aws_secret_access_key=${"a".repeat(100)}password=ab-`,
    };
    for (const [cls, text] of Object.entries(long)) {
      const result = redact(`${text}${q(20)}`);
      expect(result.text).not.toContain("Q");
      expect(result.text).not.toContain("aaa");
      expect(result.counts[cls as RedactionClass]).toBe(1);
    }
  });

  it("when a report already holds a marker with text against it, the text is kept", () => {
    /** When text is taken for the rest of a run because a marker stands before it, and not because a pass stopped there, a report that quotes redacted text loses what follows; observed at redact().text. */
    const text = "the scope was «redacted:aws-key»/us-east-1/s3, then `«redacted:conn-string»`.";
    expect(redact(text)).toMatchObject({ text, total: 0 });
  });

  it("when 200KB repeats a JWT's opening letters, it completes in linear time", () => {
    /** When a long JWT is matched by a pattern that rescans the text from every `eyJ`, this input takes seconds, and the pass runs on whole trace frames; observed at the time at 200KB against the time at 50KB. */
    const { large } = expectLinearGrowth((k) => "eyJ".repeat(16_500 * k));
    expect(large.total).toBe(0);
  }, HANG_TEST_TIMEOUT_MS);
});

// --- recovery phrases and author names -------------------------------------------

describe("redact() — a recovery phrase", () => {
  const V = "«redacted:assignment»";
  // Invented words, not a phrase from any wallet.
  const WORDS = "cat river candle orbit tunnel velvet garden pencil walnut harbor copper lantern".split(" ");
  const words = (n: number): string[] => Array.from({ length: n }, (_, i) => WORDS[i % WORDS.length]);
  const PHRASE = WORDS.join(" ");

  it("when a recovery phrase follows a MNEMONIC or SEED name, it is redacted whole, once", () => {
    /** When a value ends at the first space, or the scan stops at a word count, the rest of a wallet's phrase ships; observed at redact().text and .counts. */
    for (const name of ["MNEMONIC", "seed", "WALLET_MNEMONIC", "walletSeed", '"mnemonic"', `${"n".repeat(70)}_SEED`]) {
      for (const n of [12, 15, 18, 21, 24, 25, 33]) {
        for (const gap of [" ", "\n", "\r\n  "]) {
          const once = redact(`a ${name}: ${words(n).join(gap)}, next`);
          expect({ name, n, gap, text: once.text, total: once.total }).toEqual({ name, n, gap, text: `a ${name}: ${V}, next`, total: 1 });
          expect(redact(once.text)).toMatchObject({ text: once.text, total: 0 });
        }
      }
    }
  });

  it("when the phrase sits in Markdown, YAML or an open quote, no word of it ships and the text around it stays", () => {
    /** When punctuation before the first word hides the phrase from the scan, or the scan takes the next assignment's name, a phrase or that assignment's value ships; observed at redact().text. */
    const cases: Array<[string, string]> = [
      [`\`SEED=${PHRASE}\` ok`, `\`SEED=${V}\` ok`],
      [`seed: \`${PHRASE}\` ok`, `seed: ${V} ok`],
      [`mnemonic: |\n  ${PHRASE}\n\nnext words`, `mnemonic: |\n  ${V}\n\nnext words`],
      [`mnemonic: >-\n  ${PHRASE}\n`, `mnemonic: >-\n  ${V}\n`],
      [`MNEMONIC="${words(6).join(" ")}\n${words(6).join(" ")}"`, `MNEMONIC=${V}`],
      [`SEED=${PHRASE}\nTOKEN=hunter2`, `SEED=${V}\nTOKEN=${V}`],
      [`SEED=${PHRASE} password : hunter2`, `SEED=${V} password : ${V}`],
      [`SEED=${PHRASE};${"postgres" + "://u:"}token=ab/cd,${TAIL}@db`, `SEED=${V}`],
      [`seed: ${PHRASE} and then it failed`, `seed: ${V} and then it failed`],
    ];
    for (const [input, expected] of cases) expect(redact(input).text, input).toBe(expected);
  });

  it("when the words after a seed label are prose, they are kept", () => {
    /** When the scan takes any run of short words, a sentence after `seed:` is lost from the report; observed at redact().text. */
    for (const text of [
      `seed: ${words(11).join(" ")}`,
      "seed: replay the same input twice and check that both runs match exactly",
      "seed: this run used fixed values, then every later step read them back again without error",
      `seed: ${words(6).join(" ")}\n\n${words(6).join(" ")}`,
      `the seed was fine: ${PHRASE}`,
    ]) {
      expect(redact(text)).toMatchObject({ text, total: 0 });
    }
  });

  it("when 200KB repeats a name or a phrase, it completes in linear time", () => {
    /** When the scan rereads a run from each name, or an author's value from each author name, these inputs take seconds; observed at the elapsed time. */
    for (const unit of ["seed", "seed:", "seed : ", `seed: ${PHRASE} `, "author:", `co-author: ${"x".repeat(20)} `, "DST_SEED= from "]) {
      const start = performance.now();
      redact(unit.repeat(Math.ceil(200_000 / unit.length)));
      expect(performance.now() - start, unit).toBeLessThan(1000);
    }
  });
});

describe("redact() — author names", () => {
  const V = "«redacted:assignment»";

  it("when an author name is not a credential name, its value is kept, and every other AUTH name still governs", () => {
    /** When the exemption is a prefix and not the whole name, a signing key under MINT_AUTHORITY ships; when it is missing, commit trailers lose their names. Observed at redact().text. */
    for (const text of [
      "Co-authored-by: Sam-Example-Longname <sam@example.com>",
      "authored-by: Sam-Example-Longname",
      "AUTHOR=samexample",
      '{"author": "Sam Example"}',
      "authority: srn:wire:accounts:thing",
      "git log --author=Sam-Example-Longname",
    ]) {
      expect(redact(text)).toMatchObject({ text, total: 0 });
    }
    for (const name of ["AUTH", "AUTHORIZATION", "authorization", "authorized", "authorisation", "BASIC_AUTH", "MINT_AUTHORITY", "MINT-AUTHORITY", "AUTHOR_KEY", "authorship", "coauthor"]) {
      expect(redact(`${name}=abcdefgh12345678 ok`).text).toBe(`${name}=${V} ok`);
    }
  });

  it("when a value under an author name holds a secret, the secret is redacted", () => {
    /** When the scan skips the whole value, or lets a name inside it take the next name as its value, a credential ships; observed at redact().text. */
    const cases: Array<[string, string]> = [
      ["author: token=hunter2", `author: token=${V}`],
      [`author: ${GH_TOKEN}-${TAIL}`, `author: ${V}`],
      [`author: by.${GH_TOKEN}-${TAIL}`, `author: ${V}`],
      [`${GH_TOKEN}-authority: abcdefgh12345678`, `«redacted:github-token»-authority: ${V}`],
      [`author: x1y2z3mnemonic: ab\`c\`\`SEED_PHRASE:\n${TAIL}`, `author: x1y2z3mnemonic: ${V}\n${V}`],
    ];
    for (const [input, expected] of cases) {
      const once = redact(input);
      expect(once.text, input).toBe(expected);
      expect(redact(once.text), input).toMatchObject({ text: expected, total: 0 });
    }
  });
});

// --- 5. redactDeep() — nested JSON-ish provenance ------------------------------

describe("redactDeep() — nested value redaction for provenance", () => {
  it("redacts a secret nested inside an object/array tree and accumulates one result", () => {
    const provenance = {
      execution: { entrypoint: "cli" },
      git: {
        origin_url: `https://x-access-token:${GH_TOKEN}@github.com/org/repo.git`,
        branch: "main",
        dirty: false,
      },
      env: ["SECRET_KEY=s3cr3t-material-do-not-share", "PATH=/usr/bin"],
    };
    const result = redactDeep(provenance);
    const serialized = JSON.stringify(result.value);
    expect(serialized).not.toContain(GH_TOKEN);
    expect(serialized).not.toContain("s3cr3t-material-do-not-share");
    expect(result.total).toBeGreaterThanOrEqual(2);
    expect((result.value as typeof provenance).git.branch).toBe("main");
    expect((result.value as typeof provenance).git.dirty).toBe(false);
  });

  it("redacts a sib_ token nested in a provenance-shaped object and counts it once", () => {
    const provenance = {
      git: {
        origin_url: `https://example.com/org/repo.git?x=${SIB_TOKEN}`,
        branch: "main",
      },
    };
    const result = redactDeep(provenance);
    expect((result.value as typeof provenance).git.origin_url).toBe(
      "https://example.com/org/repo.git?x=«redacted:sib-token»",
    );
    expect((result.value as typeof provenance).git.branch).toBe("main");
    expect(result.counts["sib-token"]).toBe(1);
    expect(result.total).toBe(1);
  });

  it("redacts a secret in an object key, keeps every entry, and changes nothing on a second pass", () => {
    /** When keys pass through, provenance keyed by a token is stored as sent; when two keys collapse to one marker, an entry is lost. Observed at the whole redacted value, then at a server's re-run over it. */
    const value = { env: { [GH_TOKEN]: 1, [`${GH_TOKEN.slice(0, -1)}Z`]: { branch: "main" }, github_token: true } };
    const once = redactDeep(value);
    expect(once.value as unknown).toEqual({ env: { "«redacted:github-token»": 1, "«redacted:github-token» (2)": { branch: "main" }, github_token: true } });
    expect([once.counts["github-token"], once.total]).toEqual([2, 2]);
    expect(redactDeep(once.value)).toMatchObject({ value: once.value, total: 0 });
  });

  it("leaves non-string primitives (numbers, booleans, null) untouched", () => {
    const value = { pid: 1234, dirty: true, missing: null, name: "ordinary text" };
    const result = redactDeep(value);
    expect(result.value).toEqual(value);
    expect(result.total).toBe(0);
  });

  it("handles undefined leaves without throwing (evidence-absent shape)", () => {
    const value = { evidence: undefined, body: "plain text" };
    const result = redactDeep(value);
    expect((result.value as typeof value).evidence).toBeUndefined();
    expect(result.total).toBe(0);
  });
});

// --- 6. formatRedactionSummary() — the stderr line --------------------------------
//
// A body containing three redactable secrets once produced ZERO stderr bytes
// about redaction — `redactions` only ever showed up inside `--output json`'s
// record. docs/YAK.md promises
// the count and class breakdown on stderr in text mode too. This function is
// the formatter `yak.ts` calls (see its `RunYakResult`'s "delivered" and
// "warn" branches) — `yak.ts` itself stays a one-line-per-branch caller;
// the actual rendering logic is tested here, at the pure-function seam.
describe("formatRedactionSummary() — the stderr line docs/YAK.md promises", () => {
  // The `{count, classes}` shape formatRedactionSummary() takes is
  // yak-submit.ts's `RedactionSummary`, derived from a `RedactionResult` the
  // same way `summarizeRedactionCounts` does there — reproduced locally
  // rather than imported, since this test targets the pure-formatting seam,
  // not the summarization logic (that belongs to yak-submit.test.ts).
  function toSummary(result: RedactionResult): { count: number; classes: RedactionClass[] } {
    const classes = ALL_CLASSES.filter((c) => result.counts[c] > 0);
    return { count: result.total, classes };
  }

  it("when redact() finds exactly one match, the line uses the singular 'redaction'", () => {
    const result = redact("SECRET_KEY=abcdef0123456789");
    const line = formatRedactionSummary(toSummary(result));
    expect(line).toBe("1 redaction: assignment\n");
  });

  it("when redact() finds matches across multiple classes, the line names every class and the total count", () => {
    const body = "SECRET_KEY=abcdef0123456789 and Authorization: Bearer xyz789.abc123.def456";
    const result = redact(body);
    const summary = toSummary(result);
    expect(result.total).toBe(2);
    const line = formatRedactionSummary(summary);
    expect(line).toBe("2 redactions: auth-header, assignment\n");
    // the class order matches REDACTION_CLASSES' pipeline order (auth-header
    // runs before assignment), not insertion/detection order — deterministic
    // for a caller rendering it verbatim.
  });

  it("takes the {count, classes} shape structurally — no import of yak-submit.ts's RedactionSummary needed", () => {
    // this is the exact shape `yak.ts` has in hand as `result.redaction`
    // (yak-submit.ts's `RedactionSummary`), passed without any adaptation.
    const line = formatRedactionSummary({ count: 3, classes: ["sk-key", "conn-string"] });
    expect(line).toBe("3 redactions: sk-key, conn-string\n");
  });
});
