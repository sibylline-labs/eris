/** replace.ts — write over a file through a sibling temp file and a rename, keeping the file's mode. */
/** Replace `file`'s content. A failure leaves the original as it was, removes the temp file and throws. */
export declare function replaceKeepingMode(file: string, text: string): void;
