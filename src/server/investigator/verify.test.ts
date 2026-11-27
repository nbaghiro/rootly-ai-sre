import { describe, expect, it } from "vitest";
import type { Evidence } from "../../shared/types";
import type { DraftHypothesis } from "./draft";
import { verifyHypotheses } from "./verify";

const MINUTE = 60_000;
const onsetAt = 100 * MINUTE;

const metric: Evidence = {
    id: "metric:checkout-api.http_5xx_rate",
    kind: "metric",
    title: "5xx",
    service: "checkout-api",
    at: new Date(onsetAt).toISOString(),
    score: 1,
    factors: [],
    metric: "checkout-api.http_5xx_rate",
    onset: {
        detected: true,
        method: "level_shift",
        baseline: 0,
        peak: 8,
        changeRatio: 80,
        zScore: 40,
    },
};

const deploy = (id: string, minute: number): Evidence => ({
    id,
    kind: "deploy",
    title: id,
    service: "checkout-api",
    at: new Date(minute * MINUTE).toISOString(),
    score: 0.9,
    factors: [],
    prIds: [],
    deploy: {
        id,
        service: "checkout-api",
        repo: "halyard/checkout-api",
        environment: "production",
        kind: "code",
        sha: "abc",
        version: "v1",
        startedAt: new Date(minute * MINUTE).toISOString(),
        finishedAt: new Date(minute * MINUTE).toISOString(),
        triggeredBy: "@a",
        prNumbers: [],
    },
});

const draft = (overrides: Partial<DraftHypothesis>): DraftHypothesis => ({
    title: "A cause",
    kind: "code_change",
    summary: "",
    reasoning: "",
    confidence: 0.8,
    evidenceIds: [],
    disproveBy: "",
    ...overrides,
});

const evidence = [metric, deploy("deploy:d-1", 98), deploy("deploy:d-late", 130)];

describe("verifyHypotheses", () => {
    it("keeps valid citations and drops ones that do not exist", () => {
        const [h] = verifyHypotheses(
            [draft({ evidenceIds: ["deploy:d-1", "pr:made-up#1", metric.id] })],
            { evidence, onsetAt },
        );
        expect(h?.evidenceIds).toEqual(["deploy:d-1", metric.id]);
        expect(h?.verification.status).toBe("verified");
        expect(h?.verification.notes.join(" ")).toContain("pr:made-up#1");
    });

    it("marks a hypothesis with no valid citations unsupported and ranks it last", () => {
        const result = verifyHypotheses(
            [
                draft({ title: "Invented", confidence: 0.95, evidenceIds: ["deploy:nope"] }),
                draft({ title: "Grounded", confidence: 0.6, evidenceIds: ["deploy:d-1"] }),
            ],
            { evidence, onsetAt },
        );
        expect(result.map((h) => h.title)).toEqual(["Grounded", "Invented"]);
        expect(result[1]?.verification.status).toBe("unsupported");
        expect(result[1]?.confidence).toBeLessThanOrEqual(0.1);
    });

    it("weakens a change hypothesis that cites no change", () => {
        const [h] = verifyHypotheses([draft({ evidenceIds: [metric.id] })], { evidence, onsetAt });
        expect(h?.verification.status).toBe("weak");
        expect(h?.confidence).toBeLessThan(0.8);
    });

    it("weakens a change hypothesis whose only change landed after the onset", () => {
        const [h] = verifyHypotheses([draft({ evidenceIds: ["deploy:d-late", metric.id] })], {
            evidence,
            onsetAt,
        });
        expect(h?.verification.status).toBe("weak");
        expect(h?.verification.notes.join(" ")).toContain("after the onset");
    });

    it("caps any cause when the alerting metric shows no onset", () => {
        const [h] = verifyHypotheses([draft({ evidenceIds: ["deploy:d-1", metric.id] })], {
            evidence,
            onsetAt,
            onsetDetected: false,
        });
        expect(h?.verification.status).toBe("weak");
        expect(h?.confidence).toBeLessThanOrEqual(0.3);
    });

    it("accepts a flag change seen only in logs as a config change", () => {
        const log = {
            id: "log:svc:abc",
            kind: "log_cluster" as const,
            title: "flag x",
            service: "svc",
            at: new Date(onsetAt - 60_000).toISOString(),
            score: 0.7,
            factors: [],
            cluster: {
                template: "flag reporting.stock_backfill enabled by <id>",
                service: "svc",
                level: "info" as const,
                total: 2,
                before: 0,
                after: 2,
                firstSeen: new Date(onsetAt - 60_000).toISOString(),
                lastSeen: new Date(onsetAt).toISOString(),
                isNew: true,
                spikeRatio: 1,
                samples: [],
                frames: [],
                histogram: [],
                window: { start: "", end: "", split: "" },
            },
        };
        const [h] = verifyHypotheses([draft({ kind: "config_change", evidenceIds: [log.id] })], {
            evidence: [...evidence, log],
            onsetAt,
            flagKeys: ["reporting.stock_backfill"],
        });
        expect(h?.verification.status).toBe("verified");
    });

    it("keeps stable ids so actions can refer to hypotheses after re-ranking", () => {
        const result = verifyHypotheses(
            [
                draft({ title: "First", evidenceIds: ["nope"] }),
                draft({ title: "Second", evidenceIds: ["deploy:d-1"] }),
            ],
            { evidence, onsetAt },
        );
        expect(result.find((h) => h.title === "Second")?.id).toBe("h2");
        expect(result.find((h) => h.title === "Second")?.rank).toBe(1);
    });
});
