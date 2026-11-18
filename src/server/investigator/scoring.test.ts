import { describe, expect, it } from "vitest";
import type { PullRequest } from "../../shared/types";
import { changeScore, overlapFactor, serviceFactor, temporalFactor, tokenize } from "./scoring";

const MINUTE = 60_000;

const pr = (files: string[], title = "Change"): PullRequest => ({
    repo: "halyard/checkout-api",
    number: 1,
    title,
    author: "@a",
    mergedAt: new Date(0).toISOString(),
    mergeSha: "abc",
    body: "",
    labels: [],
    files: files.map((path) => ({ path, additions: 1, deletions: 1, patch: "+const x = 1;" })),
});

describe("temporalFactor", () => {
    it("is highest for a change at the onset and decays with the gap", () => {
        const onset = 100 * MINUTE;
        const atOnset = temporalFactor(onset - MINUTE, onset, 30).value;
        const earlier = temporalFactor(onset - 60 * MINUTE, onset, 30).value;
        expect(atOnset).toBeGreaterThan(0.9);
        expect(earlier).toBeLessThan(0.2);
    });

    it("rules out a change that landed after the onset", () => {
        const onset = 100 * MINUTE;
        expect(temporalFactor(onset + 20 * MINUTE, onset, 30).value).toBeLessThan(0.05);
    });

    it("discounts timing when no onset was detected", () => {
        const onset = 100 * MINUTE;
        const value = temporalFactor(onset, onset, 30, false).value;
        expect(value).toBeLessThanOrEqual(0.3);
    });
});

describe("overlapFactor", () => {
    it("scores a pull request that touches a file in a stack trace", () => {
        const result = overlapFactor(
            pr(["src/promo/applyPromo.ts"]),
            { files: ["src/promo/applyPromo.ts"], tokens: new Set() },
            new Set(),
        );
        expect(result.factor.value).toBe(1);
        expect(result.matchedFiles).toEqual(["src/promo/applyPromo.ts"]);
    });

    it("gives partial credit for shared terms and none for generic words", () => {
        const flag = overlapFactor(
            pr(["flags/search/semantic_rerank.yaml"], "Roll semantic rerank to 100%"),
            { files: [], tokens: tokenize("semantic rerank exceeded budget") },
            new Set(),
        );
        expect(flag.factor.value).toBeGreaterThan(0.3);

        const generic = overlapFactor(
            pr(["src/ledger/client.ts"], "Retry the client on timeout"),
            { files: [], tokens: tokenize("upstream client timeout after retry") },
            new Set(),
        );
        expect(generic.factor.value).toBe(0);
    });
});

describe("changeScore", () => {
    const ctx = {
        alertService: "payments-svc",
        dependsOn: ["ledger-svc"],
        callers: ["checkout-api"],
        anomalousDependencies: new Set<string>(),
    };

    it("halves a well-timed change in a healthy dependency", () => {
        const timing = temporalFactor(0, 0, 30);
        const overlap = { name: "code_overlap" as const, value: 0, note: "" };
        const same = changeScore([timing, overlap, serviceFactor("payments-svc", ctx)]);
        const dep = changeScore([timing, overlap, serviceFactor("ledger-svc", ctx)]);
        expect(same).toBeGreaterThan(0.6);
        expect(dep).toBeLessThan(0.3);
    });
});
