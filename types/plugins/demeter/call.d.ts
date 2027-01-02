/**
 * call.ts: the one shape every `eris demeter` verb takes over `DemeterAdapter`, and the argument schemas they share.
 */
import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ErisError } from "@sibylline-labs/hera/cli";
import { type VerbContext } from "../../src/cli/gateway";
import { DemeterAdapter, type DemeterAdapterShape, type OpencodeLauncher } from "./adapter";
import { type VerbPath } from "./verbs";
export interface DemeterDeps {
    /** A `DemeterAdapter` layer to run on instead of the `eris login` gateway (tests). */
    readonly layer?: Layer.Layer<DemeterAdapter>;
    readonly fetchImpl?: typeof globalThis.fetch;
    readonly opencode?: OpencodeLauncher;
    /** Reads a static connector secret instead of stdin or the hidden prompt (tests). */
    readonly readSecret?: () => Promise<string | null>;
    readonly cwd?: string;
}
export declare const Text: (label: string, max: number) => Schema.String;
/** A repeatable flag's values, bounded in count as the server bounds them. */
export declare const Repeated: <S extends Schema.Top>(item: S, flag: string, max: number) => Schema.$Array<S>;
export declare const Repo: Schema.String;
export declare const Ulid: Schema.String;
export declare const IntText: (label: string, min: number, max: number) => Schema.String;
/** A boolean setting as its flag takes it. */
export declare const OnOff: Schema.Literals<readonly ["on", "off"]>;
/** `raw` without its absent members: an optional key is left out, never set to `undefined`. */
export declare const present: (raw: Readonly<Record<string, unknown>>) => Record<string, unknown>;
export declare const usageError: (what: string, path: VerbPath) => ErisError;
export declare function layerOf(ctx: VerbContext, deps: DemeterDeps): Layer.Layer<DemeterAdapter, ErisError>;
/** Decode `raw` (a refusal sends nothing and reads no credential), send, then print the reply. */
export declare function call<A, R, Reply>(ctx: VerbContext, deps: DemeterDeps, spec: {
    readonly path: VerbPath;
    readonly args: Schema.Codec<A, R>;
    readonly raw: Readonly<Record<string, unknown>>;
    /** `note` writes a line to stderr at once, for what must be said before a write is sent. */
    readonly send: (api: DemeterAdapterShape, args: A, note: (line: string) => void) => Effect.Effect<Reply, ErisError>;
    readonly text: (reply: Reply, note: (line: string) => void) => string;
    /** The refusal a decoded reply still carries (a failed check): raised after the reply is printed. */
    readonly failed?: (reply: Reply, args: A) => ErisError | null;
}): Promise<number>;
export declare const rows: (lines: ReadonlyArray<ReadonlyArray<string>>) => string;
