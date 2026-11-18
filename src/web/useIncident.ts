import { useEffect, useState } from "react";
import { applyEvent } from "../shared/reduce";
import type { Incident, InvestigationEvent } from "../shared/types";

/** Subscribes to an incident's event stream and folds events into local state. */
export function useIncident(id: string | undefined): {
    incident: Incident | undefined;
    missing: boolean;
} {
    const [state, setState] = useState<{ id: string; incident?: Incident }>();
    const [closed, setClosed] = useState<string>();

    useEffect(() => {
        if (!id) return;
        const source = new EventSource(`/api/incidents/${id}/events`);
        const onEvent = (message: MessageEvent<string>) => {
            const event = JSON.parse(message.data) as InvestigationEvent;
            setState((current) => {
                if (event.type === "snapshot") return { id, incident: event.incident };
                if (current?.id !== id || !current.incident) return current;
                return { id, incident: applyEvent(current.incident, event) };
            });
        };
        const types: InvestigationEvent["type"][] = [
            "snapshot",
            "step",
            "window",
            "evidence",
            "reasoning",
            "findings",
            "llm",
            "mode",
            "feedback",
            "status",
        ];
        for (const type of types) source.addEventListener(type, onEvent);
        source.onerror = () => {
            if (source.readyState === EventSource.CLOSED) setClosed(id);
        };
        return () => source.close();
    }, [id]);

    return {
        incident: state && state.id === id ? state.incident : undefined,
        missing: closed === id && !(state && state.id === id),
    };
}
