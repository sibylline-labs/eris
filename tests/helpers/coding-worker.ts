/**
 * coding-worker.ts — a stand-in for `linear-local-coding-worker`'s CLI, for tests of `eris workbench`.
 * It keeps its settings in `$HOME/.linear/local-coding-worker/config.json` and follows the real CLI's
 * observed rules (729.1): `settings set` writes only with `--confirmed`; a custom agent is
 * `{backend: "acp", executable}` with optional `args` and `allowUntrustedRefs`, set whole; `settings get`
 * hides `args`; `agents status` reports each custom agent as signed in when its executable exists.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const config = join(process.env.HOME!, ".linear", "local-coding-worker", "config.json");
const read = (): Record<string, any> => (existsSync(config) ? JSON.parse(readFileSync(config, "utf8")) : {});
const save = (c: Record<string, unknown>) => (mkdirSync(dirname(config), { recursive: true }), writeFileSync(config, `${JSON.stringify(c, null, 2)}\n`));
const print = (o: unknown) => process.stdout.write(`${JSON.stringify({ configPath: config, ...(o as object) })}\n`);
const argv = process.argv.slice(2);
const confirmed = argv.includes("--confirmed");
const [cmd, sub, pointer, value] = argv.filter((a) => a !== "--confirmed");
const parts = (p: string) => p.split("/").slice(1);
const ALLOWED = new Set(["backend", "executable", "args", "allowUntrustedRefs"]);

if (cmd === "status") print({ schemaVersion: 1, buildId: "fake-1", running: true });
else if (cmd === "agents" && sub === "status") {
  const targets = read().targets ?? {};
  print({ agents: Object.fromEntries(Object.entries<any>(targets).map(([k, t]) => [k, existsSync(t.executable ?? "") ? { backend: "acp", enabled: true, signedIn: true } : { backend: "acp", enabled: true, error: "ACP process could not start" }])) });
} else if (cmd === "settings" && sub === "get") {
  let v: any = read();
  for (const k of parts(pointer ?? "")) v = v?.[k];
  print(v === undefined ? { pointer, found: false } : { pointer, found: true, value: JSON.parse(JSON.stringify(v, (k, x) => (k === "args" || k === "env" ? undefined : x))) });
} else if (cmd === "settings" && (sub === "set" || sub === "unset")) {
  const keys = parts(pointer!);
  const c = read();
  if (sub === "set") {
    const v = JSON.parse(value!);
    if (keys[0] === "targets" && keys.length !== 2) (print({ saved: false, error: `This setting can only be changed by editing ${config}` }), process.exit(1));
    if (keys[0] === "targets" && Object.keys(v).some((k) => !ALLOWED.has(k))) (print({ saved: false, error: "A custom agent must be { backend, executable } with optional args and allowUntrustedRefs" }), process.exit(1));
    if (!confirmed) (print({ saved: false, requiresConfirmation: { message: "Let local agents run it?" } }), process.exit(0));
    let at: any = c;
    for (const k of keys.slice(0, -1)) at = at[k] ??= {};
    at[keys.at(-1)!] = v;
  } else {
    let at: any = c;
    for (const k of keys.slice(0, -1)) at = at?.[k];
    if (at !== undefined) delete at[keys.at(-1)!];
  }
  save(c);
  print({ saved: true });
} else (process.stderr.write(`{"level":50,"msg":"unknown command"}\n`), process.exit(1));
