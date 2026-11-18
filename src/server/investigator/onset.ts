import type { MetricPoint, OnsetResult } from "../../shared/types";

export type OnsetMode = "level" | "trend";

const NONE: OnsetResult = {
    detected: false,
    method: "none",
    baseline: 0,
    peak: 0,
    changeRatio: 1,
    zScore: 0,
};

interface Split {
    index: number;
    t: number;
    before: { mean: number; std: number };
    after: { mean: number; std: number };
}

function stats(values: number[]): { mean: number; std: number } {
    if (values.length === 0) return { mean: 0, std: 0 };
    const mean = values.reduce((a, b) => a + b, 0) / values.length;
    const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / values.length;
    return { mean, std: Math.sqrt(variance) };
}

/**
 * Finds the single split that best separates the series into two segments with different
 * means (the maximum two-sample t statistic). This is the classic at-most-one-changepoint
 * test; it is cheap, has no parameters to tune per metric, and works on any level shift.
 */
export function bestSplit(values: number[], minSegment = 5): Split | undefined {
    const n = values.length;
    if (n < minSegment * 2) return undefined;
    const sum = [0];
    const sq = [0];
    for (const v of values) {
        sum.push((sum.at(-1) as number) + v);
        sq.push((sq.at(-1) as number) + v * v);
    }
    let best: { index: number; t: number } | undefined;
    for (let k = minSegment; k <= n - minSegment; k++) {
        const n1 = k;
        const n2 = n - k;
        const m1 = (sum[k] as number) / n1;
        const m2 = ((sum[n] as number) - (sum[k] as number)) / n2;
        const v1 = (sq[k] as number) / n1 - m1 * m1;
        const v2 = ((sq[n] as number) - (sq[k] as number)) / n2 - m2 * m2;
        const pooled = Math.sqrt(Math.max((n1 * v1 + n2 * v2) / (n - 2), 1e-12));
        const t = Math.abs(m2 - m1) / (pooled * Math.sqrt(1 / n1 + 1 / n2));
        if (!best || t > best.t) best = { index: k, t };
    }
    if (!best) return undefined;
    return {
        index: best.index,
        t: best.t,
        before: stats(values.slice(0, best.index)),
        after: stats(values.slice(best.index)),
    };
}

function ratio(after: number, before: number): number {
    const eps = Math.max(Math.abs(before) * 0.01, 1e-3);
    return (Math.abs(after) + eps) / (Math.abs(before) + eps);
}

function detectLevelShift(points: MetricPoint[]): OnsetResult {
    const values = points.map((p) => p.v);
    const split = bestSplit(values);
    if (!split) return NONE;
    const { before, after } = split;
    const std = Math.max(before.std, Math.abs(before.mean) * 0.02, 1e-6);
    const zScore = (after.mean - before.mean) / std;
    const changeRatio = ratio(after.mean, before.mean);
    const detected =
        split.t > 8 && Math.abs(zScore) > 4 && (changeRatio > 1.25 || changeRatio < 0.8);
    if (!detected) return { ...NONE, baseline: before.mean, zScore, changeRatio };

    // Walk back from the split to where the series first left its baseline, so a ramp
    // reports when it started rather than its midpoint.
    const up = after.mean > before.mean;
    let index = split.index;
    while (index > 1) {
        const prev = values[index - 1] as number;
        const deviates = up
            ? prev > before.mean + 3 * std
            : prev < before.mean - 3 * std;
        if (!deviates) break;
        index--;
    }
    const tail = values.slice(index);
    return {
        detected: true,
        at: new Date((points[index] as MetricPoint).t).toISOString(),
        method: "level_shift",
        baseline: round(before.mean),
        peak: round(up ? Math.max(...tail) : Math.min(...tail)),
        changeRatio: round(changeRatio),
        zScore: round(zScore),
    };
}

/**
 * For saturation metrics the useful onset is when the series started growing, not when it
 * crossed a threshold. Converts the series to a smoothed rate of change (ignoring sharp
 * drops such as restarts) and runs the level-shift test on that rate.
 */
function detectTrendChange(points: MetricPoint[], window = 16): OnsetResult {
    if (points.length < window * 3) return NONE;
    const diffs = points.slice(1).map((p, i) => p.v - (points[i] as MetricPoint).v);
    const sorted = diffs.map((d) => Math.abs(d)).sort((a, b) => a - b);
    const mad = (sorted[Math.floor(sorted.length / 2)] as number) || 1;
    const clipped = diffs.map((d) => (d < -10 * mad ? 0 : d));
    const half = Math.floor(window / 2);
    const smooth = clipped.map((_, i) => {
        const slice = clipped.slice(Math.max(0, i - half), Math.min(clipped.length, i + half));
        return slice.reduce((a, b) => a + b, 0) / slice.length;
    });
    const split = bestSplit(smooth, window);
    if (!split) return NONE;
    const std = Math.max(split.before.std, 1e-6);
    const zScore = (split.after.mean - split.before.mean) / std;
    if (!(split.t > 8 && zScore > 4 && split.after.mean > 0)) return NONE;

    const onsetIndex = split.index + 1;
    const baselineValues = points.slice(0, onsetIndex).map((p) => p.v);
    const baseline = stats(baselineValues).mean;
    const peak = Math.max(...points.slice(onsetIndex).map((p) => p.v));
    return {
        detected: true,
        at: new Date((points[onsetIndex] as MetricPoint).t).toISOString(),
        method: "trend_change",
        baseline: round(baseline),
        peak: round(peak),
        changeRatio: round(ratio(peak, baseline)),
        zScore: round(zScore),
    };
}

export function detectOnset(points: MetricPoint[], mode: OnsetMode = "level"): OnsetResult {
    if (mode === "trend") {
        const trend = detectTrendChange(points);
        if (trend.detected) return trend;
    }
    return detectLevelShift(points);
}

function round(value: number): number {
    return Math.round(value * 100) / 100;
}
