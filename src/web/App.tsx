import { Keyboard, Moon, Plus, RotateCw, Sun, X } from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState } from "react";
import type { Incident, IncidentListItem } from "../shared/types";
import { api } from "./api";
import { Kbd, ModePill, SeverityPill, StatusPill, StepIcon } from "./components/common";
import { CreateAlert } from "./components/CreateAlert";
import { EvidenceList } from "./components/Evidence";
import { Actions, Hypotheses, Owners, PastIncidents, RuledOut } from "./components/Findings";
import { Trace } from "./components/Trace";
import { duration, pct, timeAgo } from "./format";
import { useIncident } from "./useIncident";

// Recharts is most of the bundle, so the chart and the drawer that reuses it load on demand.
const MetricChart = lazy(() =>
    import("./components/MetricChart").then((m) => ({ default: m.MetricChart })),
);
const EvidenceDrawer = lazy(() =>
    import("./components/EvidenceDrawer").then((m) => ({ default: m.EvidenceDrawer })),
);

function idFromPath(): string | undefined {
    return /^\/incidents\/([\w-]+)/.exec(window.location.pathname)?.[1];
}

function useNow(intervalMs = 15_000): number {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), intervalMs);
        return () => clearInterval(timer);
    }, [intervalMs]);
    return now;
}

type Theme = "light" | "dark";

function currentTheme(): Theme {
    const set = document.documentElement.dataset.theme as Theme | undefined;
    if (set) return set;
    return window.matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
}

