/**
 * ladder.ts — the pure door-class ladder contract: `DoorLadder` Schema, default rungs, and
 * `doorRung` evaluation (R0 human-before, R1 human-after, R2 auto). Zero filesystem I/O.
 */
import { type HeraSchemaError } from "@sibylline-labs/hera/schema";
import type * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { type DoctrinePolicy, type Rung, type UClass } from "./policy";
export declare const DoorLadder: Schema.Struct<{
    readonly ladder: Schema.optionalKey<Schema.String>;
    readonly classes: Schema.$Record<Schema.String, Schema.Literals<readonly ["R0", "R1", "R2"]>>;
}>;
export type DoorLadder = typeof DoorLadder.Type;
/** Synchronously decode `input` against `DoorLadder` through `HeraSchema`. */
export declare const decodeDoorLadder: (input: unknown) => Result.Result<DoorLadder, HeraSchemaError>;
/** The rung of a door the ladder does not name and no U-class decides (`all`): human-after. */
export declare const DEFAULT_RUNG: Rung;
/**
 * The rung of a U-class the ladder does not name: U0/U1 two-way work is auto (R2), so it reads as
 * needing no human; U2/U3 stay human-after. `U_CLASS_CEILING` still caps each.
 */
export declare const DEFAULT_RUNGS: Readonly<Record<UClass, Rung>>;
/** The gate a human pre-signs an R0 class with. */
export declare const DOOR_SIGNOFF = "door-signoff";
/** The gate whose passing receipt marks the issue a bleed-reducing fix, so the posture's `lifts` apply. */
export declare const BLEED_REDUCING = "bleed-reducing";
/** What each rung asks of a human. */
export declare const RUNG_MEANS: Readonly<Record<Rung, string>>;
export interface DoorRung {
    /** The rung in force. */
    readonly rung: Rung;
    /** The door class it decided for: `U<n>` or `U<n>:<crossing>`. */
    readonly door: string;
    /** The rung the ladder states (or the default) before any cap. */
    readonly stated: Rung;
    readonly cappedBy?: string;
    readonly liftedBy?: string;
}
export interface DoorRungInput {
    readonly ladder: DoorLadder | null;
    readonly policy: DoctrinePolicy | null | undefined;
    readonly posture: string | undefined;
    readonly u: UClass;
    readonly crossings: ReadonlyArray<string>;
    readonly bleedReducing: boolean;
}
/** The rung `u` sits on for each distinct crossing in `crossings`, sorted (none: the bare class). */
export declare function doorRungs(input: DoorRungInput): DoorRung[];
/** The strictest rung `u` sits on across `crossings` (none: the bare class). */
export declare function doorRung(input: DoorRungInput): DoorRung;
