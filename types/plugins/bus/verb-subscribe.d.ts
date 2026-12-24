/**
 * verb-subscribe.ts — `eris bus subscribe <subject|glob|!subject>... [--preset tpm|tpm-intake] [--where|--exclude <clause>]...
 * [--type|--exclude-type <t,...>]... [--from-now] [--session <pid>] [--session-key <key>]`: expand the flags into canonical filter terms (`subscription-filter.ts`), then register each term, in order, on the first session in this
 * process's ancestry (or `--session`'s) under exactly `--session-key` (or the keyless one). stdout
 * is `<pid>\t<pattern>` per pattern for the session it bound to; the daemon then pushes every stored
 * unhandled match (the newest 100) and every new one to that session. The first refusal stops the
 * run: patterns bound before it stay bound.
 */
import type { VerbContext } from "../../src/cli/gateway";
/** Whether `written` is a subject glob (a prefix ending in its only `*`), the kind that would replay a whole stream. */
export declare function isGlobTerm(written: string): boolean;
/** The positional terms (as typed when they do not parse, for the daemon to refuse), then each filter flag's term, canonical, deduped; or the first flag term refused. */
export declare function termsOf(pos: readonly string[], flags: {
    readonly where?: readonly string[];
    readonly exclude?: readonly string[];
    readonly type?: readonly string[];
    readonly excludeType?: readonly string[];
    readonly preset?: readonly string[];
}): {
    readonly terms: string[];
} | {
    readonly refused: string;
};
export declare function runBusSubscribe(args: string[], ctx: VerbContext): Promise<number>;
