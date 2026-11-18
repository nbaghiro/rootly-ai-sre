import type { LogCluster, LogLine } from "../../shared/types";

const REPLACEMENTS: [RegExp, string][] = [
    [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, "<uuid>"],
    [/\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g, "<ip>"],
    [/\b[a-z]+_(?=[0-9a-z]*\d)[0-9a-z]{6,}\b/gi, "<id>"],
    [/\b[0-9a-f]{8,}\b/gi, "<hex>"],
    [/\b[A-Z]{2,}-\d+\b/g, "<code>"],
    [/\b\d+(?:\.\d+)?(?:ms|s|m|h|MB|GB|KB|%)?\b/g, "<num>"],
    [/\b(?=[a-z0-9]*\d)(?=[a-z0-9]*[a-z])[a-z0-9]{4,}\b/gi, "<id>"],
];

/** Reduces a log message to a template by masking the parts that vary per occurrence. */
export function templatize(message: string): string {
    let template = message;
    for (const [pattern, token] of REPLACEMENTS) template = template.replace(pattern, token);
    return template.replace(/\s+/g, " ").trim();
}

const FRAME = /\(?((?:[\w.-]+\/)*[\w.-]+\.(?:ts|tsx|js|go|py|java|kt|rb)):(\d+)(?::\d+)?\)?/;

/** Extracts source file paths from stack frames, skipping third-party code. */
export function frameFiles(frames: string[]): string[] {
    const files = new Set<string>();
    for (const frame of frames) {
        const match = FRAME.exec(frame);
        if (match?.[1] && !match[1].includes("node_modules")) files.add(match[1]);
    }
    return [...files];
}

export function clusterId(service: string, level: string, template: string): string {
    let hash = 0x811c9dc5;
    const input = `${service}|${level}|${template}`;
    for (let i = 0; i < input.length; i++) {
        hash ^= input.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `log:${service}:${(hash >>> 0).toString(16).padStart(8, "0").slice(0, 6)}`;
}

export interface ClusterOptions {
    /** Lines at or after this time count as "after" (usually the metric onset). */
    split: number;
    start: number;
    end: number;
    buckets?: number;
}

/**
 * Groups log lines by service, level and template, then compares each group's rate before
 * and after the split. New and spiking groups are what an engineer would look at first.
 */
export function clusterLogs(lines: LogLine[], input: ClusterOptions): LogCluster[] {
    // Onsets are detected at metric resolution, so lines a few minutes earlier usually
    // belong to the incident. Counting them as "before" would hide new patterns.
    const options = { ...input, split: Math.max(input.start, input.split - 3 * 60_000) };
    const buckets = options.buckets ?? 36;
    const span = Math.max(options.end - options.start, 1);
    const beforeMinutes = Math.max((options.split - options.start) / 60_000, 1);
    const afterMinutes = Math.max((options.end - options.split) / 60_000, 1);
    const groups = new Map<string, LogLine[]>();
    for (const line of lines) {
        const key = `${line.service}\u0000${line.level}\u0000${templatize(line.message)}`;
        const group = groups.get(key);
        if (group) group.push(line);
        else groups.set(key, [line]);
    }

    const clusters: LogCluster[] = [];
    for (const [key, group] of groups) {
        const [service, level, template] = key.split("\u0000") as [string, string, string];
        const times = group.map((l) => Date.parse(l.ts));
        const before = times.filter((t) => t < options.split).length;
        const after = group.length - before;
        const beforeRate = before / beforeMinutes;
        const afterRate = after / afterMinutes;
        const floor = 0.5 / (beforeMinutes + afterMinutes);
        const histogram = new Array<number>(buckets).fill(0);
        for (const t of times) {
            const bucket = Math.floor(((t - options.start) / span) * buckets);
            const index = Math.min(buckets - 1, Math.max(0, bucket));
            histogram[index] = (histogram[index] as number) + 1;
        }
        const frames = [...new Set(group.flatMap((l) => l.stack ?? []))].slice(0, 6);
        clusters.push({
            template,
            service,
            level: level as LogLine["level"],
            total: group.length,
            before,
            after,
            firstSeen: group[0]?.ts ?? "",
            lastSeen: group.at(-1)?.ts ?? "",
            isNew: before === 0 && after >= 3,
            spikeRatio: Math.round(((afterRate + floor) / (beforeRate + floor)) * 10) / 10,
            samples: [
                ...group.slice(-3).reverse(),
                ...(group.length > 3 ? [group[0] as LogLine] : []),
            ],
            frames,
            histogram,
            window: {
                start: new Date(options.start).toISOString(),
                end: new Date(options.end).toISOString(),
                split: new Date(options.split).toISOString(),
            },
        });
    }
    return clusters.sort((a, b) => interest(b) - interest(a));
}

const LEVEL_WEIGHT: Record<LogLine["level"], number> = { error: 3, warn: 2, info: 0.5, debug: 0 };

export function interest(cluster: LogCluster): number {
    const change = cluster.isNew ? 6 : Math.log2(Math.max(cluster.spikeRatio, 1));
    const traced = cluster.frames.length > 0 ? 1 : 0;
    return (
        LEVEL_WEIGHT[cluster.level] * (1 + change + traced) + Math.log10(cluster.total + 1) * 0.1
    );
}

/** A cluster worth surfacing: warnings or errors that are new or at least 3x more frequent. */
export function isNotable(cluster: LogCluster): boolean {
    return (
        (cluster.level === "error" || cluster.level === "warn") &&
        (cluster.isNew || cluster.spikeRatio >= 3)
    );
}