export function App() {
    const [items, setItems] = useState<IncidentListItem[]>([]);
    const [chosen, setSelected] = useState<string | undefined>(idFromPath());
    const [creating, setCreating] = useState(false);
    const [help, setHelp] = useState(false);
    const [traceOpen, setTraceOpen] = useState(false);
    const [theme, setTheme] = useState<Theme>(currentTheme());
    const [health, setHealth] = useState<{ mode: string; model: string | null }>();
    const now = useNow();
    const selected = chosen ?? items[0]?.id;

    const refresh = useCallback(() => {
        api.incidents()
            .then(setItems)
            .catch(() => undefined);
    }, []);

    useEffect(() => {
        refresh();
        const timer = setInterval(refresh, 2500);
        api.health()
            .then(setHealth)
            .catch(() => undefined);
        return () => clearInterval(timer);
    }, [refresh]);

    useEffect(() => {
        const onPop = () => setSelected(idFromPath());
        window.addEventListener("popstate", onPop);
        return () => window.removeEventListener("popstate", onPop);
    }, []);

    const select = useCallback((id: string) => {
        setSelected(id);
        if (idFromPath() !== id) window.history.pushState(null, "", `/incidents/${id}`);
    }, []);

    const toggleTheme = useCallback(() => {
        const next = theme === "dark" ? "light" : "dark";
        document.documentElement.dataset.theme = next;
        try {
            localStorage.setItem("theme", next);
        } catch {
            // Storage can be unavailable; the toggle still applies for this session.
        }
        setTheme(next);
    }, [theme]);

    const { incident, missing } = useIncident(selected);

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            const target = event.target as HTMLElement;
            if (["INPUT", "SELECT", "TEXTAREA"].includes(target.tagName)) return;
            if (event.metaKey || event.ctrlKey || event.altKey) return;
            if (creating || document.querySelector(".drawer")) return;
            const index = items.findIndex((i) => i.id === selected);
            switch (event.key) {
                case "j":
                case "ArrowDown": {
                    const next = items[Math.min(items.length - 1, index + 1)];
                    if (next) select(next.id);
                    event.preventDefault();
                    break;
                }
                case "k":
                case "ArrowUp": {
                    const prev = items[Math.max(0, index - 1)];
                    if (prev) select(prev.id);
                    event.preventDefault();
                    break;
                }
                case "c":
                    setCreating(true);
                    event.preventDefault();
                    break;
                case "r":
                    if (selected) api.rerun(selected).catch(() => undefined);
                    break;
                case "t":
                    setTraceOpen((v) => !v);
                    break;
                case "d":
                    toggleTheme();
                    break;
                case "?":
                    setHelp((v) => !v);
                    break;
                case "Escape":
                    setHelp(false);
                    break;
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [items, selected, creating, select, toggleTheme]);

    return (
        <div className="app">
            <aside className="sidebar">
                <div className="brand">
                    <span className="brand-mark">
                        <svg width="14" height="14" viewBox="0 0 24 24" fill="none">
                            <path
                                d="M3 14h4l2.5-7 4 12 2.5-5H21"
                                stroke="currentColor"
                                strokeWidth="2.4"
                                strokeLinecap="round"
                                strokeLinejoin="round"
                            />
                        </svg>
                    </span>
                    <div>
                        <div className="brand-name">Investigator</div>
                        <div className="brand-sub">Halyard production</div>
                    </div>
                    <span className="spacer" />
                    <button className="btn primary" onClick={() => setCreating(true)}>
                        <Plus size={13} /> Alert <Kbd>C</Kbd>
                    </button>
                </div>
                <div className="inbox-head">
                    <span>Alerts</span>
                    <span>{items.length}</span>
                </div>
                <nav className="inbox" aria-label="Alerts">
                    {items.map((item) => (
                        <button
                            key={item.id}
                            className="inbox-item"
                            aria-current={item.id === selected}
                            onClick={() => select(item.id)}
                        >
                            <span className={`dot ${item.alert.severity}`} />
                            <span className="inbox-title">{item.alert.title}</span>
                            <span className="inbox-meta">
                                <span>{timeAgo(item.alert.firedAt, now)}</span>
                                <span>·</span>
                                {item.status === "investigating" ? (
                                    <span className="pill accent" style={{ height: 18 }}>
                                        investigating
                                    </span>
                                ) : item.status === "inconclusive" ? (
                                    <span>no clear cause</span>
                                ) : item.topConfidence !== undefined ? (
                                    <span>{pct(item.topConfidence)} confident</span>
                                ) : null}
                            </span>
                            {item.headline ? (
                                <span className="inbox-headline">{item.headline}</span>
                            ) : null}
                        </button>
                    ))}
                </nav>
                <div className="sidebar-foot">
                    <span
                        title={health?.mode === "llm" ? `Model: ${health.model}` : "No API key set"}
                    >
                        {health?.mode === "llm" ? `Claude · ${health.model}` : "Heuristic mode"}
                    </span>
                    <span className="spacer" />
                    <button
                        className="btn icon ghost"
                        onClick={() => setHelp(true)}
                        title="Keyboard shortcuts (?)"
                        aria-label="Keyboard shortcuts"
                    >
                        <Keyboard size={14} />
                    </button>
                    <button
                        className="btn icon ghost"
                        onClick={toggleTheme}
                        title="Toggle theme (D)"
                        aria-label="Toggle theme"
                    >
                        {theme === "dark" ? <Sun size={14} /> : <Moon size={14} />}
                    </button>
                </div>
            </aside>
            <main className="main">
                {incident ? (
                    <IncidentView
                        key={incident.id}
                        incident={incident}
                        now={now}
                        traceOpen={traceOpen}
                        onToggleTrace={() => setTraceOpen((v) => !v)}
                    />
                ) : (
                    <div className="empty">
                        <div>
                            <h2>
                                {missing
                                    ? "This incident is no longer available"
                                    : items.length
                                      ? "Loading…"
                                      : "No alerts yet"}
                            </h2>
                            {missing ? (
                                <p>Incidents live in memory and reset when the API restarts.</p>
                            ) : null}
                            <p>
                                Press <Kbd>C</Kbd> to fire a scenario alert, or send one to the
                                webhook.
                            </p>
                        </div>
                    </div>
                )}
            </main>
            {creating ? (
                <CreateAlert
                    onClose={() => setCreating(false)}
                    onCreated={(id) => {
                        setCreating(false);
                        refresh();
                        select(id);
                    }}
                />
            ) : null}
            {help ? <Shortcuts onClose={() => setHelp(false)} /> : null}
        </div>
    );
}

