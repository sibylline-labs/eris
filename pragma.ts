/**
 * The architecture rules for this repository. eris is a command line tool and the libraries it
 * publishes: it deploys nothing, so it owns no domain object and no store.
 */
import { defineArchetype, defineEstate, defineService } from "@sibylline-labs/pragma";

export const Cli = defineArchetype("Cli", {
  summary: "A command line tool. It deploys nothing, so it owns no domain object and no store.",
  graph: { owns: "none" },
  overrides: { mode: "deny" },
});

export const eris = defineService("eris", { archetype: Cli });

export default defineEstate({ name: "eris", archetypes: [Cli] });
