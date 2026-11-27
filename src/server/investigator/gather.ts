import { num, plural } from "../../shared/text";
import type {
    Alert,
    Deploy,
    DependencyEvidence,
    DeployEvidence,
    Evidence,
    Incident,
    LogCluster,
    LogClusterEvidence,
    MetricEvidence,
    OnsetResult,
    PastIncident,
    PullRequest,
    PullRequestEvidence,
    ScoreFactor,
} from "../../shared/types";
import type { CodeownersRule } from "../data/world";
import type { Sources, TimeRange } from "../sources";
import { dependencyEvidenceId, deployEvidenceId, metricEvidenceId, prEvidenceId } from "./ids";
import { clusterId, clusterLogs, frameFiles, isNotable } from "./logClusters";
import { detectOnset } from "./onset";
import {
    alignmentFactor,
    changeScore,
    formatGap,
    magnitudeFactor,
    overlapFactor,
    round,
    serviceFactor,
    temporalFactor,
    tokenize,
    type Implicated,
    type ServiceContext,
} from "./scoring";
import type { Tracer } from "./trace";

const MINUTE = 60_000;

const LOOKBACK_MIN: Record<Alert["signal"], number> = {
    errors: 180,
    latency: 180,
    availability: 180,
    saturation: 7 * 24 * 60,
};

export interface Gathered {
    /** "none" when no source knows the alerting service, so nothing could be checked. */
    telemetry: "ok" | "none";
    window: NonNullable<Incident["window"]>;
    lookback: TimeRange;
    logRange: TimeRange & { split: number };
    onsetAt: number;
    onsetDetected: boolean;
    tauMin: number;
    evidence: Evidence[];
    alertMetricId: string;
    serviceContext: ServiceContext;
    /** Internal dependencies whose own request rate jumped with the onset. */
    loadInduced: Map<string, number>;
    codeowners: Map<string, CodeownersRule[]>;
    healthyDependencies: string[];
    implicated: Implicated;
    /** Service names and generic words left out of code-overlap matching. */
    stopTokens: Set<string>;
    similarIncidents: PastIncident[];
}

export interface MetricScan {
    key: string;
    label: string;
    unit: string;
    service: string;
    onset: OnsetResult;
}

interface DeployWithPrs {
    deploy: Deploy;
    prs: PullRequest[];
}

