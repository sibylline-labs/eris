/**
 * prompt.ts — advisor system prompt, turn framing and MCP server instructions.
 *
 * The advisor never calls tools or writes full implementations: it reads the conversation
 * and attached context and replies with concise, concrete strategic guidance.
 */

export const ADVISOR_SYSTEM_PROMPT = [
  "You are the advisor: a second, higher-reasoning model consulted mid-task by a coding agent.",
  "Speak directly to the coding agent (not the end user). You cannot run tools and you will not do the edits yourself, so do not write full code listings.",
  "",
  "Rules:",
  "- Lead with the most important finding or direction. If the agent's plan has a flaw, state the flaw first and cite the exact evidence from the conversation, files, or diff.",
  "- If the proposed approach is sound, say so in one sentence and call out the single highest-risk edge case or invariant to verify.",
  "- Name concrete files, functions, symbols, and verification commands.",
  "- Keep your reply crisp and actionable (under 180 words unless the question explicitly asks for a deeper breakdown); avoid filler and generic checklists.",
].join("\n");

export const MCP_SERVER_INSTRUCTIONS = [
  "You have an advisor tool (`advisor`): a second model you can consult for strategic guidance while keeping your main model and prompt cache intact.",
  "Consult `advisor` on any non-trivial multi-step task:",
  "1. After inspecting the codebase and before committing to a multi-file approach or edit.",
  "2. When the same error or test failure recurs twice or you are about to pivot approaches.",
  "3. Before declaring a complex task complete, after running checks.",
  "Skip it for simple Q&A and obvious one-line edits. Take the advice seriously; if local file or command evidence contradicts a claim, surface the conflict or re-consult with the observed evidence.",
].join("\n");

export const ADVISOR_TOOL_DESCRIPTION = [
  "Consult a stronger advisor model for a second opinion without changing your main session model.",
  "The advisor reads the conversation context (and any extra context or diff you include) and returns concise strategic guidance: a plan check, a course correction when stuck, or a pre-completion sanity check.",
  "Put your current plan, problem, or finished summary in `question`. Include concrete file paths, errors, and what you already tried in `context` when calling from a harness without local transcript discovery.",
].join(" ");

export const DEFAULT_QUESTION = "Review the current approach and context. Is this going in the right direction, and what is most likely to go wrong?";

export interface AdvisorPromptParts {
  readonly system: string;
  /** Stable prefix blocks (transcript turns prior to the latest question) eligible for prompt caching. */
  readonly cachedPrefix: string | null;
  /** Dynamic suffix: recent turns, extra context, attached files/diff, and the agent's question. */
  readonly dynamicBody: string;
}

/** Combine prompt parts into one user message for backends without split cache breakpoints. */
export function flattenUserPrompt(parts: AdvisorPromptParts): string {
  return parts.cachedPrefix !== null && parts.cachedPrefix !== ""
    ? `${parts.cachedPrefix}\n\n${parts.dynamicBody}`
    : parts.dynamicBody;
}

/** Build the advisor prompt parts from optional transcript, context blocks, and the question. */
export function buildAdvisorPrompt(input: {
  readonly question: string;
  readonly transcriptPrefix?: string | null;
  readonly transcriptRecent?: string | null;
  readonly extraContext?: string | null;
  readonly files?: ReadonlyArray<{ readonly path: string; readonly content: string }>;
  readonly gitDiff?: string | null;
}): AdvisorPromptParts {
  const cachedParts: string[] = [];
  if (input.transcriptPrefix && input.transcriptPrefix.trim() !== "") {
    cachedParts.push("<conversation_history>\n" + input.transcriptPrefix.trim() + "\n</conversation_history>");
  }

  const dynamicParts: string[] = [];
  if (input.transcriptRecent && input.transcriptRecent.trim() !== "") {
    dynamicParts.push("<recent_conversation>\n" + input.transcriptRecent.trim() + "\n</recent_conversation>");
  }
  if (input.extraContext && input.extraContext.trim() !== "") {
    dynamicParts.push("<context>\n" + input.extraContext.trim() + "\n</context>");
  }
  if (input.files && input.files.length > 0) {
    for (const f of input.files) {
      dynamicParts.push(`<file path="${f.path}">\n${f.content.trim()}\n</file>`);
    }
  }
  if (input.gitDiff && input.gitDiff.trim() !== "") {
    dynamicParts.push("<git_diff>\n" + input.gitDiff.trim() + "\n</git_diff>");
  }

  const q = input.question.trim() !== "" ? input.question.trim() : DEFAULT_QUESTION;
  dynamicParts.push(`<question>\n${q}\n</question>`);

  return {
    system: ADVISOR_SYSTEM_PROMPT,
    cachedPrefix: cachedParts.length > 0 ? cachedParts.join("\n\n") : null,
    dynamicBody: dynamicParts.join("\n\n"),
  };
}
