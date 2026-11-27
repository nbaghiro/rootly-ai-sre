import { ExternalLink, X } from "lucide-react";
import { useEffect, useMemo } from "react";
import type {
    DependencyEvidence,
    DeployEvidence,
    Evidence,
    Incident,
    LogClusterEvidence,
    MetricEvidence,
    PullRequestEvidence,
} from "../../shared/types";
import { clock, compact, evidenceLabel, KIND_LABEL, relative } from "../format";
import { CopyButton, EvidenceIcon } from "./common";
import { MetricChart } from "./MetricChart";

export function EvidenceDrawer({
    incident,
    evidenceId,
    onClose,
    onOpen,
}: {
    incident: Incident;
    evidenceId: string;
    onClose: () => void;
    onOpen: (id: string) => void;
}) {
    const evidence = incident.evidence.find((e) => e.id === evidenceId);
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [onClose]);
    if (!evidence) return null;
    return (
        <>
            <div className="scrim" onClick={onClose} />
            <aside className="drawer" role="dialog" aria-label={evidence.title}>
                <div className="drawer-head">
                    <span className="ev-icon" style={{ marginTop: 4 }}>
                        <EvidenceIcon kind={evidence.kind} size={16} />
                    </span>
                    <div style={{ minWidth: 0, flex: 1 }}>
                        <div className="muted" style={{ fontSize: 12 }}>
                            {KIND_LABEL[evidence.kind]} · <code>{evidence.id}</code>
                        </div>
                        <h2 className={evidence.kind === "log_cluster" ? "mono" : ""}>
                            {evidence.kind === "log_cluster"
                                ? evidenceLabel(evidence)
                                : evidence.title}
                        </h2>
                    </div>
                    <CopyButton text={evidence.id} />
                    <button className="btn icon ghost" onClick={onClose} aria-label="Close">
                        <X size={15} />
                    </button>
                </div>
                <div className="drawer-body">
                    <Factors evidence={evidence} />
                    {evidence.kind === "deploy" ? (
                        <DeployDetail evidence={evidence} incident={incident} onOpen={onOpen} />
                    ) : null}
                    {evidence.kind === "pull_request" ? (
                        <PullRequestDetail evidence={evidence} incident={incident} />
                    ) : null}
                    {evidence.kind === "log_cluster" ? (
                        <LogDetail evidence={evidence} incident={incident} />
                    ) : null}
                    {evidence.kind === "metric" ? (
                        <MetricDetail evidence={evidence} incident={incident} />
                    ) : null}
                    {evidence.kind === "dependency" ? (
                        <DependencyDetail evidence={evidence} incident={incident} />
                    ) : null}
                </div>
            </aside>
        </>
    );
}

const FACTOR_NAMES: Record<string, string> = {
    temporal: "Timing",
    code_overlap: "Code overlap",
    service: "Service",
    magnitude: "Magnitude",
    novelty: "Novelty",
};

function Factors({ evidence }: { evidence: Evidence }) {
    return (
        <section className="drawer-section">
            <h3>Why it scored {evidence.score.toFixed(2)}</h3>
            {evidence.factors.map((f, i) => (
                <div className="factor" key={`${f.name}-${i}`}>
                    <span className="name">{FACTOR_NAMES[f.name] ?? f.name}</span>
                    <span className="meter">
                        <div style={{ width: `${Math.round(f.value * 100)}%` }} />
                    </span>
                    <span className="note">{f.note}</span>
                </div>
            ))}
        </section>
    );
}

