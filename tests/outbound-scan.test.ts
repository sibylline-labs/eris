/**
 * `eris/outbound-scan`: the vendored gitleaks scan and the redaction pass it
 * runs before. Every secret-shaped value is assembled at runtime, so no
 * literal here trips a secret scanner.
 */

import { describe, expect, it } from "bun:test";
import { GITLEAKS_RULES } from "../packages/outbound-scan/src/gitleaks-rules";
import { prepareOutbound, REDACTION_CLASSES, scanSecrets, scanStrings } from "../packages/outbound-scan/src/index";
import { translate } from "../scripts/vendor-gitleaks";

const fill = (n: number, alphabet: string) => alphabet.repeat(Math.ceil(n / alphabet.length)).slice(0, n);
export const GHP = ["ghp", "Zq8Lr2Vm5Nx7Pk1Ws4Ty6Hb9Jd3Gf0Ca8Ee2"].join("_");
const ORG = "01HZX3K5Q8W2N4R6T8V0Y2B4D6";
const TAIL43 = "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE";
/** One of each credential eris is handed, by the class that names it: `<prefix>_<id>_<43>`, but the claim token carries no id. */
const OWN: Record<string, string> = {
  "sib-token": ["sib", ORG, TAIL43].join("_"),
  "sibdc-code": ["sibdc", "BCDFGHJK", TAIL43].join("_"),
  "oly-token": ["oly", ORG, TAIL43].join("_"),
  "mandate-handle": ["mnd", ORG, TAIL43].join("_"),
  "mandate-claim": ["mct", TAIL43].join("_"),
  "bus-lease": ["obl", ORG, TAIL43].join("_"),
  "oauth-refresh": ["sor", ORG, TAIL43].join("_"),
  "oauth-code": ["soc", ORG, TAIL43].join("_"),
  "attach-token": ["dat", ORG, TAIL43].join("_"),
};
const SECRETS: Record<string, string> = {
  "github-pat": GHP,
  "github-fine-grained-pat": ["github", "pat", `11ABCDEFG0${fill(72, "Zq8Lr2Vm5N")}`].join("_"),
  "aws-access-token": ["AKIA", "Q3VZ7XK2M4N6P5R2"].join(""),
  "slack-bot-token": ["xoxb", "1234567890", "1234567890123", "Zq8Lr2Vm5Nx7Pk1Ws4Ty6Hb9"].join("-"),
  "private-key": `-----BEGIN RSA ${"PRIVATE"} KEY-----\n${fill(200, "MIIEowIBAAKCAQEAu1SU1LfVLPHCozMxH2Mo4lgOEePzNm0t")}\n-----END RSA PRIVATE KEY-----`,
  "stripe-access-token": ["sk", "live", "Zq8Lr2Vm5Nx7Pk1Ws4Ty6Hb9"].join("_"),
};

