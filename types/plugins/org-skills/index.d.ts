/** `eris org-skills`: install the org's skills repo for your coding agents (org-skills.ts, docs/ORG-SKILLS.md). */
declare const _default: import("../../src/sdk").ErisPlugin<{
    readonly "org-skills": {
        readonly impl: "ts";
        readonly summary: "Your org's skills repo (Gates skills_repo): install it into ~/.claude, ~/.agents and ~/.config/opencode";
    };
    readonly "org-skills install": {
        readonly summary: "Fetch the org's skills repo into ~/.eris/skills/<orgId>/, lint it, and link it (refuses a home bound to another org)";
        readonly json: true;
        readonly flags: readonly [{
            readonly name: "--project";
            readonly takesValue: false;
            readonly summary: string;
        }, {
            readonly name: "--switch-global";
            readonly takesValue: false;
            readonly summary: string;
        }];
        readonly usage: "[--project | --switch-global]";
        readonly example: "eris org-skills install";
    };
}>;
export default _default;
