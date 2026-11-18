import { plural } from "../../shared/text";
import Anthropic from "@anthropic-ai/sdk";
import type { Alert, InvestigationEvent } from "../../shared/types";
import type { Sources } from "../sources";
import type { Draft } from "./draft";
import { finalize, type Finalized } from "./findings";
import { gather } from "./gather";
import { heuristicDraft } from "./heuristics";
import { LlmError, reasonWithClaude, type LlmConfig } from "./llm";
import { Tracer } from "./trace";

export interface InvestigateOptions {
    alert: Alert;
    sources: Sources;
    llm?: LlmConfig;
    emit: (event: InvestigationEvent) => void;
}

export interface InvestigationResult {
    final: Finalized;
    preliminary?: Finalized;
    usedModel: boolean;
}

/**
 * Runs one investigation: gather evidence with deterministic tools, rank it with the
 * heuristic reasoner (shown immediately), then ask the model when one is configured.
 * Everything is reported through `emit` as it happens.
 */
export async function investigate(options: InvestigateOptions): Promise<InvestigationResult> {
    const { alert, sources, emit } = options;
    const started = Date.now();
    const tracer = new Tracer(emit);

    const gathered = await gather(alert, sources, tracer);
    emit({ type: "evidence", evidence: gathered.evidence });

    const finalizeDraft = (draft: Draft, source: "llm" | "heuristic", preliminary: boolean) =>
        finalize({ draft, alert, gathered, catalog: sources.catalog, source, preliminary });

    const heuristic = finalizeDraft(
        heuristicDraft(alert, gathered),
        "heuristic",
        Boolean(options.llm),
    );

    if (!options.llm) {
        await tracer.run("reason", { tool: "heuristics.rank", input: "scored evidence" }, () => ({
            result: null,
            summary: `${plural(heuristic.findings.hypotheses.length, "hypothesis", "hypotheses")} from scoring rules`,
            detail: heuristic.findings.hypotheses.map(
                (h) => `${h.rank}. ${h.title} (${Math.round(h.confidence * 100)}%)`,
            ),
        }));
        emit({
            type: "findings",
            findings: heuristic.findings,
            timeToFirstHypothesisMs: Date.now() - started,
        });
        await reportVerification(tracer, heuristic);
        return { final: heuristic, usedModel: false };
    }

    emit({
        type: "findings",
        findings: heuristic.findings,
        timeToFirstHypothesisMs: Date.now() - started,
    });

    const config = options.llm;
    let modelResult: Finalized | undefined;
    try {
        modelResult = await tracer.run(
            "reason",
            { tool: "claude.messages", input: `${config.model}, effort ${config.effort}` },
            async () => {
                const { draft, usage } = await reasonWithClaude({
                    config,
                    alert,
                    gathered,
                    onReasoning: (text) => emit({ type: "reasoning", text }),
                });
                emit({ type: "llm", usage });
                const result = finalizeDraft(draft, "llm", false);
                return {
                    result,
                    summary: `${plural(result.findings.hypotheses.length, "hypothesis", "hypotheses")}, ${usage.inputTokens.toLocaleString("en-US")} in / ${usage.outputTokens.toLocaleString("en-US")} out tokens, $${usage.costUsd.toFixed(3)}`,
                    detail: result.findings.hypotheses.map(
                        (h) => `${h.rank}. ${h.title} (${Math.round(h.confidence * 100)}%)`,
                    ),
                };
            },
        );
    } catch (error) {
        const reason = describeModelError(error);
        emit({
            type: "mode",
            mode: "heuristic",
            reason: `Model call failed (${reason}). Showing the heuristic ranking.`,
        });
        const fallback = { ...heuristic, findings: { ...heuristic.findings, preliminary: false } };
        emit({
            type: "findings",
            findings: fallback.findings,
            timeToFirstHypothesisMs: Date.now() - started,
        });
        await reportVerification(tracer, fallback);
        return { final: fallback, preliminary: heuristic, usedModel: false };
    }

    emit({
        type: "findings",
        findings: modelResult.findings,
        timeToFirstHypothesisMs: Date.now() - started,
    });
    await reportVerification(tracer, modelResult);
    return { final: modelResult, preliminary: heuristic, usedModel: true };
}

async function reportVerification(tracer: Tracer, result: Finalized): Promise<void> {
    const { hypotheses, actions } = result.findings;
    await tracer.run("verify", { tool: "verify.citations" }, () => {
        const cited = hypotheses.reduce((n, h) => n + h.evidenceIds.length, 0);
        const flagged = hypotheses.filter((h) => h.verification.status !== "verified").length;
        return {
            result: null,
            summary: `${plural(cited, "citation")} checked; ${flagged} of ${plural(hypotheses.length, "hypothesis", "hypotheses")} flagged`,
            detail: result.notes.length
                ? result.notes
                : ["All citations resolve to gathered evidence"],
        };
    });
    await tracer.run("actions", { tool: "actions.render" }, () => ({
        result: null,
        summary: `${plural(actions.length, "action")}, ${actions.filter((a) => a.command).length} with commands`,
        detail: actions.map((a) => `${a.hypothesisId}: ${a.title}`),
    }));
}

function describeModelError(error: unknown): string {
    if (error instanceof LlmError) return error.message;
    if (error instanceof Anthropic.AuthenticationError) return "invalid API key";
    if (error instanceof Anthropic.RateLimitError) return "rate limited";
    if (error instanceof Anthropic.APIError) return `API error ${error.status ?? ""}`.trim();
    return error instanceof Error ? error.message : "unknown error";
}
