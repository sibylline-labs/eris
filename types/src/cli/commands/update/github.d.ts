/**
 * github.ts — `eris update`'s only network code: the releases API of the build's
 * own repository, and the download of a release's assets.
 *
 * What it guarantees, and why each line is here:
 *
 *   - An asset is fetched through its API url (`assets[].url`) with
 *     `Accept: application/octet-stream`, never through `browser_download_url`:
 *     for a private repository the API url with a token answers (a redirect to
 *     storage) and the browser url answers 404.
 *   - The token (`GH_TOKEN`, else `GITHUB_TOKEN`) is read only when the API base
 *     is `https://api.github.com` or a loopback host (a test's server), so an
 *     `ERIS_UPDATE_API` naming any other host never receives it (`sendsToken`).
 *     It is sent only to the API's own origin. Redirects are followed by hand,
 *     so each hop is judged on its own:
 *     the redirect to storage carries no `Authorization` (storage rejects a
 *     request that has both a signature and a token), and an asset url on
 *     another host never receives it.
 *   - Each hop is one `HeraHttp.request`. HeraHttp buffers a reply under one
 *     deadline for the whole exchange, so the `fetch` it is given keeps the idle
 *     deadline, and hands a 2xx body to the caller chunk by chunk.
 *   - The API base is `https://api.github.com` unless `ERIS_UPDATE_API` names
 *     another (a GitHub Enterprise host, or a test's loopback server). It must be
 *     https, or http for a loopback host only, and carry no credentials: the
 *     bearer never travels in the clear to a host nobody chose.
 *   - Every request has an idle deadline, a redirect chain has a limit, and a body
 *     has a size limit, so a stalled or hostile server ends the command.
 *
 * It decides nothing about versions or files; that is src/cli/commands/update.ts.
 */
import { Refusal } from "./refusal";
export declare const DEFAULT_API = "https://api.github.com/";
export declare const MAX_TEXT_BYTES: number;
export declare const MAX_BINARY_BYTES: number;
/** A release tag as `build()` accepts one (src/build.ts). */
export declare const TAG: RegExp;
/** The API base from `ERIS_UPDATE_API`, or the default; null when it is not usable. */
export declare function parseApiBase(raw: string | undefined): URL | null;
/** Whether the token may go to `api`: GitHub's own API, or a loopback host on any scheme. */
export declare function sendsToken(api: URL): boolean;
/** Whether a download may follow a redirect (or list an asset) at `to`: https always, http only under a loopback `http:` API. */
export declare function allowedRedirect(api: URL, to: URL): boolean;
export interface Asset {
    readonly name: string;
    readonly url: URL;
}
export interface Release {
    readonly tag: string;
    readonly prerelease: boolean;
    readonly draft: boolean;
    readonly assets: readonly Asset[];
}
export interface GitHubOptions {
    readonly base: URL;
    /** Sent to `base`'s origin and nowhere else. */
    readonly token: string | undefined;
    /** `owner/name`. */
    readonly repo: string;
    readonly userAgent: string;
    /** How long the API may stay silent, in ms. */
    readonly apiTimeoutMs: number;
    /** How long a download may stay silent between two chunks, in ms. */
    readonly downloadTimeoutMs: number;
}
export declare class GitHub {
    private readonly o;
    constructor(o: GitHubOptions);
    private get host();
    private get api();
    private get releasesUrl();
    private unreachable;
    private apiError;
    /** The refusal for a non-success answer. `notFound` says what a 404 means for the request. */
    private refusal;
    private releaseNotFound;
    /**
     * One GET with redirects followed by hand. The `Authorization` header is set per
     * hop, for the API's origin only. The idle deadline restarts on every hop and on
     * every chunk. The reply of a success has had its body given to `onChunk`; the
     * reply of a failure is its status and headers.
     */
    private get;
    /** One exchange through `HeraHttp`, refusing a success body past `limit` bytes. */
    private hop;
    /** The latest release, or the one tagged `tag`. */
    release(tag: string | undefined): Promise<Release>;
    /** An asset's bytes, to `onChunk`, in order. */
    download(asset: Asset, limit: number, onChunk: (chunk: Uint8Array) => void): Promise<void>;
    /** An asset's text. */
    downloadText(asset: Asset): Promise<string>;
    private assetNotFound;
}
/** A release the repository does not have (or has only as a draft or prerelease). */
export declare function notFound(repo: string, tag: string | undefined, why?: string): Refusal;
