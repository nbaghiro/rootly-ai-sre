import "dotenv/config";
import { serve } from "@hono/node-server";
import { join } from "node:path";
import { alertFromWorld } from "./alerts";
import { materialize, scenarioIds } from "./data/scenarios";
import { createApp } from "./app";
import { llmConfigFromEnv } from "./investigator/llm";
import { logger } from "./logger";
import { IncidentStore } from "./store";

const port = Number(process.env.API_PORT ?? 8141);
const llm = llmConfigFromEnv();
const store = new IncidentStore({
    llm,
    sourceLatencyMs: Number(process.env.MOCK_SOURCE_LATENCY_MS ?? 350),
    feedbackFile: join(process.cwd(), ".data", "feedback.jsonl"),
});

if (process.env.SEED_ALERTS !== "false") {
    // A few alerts that fired earlier, so the inbox is not empty on first load.
    const minutesAgo = [4, 17, 38, 72, 131];
    scenarioIds().forEach((id, i) => {
        const firedAt = Date.now() - (minutesAgo[i] ?? 200) * 60_000;
        store.open(
            alertFromWorld(materialize(id, firedAt), i % 2 ? "alertmanager" : "generic-webhook"),
        );
    });
}

serve({ fetch: createApp(store).fetch, port }, (info) => {
    logger.info("api listening", {
        url: `http://localhost:${info.port}`,
        mode: llm ? "llm" : "heuristic",
        model: llm?.model,
    });
});