function Shortcuts({ onClose }: { onClose: () => void }) {
    const rows: [string, string][] = [
        ["J / K", "Next or previous alert"],
        ["C", "Create an alert"],
        ["R", "Re-run the investigation"],
        ["T", "Toggle the agent trace"],
        ["D", "Toggle light and dark"],
        ["Esc", "Close a panel"],
        ["?", "Show this list"],
    ];
    return (
        <>
            <div className="dialog-scrim" onClick={onClose} />
            <div
                className="dialog"
                role="dialog"
                aria-label="Keyboard shortcuts"
                style={{ width: 380 }}
            >
                <div className="dialog-head">
                    <h2>Keyboard shortcuts</h2>
                    <span style={{ flex: 1 }} />
                    <button className="btn icon ghost" onClick={onClose} aria-label="Close">
                        <X size={15} />
                    </button>
                </div>
                <div className="dialog-body shortcuts">
                    {rows.map(([keys, label]) => (
                        <div key={keys} style={{ display: "contents" }}>
                            <span>
                                {keys.split(" / ").map((k) => (
                                    <Kbd key={k}>{k}</Kbd>
                                ))}
                            </span>
                            <span className="secondary">{label}</span>
                        </div>
                    ))}
                </div>
            </div>
        </>
    );
}

function metricLabel(key: string, service: string): string {
    return key.startsWith(`${service}.`) ? key.slice(service.length + 1) : key;
}

