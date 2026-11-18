import { num } from "../../shared/text";
import type {
    Alert,
    DependencyEvidence,
    DeployEvidence,
    Evidence,
    LogClusterEvidence,
    MetricEvidence,
    PullRequestEvidence,
} from "../../shared/types";
import type { Draft, DraftAction, DraftHypothesis } from "./draft";
import type { Gathered } from "./gather";
import { formatGap } from "./scoring";

const CANDIDATE_THRESHOLD = 0.5;
const MINUTE = 60_000;

interface Candidate {
    score: number;
    hypothesis: Omit<DraftHypothesis, "confidence">;
    actions: Omit<DraftAction, "hypothesisIndex">[];
}

const relative = (iso: string, firedAt: number) =>
    `T-${formatGap(Math.max(0, firedAt - Date.parse(iso)) / MINUTE)}`;

/**
 * Deterministic reasoning over scored evidence. Used on its own when no model is
 * configured, and as the fast preliminary ranking while the model works.
 */
export function heuristicDraft(alert: Alert, g: Gathered): Draft {
    const firedAt = Date.parse(alert.firedAt);
    const byKind = <K extends Evidence["kind"]>(kind: K) =>
        g.evidence.filter((e): e is Extract<Evidence, { kind: K }> => e.kind === kind);
    const deploys = byKind("deploy");
    const prs = byKind("pull_request");
    const clusters = byKind("log_cluster");
    const metrics = byKind("metric");
    const dependencies = byKind("dependency");
    const serviceClusters = clusters.filter((c) => c.service === alert.service && c.score >= 0.6);

    const candidates: Candidate[] = [];

    for (const deploy of deploys.filter((d) => d.score >= CANDIDATE_THRESHOLD).slice(0, 2)) {
        candidates.push(changeCandidate(alert, g, deploy, prs, serviceClusters, dependencies));
    }
    for (const dep of dependencies.filter(
        (d) => d.score >= CANDIDATE_THRESHOLD && !g.loadInduced.has(d.target),
    )) {
        candidates.push(dependencyCandidate(alert, g, dep, clusters, deploys));
    }
    const rps = metrics.find((m) => m.metric === `${alert.service}.rps`);
    if (rps && rps.onset.changeRatio >= 1.5 && rps.score >= CANDIDATE_THRESHOLD) {
        candidates.push(capacityCandidate(alert, g, rps, metrics, serviceClusters));
    }
    candidates.sort((a, b) => b.score - a.score);

    if (candidates.length === 0) {
        candidates.push(unknownCandidate(alert, g, clusters));
    }

    const hypotheses: DraftHypothesis[] = candidates.slice(0, 4).map((c, i) => {
        const runnerUp = candidates[1]?.score ?? 0;
        const crowded = i === 0 && runnerUp > 0.6 ? 0.15 : 0;
        const scale = i === 0 ? 0.95 : 0.7;
        const confidence =
            c.hypothesis.kind === "unknown"
                ? 0.2
                : Math.max(0.05, Math.min(0.92, c.score * scale - crowded));
        return { ...c.hypothesis, confidence: Math.round(confidence * 100) / 100 };
    });
    const actions: DraftAction[] = candidates
        .slice(0, 4)
        .flatMap((c, i) => c.actions.map((a) => ({ ...a, hypothesisIndex: i + 1 })));

    const top = hypotheses[0] as DraftHypothesis;
    return {
        headline:
            top.kind === "unknown"
                ? `No change or dependency explains ${alert.service} yet. Keep investigating.`
                : top.title,
        hypotheses,
        actions,
        ruledOut: ruledOut(g, deploys, dependencies, firedAt),
    };
}

