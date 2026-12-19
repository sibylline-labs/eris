/**
 * checks.ts — what `eris workbench` asks of this plugin: is there a runtime, and does the doctrine a
 * session would run under read. Answered as plain outcomes, since the asking plugin cannot import
 * this one; plugins/index.ts joins them.
 */
import * as Effect from "effect/Effect";
import { type VerbContext } from "../../src/cli/gateway";
import type { AcpDefaults } from "./index";
/** The runtime a session would run on when none is named, or null. */
export declare const runtimePath: (env: Record<string, string | undefined>) => Effect.Effect<{
    name: "claude" | "opencode";
    path: string;
} | null, never, never>;
/** The doctrine a session in `cwd` runs under, or why it does not read. */
export declare const doctrineCheck: (defaults: AcpDefaults, ctx: VerbContext, cwd: string) => Effect.Effect<{
    readonly ok: false;
    readonly what: string;
    readonly fix: string;
    readonly doctrine?: undefined;
} | {
    readonly ok: true;
    readonly doctrine: string;
    readonly what?: undefined;
    readonly fix?: undefined;
}, never, never>;
/** Both checks as the promises `WorkbenchDefaults.agents` takes. */
export declare const workbenchChecks: (defaults: AcpDefaults) => {
    runtime: (env: VerbContext["env"]) => Promise<{
        name: "claude" | "opencode";
        path: string;
    } | null>;
    doctrine: (ctx: VerbContext, cwd: string) => Promise<{
        readonly ok: false;
        readonly what: string;
        readonly fix: string;
        readonly doctrine?: undefined;
    } | {
        readonly ok: true;
        readonly doctrine: string;
        readonly what?: undefined;
        readonly fix?: undefined;
    }>;
};
