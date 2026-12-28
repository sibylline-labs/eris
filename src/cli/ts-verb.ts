/**
 * ts-verb.ts — the steps between argv and a verb's dispatcher, for a verb the
 * router runs in TypeScript:
 *
 *   1. the global `--output` / `--json` parse
 *   2. help as JSON: under the json format, a help request, a bare group or
 *      the bare program prints the path's help document from the rows, before
 *      the allow-list, so a verb with no JSON rendering still describes itself
 *   3. the machine-surface allow-list, which an unknown command word skips: its
 *      group's dispatcher (or the router's) refuses it as unknown
 *   4. the entitlement lock, for a plugin group whose product is not bought
 *   5. the verb, with the flag stripped
 *
 * A verb stops early by throwing `CliExit` after writing its diagnostic, the
 * TS counterpart of `eris::die` / `eris::fail` exiting the shell.
 *
 * A `session` (src/cli/compose.ts) supplies the composed rows, allow-list, its
 * fix text and the locks, and is handed on to the verb; without one, steps 1
 * to 4 read core's registry alone.
 *
 * Everything past step 4 is imported lazily, so a package the checkout's
 * node_modules cannot resolve surfaces from inside step 4. It ends the command
 * as the `eris-deps-not-installed` block, never a bare resolution
 * error. Nothing on this path or above it may import a third-party package, or
 * the block could not be reached.
 */

import { accessSync, constants } from "node:fs";
import { delimiter, join, relative, sep } from "node:path";
import { renderFailureBlock } from "../../ts/lib/eris-fail";
import type { CliContext, VerbHandler } from "../main";
import { asksForHelp, CliExit, GlobalFlagError, helpJson, jsonHelpPath, parseGlobal } from "./args";
import { lockedOutcome, lockedProduct, type Session } from "./compose";
import { sanitizeDisplay, unsupportedJsonBlock } from "./output";
import { REGISTRY } from "./registry";

export { CliExit };

/** `command -v <name>` over PATH, for an executable file. */
export function onPath(name: string, env: Record<string, string | undefined>): string | undefined {
  for (const dir of (env.PATH ?? "").split(delimiter)) {
    if (dir === "") continue;
    const p = join(dir, name);
    try {
      accessSync(p, constants.X_OK);
      return p;
    } catch {
      // not here
    }
  }
  return undefined;
}

/** What bun sets on the error for a module it could not find: `import` and
 *  `require` use different codes, and neither error is an `Error` subclass. */
const NOT_FOUND_CODES = new Set(["ERR_MODULE_NOT_FOUND", "MODULE_NOT_FOUND"]);

/** A bare package name, as opposed to a path (`./x`, `/x`) or a scheme (`node:x`). */
const NOT_A_PACKAGE = /^(\.|\/|[a-z][a-z0-9+.-]*:)/i;

/**
 * The failure block for a thrown value that is bun failing to resolve a
 * PACKAGE, else null. A missing relative module is a defect in the checkout's
 * own source and stays a crash: telling an operator to `bun install` for it
 * would send them away from the bug. It reads the error's structured fields,
 * never its message text.
 *
 * It names the fix and does not run it: an inline `bun install` is unbounded
 * and reaches the network mid-command, the same reason `eris yak` refuses to
 * run one.
 */
export function missingDependencyBlock(e: unknown, erisDir: string): string | null {
  if (typeof e !== "object" || e === null) return null;
  const { code, specifier, referrer } = e as Record<string, unknown>;
  if (typeof code !== "string" || !NOT_FOUND_CODES.has(code)) return null;
  if (typeof specifier !== "string" || NOT_A_PACKAGE.test(specifier)) return null;
  const rel = typeof referrer === "string" && referrer.startsWith(`${erisDir}${sep}`) ? relative(erisDir, referrer) : referrer;
  const by = typeof rel === "string" && rel !== "" ? ` (needed by ${sanitizeDisplay(rel)})` : "";
  return renderFailureBlock(
    {
      slug: "eris-deps-not-installed",
      what: `eris's node_modules is missing or out of date — cannot resolve '${sanitizeDisplay(specifier)}'${by}`,
      fix: `from ${erisDir}, run: bun install --frozen-lockfile`,
    },
    erisDir,
  );
}

export async function runTsVerb(
  verb: string,
  argv: readonly string[],
  ctx: CliContext,
  handlers: Readonly<Record<string, () => Promise<VerbHandler>>>,
  session?: Session,
): Promise<number> {
  try {
    const rows = session?.cli.registry ?? REGISTRY;
    let parsed: ReturnType<typeof parseGlobal>;
    try {
      parsed = parseGlobal(argv, ctx.erisDir, { keepTerminator: true, rows });
    } catch (e) {
      if (e instanceof GlobalFlagError) {
        ctx.stderr.write(e.block);
        return 1;
      }
      throw e;
    }
    const helpPath = parsed.format === "json" ? jsonHelpPath(parsed.argv, rows) : null;
    if (helpPath !== null) {
      ctx.stdout.write(`${JSON.stringify(helpJson(helpPath, rows[helpPath], rows))}\n`);
      return 0;
    }
    const refusal = parsed.unknownCommand
      ? null
      : unsupportedJsonBlock(parsed.argv[0], parsed.argv[1], parsed.format, ctx.erisDir, session?.cli.jsonSurfaces, session?.cli.jsonFix);
    if (refusal !== null) {
      ctx.stderr.write(refusal);
      return 1;
    }
    if (session !== undefined) {
      const product = lockedProduct(session, verb);
      if (product !== undefined) {
        const out = lockedOutcome(session, product, parsed.argv, asksForHelp(parsed.argv), ctx.erisDir);
        ctx[out.stream].write(out.text);
        return out.rc;
      }
    }
    const load = handlers[verb];
    if (!load) throw new Error(`no TypeScript handler for '${verb}'`);
    const handler = await load();
    const rc = await handler(parsed.argv.slice(1), { ...ctx, format: parsed.format, ...(session !== undefined ? { session } : {}) });
    // After the verb has written everything: the notice never delays or reorders its output.
    // Loaded only for an interactive text run, so a piped or scripted command pays nothing.
    if (parsed.format === "text" && rc === 0 && (ctx.stderr as { isTTY?: boolean }).isTTY === true) {
      const { printUpdateNotice } = await import("./update-check");
      await printUpdateNotice({ verb, format: parsed.format, rc, env: ctx.env, stderr: ctx.stderr, registry: rows, help: asksForHelp(parsed.argv) });
    }
    return rc;
  } catch (e) {
    if (e instanceof CliExit) return e.code;
    const block = missingDependencyBlock(e, ctx.erisDir);
    if (block === null) throw e;
    ctx.stderr.write(block);
    return 1;
  }
}
