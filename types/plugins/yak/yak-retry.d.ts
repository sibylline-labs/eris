/**
 * yak-retry.ts — `eris yak retry <observation-id>`: requeue one failed observation
 * over `POST /v1/yaks/observations/:id/retry`. Loaded only when it dispatches
 * (the manifest is ./index.ts).
 *
 * Invariants:
 *   - Authorisation is the server's: an org admin may requeue, anyone else is
 *     answered 403 `admin_required`. The role is never pre-checked here.
 *   - The id is validated before it enters the path, and the request goes only
 *     to the url and bearer `resolveEndpoint` returns for the selected org.
 *   - A row that is not `failed` is left as it is and the server says so
 *     (`requeued: false`); that is an answer, exit 0, not a refusal.
 *   - Every failure is the failure block on stderr, nothing on stdout, exit 1.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type AdminDeps } from "./yak-admin";
export type YakRetrySlug = "yak-retry-missing-id" | "yak-retry-not-found" | "yak-retry-admin-required" | "yak-retry-unavailable";
export declare function runRetry(args: string[], ctx: VerbContext, deps?: AdminDeps): Promise<number>;
