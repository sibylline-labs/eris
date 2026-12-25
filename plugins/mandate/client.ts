/**
 * client.ts — the mandate client a distribution's own verbs spend, mint and revoke through, as
 * `mandateClient()` in `eris/sdk` loads it: the adapter and its gateway layer, the confined handle
 * readers, the presenting-session resolver and the `eris login` layer.
 *
 * Invariants:
 *  - It loads Effect and Hera, so it is reached only by a dynamic import from handler code.
 *  - It re-exports and adds nothing: a handle is still read in handle.ts and unwrapped in gateway.ts.
 */

export {
  MANDATES_PATH,
  MANDATE_USE_CODES,
  MandateAdapter,
  gatewayMandate,
  isMandateUseCode,
  loginBearer,
  mandateUseRefusalSlug,
  toErisError,
} from "./adapter";
export { hasSecretPrefix, liveLayer, resolveMandateSession, safeSessionArg, scrubDiagnostic } from "./common";
export { mandateHandleFromInput, requireMandateHandle } from "./handle";
