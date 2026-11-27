import {
    Activity,
    AlertTriangle,
    Check,
    CheckCircle2,
    CircleDashed,
    Copy,
    FileText,
    GitPullRequest,
    Link2,
    Loader2,
    Rocket,
    Sparkles,
    Waypoints,
    XCircle,
} from "lucide-react";
import { useState, type ReactNode } from "react";
import type { Evidence, Incident, IncidentStatus, Severity, TraceStep } from "../../shared/types";
import { evidenceLabel, KIND_LABEL } from "../format";

export function Kbd({ children }: { children: ReactNode }) {
    return <span className="kbd">{children}</span>;
}

export function SeverityPill({ severity }: { severity: Severity }) {
    const tone = severity === "info" ? "" : severity;
    return <span className={`pill ${tone}`}>{severity}</span>;
}

const STATUS: Record<IncidentStatus, { label: string; tone: string }> = {
    investigating: { label: "Investigating", tone: "accent" },
    ready: { label: "Findings ready", tone: "good" },
    inconclusive: { label: "Inconclusive", tone: "warning" },
    failed: { label: "Failed", tone: "critical" },
};

export function StatusPill({ status }: { status: IncidentStatus }) {
    const { label, tone } = STATUS[status];
    return (
        <span className={`pill ${tone}`}>
            {status === "investigating" ? <Loader2 size={11} className="spin" /> : null}
            {label}
        </span>
    );
}

export function ModePill({
    incident,
}: {
    incident: Pick<Incident, "mode" | "modeReason" | "llm" | "findings">;
}) {
    if (incident.findings?.noTelemetry) return null;
    if (incident.mode === "llm") {
        return (
            <span className="pill outline" title={incident.modeReason}>
                <Sparkles size={11} /> Claude {incident.llm?.model.replace("claude-", "") ?? ""}
            </span>
        );
    }
    return (
        <span className="pill outline" title={incident.modeReason}>
            <Activity size={11} /> Heuristic mode
        </span>
    );
}

export function StepIcon({ status, size = 13 }: { status: TraceStep["status"]; size?: number }) {
    switch (status) {
        case "running":
            return <Loader2 size={size} className="spin" style={{ color: "var(--accent)" }} />;
        case "done":
            return <CheckCircle2 size={size} style={{ color: "var(--good)" }} />;
        case "failed":
            return <XCircle size={size} style={{ color: "var(--critical)" }} />;
        case "skipped":
            return <CircleDashed size={size} />;
        default:
            return <CircleDashed size={size} style={{ opacity: 0.5 }} />;
    }
}

export function EvidenceIcon({ kind, size = 13 }: { kind: Evidence["kind"]; size?: number }) {
    switch (kind) {
        case "deploy":
            return <Rocket size={size} />;
        case "pull_request":
            return <GitPullRequest size={size} />;
        case "log_cluster":
            return <FileText size={size} />;
        case "metric":
            return <Activity size={size} />;
        case "dependency":
            return <Waypoints size={size} />;
    }
}

export function EvidenceChip({
    evidence,
    onOpen,
}: {
    evidence: Evidence;
    onOpen: (id: string) => void;
}) {
    return (
        <button
            className="chip"
            onClick={() => onOpen(evidence.id)}
            title={`${KIND_LABEL[evidence.kind]}: ${evidence.title}`}
        >
            <EvidenceIcon kind={evidence.kind} size={12} />
            <span className="label">{evidenceLabel(evidence)}</span>
        </button>
    );
}

export function MissingChip({ id }: { id: string }) {
    return (
        <span className="chip" title="Not in the evidence set" style={{ opacity: 0.6 }}>
            <Link2 size={12} />
            <span className="label">{id}</span>
        </span>
    );
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
    const [copied, setCopied] = useState(false);
    const copy = () => {
        navigator.clipboard
            .writeText(text)
            .then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1400);
            })
            .catch(() => setCopied(false));
    };
    return (
        <button
            className={`btn small ${label ? "" : "icon"} ghost`}
            onClick={copy}
            title="Copy to clipboard"
            aria-label="Copy to clipboard"
        >
            {copied ? <Check size={13} /> : <Copy size={13} />}
            {label ? <span>{copied ? "Copied" : label}</span> : null}
        </button>
    );
}

export function ConfidenceMeter({ value }: { value: number }) {
    return (
        <div className="confidence" title="Model or rule confidence that this is the root cause">
            <div className="value">{Math.round(value * 100)}%</div>
            <div className="bar">
                <div style={{ width: `${Math.round(value * 100)}%` }} />
            </div>
        </div>
    );
}

export function WarningLine({ children }: { children: ReactNode }) {
    return (
        <div className="verification">
            <AlertTriangle size={13} style={{ flex: "none", marginTop: 2 }} />
            <span>{children}</span>
        </div>
    );
}