describe("the vendored gitleaks rules", () => {
  it("all compile under this bun, with no lookbehind", () => {
    /** When the generator lets through a pattern this bun cannot compile, the scan throws on the first input holding its keyword; a lookbehind makes the whole pattern interpreted, ten times slower (rules/regex-no-lookbehind.yml). Observed at every generated rule. */
    expect(GITLEAKS_RULES.length).toBeGreaterThan(200);
    for (const r of GITLEAKS_RULES) {
      expect({ id: r.id, lookbehind: /\(\?<[=!]/.test(r.source) }).toEqual({ id: r.id, lookbehind: false });
      expect(() => new RegExp(r.source, r.flags)).not.toThrow();
    }
  });

  it("translates RE2's inline flags to the span RE2 applies them to", () => {
    /** When a mid-pattern `(?i)` is dropped or widened to the whole pattern, a rule misses a mixed-case secret or blocks text it should not; observed at the translation of each shape. */
    expect(translate("(?i)abc")).toEqual({ source: "abc", flags: "i" });
    expect(translate("ab(?i)cd")).toEqual({ source: "ab(?i:cd)", flags: "" });
    expect(translate("x(?:a(?i)b|c)d")).toEqual({ source: "x(?:a(?i:b|c))d", flags: "" });
    expect(translate("(?P<k>[[:alnum:]]+)\\z")).toEqual({ source: "(?<k>[a-zA-Z0-9]+)$", flags: "" });
  });
});

describe("the secret scan (escape catalogue)", () => {
  it("finds each gitleaks-shaped secret, alone, mid-sentence, quoted, in a URL and at the field's end", () => {
    /** When a shape slips past the scan, `eris socrates` sends a live credential to the endpoint; observed at the rule ids each shape fires. */
    for (const [rule, secret] of Object.entries(SECRETS)) {
      for (const text of [secret, `we decided ${secret} today`, `\`${secret}\``, `the end: ${secret}`]) {
        expect({ rule, text, fired: scanSecrets({ f: text }).map((h) => h.rule) }).toMatchObject({ rule, text, fired: expect.arrayContaining([rule]) });
      }
    }
    expect(scanSecrets({ source: `https://x.test/p?t=${GHP}` })).toEqual([{ field: "source", rule: "github-pat" }]);
  });

  it("matches a case-insensitive rule in mixed case", () => {
    /** When the `i` flag is lost in translation, a rule written `(?i)` misses an upper-case secret; observed with a rule whose pattern starts `(?i)`, given upper case. */
    const rule = GITLEAKS_RULES.find((r) => r.id === "digitalocean-refresh-token");
    expect(rule?.flags).toBe("i");
    const secret = ["DOR", "V1", fill(64, "0A1B2C3D4E5F6789")].join("_");
    expect(scanSecrets({ f: `${secret} ` }).map((h) => h.rule)).toContain("digitalocean-refresh-token");
  });

  it("finds each credential eris is handed, whatever text surrounds it", () => {
    /** When a format is missing from the list the scan reads, or a boundary shields it, a pasted eris credential reaches a tracker comment; observed at the one rule each fires. The repeated alphabet in the secret also proves the vendored allowlist's stopwords do not exempt it. */
    for (const [rule, secret] of Object.entries(OWN)) {
      for (const text of [secret, `we ran it with ${secret} today`, `\`${secret}\``, `_${secret}_`, `x${secret}/tail`, `https://x.test/p?t=${secret}`, secret.replace(ORG, ORG.toLowerCase())]) {
        expect({ rule, text, hits: scanStrings({ body: [text] }) }).toEqual({ rule, text, hits: [{ field: "body.0", rule }] });
      }
    }
  });

  it("flags none of: prose about keys, a redaction marker, a PR URL, a commit SHA, a credential format named or cut short", () => {
    /** When ordinary decision text trips a rule nothing can override, a candidate can never be submitted; observed at the hits for each. */
    for (const text of [
      "rotate the api key and the token when the secret leaks",
      "«redacted:github-token»",
      "https://github.com/o/r/pull/21 at b5cf3ba0b86f4520dea57c80a137c1928005b753",
      ...Object.values(OWN).flatMap((secret) => {
        const prefix = secret.slice(0, secret.indexOf("_") + 1);
        return [`\`${prefix}\` tokens`, `${prefix}<org>_<secret>`, `${prefix}service_token_rotation_policy`, `${prefix}${ORG} only`, secret.slice(0, -1)];
      }),
    ]) {
      expect({ text, hits: scanSecrets({ f: text }) }).toEqual({ text, hits: [] });
    }
  });

  it("walks every string leaf of a request body and names its path", () => {
    /** When the boundary guard reads only named fields, a field added to the body later is sent unscanned; observed at a nested leaf. */
    expect(scanStrings({ schema_version: "1.0.0", candidate: { evidence: [{ text: GHP }] } })).toEqual([{ field: "candidate.evidence.0.text", rule: "github-pat" }]);
  });

  it("finds a secret in an object key at any depth, and withholds that key from the path of every hit through it", () => {
    /** When keys go unread, a policy or body keyed by a token is sent; when the path quotes the key, the refusal itself prints the token. Observed at the whole hit list, for a vendored rule and for one of our own formats. */
    for (const [rule, secret] of [["github-pat", GHP], ["mandate-handle", OWN["mandate-handle"]!]] as const) {
      expect(scanStrings({ [secret]: 1 })).toEqual([{ field: "(withheld)", rule }]);
      expect(scanStrings({ loops: { [`nightly ${secret}`]: { steps: ["ok", GHP] } } })).toEqual([
        { field: "loops.(withheld)", rule },
        { field: "loops.(withheld).steps.1", rule: "github-pat" },
      ]);
      expect(scanStrings([{ a: { [secret]: { b: null } } }])).toEqual([{ field: "0.a.(withheld)", rule }]);
    }
  });

  it("runs a distribution's extra rules beside the built-in ones on every leaf and key, and passes on what they throw", () => {
    /** When an extra rule replaces the built-in ones, skips a key or is dropped partway down, a distribution that adds a rule sends what it meant to refuse; when a rule that fails reads as no match, the text goes unscanned. Observed at the whole hit list, and at the throw. */
    const extra = (text: string) => (/xyzzy-\d{4}/.test(text) ? ["xyzzy"] : []);
    expect(scanStrings({ a: ["ok", { "xyzzy-1234": { b: `xyzzy-5678 ${GHP}` } }], c: "xyzzy" }, "", extra)).toEqual([
      { field: "a.1.(withheld)", rule: "xyzzy" },
      { field: "a.1.(withheld).b", rule: "github-pat" },
      { field: "a.1.(withheld).b", rule: "xyzzy" },
    ]);
    expect(scanStrings([GHP], "", () => [])).toEqual(scanStrings([GHP]));
    for (const broken of [() => { throw new Error("no"); }, () => undefined, async () => []]) {
      expect(() => scanStrings({ a: "ok" }, "", broken as unknown as typeof extra)).toThrow();
    }
  });

  it("flags no key that only names a rule, a credential format or a secret's variable", () => {
    /** When a key that names a credential reads as one, every request with such a field is refused and nothing can override it; observed at the hits for every rule id, class, prefix and common variable name used as a key. */
    const names = [
      ...GITLEAKS_RULES.map((r) => r.id),
      ...REDACTION_CLASSES,
      ...Object.values(OWN).flatMap((secret) => [secret.slice(0, secret.indexOf("_") + 1), `${secret.slice(0, secret.indexOf("_"))}_${ORG}`]),
      ...["GITHUB_TOKEN", "AWS_SECRET_ACCESS_KEY", "STRIPE_API_KEY", "authorization", "mandate_handle", "idempotency_key", "b5cf3ba0b86f4520dea57c80a137c1928005b753", "8e2e9a47-a0e2-4eb2-bc67-8ee6a01d44e7"],
    ];
    expect(names.length).toBeGreaterThan(200);
    expect(scanStrings(Object.fromEntries(names.map((n) => [n, { [n]: "on" }])))).toEqual([]);
  });
});

describe("prepareOutbound", () => {
  it("refuses a secret before any redaction runs, whichever classes are allowed", () => {
    /** When an override reaches the secret scan, `--allow-redaction` sends a gitleaks-shaped token; observed with every class allowed. */
    expect(prepareOutbound({ statement: `x ${GHP}` }, new Set(REDACTION_CLASSES))).toEqual({ kind: "secret", hits: [{ field: "statement", rule: "github-pat" }] });
    expect(prepareOutbound({ statement: `x ${OWN["mandate-handle"]}` }, new Set(REDACTION_CLASSES))).toEqual({ kind: "secret", hits: [{ field: "statement", rule: "mandate-handle" }] });
  });

  it("redacts our classes, and leaves an allowed class's text as written, reporting it as an override", () => {
    /** When an allowed class is still redacted the override is dead; when it is not reported, no vendor yak is filed for it. Observed at the fields and the override list. */
    const conn = ["postgres://app", "hunter2-example@db.example.com"].join(":");
    const fields = { title: "t", statement: `at ${conn}`, project: undefined };
    expect(prepareOutbound(fields)).toEqual({
      kind: "clean",
      fields: { title: "t", statement: "at «redacted:conn-string»", project: undefined },
      redactions: { count: 1, classes: ["conn-string"] },
      overrides: [],
    });
    expect(prepareOutbound(fields, new Set(["conn-string"] as const))).toEqual({
      kind: "clean",
      fields,
      redactions: { count: 0, classes: [] },
      overrides: [{ class: "conn-string", field: "statement", count: 1 }],
    });
  });

  it("leaves prose naming an omitted assignment before a lowercase stopword clean while still redacting direct assignments", () => {
    /** When prepareOutbound over-redacts a lowercase English preposition after whitespace, prose reports lose words and emit spurious redaction warnings; when it under-redacts direct assignments, secrets ship. Observed at the returned fields and redaction summary. */
    const prose = { body: "omitted DST_SEED= from the repro command", note: undefined };
    expect(prepareOutbound(prose)).toEqual({
      kind: "clean",
      fields: prose,
      redactions: { count: 0, classes: [] },
      overrides: [],
    });
    expect(prepareOutbound({ body: "DST_SEED=secretvalue and API_KEY=from" })).toEqual({
      kind: "clean",
      fields: { body: "DST_SEED=«redacted:assignment» and API_KEY=«redacted:assignment»" },
      redactions: { count: 2, classes: ["assignment"] },
      overrides: [],
    });
  });
});
