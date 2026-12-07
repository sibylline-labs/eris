/**
 * The PID chain `eris bus subscribe` / `ack` bind through: `ancestry` walks a
 * `ps -Ao pid=,ppid=` snapshot (Hera `psSnapshot`'s `Map<ppid, pid[]>`) from a PID up to 1.
 */

import { describe, expect, it, setDefaultTimeout } from "bun:test";
import { ANCESTRY_MAX, ancestry, ownAncestry } from "../plugins/bus/ancestry";

// Spawns through the SDK runner; bun resets the default timeout per file.
setDefaultTimeout(60_000);

/** A `Map<ppid, pid[]>` from `[pid, ppid]` pairs, the shape `psSnapshot` returns. */
function byParent(pairs: readonly (readonly [number, number])[]): Map<number, number[]> {
  const map = new Map<number, number[]>();
  for (const [pid, ppid] of pairs) map.set(ppid, [...(map.get(ppid) ?? []), pid]);
  return map;
}

const LONG_CHAIN = byParent(Array.from({ length: 100 }, (_, i) => [i + 2, i + 1] as const));

describe("ancestry", () => {
  // admits: a walk that drops, reorders or overruns a hop binds subscribe/ack to the wrong
  // session (or loops forever on a ps race); the inversion is runtime data, no type sees it
  it.each([
    ["a chain up to pid 1", byParent([[1, 0], [100, 1], [200, 100], [300, 200]]), 300, [300, 200, 100, 1]],
    ["a pid absent from the snapshot", byParent([[100, 1]]), 999, [999]],
    ["a parent that is missing mid-chain", byParent([[300, 200]]), 300, [300, 200]],
    ["a cycle stops at the repeat", byParent([[5, 6], [6, 5]]), 5, [5, 6]],
    ["ppid 0 is not a pid (a root other than 1, e.g. kthreadd)", byParent([[2, 0], [300, 2]]), 300, [300, 2]],
  ] as const)("%s", (_name, map, pid, expected) => {
    expect(ancestry(pid, map)).toEqual([...expected]);
  });

  // admits: a deep or corrupt chain yields more PIDs than the local protocol's ancestry field
  // admits (1–64), so every subscribe from it is refused as bad_request
  it("stops at the hop cap", () => {
    const chain = ancestry(101, LONG_CHAIN);
    expect(chain).toHaveLength(ANCESTRY_MAX);
    expect(chain[0]).toBe(101);
    expect(chain[ANCESTRY_MAX - 1]).toBe(101 - ANCESTRY_MAX + 1);
  });

  // admits: psSnapshot's real output (columns, ordering) differs from what the walk assumes, so the
  // live chain never reaches the harness's PID; only executing ps observes it
  it("reads this process's own chain from the live process table", () => {
    const chain = ownAncestry();
    expect(chain.slice(0, 2)).toEqual([process.pid, process.ppid]);
  });
});