function changeCandidate(
    alert: Alert,
    g: Gathered,
    deploy: DeployEvidence,
    prs: PullRequestEvidence[],
    clusters: LogClusterEvidence[],
    dependencies: DependencyEvidence[],
): Candidate {
    const firedAt = Date.parse(alert.firedAt);
    const own = prs.filter((p) => deploy.prIds.includes(p.id)).sort((a, b) => b.score - a.score);
    const lead = own[0];
    const isConfig = deploy.deploy.kind === "config";
    const overlap = lead?.factors.find((f) => f.name === "code_overlap");
    const linkedDeps = dependencies.filter((d) => g.loadInduced.has(d.target));
    const traced = (c: LogClusterEvidence) =>
        c.cluster.frames.some((f) => lead?.matchedFiles.some((file) => f.includes(file))) ? 1 : 0;
    clusters = [...clusters].sort((a, b) => traced(b) - traced(a) || b.score - a.score);
    const cited = [
        deploy.id,
        ...(lead ? [lead.id] : []),
        g.alertMetricId,
        ...clusters.slice(0, 2).map((c) => c.id),
        ...linkedDeps.map((d) => d.id),
    ];
    const prLabel = lead ? `#${lead.pr.number} "${lead.pr.title}"` : deploy.deploy.version;
    const title = isConfig
        ? `Config change ${prLabel} on ${deploy.service}`
        : `${deploy.service} deploy ${deploy.deploy.version} (${lead ? `PR #${lead.pr.number}` : "no PRs"}) introduced a regression`;
    const temporal = deploy.factors.find((f) => f.name === "temporal");
    const summaryParts = [
        `${isConfig ? "Config" : "Deploy"} ${deploy.deploy.version} finished at ${relative(deploy.at, firedAt)}; ${temporal?.note.toLowerCase() ?? ""}.`,
    ];
    if (overlap && overlap.value > 0) summaryParts.push(`${overlap.note}.`);
    const symptom = g.evidence.find((e) => e.id === g.alertMetricId);
    if (symptom?.kind === "metric" && symptom.onset.detected) {
        summaryParts.push(
            `${alert.metric} ${symptom.onset.method === "trend_change" ? "started climbing" : "moved"} from ${num(symptom.onset.baseline)} to ${num(symptom.onset.peak)} after it.`,
        );
    }
    for (const dep of linkedDeps) {
        summaryParts.push(
            `${dep.target} slowed at the same time and its traffic rose ${g.loadInduced.get(dep.target)}x, consistent with this change driving extra load.`,
        );
    }
    const reasoning = [
        `Scored ${deploy.score} on timing, code overlap and service.`,
        clusters[0] ? `The strongest new log pattern is "${clusters[0].title.slice(0, 100)}".` : "",
        own.length > 1
            ? `The deploy also carried ${own
                  .slice(1)
                  .map((p) => `#${p.pr.number}`)
                  .join(", ")}, which scored lower (${own
                  .slice(1)
                  .map((p) => p.score)
                  .join(", ")}).`
            : "",
    ]
        .filter(Boolean)
        .join(" ");

    const actions: Candidate["actions"] = [];
    if (isConfig) {
        actions.push({
            kind: "flip_flag",
            targetEvidenceId: deploy.id,
            title: "Revert the flag to its previous rollout",
            rationale: "Fastest way to undo a config change; no deploy needed.",
            risk: "low",
        });
    } else {
        actions.push({
            kind: "rollback_deploy",
            targetEvidenceId: deploy.id,
            title: `Roll back ${deploy.service} to the previous release`,
            rationale: "Restores the last known good version while the fix is prepared.",
            risk: "low",
        });
        if (alert.signal === "saturation") {
            actions.push({
                kind: "restart",
                targetEvidenceId: g.alertMetricId,
                title: `Restart ${deploy.service} pods to reclaim memory`,
                rationale: "Buys time before the next OOM kill if a rollback has to wait.",
                risk: "low",
            });
        }
        if (lead) {
            actions.push({
                kind: "revert_pr",
                targetEvidenceId: lead.id,
                title: `Revert PR #${lead.pr.number}`,
                rationale: "Keeps the rest of the release while removing the suspect change.",
                risk: "medium",
            });
        }
    }
    if (lead) {
        actions.push({
            kind: "page_owner",
            targetEvidenceId: lead.id,
            title: `Page ${lead.pr.author}, author of #${lead.pr.number}`,
            rationale: "The author can confirm the regression fastest.",
            risk: "low",
        });
    }

    return {
        score: deploy.score,
        hypothesis: {
            title,
            kind: isConfig ? "config_change" : "code_change",
            summary: summaryParts.join(" "),
            reasoning,
            evidenceIds: [...new Set(cited)],
            disproveBy: isConfig
                ? "The metric stays degraded after the flag returns to its previous rollout, or affected requests never evaluate the flag."
                : alert.signal === "saturation"
                  ? `${alert.metric} was already growing before ${relative(deploy.at, firedAt)}, or pods on the previous release grow at the same rate.`
                  : `The same errors appear before ${relative(deploy.at, firedAt)}, or pods still on the previous release show the same failure rate.`,
        },
        actions,
    };
}

