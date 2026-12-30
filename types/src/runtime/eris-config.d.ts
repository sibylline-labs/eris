/**
 * eris-config.ts — reads `eris.config.ts`, the typed form of a repo's eris manifest, and names the
 * manifest files a directory may hold.
 *
 * The file is TypeScript for the author's editor and `tsc` alone. eris reads it as text: imports are
 * skipped, and the default export must be one literal, bare or wrapped in `defineConfig(...)`.
 *
 * Invariants:
 *  - Nothing in the file runs. A value the reader cannot take from the text (an identifier, a call, a
 *    spread, a template substitution) is refused with its line, never guessed or dropped.
 *  - A directory holds one manifest. Both files in one directory is a refusal: whichever was read,
 *    the other would be ignored without a word.
 */
export declare const ERIS_CONFIG_TS = "eris.config.ts";
export declare const ERIS_YAML = "eris.yaml";
/** The manifest files eris reads, in the order they are looked for. */
export declare const MANIFEST_FILES: readonly ["eris.config.ts", "eris.yaml"];
export type ManifestFileName = (typeof MANIFEST_FILES)[number];
export declare const TWO_MANIFESTS = "eris.config.ts and eris.yaml are in the same directory; keep one";
/** A literal as written, with the 1-based line it starts on. */
export type ConfigNode = {
    readonly kind: "object";
    readonly line: number;
    readonly members: readonly ConfigMember[];
} | {
    readonly kind: "array";
    readonly line: number;
    readonly items: readonly ConfigNode[];
} | {
    readonly kind: "scalar";
    readonly line: number;
    readonly value: string | number | boolean | null;
};
export interface ConfigMember {
    readonly key: string;
    readonly line: number;
    readonly value: ConfigNode;
}
export type ErisConfigRead = {
    readonly ok: true;
    readonly node: ConfigNode;
} | {
    readonly ok: false;
    readonly line: number;
    readonly error: string;
};
/** The literal an `eris.config.ts` exports, or the first thing in it that cannot be read as one. */
export declare function readErisConfig(text: string): ErisConfigRead;
/** A literal as the plain value it writes. */
export declare function configValue(node: ConfigNode): unknown;
/** A manifest's text as a plain value, by its file name. Throws an `Error` that says why it does not parse. */
export declare function parseManifestText(name: ManifestFileName, text: string): unknown;
/** What `parseManifestText` says a file that failed is not. */
export declare const manifestSyntax: (name: string) => string;
