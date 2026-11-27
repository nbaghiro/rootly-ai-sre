import { plural } from "../../shared/text";
import Anthropic from "@anthropic-ai/sdk";
import type { Alert, InvestigationEvent } from "../../shared/types";
import type { Sources } from "../sources";
import type { Draft } from "./draft";
import { finalize, type Finalized } from "./findings";
import { gather, type Gathered } from "./gather";
import { heuristicDraft } from "./heuristics";
import { LlmError, reasonWithClaude, type LlmConfig, type ToolCall, type ToolReply } from "./llm";
import { describeCall, ToolError, Toolbox } from "./tools";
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

    if (gathered.telemetry === "none") {
        return noTelemetry(options, gathered, tracer, started);
    }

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
    const toolbox = new Toolbox(alert, sources, gathered);
    const runTool = async (call: ToolCall): Promise<ToolReply> => {
        try {
            const outcome = await tracer.run(
                `tool-${call.index}`,
                {
                    tool: `agent.${call.name}`,
                    label: describeCall(call.name, call.input),
                    input: JSON.stringify(call.input),
                },
                async () => {
                    const result = await toolbox.run(call.name, call.input);
                    return {
                        result,
                        summary: result.summary,
                        detail: result.added.map((e) => `${e.id} ${e.title}`.slice(0, 140)),
                    };
                },
            );
            if (outcome.added.length) emit({ type: "evidence", evidence: [...gathered.evidence] });
            return { content: outcome.content, isError: false };
        } catch (error) {
            if (error instanceof ToolError) return { content: error.message, isError: true };
            return { content: "The tool failed; try another approach.", isError: true };
        }
    };
    let modelResult: Finalized | undefined;
    try {
        modelResult = await tracer.run(
            "reason",
            {
                tool: "claude.messages",
                input: `${config.model}, effort ${config.effort}, up to ${plural(config.maxToolCalls, "tool call")}`,
            },
            async () => {
                const { draft, usage } = await reasonWithClaude({
                    config,
                    alert,
                    gathered,
                    catalog: sources.catalog.services(),
                    onReasoning: (text) => emit({ type: "reasoning", text }),
                    runTool: config.maxToolCalls > 0 ? runTool : undefined,
                });
                emit({ type: "llm", usage });
                const result = finalizeDraft(draft, "llm", false);
                return {
                    result,
                    summary: `${plural(result.findings.hypotheses.length, "hypothesis", "hypotheses")} after ${plural(usage.toolCalls, "tool call")}, ${(usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens).toLocaleString("en-US")} in / ${usage.outputTokens.toLocaleString("en-US")} out tokens, $${usage.costUsd.toFixed(3)}`,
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

/** Nothing to reason over: say so plainly instead of guessing from another service's data. */
async function noTelemetry(
    options: InvestigateOptions,
    gathered: Gathered,
    tracer: Tracer,
    started: number,
): Promise<InvestigationResult> {
    const { alert, sources, emit } = options;
    const note = sources.catalog.service(alert.service)
        ? `${alert.service} is in the service catalog, but no source has metrics for it, including ${alert.metric}.`
        : `No service named ${alert.service} in the catalog, and no series named ${alert.metric}.`;
    const draft: Draft = {
        headline: `No telemetry for ${alert.service}, so there is nothing to investigate yet.`,
        hypotheses: [
            {
                title: `No data for ${alert.service}`,
                kind: "unknown",
                summary: note,
                reasoning:
                    "The connected sources have no record of this service. Check the service name in the alert labels, or connect the source that monitors it.",
                confidence: 0,
                evidenceIds: [gathered.alertMetricId],
                disproveBy: `A series named ${alert.metric} or a catalog entry for ${alert.service}`,
            },
        ],
        actions: [],
        ruledOut: [],
    };
    tracer.skip("reason", "No telemetry to reason over");
    const result = finalize({
        draft,
        alert,
        gathered,
        catalog: sources.catalog,
        source: "heuristic",
        preliminary: false,
    });
    result.findings.noTelemetry = note;
    emit({ type: "mode", mode: "heuristic", reason: note });
    emit({
        type: "findings",
        findings: result.findings,
        timeToFirstHypothesisMs: Date.now() - started,
    });
    tracer.skip("verify", "Nothing cited");
    tracer.skip("actions", "No actions without data");
    return { final: result, usedModel: false };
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
