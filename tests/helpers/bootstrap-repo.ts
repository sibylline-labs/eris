/** Give `repo` every part `eris loop launch` and `eris tpm audit` look for, so neither has anything to say about its bootstrap. */

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function bootstrapRepo(repo: string): void {
  mkdirSync(join(repo, ".claude"), { recursive: true });
  writeFileSync(join(repo, "AGENTS.md"), "# Guide\n");
  writeFileSync(join(repo, "sgconfig.yml"), "ruleDirs: [rules]\n");
  writeFileSync(join(repo, ".oxlintrc.json"), "{}\n");
  writeFileSync(join(repo, ".claude", "surfaces.yml"), "surfaces: {}\n");
  writeFileSync(join(repo, "eris.yaml"), "ratchets: [size.json]\n");
}
