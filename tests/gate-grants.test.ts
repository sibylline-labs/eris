/**
 * `isHumanGrant` at the contract seam: a grant with no visible text is no grant, whatever
 * invisible characters it is built from. The verb-level blank refusal shares the same predicate.
 */

import { describe, expect, it } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isBlankGrant, isHumanGrant, noErisYamlSkipBlocker } from "eris/gates-contract";

describe("isHumanGrant", () => {
  // admits: algorithmic: invisible-only strings must not pass as human grants; no type holds string content. Turns red if a grant of zero-width or control characters passes as a human grant: it renders
  // blank in a receipt comment yet would sign a skip. Observed at the predicate's return value.
  it("refuses grants with no visible text", () => {
    for (const blank of ["", "   ", "\t\n", "​", "​‌﻿", "\u0000\u0007", " ​\u0001 ", "⁠­", "\u034F\u2066"]) {
      expect(isHumanGrant(blank)).toBe(false);
      expect(isBlankGrant(blank)).toBe(true);
    }
    expect(isHumanGrant(undefined)).toBe(false);
  });

  // admits: algorithmic: the blank check must not swallow prose, padded or not. Turns red if the invisible-character check swallows real prose, with or without invisible padding.
  it("still accepts prose grants", () => {
    for (const prose of ["Dan asked: ship it", "​Dan asked: ship it​", "x"]) {
      expect(isHumanGrant(prose)).toBe(true);
      expect(isBlankGrant(prose)).toBe(false);
    }
  });

  // admits: algorithmic: doctrine and repo refusals must reject interior invisible format/control characters too, not only leading ones.
  it("keeps refusing doctrine and repo grants, including interior invisible format characters", () => {
    /** When interior zero-width, soft-hyphen, bidi, or control characters inside `doctrine:` or `repo:` bypass machine-grant classification, a machine-shaped string passes `isHumanGrant` — observed directly on `isHumanGrant`. */
    for (const machine of [
      "doctrine:rapid-prototype",
      "Doctrine:x",
      "​doctrine:x",
      "doc\u200Btrine:rapid-prototype",
      "doc\u00ADtrine:rapid-prototype",
      "doc\u2066trine:rapid-prototype",
      "repo:no-eris-yaml",
      "​repo:no-eris-yaml",
      "re\u200Bpo:no-eris-yaml",
      "re\uFEFFpo:no-eris-yaml",
    ]) {
      expect(isHumanGrant(machine)).toBe(false);
    }
  });

  // admits: boundary-io: empty roots and non-ENOENT stat errors (such as ENOTDIR) must fail closed on `noErisYamlSkipBlocker` rather than treating an unreadable manifest path as absent.
  it("fails closed in noErisYamlSkipBlocker on empty roots and non-ENOENT stat errors", () => {
    /** When `noErisYamlSkipBlocker` treats `[""]` or an `ENOTDIR`/`EACCES` stat failure as absent `eris.yaml`, `define-future` is skipped without verifying the checkout — observed on real filesystem paths. */
    expect(noErisYamlSkipBlocker([""], "define-future")).toContain("not inside a git repository");
    const dir = mkdtempSync(join(tmpdir(), "eris-grants-"));
    try {
      const regularFile = join(dir, "not-a-dir");
      writeFileSync(regularFile, "x\n");
      const err = noErisYamlSkipBlocker([regularFile], "define-future");
      expect(err).toContain("cannot verify");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