function DeployDetail({
    evidence: e,
    incident,
    onOpen,
}: {
    evidence: DeployEvidence;
    incident: Incident;
    onOpen: (id: string) => void;
}) {
    const prs = incident.evidence.filter(
        (x): x is PullRequestEvidence => x.kind === "pull_request" && e.prIds.includes(x.id),
    );
    return (
        <>
            <section className="drawer-section">
                <h3>Deploy</h3>
                <dl className="kv">
                    <dt>Service</dt>
                    <dd>{e.deploy.service}</dd>
                    <dt>Version</dt>
                    <dd>
                        <code>{e.deploy.version}</code> ({e.deploy.kind})
                    </dd>
                    <dt>Repository</dt>
                    <dd>{e.deploy.repo}</dd>
                    <dt>Commit</dt>
                    <dd>
                        <code>{e.deploy.sha}</code>
                    </dd>
                    <dt>Rolled out</dt>
                    <dd>
                        {clock(e.deploy.startedAt, true)} to {clock(e.deploy.finishedAt)} (
                        {relative(e.deploy.finishedAt, incident.alert.firedAt)})
                    </dd>
                    <dt>Triggered by</dt>
                    <dd>{e.deploy.triggeredBy}</dd>
                </dl>
            </section>
            <section className="drawer-section">
                <h3>Pull requests in this deploy</h3>
                {prs.length === 0 ? <p className="muted">No pull requests recorded.</p> : null}
                <div className="chips" style={{ flexDirection: "column", alignItems: "stretch" }}>
                    {prs.map((p) => (
                        <button
                            key={p.id}
                            className="evidence-row"
                            style={{ border: "1px solid var(--border)", borderRadius: 6 }}
                            onClick={() => onOpen(p.id)}
                        >
                            <span className="score">{p.score.toFixed(2)}</span>
                            <span className="ev-icon">
                                <EvidenceIcon kind="pull_request" />
                            </span>
                            <span style={{ minWidth: 0 }}>
                                <div className="ev-title">{p.title}</div>
                                <div className="ev-sub">
                                    {p.pr.author} · {p.pr.files.length} files
                                </div>
                            </span>
                            <span />
                            <span className="ev-when">open</span>
                        </button>
                    ))}
                </div>
            </section>
        </>
    );
}

function PullRequestDetail({
    evidence: e,
    incident,
}: {
    evidence: PullRequestEvidence;
    incident: Incident;
}) {
    return (
        <>
            <section className="drawer-section">
                <dl className="kv">
                    <dt>Repository</dt>
                    <dd>
                        <a
                            href={`https://github.com/${e.pr.repo}/pull/${e.pr.number}`}
                            target="_blank"
                            rel="noreferrer"
                        >
                            {e.pr.repo}#{e.pr.number} <ExternalLink size={11} />
                        </a>
                    </dd>
                    <dt>Author</dt>
                    <dd>{e.pr.author}</dd>
                    <dt>Merged</dt>
                    <dd>
                        {clock(e.pr.mergedAt, true)} (
                        {relative(e.pr.mergedAt, incident.alert.firedAt)})
                    </dd>
                    <dt>Merge commit</dt>
                    <dd>
                        <code>{e.pr.mergeSha.slice(0, 12)}</code>
                    </dd>
                    {e.pr.labels.length ? (
                        <>
                            <dt>Labels</dt>
                            <dd>
                                {e.pr.labels.map((l) => (
                                    <span key={l} className="pill" style={{ marginRight: 4 }}>
                                        {l}
                                    </span>
                                ))}
                            </dd>
                        </>
                    ) : null}
                </dl>
            </section>
            <section className="drawer-section">
                <h3>Description</h3>
                <p style={{ margin: 0, color: "var(--text-2)" }}>{e.pr.body}</p>
            </section>
            <section className="drawer-section">
                <h3>Diff</h3>
                {e.pr.files.map((f) => (
                    <div className="diff" key={f.path}>
                        <div className="diff-head">
                            <span>{f.path}</span>
                            {e.matchedFiles.includes(f.path) ? (
                                <span className="pill warning">in stack trace</span>
                            ) : null}
                            <span className="spacer" />
                            <span style={{ color: "var(--diff-add-text)" }}>+{f.additions}</span>
                            <span style={{ color: "var(--diff-del-text)" }}>−{f.deletions}</span>
                        </div>
                        <pre>
                            {f.patch.split("\n").map((line, i) => (
                                <span
                                    key={i}
                                    className={`line ${
                                        line.startsWith("@@")
                                            ? "hunk"
                                            : line.startsWith("+")
                                              ? "add"
                                              : line.startsWith("-")
                                                ? "del"
                                                : ""
                                    }`}
                                >
                                    {line || " "}
                                </span>
                            ))}
                        </pre>
                    </div>
                ))}
            </section>
        </>
    );
}