export async function gather(alert: Alert, sources: Sources, tracer: Tracer): Promise<Gathered> {
    const firedAt = Date.parse(alert.firedAt);
    const slow = alert.signal === "saturation";
    const lookbackMin = LOOKBACK_MIN[alert.signal];
    const lookbackLabel = formatGap(lookbackMin);
    const lookback: TimeRange = { start: firedAt - lookbackMin * MINUTE, end: firedAt };
    const tauMin = slow ? 360 : 30;
    const service = sources.catalog.service(alert.service);
    const dependsOn = service?.dependsOn ?? [];
    const callers = sources.catalog
        .services()
        .filter((s) => s.dependsOn.includes(alert.service))
        .map((s) => s.name);
    const internalDeps = dependsOn.filter((d) => sources.catalog.service(d));

    await tracer.run("normalize", { tool: "alerts.normalize", input: alert.source }, () => ({
        result: null,
        summary: `${alert.signal} alert on ${alert.service} (${alert.severity}). Looking back ${lookbackLabel}.`,
        detail: [
            `metric: ${alert.metric}`,
            `depends on: ${dependsOn.join(", ") || "nothing"}`,
            `called by: ${callers.join(", ") || "nothing"}`,
        ],
    }));

    const { onset, alertSeriesFound } = await tracer.run(
        "window",
        { tool: "observability.query_metric", input: `${alert.metric} over ${lookbackLabel}` },
        async () => {
            const [series] = await sources.observability.getSeries([alert.metric], lookback);
            const result = series
                ? detectOnset(series.points, slow ? "trend" : "level")
                : detectOnset([]);
            const summary = !series
                ? `No series found for ${alert.metric}; assuming onset 10m before the alert`
                : result.detected
                  ? `Onset at T-${formatGap((firedAt - Date.parse(result.at as string)) / MINUTE)} (${result.method.replace("_", " ")}), ${num(result.baseline)} → ${num(result.peak)}`
                  : "No clear onset in the lookback; assuming 10m before the alert";
            return { result: { onset: result, alertSeriesFound: Boolean(series) }, summary };
        },
    );
    const onsetDetected = onset.detected && Boolean(onset.at);
    const onsetAt = onsetDetected ? Date.parse(onset.at as string) : firedAt - 10 * MINUTE;
    const changeWindow: TimeRange = {
        start: onsetAt - (slow ? 12 * 60 : 180) * MINUTE,
        end: firedAt,
    };
    const logRange: TimeRange = slow
        ? { start: firedAt - 6 * 60 * MINUTE, end: firedAt }
        : { start: onsetAt - 90 * MINUTE, end: firedAt };
    const logSplit =
        onsetAt > logRange.start + (logRange.end - logRange.start) * 0.1
            ? onsetAt
            : logRange.start + (logRange.end - logRange.start) / 2;

    const window: Gathered["window"] = {
        start: new Date(lookback.start).toISOString(),
        end: alert.firedAt,
        onset: new Date(onsetAt).toISOString(),
        onsetDetected,
        lookbackLabel,
    };
    tracer.emitWindow(window);

    const base = {
        window,
        lookback,
        logRange: { ...logRange, split: logSplit },
        onsetAt,
        onsetDetected,
        tauMin,
        alertMetricId: metricEvidenceId(alert.metric),
    };

    const anySeries =
        alertSeriesFound ||
        (service !== undefined &&
            (
                await sources.observability.getSeries(
                    service.metrics.map((m) => m.key),
                    lookback,
                )
            ).length > 0);
    if (!anySeries) {
        const reason = `No source has data for ${alert.service}`;
        for (const id of [
            "metrics",
            "deploys",
            "logs",
            "code",
            "dependencies",
            "history",
        ] as const) {
            tracer.skip(id, reason);
        }
        const evidence = await tracer.run("score", { tool: "scoring.rank_evidence" }, () => ({
            result: [alertMetricEvidence(alert, onset, false, firedAt)],
            summary: "Nothing to score",
        }));
        tracer.skip("owners", reason);
        return {
            ...base,
            telemetry: "none",
            evidence,
            serviceContext: {
                alertService: alert.service,
                dependsOn: [],
                callers: [],
                anomalousDependencies: new Set(),
            },
            loadInduced: new Map(),
            codeowners: new Map(),
            healthyDependencies: [],
            implicated: { files: [], tokens: new Set() },
            stopTokens: new Set(),
            similarIncidents: [],
        };
    }

    const scanKeys = [
        ...(service?.metrics ?? []).map((m) => m.key).filter((k) => k !== alert.metric),
        ...internalDeps.flatMap((d) => [`${d}.rps`, `${d}.latency_p99`, `${d}.http_5xx_rate`]),
    ];

    const [scans, deploys, clusters] = await Promise.all([
        tracer.run(
            "metrics",
            {
                tool: "observability.query_metrics",
                input: `${scanKeys.length} series for ${alert.service} and its dependencies`,
            },
            async () => {
                const series = await sources.observability.getSeries(scanKeys, lookback);
                const results: MetricScan[] = series.map((s) => ({
                    key: s.key,
                    label: s.label,
                    unit: s.unit,
                    service: s.service,
                    onset: detectOnset(s.points, slow && s.unit === "MB" ? "trend" : "level"),
                }));
                const moved = results.filter((r) => r.onset.detected);
                return {
                    result: results,
                    summary: `${moved.length} of ${plural(results.length, "series", "series")} changed in the lookback`,
                    detail: moved.map(
                        (r) =>
                            `${r.key}: ${num(r.onset.baseline)} → ${num(r.onset.peak)} ${r.unit}`,
                    ),
                };
            },
        ),
        tracer.run(
            "deploys",
            {
                tool: "github.list_deploys",
                input: `production, ${new Date(changeWindow.start).toISOString().slice(11, 16)}Z to alert`,
            },
            async () => {
                const list = await sources.github.listDeploys(changeWindow);
                const withPrs: DeployWithPrs[] = await Promise.all(
                    list.map(async (deploy) => ({
                        deploy,
                        prs: await sources.github.getPullRequests(deploy.repo, deploy.prNumbers),
                    })),
                );
                const prCount = withPrs.reduce((n, d) => n + d.prs.length, 0);
                return {
                    result: withPrs,
                    summary: `${plural(list.length, "deploy")} and ${plural(prCount, "PR")} in the window`,
                    detail: withPrs.map(
                        ({ deploy, prs }) =>
                            `${deploy.id} ${deploy.service} ${deploy.version} (${deploy.kind}) ${prs.map((p) => `#${p.number}`).join(" ")}`,
                    ),
                };
            },
        ),
        tracer.run(
            "logs",
            {
                tool: "observability.query_logs",
                input: `${[alert.service, ...internalDeps].join(", ")} over ${formatGap((logRange.end - logRange.start) / MINUTE)}`,
            },
            async () => {
                const lines = await sources.observability.queryLogs({
                    services: [alert.service, ...internalDeps],
                    range: logRange,
                });
                const result = clusterLogs(lines, { ...logRange, split: logSplit });
                const notable = result.filter(isNotable);
                return {
                    result,
                    summary: `${plural(lines.length, "line")} in ${plural(result.length, "pattern")}; ${notable.length} new or spiking`,
                    detail: notable
                        .slice(0, 5)
                        .map(
                            (c) =>
                                `${c.isNew ? "NEW" : `${c.spikeRatio}x`} ${c.level} ${c.service}: ${c.template.slice(0, 90)}`,
                        ),
                };
            },
        ),
    ]);

    const notable = clusters.filter(isNotable);
    const alertServiceErrors = notable.filter((c) => c.service === alert.service);
    const implicatedFiles = frameFiles(alertServiceErrors.flatMap((c) => c.frames));
    const serviceNameTokens = new Set(
        sources.catalog
            .services()
            .flatMap((s) => [...tokenize(s.name.replace(/-/g, " "))])
            .concat(["svc", "api", "service", "production"]),
    );
    const implicated: Implicated = {
        files: implicatedFiles,
        tokens: tokenize(
            alertServiceErrors.map((c) => `${c.template}\n${c.frames.join("\n")}`).join("\n"),
            serviceNameTokens,
        ),
    };

    const historyRun = tracer.run(
        "history",
        { tool: "incidents.search", input: `${alert.service}, ${alert.signal}` },
        async () => {
            const found = await sources.history.search({
                service: alert.service,
                signal: alert.signal,
                terms: [...implicated.tokens, ...dependsOn],
            });
            return {
                result: found,
                summary: found.length
                    ? `${plural(found.length, "similar past incident")}`
                    : "No similar past incidents",
                detail: found.map((p) => `${p.id} ${p.title} (${p.match})`),
            };
        },
    );

    const extraPrs = await tracer.run(
        "code",
        {
            tool: "github.search_prs",
            input: implicatedFiles.length
                ? `${service?.repo ?? "?"} paths: ${implicatedFiles.join(", ")}`
                : "no stack frames to match",
        },
        async () => {
            if (!service || implicatedFiles.length === 0) {
                return { result: [], summary: "No stack traces in new errors to match against" };
            }
            const found = await sources.github.searchPullRequests({
                repo: service.repo,
                paths: implicatedFiles,
                mergedAfter: lookback.start - 24 * 60 * MINUTE,
                mergedBefore: firedAt,
            });
            const known = new Set(deploys.flatMap((d) => d.prs.map(prEvidenceId)));
            const fresh = found.filter((pr) => !known.has(prEvidenceId(pr)));
            return {
                result: fresh,
                summary: `${plural(implicatedFiles.length, "file")} in stack traces; ${found.length ? `${plural(found.length, "recent PR")} touched them` : "no recent PRs touched them"}`,
                detail: found.map(
                    (pr) =>
                        `#${pr.number} ${pr.title}${known.has(prEvidenceId(pr)) ? " (in a deploy above)" : ""}`,
                ),
            };
        },
    );

    const { dependencyEvidence, loadInduced, anomalous, healthy } = await tracer.run(
        "dependencies",
        { tool: "observability.dependency_health", input: dependsOn.join(", ") || "none" },
        () => {
            const result = assessDependencies({
                alert,
                dependsOn,
                internalDeps,
                scans,
                notable,
                onsetAt,
                tauMin,
            });
            return {
                result,
                summary: dependsOn.length
                    ? `${result.anomalous.size} of ${plural(dependsOn.length, "dependency", "dependencies")} degraded with the onset`
                    : "Service has no declared dependencies",
                detail: [
                    ...result.dependencyEvidence.map(
                        (d) => `${d.target}: degraded${loadNote(result.loadInduced, d.target)}`,
                    ),
                    ...result.healthy.map((d) => `${d}: healthy`),
                ],
            };
        },
    );

    const serviceContext: ServiceContext = {
        alertService: alert.service,
        dependsOn,
        callers,
        anomalousDependencies: anomalous,
    };

    const evidence = await tracer.run("score", { tool: "scoring.rank_evidence" }, () => {
        const items: Evidence[] = [];
        const alertMetric = alertMetricEvidence(alert, onset, alertSeriesFound, firedAt);
        items.push(alertMetric);
        items.push(...metricEvidence(scans, alert, onsetAt, tauMin));
        items.push(...dependencyEvidence);
        for (const { deploy, prs } of deploys) {
            const scored = scoreDeploy(
                deploy,
                prs,
                onsetAt,
                onsetDetected,
                tauMin,
                serviceContext,
                implicated,
                serviceNameTokens,
            );
            items.push(scored.deploy, ...scored.prs);
        }
        for (const pr of extraPrs) {
            items.push(
                scoreLoosePr(
                    pr,
                    alert.service,
                    onsetAt,
                    onsetDetected,
                    tauMin,
                    serviceContext,
                    implicated,
                    serviceNameTokens,
                ),
            );
        }
        items.push(...clusterEvidence(clusters));
        items.sort((a, b) => b.score - a.score);
        const changes = items.filter((e) => e.kind === "deploy") as DeployEvidence[];
        return {
            result: items,
            summary: `${plural(items.length, "evidence item")}; top change ${changes[0] ? `${changes[0].id} (${changes[0].score})` : "none"}`,
            detail: items.slice(0, 8).map((e) => `${e.score.toFixed(2)} ${e.id} ${e.title}`),
        };
    });

    const codeowners = await tracer.run("owners", { tool: "github.get_codeowners" }, async () => {
        const repos = new Set<string>(
            [service?.repo, ...deploys.map((d) => d.deploy.repo)].filter((r): r is string =>
                Boolean(r),
            ),
        );
        const entries = await Promise.all(
            [...repos].map(
                async (repo) => [repo, await sources.github.getCodeowners(repo)] as const,
            ),
        );
        return {
            result: new Map(entries),
            summary: `Loaded CODEOWNERS for ${plural(repos.size, "repo")}`,
            detail: [...repos],
        };
    });

    return {
        ...base,
        telemetry: "ok",
        evidence,
        serviceContext,
        loadInduced,
        codeowners,
        healthyDependencies: healthy,
        implicated,
        stopTokens: serviceNameTokens,
        similarIncidents: await historyRun,
    };
}

