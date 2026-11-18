import type { PullRequest, ScoreFactor } from "../../shared/types";

const STOPWORDS = new Set(
    (
        "the and for with from this that into than then when what will have has not are was " +
        "but all any can its our out new use used using via per add adds added remove " +
        "true false null undefined return const let var await async function import export " +
        "type interface class extends string number boolean void promise error errors err " +
        "failed fail request requests response get post put delete patch http https internal " +
        "src lib test tests spec num uuid hex code json yaml yml md txt ts tsx js " +
        "after before took over under value values data item items info warn debug log logs " +
        "logger level ctx req res status ok id ids key keys name names client server " +
        "handler handlers route routes attempt attempts retry retries timeout unavailable " +
        "math min max sleep random cache"
    ).split(" "),
);

/** Lowercase identifier-ish tokens, split on camelCase and punctuation. */
export function tokenize(text: string, extraStop: Set<string> = new Set()): Set<string> {
    const out = new Set<string>();
    const spaced = text.replace(/([a-z])([A-Z])/g, "$1 $2");
    for (const raw of spaced.split(/[^A-Za-z0-9]+/)) {
        const token = raw.toLowerCase();
        if (token.length < 3 || /^\d+$/.test(token)) continue;
        if (STOPWORDS.has(token) || extraStop.has(token)) continue;
        out.add(token);
    }
    return out;
}

export function prTokens(pr: PullRequest, extraStop: Set<string>): Set<string> {
    const added = pr.files
        .flatMap((f) => f.patch.split("\n"))
        .filter((line) => line.startsWith("+") && !line.startsWith("+++"))
        .join("\n");
    return tokenize([pr.title, ...pr.files.map((f) => f.path), added].join("\n"), extraStop);
}

export interface Implicated {
    files: string[];
    tokens: Set<string>;
}

/** How much a pull request overlaps with code paths and terms from new or spiking errors. */
export function overlapFactor(
    pr: PullRequest,
    implicated: Implicated,
    extraStop: Set<string>,
): { factor: ScoreFactor; matchedFiles: string[]; matchedTokens: string[] } {
    const paths = pr.files.map((f) => f.path);
    const matchedFiles = paths.filter((p) => implicated.files.includes(p));
    const sameDir = paths.filter((p) =>
        implicated.files.some((f) => f.split("/").slice(0, -1).join("/") === dirname(p)),
    );
    const matchedTokens = [...prTokens(pr, extraStop)].filter((t) => implicated.tokens.has(t));

    let value = 0;
    let note = "No overlap with files or terms in new errors";
    if (matchedFiles.length > 0) {
        value = 1;
        note = `Touches ${matchedFiles.join(", ")}, which appears in error stack traces`;
    } else if (sameDir.length > 0) {
        value = 0.3;
        note = `Touches ${sameDir[0]}, next to files in error stack traces`;
    }
    if (matchedTokens.length > 0) {
        const tokenValue =
            matchedTokens.length >= 3 ? 0.7 : matchedTokens.length === 2 ? 0.45 : 0.15;
        if (tokenValue > value) {
            value = tokenValue;
            note = `Shares terms with new log patterns: ${matchedTokens.slice(0, 4).join(", ")}`;
        }
    }
    return { factor: { name: "code_overlap", value, note }, matchedFiles, matchedTokens };
}

function dirname(path: string): string {
    return path.split("/").slice(0, -1).join("/");
}

/** Decays with the gap between a change landing and the metric onset. */
export function temporalFactor(
    changeAt: number,
    onsetAt: number,
    tauMin: number,
    onsetDetected = true,
): ScoreFactor {
    const factor = rawTemporal(changeAt, onsetAt, tauMin);
    if (onsetDetected) return factor;
    return {
        ...factor,
        value: round(factor.value * 0.3),
        note: `${factor.note} (no clear onset, so timing is weak evidence)`,
    };
}

