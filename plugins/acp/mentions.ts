/**
 * mentions.ts — turns the Linear issue keys an agent writes into plain Linear URLs, which Linear's agent
 * UI renders as clickable issue chips; a key left in backticks renders as a grey code span.
 *
 * Invariants:
 *  - nothing is rewritten until the session's workspace slug is known from a Linear URL in the prompt;
 *  - text inside a fenced code block is never touched, and a key inside a longer inline code span
 *    (`git switch ABC-1`) is left as written: only a span that is exactly one key becomes a URL;
 *  - a key that is already part of a URL or a markdown link, or whose prefix is a standard that is not a
 *    team (`UTF-8`, `SHA-256`), is left as written;
 *  - the rewriter holds back only the unfinished tail of the line it is in, so a key split across two
 *    streamed chunks is rewritten whole and no text is lost or reordered.
 */

const WORKSPACE_URL = /https:\/\/linear\.app\/([A-Za-z0-9_-]{1,64})\/(?:issue|project|initiative|document|team)\//;

/** The workspace slug a prompt's Linear URLs name, or undefined. */
export function workspaceIn(text: string): string | undefined {
  return WORKSPACE_URL.exec(text)?.[1];
}

/** Prefixes that read as an issue key and are not one. */
const NOT_A_TEAM = new Set(["UTF", "SHA", "ISO", "RFC", "CVE", "AES", "RSA", "TLS", "SSL", "MD", "CRC", "GPT", "PRD", "NFR", "UTC", "GMT", "IPV", "ECMA", "BIP", "EIP", "ERC", "HTTP", "TCP", "UDP", "SQL", "ES"]);

const TRACKER = "https://linear.app";
const KEY = "[A-Z][A-Z0-9]{1,9}-\\d{1,7}";
const CODE_SPAN = /`[^`\n]*`/g;
const ONLY_KEY = new RegExp(`^\`(${KEY})\`$`);
/** A key not glued to a word, a path, a link or a longer key. */
const BARE_KEY = new RegExp(`(^|[^\\w/.\\[#@:-])(${KEY})(?![\\w\\]/-])`, "g");

const FENCE = /^\s*(```|~~~)/;

export class LinearMentions {
  private held = "";
  private fenced = false;
  private slug: string | undefined;

  /** True once a workspace is known: the rewriter has something to do. */
  get active(): boolean {
    return this.slug !== undefined;
  }

  setWorkspace(slug: string | undefined): void {
    if (slug !== undefined) this.slug = slug;
  }

  /** `text` rewritten up to its last settled point; the unfinished tail waits for the next push or `flush`. */
  push(text: string): string {
    if (this.slug === undefined) return this.held === "" ? text : this.flush() + text;
    const all = this.held + text;
    this.held = "";
    const lastNl = all.lastIndexOf("\n");
    const done = all.slice(0, lastNl + 1);
    const tail = all.slice(lastNl + 1);
    let out = done === "" ? "" : this.lines(done);
    if (tail === "") return out;
    // A line that may be a fence is held whole; any other line is held from its last space on.
    const head = tail.trimStart();
    const mayFence = head === "" || head.startsWith("`") || head.startsWith("~");
    if (mayFence && !/\s/.test(head.slice(1))) {
      this.held = tail;
      return out;
    }
    const cut = Math.max(tail.lastIndexOf(" "), tail.lastIndexOf("\t")) + 1;
    out += this.fenced ? tail.slice(0, cut) : this.rewrite(tail.slice(0, cut));
    this.held = tail.slice(cut);
    return out;
  }

  /** What was held when the message ended. */
  flush(): string {
    const rest = this.held;
    this.held = "";
    const out = rest === "" ? "" : this.slug === undefined || this.fenced || FENCE.test(rest) ? rest : this.rewrite(rest);
    this.fenced = false;
    return out;
  }

  private lines(block: string): string {
    return block
      .split("\n")
      .map((raw, i, all) => {
        const line = i === all.length - 1 ? raw : `${raw}\n`;
        if (FENCE.test(line)) {
          this.fenced = !this.fenced;
          return line;
        }
        return this.fenced ? line : this.rewrite(line);
      })
      .join("");
  }

  private url(key: string): string | null {
    return NOT_A_TEAM.has(key.slice(0, key.indexOf("-"))) ? null : `${TRACKER}/${this.slug}/issue/${key}`;
  }

  private rewrite(text: string): string {
    const spans = [...text.matchAll(CODE_SPAN)];
    let out = "";
    let at = 0;
    const plain = (s: string): string => s.replace(BARE_KEY, (all, lead: string, k: string) => { const u = this.url(k); return u === null ? all : lead + u; });
    for (const m of spans) {
      out += plain(text.slice(at, m.index));
      const only = ONLY_KEY.exec(m[0]);
      out += only === null ? m[0] : (this.url(only[1]!) ?? m[0]);
      at = m.index + m[0].length;
    }
    return out + plain(text.slice(at));
  }
}