function IncidentView({
    incident,
    now,
    traceOpen,
    onToggleTrace,
}: {
    incident: Incident;
    now: number;
    traceOpen: boolean;
    onToggleTrace: () => void;
}) {
    const [openEvidence, setOpenEvidence] = useState<string>();
    const [metric, setMetric] = useState(incident.alert.metric);
    const [range, setRange] = useState<"focus" | "full">("focus");
    const { alert, findings } = incident;
    const top = findings?.hypotheses[0];

    const citedIds = useMemo(
        () => new Set(findings?.hypotheses.flatMap((h) => h.evidenceIds) ?? []),
        [findings],
    );
    const hotDeployIds = useMemo(() => {
        const ids = new Set<string>();
        const topCited = new Set(top?.evidenceIds ?? []);
        if (!top || top.kind === "unknown") return ids;
        for (const e of incident.evidence) {
            if (e.kind !== "deploy") continue;
            if (topCited.has(e.id) || e.prIds.some((p) => topCited.has(p))) ids.add(e.id);
        }
        return ids;
    }, [incident.evidence, top]);

    const metricOptions = useMemo(() => {
        const keys = [alert.metric];
        // Metrics the top hypothesis cites come first, so fetched ones are not cut off.
        const ranked = [...incident.evidence].sort(
            (a, b) => Number(citedIds.has(b.id)) - Number(citedIds.has(a.id)),
        );
        for (const e of ranked) {
            if (e.kind === "metric" && !keys.includes(e.metric)) keys.push(e.metric);
            if (e.kind === "dependency") {
                for (const m of e.metrics) if (!keys.includes(m.key)) keys.push(m.key);
            }
        }
        return keys.slice(0, 7);
    }, [alert.metric, incident.evidence, citedIds]);

    const runningStep = incident.steps.find((s) => s.status === "running");
    const reasoningTail = incident.reasoning?.slice(-420);

    return (
        <div className="page">
            <header className="incident-head">
                <div style={{ minWidth: 0 }}>
                    <div className="incident-meta">
                        <SeverityPill severity={alert.severity} />
                        <StatusPill status={incident.status} />
                        <ModePill incident={incident} />
                    </div>
                    <h1>{alert.title}</h1>
                    <div className="incident-meta">
                        <span>
                            <strong style={{ fontWeight: 500 }}>{alert.service}</strong>
                        </span>
                        <span className="sep">/</span>
                        <span>fired {timeAgo(alert.firedAt, now)}</span>
                        <span className="sep">/</span>
                        <span className="mono">{alert.metric}</span>
                        <span className="sep">/</span>
                        <span>via {alert.source}</span>
                        {incident.window ? (
                            <>
                                <span className="sep">/</span>
                                <span>lookback {incident.window.lookbackLabel}</span>
                            </>
                        ) : null}
                    </div>
                </div>
                <div className="actions">
                    <button
                        className="btn"
                        onClick={() => {
                            api.rerun(incident.id).catch(() => undefined);
                        }}
                        disabled={incident.status === "investigating"}
                    >
                        <RotateCw size={13} /> Re-run <Kbd>R</Kbd>
                    </button>
                </div>
            </header>

            {incident.error ? <div className="error-banner">{incident.error}</div> : null}
            {incident.mode === "heuristic" &&
            incident.modeReason.startsWith("Model call failed") ? (
                <div className="error-banner">{incident.modeReason}</div>
            ) : null}
            {findings?.noTelemetry ? (
                <div className="notice-banner">
                    <strong>No telemetry for {alert.service}.</strong> {findings.noTelemetry}{" "}
                    Nothing was borrowed from other services, so there are no hypotheses or actions.
                    Check the service label on the alert, or connect the source that monitors this
                    service.
                </div>
            ) : null}

            <div className="progress" aria-label="Investigation progress">
                {incident.steps.map((step) => (
                    <span
                        key={step.id}
                        className={`step-chip ${step.status}`}
                        title={step.summary ?? step.label}
                    >
                        <StepIcon status={step.status} size={12} />
                        {step.label}
                        {step.durationMs !== undefined && step.durationMs >= 1 ? (
                            <span className="ms">{duration(step.durationMs)}</span>
                        ) : null}
                    </span>
                ))}
            </div>

            <section className="card summary">
                <div className="summary-label">
                    {incident.status === "investigating"
                        ? findings?.preliminary
                            ? "Preliminary finding"
                            : runningStep
                              ? `${runningStep.label}…`
                              : "Starting…"
                        : findings?.noTelemetry
                          ? "No telemetry for this service"
                          : incident.status === "inconclusive"
                            ? "No clear cause"
                            : "Most likely cause"}
                </div>
                <div className="summary-headline">
                    {findings?.headline ?? (
                        <span className="muted">
                            Gathering evidence from GitHub and observability…
                        </span>
                    )}
                </div>
                {top && top.kind !== "unknown" ? (
                    <div className="summary-confidence">
                        <div className="value">{pct(top.confidence)}</div>
                        <div className="muted" style={{ fontSize: 12 }}>
                            confidence
                        </div>
                    </div>
                ) : null}
                {findings?.preliminary && reasoningTail ? (
                    <div className="reasoning-live">{reasoningTail}</div>
                ) : null}
            </section>

            {findings?.noTelemetry ? null : (
                <section className="card chart-card">
                    <div className="card-head">
                        <span className="card-title">Signal</span>
                        <div className="tabs" role="tablist" aria-label="Time range">
                            <button
                                role="tab"
                                className="tab"
                                aria-selected={range === "focus"}
                                onClick={() => setRange("focus")}
                            >
                                Around onset
                            </button>
                            <button
                                role="tab"
                                className="tab"
                                aria-selected={range === "full"}
                                onClick={() => setRange("full")}
                            >
                                Full {incident.window?.lookbackLabel ?? "lookback"}
                            </button>
                        </div>
                        <span className="spacer" />
                        <div className="metric-tabs" role="tablist">
                            {metricOptions.map((key) => (
                                <button
                                    key={key}
                                    role="tab"
                                    className="metric-tab"
                                    aria-selected={metric === key}
                                    onClick={() => setMetric(key)}
                                    title={key}
                                >
                                    {metricLabel(key, alert.service)}
                                </button>
                            ))}
                        </div>
                    </div>
                    <Suspense fallback={<div className="chart-loading" />}>
                        <MetricChart
                            incident={incident}
                            metric={metric}
                            hotDeployIds={hotDeployIds}
                            onOpenEvidence={setOpenEvidence}
                            range={range}
                        />
                    </Suspense>
                </section>
            )}

            <div className="findings">
                <Hypotheses incident={incident} onOpenEvidence={setOpenEvidence} />
                <div className="stack">
                    <Actions incident={incident} />
                    <Owners incident={incident} />
                    <RuledOut incident={incident} onOpenEvidence={setOpenEvidence} />
                    <PastIncidents incident={incident} />
                </div>
            </div>

            <EvidenceList incident={incident} citedIds={citedIds} onOpen={setOpenEvidence} />
            <Trace incident={incident} open={traceOpen} onToggle={onToggleTrace} />

            {openEvidence ? (
                <Suspense fallback={null}>
                    <EvidenceDrawer
                        incident={incident}
                        evidenceId={openEvidence}
                        onClose={() => setOpenEvidence(undefined)}
                        onOpen={setOpenEvidence}
                    />
                </Suspense>
            ) : null}
        </div>
    );
}
