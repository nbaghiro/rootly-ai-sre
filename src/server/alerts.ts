import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Alert, Severity, SignalKind } from "../shared/types";
import { listScenarios, NO_DATA_WORLD, worldServices } from "./data/scenarios";
import type { World } from "./data/world";

export function alertFromWorld(world: World, source: Alert["source"] = "console"): Alert {
    return {
        id: `alt_${randomUUID().slice(0, 8)}`,
        ...world.alert,
        firedAt: world.firedAt,
        source,
        worldId: world.id,
    };
}

const SEVERITIES: Severity[] = ["critical", "high", "warning", "info"];
const SIGNALS: SignalKind[] = ["errors", "latency", "saturation", "availability"];

export const CustomAlertSchema = z.object({
    worldId: z.string(),
    service: z.string(),
    metric: z.string(),
    severity: z.enum(SEVERITIES),
    title: z.string().min(3).max(140),
    signal: z.enum(SIGNALS).optional(),
});

const AlertmanagerSchema = z.object({
    version: z.string().optional(),
    status: z.string().optional(),
    alerts: z
        .array(
            z.object({
                status: z.string().optional(),
                labels: z.record(z.string(), z.string()),
                annotations: z.record(z.string(), z.string()).optional(),
                startsAt: z.string().optional(),
            }),
        )
        .min(1),
});

const GenericSchema = z.object({
    title: z.string(),
    service: z.string(),
    severity: z.string().optional(),
    metric: z.string().optional(),
    signal: z.string().optional(),
    description: z.string().optional(),
    scenario: z.string().optional(),
    labels: z.record(z.string(), z.string()).optional(),
});

export function inferSignal(text: string): SignalKind {
    const t = text.toLowerCase();
    if (/(latency|p9\d|slow|duration)/.test(t)) return "latency";
    if (/(memory|oom|cpu|disk|saturat|heap)/.test(t)) return "saturation";
    if (/(down|unavailable|availability|uptime|probe)/.test(t)) return "availability";
    return "errors";
}

export function normalizeSeverity(value: string | undefined): Severity {
    const v = (value ?? "").toLowerCase();
    if (["critical", "sev1", "p1", "page"].includes(v)) return "critical";
    if (["high", "error", "sev2", "p2"].includes(v)) return "high";
    if (["warning", "warn", "sev3", "p3"].includes(v)) return "warning";
    return v === "info" ? "info" : "high";
}

const DEFAULT_METRIC: Record<SignalKind, string> = {
    errors: "http_5xx_rate",
    latency: "latency_p99",
    saturation: "memory_rss",
    availability: "http_5xx_rate",
};

export interface NormalizedWebhook {
    scenarioId: string;
    title: string;
    service: string;
    severity: Severity;
    signal: SignalKind;
    metric: string;
    description?: string;
    labels: Record<string, string>;
    source: Alert["source"];
}

/**
 * Accepts either a Prometheus Alertmanager webhook or a small generic JSON shape, and maps
 * it onto our alert model. The scenario decides which mock data the investigation reads.
 */
export function normalizeWebhook(body: unknown, scenarioHint?: string): NormalizedWebhook {
    const am = AlertmanagerSchema.safeParse(body);
    if (am.success) {
        const first = am.data.alerts[0] as (typeof am.data.alerts)[number];
        const labels = first.labels;
        const title = first.annotations?.summary ?? labels.alertname ?? "Alertmanager alert";
        const service = labels.service ?? labels.job ?? labels.app ?? "unknown";
        const signal =
            (labels.signal as SignalKind) ?? inferSignal(`${title} ${labels.alertname ?? ""}`);
        return {
            scenarioId: pickScenario(scenarioHint ?? labels.scenario, service, signal),
            title,
            service,
            severity: normalizeSeverity(labels.severity),
            signal,
            metric: labels.metric ?? `${service}.${DEFAULT_METRIC[signal]}`,
            description: first.annotations?.description,
            labels,
            source: "alertmanager",
        };
    }
    const generic = GenericSchema.safeParse(body);
    if (generic.success) {
        const g = generic.data;
        const signal = SIGNALS.includes(g.signal as SignalKind)
            ? (g.signal as SignalKind)
            : inferSignal(`${g.title} ${g.metric ?? ""}`);
        return {
            scenarioId: pickScenario(scenarioHint ?? g.scenario, g.service, signal),
            title: g.title,
            service: g.service,
            severity: normalizeSeverity(g.severity),
            signal,
            metric: g.metric ?? `${g.service}.${DEFAULT_METRIC[signal]}`,
            description: g.description,
            labels: g.labels ?? {},
            source: "generic-webhook",
        };
    }
    throw new Error("Unrecognised payload: send an Alertmanager webhook or {title, service, ...}");
}

/**
 * Chooses the scenario whose data covers the alerting service. A service no scenario knows
 * gets the empty world, so the investigation reports missing telemetry instead of reading
 * another service's data.
 */
function pickScenario(hint: string | undefined, service: string, signal: SignalKind): string {
    const scenarios = listScenarios();
    if (hint && scenarios.some((s) => s.id === hint)) return hint;
    const exact = scenarios.find((s) => s.service === service && s.signal === signal);
    const sameService = scenarios.find((s) => s.service === service);
    const hasData = scenarios.find((s) => worldServices(s.id).some((w) => w.name === service));
    return (exact ?? sameService ?? hasData)?.id ?? NO_DATA_WORLD;
}
