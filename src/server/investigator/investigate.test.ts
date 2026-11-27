import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { InvestigationEvent } from "../../shared/types";
import { alertFromWorld } from "../alerts";
import { materialize, scenarioIds } from "../data/scenarios";
import { mockSources } from "../sources";
import type { Draft } from "./draft";
import { investigate } from "./index";
import type { LlmConfig } from "./llm";

function sse(events: object[]): string {
    return events
        .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
        .join("");
}

/** A fetch that answers every Messages request with a canned streamed reply. */
function fakeModel(draft: Draft, status = 200): LlmConfig {
    const body = sse([
        {
            type: "message_start",
            message: {
                id: "msg_test",
                type: "message",
                role: "assistant",
                model: "claude-opus-5-5",
                content: [],
                stop_reason: null,
                stop_sequence: null,
                usage: { input_tokens: 9000, output_tokens: 0 },
            },
        },
        {
            type: "content_block_start",
            index: 0,
            content_block: { type: "thinking", thinking: "", signature: "" },
        },
        {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: "The deploy lines up with the onset." },
        },
        {
            type: "content_block_delta",
            index: 0,
            delta: { type: "signature_delta", signature: "sig" },
        },
        { type: "content_block_stop", index: 0 },
        { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
        {
            type: "content_block_delta",
            index: 1,
            delta: { type: "text_delta", text: JSON.stringify(draft) },
        },
        { type: "content_block_stop", index: 1 },
        {
            type: "message_delta",
            delta: { stop_reason: "end_turn", stop_sequence: null },
            usage: { output_tokens: 800 },
        },
        { type: "message_stop" },
    ]);
    const fetch = async () =>
        status === 200
            ? new Response(body, { headers: { "content-type": "text/event-stream" } })
            : new Response(
                  JSON.stringify({
                      type: "error",
                      error: { type: "authentication_error", message: "invalid x-api-key" },
                  }),
                  { status, headers: { "content-type": "application/json" } },
              );
    return {
        client: new Anthropic({ apiKey: "test", fetch, maxRetries: 0 }),
        model: "claude-opus-5-5",
        effort: "medium",
        maxToolCalls: 0,
    };
}

async function run(worldId: string, llm?: LlmConfig) {
    const world = materialize(worldId, Date.UTC(2026, 10, 18, 9, 0, 0));
    const events: InvestigationEvent[] = [];
    const result = await investigate({
        alert: alertFromWorld(world),
        sources: mockSources(world, 0),
        llm,
        emit: (e) => events.push(e),
    });
    return { world, events, result };
}

/** Scenarios whose cause is outside the first evidence pack, so only the agent loop finds it. */
const NEEDS_FOLLOW_UP = new Set(["db-contention"]);

describe("investigate in heuristic mode", () => {
    it.each(scenarioIds().filter((id) => !NEEDS_FOLLOW_UP.has(id)))(
        "names the ground-truth cause for %s",
        async (id) => {
            const { world, result } = await run(id);
            const top = result.final.findings.hypotheses[0];
            expect(top?.kind).toBe(world.truth.kind);
            expect(result.final.citations.valid).toBe(result.final.citations.total);
        },
    );

    it("cannot see a cause outside the first evidence pack", async () => {
        const { result, events } = await run("db-contention");
        const evidence = events.flatMap((e) => (e.type === "evidence" ? e.evidence : []));
        expect(evidence.some((e) => e.service === "reporting-etl")).toBe(false);
        expect(
            result.final.findings.hypotheses[0]?.evidenceIds.some((id) => id.includes("reporting")),
        ).toBe(false);
    });

    it("never suggests a rollback when the cause is a dependency", async () => {
        const { result } = await run("dependency-outage");
        const top = result.final.findings.hypotheses[0];
        const forTop = result.final.findings.actions.filter((a) => a.hypothesisId === top?.id);
        expect(forTop.map((a) => a.kind)).not.toContain("rollback_deploy");
    });
});

describe("investigate with a model", () => {
    const draft: Draft = {
        headline: "PR #1482 broke promo handling",
        hypotheses: [
            {
                title: "PR #1482 dereferences a missing promo",
                kind: "code_change",
                summary: "s",
                reasoning: "r",
                confidence: 0.9,
                evidenceIds: ["pr:checkout-api#1482", "deploy:d-4821", "pr:checkout-api#9999"],
                disproveBy: "d",
            },
            {
                title: "Made up",
                kind: "dependency",
                summary: "s",
                reasoning: "r",
                confidence: 0.7,
                evidenceIds: ["dep:nowhere"],
                disproveBy: "d",
            },
        ],
        actions: [
            {
                hypothesisIndex: 1,
                kind: "rollback_deploy",
                targetEvidenceId: "deploy:d-4821",
                title: "Roll back",
                rationale: "r",
                risk: "low",
            },
            {
                hypothesisIndex: 1,
                kind: "rollback_deploy",
                targetEvidenceId: "pr:checkout-api#1482",
                title: "Roll back the wrong thing",
                rationale: "r",
                risk: "low",
            },
            {
                hypothesisIndex: 2,
                kind: "check_dependency",
                targetEvidenceId: "dep:nowhere",
                title: "Check",
                rationale: "r",
                risk: "low",
            },
        ],
        ruledOut: [],
    };

    it("shows the heuristic ranking first, then verified model findings", async () => {
        const { events, result } = await run("bad-deploy", fakeModel(draft));
        const findings = events.filter((e) => e.type === "findings");
        expect(findings).toHaveLength(2);
        expect(findings[0]?.type === "findings" && findings[0].findings.preliminary).toBe(true);
        expect(events.some((e) => e.type === "reasoning")).toBe(true);

        const final = result.final.findings;
        expect(final.source).toBe("llm");
        expect(final.hypotheses[0]?.evidenceIds).toEqual(["pr:checkout-api#1482", "deploy:d-4821"]);
        expect(final.hypotheses[1]?.verification.status).toBe("unsupported");
        expect(final.actions).toHaveLength(1);
        expect(final.actions[0]?.command).toContain("rollout undo deployment/checkout-api");
        expect(result.final.citations).toEqual({ total: 4, valid: 2 });

        const usage = events.find((e) => e.type === "llm");
        expect(usage?.type === "llm" && usage.usage.costUsd).toBeCloseTo(0.052, 3);
    });

    it("falls back to the heuristic ranking when the model call fails", async () => {
        const { events, result } = await run("bad-deploy", fakeModel(draft, 401));
        expect(result.usedModel).toBe(false);
        const mode = events.find((e) => e.type === "mode");
        expect(mode?.type === "mode" && mode.reason).toContain("invalid API key");
        expect(result.final.findings.source).toBe("heuristic");
        expect(result.final.findings.preliminary).toBe(false);
    });
});
