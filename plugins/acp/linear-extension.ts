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
import { decodeResultStrict } from "eris/gates-contract";

/** 1 low, 2 typical, 3 high, 4 very high. */
export type RiskLevel = 1 | 2 | 3 | 4;

const ITEMS_MAX = 8;
const NAME_MAX = 60;
const TEXT_MAX = 200;

const text = (max: number) => Schema.String.check(Schema.makeFilter((s) => s.length > 0 && s.length <= max && s === s.trim() && !/[\r\n]/.test(s), { expected: `one trimmed line of 1 to ${max} characters` }));
const Level = Schema.Literals([1, 2, 3, 4]);

export const RiskScorePlugin = Schema.Struct({
  plugin: Schema.Literal("riskScore"),
  sha: Schema.String.check(Schema.isPattern(/^[0-9a-f]{40}$/)),
  level: Level,
  explanations: Schema.optionalKey(Schema.Array(text(TEXT_MAX)).check(Schema.isMaxLength(ITEMS_MAX))),
  areas: Schema.optionalKey(Schema.Array(Schema.Struct({ name: text(NAME_MAX), level: Level, explanation: Schema.optionalKey(text(TEXT_MAX)) })).check(Schema.isMaxLength(ITEMS_MAX))),
});
export type RiskScorePlugin = typeof RiskScorePlugin.Type;

export const OnBehalfOfPlugin = Schema.Struct({ plugin: Schema.Literal("onBehalfOf"), agent: text(NAME_MAX), model: Schema.optionalKey(text(TEXT_MAX)) });
export type OnBehalfOfPlugin = typeof OnBehalfOfPlugin.Type;

export const LinearExtension = Schema.Struct({ version: Schema.Literal(1), plugins: Schema.Array(Schema.Union([RiskScorePlugin, OnBehalfOfPlugin])) });

/** `s` as one trimmed line of at most `max` characters. */
export function oneLine(s: string, max: number): string {
  const flat = s.replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}

export interface Risk {
  readonly level: RiskLevel;
  readonly explanations: ReadonlyArray<string>;
  readonly areas: ReadonlyArray<{ readonly name: string; readonly level: RiskLevel; readonly explanation: string }>;
}

export function riskScore(sha: string, r: Risk): RiskScorePlugin {
  const areas = [...r.areas].sort((a, b) => b.level - a.level).flatMap((a) => {
    const name = oneLine(a.name, NAME_MAX);
    const explanation = oneLine(a.explanation, TEXT_MAX);
    return name === "" ? [] : [{ name, level: a.level, ...(explanation === "" ? {} : { explanation }) }];
  });
  const explanations = r.explanations.map((e) => oneLine(e, TEXT_MAX)).filter((e) => e !== "");
  return { plugin: "riskScore", sha, level: r.level, ...(explanations.length === 0 ? {} : { explanations: explanations.slice(0, ITEMS_MAX) }), ...(areas.length === 0 ? {} : { areas: areas.slice(0, ITEMS_MAX) }) };
}

export function onBehalfOf(agent: string, model: string | undefined): OnBehalfOfPlugin {
  const m = model === undefined ? "" : oneLine(model, TEXT_MAX);
  return { plugin: "onBehalfOf", agent, ...(m === "" ? {} : { model: m }) };
}

/** The block as a comment body carries it, or null when Linear would ignore it. */
export function extensionBlock(plugins: ReadonlyArray<RiskScorePlugin | OnBehalfOfPlugin>): string | null {
  const block = decodeResultStrict(LinearExtension, { version: 1, plugins });
  if (block._tag === "Failure") return null;
  return `<!-- linear:extension ${JSON.stringify(block.success).replaceAll("<", "\\u003c").replaceAll(">", "\\u003e")} -->`;
}
