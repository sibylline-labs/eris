/**
 * _init-templates.ts — the text `eris gates init` scaffolds into a customer repo. Each
 * constant is the whole file: the verb writes it only where the file is absent, and a byte-identical
 * file reads `unchanged`, so an edit here changes what a fresh repo gets and nothing else.
 *
 * Customer-facing text: no tracker keys and no internal repo names.
 */

/** The check name the workflow's job reports and the ruleset requires. */
export const GATES_CHECK = "gates";

/**
 * `.claude/surfaces.yml`. `validateSurfacesYaml` refuses an empty registry ('surfaces: {}' fails "at least
 * one surface"), so the starter registers one placeholder whose path matches no file: it gates nothing
 * until it is replaced, and the file validates from the first commit.
 */
export const SURFACES_STARTER = `# Tier-1 surfaces: the paths whose changes the Gates check holds to a stricter bar
# (a posture check, and a human sign-off before a one-way merge).
#
# The entry below is a placeholder. Its path matches no file, so it gates nothing.
# Replace it with your own surfaces, for example:
#
#   auth:
#     description: Authentication and session handling
#     paths: ["src/auth/**"]
#     one_way_unlock: { merge: [adversarial-review] }  # a review gate needs a review-report@1 under a review_skills entry
#     ledger: ABC-1   # the issue that holds this surface's audit baseline
surfaces:
  example:
    description: Placeholder that matches no file; replace it with a real surface.
    paths: ["gates-placeholder-no-such-dir/**"]
`;

/**
 * `.github/workflows/gates.yml`: `GH_TOKEN` and `pull-requests: read` let the unlock leg list the open
 * pull requests a merge would carry; without them it needs a human. The checkout pin is the one in
 * this repo's own workflows (v4.4.0).
 */
export const GATES_WORKFLOW = `name: gates

on:
  pull_request:
    types: [opened, synchronize, reopened, edited, ready_for_review]

permissions:
  contents: read
  pull-requests: read

jobs:
  ${GATES_CHECK}:
    runs-on: ubuntu-latest
    env:
      GH_TOKEN: \${{ github.token }}
    steps:
      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0
        with:
          fetch-depth: 0
      - uses: sibylline-labs/gates-action@v1
        with:
          token: \${{ secrets.GATES_TOKEN }}
`;

/** The `POST repos/{owner}/{repo}/rulesets` body: gates required on the default branch (shape read off a live ruleset). */
export const RULESET_BODY = {
  name: GATES_CHECK,
  target: "branch",
  enforcement: "active",
  conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
  rules: [
    {
      type: "required_status_checks",
      parameters: { strict_required_status_checks_policy: false, required_status_checks: [{ context: GATES_CHECK }] },
    },
  ],
} as const;
