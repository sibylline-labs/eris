/** service.ts — `AsksAdapter`, the asks API as `eris ask` calls it. Every asks-route call is a method here. */
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type { Ask, AskCreate, AskMetrics, AskQuery, AsksError } from "./contract";
export interface AsksAdapterShape {
    /** Creates one open ask (or joins an open ask of the same cluster); never retried. */
    readonly create: (ask: AskCreate) => Effect.Effect<Ask, AsksError>;
    /** The record as the service holds it now, or `ask-not-found`. */
    readonly get: (id: string) => Effect.Effect<Ask, AsksError>;
    /** The asks matching every member `query` sets, oldest first. */
    readonly list: (query: AskQuery) => Effect.Effect<ReadonlyArray<Ask>, AsksError>;
    /** Withdraws an open ask; one that is not open is `ask-closed`. */
    readonly withdraw: (id: string, note?: string) => Effect.Effect<Ask, AsksError>;
    /** Asks per issue and time-to-answer created at or after `since` (ISO-8601). */
    readonly metrics: (since: string) => Effect.Effect<AskMetrics, AsksError>;
}
declare const AsksAdapter_base: Context.ServiceClass<AsksAdapter, "eris/adapters/AsksAdapter", AsksAdapterShape>;
export declare class AsksAdapter extends AsksAdapter_base {
    static get current(): Effect.Effect<AsksAdapterShape, never, AsksAdapter>;
}
export {};
