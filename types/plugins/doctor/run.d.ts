/**
 * run.ts — `eris doctor` handler: parses flags through `bindRows`, runs usage
 * checks offline and (unless `--usage`) machine/org/repo checks with bounded
 * concurrency, optionally applies safe `--fix` repairs, and emits text or JSON.
 */
import { type VerbHandler } from "../../src/cli/gateway";
export declare const runDoctor: VerbHandler;
