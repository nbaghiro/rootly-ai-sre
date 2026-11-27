import { ExternalLink, History, Info, ShieldAlert, ThumbsDown, ThumbsUp } from "lucide-react";
import { useState } from "react";
import type { Evidence, Hypothesis, Incident, RootCauseKind } from "../../shared/types";
import { api } from "../api";
import { ConfidenceMeter, CopyButton, EvidenceChip, MissingChip, WarningLine } from "./common";

const KIND_TEXT: Record<RootCauseKind, string> = {
    code_change: "Code change",
    config_change: "Config change",
    dependency: "Dependency",
    capacity: "Capacity",
    unknown: "Unknown",
};

export function Hypotheses({
    incident,
    onOpenEvidence,
}: {
    incident: Incident;
    onOpenEvidence: (id: string) => void;
}) {
    const findings = incident.findings;
    const byId = new Map(incident.evidence.map((e) => [e.id, e]));
    return (
        <div className="card">
            <div className="card-head">
                <span className="card-title">Hypotheses</span>
                <span className="card-sub">ranked by likelihood</span>
                <span className="spacer" />
                {findings?.preliminary ? (
                    <span className="pill accent pulse">Preliminary</span>
                ) : null}
            </div>
            {findings?.source === "heuristic" && !findings.noTelemetry ? (
                <div className="mode-note">
                    <Info size={14} style={{ flex: "none", marginTop: 2 }} />
                    <span>
                        {findings.preliminary
                            ? "Ranked by scoring rules while Claude reviews the evidence. This list will update."
                            : incident.modeReason}
                    </span>
                </div>
            ) : null}
            {!findings ? (
                <div className="card-body">
                    <div className="skeleton" style={{ width: "60%" }} />
                    <div className="skeleton" style={{ width: "85%" }} />
                    <div className="skeleton" style={{ width: "40%" }} />
                </div>
            ) : (
                findings.hypotheses.map((h) => (
                    <HypothesisCard
                        key={`${findings.source}-${h.id}`}
                        hypothesis={h}
                        byId={byId}
                        incident={incident}
                        onOpenEvidence={onOpenEvidence}
                    />
                ))
            )}
        </div>
    );
}

function HypothesisCard({
    hypothesis: h,
    byId,
    incident,
    onOpenEvidence,
}: {
    hypothesis: Hypothesis;
    byId: Map<string, Evidence>;
    incident: Incident;
    onOpenEvidence: (id: string) => void;
}) {
    const [showReasoning, setShowReasoning] = useState(h.rank === 1);
    const verdict = incident.feedback?.[h.id];
    const vote = (next: "confirmed" | "rejected") => {
        api.feedback(incident.id, h.id, verdict === next ? null : next).catch(() => undefined);
    };
    const canVote = incident.findings && !incident.findings.preliminary;
    return (
        <div className={`hypothesis ${h.rank === 1 ? "top" : ""}`}>
            <div className="hypothesis-top">
                <span className="rank">{h.rank}</span>
                <div style={{ minWidth: 0 }}>
                    <div className="hypothesis-title">{h.title}</div>
                    <div className="hypothesis-tags">
                        <span className="pill">{KIND_TEXT[h.kind]}</span>
                        {h.verification.status !== "verified" ? (
                            <span className="pill warning">
                                {h.verification.status === "weak" ? "Weak support" : "Unsupported"}
                            </span>
                        ) : null}
                    </div>
                </div>
                <ConfidenceMeter value={h.confidence} />
            </div>
            <div className="hypothesis-body">
                <p className="lead">{h.summary}</p>
                {showReasoning ? <p>{h.reasoning}</p> : null}
                <div className="chips">
                    {h.evidenceIds.map((id) => {
                        const e = byId.get(id);
                        return e ? (
                            <EvidenceChip key={id} evidence={e} onOpen={onOpenEvidence} />
                        ) : (
                            <MissingChip key={id} id={id} />
                        );
                    })}
                </div>
                <div className="disprove">
                    <strong>Disproved if</strong>
                    <span>{h.disproveBy}</span>
                </div>
                {h.verification.notes.map((note) => (
                    <WarningLine key={note}>{note}</WarningLine>
                ))}
                <div className="feedback">
                    <button
                        className="reasoning-toggle"
                        onClick={() => setShowReasoning((v) => !v)}
                    >
                        {showReasoning ? "Hide reasoning" : "Show reasoning"}
                    </button>
                    <span className="spacer" style={{ flex: 1 }} />
                    {canVote ? (
                        <>
                            <span>Was this right?</span>
                            <button
                                className="btn small ghost"
                                aria-pressed={verdict === "confirmed"}
                                onClick={() => vote("confirmed")}
                                title="Confirm this root cause"
                            >
                                <ThumbsUp size={12} /> Yes
                            </button>
                            <button
                                className="btn small ghost"
                                aria-pressed={verdict === "rejected"}
                                onClick={() => vote("rejected")}
                                title="Reject this hypothesis"
                            >
                                <ThumbsDown size={12} /> No
                            </button>
                        </>
                    ) : null}
                </div>
            </div>
        </div>
    );
}

