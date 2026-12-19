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
import type { HeraCliExtensionSpec, HeraCliHookPoint } from "@sibylline-labs/hera/cli/manifest";
import { type VerbContext } from "../../src/cli/gateway";
export interface HookFailure {
    readonly slug: string;
    readonly what: string;
    readonly fix?: string;
}
export type YakExtensionSlug = "yak-flag-invalid" | "yak-extension-failed";
export type HookOutcome<T> = {
    readonly ok: true;
    readonly value: T;
} | {
    readonly ok: false;
    readonly failure: HookFailure;
};
/** Threads a value through the extension's hooks on a point. */
export type ApplyHook = <T>(point: HeraCliHookPoint<T>, value: T) => Promise<HookOutcome<T>>;
/** The hooks of a verb nothing extends. */
export declare const noHooks: ApplyHook;
/** Load `spec`'s hooks and bind them to `flags`, the verb's parsed flags by name. */
export declare function bindExtension(path: string, spec: HeraCliExtensionSpec<any>, flags: Readonly<Record<string, unknown>>, ctx: VerbContext): Promise<HookOutcome<ApplyHook>>;
