/**
 * prompt.ts — advisor system prompt, turn framing and MCP server instructions.
 *
 * The advisor never calls tools or writes full implementations: it reads the conversation
 * and attached context and replies with concise, concrete strategic guidance.
 */
export declare const ADVISOR_SYSTEM_PROMPT: string;
export declare const MCP_SERVER_INSTRUCTIONS: string;
export declare const ADVISOR_TOOL_DESCRIPTION: string;
export declare const DEFAULT_QUESTION = "Review the current approach and context. Is this going in the right direction, and what is most likely to go wrong?";
export interface AdvisorPromptParts {
    readonly system: string;
    /** Stable prefix blocks (transcript turns prior to the latest question) eligible for prompt caching. */
    readonly cachedPrefix: string | null;
    /** Dynamic suffix: recent turns, extra context, attached files/diff, and the agent's question. */
    readonly dynamicBody: string;
}
/** Combine prompt parts into one user message for backends without split cache breakpoints. */
export declare function flattenUserPrompt(parts: AdvisorPromptParts): string;
/** Build the advisor prompt parts from optional transcript, context blocks, and the question. */
export declare function buildAdvisorPrompt(input: {
    readonly question: string;
    readonly transcriptPrefix?: string | null;
    readonly transcriptRecent?: string | null;
    readonly extraContext?: string | null;
    readonly files?: ReadonlyArray<{
        readonly path: string;
        readonly content: string;
    }>;
    readonly gitDiff?: string | null;
}): AdvisorPromptParts;
