---
name: socrates-consult
description: Read the team's living docs and Canon from Socrates before you plan, design or decide on a project that is enrolled in it, so the work follows what was already decided instead of re-deciding it. Use before writing a plan, starting a design, choosing between approaches, changing a convention, or answering a question about how this project works, in any repo whose project uses Socrates. Run it unprompted; skip it when the project is not enrolled.
---

# Read Socrates before you decide

Socrates keeps the project's decisions, assumptions, practices and the org's Canon in the user's
Linear. Read them first; a plan that contradicts them needs the user's say-so.

## 1. Start with the index (progressive lookup)

```sh
eris socrates consult --brief --index
```

It prints the project's 1-Pager intact plus a one-line index (`[ID | hash] title`) of every active
entry in the project's decisions first, then Canon (the project's team Canon, then the org's), key
assumptions, retro findings and practices — plus any `## Open conflicts`. Project decisions lead so
they are read before the broader Canon. An org that enrols several projects needs `--project <name>`
(or `--issue <KEY>` to resolve the project from a Linear issue).
When only one of the team and org Canons is chosen, the other is named in a `WARN` and the command
still succeeds.

## 2. Pull the entries that touch your work

Fetch full statements and active amendments only for the rules relevant to your task:

```sh
eris socrates consult --brief --get <id>,<hash>
eris socrates consult --brief --query "rate limit"
eris socrates consult --canon --section auth
eris socrates consult --canon --project <name>   # the project's team Canon, then the org's
```

- Default output is **compact**: active statements and amendments with `sources:`, dates and
  `## Superseded` omitted.
- Use `eris socrates consult --brief` or `eris socrates consult --canon` without `--index` when you
  genuinely need every active statement in full.
- Add `--raw` (for example `--get <id> --raw`) only when you need source links or superseded
  history.

## 3. Use what you read

- Answer first, then cite: the doc and the entry's ID or title for every claim you take from it. A
  claim you cannot cite is your inference: say so.
- When the docs do not settle it, say "not confirmed in Socrates" plainly. Absence is not consent,
  and code you read is not a recorded decision.
- An entry still under review in an open review Epic is pending, not settled; never present it as
  current.
- Checking a plan, lead with the verdict: clear, conflicts (each with its entry), or contested
  (an open conflict or a pending entry touches it).
- When your plan departs from an entry or from Canon, tell your user before you act on it. If they
  confirm the departure, it is a conflict to file: the `socrates-capture` skill files it. Never
  edit a living doc yourself.

## When it fails

- Not signed in, or the project is not enrolled: tell your user in one line and carry on; the
  `eris-socrates` skill sets that up.
- A refusal that prints a settings link: the org has not chosen that doc. Show your user the link and
  carry on without it. Never invent a house rule.

Reference: `eris socrates --help` · https://github.com/sibylline-labs/eris
