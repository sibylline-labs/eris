/**
 * contract.ts — the Agent Client Protocol (ACP, protocol version 1) as `eris acp` speaks it: JSON-RPC
 * 2.0 frames over stdio, one JSON object per line, and the methods an `eris-tpm`, `eris-loop` or
 * `eris-review` session exchanges with its host (a coding worker) and with the runtime behind it.
 *
 * Shapes follow what a Workbench host sends on the wire. Fields this contract does not read pass
 * through untouched (a decode strips nothing a proxy must forward: `passthrough` structs), so a new
 * host field never breaks a session.
 *
 * Invariants:
 *  - A frame is at most `ACP_FRAME_MAX_BYTES`; a longer line, or one that is not a JSON-RPC 2.0
 *    request, notification or response, decodes as a failure and is never forwarded.
 *  - A one-way door is asked with `doorSignoffForm` and read with `readDoorSignoff`. Only an
 *    `accept` whose `decision` is exactly `approve` reads `approved`: a decline, a cancel, an
 *    unanswered form and any free text read as not approved. A door is never put to the host's
 *    `session/request_permission`, which a host may answer by itself.
 *  - A form keeps to the field subset a Workbench host renders (`WORKBENCH_FIELD_KEYS`): choice
 *    fields (`oneOf` or `enum`) and free text, each with `title` and `description` only. A host
 *    refuses anything wider with `-32602`.
 */

import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { HeraSchema } from "@sibylline-labs/hera/schema";
import { ACP_ROLES, type AcpRole } from "eris/gates-contract";

export { ACP_ROLES, type AcpRole };

/** The ACP protocol version this contract speaks. */
export const ACP_PROTOCOL_VERSION = 1;
/** The longest frame read or written, in UTF-8 bytes. */
export const ACP_FRAME_MAX_BYTES = 4 * 1024 * 1024;
/** The Workbench target name a role registers as. */
export const acpTargetName = (role: AcpRole): `eris-${AcpRole}` => `eris-${role}`;

/** The methods a client sends an agent. */
export const ACP_AGENT_METHODS = ["initialize", "session/new", "session/prompt", "session/set_config_option", "session/cancel", "session/close", "session/delete"] as const;
/** The methods an agent sends a client. */
export const ACP_CLIENT_METHODS = ["session/update", "elicitation/create", "session/request_permission"] as const;
export type AcpMethod = (typeof ACP_AGENT_METHODS)[number] | (typeof ACP_CLIENT_METHODS)[number];

const loose = <F extends Schema.Struct.Fields>(fields: F) => Schema.StructWithRest(Schema.Struct(fields), [Schema.Record(Schema.String, Schema.Unknown)]);

export const JsonRpcId = Schema.Union([Schema.String, Schema.Number]);
export type JsonRpcId = typeof JsonRpcId.Type;

export const JsonRpcError = loose({ code: Schema.Number, message: Schema.String });
export type JsonRpcError = typeof JsonRpcError.Type;

export const JsonRpcRequest = Schema.Struct({ jsonrpc: Schema.Literal("2.0"), id: JsonRpcId, method: Schema.String, params: Schema.optionalKey(Schema.Unknown) });
export const JsonRpcNotification = Schema.Struct({ jsonrpc: Schema.Literal("2.0"), method: Schema.String, params: Schema.optionalKey(Schema.Unknown) });
export const JsonRpcSuccess = Schema.Struct({ jsonrpc: Schema.Literal("2.0"), id: JsonRpcId, result: Schema.Unknown });
export const JsonRpcFailure = Schema.Struct({ jsonrpc: Schema.Literal("2.0"), id: Schema.NullOr(JsonRpcId), error: JsonRpcError });
export type JsonRpcRequest = typeof JsonRpcRequest.Type;
export type JsonRpcNotification = typeof JsonRpcNotification.Type;
export type JsonRpcSuccess = typeof JsonRpcSuccess.Type;
export type JsonRpcFailure = typeof JsonRpcFailure.Type;

/** One frame: a request (id and method), a notification (method, no id) or a response (id, result or error). */
export const AcpFrame = Schema.Union([JsonRpcRequest, JsonRpcNotification, JsonRpcSuccess, JsonRpcFailure]);
export type AcpFrame = typeof AcpFrame.Type;

