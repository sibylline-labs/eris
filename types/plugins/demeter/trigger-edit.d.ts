/**
 * trigger-edit.ts: `eris demeter triggers update`, a whole-spec replace built from the trigger as read.
 *
 * Invariants:
 *  - A field no flag names goes back exactly as read, one this build does not know included.
 *  - The PUT carries the version read, so an edit someone else saved in between is refused, not overwritten.
 *  - An edit never leaves a trigger that cannot fire, or one that lost the only thing narrowing it.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type DemeterAdapterShape } from "./adapter";
/** A Linear label id as the trigger contract takes it: a lowercase UUID. */
export declare const LABEL_ID: RegExp;
export declare const UpdateTriggerArgs: Schema.Struct<{
    readonly id: Schema.String;
    readonly name: Schema.optionalKey<Schema.String>;
    readonly repo: Schema.optionalKey<Schema.String>;
    readonly preset: Schema.optionalKey<Schema.Literals<readonly ["yak-backlog-pickup", "logfire-alert-triage"]>>;
    readonly eventTypes: Schema.$Array<Schema.Literals<readonly ["linear.issue", "logfire.alert"]>>;
    readonly subjects: Schema.$Array<Schema.String>;
    readonly labels: Schema.$Array<Schema.String>;
    readonly labelsNone: Schema.$Array<Schema.String>;
    readonly team: Schema.optionalKey<Schema.String>;
    readonly actions: Schema.$Array<Schema.String>;
    readonly cooldown: Schema.optionalKey<Schema.String>;
    readonly attest: Schema.optionalKey<Schema.Literals<readonly ["on", "off"]>>;
    readonly clear: Schema.$Array<Schema.Literals<readonly ["subjects", "labels", "labels-none", "actions"]>>;
    readonly dryRun: Schema.Boolean;
}>;
export declare const updateTrigger: (api: DemeterAdapterShape, a: {
    readonly id: string;
    readonly labels: readonly string[];
    readonly subjects: readonly string[];
    readonly clear: readonly ("labels" | "subjects" | "labels-none" | "actions")[];
    readonly dryRun: boolean;
    readonly actions: readonly string[];
    readonly eventTypes: readonly ("linear.issue" | "logfire.alert")[];
    readonly labelsNone: readonly string[];
    readonly name?: string | undefined;
    readonly repo?: string | undefined;
    readonly preset?: "yak-backlog-pickup" | "logfire-alert-triage" | undefined;
    readonly team?: string | undefined;
    readonly cooldown?: string | undefined;
    readonly attest?: "on" | "off" | undefined;
}, note: (line: string) => void) => Effect.Effect<{
    readonly trigger_id: string;
    readonly trigger: {
        readonly [x: string]: unknown;
        readonly name: string;
        readonly repo: string;
        readonly preset: string;
        readonly enabled: boolean;
    };
    readonly created_at: string;
    readonly updated_at: string;
} | {
    dry_run: true;
    changes: readonly import("./edit").Change[];
}, import("@sibylline-labs/hera/cli").ErisError, never>;
