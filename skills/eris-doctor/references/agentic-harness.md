# Agentic Implementation Harness

Load this reference when the user's active project contains code and lacks a tight verification loop, shows retry/thrash loops or high tool-error rates, has oversized monolith files, or the user asks to harden their coding setup.

The goal is a **tight loop**: fast, mechanical feedback that catches mistakes in seconds before Claude burns turns guessing or asks the user to test broken builds by hand.

## 1. The control ladder (rule before test, mechanism before prose)

Whenever a class of bug or agent mistake keeps recurring, pin it at the lowest rung that can hold it — prose in `CLAUDE.md` is the last resort, not the first:

1. **Architecture / schema** — make the invalid state unrepresentable (separate pure game/domain state from rendering; validate inputs at the boundary).
2. **Strict types** — let the type checker reject mismatched shapes (`tsc --noEmit` with `"strict": true`, `ty`/`pyright`, `cargo check`, `go vet`).
3. **Lint (built-in before custom)** — fast single-binary linters catch unused code, accidental globals, unsafe patterns, and style drift in milliseconds (`biome` or `oxlint` for JS/TS, `ruff` for Python, `clippy` for Rust, `golangci-lint` for Go). Add an `ast-grep` rule when a project-specific structural footgun recurs (e.g. direct mutation of shared state, forbidden imports, leftover debug hooks).
4. **Seam behaviour tests** — reserved for runtime behaviour no type or lint rule can express (physics/collision invariants, state-machine transitions, save/load round-trips, API contracts). Write the test at the public **seam**, observe it **red** on the bug first, then make it **green**. Delete or skip tautology tests that just restate the implementation.
5. **`CLAUDE.md` prose** — only for what no tool checks: the 10-line project map, product taste, and session-handoff habit.

## 2. One tight verification command (`check`)

Agents spiral when verifying a change takes four slow commands or manual clicking. Give the project **one** fast, non-interactive command (`bun run check`, `npm run check`, or `make check`) that finishes in under 10 seconds and runs:

1. Typecheck
2. Lint
3. Fast seam tests (or headless build/smoke check)

Wire that single command into `CLAUDE.md` as the **done gate**: Claude runs it and reads a clean exit `0` before saying a change works.

Optional speed-up for JS/TS or Python projects with frequent edit errors: add a lightweight `PostToolUse` hook on `Edit|Write|MultiEdit` that runs the fast linter on the single touched file (`<1s`) and returns errors immediately as `additionalContext`, so mistakes are caught on the exact edit instead of ten turns later.

## 3. Token-lean tooling and safety nets

Inspect what the machine and project already have before proposing installs; only suggest additions that close a gap observed in the checkup:

- **Git checkpoint safety net:** if `.git` is missing, initialize git with a clean `.gitignore` (excluding `node_modules/`, `dist/`, `build/`, `.venv/`, large cache/asset outputs) and teach Claude to make a small local checkpoint commit before any multi-file refactor. A non-technical builder can always roll back cleanly if a big edit goes sideways.
- **Modular file budget:** if `largest_source_lines` is ≥800 (common in vibe-coded single-file games or apps), explain plainly that re-reading a 1,500-line file on every turn eats quota and causes accidental regressions. Propose splitting by responsibility (e.g. `state`, `rules`/`physics`, `render`/`ui`, `input`) and adding a soft ~500-line guideline to `CLAUDE.md`.
- **Fast search & structural edits:** ensure `rg` (ripgrep) is available; add `ast-grep` (`sg`) when the project grows past ~15 files so Claude searches and rewrites call sites structurally instead of loading whole directories.
- **Compact noisy command output (`rtk`):** when `usage.context-tax` flagged oversized tool dumps (`>=12k` chars), suggest `rtk` (or piping verbose test/build logs through `| tail -n 40`) so failing assertions stay visible while passing noise stays out of context.
- **Fast package & task runners:** prefer `bun` for JS/TS and `uv` for Python when starting fresh or replacing slow/chatty setups.

## 4. Runtime & visual feedback (games and UI)

Static checks cannot see a blank canvas, broken hitbox, or frozen loop:

- **Pure logic vs. rendering split:** keep game rules, physics ticks, scoring, and state updates in pure functions with no DOM/canvas/browser globals so Claude can run a 100-tick headless simulation test in milliseconds.
- **Automated smoke boot:** add one fast check that boots the build or dev server and confirms zero uncaught console or page errors before asking the user to play-test.

## 5. Stack defaults (modern, zero-bloat)

Pick the leanest standard tool for the detected stack rather than legacy multi-config setups:

- **TypeScript / JavaScript (web, games, Node/Bun):** `biome` (lint + format in one config) + `tsc --noEmit` (`strict: true`) + `bun test` or `vitest`. One `package.json` script: `"check": "tsc --noEmit && biome check . && bun test"`.
- **Python:** `uv` + `ruff check` + `ty check` (or `pyright`) + `pytest -q`.
- **Rust:** `cargo check` + `cargo clippy -- -D warnings` + `cargo test`.
- **Go:** `go vet ./...` + `golangci-lint run` + `go test ./...`.
- **Godot / Unity / C# / Swift:** wire the engine's headless CLI check or `dotnet build --no-restore` / `swift build` into one single `check` command, and keep core state logic in pure testable scripts.

## 6. How to propose and verify

Fold the top 2–3 highest-leverage harness gaps (missing git, missing lint/typecheck `check` script, giant monolith file, or missing headless smoke test) directly into Step 3's single Yes/No confirmation in plain English — avoid overwhelming a non-technical user with tool jargon. Explain *what it prevents* ("catches typos in 1 second before Claude guesses 8 times", "lets you undo a broken change in one tap").

Completion criterion for this extension:
1. Every approved tool or script is installed and **executed** — report the observed pass output (or clearly separate pre-existing warnings from the new gate).
2. `CLAUDE.md` names the single `check` command and a concise 5-line control ladder (staying under 100 lines total).
3. If git was initialized or already present, confirm `.gitignore` keeps build/dependency directories out of version control.
