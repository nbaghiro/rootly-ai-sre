import Anthropic from "@anthropic-ai/sdk";
import { describe, expect, it } from "vitest";
import type { InvestigationEvent } from "../../shared/types";
import { alertFromWorld, normalizeWebhook } from "../alerts";
import { materialize, NO_DATA_WORLD } from "../data/scenarios";
import { mockSources } from "../sources";
import type { Draft } from "./draft";
import { investigate } from "./index";
import type { LlmConfig } from "./llm";

type Block =
    { type: "text"; text: string } | { type: "tool_use"; id: string; name: string; input: unknown };

interface Turn {
    blocks: Block[];
    stop: "end_turn" | "tool_use";
}

function sse(turn: Turn): string {
    const events: object[] = [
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
                usage: { input_tokens: 1000, output_tokens: 0 },
            },
        },
    ];
    turn.blocks.forEach((block, index) => {
        if (block.type === "text") {
            events.push(
                { type: "content_block_start", index, content_block: { type: "text", text: "" } },
                {
                    type: "content_block_delta",
                    index,
                    delta: { type: "text_delta", text: block.text },
                },
            );
        } else {
            events.push(
                {
                    type: "content_block_start",
                    index,
                    content_block: { type: "tool_use", id: block.id, name: block.name, input: {} },
                },
                {
                    type: "content_block_delta",
                    index,
                    delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
                },
            );
        }
        events.push({ type: "content_block_stop", index });
    });
    events.push(
        {
            type: "message_delta",
            delta: { stop_reason: turn.stop, stop_sequence: null },
            usage: { output_tokens: 100 },
        },
        { type: "message_stop" },
    );
    return events
        .map((e) => `event: ${(e as { type: string }).type}\ndata: ${JSON.stringify(e)}\n\n`)
        .join("");
}

interface RequestBody {
    tools?: { name: string }[];
    tool_choice?: { type: string };
    messages: { role: string; content: unknown }[];
}

/** A model that plays back scripted turns and records every request it receives. */
function scriptedModel(turns: Turn[], maxToolCalls: number) {
    const requests: RequestBody[] = [];
    const fetch = async (_url: string | URL | Request, init?: RequestInit) => {
        requests.push(JSON.parse(String(init?.body)) as RequestBody);
        const turn = turns[requests.length - 1];
        if (!turn) throw new Error("The model was called more often than scripted");
        return new Response(sse(turn), { headers: { "content-type": "text/event-stream" } });
    };
    const config: LlmConfig = {
        client: new Anthropic({ apiKey: "test", fetch, maxRetries: 0 }),
        model: "claude-opus-5-5",
        effort: "medium",
        maxToolCalls,
    };
    return { config, requests };
}

const toolCall = (id: string, name: string, input: unknown): Block => ({
    type: "tool_use",
    id,
    name,
    input,
});

const answer = (draft: Draft): Turn => ({
    blocks: [{ type: "text", text: JSON.stringify(draft) }],
    stop: "end_turn",
});