function dependencyCandidate(
    alert: Alert,
    g: Gathered,
    dep: DependencyEvidence,
    clusters: LogClusterEvidence[],
    deploys: DeployEvidence[],
): Candidate {
    const keyword = dep.target.replace(/-(svc|api|db)$/, "");
    const mentioning = clusters.filter((c) => c.title.toLowerCase().includes(keyword));
    const strongestChange = deploys[0];
    return {
        score: dep.score,
        hypothesis: {
            title: `${dep.target} is degraded; not caused by a Halyard change`,
            kind: "dependency",
            summary: `Calls from ${alert.service} to ${dep.target} slowed and started failing at ${relative(dep.at, Date.parse(alert.firedAt))}. ${
                strongestChange
                    ? `The strongest change, ${strongestChange.service} ${strongestChange.deploy.version}, scored only ${strongestChange.score}.`
                    : "No deploys landed in the window."
            }`,
            reasoning: `${dep.factors.map((f) => f.note).join(". ")}.`,
            evidenceIds: [dep.id, g.alertMetricId, ...mentioning.slice(0, 3).map((c) => c.id)],
            disproveBy: `Other services calling ${dep.target} are healthy, or ${dep.target}'s own status and metrics show no incident.`,
        },
        actions: [
            {
                kind: "check_dependency",
                targetEvidenceId: dep.id,
                title: `Check ${dep.target} status and open a vendor ticket`,
                rationale: "Confirms the outage and starts the provider's clock.",
                risk: "low",
            },
            {
                kind: "enable_failover",
                targetEvidenceId: dep.id,
                title: "Fail over to the secondary path if one exists",
                rationale: "Restores service without waiting on the provider.",
                risk: "medium",
            },
            {
                kind: "monitor",
                targetEvidenceId: null,
                title: "Hold off on rollbacks",
                rationale:
                    "No change lines up with the onset, so a rollback adds risk without helping.",
                risk: "low",
            },
        ],
    };
}

function capacityCandidate(
    alert: Alert,
    g: Gathered,
    rps: MetricEvidence,
    metrics: MetricEvidence[],
    clusters: LogClusterEvidence[],
): Candidate {
    const cpu = metrics.find((m) => m.metric === `${alert.service}.cpu`);
    return {
        score: rps.score,
        hypothesis: {
            title: `Traffic surge: ${alert.service} request rate up ${rps.onset.changeRatio}x`,
            kind: "capacity",
            summary: `Requests rose from ${num(rps.onset.baseline)} to ${num(rps.onset.peak)} req/s at ${relative(rps.at, Date.parse(alert.firedAt))}${
                cpu
                    ? `, and CPU went from ${num(cpu.onset.baseline)}% to ${num(cpu.onset.peak)}%`
                    : ""
            }. The service is running out of headroom rather than failing on a change.`,
            reasoning: `The request-rate step lines up with the alert onset (${rps.factors[0]?.note.toLowerCase()}). No change scored above ${CANDIDATE_THRESHOLD}.`,
            evidenceIds: [
                rps.id,
                ...(cpu ? [cpu.id] : []),
                g.alertMetricId,
                ...clusters.slice(0, 2).map((c) => c.id),
            ],
            disproveBy:
                "Latency stays high after traffic returns to baseline, or per-pod CPU and queueing stay normal while latency is high.",
        },
        actions: [
            {
                kind: "scale_out",
                targetEvidenceId: rps.id,
                title: `Raise ${alert.service} replica ceiling`,
                rationale: "Adds capacity for the extra traffic.",
                risk: "low",
            },
            {
                kind: "investigate",
                targetEvidenceId: rps.id,
                title: "Find the traffic source (campaign, bot, retry storm)",
                rationale: "Decides whether to absorb the traffic or shed it.",
                risk: "low",
            },
        ],
    };
}

function unknownCandidate(alert: Alert, g: Gathered, clusters: LogClusterEvidence[]): Candidate {
    return {
        score: 0,
        hypothesis: {
            title: `No clear cause for ${alert.service} yet`,
            kind: "unknown",
            summary:
                "No deploy, config change, dependency or traffic change lines up with the onset strongly enough to name.",
            reasoning: g.onsetDetected
                ? "The metric moved, but none of the gathered evidence explains it."
                : "No clear onset was found in the alerting metric, which can mean a brief blip or a noisy threshold.",
            evidenceIds: [g.alertMetricId, ...clusters.slice(0, 1).map((c) => c.id)],
            disproveBy: "Any change or dependency event that lines up with the onset.",
        },
        actions: [
            {
                kind: "investigate",
                targetEvidenceId: g.alertMetricId,
                title: "Widen the search: other regions, infra events, upstream callers",
                rationale: "The cause is outside the sources checked so far.",
                risk: "low",
            },
            {
                kind: "monitor",
                targetEvidenceId: null,
                title: "Watch for recurrence before acting",
                rationale: "Acting without a cause risks making things worse.",
                risk: "low",
            },
        ],
    };
}

function ruledOut(
    g: Gathered,
    deploys: DeployEvidence[],
    dependencies: DependencyEvidence[],
    firedAt: number,
): Draft["ruledOut"] {
    const out: Draft["ruledOut"] = deploys
        .filter((d) => d.score < CANDIDATE_THRESHOLD)
        .map((d) => {
            const weakest = [...d.factors].sort((a, b) => a.value - b.value)[0];
            return {
                evidenceId: d.id,
                reason: `${relative(d.at, firedAt)}, scored ${d.score}. ${weakest?.note ?? ""}.`,
            };
        });
    for (const dep of dependencies.filter((d) => g.loadInduced.has(d.target))) {
        out.push({
            evidenceId: dep.id,
            reason: `${dep.target} slowed because its traffic rose ${g.loadInduced.get(dep.target)}x; a symptom, not an independent cause.`,
        });
    }
    return out;
}
