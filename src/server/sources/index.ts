import type {
    Deploy,
    LogLine,
    MetricSeries,
    PastIncident,
    PullRequest,
    SignalKind,
} from "../../shared/types";
import type { CodeownersRule, FeatureFlag, ServiceDef, Team, World } from "../data/world";

export interface TimeRange {
    start: number;
    end: number;
}

/**
 * The investigator only talks to these interfaces. The mock implementations below read a
 * scenario world; production adapters would call the GitHub, deploy and observability APIs.
 */
export interface GitHubSource {
    listDeploys(range: TimeRange, services?: string[]): Promise<Deploy[]>;
    getPullRequests(repo: string, numbers: number[]): Promise<PullRequest[]>;
    searchPullRequests(query: {
        repo: string;
        paths: string[];
        mergedAfter: number;
        mergedBefore: number;
    }): Promise<PullRequest[]>;
    getCodeowners(repo: string): Promise<CodeownersRule[]>;
}

export interface ObservabilitySource {
    getSeries(keys: string[], range: TimeRange): Promise<MetricSeries[]>;
    queryLogs(query: { services: string[]; range: TimeRange }): Promise<LogLine[]>;
}

export interface IncidentHistorySource {
    search(query: {
        service: string;
        signal: SignalKind;
        terms: string[];
    }): Promise<PastIncident[]>;
}

export interface ServiceCatalog {
    service(name: string): ServiceDef | undefined;
    services(): ServiceDef[];
    teams(): Team[];
    flags(): FeatureFlag[];
}

export interface Sources {
    github: GitHubSource;
    observability: ObservabilitySource;
    catalog: ServiceCatalog;
    history: IncidentHistorySource;
}

function delay(baseMs: number): Promise<void> {
    if (baseMs <= 0) return Promise.resolve();
    const ms = baseMs * (0.6 + Math.random() * 0.8);
    return new Promise((resolve) => setTimeout(resolve, ms));
}

const time = (iso: string) => Date.parse(iso);
const inRange = (t: number, range: TimeRange) => t >= range.start && t <= range.end;

/** Mock sources over a scenario world. `latencyMs` imitates the round trip of a real API. */
export function mockSources(world: World, latencyMs: number): Sources {
    return {
        github: {
            async listDeploys(range, services) {
                await delay(latencyMs);
                return world.deploys
                    .filter((d) => inRange(time(d.finishedAt), range))
                    .filter((d) => !services || services.includes(d.service))
                    .sort((a, b) => a.finishedAt.localeCompare(b.finishedAt));
            },
            async getPullRequests(repo, numbers) {
                await delay(latencyMs * 0.6);
                return world.pullRequests.filter(
                    (pr) => pr.repo === repo && numbers.includes(pr.number),
                );
            },
            async searchPullRequests(query) {
                await delay(latencyMs);
                return world.pullRequests.filter(
                    (pr) =>
                        pr.repo === query.repo &&
                        inRange(time(pr.mergedAt), {
                            start: query.mergedAfter,
                            end: query.mergedBefore,
                        }) &&
                        pr.files.some((f) => query.paths.includes(f.path)),
                );
            },
            async getCodeowners(repo) {
                await delay(latencyMs * 0.4);
                return world.codeowners[repo] ?? [];
            },
        },
        observability: {
            async getSeries(keys, range) {
                await delay(latencyMs);
                return world.metrics
                    .filter((m) => keys.includes(m.key))
                    .map((m) => ({ ...m, points: m.points.filter((p) => inRange(p.t, range)) }));
            },
            async queryLogs(query) {
                await delay(latencyMs * 1.4);
                return world.logs.filter(
                    (l) => query.services.includes(l.service) && inRange(time(l.ts), query.range),
                );
            },
        },
        catalog: {
            service: (name) => world.services.find((s) => s.name === name),
            services: () => world.services,
            teams: () => world.teams,
            flags: () => world.flags,
        },
        history: {
            async search({ service, signal, terms }) {
                await delay(latencyMs * 0.5);
                const wanted = new Set(terms.map((t) => t.toLowerCase()));
                return world.pastIncidents
                    .map((p) => {
                        const shared = p.terms.filter((t) => wanted.has(t));
                        const sameService = p.service === service;
                        const sameSignal = p.signal === signal;
                        if (!sameService || (!sameSignal && shared.length === 0)) return undefined;
                        const reasons = [
                            "same service",
                            sameSignal ? `same ${signal} signal` : "",
                            shared.length ? `shared log terms: ${shared.join(", ")}` : "",
                        ].filter(Boolean);
                        const incident: PastIncident = {
                            id: p.id,
                            title: p.title,
                            service: p.service,
                            signal: p.signal,
                            occurredAt: p.occurredAt,
                            rootCause: p.rootCause,
                            resolution: p.resolution,
                            match: reasons.join(", "),
                        };
                        return {
                            incident,
                            rank: shared.length * 2 + Number(sameSignal),
                        };
                    })
                    .filter((m) => m !== undefined)
                    .sort((a, b) => b.rank - a.rank)
                    .slice(0, 3)
                    .map((m) => m.incident);
            },
        },
    };
}