const RISK_TONE = { low: "", medium: "warning", high: "critical" } as const;

export function Actions({ incident }: { incident: Incident }) {
    const findings = incident.findings;
    const rankOf = (id: string) => findings?.hypotheses.find((h) => h.id === id)?.rank;
    return (
        <div className="card">
            <div className="card-head">
                <span className="card-title">Suggested actions</span>
                <span className="spacer" />
                {findings ? <span className="card-sub">{findings.actions.length}</span> : null}
            </div>
            {!findings ? (
                <div className="card-body">
                    <div className="skeleton" style={{ width: "70%" }} />
                    <div className="skeleton" style={{ width: "50%" }} />
                </div>
            ) : findings.actions.length === 0 ? (
                <div className="card-body muted">Nothing worth suggesting yet.</div>
            ) : (
                findings.actions.map((a) => (
                    <div className="action" key={`${findings.source}-${a.id}`}>
                        <div className="action-head">
                            <span className="action-title">{a.title}</span>
                            <span className={`pill ${RISK_TONE[a.risk]}`} title={`Risk: ${a.risk}`}>
                                H{rankOf(a.hypothesisId)} · {a.risk} risk
                            </span>
                        </div>
                        <p>{a.rationale}</p>
                        {a.command ? (
                            <div className="command">
                                <code>{a.command}</code>
                                <CopyButton text={a.command} />
                            </div>
                        ) : null}
                        {a.link ? (
                            <p style={{ marginTop: 6 }}>
                                <a href={a.link} target="_blank" rel="noreferrer">
                                    {a.link.replace(/^https?:\/\//, "")} <ExternalLink size={11} />
                                </a>
                            </p>
                        ) : null}
                    </div>
                ))
            )}
        </div>
    );
}

export function Owners({ incident }: { incident: Incident }) {
    const owners = incident.findings?.owners ?? [];
    return (
        <div className="card">
            <div className="card-head">
                <span className="card-title">Who to page</span>
                <span className="card-sub">from CODEOWNERS and on-call</span>
            </div>
            {owners.length === 0 ? (
                <div className="card-body muted">
                    {incident.findings ? "No owners resolved." : "Resolving owners…"}
                </div>
            ) : (
                owners.map((o) => (
                    <div className="owner" key={o.handle}>
                        <span className="avatar">{o.handle.replace("@", "").slice(0, 2)}</span>
                        <div style={{ minWidth: 0 }}>
                            <div className="owner-name">
                                {o.handle}{" "}
                                {o.onCall ? <span className="pill good">on call</span> : null}
                            </div>
                            <div className="owner-reason">{o.reason}</div>
                        </div>
                        <CopyButton text={o.handle} />
                    </div>
                ))
            )}
        </div>
    );
}

export function RuledOut({
    incident,
    onOpenEvidence,
}: {
    incident: Incident;
    onOpenEvidence: (id: string) => void;
}) {
    const items = incident.findings?.ruledOut ?? [];
    if (!incident.findings || items.length === 0) return null;
    return (
        <div className="card">
            <div className="card-head">
                <ShieldAlert size={14} className="muted" />
                <span className="card-title">Checked and ruled out</span>
            </div>
            {items.map((r) => (
                <div className="ruled" key={`${r.evidenceId ?? r.label}`}>
                    {r.evidenceId ? (
                        <button onClick={() => onOpenEvidence(r.evidenceId as string)}>
                            {r.label}
                        </button>
                    ) : (
                        <strong style={{ fontWeight: 500 }}>{r.label}</strong>
                    )}
                    <p>{r.reason}</p>
                </div>
            ))}
        </div>
    );
}

export function PastIncidents({ incident }: { incident: Incident }) {
    const items = incident.findings?.similarIncidents ?? [];
    if (items.length === 0) return null;
    return (
        <div className="card">
            <div className="card-head">
                <History size={14} className="muted" />
                <span className="card-title">Similar past incidents</span>
                <span className="card-sub">context, not evidence</span>
            </div>
            {items.map((p) => (
                <div className="ruled" key={p.id}>
                    <strong style={{ fontWeight: 500 }}>
                        {p.id} · {p.title}
                    </strong>
                    <p>
                        {new Date(p.occurredAt).toLocaleDateString("en-US", {
                            month: "short",
                            day: "numeric",
                        })}{" "}
                        · {p.match}
                    </p>
                    <p>{p.rootCause}</p>
                    <p>Fixed by: {p.resolution}</p>
                </div>
            ))}
        </div>
    );
}
