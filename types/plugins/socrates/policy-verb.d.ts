/**
 * policy-verb.ts — `eris socrates policy [--cached]`, loaded only when `eris socrates policy`
 * dispatches (./submit.ts routes the group).
 *
 * Prints the policy a stamp will be scored under: the org's, fetched from the endpoint and cached
 * in ~/.eris/socrates-policy.json, merged with the stricter-only layer the repo's nearest
 * `eris.yaml` sets under `socrates.policy` (./policy.ts). The module is named for the verb, not
 * `policy.ts`, which holds the cache and the merge every stamping verb shares.
 *
 * Invariants:
 *   - Without `--cached`, one GET refreshes the cache (the policy in hand is the one cached), and
 *     the previous hash is shown beside the new one when they differ.
 *   - `--cached` makes no request and needs no login: it prints the cache, and fails
 *     (`socrates-policy-not-cached`) when there is none, never printing the rubric's defaults as if
 *     they were the org's.
 *   - The repo layer is merged as `classify` merges it, so a layer that loosens the org policy is
 *     refused here too. For a rubric this build does not score, the served policy is printed as
 *     it is and the layer is reported as not applied: it cannot be checked against questions this
 *     build does not know.
 */
import { type VerbContext } from "../../src/cli/plugin";
import { type SocratesDeps } from "./client";
export declare const POLICY_USAGE = "Usage: eris socrates policy [--cached]\n\nPrint the org's scoring policy as stamps carry it, and refresh the cache:\n\n  org policy: <hash12> (<rubric>)\n  changed: <old12> -> <new12>        only when the refresh moved the hash\n  threshold: <n>[ (org <n>)]         the repo layer's, when it raised it\n  enabled gates: <questions>\n  repo layer: none | <eris.yaml> (<what it sets>)\n\nThe policy is fetched from the endpoint and written to ~/.eris/socrates-policy.json\n(a stamp refetches a copy over an hour old). The repo layer is the nearest\neris.yaml's socrates.policy, which can only make the org's policy stricter;\n'eris socrates classify --help' shows its keys. --output json prints\n{rubric_version, policy_hash, cached, fetched_at, org_policy, policy,\nrepo_policy, repo_policy_path, changed?: {from, to}, contract_version}: policy\nis the effective policy, org_policy the one served.\n\n  --cached   print the cached policy; make no request (and need no login). Fails\n             when nothing is cached\n\nSign in first with 'eris login' (not needed with --cached).\n";
export declare function runPolicy(args: string[], ctx: VerbContext, deps?: SocratesDeps): Promise<number>;
