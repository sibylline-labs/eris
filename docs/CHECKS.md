# `eris checks`

See which checks your team runs, what they catch and what gets fixed. eris's own checks report
themselves; `eris checks report` does it for a check eris does not run, and `eris checks stats` reads
the result.

## What reports itself

`eris gate monotone` records its verdict once it has one. A verb that runs several checks records each
under its own name. A distribution's own checks can do the same
([For a distribution](#for-a-distribution)). `--help`, a usage error or a failed precondition is not a
verdict, so it records nothing.

One run holds:

| Field | Value |
|---|---|
| `tool` | the check's name, `eris-gate-monotone` |
| `verdict` | `pass` or `fail` |
| `source` | `ci` when `CI` is `true` or `1`; else `local-agent` when `OPENCODE_SESSION_ID`, `CLAUDECODE` or `ERIS_LOOP_SESSION` is set; else `local-human` |
| `repo` | `owner/name` from the `origin` remote, or `GITHUB_REPOSITORY` in GitHub Actions |
| `ref` | the branch. On a detached checkout: the pull request's branch in GitHub Actions, else the commit |
| `commit_sha` | `HEAD` |
| `duration_ms` | how long the check took |
| `finding_counts` | what made it fail, as slug and count, at most 64 slugs |
| `total_findings` | every finding, those without a slug included |

A message, a file path, a snippet or a diff is never sent.

## It never fails the check

The run is sent once, after the check has printed its result, and the whole exchange ends within 1.5
seconds. Whatever happens, the check keeps its own output and exit code. A run that was not recorded
prints one line on stderr:

```text
WARN not logged in — this check run won't show in your metrics (run 'eris login', or set ERIS_QUIET_NOTICES=1 to silence)
WARN this check run won't show in your metrics: the gateway gave no answer within 1.5s (set ERIS_QUIET_NOTICES=1 to silence)
```

`ERIS_QUIET_NOTICES=1` silences both. It hides no failure of the check itself, and it does not stop a
signed-in run from being recorded.

## Credentials

The first of these that is set:

1. `ERIS_CHECKS_TOKEN`: a service token that may only upload, for CI.
2. `ERIS_YAKS_TOKEN`.
3. The `eris login` of the org this directory acts as.

A token from the environment needs a gateway named for it, `ERIS_YAKS_URL`. Without one it is not sent.

## `eris checks report`

```bash
eris checks report --tool lint-boundaries --verdict fail --slug edge-key=2 --duration-ms 1200
```

| Flag | Meaning |
|---|---|
| `--tool <name>` | the check's name: lower case, digits, `-` or `.` (required) |
| `--verdict pass\|fail` | what it decided (required) |
| `--slug <slug>=<n>` | a kebab-case finding slug and its count; repeat for each. A bare slug counts once |
| `--duration-ms <n>` | how long it took; 0 when left out |

It exits 0 whether or not the run was recorded, so a CI step cannot fail on it. Invalid arguments exit
2 ([`checks-usage`](ERRORS.md#checks-usage)).

## `eris checks stats`

```bash
eris checks stats --repo acme/web --days 30 --source ci
```

```text
4 check runs (last 30 days, acme/web): 3 passed, 1 failed (75% pass)
1 catch: a failure fixed within a day

Source
      runs  passed  failed
  ci     4       3       1

Check
                      runs  passed  failed
  eris-gate-monotone     4       3       1

Top findings
                 findings  failed runs  catches
  surface-wider         1            1        1
```

`--days` is 1 to 90 (default 7); runs are kept 90 days. `--source local` covers people and agents. A
**catch** is a failing run followed within a day by a passing run of the same check on the same
repository and branch. `--output json` prints the summary as the service sends it.

It reads on the `eris login` bearer, never on `ERIS_CHECKS_TOKEN`. With no login, a refusal or no
answer, it prints nothing on stdout and exits 3.

## For a distribution

`withCheckRun` from `eris/sdk` wraps a verb's body. The body calls `note` once it has a verdict:

```ts
return withCheckRun(ctx, async (note) => {
  const errors = await lint();
  note({ tool: "acme-lint", verdict: errors.length === 0 ? "pass" : "fail", findings: errors.map((e) => ({ slug: e.slug })) });
  return errors.length === 0 ? 0 : 1;
});
```

List only what made the check fail. A warning listed there reads as caught as soon as the check passes.
