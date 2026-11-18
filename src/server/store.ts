import { appendFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { applyEvent } from "../shared/reduce";
import type {
    Alert,
    Incident,
    IncidentListItem,
    InvestigationEvent,
    InvestigationMode,
} from "../shared/types";
import { materialize } from "./data/scenarios";
import { investigate } from "./investigator";
import type { LlmConfig } from "./investigator/llm";
import { initialSteps } from "./investigator/trace";
import { logger } from "./logger";
import { mockSources } from "./sources";

type Listener = (event: InvestigationEvent) => void;

export interface StoreOptions {
    llm?: LlmConfig;
    sourceLatencyMs: number;
    feedbackFile: string;
}

/**
 * In-memory incidents. Each investigation streams events through here: the store applies
 * them to its copy with the same reducer the UI uses, then fans them out to subscribers.
 */
export class IncidentStore {
    private readonly incidents = new Map<string, Incident>();
    private readonly listeners = new Map<string, Set<Listener>>();

    constructor(private readonly options: StoreOptions) {}

    get mode(): InvestigationMode {
        return this.options.llm ? "llm" : "heuristic";
    }

    get model(): string | undefined {
        return this.options.llm?.model;
    }

    list(): IncidentListItem[] {
        return [...this.incidents.values()]
            .sort((a, b) => b.alert.firedAt.localeCompare(a.alert.firedAt))
            .map((i) => ({
                id: i.id,
                alert: i.alert,
                status: i.status,
                mode: i.mode,
                headline: i.findings?.headline,
                topConfidence: i.findings?.hypotheses[0]?.confidence,
            }));
    }

    get(id: string): Incident | undefined {
        return this.incidents.get(id);
    }

    subscribe(id: string, listener: Listener): () => void {
        const set = this.listeners.get(id) ?? new Set();
        set.add(listener);
        this.listeners.set(id, set);
        return () => set.delete(listener);
    }

    private emit(id: string, event: InvestigationEvent): void {
        const current = this.incidents.get(id);
        if (!current) return;
        this.incidents.set(id, applyEvent(current, event));
        for (const listener of this.listeners.get(id) ?? []) listener(event);
    }

    open(alert: Alert): Incident {
        const incident: Incident = {
            id: alert.id.replace(/^alt_/, "inc_"),
            alert,
            status: "investigating",
            mode: this.mode,
            modeReason: this.options.llm
                ? `Claude (${this.options.llm.model}) forms hypotheses over the gathered evidence.`
                : "No ANTHROPIC_API_KEY is set, so hypotheses come from deterministic scoring rules.",
            createdAt: new Date().toISOString(),
            steps: initialSteps(),
            evidence: [],
        };
        this.incidents.set(incident.id, incident);
        this.run(incident.id);
        return incident;
    }

    rerun(id: string): Incident | undefined {
        const existing = this.incidents.get(id);
        if (!existing || existing.status === "investigating") return existing;
        const reset: Incident = {
            ...existing,
            status: "investigating",
            mode: this.mode,
            steps: initialSteps(),
            evidence: [],
            findings: undefined,
            llm: undefined,
            reasoning: undefined,
            error: undefined,
            completedAt: undefined,
            timeToFirstHypothesisMs: undefined,
        };
        this.incidents.set(id, reset);
        this.emit(id, { type: "snapshot", incident: reset });
        this.run(id);
        return reset;
    }

    private run(id: string): void {
        const incident = this.incidents.get(id) as Incident;
        const world = materialize(incident.alert.worldId, Date.parse(incident.alert.firedAt));
        const started = Date.now();
        investigate({
            alert: incident.alert,
            sources: mockSources(world, this.options.sourceLatencyMs),
            llm: this.options.llm,
            emit: (event) => this.emit(id, event),
        })
            .then((result) => {
                const top = result.final.findings.hypotheses[0];
                const inconclusive = !top || top.kind === "unknown" || top.confidence < 0.35;
                this.emit(id, {
                    type: "status",
                    status: inconclusive ? "inconclusive" : "ready",
                    completedAt: new Date().toISOString(),
                });
                logger.info("investigation complete", {
                    incident: id,
                    ms: Date.now() - started,
                    usedModel: result.usedModel,
                    top: top?.title,
                });
            })
            .catch((error: unknown) => {
                const message = error instanceof Error ? error.message : String(error);
                logger.error("investigation failed", { incident: id, error: message });
                this.emit(id, {
                    type: "status",
                    status: "failed",
                    completedAt: new Date().toISOString(),
                    error: message,
                });
            });
    }

    async feedback(
        id: string,
        hypothesisId: string,
        verdict: "confirmed" | "rejected" | null,
    ): Promise<boolean> {
        const incident = this.incidents.get(id);
        const hypothesis = incident?.findings?.hypotheses.find((h) => h.id === hypothesisId);
        if (!incident || !hypothesis) return false;
        this.emit(id, { type: "feedback", hypothesisId, verdict });
        const record = {
            at: new Date().toISOString(),
            incident: id,
            world: incident.alert.worldId,
            alert: incident.alert.title,
            source: incident.findings?.source,
            hypothesis: { title: hypothesis.title, kind: hypothesis.kind, rank: hypothesis.rank },
            evidenceIds: hypothesis.evidenceIds,
            verdict,
        };
        await mkdir(dirname(this.options.feedbackFile), { recursive: true });
        await appendFile(this.options.feedbackFile, `${JSON.stringify(record)}\n`);
        return true;
    }
}
