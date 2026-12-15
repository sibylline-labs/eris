/**
 * The doctor plugin's manifest: `eris doctor`, one local pass over Claude
 * usage, spend and agent setup — plus signed-in org and repo checks when
 * present (docs/DOCTOR.md).
 *
 * Data plus a lazy handler thunk: nothing here loads Effect, Hera or fs.
 */

import { definePlugin } from "../../src/cli/plugin";

export const DOCTOR_ROWS = {
  doctor: {
    impl: "ts",
    summary: "Check Claude usage, quota burn, agent setup, and any signed-in org or eris repo (--usage, --fix)",
    json: true,
    flags: [
      { name: "--usage", takesValue: false, summary: "Run only local AI-agent usage, quota and setup checks (skip org and repo checks)" },
      { name: "--days", takesValue: true, valueName: "n", summary: "Days of local agent transcripts to inspect (default: 14, range: 1-365)" },
      { name: "--project", takesValue: true, valueName: "name", summary: "Narrow usage checks to projects whose path or name matches" },
      { name: "--org", takesValue: true, valueName: "id", summary: "Check only this signed-in org (machine, usage and repo checks still run)" },
      { name: "--fix", takesValue: false, summary: "Apply safe local repairs (such as tightening ~/.eris/yaks.json mode to 0600)" },
    ],
    usage: "[--usage] [--days <n>] [--project <name>] [--org <id>] [--fix]",
  },
} as const;

const JSON_FIX = `  eris doctor                              one eris.doctor v1 document: orgs, checks[], summary, usage?
`;

export default definePlugin({
  name: "doctor",
  rows: DOCTOR_ROWS,
  handlers: {
    doctor: async () => (await import("./run")).runDoctor,
  },
  jsonFix: JSON_FIX,
});