function backfillDraft(evidenceIds: string[]): Draft {
    return {
        headline: "A reporting backfill is saturating inventory-db",
        hypotheses: [
            {
                title: "reporting-etl backfill took inventory-db connections",
                kind: "capacity",
                summary: "s",
                reasoning: "r",
                confidence: 0.85,
                evidenceIds,
                disproveBy: "d",
            },
        ],
        actions: [],
        ruledOut: [],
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
    return { events, result };
}

function toolResults(body: RequestBody | undefined) {
    const last = body?.messages.at(-1);
    return (last?.content ?? []) as { tool_use_id: string; is_error?: boolean; content: string }[];
}

describe("agent loop", () => {
    it("fetches evidence the first pack lacks and lets the model cite it", async () => {
        const { config, requests } = scriptedModel(
            [
                {
                    blocks: [toolCall("t1", "check_dependency", { name: "inventory-db" })],
                    stop: "tool_use",
                },
                {
                    blocks: [
                        toolCall("t2", "fetch_logs", {
                            service: "reporting-etl",
                            contains: "backfill",
                        }),
                    ],
                    stop: "tool_use",
                },
                answer(
                    backfillDraft(["metric:reporting-etl.rps", "dep:inventory-svc>inventory-db"]),
                ),
            ],
            4,
        );
        const { events, result } = await run("db-contention", config);

        expect(requests).toHaveLength(3);
        expect(requests[0]?.tools?.map((t) => t.name)).toContain("check_dependency");
        expect(toolResults(requests[1])[0]?.content).toContain("[metric:reporting-etl.rps]");
        expect(toolResults(requests[2])[0]?.content).toContain("stock_movements");

        const top = result.final.findings.hypotheses[0];
        expect(top?.verification.status).toBe("verified");
        expect(top?.evidenceIds).toEqual([
            "metric:reporting-etl.rps",
            "dep:inventory-svc>inventory-db",
        ]);

        const evidence = events.findLast((e) => e.type === "evidence");
        const fetched =
            evidence?.type === "evidence" ? evidence.evidence.filter((e) => e.fetchedBy) : [];
        expect(fetched.map((e) => e.fetchedBy)).toContain("fetch_logs");
        expect(fetched.find((e) => e.id === "metric:reporting-etl.rps")?.fetchedBy).toBe(
            "check_dependency",
        );

        const steps = events.flatMap((e) => (e.type === "step" ? [e.step] : []));
        const tools = steps.filter((s) => s.id.startsWith("tool-") && s.status === "done");
        expect(tools.map((s) => s.label)).toEqual([
            "check_dependency inventory-db",
            "fetch_logs reporting-etl backfill",
        ]);
        const usage = events.find((e) => e.type === "llm");
        expect(usage?.type === "llm" && usage.usage.toolCalls).toBe(2);
        expect(usage?.type === "llm" && usage.usage.turns).toBe(3);
    });

    it("stops running tools at the budget and makes the model answer", async () => {
        const { config, requests } = scriptedModel(
            [
                {
                    blocks: [
                        toolCall("t1", "fetch_metrics", { service: "inventory-svc" }),
                        toolCall("t2", "fetch_metrics", { service: "reporting-etl" }),
                        toolCall("t3", "fetch_logs", { service: "reporting-etl", contains: null }),
                    ],
                    stop: "tool_use",
                },
                answer(backfillDraft(["metric:reporting-etl.rps"])),
            ],
            2,
        );
        const { events } = await run("db-contention", config);

        const results = toolResults(requests[1]);
        expect(results.map((r) => Boolean(r.is_error))).toEqual([false, false, true]);
        expect(results[2]?.content).toContain("budget of 2 tool calls");
        expect(requests[1]?.tool_choice).toEqual({ type: "none" });
        expect(requests[0]?.tool_choice).toEqual({ type: "auto" });
        const usage = events.find((e) => e.type === "llm");
        expect(usage?.type === "llm" && usage.usage.toolCalls).toBe(2);
    });

    it("returns tool errors to the model instead of failing the investigation", async () => {
        const { config, requests } = scriptedModel(
            [
                {
                    blocks: [
                        toolCall("t1", "fetch_logs", { service: "orders-svc", contains: null }),
                        toolCall("t2", "list_deploys", { service: null }),
                    ],
                    stop: "tool_use",
                },
                answer(backfillDraft(["metric:reporting-etl.rps"])),
            ],
            4,
        );
        const { events, result } = await run("db-contention", config);

        const results = toolResults(requests[1]);
        expect(results.every((r) => r.is_error)).toBe(true);
        expect(results[0]?.content).toContain("No service named orders-svc");
        expect(results[1]?.content).toContain("Invalid input for list_deploys");

        const failed = events.flatMap((e) =>
            e.type === "step" && e.step.status === "failed" ? [e.step.id] : [],
        );
        expect(failed.sort()).toEqual(["tool-1", "tool-2"]);
        expect(result.usedModel).toBe(true);
        // The model cited an item it never fetched, so verification drops the citation.
        expect(result.final.findings.hypotheses[0]?.verification.status).toBe("unsupported");
    });

    it("sends no tools when the budget is zero", async () => {
        const { config, requests } = scriptedModel([answer(backfillDraft([]))], 0);
        await run("db-contention", config);
        expect(requests[0]?.tools).toBeUndefined();
    });
});

describe("alerts on services with no telemetry", () => {
    it("routes an unknown service to the empty world", () => {
        const normalized = normalizeWebhook({ title: "orders-svc errors", service: "orders-svc" });
        expect(normalized.scenarioId).toBe(NO_DATA_WORLD);
    });

    it("reports missing telemetry without calling the model", async () => {
        const { config, requests } = scriptedModel([], 4);
        const world = materialize(NO_DATA_WORLD, Date.UTC(2026, 10, 18, 9, 0, 0));
        const events: InvestigationEvent[] = [];
        const result = await investigate({
            alert: {
                ...alertFromWorld(world),
                service: "orders-svc",
                metric: "orders-svc.http_5xx_rate",
            },
            sources: mockSources(world, 0),
            llm: config,
            emit: (e) => events.push(e),
        });
        expect(requests).toHaveLength(0);
        expect(result.final.findings.noTelemetry).toContain("orders-svc");
        expect(result.final.findings.hypotheses[0]?.kind).toBe("unknown");
        expect(result.final.findings.actions).toHaveLength(0);
        expect(
            events.some(
                (e) => e.type === "step" && e.step.id === "deploys" && e.step.status === "skipped",
            ),
        ).toBe(true);
    });
});
