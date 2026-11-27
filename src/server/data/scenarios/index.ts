import type { ScenarioSummary, WorldServiceSummary } from "../../../shared/types";
import { SERVICES } from "../org";
import { makeClock, type ScenarioDef, type World } from "../world";
import { catalogue } from "../common";
import { badDeploy } from "./badDeploy";
import { dbContention } from "./dbContention";
import { dependencyOutage } from "./dependencyOutage";
import { flagRollout } from "./flagRollout";
import { memoryLeak } from "./memoryLeak";
import { trafficSurge } from "./trafficSurge";

const DEFINITIONS: ScenarioDef[] = [
    badDeploy,
    flagRollout,
    dependencyOutage,
    memoryLeak,
    trafficSurge,
    dbContention,
];

/** Data for alerts on services no source knows about: the catalogue and nothing else. */
export const NO_DATA_WORLD = "no-data";

const noData: ScenarioDef = () => ({
    id: NO_DATA_WORLD,
    name: "No telemetry",
    blurb: "No metrics, logs or deploys for the alerting service.",
    alert: {
        title: "Unknown alert",
        service: "unknown",
        severity: "warning",
        signal: "errors",
        metric: "unknown.http_5xx_rate",
        description: "",
        labels: {},
    },
    ...catalogue(),
    pullRequests: [],
    deploys: [],
    metrics: [],
    logs: [],
    truth: { kind: "unknown", summary: "", culprit: [], relevant: [], redHerrings: [] },
});

/** Fixed anchor used to read scenario metadata. */
const PROBE = Date.UTC(2026, 10, 18, 12, 0, 0);

const cache = new Map<string, World>();
let byId: Map<string, ScenarioDef> | undefined;

function definitions(): Map<string, ScenarioDef> {
    byId ??= new Map(DEFINITIONS.map((def) => [def(makeClock(PROBE)).id, def]));
    return byId;
}

export function scenarioIds(): string[] {
    return [...definitions().keys()];
}

/** Builds a scenario's data with the alert firing at `firedAt` (epoch ms). */
export function materialize(id: string, firedAt: number): World {
    const key = `${id}@${firedAt}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const def = id === NO_DATA_WORLD ? noData : definitions().get(id);
    if (!def) throw new Error(`Unknown scenario ${id}`);
    const world: World = { ...def(makeClock(firedAt)), firedAt: new Date(firedAt).toISOString() };
    cache.set(key, world);
    if (cache.size > 32) cache.delete(cache.keys().next().value as string);
    return world;
}

export function listScenarios(): ScenarioSummary[] {
    return scenarioIds().map((id) => {
        const world = materialize(id, PROBE);
        return {
            id: world.id,
            name: world.name,
            blurb: world.blurb,
            service: world.alert.service,
            severity: world.alert.severity,
            signal: world.alert.signal,
            alertTitle: world.alert.title,
            metric: world.alert.metric,
        };
    });
}

export function worldServices(id: string): WorldServiceSummary[] {
    const world = materialize(id, PROBE);
    const keys = new Set(world.metrics.map((m) => m.key));
    return SERVICES.filter((s) => s.metrics.some((m) => keys.has(m.key))).map((s) => ({
        name: s.name,
        metrics: s.metrics
            .filter((m) => keys.has(m.key) && m.signal !== "throughput" && !m.key.includes(".dep."))
            .map((m) => ({
                key: m.key,
                label: m.label,
                signal: m.signal === "throughput" ? "saturation" : m.signal,
            })),
    }));
}