export const isRequest = (f: AcpFrame): f is JsonRpcRequest => "method" in f && "id" in f;
export const isNotification = (f: AcpFrame): f is JsonRpcNotification => "method" in f && !("id" in f);
export const isResponse = (f: AcpFrame): f is JsonRpcSuccess | JsonRpcFailure => !("method" in f);

/** JSON-RPC error codes the contract names. */
export const ACP_ERRORS = { parse: -32700, invalidRequest: -32600, methodNotFound: -32601, invalidParams: -32602, internal: -32603 } as const;

const decodeFrameValue = HeraSchema.decodeResult(AcpFrame);

/** One line of the stream as a frame, or why it is not one (never the line's text, which may hold a secret). */
export function decodeFrame(line: string): Result.Result<AcpFrame, string> {
  if (new TextEncoder().encode(line).length > ACP_FRAME_MAX_BYTES) return Result.fail(`frame over ${ACP_FRAME_MAX_BYTES} bytes`);
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return Result.fail("frame is not JSON");
  }
  const decoded = decodeFrameValue(parsed);
  return Result.isFailure(decoded) ? Result.fail("frame is not a JSON-RPC 2.0 request, notification or response") : Result.succeed(decoded.success);
}

/** A frame as one line of the stream, newline included. */
export function encodeFrame(frame: AcpFrame): string {
  return `${JSON.stringify(frame)}\n`;
}

// ── initialize ──────────────────────────────────────────────────────────────

export const ElicitationCapabilities = loose({ form: Schema.optionalKey(Schema.Unknown), url: Schema.optionalKey(Schema.Unknown) });
export const ClientCapabilities = loose({ elicitation: Schema.optionalKey(ElicitationCapabilities) });
export const InitializeParams = loose({ protocolVersion: Schema.Number, clientCapabilities: Schema.optionalKey(ClientCapabilities), clientInfo: Schema.optionalKey(loose({ name: Schema.String })) });
export type InitializeParams = typeof InitializeParams.Type;

export const AgentCapabilities = loose({
  loadSession: Schema.optionalKey(Schema.Boolean),
  mcpCapabilities: Schema.optionalKey(loose({ http: Schema.optionalKey(Schema.Boolean), sse: Schema.optionalKey(Schema.Boolean) })),
  sessionCapabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
});
export const InitializeResult = loose({
  protocolVersion: Schema.Number,
  agentCapabilities: Schema.optionalKey(AgentCapabilities),
  agentInfo: Schema.optionalKey(loose({ name: Schema.String, version: Schema.optionalKey(Schema.String) })),
  authMethods: Schema.optionalKey(Schema.Array(Schema.Unknown)),
});
export type InitializeResult = typeof InitializeResult.Type;

/** Form support exists only when the client advertises `elicitation.form` as a non-null value. */
export const supportsFormElicitation = (p: InitializeParams): boolean => {
  const form = p.clientCapabilities?.elicitation?.form;
  return form !== undefined && form !== null;
};

// ── sessions ────────────────────────────────────────────────────────────────

/** An MCP server the host hands a session. Header values carry bearers: AcpSanitizer redacts them. */
export const McpServer = loose({
  name: Schema.String,
  type: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  headers: Schema.optionalKey(Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String }))),
});
export type McpServer = typeof McpServer.Type;

export const NewSessionParams = loose({ cwd: Schema.String, mcpServers: Schema.Array(McpServer), additionalDirectories: Schema.optionalKey(Schema.Array(Schema.String)) });
export type NewSessionParams = typeof NewSessionParams.Type;

export const ConfigOptionValue = loose({ value: Schema.String, name: Schema.String, description: Schema.optionalKey(Schema.String) });
export const ConfigOption = loose({
  id: Schema.String,
  name: Schema.String,
  category: Schema.optionalKey(Schema.String),
  type: Schema.String,
  currentValue: Schema.String,
  options: Schema.Array(ConfigOptionValue),
});
export type ConfigOption = typeof ConfigOption.Type;

export const NewSessionResult = loose({ sessionId: Schema.String, configOptions: Schema.optionalKey(Schema.Array(ConfigOption)) });
export type NewSessionResult = typeof NewSessionResult.Type;

export const SetConfigOptionParams = loose({ sessionId: Schema.String, configId: Schema.String, value: Schema.String });
export const SetConfigOptionResult = loose({ configOptions: Schema.Array(ConfigOption) });
export type SetConfigOptionParams = typeof SetConfigOptionParams.Type;

