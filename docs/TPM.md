# `eris tpm audit`

A read-only hygiene audit of TPM work: Linear initiatives and projects (lifecycle, priority,
pulses), their Socrates loop (enrolment, candidate capture, review Epics), the review setup of the
repositories that serve them, and the execution signals in their issues (starved preventive
controls, stale work, stranded pull requests, idle Workbench sessions). It writes nothing anywhere:
no Linear comment, no gate receipt, no git or GitHub change.

```
eris tpm audit [--initiative <ref> | --project <ref> | --repo <path> | --snapshot <file>]
               [--review-criteria <file>] [--closing-project <ref>]... [--exclude-project <ref>]... [--skip-review-files]
               [--strict] [--output json]
```

| Scope | What is read |
|---|---|
| `--initiative <ref>` | the initiative (UUID, slug or a short key such as `I-28`), every sub-initiative under it, their projects, and the issues of each project still open; Socrates enrolment and review Epics; the local repos |
| `--project <ref>` | one project (UUID, Linear URL or slug, or exact name; not its short `P-` key) and its issues; Socrates; the local repos |
| `--repo <path>` | one local checkout. With no scope flag, the enclosing checkout, or the repositories directly under the current folder |
| `--snapshot <file>` | a saved `tpm-audit/v1` snapshot, audited offline at its own `taken_at` |

`--initiative` and `--project` read through the gateway on your `eris login`. Signed out, a repo
audit still runs every local check and lists `linear` and `socrates` under `skipped_legs`.

## Findings

Each finding carries an `id`, a `family`, a `bucket`, the `ref` it is about, its evidence and the
fix. The bucket says who acts: `tpm-apply` (the TPM fixes it), `operator-harmonize` (a harmonize
nudge) or `operator-decision` (the operator decides).

| Family | Checks |
|---|---|
| container | `container-complete-unclosed`, `container-status-work-mismatch`, `container-no-priority`, `container-missing-metadata` |
| pulse | `pulse-missing`, `pulse-stale`, `pulse-missing-after-transition` |
| socrates | `socrates-not-enrolled`, `socrates-capture-missing`, `socrates-capture-silent`, `socrates-capture-suspect`, `socrates-capture-overfiled`, `socrates-prd-unregistered`, `socrates-harmonize-owed`, `socrates-epic-ready-to-resolve`, `socrates-candidates-stuck`, `socrates-graduation-pending` |
| review | `review-gitattributes-missing`, `review-md-missing`, `review-md-drifted`, `review-criteria-gap`, `review-policy-visibility-mismatch`, `repo-bootstrap-incomplete` |
| execution | `parent-has-estimate`, `epic-straggler-held`, `stale-wip`, `stale-pr`, `stale-session`, `triage-inbox-nonzero`, `starvation-blocker-cleared`, `starvation-tail-idle`, `starvation-deferral-untriggered`, `starvation-deferral-expired`, `starvation-close-guard`, `starvation-triage-unabsorbed`, `starvation-priority-floor` |

`triage-inbox-nonzero` (C20) flags every open issue still in a Triage state in the audited scope,
with its age, labels and priority. Triage is an inbox: move each issue out to Todo, Backlog,
Deprioritised, Duplicate or Canceled with a one-line comment. A scope with no Triage issues
raises nothing.

`repo-bootstrap-incomplete` names each part of the [repo bootstrap](LOOP.md#repo-bootstrap) a local
repo lacks, whatever its review mechanism. `eris loop launch` warns on the same list.

`socrates-not-enrolled` skips Completed and Canceled projects even when they have recently completed
shipping issues inside `capture_days` (started projects, Planned projects with started or done work,
and non-terminal projects with recent shipped work still fire).

`socrates-capture-overfiled` flags a review Epic holding more than two Load-Bearing Decision cards
whose `Source` line names the same pull request: check the PRD is registered and re-read the capture
brief. `socrates-prd-unregistered` flags an enrolled project with an Approved PRD and no issue titled
`PRD authored: …`; file it once with `eris socrates submit --kind prd`. A snapshot carries Approved
PRDs in `socrates.approved_prds`; without that field the check stays silent. `socrates-capture-suspect`
does not fire when the `nothing to capture` comment cites a PRD id, since naming the PRD as owner is
the normal result for a PR that implements a locked PRD. `socrates-epic-ready-to-resolve` stays quiet
(and `socrates-harmonize-owed` fires in `operator-harmonize` instead) when a completed child of an
empty review Epic has an unanswered `**Socrates** · carried over, not applied` comment as its latest
comment.

A reference a check could not follow (a blocker or revisit key outside the scope) is listed under
`unresolved`, never counted as a finding. `--exclude-project <ref>` (repeatable; a project id or exact name, case-insensitive) leaves out a lane another TPM owns:
the project, its issues, its review Epics and its enrolment are removed before any check runs, so no
finding about them is raised. A ref that matches nothing in the scope is listed under `unresolved`.
`--skip-review-files` leaves out `review-gitattributes-missing`, `review-md-missing` and
`review-md-drifted`, the review findings whose fix is an edit to a git file. `--closing-project` names a project about to be marked
Completed, so Triage and deferred controls inside it are flagged before they are stranded.

Thresholds come from the active doctrine posture's `policy.tpm` block (`pulse_days`,
`harmonize_days`, `harmonize_min_children`, `stale_wip_days`, `capture_days`, `exempt_labels`;
docs/DOCTRINE.md; its `child_stall_minutes` is read by `eris acp tpm`, not the audit), from the org's pulled doctrine when signed in, else `./doctrine.md`. The org's is the
policy that governs this checkout; with `--project`, the project's once its id is read (team overrides do
not apply to a project). A policy the build cannot read or resolve stops the audit; `./doctrine.md` never
stands in for it. The review
mechanism each repo is held to is the one that doctrine's `policy.review` routes a routine change to.

## Review Criteria

Workspace Review Criteria are not in Linear's GraphQL API, so they come in as a file: save what
Linear MCP `list_review_criteria` returns and pass `--review-criteria <file>`. A JSON array, or an
object with a `criteria` list, each item with a `name`, an `enabled` (or `isEnabled` / `disabled`)
flag and the `repos` it covers. Without the file, a private repo under `linear-review` or `both`
lists `review-criteria` under `skipped_legs`.

## Exit

| Exit | Meaning |
|---|---|
| 0 | no findings |
| 1 | findings |
| 2 | unreadable input (`tpm-audit-bad-input`), a ceiling reached (`tpm-audit-truncated`), or a skipped leg under `--strict` |
| 3 | the scope's own read failed (`tpm-audit-leg-failed`, `eris-login-required`) |

An optional leg that is not read (Socrates, gh, Review Criteria, or Linear on a signed-out repo
audit) is listed in `skipped_legs` with one `WARN` line on stderr; `--strict` makes that exit 2.
A scope is never partly audited: past a page ceiling the audit stops with `tpm-audit-truncated`.

`--output json` prints the report: `{version, taken_at, scope, findings, unresolved?, skipped_legs,
strict, exit}` (`plugins/tpm/contract.ts`).
