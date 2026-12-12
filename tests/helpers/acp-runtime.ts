/**
 * acp-runtime.ts — a stand-in for `opencode acp` on stdio, for tests of `eris acp`: the in-memory
 * `FakeAcpBackend` (plugins/acp/fakes.ts) with its peer on this process's stdin and stdout.
 *
 * Its model list is `vendor/fast-1` (current), `vendor/deep-2` and `other/deep-2`; efforts `low` and
 * `high`; it takes `additionalDirectories`. A turn answers with one line of JSON naming the model the
 * session is on, how many blocks the prompt had, any extra directories it was opened with and any
 * `CLAUDE_CODE_EXECUTABLE` it runs under, then `eris-stage: implement` split across chunks mid-word,
 * then `done.` With `FAKE_ACP_SAY` set it says that instead, in 7-character chunks, and runs `FAKE_ACP_RUN`
 * first when that is set too; with `FAKE_ACP_ECHO` it first says each `[eris turn]` block it was sent. It exits once stdin ends and every request has an answer.
 */

import { createInterface } from "node:readline";
import { FakeAcpBackend } from "../../plugins/acp/fakes";

const option = (id: string, category: string, values: string[]) => ({ id, name: id, category, type: "select", currentValue: values[0]!, options: values.map((value) => ({ value, name: value })) });

const backend = new FakeAcpBackend({
  name: "fake-runtime",
  configOptions: [option("model", "model", ["vendor/fast-1", "vendor/deep-2", "other/deep-2"]), option("effort", "thought_level", ["low", "high"])],
  sessionCapabilities: { additionalDirectories: {} },
  onPrompt: async (t) => {
    const s = backend.sessions.get(t.sessionId)!;
    const current = (id: string) => s.configOptions.find((o) => o.id === id)!.currentValue;
    const say = (text: string) => t.update({ sessionUpdate: "agent_message_chunk", messageId: "m1", content: { type: "text", text } });
    const scripted = process.env.FAKE_ACP_SAY;
    if (scripted !== undefined) {
      if (process.env.FAKE_ACP_ECHO !== undefined) for (const b of t.prompt.prompt) if (b.text?.startsWith("[eris turn]")) say(`${b.text}\n`);
      if (process.env.FAKE_ACP_RUN !== undefined) Bun.spawnSync(["sh", "-c", process.env.FAKE_ACP_RUN]);
      for (let at = 0; at < scripted.length; at += 7) say(scripted.slice(at, at + 7));
      return "end_turn";
    }
    const dirs = s.opened.additionalDirectories;
    say(`${JSON.stringify({ model: current("model"), effort: current("effort"), blocks: t.prompt.prompt.length, first: t.prompt.prompt[0]?.text?.slice(0, 15), dirs, cce: process.env.CLAUDE_CODE_EXECUTABLE })}\n`);
    for (const piece of ["eris-st", "age: impl", "ement\n", "done."]) say(piece);
    return "end_turn";
  },
});

let open = 0;
let ended = false;
const out = { receive: async (line: string) => void process.stdout.write(`${line}\n`) };
backend.peer.other = out;
const lines = createInterface({ input: process.stdin });
lines.on("line", (line) => {
  open++;
  void backend.peer.receive(line).finally(() => {
    // An answer is sent on a microtask after the handler settles.
    setTimeout(() => {
      open--;
      if (ended && open === 0) process.exit(0);
    }, 50);
  });
});
lines.on("close", () => {
  ended = true;
  if (open === 0) process.exit(0);
});
