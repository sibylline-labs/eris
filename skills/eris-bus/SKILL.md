---
name: eris-bus
description: Arm, filter, re-arm, drain and troubleshoot the `eris bus` event client so coding-agent sessions wake only on actionable tracker, PR, alert and Executor events instead of event noise. Use whenever a session needs to subscribe to `eris bus`, re-arm or quiet a noisy bus, drain unacked events, drop finished watches, inspect `eris bus status`, replace a stale `eris bus run` daemon, or send channel messages between sessions.
---

# Arm and quiet `eris bus`

Every subscribed event wakes this session for a full turn. Subscribe narrowly, filter at the
daemon, unwatch finished subjects immediately, and ack what you handled. Run `eris bus <verb> --help`
for full flag details.

## 1. Arm quietly (narrow subjects + daemon filters)

Subscribe only to the issues, PRs, alerts or Executor streams that must wake this session.
When background loops already report back to one coordinator issue or send channel hand-backs,
subscribe to that coordinator issue only — never every child issue.

```sh
eris bus subscribe --from-now --preset tpm linear:issue:ABC-1
eris bus subscribe --from-now 'executor:event:my-app.job.done'
```

- Always pass `--from-now` when you have already read the current state so stored backlog does not replay.
- Coordinator and orchestrator sessions always pass `--preset tpm` (drops routine gate receipts,
  doctrine notices, claim notices, check suites, workflow runs and Linear updates that only changed the
  assignee, cycle, delegate or labels, while keeping FAIL/BLOCKING verdicts and any update that also changed
  another field such as `state`).
- CI runs arrive as `ci.run` events (subject `ci:run:<id>`, also on the run's `gh:pr:` and `linear:issue:`
  subjects; a branch push is `gh.push`). `--preset tpm` drops `queued`/`running` progress always, wakes on
  `failed` (its `failed_gate` and link are in the event), and wakes on `passed`/`cancelled` only a session
  that subscribed to a `gh:pr:` or `ci:run:` subject itself: `eris bus subscribe --from-now --preset tpm
  gh:pr:<owner/repo>#<n>` to hear a PR's green run, `ci:run:*` for every run.
- Add `--exclude <field=v,...>` (for example `--exclude changed=description`) to drop any other noisy field at the daemon.
- Exclude a noisy item under a broader subject with `'!linear:issue:ABC-2'`.
- For read-only inspection without subscribing or spending wake turns, use `eris bus pull linear:issue:ABC-1 --since 15m`.

## 2. Re-arm a noisy session (clean reset)

When a session is getting flooded by stale watches or backlog, drop everything, drain pending
events, and re-subscribe only the live set:

```sh
eris bus unwatch --all
eris bus ack --all
eris bus subscribe --from-now --preset tpm linear:issue:ABC-1
```

If your host runs an optional bus-filter sidecar (such as `/bus-filter`), cycle it off and back on
after draining so any stale queued batches are cleared.

## 3. Ongoing hygiene

- Unwatch closed issues and merged PRs straight away so you stay under the 32-term limit:
  `eris bus unwatch linear:issue:ABC-1`
- Acknowledge handled events with bare numeric IDs (strip the `#`):
  `eris bus ack 42 43`
- Check what is still queued without starting a new turn loop:
  `eris bus pending`

## 4. Daemon health and session channels

- Inspect the running daemon, hub state, session patterns and channel push reachability (`pid`, `push_live`, `unshown_wakes` under `--output json`):
  `eris bus status`
- Replace a stale daemon after upgrading `eris` without losing events (make-before-break):
  `eris bus run --replace --detach`
- Join the org channel, inspect live peers, send targeted wakes or post passive failure context:
  `eris bus register --agent coordinator --lane main` · `eris bus roster` · `eris bus send --to session:<id> --kind notice "ready"` · `eris bus duck --repo owner/repo --title "shared failure" "details"`

## 5. Install globally (`-g`)

Install globally so every project session loads this skill (without `-g`, the skills CLI writes
`.agents/`, `.claude/skills/` and `skills-lock.json` into the current repo's working tree):

```sh
eris skills install eris-bus
npx skills add sibylline-labs/eris -g --skill eris-bus
```

Reference: `eris bus --help` · https://github.com/sibylline-labs/eris
