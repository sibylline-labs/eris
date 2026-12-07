/**
 * The in-process loopback gateway for the suites of verbs that call one. Every request is recorded and
 * answered by the test's `answer`; the recorded requests are the assertion surface, so "sent nothing"
 * is read from the server's side of the wire. Answering `null` destroys the socket with no status
 * line: a transport failure as the client sees one.
 */

import { createServer, type Server } from "node:http";

export interface Recorded {
  method: string;
  path: string;
  authorization: string;
  contentType: string;
  body: string;
  /** The body's bytes, for a binary upload `body` would mangle. Non-enumerable: deep-equal assertions on requests ignore it. */
  raw?: Buffer;
  /** Every request header, lowercased. Non-enumerable, like `raw`. */
  headers?: Record<string, string>;
}

export interface Answer {
  status: number;
  body: string;
  /** Response headers beyond the fixed content-type and connection (a 429's `retry-after`). */
  headers?: Record<string, string>;
  /** Hold the reply this long: a slow upstream, for latency tests. */
  delayMs?: number;
}

export interface Registry {
  url: string;
  requests: Recorded[];
  close(): Promise<void>;
}

export async function startRegistry(answer: (r: Recorded) => Answer | null | Promise<Answer | null>): Promise<Registry> {
  const requests: Recorded[] = [];
  const server: Server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", async () => {
      const rec: Recorded = {
        method: req.method ?? "",
        path: req.url ?? "",
        authorization: String(req.headers.authorization ?? ""),
        contentType: String(req.headers["content-type"] ?? ""),
        body: Buffer.concat(chunks).toString("utf8"),
      };
      Object.defineProperty(rec, "raw", { value: Buffer.concat(chunks), enumerable: false });
      Object.defineProperty(rec, "headers", { value: Object.fromEntries(Object.entries(req.headers).map(([k, v]) => [k, String(v)])), enumerable: false });
      requests.push(rec);
      const a = await answer(rec);
      if (a === null) {
        req.socket.destroy();
        return;
      }
      const reply = () => {
        res.writeHead(a.status, { "content-type": "application/json", connection: "close", ...(a.headers ?? {}) });
        res.end(a.body);
      };
      if (a.delayMs !== undefined && a.delayMs > 0) setTimeout(reply, a.delayMs);
      else reply();
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    requests,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** A recorded request's path and query string ("" when none), apart. */
export function pathAndQuery(r: Recorded): { path: string; query: string } {
  const at = r.path.indexOf("?");
  return at < 0 ? { path: r.path, query: "" } : { path: r.path.slice(0, at), query: r.path.slice(at + 1) };
}
