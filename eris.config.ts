/**
 * How `eris` and the agent harness run this repo. `eris` reads it as text, so every value is a
 * literal. Architecture is in `pragma.ts`.
 */
export default {
  service: "eris",
  repo: {
    github: "eris",
    // Repo conventions the agent harness reads before its generic rules fire.
    conventions: {
      commit_subject_key: "none",
      test_intent_comment: "when-docblock",
    },
  },

  // Source the pragma graph reads: the bus daemon declares the event types it consumes, and each
  // gateway client declares the door it calls.
  discover: { language: "typescript", paths: ["src", "plugins", "packages"] },

  // Single verification authority: .github/workflows/ci.yml, `bun run ci`, and
  // `eris baseline record|diff` all run gates through scripts/ci.ts.
  ci: {
    local: {
      command: "bun scripts/ci.ts",
      gates: {
        bun: { run: "bun scripts/ci.ts --only bun", failures: "^\\(fail\\) (.+?)(?: \\[[\\d.]+m?s\\])?$" },
        "binary-oracle": { run: "bun scripts/ci.ts --only binary-oracle", failures: "^\\(fail\\) (.+?)(?: \\[[\\d.]+m?s\\])?$" },
        "ast-grep": { run: "bun scripts/ci.ts --only ast-grep", failures: "^\\s*error\\[([^\\]]+)\\]" },
        shellcheck: { run: "bun scripts/ci.ts --only shellcheck", failures: "^In (\\S+) line \\d+:\\n(?:.*\\n)*?.*\\^-+ (SC\\d+)" },
        scrub: { run: "bun scripts/ci.ts --only scrub", failures: "^scrub-check: (.+)$" },
        "npm-pack": { run: "bun scripts/ci.ts --only npm-pack", failures: "^::error title=([^:]+)::" },
        gates: { run: "bun scripts/ci.ts --only gates", failures: "^\\(fail\\) (.+?)(?: \\[[\\d.]+m?s\\])?$" },
        pragma: { run: "bun scripts/ci.ts --only pragma" },
      },
    },
  },

  // Shrink-only baselines: `eris gate monotone` reports a raised value as `wider` and exits 3 unless
  // a human granted it (docs/GATE.md#ratchets).
  ratchets: ["tests/fixtures/ratchet-baseline.json"],
};
