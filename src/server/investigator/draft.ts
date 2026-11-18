import { z } from "zod";

export const ROOT_CAUSE_KINDS = [
    "code_change",
    "config_change",
    "dependency",
    "capacity",
    "unknown",
] as const;

export const ACTION_KINDS = [
    "rollback_deploy",
    "revert_pr",
    "flip_flag",
    "page_owner",
    "check_dependency",
    "enable_failover",
    "scale_out",
    "restart",
    "monitor",
    "investigate",
] as const;

/**
 * The shape both reasoners produce. The model fills it through structured output; the
 * heuristic reasoner builds it directly. Commands are never part of it: they are rendered
 * from templates and the cited evidence afterwards.
 */
export const DraftSchema = z.object({
    headline: z
        .string()
        .describe("One sentence an on-call engineer can read in two seconds. No hedging words."),
    hypotheses: z
        .array(
            z.object({
                title: z.string().describe("Short statement of the cause, under 90 characters"),
                kind: z.enum(ROOT_CAUSE_KINDS),
                summary: z.string().describe("What likely happened and why, in 1-2 sentences"),
                reasoning: z
                    .string()
                    .describe("How the cited evidence supports this, in 2-4 sentences"),
                confidence: z.number().describe("Probability this is the root cause, 0 to 1"),
                evidenceIds: z.array(z.string()).describe("IDs from the evidence list only"),
                disproveBy: z.string().describe("The observation that would rule this out"),
            }),
        )
        .describe("Ranked, most likely first. One to four hypotheses."),
    actions: z.array(
        z.object({
            hypothesisIndex: z.number().int().describe("1-based index into hypotheses"),
            kind: z.enum(ACTION_KINDS),
            targetEvidenceId: z
                .string()
                .nullable()
                .describe("Evidence the action operates on, e.g. the deploy to roll back"),
            title: z.string().describe("Imperative, under 70 characters"),
            rationale: z.string().describe("Why this action, in one sentence"),
            risk: z.enum(["low", "medium", "high"]),
        }),
    ),
    ruledOut: z
        .array(z.object({ evidenceId: z.string(), reason: z.string() }))
        .describe("Plausible-looking evidence that is not the cause, with the reason"),
});

export type Draft = z.infer<typeof DraftSchema>;
export type DraftHypothesis = Draft["hypotheses"][number];
export type DraftAction = Draft["actions"][number];
