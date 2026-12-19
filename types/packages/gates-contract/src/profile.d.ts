/**
 * profile.ts — the gate list a work profile requires, and the `--profiles` file that names them.
 *
 * The built-ins are the two work profiles, spine and deep. `--profiles <file>` reads a YAML map
 * instead: an entry is a list of required gates, `<profile>: [<gate>, ...]`, or
 * `<profile>: { require: [...], forbid: [...] }`, where a forbidden gate is one a run must never
 * record. Names are kebab-case. Which gates a doctrine turns off is not decided here.
 */
import * as Schema from "effect/Schema";
import type { GateProfile } from "./doctrine";
import { type Outcome } from "./failure";
/** The gates a run must record, and the gates it must never record. */
export type Profile = GateProfile;
export declare const BUILTIN_PROFILES: Readonly<Record<string, Profile>>;
export declare const GateName: Schema.String;
/** Work and close profiles: `<name>: [<gate>, ...]` or `<name>: { require, forbid }` (`--profiles`). */
export declare const GateProfiles: Schema.$Record<Schema.String, Schema.Union<readonly [Schema.NonEmptyArray<Schema.String>, Schema.Struct<{
    readonly require: Schema.NonEmptyArray<Schema.String>;
    readonly forbid: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>]>>;
export type GateProfiles = typeof GateProfiles.Type;
/** One profile entry as a `Profile`: the list form requires its gates and forbids none. */
export declare function gateProfileOf(entry: GateProfiles[string]): Profile;
/** Every entry of `profiles` as a `Profile`. */
export declare function gateProfilesOf(profiles: GateProfiles): Record<string, Profile>;
/** The profiles in force: `file`'s when given, else the built-ins. */
export declare function readProfiles(file: string | undefined): Outcome<Readonly<Record<string, Profile>>>;
