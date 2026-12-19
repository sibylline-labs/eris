/**
 * linear-extension.ts — the `linear:extension` block Linear reads out of a pull request comment or review
 * (Linear's Reviews docs, "Agent attribution and risk scores"): `riskScore`, the risk of one commit with
 * up to eight named areas, and `onBehalfOf`, the coding agent that wrote the text.
 *
 * Invariants:
 *  - Linear ignores a whole score that has an unknown field, an empty string or a value out of range, so
 *    every value is trimmed, cut and capped here, and the block is checked against a closed Schema;
 *  - the block sits in an HTML comment: `<` and `>` in it are JSON escapes, so no text can close it.
 */
import * as Schema from "effect/Schema";
/** 1 low, 2 typical, 3 high, 4 very high. */
export type RiskLevel = 1 | 2 | 3 | 4;
export declare const RiskScorePlugin: Schema.Struct<{
    readonly plugin: Schema.Literal<"riskScore">;
    readonly sha: Schema.String;
    readonly level: Schema.Literals<readonly [1, 2, 3, 4]>;
    readonly explanations: Schema.optionalKey<Schema.$Array<Schema.String>>;
    readonly areas: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly level: Schema.Literals<readonly [1, 2, 3, 4]>;
        readonly explanation: Schema.optionalKey<Schema.String>;
    }>>>;
}>;
export type RiskScorePlugin = typeof RiskScorePlugin.Type;
export declare const OnBehalfOfPlugin: Schema.Struct<{
    readonly plugin: Schema.Literal<"onBehalfOf">;
    readonly agent: Schema.String;
    readonly model: Schema.optionalKey<Schema.String>;
}>;
export type OnBehalfOfPlugin = typeof OnBehalfOfPlugin.Type;
export declare const LinearExtension: Schema.Struct<{
    readonly version: Schema.Literal<1>;
    readonly plugins: Schema.$Array<Schema.Union<readonly [Schema.Struct<{
        readonly plugin: Schema.Literal<"riskScore">;
        readonly sha: Schema.String;
        readonly level: Schema.Literals<readonly [1, 2, 3, 4]>;
        readonly explanations: Schema.optionalKey<Schema.$Array<Schema.String>>;
        readonly areas: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly level: Schema.Literals<readonly [1, 2, 3, 4]>;
            readonly explanation: Schema.optionalKey<Schema.String>;
        }>>>;
    }>, Schema.Struct<{
        readonly plugin: Schema.Literal<"onBehalfOf">;
        readonly agent: Schema.String;
        readonly model: Schema.optionalKey<Schema.String>;
    }>]>>;
}>;
/** `s` as one trimmed line of at most `max` characters. */
export declare function oneLine(s: string, max: number): string;
export interface Risk {
    readonly level: RiskLevel;
    readonly explanations: ReadonlyArray<string>;
    readonly areas: ReadonlyArray<{
        readonly name: string;
        readonly level: RiskLevel;
        readonly explanation: string;
    }>;
}
export declare function riskScore(sha: string, r: Risk): RiskScorePlugin;
export declare function onBehalfOf(agent: string, model: string | undefined): OnBehalfOfPlugin;
/** The block as a comment body carries it, or null when Linear would ignore it. */
export declare function extensionBlock(plugins: ReadonlyArray<RiskScorePlugin | OnBehalfOfPlugin>): string | null;
