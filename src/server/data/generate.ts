import type { LogLine, MetricPoint, MetricSeries } from "../../shared/types";
import type { Clock, MetricDef } from "./world";

export type Rng = () => number;

export function rng(seed: string): Rng {
    let h = 1779033703 ^ seed.length;
    for (let i = 0; i < seed.length; i++) {
        h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
        h = (h << 13) | (h >>> 19);
    }
    let a = h >>> 0;
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

export function pick<T>(r: Rng, items: readonly T[]): T {
    return items[Math.floor(r() * items.length)] as T;
}

export function hex(r: Rng, length: number): string {
    let out = "";
    for (let i = 0; i < length; i++) out += Math.floor(r() * 16).toString(16);
    return out;
}

function gaussian(r: Rng): number {
    const u = Math.max(r(), 1e-9);
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * r());
}

export type Effect =
    /** Shift the level by `delta`, reaching it linearly over `rampMin` minutes. */
    | { kind: "shift"; at: number; delta: number; rampMin?: number; until?: number }
    /** Multiply the level by `factor`, reaching it over `rampMin` minutes. */
    | { kind: "scale"; at: number; factor: number; rampMin?: number; until?: number }
    /** Grow by `perHour` until `limit`, then drop back to the base (a restart). */
    | { kind: "leak"; at: number; perHour: number; limit: number };

export interface SeriesSpec {
    def: MetricDef;
    service: string;
    from: number;
    to: number;
    stepMin: number;
    base: number;
    /** Standard deviation of noise as a fraction of the current level. */
    noise: number;
    /** Amplitude of a 24h cycle as a fraction of base. */
    daily?: number;
    effects?: Effect[];
    floor?: number;
    ceil?: number;
    decimals?: number;
}

function progress(minute: number, at: number, rampMin = 0, until?: number): number {
    if (minute < at) return 0;
    if (until !== undefined && minute >= until) return 0;
    if (rampMin <= 0) return 1;
    return Math.min(1, (minute - at) / rampMin);
}

export function buildSeries(clock: Clock, spec: SeriesSpec): MetricSeries {
    const r = rng(`${spec.def.key}:${spec.from}`);
    const points: MetricPoint[] = [];
    const decimals = spec.decimals ?? 2;
    for (let minute = spec.from; minute <= spec.to; minute += spec.stepMin) {
        let level = spec.base;
        if (spec.daily) {
            const hourOfDay = (((clock.ms(minute) / 3_600_000) % 24) + 24) % 24;
            level *= 1 + spec.daily * Math.sin(((hourOfDay - 9) / 24) * 2 * Math.PI);
        }
        for (const effect of spec.effects ?? []) {
            if (effect.kind === "shift") {
                level += effect.delta * progress(minute, effect.at, effect.rampMin, effect.until);
            } else if (effect.kind === "scale") {
                const p = progress(minute, effect.at, effect.rampMin, effect.until);
                level *= 1 + (effect.factor - 1) * p;
            } else if (minute >= effect.at) {
                const hoursToLimit = (effect.limit - spec.base) / effect.perHour;
                const elapsed = (minute - effect.at) / 60;
                level += (elapsed % hoursToLimit) * effect.perHour;
            }
        }
        let value = level + gaussian(r) * spec.noise * level;
        if (spec.floor !== undefined) value = Math.max(spec.floor, value);
        if (spec.ceil !== undefined) value = Math.min(spec.ceil, value);
        const factor = 10 ** decimals;
        points.push({ t: clock.ms(minute), v: Math.round(value * factor) / factor });
    }
    return {
        key: spec.def.key,
        service: spec.service,
        label: spec.def.label,
        unit: spec.def.unit,
        threshold: spec.def.threshold,
        points,
    };
}

export interface LogSpec {
    service: string;
    level: LogLine["level"];
    from: number;
    to: number;
    /** Average lines per minute. Can be a function of the minute for ramps. */
    perMinute: number | ((minute: number) => number);
    make: (r: Rng, minute: number) => { message: string; stack?: string[] };
}

export function buildLogs(clock: Clock, seed: string, specs: LogSpec[]): LogLine[] {
    const lines: LogLine[] = [];
    specs.forEach((spec, index) => {
        const r = rng(`${seed}:${index}:${spec.service}`);
        let carry = 0;
        for (let minute = spec.from; minute < spec.to; minute++) {
            const rate =
                typeof spec.perMinute === "function" ? spec.perMinute(minute) : spec.perMinute;
            carry += rate * (0.5 + r());
            while (carry >= 1) {
                carry -= 1;
                const offset = minute + r();
                const { message, stack } = spec.make(r, offset);
                lines.push({
                    ts: clock.at(offset),
                    service: spec.service,
                    level: spec.level,
                    message,
                    traceId: hex(r, 16),
                    stack,
                });
            }
        }
    });
    return lines.sort((a, b) => a.ts.localeCompare(b.ts));
}

export function between(r: Rng, min: number, max: number): number {
    return Math.round(min + r() * (max - min));
}
