import type { Evidence } from "../shared/types";

export function timeAgo(iso: string, now = Date.now()): string {
    const seconds = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
    if (seconds < 60) return `${seconds}s ago`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m ago`;
    const hours = Math.round(minutes / 6) / 10;
    if (hours < 36) return `${hours}h ago`;
    return `${Math.round(hours / 2.4) / 10}d ago`;
}

/** "T-12m" relative to the alert firing time. */
export function relative(iso: string, firedAt: string): string {
    const minutes = (Date.parse(firedAt) - Date.parse(iso)) / 60_000;
    const sign = minutes >= 0 ? "T-" : "T+";
    const m = Math.abs(minutes);
    if (m < 90) return `${sign}${Math.round(m)}m`;
    if (m < 60 * 36) return `${sign}${Math.round(m / 6) / 10}h`;
    return `${sign}${Math.round(m / 144) / 10}d`;
}

export function clock(t: number | string, withDay = false): string {
    const date = new Date(t);
    const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hour12: false });
    if (!withDay) return time;
    return `${date.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

export function duration(ms: number | undefined): string {
    if (ms === undefined) return "";
    if (ms < 1000) return `${ms}ms`;
    return `${(ms / 1000).toFixed(1)}s`;
}

export const pct = (value: number) => `${Math.round(value * 100)}%`;

export function compact(value: number): string {
    if (Math.abs(value) >= 1000) return `${Math.round(value / 100) / 10}k`;
    if (Math.abs(value) >= 100) return `${Math.round(value)}`;
    return `${Math.round(value * 100) / 100}`;
}

export function evidenceLabel(e: Evidence): string {
    switch (e.kind) {
        case "deploy":
            return e.deploy.kind === "config"
                ? e.deploy.version
                : `${e.deploy.service} ${e.deploy.version}`;
        case "pull_request":
            return `${e.pr.repo.split("/")[1]}#${e.pr.number}`;
        case "log_cluster":
            return e.cluster.template.length > 38
                ? `${e.cluster.template.slice(0, 36)}…`
                : e.cluster.template;
        case "metric":
            return e.metric;
        case "dependency":
            return `${e.service} → ${e.target}`;
    }
}

export const KIND_LABEL: Record<Evidence["kind"], string> = {
    deploy: "Deploy",
    pull_request: "Pull request",
    log_cluster: "Log pattern",
    metric: "Metric",
    dependency: "Dependency",
};
