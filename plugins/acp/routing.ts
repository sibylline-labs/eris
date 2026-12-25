/**
 * routing.ts — what a session's words and the runtime's catalogue mean to the policy funnels: the
 * operator's own text out of a prompt, the model a short name picks, and the `Auto (Doctrine)` entry.
 *
 * Invariants:
 *  - the label is fixed: a host caches the catalogue when it discovers the agent, so a posture's name
 *    in it would go stale;
 *  - only the prompt's last text block is the operator's. A host puts its own instructions before it,
 *    and a word in those must never read as a request;
 *  - a name that matches no model in the catalogue picks nothing.
 */

import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { ConfigOption, type PromptParams } from "./contract";

export const AUTO_MODEL = "auto";
export const AUTO_LABEL = "Auto (Doctrine)";
const AUTO_DESCRIPTION = "Your doctrine picks the model, effort and work profile. Say 'run this deep on opus' to override it.";

const decodeOptions = HeraSchema.decodeResult(Schema.Array(ConfigOption));

/** The select options a runtime answered, or null when there are none to read. */
export function configOptionsOf(result: unknown): ReadonlyArray<ConfigOption> | null {
  if (result === null || typeof result !== "object" || !("configOptions" in result)) return null;
  const r = decodeOptions(result.configOptions);
  return Result.isFailure(r) ? null : r.success;
}

export const modelOption = (options: ReadonlyArray<ConfigOption>): ConfigOption | undefined => options.find((o) => o.category === "model") ?? options.find((o) => o.id === "model");
export const effortOption = (options: ReadonlyArray<ConfigOption>): ConfigOption | undefined => options.find((o) => o.category === "thought_level") ?? options.find((o) => o.id === "effort");

/** The options as the host sees them: `Auto (Doctrine)` first in the model list, current unless the operator picked a model. */
export function hostOptions(options: ReadonlyArray<ConfigOption>, picked: string | undefined): ReadonlyArray<ConfigOption> {
  const model = modelOption(options);
  return options.map((o) =>
    o !== model ? o : { ...o, currentValue: picked ?? AUTO_MODEL, options: [{ value: AUTO_MODEL, name: AUTO_LABEL, description: AUTO_DESCRIPTION }, ...o.options.filter((v) => v.value !== AUTO_MODEL)] },
  );
}

/** Markdown's backslash escapes removed: a host escapes the operator's text before it sends it. */
export const unescapeMarkdown = (text: string): string => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

/** The operator's words: the last text block, unescaped, without the tags an attached issue or project arrives as. */
export function operatorText(prompt: PromptParams): string {
  const last = prompt.prompt.filter((b) => b.type === "text").at(-1)?.text ?? "";
  return unescapeMarkdown(last)
    .replace(/<[a-z][^>]*>/gi, " ")
    .replace(/https?:\/\/\S+/g, " ");
}

const lastSegment = (id: string): string => id.slice(id.lastIndexOf("/") + 1).toLowerCase();
const provider = (id: string): string => id.slice(0, Math.max(0, id.lastIndexOf("/")));
/** The version numbers in an id; a date stamp (four digits or more) is not one. */
const version = (id: string): number[] => (lastSegment(id).match(/\d+/g) ?? []).filter((n) => n.length < 4).map(Number);

function newerFirst(a: string, b: string): number {
  const [x, y] = [version(a), version(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (y[i] ?? -1) - (x[i] ?? -1);
    if (d !== 0) return d;
  }
  return a.length - b.length;
}

/**
 * The catalogue's model for `asked`: an exact id, else the id whose last segment is `asked`, else the
 * newest whose last segment has `asked` as whole words. A tie goes to `current`'s provider.
 */
export function matchModel(asked: string | undefined, catalogue: ReadonlyArray<string>, current: string | undefined): string | undefined {
  if (asked === undefined) return undefined;
  const want = asked.toLowerCase();
  const exact = catalogue.find((m) => m.toLowerCase() === want);
  if (exact !== undefined) return exact;
  const home = current === undefined ? "" : provider(current);
  const nearFirst = (ms: string[]): string[] => [...ms.filter((m) => provider(m) === home), ...ms.filter((m) => provider(m) !== home)];
  const named = nearFirst(catalogue.filter((m) => lastSegment(m) === want));
  if (named.length > 0) return named[0];
  const words = want.split(/[^a-z0-9.]+/).filter((w) => w !== "");
  if (words.length === 0) return undefined;
  const has = (m: string): boolean => {
    const own = lastSegment(m).split(/[^a-z0-9.]+/);
    return words.every((w) => own.includes(w));
  };
  return nearFirst(catalogue.filter(has).sort(newerFirst))[0];
}

/** The path-shaped words of `text`, for a surface match before any file has changed. */
export const pathsIn = (text: string): string[] =>
  text
    .split(/[\s`'"(),;]+/)
    .map((w) => w.replace(/^\.\//, "").replace(/[.:]+$/, ""))
    .filter((w) => w.includes("/") && !w.startsWith("/") && !w.includes(".."));
