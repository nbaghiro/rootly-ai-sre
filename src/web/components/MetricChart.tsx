import { useEffect, useMemo, useState } from "react";
import {
    CartesianGrid,
    ComposedChart,
    Line,
    ReferenceArea,
    ReferenceLine,
    ResponsiveContainer,
    Tooltip,
    XAxis,
    YAxis,
} from "recharts";
import type { DeployEvidence, Incident, MetricSeries } from "../../shared/types";
import { api } from "../api";
import { clock, compact } from "../format";

interface Props {
    incident: Incident;
    metric: string;
    hotDeployIds: Set<string>;
    height?: number;
    onOpenEvidence?: (id: string) => void;
    showLegend?: boolean;
    /** "focus" frames the onset; "full" shows the whole lookback. */
    range?: "focus" | "full";
}

const MINUTE = 60_000;

interface TooltipProps {
    active?: boolean;
    payload?: { value: number; payload: { t: number } }[];
    unit: string;
    withDay: boolean;
    deploys: DeployEvidence[];
    tolerance: number;
}

function ChartTooltip({ active, payload, unit, withDay, deploys, tolerance }: TooltipProps) {
    const point = payload?.[0];
    if (!active || !point) return null;
    const t = point.payload.t;
    const near = deploys.filter((d) => Math.abs(Date.parse(d.at) - t) <= tolerance);
    return (
        <div className="chart-tooltip">
            <div className="t">{clock(t, withDay)}</div>
            <div className="v">
                {compact(point.value)} <span className="muted">{unit}</span>
            </div>
            {near.map((d) => (
                <div key={d.id} className="deploy">
                    {d.deploy.kind === "config" ? "Config" : "Deploy"} {d.deploy.version} ·{" "}
                    {d.service}
                </div>
            ))}
        </div>
    );
}

const seriesCache = new Map<string, MetricSeries>();