function loadNote(map: Map<string, number>, target: string): string {
    const ratio = map.get(target);
    return ratio ? `, its request rate rose ${ratio}x at the same time` : "";
}

function alertMetricEvidence(
    alert: Alert,
    onset: OnsetResult,
    found: boolean,
    firedAt: number,
): MetricEvidence {
    return {
        id: metricEvidenceId(alert.metric),
        kind: "metric",
        title: `${alert.metric} (alerting metric)`,
        service: alert.service,
        at: onset.at ?? new Date(firedAt).toISOString(),
        score: 1,
        factors: found
            ? [magnitudeFactor(onset.changeRatio, onset.zScore)]
            : [{ name: "magnitude", value: 0, note: "Series not available" }],
        metric: alert.metric,
        onset,
    };
}

function metricEvidence(
    scans: MetricScan[],
    alert: Alert,
    onsetAt: number,
    tauMin: number,
): MetricEvidence[] {
    return scans
        .filter((s) => s.onset.detected && s.onset.at && !s.key.includes(".dep."))
        .map((s) => {
            const at = Date.parse(s.onset.at as string);
            const alignment = alignmentFactor(at, onsetAt, tauMin);
            const magnitude = magnitudeFactor(s.onset.changeRatio, s.onset.zScore);
            const own = s.service === alert.service ? 1 : 0.6;
            return {
                id: metricEvidenceId(s.key),
                kind: "metric" as const,
                title: `${s.key} ${s.onset.changeRatio >= 1 ? "rose" : "fell"} ${num(s.onset.baseline)} → ${num(s.onset.peak)} ${s.unit}`,
                service: s.service,
                at: s.onset.at as string,
                score: round(own * (0.5 * alignment.value + 0.5 * magnitude.value)),
                factors: [alignment, magnitude],
                metric: s.key,
                onset: s.onset,
            };
        })
        .filter((e) => e.score >= 0.35);
}

