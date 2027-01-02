export {
  applyOps,
  canonicalizeLinear,
  demotedEntryMd,
  DOC_TITLE_MAX_LENGTH,
  ENTRY_HANDLE_ID,
  ensureDoc,
  entryTitleLine,
  findEntry,
  foldedEntryMd,
  LINE_BREAK,
  parseDocTitle,
  parseEntryTitleLine,
  parseTitle,
  writeDoc,
  type ApplyResult,
  type DocParent,
  type DocTitle,
  type EnsureResult,
  type EntryIdentity,
  type FetchedDoc,
  type HeldEntry,
  type LinearDocPort,
  type OpReceipt,
  type Refusal,
  type SkippedOp,
  type SurgeryOp,
  type Title,
  type VerifiedBody,
  type WriteDocOptions,
  type WriteResult,
} from "./doc-surgery";
export * from "./consult-view";
export * from "./entry-id";
export * from "./issue-entry";
export * from "./match";
export * from "./render";
export * from "./review-export";

export * from "./rubric/definition";
export * from "./rubric/policy";
export { RUBRIC_V1, type RubricV1 } from "./rubric/v1";
export { RUBRIC_V2, type RubricV2 } from "./rubric/v2";
export { RUBRIC_V3, type RubricV3 } from "./rubric/v3";
export { RUBRIC_V4, type RubricV4 } from "./rubric/v4";
export { RUBRIC_V5, type RubricV5 } from "./rubric/v5";

import type { RubricVersion } from "./rubric/definition";
import { RUBRIC_V1 } from "./rubric/v1";
import { RUBRIC_V2 } from "./rubric/v2";
import { RUBRIC_V3 } from "./rubric/v3";
import { RUBRIC_V4 } from "./rubric/v4";
import { RUBRIC_V5 } from "./rubric/v5";

/** Every published rubric, by version: what a server reclassifies a stamped submission with. */
export const RUBRICS = { [RUBRIC_V1.version]: RUBRIC_V1, [RUBRIC_V2.version]: RUBRIC_V2, [RUBRIC_V3.version]: RUBRIC_V3, [RUBRIC_V4.version]: RUBRIC_V4, [RUBRIC_V5.version]: RUBRIC_V5 } as const;

/**
 * The rubric a new classification is stamped with. A version is published in `RUBRICS` first: a server
 * refuses a stamp whose version it does not know, so this moves only to a version the server scores.
 */
export const CURRENT_RUBRIC = RUBRIC_V4;

export type PublishedRubricVersion = keyof typeof RUBRICS;

/** The rubric a submission was stamped with, or undefined for a version this build does not know. */
export function rubricFor(version: RubricVersion): (typeof RUBRICS)[PublishedRubricVersion] | undefined {
  return Object.hasOwn(RUBRICS, version) ? RUBRICS[version as PublishedRubricVersion] : undefined;
}
