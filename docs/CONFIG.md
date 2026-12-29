# `eris.config.ts`

How a repo tells eris how it is operated: the org it acts as, its local CI run, its
environments. It is the typed form of `eris.yaml`, and eris reads either.

```ts
import { defineConfig } from "@sibylline-labs/eris/config";

export default defineConfig({
  service: "orders",
  repo: { org: "01HZX3K5Q8W2N4R6T8V0Y2B4D6", linear_prefixes: ["ORD"] },
  ci: { local: { command: "bun run ci" } },
});
```

`defineConfig` gives an editor completion and `tsc` a type to check. Without the package installed,
`export default { ... }` reads the same.

## eris reads the file and never runs it

The default export is one object literal. Inside it: strings, numbers, `true`, `false`, `null`, arrays,
objects, comments, trailing commas, `as const` and `satisfies`. A template string may not hold a
substitution. `import ... from "..."` lines above it are skipped.

Anything that would have to run (a variable, a call, a spread, a computed key, `process.env`) is refused
with its line. The command stops; it does not carry on without the setting.

## One manifest per directory

A directory holds `eris.config.ts` or `eris.yaml`. With both, every command that reads the manifest
refuses, because one of the two would be ignored without a word.

`ratchets` and `eris gate check --burden` are read from `eris.yaml` alone. A repo that declares ratchets
keeps its `eris.yaml`: `eris gate monotone` reads a change that moves them out of it as a widening.

`eris gates init` adds `repo.org` to an `eris.yaml`. It does not edit an `eris.config.ts`; it prints the
line to add.

## What does not belong here

What the code owns, calls and exposes is architecture, and it sits in
[`pragma.ts`](https://github.com/sibylline-labs/pragma) beside the code.
