/**
 * sanitizer.ts — AcpSanitizer, the one funnel every ACP frame passes before it leaves the process
 * anywhere but the stdio peer it was meant for: a trace file, a thought chunk shown to a user, a
 * gate receipt, a pull request comment.
 *
 * Two modes, per the redaction policy:
 *  - `trace`: scrub in place and keep going. Header values, secret-named fields, every gitleaks hit
 *    and every redaction class become markers; the frame's shape is kept so the trace still reads.
 *  - `outbound`: fail closed. A gitleaks hit refuses the write and names the field and rule, never
 *    the text; with none, the redaction classes run (eris/outbound-scan `prepareOutbound`).
 *
 * Invariants:
 *  - Nothing this module returns carries a matched secret, and a refusal names only field paths and
 *    rule ids.
 *  - A frame is walked whole, so a field a host adds later is scrubbed without being named here.
 */

import { type Outbound, prepareOutbound, redact, secretRules } from "eris/outbound-scan";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import * as Result from "effect/Result";
import { AcpFrame } from "./contract";

/** A key whose value is a credential by name. */
export const SECRET_FIELD = /token|secret|password|passwd|authorization|cookie|credential|api[_-]?key|bearer/i;
/** The marker a value scrubbed by name, header or gitleaks rule becomes. */
export const ACP_REDACTED = "«redacted:acp»";

/** How many values a scrub replaced, by reason. */
export interface ScrubCounts {
  readonly field: number;
  readonly header: number;
  readonly secret: number;
  readonly classes: number;
}

export interface Scrubbed<T> {
  readonly value: T;
  readonly counts: ScrubCounts;
}

const decodeFrame = HeraSchema.decodeResult(AcpFrame);

/** `value` with every credential replaced; its shape is unchanged. */
function scrub<T>(value: T): Scrubbed<T> {
  const counts = { field: 0, header: 0, secret: 0, classes: 0 };
  const text = (s: string): string => {
    if (secretRules(s).length > 0) {
      counts.secret++;
      return ACP_REDACTED;
    }
    const r = redact(s);
    if (r.text !== s) counts.classes++;
    return r.text;
  };
  const walk = (v: unknown, key: string | undefined): unknown => {
    if (typeof v === "string") {
      if (key !== undefined && SECRET_FIELD.test(key)) {
        counts.field++;
        return ACP_REDACTED;
      }
      return text(v);
    }
    if (Array.isArray(v)) {
      if (key === "headers") {
        return v.map((h) => {
          if (h !== null && typeof h === "object" && "value" in h) {
            counts.header++;
            return { ...(h as Record<string, unknown>), value: ACP_REDACTED };
          }
          return walk(h, undefined);
        });
      }
      return v.map((x) => walk(x, undefined));
    }
    if (v !== null && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x, k)]));
    return v;
  };
  return { value: walk(value, undefined) as T, counts };
}

export const AcpSanitizer = {
  /** A frame for a trace or a log: scrubbed in place, never refused. */
  trace<T>(frame: T): Scrubbed<T> {
    return scrub(frame);
  },

  /** A frame from the wire, scrubbed for a trace: a line that is not a frame keeps only its length. */
  traceLine(line: string): Scrubbed<unknown> {
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { value: { unparsed: true, bytes: line.length }, counts: { field: 0, header: 0, secret: 0, classes: 0 } };
    }
    const decoded = decodeFrame(parsed);
    return Result.isFailure(decoded) ? { value: { unframed: true, bytes: line.length }, counts: { field: 0, header: 0, secret: 0, classes: 0 } } : scrub(decoded.success);
  },

  /** Text bound for a public write (a receipt, a comment, diff evidence): refused on any secret. */
  outbound<F extends string>(fields: Readonly<Record<F, string | undefined>>): Outbound<F> {
    return prepareOutbound(fields);
  },
} as const;
