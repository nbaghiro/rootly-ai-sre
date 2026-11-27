import { plural } from "../../shared/text";
import { useState } from "react";
import type { Evidence, Incident } from "../../shared/types";
import { compact, KIND_LABEL, relative } from "../format";
import { EvidenceIcon } from "./common";

type Filter = "all" | "changes" | "logs" | "metrics";

const FILTERS: { id: Filter; label: string; kinds: Evidence["kind"][] }[] = [
    {
        id: "all",
        label: "All",
        kinds: ["deploy", "pull_request", "log_cluster", "metric", "dependency"],
    },
    { id: "changes", label: "Changes", kinds: ["deploy", "pull_request"] },
    { id: "logs", label: "Logs", kinds: ["log_cluster"] },
    { id: "metrics", label: "Metrics", kinds: ["metric", "dependency"] },
];

function subtitle(e: Evidence, firedAt: string): string {
    switch (e.kind) {
        case "deploy":
            return `${e.deploy.kind} · ${e.deploy.sha.slice(0, 7)} · ${plural(e.prIds.length, "PR")} · by ${e.deploy.triggeredBy}`;
        case "pull_request":
            return `${e.pr.repo} · ${e.pr.author} · +${e.pr.files.reduce((n, f) => n + f.additions, 0)} −${e.pr.files.reduce((n, f) => n + f.deletions, 0)}`;
        case "log_cluster":
            return `${e.cluster.level} · ${plural(e.cluster.total, "line")} · ${e.cluster.isNew ? "new since onset" : `${e.cluster.spikeRatio}x rate`}`;
        case "metric":
            return `${compact(e.onset.baseline)} → ${compact(e.onset.peak)} · onset ${e.onset.at ? relative(e.onset.at, firedAt) : "not detected"}`;
        case "dependency":
            return e.metrics.map((m) => m.key.split(".").at(-1)).join(", ");
    }
}

export function EvidenceList({
    incident,
    citedIds,
    onOpen,
}: {
    incident: Incident;
    citedIds: Set<string>;
    onOpen: (id: string) => void;
}) {
    const [filter, setFilter] = useState<Filter>("all");
    const kinds = FILTERS.find((f) => f.id === filter)?.kinds ?? [];
    const items = incident.evidence.filter((e) => kinds.includes(e.kind));
    return (
        <div className="card" style={{ marginBottom: 14 }}>
            <div className="card-head">
                <span className="card-title">Evidence</span>
                <span className="card-sub">scored by timing, code overlap, service and size</span>
                <span className="spacer" />
                <div className="tabs" role="tablist">
                    {FILTERS.map((f) => (
                        <button
                            key={f.id}
                            role="tab"
                            className="tab"
                            aria-selected={filter === f.id}
                            onClick={() => setFilter(f.id)}
                        >
                            {f.label}
                            <span className="count">
                                {incident.evidence.filter((e) => f.kinds.includes(e.kind)).length}
                            </span>
                        </button>
                    ))}
                </div>
            </div>
            {incident.evidence.length === 0 ? (
                <div className="card-body">
                    <div className="skeleton" style={{ width: "80%" }} />
                    <div className="skeleton" style={{ width: "65%" }} />
                    <div className="skeleton" style={{ width: "72%" }} />
                </div>
            ) : (
                items.map((e) => (
                    <button
                        key={e.id}
                        className={`evidence-row ${citedIds.has(e.id) ? "cited" : ""}`}
                        onClick={() => onOpen(e.id)}
                    >
                        <span className="score" title="Evidence score">
                            <span className="score-bar">
                                <div style={{ width: `${Math.round(e.score * 100)}%` }} />
                            </span>
                            {e.score.toFixed(2)}
                        </span>
                        <span className="ev-icon" title={KIND_LABEL[e.kind]}>
                            <EvidenceIcon kind={e.kind} />
                        </span>
                        <span style={{ minWidth: 0 }}>
                            <div className={`ev-title ${e.kind === "log_cluster" ? "mono" : ""}`}>
                                {e.kind === "log_cluster" ? e.cluster.template : e.title}
                            </div>
                            <div className="ev-sub">
                                {e.fetchedBy ? (
                                    <span
                                        className="pill accent fetched"
                                        title="Requested by the model during reasoning"
                                    >
                                        {e.fetchedBy}
                                    </span>
                                ) : null}
                                {subtitle(e, incident.alert.firedAt)}
                            </div>
                        </span>
                        <span className="ev-service">{e.service}</span>
                        <span className="ev-when">{relative(e.at, incident.alert.firedAt)}</span>
                    </button>
                ))
            )}
        </div>
    );
}
