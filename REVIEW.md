# Reviewing eris

Check a change against these. `CLAUDE.md`, `docs/ARCHITECTURE.md` and `docs/OUTPUT-CONTRACT.md` hold the reasoning.

## Trust and secrets

- A bearer credential goes only to the host it was configured for.
- A mandate handle is a bearer: it is `Redacted` everywhere outside the files the `mandate-*` rules name.
- Untrusted input is `unknown`. Unset, unknown or unverifiable input is refused, never defaulted.
- No token, key or secret reaches stdout, stderr, a log or an error string.
- Every bun that eris launches carries `--no-env-file --config=/dev/null`.

## Contracts

- stdout is payload only; diagnostics go to stderr. No verb adds its own output-format flag.
- A failure writes the slugged error block, and every slug has a heading in `docs/ERRORS.md`.
- A handler reads flags and operands from its registry row, never from argv by hand.
- HTTP goes through `HeraHttp`, and shapes are `effect/Schema`.

## Structure

- A plugin imports core only through the SDK, and its manifest is data plus lazy handler thunks.
- Neither Hera nor Effect loads before a handler runs.
- New logic is TypeScript, never the shell shim. Ratchet baselines only shrink.
- Subprocesses go through `src/runtime/process.ts` with a deadline, and fan-out is bounded.

## Tests and hygiene

- Each test's leading comment names the failure that turns it red.
- A test never touches the machine's bus or writes under `/tmp`.
- The tree is public: `bun scripts/scrub-check.ts --history` passes.
