/** Startup alone: verbs that do no work, so what is left is the runtime, the plugin manifests and the router. No Blood port. */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

export async function setup(dir: string) {
  const HOME = join(dir, "home");
  mkdirSync(HOME, { recursive: true });
  const c = (name: string, argv: string[]) => ({ name, argv, env: { HOME }, cwd: HOME, bench: true });
  return { cases: [c("--version", ["--version"]), c("--help", ["--help"]), c("doctrine schema (loads Effect Schema and the gates contract)", ["doctrine", "schema"])], stop: async () => {} };
}