function assessDependencies(input: {
    alert: Alert;
    dependsOn: string[];
    internalDeps: string[];
    scans: MetricScan[];
    notable: LogCluster[];
    onsetAt: number;
    tauMin: number;
}) {
    const { alert, dependsOn, scans, notable, onsetAt, tauMin } = input;
    const dependencyEvidence: DependencyEvidence[] = [];
    const loadInducedMap = new Map<string, number>();
    const anomalous = new Set<string>();
    const healthy: string[] = [];

    for (const target of dependsOn) {
        const prefix = `${alert.service}.dep.${target}.`;
        const depScans = scans.filter(
            (s) =>
                s.key.startsWith(prefix) &&
                s.onset.detected &&
                s.onset.changeRatio > 1 &&
                Math.abs(Date.parse(s.onset.at as string) - onsetAt) <= tauMin * 2 * MINUTE,
        );
        if (depScans.length === 0) {
            healthy.push(target);
            continue;
        }
        anomalous.add(target);
        const first = depScans
            .map((s) => Date.parse(s.onset.at as string))
            .reduce((a, b) => Math.min(a, b));
        const alignment = alignmentFactor(first, onsetAt, tauMin);
        const strongest = depScans.reduce((a, b) =>
            b.onset.changeRatio > a.onset.changeRatio ? b : a,
        );
        const magnitude = magnitudeFactor(strongest.onset.changeRatio, strongest.onset.zScore);
        const factors: ScoreFactor[] = [alignment, magnitude];
        let score = 0.5 * alignment.value + 0.5 * magnitude.value;

        const rps = scans.find((s) => s.key === `${target}.rps`);
        if (rps?.onset.detected && rps.onset.changeRatio >= 1.5) {
            loadInducedMap.set(target, rps.onset.changeRatio);
            factors.push({
                name: "novelty",
                value: 0.5,
                note: `${target} request rate rose ${rps.onset.changeRatio}x at the same time, so the slowdown looks load-induced`,
            });
            score *= 0.5;
        }
        const keyword = target.replace(/-(svc|api|db)$/, "");
        const mentioning = notable.filter((c) => c.template.toLowerCase().includes(keyword));
        if (mentioning.length > 0) {
            factors.push({
                name: "novelty",
                value: 1,
                note: `${mentioning.length} new or spiking log patterns mention ${keyword}`,
            });
        }
        dependencyEvidence.push({
            id: dependencyEvidenceId(alert.service, target),
            kind: "dependency",
            title: `${target} calls degraded: ${strongest.label} ${num(strongest.onset.baseline)} → ${num(strongest.onset.peak)}`,
            service: alert.service,
            at: new Date(first).toISOString(),
            score: round(score),
            factors,
            target,
            metrics: depScans.map((s) => ({ key: s.key, onset: s.onset })),
        });
    }
    return { dependencyEvidence, loadInduced: loadInducedMap, anomalous, healthy };
}

