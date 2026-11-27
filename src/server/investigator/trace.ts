import type {
    CoreStepId,
    Incident,
    InvestigationEvent,
    StepId,
    TraceStep,
} from "../../shared/types";

export const STEP_LABELS: Record<CoreStepId, string> = {
    normalize: "Normalize alert",
    window: "Find onset",
    metrics: "Scan related metrics",
    deploys: "Fetch deploys and PRs",
    logs: "Cluster logs",
    code: "Match stack traces to PRs",
    dependencies: "Check dependencies",
    history: "Search past incidents",
    owners: "Resolve code owners",
    score: "Score evidence",
    reason: "Form hypotheses",
    verify: "Verify citations",
    actions: "Suggest actions",
};

export function initialSteps(): TraceStep[] {
    return (Object.keys(STEP_LABELS) as CoreStepId[]).map((id) => ({
        id,
        label: STEP_LABELS[id],
        status: "pending",
    }));
}

export interface StepOutcome<T> {
    result: T;
    summary: string;
    detail?: string[];
}

/** Records each pipeline step with timing and emits it so the UI shows real progress. */
export class Tracer {
    constructor(private readonly emit: (event: InvestigationEvent) => void) {}

    private update(step: TraceStep): void {
        this.emit({ type: "step", step });
    }

    async run<T>(
        id: StepId,
        meta: { tool?: string; input?: string; label?: string },
        fn: () => Promise<StepOutcome<T>> | StepOutcome<T>,
    ): Promise<T> {
        const label = meta.label ?? (id in STEP_LABELS ? STEP_LABELS[id as CoreStepId] : id);
        const startedAt = new Date();
        const base = { id, label, tool: meta.tool, input: meta.input };
        this.update({ ...base, status: "running", startedAt: startedAt.toISOString() });
        try {
            const outcome = await fn();
            this.update({
                ...base,
                status: "done",
                startedAt: startedAt.toISOString(),
                durationMs: Date.now() - startedAt.getTime(),
                summary: outcome.summary,
                detail: outcome.detail,
            });
            return outcome.result;
        } catch (error) {
            this.update({
                ...base,
                status: "failed",
                startedAt: startedAt.toISOString(),
                durationMs: Date.now() - startedAt.getTime(),
                summary: error instanceof Error ? error.message : String(error),
            });
            throw error;
        }
    }

    emitWindow(window: NonNullable<Incident["window"]>): void {
        this.emit({ type: "window", window });
    }

    skip(id: CoreStepId, summary: string): void {
        this.update({ id, label: STEP_LABELS[id], status: "skipped", summary });
    }
}
