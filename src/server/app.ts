import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { MetricSeries } from "../shared/types";
import { alertFromWorld, CustomAlertSchema, normalizeWebhook } from "./alerts";
import { listScenarios, materialize, scenarioIds, worldServices } from "./data/scenarios";
import { logger } from "./logger";
import type { IncidentStore } from "./store";

const MAX_POINTS = 480;

function downsample(series: MetricSeries, start: number, end: number): MetricSeries {
    const points = series.points.filter((p) => p.t >= start && p.t <= end);
    const stride = Math.max(1, Math.ceil(points.length / MAX_POINTS));
    return { ...series, points: points.filter((_, i) => i % stride === 0) };
}

export function createApp(store: IncidentStore): Hono {
    const app = new Hono().basePath("/api");

    app.onError((error, c) => {
        logger.error("request failed", { path: c.req.path, error: error.message });
        return c.json({ error: error.message }, 500);
    });

    app.get("/health", (c) => c.json({ ok: true, mode: store.mode, model: store.model ?? null }));

    app.get("/scenarios", (c) => c.json(listScenarios()));

    app.get("/worlds/:id/services", (c) => {
        const id = c.req.param("id");
        if (!scenarioIds().includes(id)) return c.json({ error: "Unknown world" }, 404);
        return c.json(worldServices(id));
    });

    app.get("/incidents", (c) => c.json(store.list()));

    app.get("/incidents/:id", (c) => {
        const incident = store.get(c.req.param("id"));
        return incident ? c.json(incident) : c.json({ error: "Not found" }, 404);
    });

    app.get("/incidents/:id/series", (c) => {
        const incident = store.get(c.req.param("id"));
        if (!incident) return c.json({ error: "Not found" }, 404);
        const keys = (c.req.query("keys") ?? incident.alert.metric).split(",").slice(0, 8);
        const world = materialize(incident.alert.worldId, Date.parse(incident.alert.firedAt));
        const end = Date.parse(incident.alert.firedAt);
        const start = incident.window ? Date.parse(incident.window.start) : end - 3 * 3_600_000;
        return c.json(
            world.metrics.filter((m) => keys.includes(m.key)).map((m) => downsample(m, start, end)),
        );
    });

    app.get("/incidents/:id/events", (c) => {
        const id = c.req.param("id");
        const incident = store.get(id);
        if (!incident) return c.json({ error: "Not found" }, 404);
        return streamSSE(c, async (stream) => {
            let open = true;
            const unsubscribe = store.subscribe(id, (event) => {
                stream
                    .writeSSE({ event: event.type, data: JSON.stringify(event) })
                    .catch(() => unsubscribe());
            });
            stream.onAbort(() => {
                open = false;
                unsubscribe();
            });
            await stream.writeSSE({
                event: "snapshot",
                data: JSON.stringify({ type: "snapshot", incident: store.get(id) }),
            });
            while (open) {
                await stream.sleep(15_000);
                if (open) await stream.writeSSE({ event: "ping", data: "{}" });
            }
        });
    });

    app.post("/incidents/:id/rerun", (c) => {
        const incident = store.rerun(c.req.param("id"));
        return incident ? c.json(incident) : c.json({ error: "Not found" }, 404);
    });

    app.post("/incidents/:id/feedback", async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as {
            hypothesisId?: string;
            verdict?: "confirmed" | "rejected" | null;
        };
        if (!body.hypothesisId || !["confirmed", "rejected", null].includes(body.verdict ?? null)) {
            return c.json({ error: "Send {hypothesisId, verdict}" }, 400);
        }
        const ok = await store.feedback(c.req.param("id"), body.hypothesisId, body.verdict ?? null);
        return ok ? c.json({ ok }) : c.json({ error: "Not found" }, 404);
    });

    /** Fire a scenario alert now, or a custom alert against a scenario's data. */
    app.post("/alerts", async (c) => {
        const body = (await c.req.json().catch(() => ({}))) as Record<string, unknown>;
        const now = Date.now();
        if (typeof body.scenarioId === "string") {
            if (!scenarioIds().includes(body.scenarioId)) {
                return c.json({ error: "Unknown scenario" }, 400);
            }
            const incident = store.open(alertFromWorld(materialize(body.scenarioId, now)));
            return c.json(incident, 201);
        }
        const custom = CustomAlertSchema.safeParse(body);
        if (!custom.success) return c.json({ error: custom.error.issues[0]?.message }, 400);
        const world = materialize(custom.data.worldId, now);
        const metric = world.services
            .find((s) => s.name === custom.data.service)
            ?.metrics.find((m) => m.key === custom.data.metric);
        const signal =
            custom.data.signal ??
            (metric && metric.signal !== "throughput" ? metric.signal : "errors");
        const alert = {
            ...alertFromWorld(world),
            title: custom.data.title,
            service: custom.data.service,
            metric: custom.data.metric,
            severity: custom.data.severity,
            signal,
            description: "Created from the console",
            labels: { env: "production" },
        };
        return c.json(store.open(alert), 201);
    });

    /** Accepts Alertmanager or generic JSON. `?scenario=` picks which mock data to use. */
    app.post("/webhooks/alert", async (c) => {
        const body: unknown = await c.req.json().catch(() => undefined);
        let normalized;
        try {
            normalized = normalizeWebhook(body, c.req.query("scenario"));
        } catch (error) {
            return c.json({ error: error instanceof Error ? error.message : "Bad payload" }, 400);
        }
        const world = materialize(normalized.scenarioId, Date.now());
        const { scenarioId, ...fields } = normalized;
        const incident = store.open({ ...alertFromWorld(world, normalized.source), ...fields });
        logger.info("webhook alert", { incident: incident.id, scenario: scenarioId });
        return c.json(
            { incident: incident.id, url: `/incidents/${incident.id}`, scenario: scenarioId },
            202,
        );
    });

    return app;
}