export function scoreDeploy(
    deploy: Deploy,
    prs: PullRequest[],
    onsetAt: number,
    onsetDetected: boolean,
    tauMin: number,
    ctx: ServiceContext,
    implicated: Implicated,
    stop: Set<string>,
): { deploy: DeployEvidence; prs: PullRequestEvidence[] } {
    const temporal = temporalFactor(Date.parse(deploy.finishedAt), onsetAt, tauMin, onsetDetected);
    const service = serviceFactor(deploy.service, ctx);
    const prEvidence: PullRequestEvidence[] = prs.map((pr) => {
        const overlap = overlapFactor(pr, implicated, stop);
        const factors = [temporal, overlap.factor, service];
        return {
            id: prEvidenceId(pr),
            kind: "pull_request",
            title: `#${pr.number} ${pr.title}`,
            service: deploy.service,
            at: pr.mergedAt,
            score: changeScore(factors),
            factors,
            pr,
            matchedFiles: overlap.matchedFiles,
        };
    });
    const best = prEvidence.reduce<PullRequestEvidence | undefined>(
        (a, b) => (!a || b.score > a.score ? b : a),
        undefined,
    );
    const overlap = best?.factors.find((f) => f.name === "code_overlap") ?? {
        name: "code_overlap" as const,
        value: 0,
        note: "No pull requests attached to this deploy",
    };
    const factors = [temporal, overlap, service];
    return {
        deploy: {
            id: deployEvidenceId(deploy),
            kind: "deploy",
            title: `${deploy.kind === "config" ? "Config" : "Deploy"} ${deploy.version} to ${deploy.service}`,
            service: deploy.service,
            at: deploy.finishedAt,
            score: changeScore(factors),
            factors,
            deploy,
            prIds: prEvidence.map((p) => p.id),
        },
        prs: prEvidence,
    };
}

