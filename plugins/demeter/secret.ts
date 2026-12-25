/**
 * Where a connector's secret comes from: stdin when it is piped, else a prompt that echoes nothing. Never an argument,
 * which the shell history and the process list would keep.
 */

import { readFileSync } from "node:fs";
import * as Effect from "effect/Effect";
import * as Redacted from "effect/Redacted";
import { ErisError } from "@sibylline-labs/hera/cli";
import { CONNECTOR_SECRET_MAX } from "./contract";

const refused = (what: string): ErisError =>
  ErisError.usage("demeter-usage", {
    what: `${what}; nothing was sent`,
    fix: "Pipe the secret on stdin as one line, such as `pass show api-key | eris demeter connectors …`, or run it in a terminal and type it at the prompt.",
    docs: "docs/ERRORS.md#demeter-usage",
  });

/** One line typed on the terminal with no echo. Ctrl-C and Ctrl-D give it up. */
function hiddenLine(prompt: string): Promise<string | null> {
  const { stdin, stderr } = process;
  return new Promise((done) => {
    let typed = "";
    const end = (line: string | null): void => {
      stdin.off("data", onData);
      stdin.setRawMode(false);
      stdin.pause();
      stderr.write("\n");
      done(line);
    };
    const onData = (chunk: Buffer): void => {
      for (const char of chunk.toString("utf8")) {
        if (char === "\r" || char === "\n") return end(typed);
        if (char === "\u0003" || char === "\u0004") return end(null);
        typed = char === "\u007f" || char === "\b" ? typed.slice(0, -1) : typed + char;
      }
    };
    stderr.write(prompt);
    stdin.setRawMode(true);
    stdin.on("data", onData);
    stdin.resume();
  });
}

const liveSecret = async (): Promise<string | null> => (process.stdin.isTTY ? hiddenLine("Secret (not shown): ") : readFileSync(0, "utf8"));

/** The secret, without the one line ending a pipe adds. A refusal never quotes it. */
export const readSecret = (read: () => Promise<string | null> = liveSecret): Effect.Effect<Redacted.Redacted<string>, ErisError> =>
  Effect.tryPromise({ try: read, catch: () => refused("the secret could not be read from stdin") }).pipe(
    Effect.flatMap((raw) => {
      const secret = raw?.replace(/\r?\n$/, "") ?? "";
      if (secret === "") return Effect.fail(refused("no secret was given"));
      if (secret.length > CONNECTOR_SECRET_MAX) return Effect.fail(refused(`the secret is longer than ${CONNECTOR_SECRET_MAX} characters`));
      if (!/^[\x21-\x7e](?:[\x20-\x7e]*[\x21-\x7e])?$/.test(secret)) return Effect.fail(refused("the secret must be one line of printable ASCII with no spaces around it"));
      return Effect.succeed(Redacted.make(secret));
    }),
  );
