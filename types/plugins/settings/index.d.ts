/**
 * The settings plugin's manifest: `eris settings notifications`, the signed-in member's own
 * notification channel preferences (docs/SETTINGS.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect or Hera.
 */
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly settings: {
        readonly impl: "ts";
        readonly summary: "Read and change your own settings (notifications)";
    };
    readonly "settings notifications": {
        readonly summary: "Show which channels notify you (push, Slack, email), or turn one on or off";
        readonly json: true;
        readonly usage: "[--push on|off] [--slack on|off] [--email on|off] [--output json]";
        readonly flags: readonly [{
            readonly name: "--push";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: `Turn ${string} on or off`;
        }, {
            readonly name: "--slack";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: `Turn ${string} on or off`;
        }, {
            readonly name: "--email";
            readonly takesValue: true;
            readonly valueName: "on|off";
            readonly summary: `Turn ${string} on or off`;
        }];
    };
}>;
export default _default;
