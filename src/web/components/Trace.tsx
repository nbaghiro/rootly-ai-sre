import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import type { Incident } from "../../shared/types";
import { duration } from "../format";
import { Kbd, StepIcon } from "./common";

export function Trace({
    incident,
    open,
    onToggle,
}: {
    incident: Incident;
    open: boolean;
    onToggle: () => void;
}) {
    const [showReasoning, setShowReasoning] = useState(false);
    const total = incident.completedAt
        ? Date.parse(incident.completedAt) - Date.parse(incident.createdAt)
        : undefined;
    const usage = incident.llm;
    return (
        <div className="card">
            <button
                className="card-head"
                onClick={onToggle}
                style={{ width: "100%", border: 0, background: "none", textAlign: "left" }}
                aria-expanded={open}
            >
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                <span className="card-title">Agent trace</span>
                <span className="card-sub">
                    {incident.steps.filter((s) => s.status === "done").length} of{" "}
                    {incident.steps.length} steps
                    {total !== undefined ? ` · ${duration(total)}` : ""}
                    {incident.timeToFirstHypothesisMs !== undefined
                        ? ` · first hypothesis in ${duration(incident.timeToFirstHypothesisMs)}`
                        : ""}
                    {usage ? ` · $${usage.costUsd.toFixed(3)}` : ""}
                </span>
                <span className="spacer" />
                <Kbd>T</Kbd>
            </button>
            {open ? (
                <>
                    {usage ? (
                        <div className="usage">
                            <div>
                                <div className="k">Model</div>
                                <div className="v">{usage.servedBy}</div>
                            </div>
                            <div>
                                <div className="k">Input tokens</div>
                                <div
                                    className="v"
                                    title={`${usage.cacheReadTokens.toLocaleString()} read from the prompt cache`}
                                >
                                    {(
                                        usage.inputTokens +
                                        usage.cacheReadTokens +
                                        usage.cacheWriteTokens
                                    ).toLocaleString()}
                                </div>
                            </div>
                            <div>
                                <div className="k">Output tokens</div>
                                <div className="v">{usage.outputTokens.toLocaleString()}</div>
                            </div>
                            <div>
                                <div className="k">Tool calls</div>
                                <div className="v">
                                    {usage.toolCalls} in {usage.turns}{" "}
                                    {usage.turns === 1 ? "turn" : "turns"}
                                </div>
                            </div>
                            <div>
                                <div className="k">Cost</div>
                                <div className="v">${usage.costUsd.toFixed(4)}</div>
                            </div>
                            <div>
                                <div className="k">Model time</div>
                                <div className="v">{duration(usage.durationMs)}</div>
                            </div>
                        </div>
                    ) : null}
                    {incident.reasoning ? (
                        <>
                            <button
                                className="btn ghost small"
                                style={{ margin: "8px 10px" }}
                                onClick={() => setShowReasoning((v) => !v)}
                            >
                                {showReasoning ? "Hide" : "Show"} model reasoning summary
                            </button>
                            {showReasoning ? (
                                <div className="reasoning-text">{incident.reasoning}</div>
                            ) : null}
                        </>
                    ) : null}
                    {incident.steps.map((step) => (
                        <div className="trace-step" key={step.id}>
                            <StepIcon status={step.status} />
                            <div className="tool-col">
                                <div>{step.label}</div>
                                {step.tool ? <div className="tool">{step.tool}</div> : null}
                            </div>
                            <div style={{ minWidth: 0 }}>
                                {step.input ? <div className="tool">{step.input}</div> : null}
                                <div>{step.summary ?? <span className="muted">waiting</span>}</div>
                                {step.detail?.length ? (
                                    <ul className="detail">
                                        {step.detail.map((line, i) => (
                                            <li key={i} title={line}>
                                                {line}
                                            </li>
                                        ))}
                                    </ul>
                                ) : null}
                            </div>
                            <div className="dur">{duration(step.durationMs)}</div>
                        </div>
                    ))}
                </>
            ) : null}
        </div>
    );
}
