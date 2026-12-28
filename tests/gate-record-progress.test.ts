// admits: a gate record that waits on the gateway or git prints nothing, so a caller sees a hang.
// Red when timedStep stays silent past its threshold, or speaks on a fast step; observed on the
// lines handed to `progress` (the verb writes them to stderr).
import { expect, test } from "bun:test";
import { timedStep } from "../plugins/gate/record";

test("a step slower than the threshold is named while it runs and timed after", async () => {
  const lines: string[] = [];
  const out = await timedStep({ progress: (l) => lines.push(l) }, "the gateway", () => new Promise<number>((r) => setTimeout(() => r(7), 80)), 20);
  expect(out).toBe(7);
  expect(lines).toHaveLength(2);
  expect(lines[0]).toBe("gate record: waiting on the gateway...");
  expect(lines[1]).toMatch(/^gate record: the gateway took \d+\.\ds$/);
});

test("a fast step prints nothing, and a failing slow step still reports its time", async () => {
  const lines: string[] = [];
  await timedStep({ progress: (l) => lines.push(l) }, "fast", async () => 1, 50);
  expect(lines).toEqual([]);
  await expect(timedStep({ progress: (l) => lines.push(l) }, "slow", () => new Promise((_, rej) => setTimeout(() => rej(new Error("x")), 60)), 10)).rejects.toThrow("x");
  expect(lines).toHaveLength(2);
});
