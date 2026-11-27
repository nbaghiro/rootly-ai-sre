import type { Evidence, Hypothesis } from "../../shared/types";
import type { DraftHypothesis } from "./draft";

const CHANGE_KINDS: Evidence["kind"][] = ["deploy", "pull_request"];

export interface VerifyContext {
    evidence: Evidence[];
    onsetAt: number;
    /** False when the alerting metric shows no clear change, so there is nothing to explain. */
    onsetDetected?: boolean;
    /** Feature flag keys. A log line naming one counts as evidence of a config change. */
    flagKeys?: string[];
}

function mentionsFlag(e: Evidence, keys: string[]): boolean {
    if (e.kind !== "log_cluster") return false;
    const text = [e.cluster.template, ...e.cluster.samples.map((l) => l.message)].join("\n");
    return keys.some((key) => text.includes(key));
}

/**
 * Checks every hypothesis against the evidence set. Citations to IDs that do not exist are
 * dropped, a hypothesis with no valid citations is marked unsupported and pushed down, and
 * claims whose cited evidence cannot support their kind are marked weak.
 */
export function verifyHypotheses(drafts: DraftHypothesis[], ctx: VerifyContext): Hypothesis[] {
    const byId = new Map(ctx.evidence.map((e) => [e.id, e]));
    const verified = drafts.map((draft, index): Hypothesis => {
        const notes: string[] = [];
        const unique = [...new Set(draft.evidenceIds)];
        const valid = unique.filter((id) => byId.has(id));
        const invalid = unique.filter((id) => !byId.has(id));
        if (invalid.length > 0) notes.push(`Dropped unknown citations: ${invalid.join(", ")}`);

        let confidence = clamp(draft.confidence);
        let status: Hypothesis["verification"]["status"] = "verified";
        const cited = valid.map((id) => byId.get(id) as Evidence);

        if (valid.length === 0) {
            status = "unsupported";
            confidence = Math.min(confidence, 0.1);
            notes.push("Cites no evidence from this investigation");
        } else if (draft.kind === "code_change" || draft.kind === "config_change") {
            const changes = cited.filter((e) => CHANGE_KINDS.includes(e.kind));
            const flagLogs =
                draft.kind === "config_change"
                    ? cited.filter((e) => mentionsFlag(e, ctx.flagKeys ?? []))
                    : [];
            if (changes.length === 0 && flagLogs.length > 0) {
                if (flagLogs.every((e) => Date.parse(e.at) > ctx.onsetAt + 3 * 60_000)) {
                    status = "weak";
                    confidence *= 0.5;
                    notes.push("The flag change in the cited logs came after the onset");
                }
            } else if (changes.length === 0) {
                status = "weak";
                confidence *= 0.6;
                notes.push("Claims a change but cites no deploy or pull request");
            } else if (changes.every((e) => Date.parse(e.at) > ctx.onsetAt + 3 * 60_000)) {
                status = "weak";
                confidence *= 0.5;
                notes.push("Every cited change landed after the onset");
            }
        } else if (draft.kind === "dependency") {
            if (!cited.some((e) => e.kind === "dependency" || e.kind === "log_cluster")) {
                status = "weak";
                confidence *= 0.6;
                notes.push("Claims a dependency problem without dependency metrics or logs");
            }
        } else if (draft.kind === "capacity") {
            if (!cited.some((e) => e.kind === "metric" && e.id.endsWith(".rps"))) {
                status = "weak";
                confidence *= 0.7;
                notes.push("Claims a capacity problem without citing request rate");
            }
        }

        if (ctx.onsetDetected === false && draft.kind !== "unknown" && status !== "unsupported") {
            status = "weak";
            confidence = Math.min(confidence, 0.3);
            notes.push("The alerting metric shows no clear change in the lookback to explain");
        }

        return {
            id: `h${index + 1}`,
            rank: index + 1,
            title: draft.title,
            kind: draft.kind,
            summary: draft.summary,
            reasoning: draft.reasoning,
            confidence: Math.round(confidence * 100) / 100,
            evidenceIds: valid,
            disproveBy: draft.disproveBy,
            verification: { status, notes },
        };
    });

    const order = { verified: 0, weak: 1, unsupported: 2 };
    return verified
        .map((h, i) => ({ h, i }))
        .sort(
            (a, b) =>
                order[a.h.verification.status] - order[b.h.verification.status] ||
                b.h.confidence - a.h.confidence ||
                a.i - b.i,
        )
        .map(({ h }, i) => ({ ...h, rank: i + 1 }));
}

function clamp(value: number): number {
    if (!Number.isFinite(value)) return 0;
    return Math.max(0, Math.min(1, value));
}
