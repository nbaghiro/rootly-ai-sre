import { X } from "lucide-react";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import type { ScenarioSummary, Severity, WorldServiceSummary } from "../../shared/types";
import { api } from "../api";
import { CopyButton, Kbd } from "./common";

type Tab = "scenario" | "custom" | "webhook";

export function CreateAlert({
    onClose,
    onCreated,
}: {
    onClose: () => void;
    onCreated: (incidentId: string) => void;
}) {
    const [tab, setTab] = useState<Tab>("scenario");
    const [scenarios, setScenarios] = useState<ScenarioSummary[]>([]);
    const [error, setError] = useState<string>();
    const [busy, setBusy] = useState(false);

    useEffect(() => {
        api.scenarios()
            .then(setScenarios)
            .catch((e: unknown) => setError(e instanceof Error ? e.message : "Failed to load"));
    }, []);

    const fire = (scenarioId: string) => {
        setBusy(true);
        api.fireScenario(scenarioId)
            .then((incident) => onCreated(incident.id))
            .catch((e: unknown) => setError(e instanceof Error ? e.message : "Failed"))
            .finally(() => setBusy(false));
    };

    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.key === "Escape") onClose();
            const target = event.target as HTMLElement;
            if (tab !== "scenario" || busy || ["INPUT", "SELECT"].includes(target.tagName)) return;
            const index = Number(event.key) - 1;
            const scenario = scenarios[index];
            if (scenario) fire(scenario.id);
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    });

    return (
        <>
            <div className="dialog-scrim" onClick={onClose} />
            <div className="dialog" role="dialog" aria-label="Create alert">
                <div className="dialog-head">
                    <h2>Create alert</h2>
                    <div className="tabs" role="tablist">
                        {(["scenario", "custom", "webhook"] as Tab[]).map((t) => (
                            <button
                                key={t}
                                role="tab"
                                className="tab"
                                aria-selected={tab === t}
                                onClick={() => setTab(t)}
                            >
                                {t === "scenario"
                                    ? "Scenario"
                                    : t === "custom"
                                      ? "Custom"
                                      : "Webhook"}
                            </button>
                        ))}
                    </div>
                    <span style={{ flex: 1 }} />
                    <button className="btn icon ghost" onClick={onClose} aria-label="Close">
                        <X size={15} />
                    </button>
                </div>
                <div className="dialog-body">
                    {error ? <div className="error-banner">{error}</div> : null}
                    {tab === "scenario" ? (
                        <div className="scenario-list">
                            <p className="muted" style={{ margin: "0 0 4px" }}>
                                Each scenario fires its alert now, with mock GitHub and
                                observability data for a fictional retailer, Halyard.
                            </p>
                            {scenarios.map((s, i) => (
                                <button
                                    key={s.id}
                                    className="scenario"
                                    disabled={busy}
                                    onClick={() => fire(s.id)}
                                >
                                    <span className={`dot ${s.severity}`} />
                                    <span className="scenario-name">{s.name}</span>
                                    <Kbd>{i + 1}</Kbd>
                                    <span className="scenario-blurb">{s.blurb}</span>
                                    <span className="scenario-alert">{s.alertTitle}</span>
                                </button>
                            ))}
                        </div>
                    ) : null}
                    {tab === "custom" ? (
                        <CustomForm
                            scenarios={scenarios}
                            onCreated={onCreated}
                            onError={setError}
                        />
                    ) : null}
                    {tab === "webhook" ? <WebhookHelp /> : null}
                </div>
            </div>
        </>
    );
}

