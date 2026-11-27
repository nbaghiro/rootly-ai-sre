import type {
    Alert,
    Evidence,
    Findings,
    Hypothesis,
    InvestigationMode,
    Owner,
    SuggestedAction,
} from "../../shared/types";
import type { ServiceCatalog } from "../sources";
import { renderCommand, riskOf } from "./actions";
import { ownersFor } from "./codeowners";
import type { Draft } from "./draft";
import type { Gathered } from "./gather";
import { frameFiles } from "./logClusters";
import { verifyHypotheses } from "./verify";

export interface Finalized {
    findings: Findings;
    notes: string[];
    citations: { total: number; valid: number };
}

/** Turns a draft from either reasoner into verified findings with rendered commands. */
export function finalize(input: {
    draft: Draft;
    alert: Alert;
    gathered: Gathered;
    catalog: ServiceCatalog;
    source: InvestigationMode;
    preliminary: boolean;
}): Finalized {
    const { draft, alert, gathered, catalog } = input;
    const byId = new Map(gathered.evidence.map((e) => [e.id, e]));
    const hypotheses = verifyHypotheses(draft.hypotheses, {
        evidence: gathered.evidence,
        onsetAt: gathered.onsetAt,
        onsetDetected: gathered.onsetDetected,
        flagKeys: catalog.flags().map((f) => f.key),
    });
    const notes = hypotheses.flatMap((h) =>
        h.verification.notes.map((n) => `${h.id} "${h.title.slice(0, 50)}": ${n}`),
    );

    const actions: SuggestedAction[] = [];
    draft.actions.forEach((action, i) => {
        const hypothesisId = `h${Math.round(action.hypothesisIndex)}`;
        const hypothesis = hypotheses.find((h) => h.id === hypothesisId);
        if (!hypothesis) {
            notes.push(
                `Dropped action "${action.title}": no hypothesis #${action.hypothesisIndex}`,
            );
            return;
        }
        if (hypothesis.verification.status === "unsupported") {
            notes.push(`Dropped action "${action.title}": its hypothesis is unsupported`);
            return;
        }
        const target = action.targetEvidenceId ? byId.get(action.targetEvidenceId) : undefined;
        if (action.targetEvidenceId && !target) {
            notes.push(`Action "${action.title}" cited unknown ${action.targetEvidenceId}`);
        }
        const rendered = renderCommand(action.kind, target, {
            alertService: alert.service,
            flags: catalog.flags(),
            evidence: gathered.evidence,
        });
        if (!rendered.ok) {
            notes.push(`Dropped action "${action.title}": ${rendered.reason}`);
            return;
        }
        actions.push({
            id: `a${i + 1}`,
            hypothesisId,
            kind: action.kind,
            title: action.title,
            rationale: action.rationale,
            command: rendered.command,
            link: rendered.link,
            risk: riskOf(action.kind, action.risk),
        });
    });
    const rankOf = (id: string) => hypotheses.find((h) => h.id === id)?.rank ?? 99;
    actions.sort((a, b) => rankOf(a.hypothesisId) - rankOf(b.hypothesisId));

    const ruledOut: Findings["ruledOut"] = draft.ruledOut
        .filter((r) => byId.has(r.evidenceId))
        .map((r) => ({
            evidenceId: r.evidenceId,
            label: (byId.get(r.evidenceId) as Evidence).title,
            reason: r.reason,
        }));
    for (const target of gathered.healthyDependencies) {
        ruledOut.push({
            label: `${target} (dependency)`,
            reason: `Calls from ${alert.service} to ${target} show no change in latency or errors.`,
        });
    }

    return {
        findings: {
            source: input.source,
            preliminary: input.preliminary,
            headline: draft.headline,
            hypotheses,
            actions,
            owners: resolveOwners(alert, hypotheses[0], gathered, catalog),
            ruledOut,
            similarIncidents: gathered.similarIncidents,
        },
        notes,
        citations: {
            total: draft.hypotheses.reduce((n, h) => n + new Set(h.evidenceIds).size, 0),
            valid: hypotheses.reduce((n, h) => n + h.evidenceIds.length, 0),
        },
    };
}

function resolveOwners(
    alert: Alert,
    top: Hypothesis | undefined,
    g: Gathered,
    catalog: ServiceCatalog,
): Owner[] {
    const owners = new Map<string, Owner>();
    const teams = catalog.teams();
    const onCallHandles = new Set(teams.map((t) => t.onCall));
    const add = (handle: string, reason: string) => {
        const team = teams.find((t) => t.handle === handle || t.members.includes(handle));
        const resolved = team && team.handle === handle ? team.onCall : handle;
        const existing = owners.get(resolved);
        if (existing) {
            if (!existing.reason.includes(reason)) existing.reason += `; ${reason}`;
            return;
        }
        owners.set(resolved, {
            handle: resolved,
            team: team?.name ?? "",
            reason:
                team && team.handle === handle ? `${reason} (on call for ${team.handle})` : reason,
            onCall: onCallHandles.has(resolved),
        });
    };

    const byId = new Map(g.evidence.map((e) => [e.id, e]));
    const cited = (top?.evidenceIds ?? []).map((id) => byId.get(id)).filter(Boolean) as Evidence[];
    for (const e of cited) {
        if (e.kind !== "pull_request") continue;
        add(e.pr.author, `Authored #${e.pr.number}`);
        const rules = g.codeowners.get(e.pr.repo) ?? [];
        const paths = e.matchedFiles.length ? e.matchedFiles : e.pr.files.map((f) => f.path);
        for (const handle of new Set(paths.flatMap((p) => ownersFor(rules, p)))) {
            add(handle, `Owns ${paths[0]}`);
        }
    }
    for (const e of cited) {
        if (e.service === alert.service || e.kind === "pull_request") continue;
        const def = catalog.service(e.service);
        const team = teams.find((t) => t.name.toLowerCase() === def?.team);
        if (team) add(team.handle, `Owns ${e.service}, cited in the top hypothesis`);
    }
    const service = catalog.service(alert.service);
    if (service) {
        const rules = g.codeowners.get(service.repo) ?? [];
        const frames = frameFiles(
            cited.flatMap((e) => (e.kind === "log_cluster" ? e.cluster.frames : [])),
        );
        for (const file of frames.slice(0, 2)) {
            const specific = ownersFor(rules, file).filter((h) => !h.startsWith("@halyard/"));
            for (const handle of specific) add(handle, `Owns ${file}`);
        }
        const team = teams.find((t) => t.name.toLowerCase() === service.team);
        if (team) add(team.handle, `Owns ${alert.service}`);
    }
    return [...owners.values()].sort((a, b) => Number(b.onCall) - Number(a.onCall));
}
