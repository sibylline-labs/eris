/**
 * A sandbox for `socrates consult`: a signed-in HOME, a checkout, and a loopback gateway answering from prebuilt
 * strings. The first path segment of the gateway url picks the scenario, so every case runs against one server.
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SOCRATES_ROUTES } from "../../../plugins/socrates/socrates-contract.v1.verbs";

interface Case { name: string; argv: string[]; env: Record<string, string>; cwd: string; stdin?: string; bench?: boolean }
interface Reply { status: number; body: string }

const TOKEN = ["sib", "01HZX3K5Q8W2N4R6T8V0Y2B4D6", "AbCdEfGhIjKlMnOpQrStUvWxYz0123456789-_AbCdE"].join("_");
const PAT = ["ghp", "a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"].join("_");
const DOCS = ["one_pager", "lbd", "canon", "ka", "retro", "practices"];
const SETTINGS = "https://dash.example.com/socrates";

export function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = "gateway tenant session token retry queue worker bounded schema ledger policy replay cache region deploy rollback audit scope signal bearer contract verdict window budget threshold idempotent migration shard cursor webhook review operator customer ownership evidence default explicit refuse surface".split(" ");
const hex = (r: () => number) => Array.from({ length: 8 }, () => Math.floor(r() * 16).toString(16)).join("");
const words = (r: () => number, n: number) => Array.from({ length: n }, () => WORDS[Math.floor(r() * WORDS.length)]!).join(" ");
const sentence = (r: () => number, n: number) => { const w = words(r, n); return `${w[0]!.toUpperCase()}${w.slice(1)}.`; };

/** One entry the way Linear hands it back: starred bullets, angle-wrapped links, escaped brackets, chips for issue keys. */
function entry(r: () => number, id: string | null, style: number, statements: number, size: number): string {
  const title = words(r, 7);
  const handle = id === null ? title : [`\`${id}\` ${title}`, `${id}: ${title}`, `**${id} · ${title}**`, `**${id} · ${words(r, 3)}** \`code\` **${words(r, 2)}**`][style % 4]!;
  const n = Math.floor(r() * 900) + 10;
  const lines = [`* ${handle}`];
  for (let i = 0; i < statements; i++) lines.push(`  * ${sentence(r, size)}${i === 0 ? ` See <issue id="${hex(r)}">ABC-${n}</issue> and [the note](<https://example.com/n/${n}>) — “${words(r, 3)}”.` : ""}`);
  lines.push("  * scope: org", `  * sources: [review ${n}](<https://example.com/repo/pull/${n}>), [https://example.com/d/${n}](https://example.com/d/${n})`);
  lines.push(`  * 2026-NOV-${String(1 + (n % 28)).padStart(2, "0")} \\[cycle ${n % 90}\\]`, "  * superseded-by: -", `  * hash: ${hex(r)}`);
  if (n % 5 === 0) lines.push(`  * Resolved on ABC-${n + 1}: ${sentence(r, 12)}`);
  if (n % 7 === 0) lines.push(`  * folds: \`ACME-K${n}\`, with the amendments resolved on ABC-${n}`);
  return lines.join("\n");
}

const SECTIONS = ["Auth & Identity", "Rate Limits", "Data", "Delivery", "Interfaces", "Observability", "Money"];
function canon(): string {
  const r = rng(7);
  const out: string[] = ["# House Canon", "", "Decisions in force. Entries are append-only.", ""];
  let n = 0;
  for (const s of SECTIONS) {
    out.push(`## ${s}`, "");
    for (let i = 0; i < 19; i++) { n++; out.push(entry(r, n % 6 === 0 ? null : `ACME-P${n}`, n, 3, 27)); if (n % 9 === 0) out.push(""); }
    out.push("");
  }
  out.push("## Open conflicts", "");
  for (let i = 0; i < 3; i++) out.push(entry(r, `ACME-C${i + 1}`, i, 2, 20));
  out.push("", "## Superseded", "");
  for (let i = 0; i < 14; i++) out.push(entry(r, `ACME-X${i + 1}`, i, 3, 27));
  return `${out.join("\n")}\n`;
}
function smaller(kind: string): string {
  const r = rng(kind.length * 101 + kind.charCodeAt(0));
  if (kind === "one_pager") return ["## What", "", sentence(r, 60), "", "## Current state", "", ...Array.from({ length: 24 }, () => `${sentence(r, 45)}\n`), "## Top risks", "", ...Array.from({ length: 8 }, () => `* ${words(r, 12)}`), ""].join("\n");
  const count = { lbd: 24, ka: 14, retro: 16, practices: 18 }[kind]!;
  const letter = { lbd: "D", ka: "KA", retro: "R", practices: "T" }[kind]!;
  const body = Array.from({ length: count }, (_, i) => entry(r, i % 5 === 4 ? null : `PROJ-${letter}${i + 1}`, i, 2, 22)).join("\n");
  return kind === "retro" ? `${body}\n` : `## Current\n\n${body}\n\n## Superseded\n\n${entry(r, null, 0, 2, 12)}\n`;
}

const doc = (name: string, markdown: string, extra: object = {}) => ({ doc: name, title: `P — ${name}`, url: `https://docs.example.com/${name}`, markdown, fetched_at: "2026-11-04T12:00:00.000Z", contract_version: "1.0.0", ...extra });
const ok = (value: unknown): Reply => ({ status: 200, body: JSON.stringify(value) });
const raw = (status: number, body: string): Reply => ({ status, body });
const problem = (status: number, code: string, detail: string, extra: object = {}): Reply => ({ status, body: JSON.stringify({ type: `urn:hera:error:${code}`, title: code, status, detail, code, request_id: "req_1", ...extra }) });
const tiers = (...t: string[]) => ({ sources: t.map((tier) => ({ tier, ...(tier === "team" ? { team_key: "ENG" } : {}), title: `${tier} Canon`, url: `https://docs.example.com/${tier}-canon` })) });

/** Every shape the projection branches on, small enough to read. */
const SHAPES: Record<string, string> = {
  current: "## Current\n\n* REG-AUTH-1: mirrored roles\n  * Re-derive roles.\n  * hash: 057E6615\n* plain title\n  * One.\n    continued line\n  * superseded-by: none\n",
  empty: "## Current\n\n(no entries yet)\n",
  blank: "",
  spaces: "  \n\t\n",
  prose: "no newline at the end",
  controls: "a\u001b[31mred\u001b[0m\u009b\u0007 b\r\nc\rd\te\u007f\u0000\n",
  register: "# R\n\n| ID | Rule |\n|---|---|\n| `ABC-1` | First rule | x |\n| \\`ABC-ABC-2\\` |  second |\n| `ABC-3` | --- |\n| `abc-4` | no |\n|`ABC-5`|tail\n",
  anchors: "## Current\n\n<a id=\"x1\"></a>\n\n\n* `ACME-P1` anchored\n  * S.\n\n\n- `ACME-P2` tight\n<!-- note -->\n  * T.\n\n<a id=\"dangling\"></a>\ntext\n  * orphan\n",
  bold: "## Current\n\n* **ACME-K1 · whole title**\n  * a\n* **ACME-K2 - split** `x` **y**\n  * b\n* **ACME-K3: open\n  * c\n* **ACME-P3-1 odd**\n* ABC-9 (ask): t\n  * d\n* ABC-10 no colon\n  * e\n* `ACME-P7` \n",
  footer: "* before heading\n  * x\n\n## A\n\n* one\n  * y\n---\n* after footer\n\n##   B  \n\n+ two\n  + date: 2026-OCT-21\n  + 2026-OCT-21 [cycle 4]\n  + 2026-Oct-21\n",
  conflicts: "## open conflicts\n\n* c1\n  * pending\n\n## SUPERSEDED\n\n* s1\n  * gone\n",
  separators: "## Cur\u2028rent\n\n* a\u2028b\n  * scope: x\u2029y\n  * z\u00a0\n\u2028* starred\n\u2028\n## Current\n\u3000* wide\n  * q\n",
  unicode: "## ÉTÉ & Straße\n\n* ÅNGSTRÖM İ title 😀\n  * ДА é “x” \u2028 end\n  * hash: abcdef01\n",
  chips: "## Current\n\n* see <issue id=\"1\">ABC-1</issue> <project>P\n  * q</project> <documents>no</documents> <document x>D</issue>\n  * [https://a.b/c](https://a.b/c) [https://a.b/c](https://a.b/d) <https://a.b/ c> <http://x>\n  * \\[a\\] \\~b\\~ \\\\[c\n",
};

export async function setup(dir: string): Promise<{ cases: Case[]; stop(): Promise<void> }> {
  const replies = new Map<string, Reply>();
  const serve = (scenario: string, of: (d: string) => Reply) => { for (const d of DOCS) replies.set(`/${scenario}${SOCRATES_ROUTES.consult.path}|${d}`, of(d)); };
  const md: Record<string, string> = Object.fromEntries(DOCS.map((d) => [d, d === "canon" ? canon() : smaller(d)]));
  const good = (d: string) => ok(doc(d, md[d]!, d === "canon" ? tiers("team", "org") : {}));
  serve("std", good);
  serve("noteam", (d) => ok(doc(d, md[d]!, d === "canon" ? tiers("org") : {})));
  serve("noorg", (d) => ok(doc(d, md[d]!, d === "canon" ? { ...tiers("team"), contract_version: "1.1.0" } : {})));
  serve("nolegs", (d) => ok(doc(d, md[d]!, { sources: [] })));
  for (const [name, text] of Object.entries(SHAPES)) serve(`shape-${name}`, (d) => ok(doc(d, text)));
  serve("extra", (d) => ok({ request_id: "r", contract_version: "1.0.0", ok: true, markdown: "* a\n  * b\n", url: "https://e.example/x>y", data: { doc: d }, fetched_at: "2026-11-04T12:00:00+01:00", sources: [{ url: "https://e.example/s", title: "T/\"q\"\\", tier: "org", more: 1 }], title: "Extra \u0001\u001f\u007f\b\f", doc: d }));
  const refusals: Record<string, Reply> = {
    p401: problem(401, "unauthorized", "bad token"),
    p402: problem(402, "entitlement_lapsed", "not entitled", { _links: { subscribe: { href: "https://example.com/subscribe" }, settings: { href: SETTINGS } } }),
    p403: problem(403, "forbidden", "no\u001b[31m access\nhere"),
    p404: problem(404, "not_found", "A project is required; enrolled projects: A, B"),
    p409: problem(409, "conflict", "This org has not chosen a Canon doc", { _links: { settings: { href: SETTINGS, title: "settings" } } }),
    p409bare: problem(409, "conflict", "Conflict"),
    p429: problem(429, "rate_limited", "slow down", { retry_after: 1.5 }),
    p500: problem(500, "internal", "boom"),
    ambiguous: problem(409, "linear_ref_ambiguous", "two", { kind: "project", candidates: [{ id: "1", name: "A" }, { id: "2", name: "B" }] }),
    badlink: problem(409, "conflict", "Conflict", { _links: { settings: { href: "javascript:x" } } }),
    badtype: raw(404, JSON.stringify({ type: "about:blank", title: "t", status: 404, detail: "d", code: "c" })),
    lowstatus: raw(400, JSON.stringify({ type: "urn:hera:error:x", title: "t", status: 200, detail: "d", code: "c" })),
    html: raw(502, "<html>502 Bad Gateway</html>"),
    html404: raw(404, "not here"),
    nobody: raw(200, ""),
    array: raw(200, "[]"),
    shapeless: ok({ doc: "canon" }),
  };
  for (const [name, reply] of Object.entries(refusals)) serve(name, () => reply);
  const broken: Record<string, object> = { "bad-version": { contract_version: "2.0.0" }, "bad-date": { fetched_at: "yesterday" }, "bad-url": { url: "ftp://x" }, "bad-title": { title: "   " }, "long-title": { title: "x".repeat(501) }, "bad-tier": { sources: [{ tier: "house", title: "t", url: "https://a" }] }, "null-sources": { sources: null }, "bad-md": { markdown: 4 }, "other-kind": { doc: "prd" } };
  for (const [name, patch] of Object.entries(broken)) serve(name, (d) => ok(doc(d, "x\n", patch)));
  serve("receipt500", (d) => raw(500, good(d).body));
  serve("wrongdoc", () => good("canon"));
  serve("gaps", (d) => (d === "canon" ? refusals.p409! : d === "ka" || d === "retro" || d === "practices" ? problem(404, "not_found", "The org has no such doc in Linear yet") : good(d)));
  serve("gaps2", (d) => (d === "canon" ? refusals.p409bare! : d === "ka" ? problem(404, "gone", "moved\taway") : d === "retro" ? problem(404, "not_found", "x", { _links: { settings: { href: SETTINGS } } }) : good(d)));
  serve("lapse", (d) => (d === "lbd" ? refusals.p402! : good(d)));

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      const url = new URL(req.url);
      const hit = req.method === "GET" && req.headers.get("authorization") === `Bearer ${TOKEN}` ? replies.get(`${url.pathname}|${url.searchParams.get("doc")}`) : undefined;
      if (hit === undefined) return new Response("no such fixture", { status: 418 });
      return new Response(hit.body, { status: hit.status, headers: { "content-type": hit.status < 400 ? "application/json" : "application/problem+json" } });
    },
  });
  const origin = `http://127.0.0.1:${server.port}`;

  const home = (name: string, file: string | null, mode = 0o600): string => {
    const h = join(dir, name);
    mkdirSync(join(h, ".eris"), { recursive: true });
    if (file !== null) { writeFileSync(join(h, ".eris/yaks.json"), file, { mode }); chmodSync(join(h, ".eris/yaks.json"), mode); }
    return h;
  };
  const signedIn = home("home", JSON.stringify({ url: `${origin}/std`, token: TOKEN }, null, 2));
  const cwd = join(dir, "repo/src");
  mkdirSync(cwd, { recursive: true });
  mkdirSync(join(dir, "repo/.git"));

  const cases: Case[] = [];
  const add = (name: string, args: string[], scenario?: string, env: Record<string, string> = {}, extra: Partial<Case> = {}) =>
    cases.push({ name, argv: ["socrates", "consult", ...args], env: { HOME: signedIn, ...(scenario === undefined ? {} : { ERIS_YAKS_URL: `${origin}/${scenario}` }), ...env }, cwd, ...extra });

  add("canon", ["--canon"], undefined, {}, { bench: true });
  add("brief", ["--brief", "--project", "X"], undefined, {}, { bench: true });
  add("bare", []);
  add("practices", ["--practices", "--project", "Platform Core/é*&=+~"]);
  add("canon project", ["--canon", "--project=P"]);
  add("canon team", ["--canon", "--team", "ENG"]);
  add("canon org", ["--canon", "--org-canon"]);
  for (const view of ["--index", "--raw"]) { add(`canon ${view}`, ["--canon", view]); add(`brief ${view}`, ["--brief", "--project", "X", view]); }
  const hashOf = /hash: ([0-9a-f]{8})/.exec(md.canon!)![1]!;
  const fold = /folds: `([^`]+)`/.exec(md.canon!)![1]!;
  const filters: [string, string[]][] = [
    ["get id", ["--get", "acme-p2"]], ["get hash", ["--get", hashOf.toUpperCase()]], ["get fold", ["--get", fold]], ["get several", ["--get", " ACME-P1 , acme-c2", "--get=NOPE-1", "--get", "gone\u0007"]],
    ["get raw", ["--get", "ACME-P3", "--raw"]], ["get index", ["--get", "ACME-P3,ACME-P4", "--index"]], ["query", ["--query", "Retry  QUEUE"]], ["query miss", ["--query", "unmatchedterm"]],
    ["section", ["--section", "rate"]], ["sections", ["--section", "MONEY, data", "--section", "conflicts"]], ["all filters", ["--section", "auth", "--query", "tenant", "--get", "ACME-P1,ACME-P2,ACME-P3"]],
  ];
  for (const [name, args] of filters) {
    add(`canon ${name}`, ["--canon", ...args]);
    add(`brief ${name}`, ["--project", "X", ...args]);
    add(`json ${name}`, ["--project", "X", "--output", "json", ...args]);
  }
  add("brief query prose", ["--query", "current state"]);
  add("json canon", ["--canon", "--output", "json"]);
  add("json brief", ["--brief", "--project", "X", "--json"]);
  add("json index", ["--brief", "--project", "X", "--index", "--output=json"]);
  add("json raw", ["--canon", "--raw", "--json"]);
  for (const name of Object.keys(SHAPES)) {
    add(`shape ${name}`, ["--canon"], `shape-${name}`);
    add(`shape ${name} index`, ["--canon", "--index"], `shape-${name}`);
    add(`shape ${name} json`, ["--canon", "--json"], `shape-${name}`);
    add(`shape ${name} json raw query`, ["--canon", "--json", "--raw", "--query", "a"], `shape-${name}`);
  }
  add("query unicode", ["--canon", "--query", "ångström İ да É"], "shape-unicode");
  add("section unicode", ["--canon", "--section", "été,STRASSE"], "shape-unicode");
  add("extra keys", ["--brief"], "extra");
  add("extra keys json", ["--canon", "--json"], "extra");
  add("extra keys json index", ["--canon", "--json", "--index"], "extra");
  for (const s of ["noteam", "noorg", "nolegs"]) { add(`legs ${s}`, ["--canon", "--project", "P"], s); add(`legs ${s} team`, ["--canon", "--team", "ENG"], s); add(`legs ${s} json`, ["--canon", "--team", "ENG", "--json"], s); }
  add("legs brief", ["--project", "P", "--index"], "noteam");
  for (const name of [...Object.keys(refusals), ...Object.keys(broken), "receipt500", "wrongdoc"]) {
    add(`refused ${name}`, ["--practices"], name);
    add(`refused ${name} json`, ["--canon", "--json"], name);
    add(`refused ${name} brief`, ["--brief", "--project", "X"], name);
  }
  for (const s of ["gaps", "gaps2", "lapse"]) { add(`${s}`, ["--brief", "--project", "X"], s); add(`${s} json`, ["--project", "X", "--json"], s); add(`${s} json view`, ["--project", "X", "--json", "--index"], s); }

  const signedOut = home("signed-out", null);
  add("no login", ["--canon"], undefined, { HOME: signedOut });
  add("no login json", ["--canon", "--json"], undefined, { HOME: signedOut });
  add("no login, empty file", ["--canon"], undefined, { HOME: home("empty", "{}") });
  add("malformed login", ["--canon"], undefined, { HOME: home("malformed", "{nope") });
  add("array login", ["--canon"], undefined, { HOME: home("array", "[]") });
  add("permissive login", ["--canon", "--json"], undefined, { HOME: home("permissive", JSON.stringify({ token: TOKEN }), 0o644) });
  add("env token", ["--practices"], "std", { HOME: signedOut, ERIS_YAKS_TOKEN: TOKEN });
  add("env token, no url", ["--practices"], undefined, { HOME: signedOut, ERIS_YAKS_TOKEN: TOKEN });
  add("cleartext url", ["--canon"], undefined, { ERIS_YAKS_URL: "http://example.invalid" });
  add("trailing slashes", ["--practices"], "std//");

  const bad: [string, string[]][] = [
    ["two selectors", ["--canon", "--practices"]], ["index and raw", ["--index", "--raw"]], ["empty ref", ["--get", "a,,b"]], ["blank section", ["--section", " "]], ["blank query", ["--query", "   "]],
    ["team and project", ["--canon", "--team", "E", "--project", "P"]], ["org canon and project", ["--canon", "--org-canon", "--project", "P"]], ["org canon and team", ["--canon", "--org-canon", "--team", "P"]],
    ["team without canon", ["--team", "E"]], ["org canon without canon", ["--practices", "--org-canon"]], ["long project", ["--practices", "--project", "x".repeat(256)]], ["blank project", ["--practices", "--project", "  "]],
    ["long team", ["--canon", "--team", "x".repeat(201)]], ["unknown flag", ["--nope"]], ["unknown flag, odd", ["--Nope9=secret"]], ["missing value", ["--project"]], ["flag as value", ["--project", "--canon"]], ["empty value", ["--project="]],
    ["repeated", ["--project", "a", "--project", "b"]], ["operand", ["canon"]], ["long operand", ["--project", "My", "Project2"]], ["after terminator", ["--canon", "--", "--raw"]], ["boolean with value", ["--canon=1"]],
    ["bad output", ["--output", "xml"]], ["output conflict", ["--json", "--output", "text"]], ["help", ["--help"]], ["help wins", ["--nope", "-h"]],
    ["secret project", ["--practices", "--project", PAT]], ["secret query", ["--query", `find ${PAT}`]], ["secret ref", ["--get", PAT, "--section", PAT]], ["secret team", ["--canon", "--team", PAT]],
  ];
  for (const [name, args] of bad) { add(`args ${name}`, args); if (!name.startsWith("help")) add(`args ${name} json`, ["--json", ...args]); }
  cases.push({ name: "global flag first", argv: ["--output", "json", "socrates", "consult", "--practices"], env: { HOME: signedIn }, cwd });
  return { cases, stop: async () => { await server.stop(true); } };
}
