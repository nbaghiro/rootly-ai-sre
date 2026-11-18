import type {
    Incident,
    IncidentListItem,
    MetricSeries,
    ScenarioSummary,
    Severity,
    WorldServiceSummary,
} from "../shared/types";

async function request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`/api${path}`, {
        ...init,
        headers: { "content-type": "application/json", ...init?.headers },
    });
    const body = (await response.json().catch(() => ({}))) as T & { error?: string };
    if (!response.ok) throw new Error(body.error ?? `Request failed (${response.status})`);
    return body;
}

export const api = {
    health: () => request<{ mode: "llm" | "heuristic"; model: string | null }>("/health"),
    incidents: () => request<IncidentListItem[]>("/incidents"),
    scenarios: () => request<ScenarioSummary[]>("/scenarios"),
    services: (worldId: string) => request<WorldServiceSummary[]>(`/worlds/${worldId}/services`),
    series: (id: string, keys: string[]) =>
        request<MetricSeries[]>(
            `/incidents/${id}/series?keys=${encodeURIComponent(keys.join(","))}`,
        ),
    fireScenario: (scenarioId: string) =>
        request<Incident>("/alerts", { method: "POST", body: JSON.stringify({ scenarioId }) }),
    fireCustom: (input: {
        worldId: string;
        service: string;
        metric: string;
        severity: Severity;
        title: string;
    }) => request<Incident>("/alerts", { method: "POST", body: JSON.stringify(input) }),
    rerun: (id: string) => request<Incident>(`/incidents/${id}/rerun`, { method: "POST" }),
    feedback: (id: string, hypothesisId: string, verdict: "confirmed" | "rejected" | null) =>
        request<{ ok: boolean }>(`/incidents/${id}/feedback`, {
            method: "POST",
            body: JSON.stringify({ hypothesisId, verdict }),
        }),
};
