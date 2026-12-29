/**
 * A `bun test --preload` that records every string the two test files hand to the scanner and the redactor, so the
 * parity corpus is exactly what those tests exercise, runtime-assembled secrets included. Writes JSON to $CAPTURE_OUT.
 */
import { afterAll, mock } from "bun:test";
import { writeFileSync } from "node:fs";

const src = `${import.meta.dir}/../../../packages/outbound-scan/src`;
const seen = new Set<string>();
const note = (v: unknown): void => {
  if (typeof v === "string") seen.add(v);
  else if (Array.isArray(v)) v.forEach(note);
  else if (v !== null && typeof v === "object") for (const [k, x] of Object.entries(v)) (note(k), note(x));
};
const tap = <A extends unknown[], R>(f: (...a: A) => R) => (...a: A): R => (note(a[0]), f(...a));

const redact = { ...(await import(`${src}/redact.ts`)) };
const scan = { ...(await import(`${src}/scan.ts`)) };
const index = { ...(await import(`${src}/index.ts`)) };
const redactTapped = { ...redact, redact: tap(redact.redact), redactDeep: tap(redact.redactDeep) };
const scanTapped = { ...scan, scanSecrets: tap(scan.scanSecrets), scanStrings: tap(scan.scanStrings), prepareOutbound: tap(scan.prepareOutbound) };
mock.module(`${src}/redact.ts`, () => redactTapped);
mock.module(`${src}/scan.ts`, () => scanTapped);
mock.module(`${src}/index.ts`, () => ({ ...index, ...redactTapped, ...scanTapped }));
afterAll(() => writeFileSync(process.env.CAPTURE_OUT!, JSON.stringify([...seen])));
