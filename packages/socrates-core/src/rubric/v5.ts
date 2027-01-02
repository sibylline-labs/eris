/**
 * rubric@v5. rubric@v4's questions, answers, points, threshold and wording, except for:
 *  - `end_condition` takes a third answer, `formal-acceptance`, and it passes: a risk formally accepted,
 *    a waiver granted or a use ruled out, with the outside event that reopens it named ("accepted until
 *    the cutover", "not used until a licence ruling"). A shortcut that waits on a code change is still
 *    `has-end-condition`. The wording feature is v4's and fires whatever the answer, so "for now" and
 *    "until ABC-123" reject a statement answered `formal-acceptance`.
 *  - The practice wording fires on a sign-off only as a step people take. A sign-off that a gate, check
 *    or policy asks for, or that the statement says is not needed, is how the system behaves. Text in
 *    backticks is an identifier and is not read for practice wording.
 *  - "held by", "owned by", "enforced by" and "pinned by" fire only when what follows is a layer that
 *    holds facts (a gate, a rule, a kit, a lockfile, a schema), not on any noun ("held by the same member").
 *
 * The question ids are v4's, so a policy stored for v4 fits v5.
 *
 * Published versions are frozen. Changing a question, an answer, a point value, a feature or the
 * threshold is a new version beside this one. The patterns are this version's own.
 */

import { classifyMatch, MATCH_DEFAULTS } from "../match";
import { defineRubric } from "./definition";

/** The decision's own sunset: a word that bounds it in time. */
const TEMPORARY = /\b(?:temporar(?:y|ily)|for now|right now|for the time being)\b/i;
/**
 * "until" that ends the decision: a person or team acts, a marker, a version, the next
 * major/release/phase, or up to four words then a change that lands (a ticket key is `UNTIL_TICKET`).
 * A causal "until" on runtime state ("until its …", "until each …", "until it merges", "until 30
 * days") is none of these.
 */
const UNTIL_SUNSET = new RegExp(
  String.raw`\buntil\s+(?:` +
    [
      String.raw`(?:we|I|you|they|someone|somebody)\b`,
      String.raw`(?:an?|the)\s+(?:human|person|reviewer|operator|maintainer|owner|team)s?\b`,
      String.raw`(?:then|further notice|GA|launch|(?:the\s+)?cut-?over|(?:the\s+)?migration)\b`,
      String.raw`v?\d+\.\d+`,
      String.raw`(?:the\s+)?(?:next|following)\s+(?:major|minor|release|version|phase|milestone|quarter|sprint|cycle)\b`,
      String.raw`(?:[\w./@\`'-]+\s+){0,4}?(?:lands|ships|supports|is\s+(?:migrated|replaced|retired|removed|cut over|deprecated|shipped|released))\b`,
    ].join("|") +
    ")",
  "i",
);
/** "until" then a ticket key. Case-sensitive: keys are upper case, and "until utf-8" or "until http-2" is not one. */
const UNTIL_TICKET = /\b[Uu]ntil\s+[A-Z][A-Z0-9]+-\d+\b/;
const END_CONDITION = (s: string): boolean => TEMPORARY.test(s) || UNTIL_SUNSET.test(s) || UNTIL_TICKET.test(s);
/**
 * Fires when a match is not vetoed by the text just before it. The repo bans regex lookbehind (it
 * drops the pinned bun to its slow interpreter), so the veto reads the prefix in code instead.
 */
