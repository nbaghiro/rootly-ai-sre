import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import type { Alert, LlmUsage } from "../../shared/types";
import { DraftSchema, type Draft } from "./draft";
import type { Gathered } from "./gather";
import { buildUserPrompt, SYSTEM_PROMPT } from "./prompt";

export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface LlmConfig {
    client: Anthropic;
    model: string;
    effort: Effort;
}

/** USD per million tokens: input, output, cache read. */
const PRICING: Record<string, [number, number, number]> = {
    "claude-opus-5-5": [4, 20, 0.2],
    "claude-opus-5": [5, 25, 0.5],
    "claude-opus-4-8": [5, 25, 0.5],
    "claude-sonnet-5-5": [2, 10, 0.1],
    "claude-sonnet-5": [2, 10, 0.2],
    "claude-haiku-5-5": [0.1, 0.5, 0.01],
};

export class LlmError extends Error {}

export function llmConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LlmConfig | undefined {
    if (!env.ANTHROPIC_API_KEY) return undefined;
    const effort = (env.ANTHROPIC_EFFORT ?? "medium") as Effort;
    return {
        client: new Anthropic({ apiKey: env.ANTHROPIC_API_KEY, maxRetries: 2, timeout: 120_000 }),
        model: env.ANTHROPIC_MODEL ?? "claude-opus-5-5",
        effort,
    };
}

/**
 * Asks Claude for ranked hypotheses over the gathered evidence. Streams the model's
 * reasoning summary through `onReasoning`, and returns the structured draft.
 */
export async function reasonWithClaude(input: {
    config: LlmConfig;
    alert: Alert;
    gathered: Gathered;
    onReasoning: (text: string) => void;
}): Promise<{ draft: Draft; usage: LlmUsage }> {
    const { config } = input;
    const started = Date.now();
    const stream = config.client.beta.messages.stream({
        model: config.model,
        max_tokens: 32000,
        betas: ["server-side-fallback-2026-07-01"],
        fallbacks: "default",
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: config.effort, format: betaZodOutputFormat(DraftSchema) },
        system: SYSTEM_PROMPT,
        messages: [{ role: "user", content: buildUserPrompt(input.alert, input.gathered) }],
    });

    for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "thinking_delta") {
            input.onReasoning(event.delta.thinking);
        }
    }
    const message = await stream.finalMessage();

    const [inPrice, outPrice, cachePrice] = PRICING[config.model] ?? [4, 20, 0.2];
    const cacheRead = message.usage.cache_read_input_tokens ?? 0;
    const usage: LlmUsage = {
        model: config.model,
        servedBy: message.model,
        inputTokens: message.usage.input_tokens,
        outputTokens: message.usage.output_tokens,
        cacheReadTokens: cacheRead,
        costUsd:
            Math.round(
                ((message.usage.input_tokens * inPrice +
                    message.usage.output_tokens * outPrice +
                    cacheRead * cachePrice) /
                    1_000_000) *
                    10_000,
            ) / 10_000,
        durationMs: Date.now() - started,
        stopReason: message.stop_reason,
    };

    if (message.stop_reason === "refusal") {
        throw new LlmError("The model declined this request");
    }
    if (message.stop_reason === "max_tokens") {
        throw new LlmError("The model ran out of output tokens before finishing");
    }
    const parsed = message.parsed_output;
    if (!parsed) {
        throw new LlmError("The model response did not match the findings schema");
    }
    return { draft: parsed, usage };
}
