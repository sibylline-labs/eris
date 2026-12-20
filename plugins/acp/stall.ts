/**
 * stall.ts — which of a TPM's children are still owed a report, and for how long. A child that hangs ends
 * no turn, so the worker reports nothing and `list_agents` gives a status with no time: eris keeps the
 * clock, and past the doctrine's `policy.tpm.child_stall_minutes` the proxy has the agent look.
 *
 * Invariants:
 *  - a child is watched from the call that started or messaged it, and again from each report that says it
 *    is still at work; a report that hands something back, fails or asks ends the watch;
 *  - a child is checked once for each silence, so one stall is told once;
 *  - a tool call this does not recognise watches nothing.
 */

import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import type { ChildReport } from "./tpm";

/** How often the proxy looks for a child past its deadline. */
export const STALL_TICK_MS = 15_000;
/** How long the agent has to look at its children before eris tells the user itself. */
export const STALL_CHECK_TIMEOUT_MS = 120_000;
/** The most children one session watches. */
const WATCH_MAX = 50;
/** The longest name a worker's report carries. */
const NAME_MAX = 64;

const CallInput = Schema.Struct({ name: Schema.optionalKey(Schema.String), agentId: Schema.optionalKey(Schema.String) });
const readInput = HeraSchema.decodeResult(CallInput);
const ToolUpdate = Schema.Struct({
  toolCallId: Schema.String,
  status: Schema.optionalKey(Schema.NullOr(Schema.String)),
  title: Schema.optionalKey(Schema.NullOr(Schema.String)),
  name: Schema.optionalKey(Schema.NullOr(Schema.String)),
  rawInput: Schema.optionalKey(Schema.Unknown),
  rawOutput: Schema.optionalKey(Schema.Unknown),
});
const readToolUpdate = HeraSchema.decodeResult(ToolUpdate);
/** OpenCode runs MCP tools from a script, and lists the calls the script made beside its output. */
const ScriptOutput = Schema.Struct({ metadata: Schema.Struct({ toolCalls: Schema.Array(Schema.Struct({ tool: Schema.String, status: Schema.String, input: Schema.optionalKey(Schema.Unknown) })) }) });
const readScript = HeraSchema.decodeResult(ScriptOutput);

/** The tool's own name, behind the prefix each runtime gives an MCP server's tools. */
const AGENT_TOOL = /(?:^|[._])(spawn_agent|message_agent)$/;
const agentTool = (name: string | null | undefined): string | undefined => AGENT_TOOL.exec(name ?? "")?.[1];

export interface LateChild {
  readonly name: string;
  readonly minutes: number;
}

export class StallWatch {
  private readonly since = new Map<string, number>();
  /** Names by agent id, learned from reports: `message_agent` takes only the id. */
  private readonly names = new Map<string, string>();
  private readonly calls = new Map<string, { tool: string; input: unknown }>();
  /** This turn started or messaged a child. */
  started = false;

  get size(): number {
    return this.since.size;
  }

  /** Read one `tool_call` or `tool_call_update`. */
  saw(update: unknown, now: number): void {
    const read = readToolUpdate(update);
    if (Result.isFailure(read)) return;
    const u = read.success;
    const tool = agentTool(u.name) ?? agentTool(u.title);
    const known = this.calls.get(u.toolCallId);
    if (tool !== undefined || known !== undefined) this.calls.set(u.toolCallId, { tool: tool ?? known!.tool, input: u.rawInput ?? known?.input });
    if (u.status !== "completed" && u.status !== "failed") return;
    const call = this.calls.get(u.toolCallId);
    this.calls.delete(u.toolCallId);
    if (call !== undefined && u.status === "completed") this.called(call.tool, call.input, now);
    const script = readScript(u.rawOutput);
    if (Result.isFailure(script)) return;
    for (const c of script.success.metadata.toolCalls) {
      const ran = agentTool(c.tool);
      if (ran !== undefined && c.status === "completed") this.called(ran, c.input, now);
    }
  }

  private called(tool: string, input: unknown, now: number): void {
    const read = readInput(input);
    if (Result.isFailure(read)) return;
    const name = tool === "spawn_agent" ? read.success.name : this.names.get(read.success.agentId ?? "");
    if (name === undefined) return;
    this.started = true;
    this.watch(name.slice(0, NAME_MAX), now);
  }

  private watch(name: string, now: number): void {
    if (this.since.has(name) || this.since.size < WATCH_MAX) this.since.set(name, now);
  }

  /** Read the reports of one prompt, in order. */
  reported(reports: ReadonlyArray<ChildReport>, now: number): void {
    for (const r of reports) {
      this.names.set(r.id, r.name);
      if (r.empty) this.watch(r.name, now);
      else this.since.delete(r.name);
    }
  }

  /** The children silent for `afterMs` or longer, which are then no longer watched. */
  takeLate(now: number, afterMs: number): ReadonlyArray<LateChild> {
    const late = [...this.since].filter(([, at]) => now - at >= afterMs).map(([name, at]) => ({ name, minutes: Math.round((now - at) / 60_000) }));
    for (const l of late) this.since.delete(l.name);
    return late;
  }

  clear(): void {
    this.since.clear();
  }
}

const listed = (late: ReadonlyArray<LateChild>): string => late.map((l) => `"${l.name}" (${l.minutes} minutes)`).join(", ");

/** What eris asks the agent when children are past the deadline. */
export const stallPrompt = (late: ReadonlyArray<LateChild>, quiet: string): string =>
  [
    "[eris turn]",
    `Stall check, from eris and not the user. These children have sent no report for this long: ${listed(late)}.`,
    "Call `list_agents` once. Each of them that is still `working` has stalled: tell the user its name, its issue and how long it has been silent, and that they can have you message it, or archive it and start again. Do neither yourself, and write no `eris-choice:` or `eris-door:` line.",
    `If none of them is \`working\`, reply with only \`${quiet}\` on its own line.`,
    "[end of eris turn]",
  ].join("\n");

/** What eris tells the user itself when the agent could not look. */
export const stallNotice = (late: ReadonlyArray<LateChild>, why: string): string => `No report from ${listed(late)}, and the agent could not check on ${late.length === 1 ? "it" : "them"} (${why}). Open ${late.length === 1 ? "that session" : "those sessions"} to see whether ${late.length === 1 ? "it has" : "they have"} stalled.`;
