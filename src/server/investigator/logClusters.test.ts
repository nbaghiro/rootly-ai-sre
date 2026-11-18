import { describe, expect, it } from "vitest";
import type { LogLine } from "../../shared/types";
import { clusterLogs, frameFiles, isNotable, templatize } from "./logClusters";

const MINUTE = 60_000;

function line(minute: number, message: string, level: LogLine["level"] = "error"): LogLine {
    return { ts: new Date(minute * MINUTE).toISOString(), service: "checkout-api", level, message };
}

describe("templatize", () => {
    it("masks numbers, durations, ids and hashes but keeps the words", () => {
        expect(templatize("POST /v1/checkout/confirm 500 in 23ms")).toBe(
            "POST /v1/checkout/confirm <num> in <num>",
        );
        expect(templatize("idempotency key reused for charge ch_8f2a91c0b7d3")).toBe(
            "idempotency key reused for charge <id>",
        );
        expect(templatize("container inventory-svc-7c9f-ab12c OOMKilled")).toBe(
            "container inventory-svc-<id>-<id> OOMKilled",
        );
    });

    it("leaves identifiers without digits alone", () => {
        expect(templatize("flag search.semantic_rerank enabled")).toBe(
            "flag search.semantic_rerank enabled",
        );
    });
});

describe("clusterLogs", () => {
    const lines = [
        ...Array.from({ length: 60 }, (_, i) => line(i, `GET /v1/cart 200 in ${i}ms`, "info")),
        ...Array.from({ length: 12 }, (_, i) => line(i * 5, `slow call took ${100 + i}ms`, "warn")),
        ...Array.from({ length: 20 }, (_, i) =>
            line(50 + i / 2, "TypeError: Cannot read properties of undefined (reading 'code')"),
        ),
    ];
    const clusters = clusterLogs(lines, { start: 0, end: 60 * MINUTE, split: 50 * MINUTE });

    it("groups lines by template", () => {
        expect(clusters).toHaveLength(3);
        expect(clusters.reduce((n, c) => n + c.total, 0)).toBe(lines.length);
    });

    it("ranks a new error pattern first and marks it notable", () => {
        const [first] = clusters;
        expect(first?.template).toContain("TypeError");
        expect(first?.isNew).toBe(true);
        expect(first && isNotable(first)).toBe(true);
    });

    it("does not flag steady warnings", () => {
        const warn = clusters.find((c) => c.level === "warn");
        expect(warn?.isNew).toBe(false);
        expect(warn && isNotable(warn)).toBe(false);
    });
});

describe("frameFiles", () => {
    it("extracts first-party files from stack frames", () => {
        expect(
            frameFiles([
                "at applyPromo (src/promo/applyPromo.ts:36:52)",
                "at Layer.handle (node_modules/express/lib/router/layer.js:95:5)",
                "at confirmCheckout (src/routes/checkout.ts:77:18)",
            ]),
        ).toEqual(["src/promo/applyPromo.ts", "src/routes/checkout.ts"]);
    });
});
