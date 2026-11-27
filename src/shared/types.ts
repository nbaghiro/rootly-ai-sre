export type Severity = "critical" | "high" | "warning" | "info";

export type SignalKind = "errors" | "latency" | "saturation" | "availability";

export interface Alert {
    id: string;
    title: string;
    service: string;
    severity: Severity;
    signal: SignalKind;
    metric: string;
    firedAt: string;
    source: "alertmanager" | "generic-webhook" | "console";
    worldId: string;
    labels: Record<string, string>;
    description?: string;
}

export type IncidentStatus = "investigating" | "ready" | "inconclusive" | "failed";

export type InvestigationMode = "llm" | "heuristic";

export type CoreStepId =
    | "normalize"
    | "window"
    | "metrics"
    | "deploys"
    | "logs"
    | "code"
    | "dependencies"
    | "history"
    | "owners"
    | "score"
    | "reason"
    | "verify"
    | "actions";

/** Steps for evidence the model asked for during reasoning, numbered in call order. */
export type ToolStepId = `tool-${number}`;

export type StepId = CoreStepId | ToolStepId;

export interface TraceStep {
    id: StepId;
    label: string;
    status: "pending" | "running" | "done" | "skipped" | "failed";
    startedAt?: string;
    durationMs?: number;
    tool?: string;
    input?: string;
    summary?: string;
    detail?: string[];
}

export type EvidenceKind = "deploy" | "pull_request" | "log_cluster" | "metric" | "dependency";

export interface ScoreFactor {
    name: "temporal" | "code_overlap" | "service" | "magnitude" | "novelty";
    value: number;
    note: string;
}

interface EvidenceBase {
    id: string;
    kind: EvidenceKind;
    title: string;
    service: string;
    at: string;
    score: number;
    factors: ScoreFactor[];
    /** Set when the model requested this item through a tool call, e.g. "fetch_logs". */
    fetchedBy?: string;
}

export interface DeployEvidence extends EvidenceBase {
    kind: "deploy";
    deploy: Deploy;
    prIds: string[];
}

export interface PullRequestEvidence extends EvidenceBase {
    kind: "pull_request";
    pr: PullRequest;
    matchedFiles: string[];
}

export interface LogClusterEvidence extends EvidenceBase {
    kind: "log_cluster";
    cluster: LogCluster;
}

export interface MetricEvidence extends EvidenceBase {
    kind: "metric";
    metric: string;
    onset: OnsetResult;
}

export interface DependencyEvidence extends EvidenceBase {
    kind: "dependency";
    target: string;
    metrics: { key: string; onset: OnsetResult }[];
}

export type Evidence =
    DeployEvidence | PullRequestEvidence | LogClusterEvidence | MetricEvidence | DependencyEvidence;

export interface OnsetResult {
    detected: boolean;
    at?: string;
    method: "level_shift" | "trend_change" | "none";
    baseline: number;
    peak: number;
    changeRatio: number;
    zScore: number;
}

export type RootCauseKind = "code_change" | "config_change" | "dependency" | "capacity" | "unknown";

export interface Hypothesis {
    id: string;
    rank: number;
    title: string;
    kind: RootCauseKind;
    summary: string;
    reasoning: string;
    confidence: number;
    evidenceIds: string[];
    disproveBy: string;
    verification: { status: "verified" | "weak" | "unsupported"; notes: string[] };
}

export type ActionKind =
    | "rollback_deploy"
    | "revert_pr"
    | "flip_flag"
    | "page_owner"
    | "check_dependency"
    | "enable_failover"
    | "scale_out"
    | "restart"
    | "monitor"
    | "investigate";

export interface SuggestedAction {
    id: string;
    hypothesisId: string;
    kind: ActionKind;
    title: string;
    rationale: string;
    command?: string;
    link?: string;
    risk: "low" | "medium" | "high";
}

export interface Owner {
    handle: string;
    team: string;
    reason: string;
    onCall: boolean;
}