function LogDetail({
    evidence: e,
    incident,
}: {
    evidence: LogClusterEvidence;
    incident: Incident;
}) {
    const c = e.cluster;
    const max = Math.max(...c.histogram, 1);
    const start = Date.parse(c.window.start);
    const split = Date.parse(c.window.split);
    const bucketMs = (Date.parse(c.window.end) - start) / Math.max(c.histogram.length, 1);
    const prFiles = useMemo(
        () =>
            new Set(
                incident.evidence.flatMap((x) =>
                    x.kind === "pull_request" ? x.pr.files.map((f) => f.path) : [],
                ),
            ),
        [incident.evidence],
    );
    return (
        <>
            <section className="drawer-section">
                <h3>Pattern</h3>
                <div className="log-template">{c.template}</div>
            </section>
            <section className="drawer-section">
                <div className="stats">
                    <div className="stat">
                        <div className="k">Lines</div>
                        <div className="v">{c.total}</div>
                    </div>
                    <div className="stat">
                        <div className="k">Before split</div>
                        <div className="v">{c.before}</div>
                    </div>
                    <div className="stat">
                        <div className="k">After split</div>
                        <div className="v">{c.after}</div>
                    </div>
                    <div className="stat">
                        <div className="k">Rate change</div>
                        <div className="v">{c.isNew ? "new" : `${c.spikeRatio}x`}</div>
                    </div>
                </div>
            </section>
            <section className="drawer-section">
                <h3>
                    Volume, {clock(c.window.start)} to {clock(c.window.end)} (grey: before{" "}
                    {clock(c.window.split)})
                </h3>
                <div className="histogram" aria-label="Log volume histogram">
                    {c.histogram.map((n, i) => {
                        const before = start + (i + 1) * bucketMs <= split;
                        return (
                            <div
                                key={i}
                                className={before ? "before" : ""}
                                style={{ height: `${(n / max) * 100}%` }}
                                title={`${n} lines`}
                            />
                        );
                    })}
                </div>
            </section>
            {c.frames.length > 0 ? (
                <section className="drawer-section">
                    <h3>Stack frames</h3>
                    <div className="log-template">
                        {c.frames.map((frame) => {
                            const hit = [...prFiles].some((f) => frame.includes(f));
                            return (
                                <div key={frame} className={hit ? "frame-hit" : ""}>
                                    {frame}
                                </div>
                            );
                        })}
                    </div>
                    {c.frames.some((frame) => [...prFiles].some((f) => frame.includes(f))) ? (
                        <p className="muted" style={{ marginTop: 6 }}>
                            Highlighted frames are in files changed by a recent pull request.
                        </p>
                    ) : null}
                </section>
            ) : null}
            <section className="drawer-section">
                <h3>Samples</h3>
                <div className="samples">
                    {c.samples.map((s, i) => (
                        <div className="sample" key={`${s.ts}-${i}`}>
                            <span className="ts">{clock(s.ts)}</span> {s.message}
                            {s.traceId ? <span className="ts"> trace={s.traceId}</span> : null}
                        </div>
                    ))}
                </div>
            </section>
        </>
    );
}

function MetricDetail({ evidence: e, incident }: { evidence: MetricEvidence; incident: Incident }) {
    return (
        <>
            <section className="drawer-section">
                <div className="stats">
                    <div className="stat">
                        <div className="k">Baseline</div>
                        <div className="v">{compact(e.onset.baseline)}</div>
                    </div>
                    <div className="stat">
                        <div className="k">Peak</div>
                        <div className="v">{compact(e.onset.peak)}</div>
                    </div>
                    <div className="stat">
                        <div className="k">Change</div>
                        <div className="v">{e.onset.changeRatio}x</div>
                    </div>
                    <div className="stat">
                        <div className="k">Onset</div>
                        <div className="v">
                            {e.onset.at ? relative(e.onset.at, incident.alert.firedAt) : "none"}
                        </div>
                    </div>
                </div>
            </section>
            <section className="drawer-section">
                <h3>{e.metric}</h3>
                <MetricChart
                    incident={incident}
                    metric={e.metric}
                    hotDeployIds={new Set()}
                    height={220}
                    showLegend={false}
                />
            </section>
        </>
    );
}

function DependencyDetail({
    evidence: e,
    incident,
}: {
    evidence: DependencyEvidence;
    incident: Incident;
}) {
    return (
        <>
            {e.metrics.map((m) => (
                <section className="drawer-section" key={m.key}>
                    <h3>
                        {m.key} · {compact(m.onset.baseline)} → {compact(m.onset.peak)}
                    </h3>
                    <MetricChart
                        incident={incident}
                        metric={m.key}
                        hotDeployIds={new Set()}
                        height={180}
                        showLegend={false}
                    />
                </section>
            ))}
        </>
    );
}
