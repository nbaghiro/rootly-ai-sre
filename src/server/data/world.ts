import type {
    Deploy,
    LogLine,
    MetricSeries,
    PullRequest,
    RootCauseKind,
    Severity,
    SignalKind,
} from "../../shared/types";
import type { PastIncidentRecord } from "./org";

export interface MetricDef {
    key: string;
    label: string;
    unit: string;
    signal: SignalKind | "throughput";
    threshold?: number;
}

export interface ServiceDef {
    name: string;
    repo: string;
    team: string;
    tier: 1 | 2 | 3;
    dependsOn: string[];
    metrics: MetricDef[];
}

export interface CodeownersRule {
    pattern: string;
    owners: string[];
}

export interface Team {
    name: string;
    handle: string;
    onCall: string;
    members: string[];
}

export interface FeatureFlag {
    key: string;
    service: string;
    description: string;
}

/** An evidence ID, or a log cluster matched by service and message text. */
export type EvidenceRef = string | { service: string; logContains: string };

export interface GroundTruth {
    kind: RootCauseKind;
    /** Other kinds a reasonable engineer could file the same culprit under. */
    alsoAccept?: RootCauseKind[];
    summary: string;
    /** A correct top hypothesis must cite at least one of these. */
    culprit: EvidenceRef[];
    /** Evidence that genuinely supports the root cause. Used for precision and recall. */
    relevant: EvidenceRef[];
    /** Evidence that looks plausible but is unrelated. */
    redHerrings: EvidenceRef[];
}

export interface AlertTemplate {
    title: string;
    service: string;
    severity: Severity;
    signal: SignalKind;
    metric: string;
    description: string;
    labels: Record<string, string>;
}

export interface World {
    id: string;
    name: string;
    blurb: string;
    firedAt: string;
    alert: AlertTemplate;
    services: ServiceDef[];
    teams: Team[];
    codeowners: Record<string, CodeownersRule[]>;
    flags: FeatureFlag[];
    pastIncidents: PastIncidentRecord[];
    pullRequests: PullRequest[];
    deploys: Deploy[];
    metrics: MetricSeries[];
    logs: LogLine[];
    truth: GroundTruth;
}

export interface Clock {
    /** ISO timestamp `minutes` relative to the alert firing time. */
    at(minutes: number): string;
    /** Epoch milliseconds `minutes` relative to the alert firing time. */
    ms(minutes: number): number;
    firedAt: number;
}

export type ScenarioDef = (clock: Clock) => Omit<World, "firedAt">;

export function makeClock(firedAt: number): Clock {
    const ms = (minutes: number) => Math.round(firedAt + minutes * 60_000);
    return {
        firedAt,
        ms,
        at: (minutes: number) => new Date(ms(minutes)).toISOString(),
    };
}