export const ContentBlock = loose({ type: Schema.String, text: Schema.optionalKey(Schema.String) });
export type ContentBlock = typeof ContentBlock.Type;

export const PromptParams = loose({ sessionId: Schema.String, prompt: Schema.Array(ContentBlock) });
export type PromptParams = typeof PromptParams.Type;

export const STOP_REASONS = ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"] as const;
export const PromptResult = loose({ stopReason: Schema.Literals(STOP_REASONS) });
export type PromptResult = typeof PromptResult.Type;

export const SessionIdParams = loose({ sessionId: Schema.String });

/** `session/update`: `update.sessionUpdate` names the kind (`agent_message_chunk`, `plan`, `tool_call`, ...). */
export const SessionUpdateParams = loose({ sessionId: Schema.String, update: loose({ sessionUpdate: Schema.String }) });
export type SessionUpdateParams = typeof SessionUpdateParams.Type;

/** The text a prompt carries, its text blocks joined. */
export const promptText = (p: PromptParams): string =>
  p.prompt
    .filter((b) => b.type === "text")
    .map((b) => b.text ?? "")
    .join("\n");

// ── elicitation ─────────────────────────────────────────────────────────────

/** The keys a Workbench host accepts on a form field; any other key is refused with -32602. */
export const WORKBENCH_FIELD_KEYS = ["type", "title", "description", "default", "oneOf", "enum", "enumNames"] as const;

const FieldText = { title: Schema.optionalKey(Schema.String), description: Schema.optionalKey(Schema.String) };
export const ChoiceOption = Schema.Struct({ const: Schema.String, title: Schema.optionalKey(Schema.String) });
export const OneOfField = Schema.Struct({ type: Schema.Literal("string"), ...FieldText, oneOf: Schema.NonEmptyArray(ChoiceOption) });
export const EnumField = Schema.Struct({ type: Schema.Literal("string"), ...FieldText, enum: Schema.NonEmptyArray(Schema.String) });
export const TextField = Schema.Struct({ type: Schema.Literal("string"), ...FieldText });
/** A field a Workbench host renders: a single choice, or free text. */
export const FormField = Schema.Union([OneOfField, EnumField, TextField]);
export type FormField = typeof FormField.Type;

export const ElicitationCreateParams = Schema.Struct({
  sessionId: Schema.String,
  toolCallId: Schema.optionalKey(Schema.String),
  mode: Schema.Literal("form"),
  message: Schema.String,
  requestedSchema: Schema.Struct({
    type: Schema.Literal("object"),
    properties: Schema.Record(Schema.String, FormField),
    required: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
});
export type ElicitationCreateParams = typeof ElicitationCreateParams.Type;

export const ELICITATION_ACTIONS = ["accept", "decline", "cancel"] as const;
export const ElicitationResult = loose({
  action: Schema.String,
  content: Schema.optionalKey(Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown))),
});
export type ElicitationResult = typeof ElicitationResult.Type;

/** The decision field of a door sign-off form, and its two values. */
export const DOOR_DECISION_FIELD = "decision";
export const DOOR_APPROVE = "approve";
export const DOOR_DENY = "deny";

/** The form that asks a human to sign a one-way door: one required choice, approve or deny. */
export function doorSignoffForm(sessionId: string, message: string): ElicitationCreateParams {
  return {
    sessionId,
    mode: "form",
    message,
    requestedSchema: {
      type: "object",
      properties: {
        [DOOR_DECISION_FIELD]: {
          type: "string",
          title: "Decision",
          oneOf: [
            { const: DOOR_APPROVE, title: "Approve" },
            { const: DOOR_DENY, title: "Deny" },
          ],
        },
      },
      required: [DOOR_DECISION_FIELD],
    },
  };
}

export type DoorSignoff = "approved" | "denied" | "cancelled";

const decodeElicitation = HeraSchema.decodeResult(ElicitationResult);

/** What a door sign-off form's answer says. Anything short of an exact approve is not an approval. */
export function readDoorSignoff(answer: unknown): DoorSignoff {
  const r = decodeElicitation(answer);
  if (Result.isFailure(r)) return "cancelled";
  const { action, content } = r.success;
  if (action === "accept" && content?.[DOOR_DECISION_FIELD] === DOOR_APPROVE) return "approved";
  if (action === "decline" || (action === "accept" && content?.[DOOR_DECISION_FIELD] === DOOR_DENY)) return "denied";
  return "cancelled";
}