export function MetricChart({
    incident,
    metric,
    hotDeployIds,
    height = 260,
    onOpenEvidence,
    showLegend = true,
    range = "focus",
}: Props) {
    const cacheKey = `${incident.id}:${metric}:${incident.window?.start ?? ""}`;
    const [loaded, setLoaded] = useState<{ key: string; series?: MetricSeries; error?: string }>();
    const series =
        seriesCache.get(cacheKey) ?? (loaded?.key === cacheKey ? loaded.series : undefined);
    const error = loaded?.key === cacheKey ? loaded.error : undefined;

    useEffect(() => {
        if (seriesCache.has(cacheKey) || !incident.window) return;
        let cancelled = false;
        api.series(incident.id, [metric])
            .then(([result]) => {
                if (cancelled) return;
                if (result) seriesCache.set(cacheKey, result);
                setLoaded({
                    key: cacheKey,
                    series: result,
                    error: result ? undefined : "No data for this metric",
                });
            })
            .catch((e: unknown) => {
                if (!cancelled) {
                    setLoaded({
                        key: cacheKey,
                        error: e instanceof Error ? e.message : "Failed to load",
                    });
                }
            });
        return () => {
            cancelled = true;
        };
    }, [cacheKey, incident.id, incident.window, metric]);

    const fullStart = incident.window ? Date.parse(incident.window.start) : 0;
    const end = Date.parse(incident.alert.firedAt);
    const onset =
        incident.window?.onset && incident.window.onsetDetected
            ? Date.parse(incident.window.onset)
            : undefined;
    const start = useMemo(() => {
        if (range === "full" || onset === undefined) return fullStart;
        let focus = onset - Math.max(3 * (end - onset), 40 * MINUTE);
        for (const e of incident.evidence) {
            if (e.kind === "deploy" && hotDeployIds.has(e.id)) {
                focus = Math.min(focus, Date.parse(e.at) - 10 * MINUTE);
            }
        }
        return Math.max(fullStart, focus);
    }, [range, onset, end, fullStart, incident.evidence, hotDeployIds]);
    const withDay = end - start > 36 * 3_600_000;
    const deploys = useMemo(
        () =>
            incident.evidence.filter(
                (e): e is DeployEvidence =>
                    e.kind === "deploy" && Date.parse(e.at) >= start && Date.parse(e.at) <= end,
            ),
        [incident.evidence, start, end],
    );

    if (!incident.window) {
        return (
            <div style={{ height, padding: 16 }}>
                <div className="skeleton" style={{ width: "40%" }} />
                <div className="skeleton" style={{ width: "70%" }} />
            </div>
        );
    }
    if (error) {
        return (
            <div className="empty" style={{ minHeight: height }}>
                {error}
            </div>
        );
    }
    if (!series) {
        return <div style={{ height }} className="skeleton" />;
    }

    const threshold = metric === incident.alert.metric ? series.threshold : undefined;
    const tickFormat = (t: number) => clock(t, withDay);

    return (
        <>
            <div className="chart-wrap" style={{ height }}>
                <ResponsiveContainer width="100%" height="100%">
                    <ComposedChart
                        data={series.points.filter((p) => p.t >= start)}
                        margin={{ top: 18, right: 56, left: 0, bottom: 0 }}
                    >
                        <CartesianGrid vertical={false} stroke="var(--border)" />
                        <XAxis
                            dataKey="t"
                            type="number"
                            scale="time"
                            domain={[start, end]}
                            tickFormatter={tickFormat}
                            tick={{ fill: "var(--text-3)", fontSize: 11 }}
                            tickLine={false}
                            axisLine={{ stroke: "var(--border)" }}
                            minTickGap={48}
                        />
                        <YAxis
                            width={54}
                            tickFormatter={compact}
                            tick={{ fill: "var(--text-3)", fontSize: 11 }}
                            tickLine={false}
                            axisLine={false}
                            domain={[0, "auto"]}
                        />
                        {onset !== undefined ? (
                            <ReferenceArea
                                x1={onset}
                                x2={end}
                                fill="var(--onset)"
                                fillOpacity={1}
                                stroke="none"
                                ifOverflow="hidden"
                            />
                        ) : null}
                        {onset !== undefined ? (
                            <ReferenceLine
                                x={onset}
                                stroke="var(--marker-hot)"
                                strokeOpacity={0.5}
                                label={{
                                    value: "onset",
                                    position: "insideBottomRight",
                                    fill: "var(--text-3)",
                                    fontSize: 10.5,
                                }}
                            />
                        ) : null}
                        {threshold !== undefined ? (
                            <ReferenceLine
                                y={threshold}
                                stroke="var(--text-3)"
                                strokeDasharray="2 4"
                                ifOverflow="extendDomain"
                                label={{
                                    value: `threshold ${compact(threshold)}`,
                                    position: "insideBottomLeft",
                                    fill: "var(--text-3)",
                                    fontSize: 10.5,
                                }}
                            />
                        ) : null}
                        {deploys.map((d) => {
                            const hot = hotDeployIds.has(d.id);
                            return (
                                <ReferenceLine
                                    key={d.id}
                                    x={Date.parse(d.at)}
                                    stroke={hot ? "var(--marker-hot)" : "var(--marker)"}
                                    strokeWidth={hot ? 2 : 1}
                                    strokeDasharray="4 3"
                                    label={
                                        hot
                                            ? {
                                                  value: d.deploy.version,
                                                  position: "insideTopLeft",
                                                  fill: "var(--marker-hot)",
                                                  fontSize: 10.5,
                                                  fontWeight: 600,
                                              }
                                            : undefined
                                    }
                                />
                            );
                        })}
                        <Line
                            dataKey="v"
                            stroke="var(--series)"
                            strokeWidth={2}
                            dot={false}
                            activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }}
                            isAnimationActive={false}
                        />
                        <Tooltip
                            cursor={{ stroke: "var(--border-strong)" }}
                            content={
                                <ChartTooltip
                                    unit={series.unit}
                                    withDay={withDay}
                                    deploys={deploys}
                                    tolerance={(end - start) / 80}
                                />
                            }
                        />
                    </ComposedChart>
                </ResponsiveContainer>
            </div>
            {showLegend ? (
                <div className="chart-legend">
                    <span>
                        <i className="swatch-line" /> {series.label} ({series.unit})
                    </span>
                    {onset !== undefined ? (
                        <span>
                            <i className="swatch-area" /> since onset
                        </span>
                    ) : null}
                    <span>
                        <i className="swatch-dash hot" /> implicated change
                    </span>
                    <span>
                        <i className="swatch-dash" /> other deploys
                    </span>
                    {deploys.length > 0 && onOpenEvidence ? (
                        <span style={{ flexWrap: "wrap", gap: 4 }}>
                            {deploys.map((d) => (
                                <button
                                    key={d.id}
                                    className="btn small ghost"
                                    onClick={() => onOpenEvidence(d.id)}
                                    style={{
                                        color: hotDeployIds.has(d.id)
                                            ? "var(--marker-hot)"
                                            : undefined,
                                    }}
                                >
                                    {d.deploy.version} · {d.service}
                                </button>
                            ))}
                        </span>
                    ) : null}
                </div>
            ) : null}
        </>
    );
}