function scoreLoosePr(
    pr: PullRequest,
    service: string,
    onsetAt: number,
    onsetDetected: boolean,
    tauMin: number,
    ctx: ServiceContext,
    implicated: Implicated,
    stop: Set<string>,
): PullRequestEvidence {
    const overlap = overlapFactor(pr, implicated, stop);
    const factors: ScoreFactor[] = [
        {
            ...temporalFactor(Date.parse(pr.mergedAt), onsetAt, tauMin, onsetDetected),
            note: "Merged; no deploy found in the window",
        },
        overlap.factor,
        serviceFactor(service, ctx),
    ];
    return {
        id: prEvidenceId(pr),
        kind: "pull_request",
        title: `#${pr.number} ${pr.title}`,
        service,
        at: pr.mergedAt,
        score: round(changeScore(factors) * 0.6),
        factors,
        pr,
        matchedFiles: overlap.matchedFiles,
    };
}

function clusterEvidence(clusters: LogCluster[]): LogClusterEvidence[] {
    const notable = clusters.filter(isNotable);
    const rest = clusters.filter((c) => !isNotable(c) && c.level !== "info").slice(0, 3);
    return [...notable.slice(0, 8), ...rest].map(logClusterEvidence);
}

export function logClusterEvidence(cluster: LogCluster): LogClusterEvidence {
    const novelty = cluster.isNew ? 1 : Math.min(1, Math.log2(Math.max(cluster.spikeRatio, 1)) / 4);
    const levelWeight = cluster.level === "error" ? 1 : cluster.level === "warn" ? 0.7 : 0.3;
    const factors: ScoreFactor[] = [
        {
            name: "novelty",
            value: round(novelty),
            note: cluster.isNew
                ? `New: ${cluster.after} lines since the split, none before`
                : `${cluster.spikeRatio}x the earlier rate (${cluster.before} before, ${cluster.after} after)`,
        },
        { name: "magnitude", value: levelWeight, note: `${cluster.level} level` },
    ];
    return {
        id: clusterId(cluster.service, cluster.level, cluster.template),
        kind: "log_cluster" as const,
        title: cluster.template,
        service: cluster.service,
        at: cluster.firstSeen,
        score: round(0.6 * novelty + 0.4 * levelWeight),
        factors,
        cluster,
    };
}
