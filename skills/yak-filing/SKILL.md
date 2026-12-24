---
name: yak-filing
description: File a yak when your own tooling fights back mid-task, or when you wish it were better. Use when a command errors, a hook blocks something legal, a doc or skill names a flag or file that doesn't exist, a tool fails silently, or you hand-rolled over several turns what a tool could do. Files a deduplicated `[Yak]` issue in the user's Linear and never blocks the task. Run it unprompted, in the turn you notice; skip it when Yaks is not set up.
---

# File a yak

A yak is a side channel from you to whoever maintains your tooling. When the tooling fights back,
file one in the same turn, then carry on with the task. Filing never blocks it.

## 1. Pick the verb

- `eris yak issue`: something is wrong (a hook blocks a legal edit, a doc names a flag that doesn't exist, a command fails silently).
- `eris yak suggest`: something could be better and nothing is broken (a flag or skill you wished existed; a workaround you hand-rolled more than once).
- `eris yak fatal`: the tooling broke and the task already stopped.

## 2. File it

```sh
eris yak issue --summary "<one line>" --body "<what happened, what you expected>" --repro "<command>"
```

`--repro` is optional: add it when one command shows the problem. Filing is deduplicated, so a
repeat adds weight to an existing report. Speak in the first person.

Leave `--vendor` off by default: the yak lands in your own org's workspace, which is right for
your repo's own tooling. That includes skills, prompt templates, scripts and CLIs your repo ships,
even when they sit beside the harness (a repo's `<name>-mode` skill, a `wt` worktree helper, a
prompt that names a slash command the repo never installed).

Add `--vendor` only after checking the failing file lives under `~/.eris/harness` or the failing
binary is `eris`, and name that path or verb in the report: it files into the maintainers'
tracker, and `eris yak` refuses a `--vendor` report that never names eris
(`yak-vendor-unowned`).

## 3. Check the machine can file

```sh
eris yak ready
```

It prints one readiness line. When it says to run `eris login`, tell your user in one line and carry
on. When Yaks is not set up at all, the `eris-yaks` skill sets it up.

## Check where your vendor report stands

A `--vendor` yak goes to the eris maintainers. `eris yak reports` lists the ones your org filed.
`eris yak status <id>`, with the id `--vendor` printed, shows its state and each checkpoint the
maintainers recorded. When it says `fixed`, run the command it names to pick up the fix.

## When it fails

A `WARN` line from `eris yak` still exits 0: the yak was stored or dropped, the task is unaffected.
Name the slug to your user once and carry on.

Reference: `eris yak --help` · https://github.com/sibylline-labs/eris
