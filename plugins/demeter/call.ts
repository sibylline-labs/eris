/**
 * call.ts: the one shape every `eris demeter` verb takes over `DemeterAdapter`, and the argument schemas they share.
 */

import { homedir } from "node:os";
import type * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ErisError, HeraCli, fn } from "@sibylline-labs/hera/cli";
import { heraCtx, loginBearer, loginLayer, readEnv, sanitizeDisplay, type VerbContext } from "../../src/cli/gateway";
import { DemeterAdapter, type DemeterAdapterShape, gatewayDemeter, type OpencodeLauncher } from "./adapter";
import { usageLine, type VerbPath } from "./verbs";

export interface DemeterDeps {
  /** A `DemeterAdapter` layer to run on instead of the `eris login` gateway (tests). */
  readonly layer?: Layer.Layer<DemeterAdapter>;
  readonly fetchImpl?: typeof globalThis.fetch;
  readonly opencode?: OpencodeLauncher;
  /** Reads a static connector secret instead of stdin or the hidden prompt (tests). */
  readonly readSecret?: () => Promise<string | null>;
  readonly cwd?: string;
}

export const Text = (label: string, max: number) =>
  Schema.String.check(Schema.makeFilter((s: string) => s.length > 0 && s.length <= max, { expected: `${label} of 1 to ${max} characters` }));

/** A repeatable flag's values, bounded in count as the server bounds them. */
export const Repeated = <S extends Schema.Top>(item: S, flag: string, max: number) =>
  Schema.Array(item).check(Schema.makeFilter((list: ReadonlyArray<unknown>) => list.length <= max, { expected: `${flag} at most ${max} times` }));

export const Repo = Schema.String.check(
  Schema.makeFilter((s: string) => /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9._-]{1,100}$/.test(s), { expected: "a repository as owner/repo" }),
);
export const Ulid = Schema.String.check(Schema.makeFilter((s: string) => /^[0-7][0-9A-HJKMNP-TV-Z]{25}$/.test(s), { expected: "a ULID id" }));

export const IntText = (label: string, min: number, max: number) =>
  Schema.String.check(
    Schema.makeFilter((s: string) => /^[0-9]{1,15}$/.test(s) && Number(s) >= min && Number(s) <= max, {
      expected: `${label} as an integer between ${min} and ${max}`,
    }),
  );

/** A boolean setting as its flag takes it. */
export const OnOff = Schema.Literals(["on", "off"]);

/** `raw` without its absent members: an optional key is left out, never set to `undefined`. */
export const present = (raw: Readonly<Record<string, unknown>>): Record<string, unknown> =>
  Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined));

export const usageError = (what: string, path: VerbPath): ErisError =>
  ErisError.usage("demeter-usage", { what, fix: `Run it as: ${usageLine(path)}`, docs: "docs/ERRORS.md#demeter-usage" });

export function layerOf(ctx: VerbContext, deps: DemeterDeps): Layer.Layer<DemeterAdapter, ErisError> {
  if (deps.layer !== undefined) return deps.layer;
  return loginLayer(
    ctx.env,
    readEnv(ctx.env, "HOME") ?? homedir(),
    (login) => gatewayDemeter({ baseUrl: login.url, auth: loginBearer(login.token), fetch: deps.fetchImpl }),
    deps.cwd ?? process.cwd(),
  );
}

/** Decode `raw` (a refusal sends nothing and reads no credential), send, then print the reply. */
export function call<A, R, Reply>(
  ctx: VerbContext,
  deps: DemeterDeps,
  spec: {
    readonly path: VerbPath;
    readonly args: Schema.Codec<A, R>;
    readonly raw: Readonly<Record<string, unknown>>;
    /** `note` writes a line to stderr at once, for what must be said before a write is sent. */
    readonly send: (api: DemeterAdapterShape, args: A, note: (line: string) => void) => Effect.Effect<Reply, ErisError>;
    readonly text: (reply: Reply, note: (line: string) => void) => string;
    /** The refusal a decoded reply still carries (a failed check): raised after the reply is printed. */
    readonly failed?: (reply: Reply, args: A) => ErisError | null;
  },
): Promise<number> {
  const verb = HeraCli.verb({
    name: `eris ${spec.path}`,
    slug: "demeter-usage",
    args: spec.args,
    layer: layerOf(ctx, deps),
    handler: (parsed, hctx) =>
      fn("DemeterCli.call")(function* () {
        const note = (line: string): void => hctx.stderr(`${sanitizeDisplay(line)}\n`);
        const reply = yield* spec.send(yield* DemeterAdapter.current, parsed, note);
        if (hctx.isJson) hctx.stdout(`${JSON.stringify(reply)}\n`);
        else hctx.stdout(sanitizeLines(spec.text(reply, note)));
        const refusal = spec.failed?.(reply, parsed) ?? null;
        if (refusal !== null) return yield* refusal;
      })(),
  });
  return verb.run(present(spec.raw), heraCtx(ctx, deps.cwd));
}

/** Server strings reach the terminal with their control characters removed; tabs and newlines stay. */
const sanitizeLines = (text: string): string =>
  text
    .split("\n")
    .map((line) => line.split("\t").map(sanitizeDisplay).join("\t"))
    .join("\n");

export const rows = (lines: ReadonlyArray<ReadonlyArray<string>>): string => lines.map((cells) => `${cells.join("\t")}\n`).join("");
