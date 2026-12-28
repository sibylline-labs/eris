/**
 * shape.ts — the evidence a passing receipt must carry for gates whose verdict alone proves too
 * little. A merged change is not done until it is live: a `zero-downtime` receipt names both skew
 * directions and what enforces the deploy order, a `first-contact` receipt names one real delivery
 * from the real sender, and a `deployed` receipt ties every deployed version to the merge plus a
 * smoke pass.
 *
 * Lines come from the receipt's text evidence and its artifact, trimmed of a list bullet and
 * backticks, keys matched case-insensitively at the line start. A gate with no shape here is
 * judged on its verdict alone.
 */
/** The gate that says what merged is what runs: the issue's last door. */
export declare const DEPLOYED = "deployed";
/** The gate a declared ingress owes at the `deployed` door, whatever the user-impact class. */
export declare const FIRST_CONTACT = "first-contact";
/** The evidence line that declares a new public ingress on any receipt of the issue. */
export declare const INGRESS_LINE: RegExp;
/** The gate a declared replacement owes on the pre-merge floor, whatever the user-impact class. */
export declare const PARITY = "parity";
/** The evidence line that declares a replaced target (or `none <reason>`, `none; <reason>`, etc.) on a gate's latest receipt. */
export declare const REPLACES_LINE: RegExp;
/** Comparison modes accepted on a passing `parity` receipt. */
export declare const PARITY_MODES: readonly ["identical", "redesign"];
/** How a deploy order is enforced: a deploy-path preflight, a caller-side fallback, or one atomic deploy unit. */
export declare const ENFORCEMENTS: readonly ["preflight", "fallback", "atomic"];
/** Whether a `replaces:` value is an explicit non-replacement declaration (`none <reason>`, `none; <reason>`, or `none (<why>)`), never bare `none`. */
export declare function isReplacesNone(value: string): boolean;
/** Every candidate line: the text evidence, then the artifact's lines. */
export declare function evidenceLines(texts: ReadonlyArray<string>, bytes?: Uint8Array): string[];
/** Why a passing receipt for `gate` lacks its shape, or null (met, or the gate has no shape). */
export declare function shapeGap(gate: string, texts: ReadonlyArray<string>, bytes?: Uint8Array): string | null;
