import { describe, expect, it } from "vitest";
import { rng } from "../data/generate";
import { detectOnset } from "./onset";

const MINUTE = 60_000;

function series(values: number[]) {
    return values.map((v, i) => ({ t: i * MINUTE, v }));
}

function noisy(n: number, base: number, noise: number, seed = "s") {
    const r = rng(seed);
    return Array.from({ length: n }, () => base + (r() - 0.5) * 2 * noise);
}

describe("detectOnset", () => {
    it("finds a level shift and reports where the ramp started", () => {
        const values = [...noisy(150, 0.1, 0.02), 0.1, 2.5, 5.5, ...noisy(27, 7, 0.4, "after")];
        const onset = detectOnset(series(values));
        expect(onset.detected).toBe(true);
        expect(onset.method).toBe("level_shift");
        expect(Date.parse(onset.at as string) / MINUTE).toBeGreaterThanOrEqual(150);
        expect(Date.parse(onset.at as string) / MINUTE).toBeLessThanOrEqual(152);
        expect(onset.changeRatio).toBeGreaterThan(20);
    });

    it("does not report an onset in steady noise", () => {
        expect(detectOnset(series(noisy(180, 300, 12))).detected).toBe(false);
    });

    it("ignores a slow drift that stays within the noise", () => {
        const values = noisy(180, 300, 12).map((v, i) => v + i * 0.1);
        expect(detectOnset(series(values)).detected).toBe(false);
    });

    it("dates a sawtooth leak from when growth started, not from the latest restart", () => {
        const flat = noisy(300, 560, 5, "flat");
        const leak = Array.from({ length: 300 }, (_, i) => 560 + (i % 120) * 12);
        const onset = detectOnset(series([...flat, ...leak]), "trend");
        expect(onset.detected).toBe(true);
        expect(onset.method).toBe("trend_change");
        const index = Date.parse(onset.at as string) / MINUTE;
        expect(Math.abs(index - 300)).toBeLessThanOrEqual(10);
    });
});