function CustomForm({
    scenarios,
    onCreated,
    onError,
}: {
    scenarios: ScenarioSummary[];
    onCreated: (id: string) => void;
    onError: (message: string) => void;
}) {
    const [worldId, setWorldId] = useState("");
    const [services, setServices] = useState<WorldServiceSummary[]>([]);
    const [service, setService] = useState("");
    const [metric, setMetric] = useState("");
    const [severity, setSeverity] = useState<Severity>("high");
    const [title, setTitle] = useState("");
    const [busy, setBusy] = useState(false);
    const world = worldId || scenarios[0]?.id || "";

    useEffect(() => {
        if (!world) return;
        api.services(world)
            .then((list) => {
                setServices(list);
                setService(list[0]?.name ?? "");
                setMetric(list[0]?.metrics[0]?.key ?? "");
            })
            .catch(() => setServices([]));
    }, [world]);

    const metrics = useMemo(
        () => services.find((s) => s.name === service)?.metrics ?? [],
        [services, service],
    );
    const metricLabel = metrics.find((m) => m.key === metric)?.label ?? metric;
    const placeholder = service ? `${service} ${metricLabel.toLowerCase()} above threshold` : "";

    const submit = (event: FormEvent) => {
        event.preventDefault();
        setBusy(true);
        api.fireCustom({ worldId: world, service, metric, severity, title: title || placeholder })
            .then((incident) => onCreated(incident.id))
            .catch((e: unknown) => onError(e instanceof Error ? e.message : "Failed"))
            .finally(() => setBusy(false));
    };

    return (
        <form className="form" onSubmit={submit}>
            <p className="form-hint" style={{ margin: 0 }}>
                Alert on any service in a scenario&apos;s data. Try a healthy service to see the
                investigator say it found nothing.
            </p>
            <div className="field wide">
                <label htmlFor="world">Data snapshot</label>
                <select id="world" value={world} onChange={(e) => setWorldId(e.target.value)}>
                    {scenarios.map((s) => (
                        <option key={s.id} value={s.id}>
                            {s.name}
                        </option>
                    ))}
                </select>
            </div>
            <div className="field">
                <label htmlFor="service">Service</label>
                <select
                    id="service"
                    value={service}
                    onChange={(e) => {
                        setService(e.target.value);
                        const next = services.find((s) => s.name === e.target.value);
                        setMetric(next?.metrics[0]?.key ?? "");
                    }}
                >
                    {services.map((s) => (
                        <option key={s.name}>{s.name}</option>
                    ))}
                </select>
            </div>
            <div className="field">
                <label htmlFor="metric">Metric</label>
                <select id="metric" value={metric} onChange={(e) => setMetric(e.target.value)}>
                    {metrics.map((m) => (
                        <option key={m.key} value={m.key}>
                            {m.label}
                        </option>
                    ))}
                </select>
            </div>
            <div className="field">
                <label htmlFor="severity">Severity</label>
                <select
                    id="severity"
                    value={severity}
                    onChange={(e) => setSeverity(e.target.value as Severity)}
                >
                    {["critical", "high", "warning", "info"].map((s) => (
                        <option key={s}>{s}</option>
                    ))}
                </select>
            </div>
            <div className="field">
                <label htmlFor="title">Title</label>
                <input
                    id="title"
                    value={title}
                    placeholder={placeholder}
                    onChange={(e) => setTitle(e.target.value)}
                />
            </div>
            <div className="form-actions">
                <button
                    className="btn primary"
                    type="submit"
                    disabled={busy || !service || !metric}
                >
                    Fire alert
                </button>
            </div>
        </form>
    );
}

const ALERTMANAGER = `curl -X POST http://localhost:8141/api/webhooks/alert \\
  -H 'content-type: application/json' \\
  -d '{
    "version": "4",
    "status": "firing",
    "alerts": [{
      "status": "firing",
      "labels": { "alertname": "HighErrorRate", "service": "payments-svc", "severity": "critical" },
      "annotations": { "summary": "payments-svc 5xx error rate above 2%" }
    }]
  }'`;

const GENERIC = `curl -X POST 'http://localhost:8141/api/webhooks/alert?scenario=memory-leak' \\
  -H 'content-type: application/json' \\
  -d '{ "title": "inventory-svc memory above 90%", "service": "inventory-svc", "severity": "high" }'`;

function WebhookHelp() {
    return (
        <div style={{ display: "grid", gap: 12 }}>
            <p className="muted" style={{ margin: 0 }}>
                The endpoint accepts an Alertmanager payload or a small generic JSON body. The
                investigator picks the scenario data whose service and signal match, or the one
                named in <code>?scenario=</code>.
            </p>
            <div>
                <div className="field" style={{ marginBottom: 6 }}>
                    <label>Alertmanager</label>
                </div>
                <pre className="codeblock">
                    <CopyButton text={ALERTMANAGER} />
                    {ALERTMANAGER}
                </pre>
            </div>
            <div>
                <div className="field" style={{ marginBottom: 6 }}>
                    <label>Generic JSON</label>
                </div>
                <pre className="codeblock">
                    <CopyButton text={GENERIC} />
                    {GENERIC}
                </pre>
            </div>
        </div>
    );
}