export interface LlmUsage {
    model: string;
    servedBy: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
    costUsd: number;
    durationMs: number;
    stopReason: string | null;
    /** Model requests in the investigation: one per tool round plus the final answer. */
    turns: number;
    toolCalls: number;
}

export interface PastIncident {
    id: string;
    title: string;
    service: string;
    signal: SignalKind;
    occurredAt: string;
    rootCause: string;
    resolution: string;
    /** Why it matched this alert, e.g. "same service and signal". */
    match: string;
}

export interface Findings {
    source: InvestigationMode;
    /** True for the fast heuristic ranking shown while the model is still reasoning. */
    preliminary: boolean;
    headline: string;
    hypotheses: Hypothesis[];
    actions: SuggestedAction[];
    owners: Owner[];
    ruledOut: { evidenceId?: string; label: string; reason: string }[];
    similarIncidents: PastIncident[];
    /** Set when no source has data for the alerting service, so nothing could be checked. */
    noTelemetry?: string;
}

export interface Incident {
    id: string;
    alert: Alert;
    status: IncidentStatus;
    mode: InvestigationMode;
    modeReason: string;
    createdAt: string;
    completedAt?: string;
    window?: {
        start: string;
        end: string;
        onset?: string;
        onsetDetected: boolean;
        lookbackLabel: string;
    };
    steps: TraceStep[];
    evidence: Evidence[];
    findings?: Findings;
    llm?: LlmUsage;
    reasoning?: string;
    feedback?: Record<string, "confirmed" | "rejected">;
    timeToFirstHypothesisMs?: number;
    error?: string;
}

export type InvestigationEvent =
    | { type: "snapshot"; incident: Incident }
    | { type: "step"; step: TraceStep }
    | { type: "window"; window: NonNullable<Incident["window"]> }
    | { type: "evidence"; evidence: Evidence[] }
    | { type: "reasoning"; text: string }
    | { type: "findings"; findings: Findings; timeToFirstHypothesisMs: number }
    | { type: "llm"; usage: LlmUsage }
    | { type: "mode"; mode: InvestigationMode; reason: string }
    | { type: "feedback"; hypothesisId: string; verdict: "confirmed" | "rejected" | null }
    | { type: "status"; status: IncidentStatus; completedAt?: string; error?: string };

/* Source data shapes shared with the UI for evidence detail views. */

export interface FileChange {
    path: string;
    additions: number;
    deletions: number;
    patch: string;
}

export interface PullRequest {
    repo: string;
    number: number;
    title: string;
    author: string;
    mergedAt: string;
    mergeSha: string;
    body: string;
    labels: string[];
    files: FileChange[];
}

export interface Deploy {
    id: string;
    service: string;
    repo: string;
    environment: "production";
    kind: "code" | "config";
    sha: string;
    version: string;
    startedAt: string;
    finishedAt: string;
    triggeredBy: string;
    prNumbers: number[];
}

export interface LogLine {
    ts: string;
    service: string;
    level: "debug" | "info" | "warn" | "error";
    message: string;
    traceId?: string;
    stack?: string[];
}

export interface LogCluster {
    template: string;
    service: string;
    level: LogLine["level"];
    total: number;
    before: number;
    after: number;
    firstSeen: string;
    lastSeen: string;
    isNew: boolean;
    spikeRatio: number;
    samples: LogLine[];
    frames: string[];
    histogram: number[];
    window: { start: string; end: string; split: string };
}

export interface MetricPoint {
    t: number;
    v: number;
}

export interface MetricSeries {
    key: string;
    service: string;
    label: string;
    unit: string;
    threshold?: number;
    points: MetricPoint[];
}

export interface ScenarioSummary {
    id: string;
    name: string;
    blurb: string;
    service: string;
    severity: Severity;
    signal: SignalKind;
    alertTitle: string;
    metric: string;
}

export interface WorldServiceSummary {
    name: string;
    metrics: { key: string; label: string; signal: SignalKind }[];
}

export interface IncidentListItem {
    id: string;
    alert: Alert;
    status: IncidentStatus;
    mode: InvestigationMode;
    headline?: string;
    topConfidence?: number;
}
