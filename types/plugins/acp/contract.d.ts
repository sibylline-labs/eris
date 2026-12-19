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
import { ACP_ROLES, type AcpRole } from "../../packages/gates-contract/src/index";
export { ACP_ROLES, type AcpRole };
/** The ACP protocol version this contract speaks. */
export declare const ACP_PROTOCOL_VERSION = 1;
/** The longest frame read or written, in UTF-8 bytes. */
export declare const ACP_FRAME_MAX_BYTES: number;
/** The Workbench target name a role registers as. */
export declare const acpTargetName: (role: AcpRole) => `eris-${AcpRole}`;
/** The methods a client sends an agent. */
export declare const ACP_AGENT_METHODS: readonly ["initialize", "session/new", "session/prompt", "session/set_config_option", "session/cancel", "session/close", "session/delete"];
/** The methods an agent sends a client. */
export declare const ACP_CLIENT_METHODS: readonly ["session/update", "elicitation/create", "session/request_permission"];
export type AcpMethod = (typeof ACP_AGENT_METHODS)[number] | (typeof ACP_CLIENT_METHODS)[number];
export declare const JsonRpcId: Schema.Union<readonly [Schema.String, Schema.Number]>;
export type JsonRpcId = typeof JsonRpcId.Type;
export declare const JsonRpcError: Schema.StructWithRest<Schema.Struct<{
    code: Schema.Number;
    message: Schema.String;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type JsonRpcError = typeof JsonRpcError.Type;
export declare const JsonRpcRequest: Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly id: Schema.Union<readonly [Schema.String, Schema.Number]>;
    readonly method: Schema.String;
    readonly params: Schema.optionalKey<Schema.Unknown>;
}>;
export declare const JsonRpcNotification: Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly method: Schema.String;
    readonly params: Schema.optionalKey<Schema.Unknown>;
}>;
export declare const JsonRpcSuccess: Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly id: Schema.Union<readonly [Schema.String, Schema.Number]>;
    readonly result: Schema.Unknown;
}>;
export declare const JsonRpcFailure: Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly id: Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.Number]>>;
    readonly error: Schema.StructWithRest<Schema.Struct<{
        code: Schema.Number;
        message: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
}>;
export type JsonRpcRequest = typeof JsonRpcRequest.Type;
export type JsonRpcNotification = typeof JsonRpcNotification.Type;
export type JsonRpcSuccess = typeof JsonRpcSuccess.Type;
export type JsonRpcFailure = typeof JsonRpcFailure.Type;
/** One frame: a request (id and method), a notification (method, no id) or a response (id, result or error). */
export declare const AcpFrame: Schema.Union<readonly [Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly id: Schema.Union<readonly [Schema.String, Schema.Number]>;
    readonly method: Schema.String;
    readonly params: Schema.optionalKey<Schema.Unknown>;
}>, Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly method: Schema.String;
    readonly params: Schema.optionalKey<Schema.Unknown>;
}>, Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly id: Schema.Union<readonly [Schema.String, Schema.Number]>;
    readonly result: Schema.Unknown;
}>, Schema.Struct<{
    readonly jsonrpc: Schema.Literal<"2.0">;
    readonly id: Schema.NullOr<Schema.Union<readonly [Schema.String, Schema.Number]>>;
    readonly error: Schema.StructWithRest<Schema.Struct<{
        code: Schema.Number;
        message: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
}>]>;
export type AcpFrame = typeof AcpFrame.Type;
export declare const isRequest: (f: AcpFrame) => f is JsonRpcRequest;
export declare const isNotification: (f: AcpFrame) => f is JsonRpcNotification;
export declare const isResponse: (f: AcpFrame) => f is JsonRpcSuccess | JsonRpcFailure;
/** JSON-RPC error codes the contract names. */
export declare const ACP_ERRORS: {
    readonly parse: -32700;
    readonly invalidRequest: -32600;
    readonly methodNotFound: -32601;
    readonly invalidParams: -32602;
    readonly internal: -32603;
};
/** One line of the stream as a frame, or why it is not one (never the line's text, which may hold a secret). */
export declare function decodeFrame(line: string): Result.Result<AcpFrame, string>;
/** A frame as one line of the stream, newline included. */
export declare function encodeFrame(frame: AcpFrame): string;
export declare const ElicitationCapabilities: Schema.StructWithRest<Schema.Struct<{
    form: Schema.optionalKey<Schema.Unknown>;
    url: Schema.optionalKey<Schema.Unknown>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export declare const ClientCapabilities: Schema.StructWithRest<Schema.Struct<{
    elicitation: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        form: Schema.optionalKey<Schema.Unknown>;
        url: Schema.optionalKey<Schema.Unknown>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export declare const InitializeParams: Schema.StructWithRest<Schema.Struct<{
    protocolVersion: Schema.Number;
    clientCapabilities: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        elicitation: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
            form: Schema.optionalKey<Schema.Unknown>;
            url: Schema.optionalKey<Schema.Unknown>;
        }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    clientInfo: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        name: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type InitializeParams = typeof InitializeParams.Type;
export declare const AgentCapabilities: Schema.StructWithRest<Schema.Struct<{
    loadSession: Schema.optionalKey<Schema.Boolean>;
    mcpCapabilities: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        http: Schema.optionalKey<Schema.Boolean>;
        sse: Schema.optionalKey<Schema.Boolean>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    sessionCapabilities: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Unknown>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export declare const InitializeResult: Schema.StructWithRest<Schema.Struct<{
    protocolVersion: Schema.Number;
    agentCapabilities: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        loadSession: Schema.optionalKey<Schema.Boolean>;
        mcpCapabilities: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
            http: Schema.optionalKey<Schema.Boolean>;
            sse: Schema.optionalKey<Schema.Boolean>;
        }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
        sessionCapabilities: Schema.optionalKey<Schema.$Record<Schema.String, Schema.Unknown>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    agentInfo: Schema.optionalKey<Schema.StructWithRest<Schema.Struct<{
        name: Schema.String;
        version: Schema.optionalKey<Schema.String>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    authMethods: Schema.optionalKey<Schema.$Array<Schema.Unknown>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type InitializeResult = typeof InitializeResult.Type;
/** Form support exists only when the client advertises `elicitation.form` as a non-null value. */
export declare const supportsFormElicitation: (p: InitializeParams) => boolean;
/** An MCP server the host hands a session. Header values carry bearers: AcpSanitizer redacts them. */
export declare const McpServer: Schema.StructWithRest<Schema.Struct<{
    name: Schema.String;
    type: Schema.optionalKey<Schema.String>;
    url: Schema.optionalKey<Schema.String>;
    headers: Schema.optionalKey<Schema.$Array<Schema.Struct<{
        readonly name: Schema.String;
        readonly value: Schema.String;
    }>>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type McpServer = typeof McpServer.Type;
export declare const NewSessionParams: Schema.StructWithRest<Schema.Struct<{
    cwd: Schema.String;
    mcpServers: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        name: Schema.String;
        type: Schema.optionalKey<Schema.String>;
        url: Schema.optionalKey<Schema.String>;
        headers: Schema.optionalKey<Schema.$Array<Schema.Struct<{
            readonly name: Schema.String;
            readonly value: Schema.String;
        }>>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    additionalDirectories: Schema.optionalKey<Schema.$Array<Schema.String>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type NewSessionParams = typeof NewSessionParams.Type;
export declare const ConfigOptionValue: Schema.StructWithRest<Schema.Struct<{
    value: Schema.String;
    name: Schema.String;
    description: Schema.optionalKey<Schema.String>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export declare const ConfigOption: Schema.StructWithRest<Schema.Struct<{
    id: Schema.String;
    name: Schema.String;
    category: Schema.optionalKey<Schema.String>;
    type: Schema.String;
    currentValue: Schema.String;
    options: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        value: Schema.String;
        name: Schema.String;
        description: Schema.optionalKey<Schema.String>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type ConfigOption = typeof ConfigOption.Type;
export declare const NewSessionResult: Schema.StructWithRest<Schema.Struct<{
    sessionId: Schema.String;
    configOptions: Schema.optionalKey<Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        id: Schema.String;
        name: Schema.String;
        category: Schema.optionalKey<Schema.String>;
        type: Schema.String;
        currentValue: Schema.String;
        options: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
            value: Schema.String;
            name: Schema.String;
            description: Schema.optionalKey<Schema.String>;
        }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type NewSessionResult = typeof NewSessionResult.Type;
export declare const SetConfigOptionParams: Schema.StructWithRest<Schema.Struct<{
    sessionId: Schema.String;
    configId: Schema.String;
    value: Schema.String;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export declare const SetConfigOptionResult: Schema.StructWithRest<Schema.Struct<{
    configOptions: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        id: Schema.String;
        name: Schema.String;
        category: Schema.optionalKey<Schema.String>;
        type: Schema.String;
        currentValue: Schema.String;
        options: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
            value: Schema.String;
            name: Schema.String;
            description: Schema.optionalKey<Schema.String>;
        }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type SetConfigOptionParams = typeof SetConfigOptionParams.Type;
export declare const ContentBlock: Schema.StructWithRest<Schema.Struct<{
    type: Schema.String;
    text: Schema.optionalKey<Schema.String>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type ContentBlock = typeof ContentBlock.Type;
export declare const PromptParams: Schema.StructWithRest<Schema.Struct<{
    sessionId: Schema.String;
    prompt: Schema.$Array<Schema.StructWithRest<Schema.Struct<{
        type: Schema.String;
        text: Schema.optionalKey<Schema.String>;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type PromptParams = typeof PromptParams.Type;
export declare const STOP_REASONS: readonly ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"];
export declare const PromptResult: Schema.StructWithRest<Schema.Struct<{
    stopReason: Schema.Literals<readonly ["end_turn", "max_tokens", "max_turn_requests", "refusal", "cancelled"]>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type PromptResult = typeof PromptResult.Type;
export declare const SessionIdParams: Schema.StructWithRest<Schema.Struct<{
    sessionId: Schema.String;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
/** `session/update`: `update.sessionUpdate` names the kind (`agent_message_chunk`, `plan`, `tool_call`, ...). */
export declare const SessionUpdateParams: Schema.StructWithRest<Schema.Struct<{
    sessionId: Schema.String;
    update: Schema.StructWithRest<Schema.Struct<{
        sessionUpdate: Schema.String;
    }>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type SessionUpdateParams = typeof SessionUpdateParams.Type;
/** The text a prompt carries, its text blocks joined. */
export declare const promptText: (p: PromptParams) => string;
/** The keys a Workbench host accepts on a form field; any other key is refused with -32602. */
export declare const WORKBENCH_FIELD_KEYS: readonly ["type", "title", "description", "default", "oneOf", "enum", "enumNames"];
export declare const ChoiceOption: Schema.Struct<{
    readonly const: Schema.String;
    readonly title: Schema.optionalKey<Schema.String>;
}>;
export declare const OneOfField: Schema.Struct<{
    readonly oneOf: Schema.NonEmptyArray<Schema.Struct<{
        readonly const: Schema.String;
        readonly title: Schema.optionalKey<Schema.String>;
    }>>;
    readonly title: Schema.optionalKey<Schema.String>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly type: Schema.Literal<"string">;
}>;
export declare const EnumField: Schema.Struct<{
    readonly enum: Schema.NonEmptyArray<Schema.String>;
    readonly title: Schema.optionalKey<Schema.String>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly type: Schema.Literal<"string">;
}>;
export declare const TextField: Schema.Struct<{
    readonly title: Schema.optionalKey<Schema.String>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly type: Schema.Literal<"string">;
}>;
/** A field a Workbench host renders: a single choice, or free text. */
export declare const FormField: Schema.Union<readonly [Schema.Struct<{
    readonly oneOf: Schema.NonEmptyArray<Schema.Struct<{
        readonly const: Schema.String;
        readonly title: Schema.optionalKey<Schema.String>;
    }>>;
    readonly title: Schema.optionalKey<Schema.String>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly type: Schema.Literal<"string">;
}>, Schema.Struct<{
    readonly enum: Schema.NonEmptyArray<Schema.String>;
    readonly title: Schema.optionalKey<Schema.String>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly type: Schema.Literal<"string">;
}>, Schema.Struct<{
    readonly title: Schema.optionalKey<Schema.String>;
    readonly description: Schema.optionalKey<Schema.String>;
    readonly type: Schema.Literal<"string">;
}>]>;
export type FormField = typeof FormField.Type;
export declare const ElicitationCreateParams: Schema.Struct<{
    readonly sessionId: Schema.String;
    readonly toolCallId: Schema.optionalKey<Schema.String>;
    readonly mode: Schema.Literal<"form">;
    readonly message: Schema.String;
    readonly requestedSchema: Schema.Struct<{
        readonly type: Schema.Literal<"object">;
        readonly properties: Schema.$Record<Schema.String, Schema.Union<readonly [Schema.Struct<{
            readonly oneOf: Schema.NonEmptyArray<Schema.Struct<{
                readonly const: Schema.String;
                readonly title: Schema.optionalKey<Schema.String>;
            }>>;
            readonly title: Schema.optionalKey<Schema.String>;
            readonly description: Schema.optionalKey<Schema.String>;
            readonly type: Schema.Literal<"string">;
        }>, Schema.Struct<{
            readonly enum: Schema.NonEmptyArray<Schema.String>;
            readonly title: Schema.optionalKey<Schema.String>;
            readonly description: Schema.optionalKey<Schema.String>;
            readonly type: Schema.Literal<"string">;
        }>, Schema.Struct<{
            readonly title: Schema.optionalKey<Schema.String>;
            readonly description: Schema.optionalKey<Schema.String>;
            readonly type: Schema.Literal<"string">;
        }>]>>;
        readonly required: Schema.optionalKey<Schema.$Array<Schema.String>>;
    }>;
}>;
export type ElicitationCreateParams = typeof ElicitationCreateParams.Type;
export declare const ELICITATION_ACTIONS: readonly ["accept", "decline", "cancel"];
export declare const ElicitationResult: Schema.StructWithRest<Schema.Struct<{
    action: Schema.String;
    content: Schema.optionalKey<Schema.NullOr<Schema.$Record<Schema.String, Schema.Unknown>>>;
}>, readonly [Schema.$Record<Schema.String, Schema.Unknown>]>;
export type ElicitationResult = typeof ElicitationResult.Type;
/** The decision field of a door sign-off form, and its two values. */
export declare const DOOR_DECISION_FIELD = "decision";
export declare const DOOR_APPROVE = "approve";
export declare const DOOR_DENY = "deny";
/** The form that asks a human to sign a one-way door: one required choice, approve or deny. */
export declare function doorSignoffForm(sessionId: string, message: string): ElicitationCreateParams;
export type DoorSignoff = "approved" | "denied" | "cancelled";
/** What a door sign-off form's answer says. Anything short of an exact approve is not an approval. */
export declare function readDoorSignoff(answer: unknown): DoorSignoff;