function rawTemporal(changeAt: number, onsetAt: number, tauMin: number): ScoreFactor {
    const gapMin = (onsetAt - changeAt) / 60_000;
    if (gapMin < -3) {
        return {
            name: "temporal",
            value: 0.02,
            note: `Landed ${formatGap(-gapMin)} after the onset, so it cannot have started it`,
        };
    }
    const value = Math.exp(-Math.max(0, gapMin) / tauMin);
    return {
        name: "temporal",
        value: round(value),
        note:
            Math.abs(gapMin) <= 3
                ? "Landed at the onset"
                : `Landed ${formatGap(gapMin)} before the onset`,
    };
}

export interface ServiceContext {
    alertService: string;
    dependsOn: string[];
    callers: string[];
    anomalousDependencies: Set<string>;
}

export function serviceFactor(changeService: string, ctx: ServiceContext): ScoreFactor {
    if (changeService === ctx.alertService) {
        return { name: "service", value: 1, note: `Same service as the alert` };
    }
    if (ctx.dependsOn.includes(changeService)) {
        return ctx.anomalousDependencies.has(changeService)
            ? {
                  name: "service",
                  value: 0.8,
                  note: `${ctx.alertService} depends on ${changeService}, and calls to it degraded`,
              }
            : {
                  name: "service",
                  value: 0.1,
                  note: `${ctx.alertService} depends on ${changeService}, but calls to it look healthy`,
              };
    }
    if (ctx.callers.includes(changeService)) {
        return { name: "service", value: 0.1, note: `${changeService} calls ${ctx.alertService}` };
    }
    return { name: "service", value: 0.05, note: `No dependency path to ${ctx.alertService}` };
}

export const CHANGE_WEIGHTS = { temporal: 0.45, code_overlap: 0.3, service: 0.25 };

export function changeScore(factors: ScoreFactor[]): number {
    const get = (name: ScoreFactor["name"]) => factors.find((f) => f.name === name)?.value ?? 0;
    let score =
        CHANGE_WEIGHTS.temporal * get("temporal") +
        CHANGE_WEIGHTS.code_overlap * get("code_overlap") +
        CHANGE_WEIGHTS.service * get("service");
    // A change in a service with no degraded path to the alerting service is unlikely to
    // explain it, however well it lines up in time.
    if (get("service") <= 0.1) score *= 0.5;
    return round(score);
}

export function magnitudeFactor(changeRatio: number, zScore: number): ScoreFactor {
    const ratioPart = Math.min(1, Math.abs(Math.log10(Math.max(changeRatio, 1e-3))) / 0.6);
    const zPart = Math.min(1, Math.abs(zScore) / 12);
    return {
        name: "magnitude",
        value: round(Math.max(ratioPart, zPart)),
        note: `${changeRatio >= 1 ? "Up" : "Down"} ${formatRatio(changeRatio)} from baseline (z=${round(zScore)})`,
    };
}

/** How closely a secondary anomaly lines up with the alert onset. */
export function alignmentFactor(at: number, onsetAt: number, tauMin: number): ScoreFactor {
    const gapMin = (at - onsetAt) / 60_000;
    const value = Math.exp(-Math.abs(gapMin) / tauMin);
    const note =
        Math.abs(gapMin) <= 2
            ? "Starts with the alert onset"
            : `Starts ${formatGap(Math.abs(gapMin))} ${gapMin < 0 ? "before" : "after"} the onset`;
    return { name: "temporal", value: round(value), note };
}

export function formatGap(minutes: number): string {
    if (minutes < 90) return `${Math.round(minutes)}m`;
    if (minutes < 60 * 36) return `${Math.round(minutes / 6) / 10}h`;
    return `${Math.round(minutes / 144) / 10}d`;
}

function formatRatio(ratio: number): string {
    const r = ratio >= 1 ? ratio : 1 / ratio;
    return r >= 10 ? `${Math.round(r)}x` : `${Math.round(r * 10) / 10}x`;
}

export function round(value: number): number {
    return Math.round(value * 100) / 100;
}
