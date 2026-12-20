/**
 * connectors.ts: `eris demeter connectors <command>`, the outside services a run may call and how it signs in to each.
 *
 * Invariants:
 *  - A secret is read by `secret.ts` after the arguments decode and goes into one request body. No flag or operand takes
 *    one, and nothing prints one.
 *  - A connector covers every repo, or every kind of run, only when `--all-repos` or `--all-triggers` says so.
 *  - `test` prints its checks on stdout and exits 3 when one failed.
 */
import type { VerbContext } from "../../src/cli/gateway";
import { type DemeterConnectorView } from "./adapter";
import { type DemeterDeps } from "./call";
import { type SubOf } from "./verbs";
/**
 * The Google Cloud commands that make a `gcp_wif` connector's trust, one a line. The provider's condition names the org,
 * because every org shares the issuer. Empty when a value has an unexpected shape: no server text reaches a command
 * unless it matches.
 */
export declare function googleSetup(view: DemeterConnectorView): ReadonlyArray<string>;
export declare function runConnectors(sub: SubOf<"demeter connectors">, rest: string[], ctx: VerbContext, deps: DemeterDeps): Promise<number>;
