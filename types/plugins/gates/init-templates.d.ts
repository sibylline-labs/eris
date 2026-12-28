/**
 * _init-templates.ts — the text `eris gates init` scaffolds into a customer repo. Each
 * constant is the whole file: the verb writes it only where the file is absent, and a byte-identical
 * file reads `unchanged`, so an edit here changes what a fresh repo gets and nothing else.
 *
 * Customer-facing text: no tracker keys and no internal repo names.
 */
/** The check name the workflow's job reports and the ruleset requires. */
export declare const GATES_CHECK = "gates";
/**
 * `.claude/surfaces.yml`. `validateSurfacesYaml` refuses an empty registry ('surfaces: {}' fails "at least
 * one surface"), so the starter registers one placeholder whose path matches no file: it gates nothing
 * until it is replaced, and the file validates from the first commit.
 */
export declare const SURFACES_STARTER = "# Tier-1 surfaces: the paths whose changes the Gates check holds to a stricter bar\n# (a posture check, and a human sign-off before a one-way merge).\n#\n# The entry below is a placeholder. Its path matches no file, so it gates nothing.\n# Replace it with your own surfaces, for example:\n#\n#   auth:\n#     description: Authentication and session handling\n#     paths: [\"src/auth/**\"]\n#     one_way_unlock: { merge: [adversarial-review] }  # a review gate needs a review-report@1 under a review_skills entry\n#     ledger: ABC-1   # the issue that holds this surface's audit baseline\nsurfaces:\n  example:\n    description: Placeholder that matches no file; replace it with a real surface.\n    paths: [\"gates-placeholder-no-such-dir/**\"]\n";
/**
 * `.github/workflows/gates.yml`: `GH_TOKEN` and `pull-requests: read` let the unlock leg list the open
 * pull requests a merge would carry; without them it needs a human. The checkout pin is the one in
 * this repo's own workflows (v4.4.0).
 */
export declare const GATES_WORKFLOW = "name: gates\n\non:\n  pull_request:\n    types: [opened, synchronize, reopened, edited, ready_for_review]\n\npermissions:\n  contents: read\n  pull-requests: read\n\njobs:\n  gates:\n    runs-on: ubuntu-latest\n    env:\n      GH_TOKEN: ${{ github.token }}\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4.4.0\n        with:\n          fetch-depth: 0\n      - uses: sibylline-labs/gates-action@v1\n        with:\n          token: ${{ secrets.GATES_TOKEN }}\n";
/** The `POST repos/{owner}/{repo}/rulesets` body: gates required on the default branch (shape read off a live ruleset). */
export declare const RULESET_BODY: {
    readonly name: "gates";
    readonly target: "branch";
    readonly enforcement: "active";
    readonly conditions: {
        readonly ref_name: {
            readonly include: readonly ["~DEFAULT_BRANCH"];
            readonly exclude: readonly [];
        };
    };
    readonly rules: readonly [{
        readonly type: "required_status_checks";
        readonly parameters: {
            readonly strict_required_status_checks_policy: false;
            readonly required_status_checks: readonly [{
                readonly context: "gates";
            }];
        };
    }];
};
