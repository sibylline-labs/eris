/**
 * extension.ts — runs a distribution's extension hooks (./points.ts) inside a yak verb.
 *
 * Invariants:
 *   - Handler code: it loads Hera's runtime, so only a command that has an extension imports it.
 *   - The extension's flags are decoded against the schema its own spec derives, so a hook reads
 *     the types it was written against.
 *   - Nothing here writes to a stream. A hook's failure is returned, and the verb renders it in its
 *     own output format.
 */

import * as Effect from "effect/Effect";
import { HeraCli, decodeResult } from "@sibylline-labs/hera/cli";
import type { HeraCliExtensionSpec, HeraCliHookPoint, HeraCliVerbNode } from "@sibylline-labs/hera/cli/manifest";
import { type HeraCliExtensionHooks, HeraCliHooks, type HeraCliHooksShape, argsSchemaOf, summarizeSchemaIssues } from "@sibylline-labs/hera/cli/runtime";
import { heraCtx, type VerbContext } from "../../src/cli/gateway";
import { extensionFlagName } from "../../src/cli/plugin";

export interface HookFailure {
  readonly slug: string;
  readonly what: string;
  readonly fix?: string;
}

// A `…Slug`-named union: `tests/errors-doc.test.ts` harvests its members.
export type YakExtensionSlug = "yak-flag-invalid" | "yak-extension-failed";

export type HookOutcome<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly failure: HookFailure };

/** Threads a value through the extension's hooks on a point. */
export type ApplyHook = <T>(point: HeraCliHookPoint<T>, value: T) => Promise<HookOutcome<T>>;

/** The hooks of a verb nothing extends. */
export const noHooks: ApplyHook = async (_point, value) => ({ ok: true, value });

const failed = (slug: string, what: string, fix?: string): { readonly ok: false; readonly failure: HookFailure } => ({
  ok: false,
  failure: { slug, what, ...(fix === undefined ? {} : { fix }) },
});

/** Load `spec`'s hooks and bind them to `flags`, the verb's parsed flags by name. */
export async function bindExtension(path: string, spec: HeraCliExtensionSpec<any>, flags: Readonly<Record<string, unknown>>, ctx: VerbContext): Promise<HookOutcome<ApplyHook>> {
  const own = Object.entries(spec.flags as HeraCliExtensionSpec["flags"]).map(([key, flag]) => ({ key, name: extensionFlagName(key), spec: flag }));
  const given = own.flatMap(({ key, name }) => (flags[name] === undefined ? [] : [[key, flags[name]] as const]));
  const decoded = decodeResult(argsSchemaOf({ flags: own, operands: [] } as unknown as HeraCliVerbNode), Object.fromEntries(given));
  if (decoded._tag === "Failure") {
    return failed("yak-flag-invalid" satisfies YakExtensionSlug, `eris ${path}: ${summarizeSchemaIssues(decoded.failure.issues)}`, `eris ${path} --help`);
  }
  const { hooks } = (await spec.load()) as HeraCliExtensionHooks<unknown>;

  const apply: ApplyHook = async <T>(point: HeraCliHookPoint<T>, value: T): Promise<HookOutcome<T>> => {
    let outcome: HookOutcome<T> = failed("yak-extension-failed" satisfies YakExtensionSlug, `an extension of eris ${path} failed at ${point.name}`, "eris update");
    const verb = HeraCli.verb({
      name: `eris ${path}`,
      handler: (_args, shape) => {
        const registered: HeraCliHooksShape = {
          apply: (name, start) =>
            hooks.filter((h) => h.point === name).reduce((acc, h) => Effect.flatMap(acc, (v) => h.run(v, decoded.success, shape)), Effect.succeed(start) as ReturnType<HeraCliHooksShape["apply"]>),
        };
        return Effect.map(Effect.result(Effect.provideService(HeraCli.hook(point, value), HeraCliHooks, registered)), (r) => {
          outcome = r._tag === "Success" ? { ok: true, value: r.success } : failed(String(r.failure.slug), r.failure.what, r.failure.fix);
        });
      },
    });
    // A defect leaves `outcome` at `yak-extension-failed`; Hera's own block for it would be a second report.
    await verb.run(undefined, { ...heraCtx(ctx), stderr: () => {} });
    return outcome;
  };
  return { ok: true, value: apply };
}
