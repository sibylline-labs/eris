import { describe, expect, it } from "bun:test";
import { holderIn } from "../plugins/bus/pending-wait";

const sess = (pid: number, session_key?: string, patterns: string[] = []) => ({ pid, session_key, patterns });

describe("holderIn", () => {
  // admits: a pending --wait under a harness that detaches its shell (opencode-pty) never finds its
  // attached session and gives up after the attach grace; observed as an empty listing
  it("takes the sole session under the key when the ancestry misses, never for several, none or keyless", () => {
    const one = [sess(100, "ses_a", ["linear:issue:*"]), sess(200)];
    expect(holderIn(one, [900, 1], "ses_a")).toEqual({ pid: 100, subscribed: true });
    expect(holderIn(one, [900, 1], undefined)).toBeNull();
    expect(holderIn(one, [900, 1], "ses_x")).toBeNull();
    const two = [...one, sess(101, "ses_a")];
    expect(holderIn(two, [900, 1], "ses_a")).toBeNull();
    expect(holderIn(two, [101, 1], "ses_a")).toEqual({ pid: 101, subscribed: false });
  });
});
