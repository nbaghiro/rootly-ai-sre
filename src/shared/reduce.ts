import type { Incident, InvestigationEvent } from "./types";

/** Applies one investigation event to an incident. Shared by the server store and the UI. */
export function applyEvent(incident: Incident, event: InvestigationEvent): Incident {
    switch (event.type) {
        case "snapshot":
            return event.incident;
        case "step": {
            const exists = incident.steps.some((s) => s.id === event.step.id);
            if (exists) {
                return {
                    ...incident,
                    steps: incident.steps.map((s) => (s.id === event.step.id ? event.step : s)),
                };
            }
            // Tool calls happen during reasoning, so they go before verification, in call
            // order even when parallel calls report out of order.
            const index = (id: string) => Number(id.replace("tool-", ""));
            const at = incident.steps.findIndex(
                (s) =>
                    s.id === "verify" ||
                    (s.id.startsWith("tool-") && index(s.id) > index(event.step.id)),
            );
            const steps = [...incident.steps];
            steps.splice(at < 0 ? steps.length : at, 0, event.step);
            return { ...incident, steps };
        }
        case "window":
            return { ...incident, window: event.window };
        case "evidence":
            return { ...incident, evidence: event.evidence };
        case "reasoning":
            return { ...incident, reasoning: (incident.reasoning ?? "") + event.text };
        case "findings":
            return {
                ...incident,
                findings: event.findings,
                timeToFirstHypothesisMs:
                    incident.timeToFirstHypothesisMs ?? event.timeToFirstHypothesisMs,
            };
        case "llm":
            return { ...incident, llm: event.usage };
        case "mode":
            return { ...incident, mode: event.mode, modeReason: event.reason };
        case "feedback": {
            const feedback = { ...incident.feedback };
            if (event.verdict) feedback[event.hypothesisId] = event.verdict;
            else delete feedback[event.hypothesisId];
            return { ...incident, feedback };
        }
        case "status":
            return {
                ...incident,
                status: event.status,
                completedAt: event.completedAt ?? incident.completedAt,
                error: event.error ?? incident.error,
            };
    }
}
