/**
 * When the code of a vendored bus contract file no longer matches its pin: a hand edit to
 * `packages/bus-contract/src`, or a refresh that skipped `scripts/vendor-bus-contract.ts`. Observed by
 * hashing each file's code with comments removed against `packages/bus-contract/vendored.json`, whose
 * source digest the script wrote equal to the vendored one (the code is the source's; only prose differs).
 */

import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { VENDORED, codeDigest } from "../scripts/vendor-bus-contract";

const pin = JSON.parse(readFileSync("packages/bus-contract/vendored.json", "utf8")) as { source_code_sha256: Record<string, string>; code_sha256: Record<string, string> };

describe("packages/bus-contract pin", () => {
  // admits: a vendored file's code changed by hand or went stale against the service's source, so a hub envelope or frame decodes differently here than it was sent.
  it.each(VENDORED)("$name carries the pinned code", ({ name }) => {
    expect(codeDigest(readFileSync(`packages/bus-contract/src/${name}.ts`, "utf8"))).toBe(pin.code_sha256[name]!);
    expect(pin.code_sha256[name]).toBe(pin.source_code_sha256[name]!);
  });
});
