import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Alert, LlmUsage } from "../../shared/types";
import type { ServiceDef } from "../data/world";
import { DraftSchema, type Draft } from "./draft";
import type { Gathered } from "./gather";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt";
import { TOOL_DEFINITIONS } from "./tools";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface LlmConfig {
    client: Anthropic;
    model: string;
    effort: Effort;
    /** Follow-up evidence requests allowed per investigation. 0 means a single pass. */
    maxToolCalls: number;
}

/** USD per million tokens: input, output, cache read. Cache writes bill at 1.25x input. */
const PRICING: Record<string, [number, number, number]> = {
    "claude-opus-5-5": [4, 20, 0.2],
    "claude-opus-5": [5, 25, 0.5],
    "claude-opus-4-8": [5, 25, 0.5],
    "claude-sonnet-5-5": [2, 10, 0.1],
    "claude-sonnet-5": [2, 10, 0.2],
    "claude-haiku-5-5": [0.1, 0.5, 0.01],
};

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"];

export class LlmError extends Error {}

export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | undefined {
    if (!env.ANTHROPIC_API_KEY) return undefined;
    const effort = EFFORTS.find((e) => e === env.ANTHROPIC_EFFORT) ?? "medium";
    const maxToolCalls = Number(env.ANTHROPIC_MAX_TOOL_CALLS ?? 4);
    return {
        client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 120_000 }),
        model: env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
        effort,
        maxToolCalls: Number.isFinite(maxToolCalls) ? Math.max(0, Math.floor(maxToolCalls)) : 4,
    };
}

export interface ToolCall {
    id: string;
    name: string;
    input: unknown;
    /** 1-based position among this investigation's tool calls. */
    index: number;
}

export interface ToolReply {
    content: string;
    isError: boolean;
}

/** Re-issued turns after a dropped stream or unparseable tool input, before giving up. */
const STREAM_RETRIES = 2;

/**
 * Asks Claude for ranked hypotheses over the gathered evidence. When `runTool` is given,
 * the model may first request more evidence, up to `maxToolCalls` calls; after that the
 * tools stay declared but `tool_choice: none` makes it answer. Streams the reasoning
 * summary through `onReasoning` and returns the structured draft.
 */
export async function reasonWithClaude(input: {
    config: LlmConfig;
    alert: Alert;
    gathered: Gathered;
    catalog: ServiceDef[];
    onReasoning: (text: string) => void;
    runTool?: (call: ToolCall) => Promise<ToolReply>;
}): Promise<{ draft: Draft; usage: LlmUsage }> {
    const { config, runTool } = input;
    const budget = runTool ? config.maxToolCalls : 0;
    const started = Date.now();
    const usage: LlmUsage = {
        model: config.model,
        servedBy: config.model,
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0,
        durationMs: 0,
        stopReason: null,
        turns: 0,
        toolCalls: 0,
    };
    const messages: Anthropic.Beta.BetaMessageParam[] = [
        {
            role: "user",
            content: buildUserPrompt(input.alert, input.gathered, budget, input.catalog),
        },
    ];
    let retries = 0;

    for (let turn = 0; turn <= budget + 1; turn++) {
        const exhausted = usage.toolCalls >= budget;
        const stream = config.client.beta.messages.stream({
            model: config.model,
            max_tokens: 32000,
            betas: ["server-side-fallback-2026-07-01"],
            fallbacks: "default",
            thinking: { type: "adaptive", display: "summarized" },
            output_config: { effort: config.effort, format: betaZodOutputFormat(DraftSchema) },
            cache_control: { type: "ephemeral" },
            system: SYSTEM_PROMPT,
            ...(budget > 0
                ? { tools: TOOL_DEFINITIONS, tool_choice: { type: exhausted ? "none" : "auto" } }
                : {}),
            messages,
        });

        let message;
        try {
            for await (const event of stream) {
                if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") {
                    input.onReasoning(event.delta.thinking);
                }
            }
            message = await stream.finalMessage();
            retries = 0;
        } catch (error) {
            if (error instanceof Anthropic.APIError || retries++ >= STREAM_RETRIES) throw error;
            turn--;
            continue;
        }

        addUsage(usage, message);
        usage.turns += 1;
        usage.stopReason = message.stop_reason;
        usage.durationMs = Date.now() - started;

        if (message.stop_reason === "refusal") {
            throw new LlmError("The model declined this request");
        }
        if (message.stop_reason === "max_tokens") {
            throw new LlmError("The model ran out of output tokens before finishing");
        }

        const calls = message.content.filter(
            (b): b is Anthropic.Beta.BetaToolUseBlock => b.type === "tool_use",
        );
        if (message.stop_reason !== "tool_use" || calls.length === 0 || !runTool) {
            const parsed = message.parsed_output;
            if (!parsed) {
                throw new LlmError("The model response did not match the findings schema");
            }
            return { draft: parsed, usage };
        }

        messages.push({ role: "assistant", content: message.content });
        const results = await Promise.all(
            calls.map(async (call): Promise<Anthropic.Beta.BetaToolResultBlockParam> => {
                if (usage.toolCalls >= budget) {
                    return {
                        type: "tool_result",
                        tool_use_id: call.id,
                        is_error: true,
                        content: `The budget of ${budget} tool calls is used up. Answer with the evidence you have.`,
                    };
                }
                usage.toolCalls += 1;
                const reply = await runTool({
                    id: call.id,
                    name: call.name,
                    input: call.input,
                    index: usage.toolCalls,
                });
                return {
                    type: "tool_result",
                    tool_use_id: call.id,
                    is_error: reply.isError,
                    content: reply.content,
                };
            }),
        );
        messages.push({ role: "user", content: results });
    }
    throw new LlmError("The model kept requesting evidence past its budget");
}

function addUsage(usage: LlmUsage, message: Anthropic.Beta.BetaMessage): void {
    const [inPrice, outPrice, cachePrice] = PRICING[message.model] ??
        PRICING[usage.model] ?? [4, 20, 0.2];
    const read = message.usage.cache_read_input_tokens ?? 0;
    const write = message.usage.cache_creation_input_tokens ?? 0;
    usage.servedBy = message.model;
    usage.inputTokens += message.usage.input_tokens;
    usage.outputTokens += message.usage.output_tokens;
    usage.cacheReadTokens += read;
    usage.cacheWriteTokens += write;
    const cost =
        (message.usage.input_tokens * inPrice +
            message.usage.output_tokens * outPrice +
            read * cachePrice +
            write * inPrice * 1.25) /
        1_000_000;
    usage.costUsd = Math.round((usage.costUsd + cost) * 10_000) / 10_000;
}

/** What the same tokens would cost with no prompt cache hits, for comparing runs fairly. */
export function uncachedCost(usage: LlmUsage): number {
    const [inPrice, outPrice] = PRICING[usage.servedBy] ?? PRICING[usage.model] ?? [4, 20, 0.2];
    const input = usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens;
    return (input * inPrice + usage.outputTokens * outPrice) / 1_000_000;
}