const firesUnlessPreceded = (re: RegExp, veto: RegExp) => (s: string) => {
  for (const m of s.matchAll(re)) if (!veto.test(s.slice(0, m.index))) return true;
  return false;
};
/** A shared resource a service takes and gives back: "release" beside one of these is an RPC verb, not a release step. */
const RESOURCE_RELEASE = /\b(?:leases?|locks?|mutex(?:es)?|semaphores?|memory|handles?|connections?|slots?|claims?|heartbeats?|allocat\w*)\b/i;
const PRACTICE_STEP = /\b(?:before (?:any |each |every )?(?:code|commit|merg\w*|review\w*|deploy\w*)|(?:its|their) own commit|(?:development|engineering) work)\b/i;
const PRACTICE_BEFORE_RELEASE = /\bbefore (?:any |each |every )?release\w*\b/i;
/** What asks for a sign-off when the system does: a sign-off later in its clause is the system's behaviour. */
const SIGN_OFF_ASKER = String.raw`\b(?:gates?|checks?|unlock\w*|doors?|diffs?|endpoints?|servers?|workers?|CLI|API|verbs?|policy|policies|rulesets?|postures?|receipts?)\b[^.;]*`;
/** A sign-off the statement says is absent or not needed: "without human sign-off", "does not force a sign-off". */
const NO_SIGN_OFF = String.raw`\b(?:without|no|not|never|cannot)\s+(?:[\w-]+\s+){0,3}`;
const SIGN_OFF_STEP = firesUnlessPreceded(/\bsign(?:s|ed|ing)?[- ]off\b/gi, new RegExp(`(?:${SIGN_OFF_ASKER}|${NO_SIGN_OFF})$`, "i"));
/** The statement without its backticked identifiers. */
const prose = (s: string): string => s.replace(/`[^`]*`/g, " ");
/** A step people take; "before release" counts unless the statement is about releasing a lease, lock or memory. */
const PRACTICE = {
  test: (statement: string): boolean => {
    const s = prose(statement);
    return PRACTICE_STEP.test(s) || SIGN_OFF_STEP(s) || (PRACTICE_BEFORE_RELEASE.test(s) && !RESOURCE_RELEASE.test(s));
  },
};

const HOLDER = String.raw`(?:gate|lint|linter|rule|rules|check|checker|kit|types?|tests?|CI|workflow|lockfile|config)`;
const TOOL = String.raw`(?:lint|ast-grep|oxlint|eslint)`;
/** A rule id: kebab or snake case, optionally scoped or namespaced (`@scope/rule`, `plugin/rule`). */
const RULE_ID = String.raw`(?:[\w@.-]+\/)?[a-z][a-z0-9]*(?:[-_][a-z0-9]+)+`;
const TYPE_TEST = String.raw`(?:type(?:[- ]level)?|compile-?time)[- ]tests?`;
const TEST_VERB = String.raw`(?:dump|assert|check|prove|fail|refuse|find|pin)s?`;

/** What a fact can be held by: a holder, or a schema, PRD, SDK, compiler, manifest or migration, with up to three words before it. */
const HOLDING_LAYER = String.raw`(?:types|lint|ast-grep|oxlint|CI|error-severity|(?:the|an?|its)\s+(?:[\w./@\`'-]+\s+){0,3}?["'\`]?(?:${HOLDER}|schema|PRD|SDK|compiler|manifest|migration)\b)`;

const OWNED_ELSEWHERE = [
  // A layer that holds it, as the subject or after "by".
  String.raw`\b(?:${HOLDER}\s+(?:owns|holds|pins|enforces)\b|(?:held|owned|enforced|pinned) by ${HOLDING_LAYER}|is (?:the |an? )?[\w-]+'s job\b|owns (?:the|a) (?:rule|ban|check)\b)`,
  // A named rule: "lint rule no-x", "lint: no-x", "lint \`no-x\`", "(lint no-x)", "no-x lint rule".
  String.raw`\(${TOOL}\s+["'\`]?${RULE_ID}["'\`]?\)`,
  // A type-level test.
  String.raw`@ts-expect-error|\.test-d\.ts\b|\bexpectTypeOf\b|\b${TYPE_TEST}\b[^.;]{0,50}?\b(?:pins?|refuses|asserts|fails|checks|proves|enforces)\b|\bby an? ${TYPE_TEST}\b`,
  // A test that asserts it, as the subject of a sentence or the agent of a passive.
  String.raw`(?:^|[.;]\s+)(?:(?:an?|the|one|every)\s+)?(?:[\w-]+\s+){0,2}tests?\s+${TEST_VERB}\b`,
  String.raw`\b(?:asserted|covered)\s+by\s+(?:an?\s+|the\s+)?(?:[\w-]+\s+)?tests?\b`,
  // A layer that already owns it.
  String.raw`\balready\s+(?:owns|provides|handles)\b|\b(?:owns|provides)\b[^.;]{0,30}\balready\b`,
  // Reuse rather than a second declaration.
  String.raw`\b(?:rather|instead) (?:than|of) (?:re-?declar|redefin|re-?implement)\w*`,
].map((source) => new RegExp(source, "i"));
/**
 * An environment variable compared to a literal flag value ("is", "equals", or "=" straight after the
 * name, so "!=" and "==" are not values), unless a conditional clause opens the sentence before it
 * ("While BILLING_ENABLED is on, ..."): that sentence states the rule under the flag, not its value.
 */
const FLAG_VALUE = firesUnlessPreceded(
  /\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b(?:[^.;]{0,30}?\b(?:is|equals)\s+|["'`]?\s*=\s*)(?:exactly\s+)?["'`]?(?:true|false|on|off|enabled|disabled)\b/g,
  /(?:^|[.;:]\s+)(?:while|when|whenever|if|as long as)\s+(?:the\s+)?["'`]?$/i,
);
/**
 * A rule named before "lint rule" holds the fact, unless the rule is the route a counterexample fails
 * through ("… fails CI through the no-x lint rule"): there the rule bans one alternative, and the
 * decision the statement makes is not the rule's.
 */
const RULE_BEFORE_TOOL = firesUnlessPreceded(
  new RegExp(String.raw`["'\`]?\b${RULE_ID}["'\`]?\s+${TOOL}\s+rule\b`, "gi"),
  /\b(?:through|via)\s+(?:the\s+|an?\s+)?$/i,
);
/** A rule named after the tool, with "rule" or a delimiter; not the `eris lint` command. */
const NAMED_RULE = firesUnlessPreceded(
  new RegExp(String.raw`\b${TOOL}(?:\s+rule[:\s]+["'\`]?|:\s*|\s+["'\`])${RULE_ID}`, "gi"),
  /\beris\s+$/i,
);
/** A Canon NFR register row, unless the statement deviates from it. Case-sensitive: the ids are upper case. */
const NFR_ROW = firesUnlessPreceded(/\bNFR-[A-Z][A-Z0-9]*-\d+\b/g, /\b(?:deviat(?:e|es|ing) from|waiv(?:e|es|ing)|relax(?:es|ing)?|overrid(?:e|es|ing))\s+["'`\u2018\u201c]?$/i);
/** A scoped package picked for a job; "uses @scope/pkg as its boundary" names an architecture seam instead. */
const DEPENDENCY_PICK = /\b(?:uses?|depends on|adopts?|relies on)\s+["'`]?@[\w.-]+\/[\w.-]+["'`]?(?:\s+(?:for|to|and)\b|\s*[,;.]|$)/i;

export const RUBRIC_V5 = defineRubric({
  version: "rubric@v5",
  threshold: 3,
  questions: {
    already_recorded: {
      kind: "gate",
      prompt: "Is this fact already recorded as an entry in the living docs?",
      answers: ["new", "already-recorded"],
      passes: ["new"],
      route: "reject",
      firedBy: ["matches_recorded_entry"],
    },
    end_condition: {
      kind: "gate",
      prompt:
        "Does the decision carry an end condition (temporary, until X, right now)? Answer formal-acceptance only when it formally accepts a risk, grants a waiver or rules something out and names the outside event that reopens it (a cutover, an audit, a legal ruling); a shortcut that waits on a code change (a merge, a ticket, a refactor) is has-end-condition.",
      answers: ["none", "has-end-condition", "formal-acceptance"],
      passes: ["none", "formal-acceptance"],
      route: "reject",
      firedBy: ["end_condition_wording"],
    },
    owning_layer: {
      kind: "gate",
      prompt: "Does another layer already own this fact (a lockfile, CI config, wrangler config, a lint rule, the PRD)?",
      answers: ["no-other-owner", "owned-elsewhere"],
      passes: ["no-other-owner"],
      route: "reject",
      firedBy: ["owned_elsewhere_wording"],
      appliesWhen: { premise_basis: ["observed"] },
    },
    practice: {
      kind: "gate",
      prompt: "Is it about how people work (a process, a review step, an operational habit), not what the system is?",
      answers: ["what-the-system-is", "how-people-work"],
      passes: ["what-the-system-is"],
      route: "practice",
      firedBy: ["practice_wording"],
    },
    reversibility: {
      kind: "gate",
      prompt:
        "Is it only a setting-level choice: one edit to a flag or variable value, a dependency or model version, a vendor pick, a style token or a name reverses it, and no other code, contract or plan has to change with it?",
      answers: ["more-than-a-setting", "setting-level"],
      passes: ["more-than-a-setting"],
      route: "reject",
      firedBy: ["flag_value_wording", "dependency_pick_wording"],
    },
    premise_basis: {
      kind: "gate",
      prompt: "Was the premise it rests on observed directly, or inferred?",
      answers: ["observed", "inferred"],
      passes: ["observed"],
      route: "key-assumption",
      appliesWhen: {
        consequence: ["a-rule-this-codebase-relies-on", "another-repository", "a-service-contract", "a-security-boundary", "a-product-promise", "a-future-plan"],
      },
    },
    consequence: {
      kind: "soft",
      prompt: "If later work contradicted this decision without knowing it, what would break?",
      answers: [
        "nothing-beyond-this-change",
        "a-rule-this-codebase-relies-on",
        "another-repository",
        "a-service-contract",
        "a-security-boundary",
        "a-product-promise",
        "a-future-plan",
      ],
      points: {
        "nothing-beyond-this-change": 0,
        "a-rule-this-codebase-relies-on": 3,
        "another-repository": 3,
        "a-service-contract": 3,
        "a-security-boundary": 3,
        "a-product-promise": 3,
        "a-future-plan": 3,
      },
    },
  },
  features: {
    matches_recorded_entry: {
      description: "The statement strongly matches an entry already recorded (keyword overlap or Levenshtein similarity).",
      points: 0,
      detect: (s, { recorded }) => classifyMatch(s, recorded, MATCH_DEFAULTS).kind === "strong",
    },
    end_condition_wording: {
      description: "The statement says temporary, for now or right now, or ends the decision \"until\" a person acts, a ticket, a version, a release or a change lands.",
      points: 0,
      detect: (s) => END_CONDITION(s),
    },
    owned_elsewhere_wording: {
      description:
        "The statement names what already holds it: a lint or ast-grep rule id, @ts-expect-error or a type test, a test that asserts it, a layer that already owns or provides it, a Canon NFR row, reuse rather than redeclaring, or a gate, kit, types, lockfile or schema that own, hold, pin or enforce it.",
      points: 0,
      detect: (s) => OWNED_ELSEWHERE.some((re) => re.test(s)) || NAMED_RULE(s) || RULE_BEFORE_TOOL(s) || NFR_ROW(s),
    },
    practice_wording: {
      description: "The statement describes a step people take: a sign-off a person gives (not one a gate asks for), something done before code or a merge, its own commit, development work.",
      points: 0,
      detect: (s) => PRACTICE.test(s),
    },
    flag_value_wording: {
      description: "The statement compares an environment variable to a literal flag value (true, false, on, off, enabled, disabled), other than in a clause that opens its sentence with while, when, if or as long as.",
      points: 0,
      detect: (s) => FLAG_VALUE(s),
    },
    dependency_pick_wording: {
      description: "The statement picks a scoped package (uses, depends on, adopts or relies on @scope/pkg), not as a named boundary: a dependency choice.",
      points: 0,
      detect: (s) => DEPENDENCY_PICK.test(s),
    },
  },
});

export type RubricV5 = typeof RUBRIC_V5;
