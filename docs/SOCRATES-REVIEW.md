# `eris socrates export-review`

Turns the org's Canon and a project's Load-Bearing Decisions into criteria a PR reviewer checks. No
model is involved: the same docs give the same text.

```bash
eris socrates export-review --project "<name>" --out REVIEW.md            # write the block into REVIEW.md
eris socrates export-review --project "<name>" --public --out REVIEW.md   # project-only scrubbed block for a public repo
eris socrates export-review --project "<name>"                            # print the block
eris socrates export-review --project "<name>" --output json              # criteria records
eris socrates export-review --project "<name>" --out REVIEW.md --check    # CI: exit 1 when REVIEW.md is stale
```

An entry is exported when it sits under any `##` section but `## Superseded` and `## Open conflicts`, and its `superseded-by:` is `-`. Its title, hash and
statement are exported; sources, scope and dates are not. A statement over 2000 characters is cut and
says so; a block over 100000 characters leaves the later entries out and says how many. When an
enrolled project has no Load-Bearing Decisions doc in Linear yet (HTTP 404 `socrates_doc_not_found`),
`export-review` warns (`socrates-doc-unavailable`) and exports Canon alone (or an empty
project-decisions block under `--public`) with `### Load-bearing decisions` set to `(none)`; a
missing Canon doc in private mode or any other refusal still exits `1` (`socrates-refused`) and
writes nothing.

Pass `--public` when exporting into a public repository. It scopes the export to the project's
Load-Bearing Decisions alone — org-wide Canon is neither fetched nor emitted (no `### Org Canon`
section or `Org Canon` criteria), so private org-wide architecture and internal product rules cannot
leak into a public repository. It also omits entry hashes and deterministically strips private
tracker links, internal hosts, secret-store paths, non-example emails, tracker/rule keys (keeping
standard prefixes such as `RFC`, `SHA`, `UTF`, `ISO`, `CVE`, `CWE`, `EIP`, `ERC`),
requirements/register labels and commit hashes, while keeping the rule prose intact. Pair `--public`
with `--check` in CI so the drift check compares against the project-only scrubbed block.

Only the lines between `<!-- socrates-review:begin -->` and `<!-- socrates-review:end -->` are
rewritten. A file without them gets the block appended. Unpaired or repeated markers are refused.

`--check` writes nothing. It compiles the block the same way and compares it with the one in the `--out`
file: exit 0 when they match, exit 1 with `socrates-export-drifted` when the block differs, the file has
no block or the file is missing. A CI step runs it to hold `REVIEW.md` to the living docs.

The exported text is your org's own. Read it before committing it to a repo that is more widely readable
than the docs are, and pass `--public` for public repositories.

## Linear review criteria: GraphQL or MCP?

A probe of Linear's public GraphQL endpoint: the schema has no review-criterion query or mutation.
`reviewCriterionCreate`, `reviewCriterionUpdate`, `saveReviewCriterion` and `reviewCriteria` each fail
validation, and schema introspection lists no such field. The probe was unauthenticated; no
`actor=app` token was tried, and the SDK's published `schema.graphql` has no match either. Linear's
hosted MCP server is the way in, through `save_review_criterion` and `list_review_criteria`.

So eris does not call Linear. To sync, an agent with the Linear MCP server:

1. runs the `--output json` form,
2. calls `list_review_criteria`, and
3. calls `save_review_criterion` for each record, passing the `id` of the criterion with the same
   `name` when there is one. A numbered criterion that the output no longer has (such as `Org Canon 3`)
   is disabled with `enabled: false`.

A criterion takes a name of up to 80 characters and instructions of up to 10000, and the records fit
both. A workspace holds a limited number of criteria (`list_review_criteria` reports `maxCriteria`).
