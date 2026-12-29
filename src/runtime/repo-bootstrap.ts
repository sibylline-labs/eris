/**
 * repo-bootstrap.ts — which parts of the guardrail set an agent loop relies on a checkout lacks: an
 * agent guide, structural lint (ast-grep), a lint config, the surface registry and a ratchet. A repo
 * with none of them gives a feature loop nothing to be checked against.
 *
 * Invariants:
 *  - files are read at `root` alone, the repo's own root: nothing above or below it stands in;
 *  - a part counts as present only when it was read as present: an `eris.yaml` that cannot be read
 *    or parsed declares no ratchet;
 *  - presence is all that is judged: what a config turns on (type-aware rules, say) is not read.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import * as Effect from "effect/Effect";
import { fn } from "@sibylline-labs/hera/cli";
import { MANIFEST_FILES, parseManifestText } from "./eris-config";

const LINT_CONFIG = /^(\.oxlintrc\.jsonc?|oxlint\.config\.[cm]?[jt]s|eslint\.config\.[cm]?[jt]s|\.eslintrc(\.(json|ya?ml|[cm]?js))?|biome\.jsonc?|\.?ruff\.toml|\.golangci\.(ya?ml|toml|json)|\.?clippy\.toml)$/;

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

const read = (path: string): string => {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
};

function hasLintConfig(root: string): boolean {
  try {
    if (readdirSync(root).some((name) => LINT_CONFIG.test(name) && isFile(join(root, name)))) return true;
  } catch {
    return false;
  }
  return /^\[tool\.ruff[\].]/m.test(read(join(root, "pyproject.toml")));
}

function declaresRatchet(root: string): boolean {
  const name = MANIFEST_FILES.find((file) => isFile(join(root, file)));
  if (name === undefined) return false;
  let doc: unknown;
  try {
    doc = parseManifestText(name, read(join(root, name)));
  } catch {
    return false;
  }
  const list = typeof doc === "object" && doc !== null && !Array.isArray(doc) ? (doc as Record<string, unknown>).ratchets : undefined;
  return Array.isArray(list) && list.length > 0;
}

/** The missing parts of the repo at `root`, each named with the file that supplies it, in a fixed order; empty when none is missing. */
export const missingBootstrap = fn("Repo.missingBootstrap")(function* (root: string) {
  return yield* Effect.sync((): string[] => {
    const any = (...names: string[]): boolean => names.some((n) => isFile(join(root, n)));
    const parts: ReadonlyArray<readonly [string, boolean]> = [
      ["an agent guide (CLAUDE.md or AGENTS.md)", any("CLAUDE.md", "AGENTS.md")],
      ["an ast-grep config (sgconfig.yml)", any("sgconfig.yml", "sgconfig.yaml")],
      ["a lint config (such as .oxlintrc.json)", hasLintConfig(root)],
      ["a surface registry (.claude/surfaces.yml)", any(".claude/surfaces.yml")],
      ["a ratchet (ratchets in eris.config.ts or eris.yaml)", declaresRatchet(root)],
    ];
    return parts.filter(([, present]) => !present).map(([name]) => name);
  });
});
