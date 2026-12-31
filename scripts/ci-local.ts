/**
 * Compatibility wrapper: `scripts/ci.ts` is the single verification authority.
 *
 *   bun scripts/ci-local.ts [--all | --only <gate,...> | --skip <gate,...> | --list | --help]
 */

import { ALL_CI_GATES, main, parseCiArgs, remoteDelegation, SERIAL_CI_GATES, SUITE_COMMAND, type CiGateName, type GateOutput, type ParsedCiArgs } from "./ci";

export { ALL_CI_GATES, main, parseCiArgs, remoteDelegation, SERIAL_CI_GATES, SUITE_COMMAND, type CiGateName, type GateOutput, type ParsedCiArgs };

if (import.meta.main) process.exit(await main(process.argv.slice(2)));
