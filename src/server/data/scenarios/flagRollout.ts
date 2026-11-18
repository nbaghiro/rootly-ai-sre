import { backgroundLogs, catalogue } from "../common";
import { between, buildLogs } from "../generate";
import { serviceMetrics } from "../org";
import type { ScenarioDef } from "../world";

const ONSET = -19;

export const flagRollout: ScenarioDef = (clock) => {
    const window = { from: -180, to: 0, stepMin: 1 };
    return {
        id: "flag-rollout",
        name: "Feature flag raises latency",
        blurb: "search-api p99 climbs after a flag rollout in the config repo. No code was deployed near the onset.",
        alert: {
            title: "search-api p99 latency above 930ms",
            service: "search-api",
            severity: "high",
            signal: "latency",
            metric: "search-api.latency_p99",
            description: "latency_p99 > 930ms for 10m on GET /v1/search",
            labels: { env: "production", region: "us-east-1", route: "/v1/search" },
        },
        ...catalogue(),
        pullRequests: [
            {
                repo: "halyard/flags",
                number: 311,
                title: "search: roll semantic_rerank to 100%",
                author: "@sgupta",
                mergedAt: clock.at(-27),
                mergeSha: "e5a2c9f1b7d34e08a6c1f9b2d7e3a5c4f8b01d62",
                labels: ["flags", "search"],
                body: "The 10% cohort looked good on click-through for a week. Rolling to everyone.",
                files: [
                    {
                        path: "flags/search/semantic_rerank.yaml",
                        additions: 2,
                        deletions: 2,
                        patch: `@@ -1,9 +1,9 @@
 key: search.semantic_rerank
 owner: "@halyard/discovery"
 description: Rerank search results with the embeddings model
 rules:
   - segment: internal
     rollout: 100
   - segment: everyone
-    rollout: 10
+    rollout: 100
 fallback: false`,
                    },
                ],
            },
            {
                repo: "halyard/search",
                number: 771,
                title: "Normalize diacritics in search queries",
                author: "@pmeyer",
                mergedAt: clock.at(-170),
                mergeSha: "7f2b9e0c4a61d58e3b7c0a2f9d4e6b1c8a3f5d27",
                labels: ["search", "i18n"],
                body: "Folds accented characters so 'creme' matches 'crème'.",
                files: [
                    {
                        path: "src/query/normalize.ts",
                        additions: 7,
                        deletions: 1,
                        patch: `@@ -8,4 +8,10 @@ export function normalizeQuery(raw: string): string {
-    return raw.trim().toLowerCase();
+    return raw
+        .normalize("NFD")
+        .replace(/[\\u0300-\\u036f]/g, "")
+        .trim()
+        .toLowerCase();`,
                    },
                ],
            },
            {
                repo: "halyard/checkout-api",
                number: 1477,
                title: "Add gift message field to order confirmation",
                author: "@mchen",
                mergedAt: clock.at(-52),
                mergeSha: "2c7e4a9b1f05d38e6a2c9f7b4d1e0a5c3b8f6d19",
                labels: ["checkout"],
                body: "Optional gift message, max 240 characters.",
                files: [
                    {
                        path: "src/routes/confirmation.ts",
                        additions: 11,
                        deletions: 0,
                        patch: `@@ -40,6 +40,17 @@ export function confirmationView(order: Order) {
+    const giftMessage = order.giftMessage?.slice(0, 240);`,
                    },
                ],
            },
        ],
        deploys: [
            {
                id: "d-cfg-311",
                service: "search-api",
                repo: "halyard/flags",
                environment: "production",
                kind: "config",
                sha: "e5a2c9f1b7d34e08a6c1f9b2d7e3a5c4f8b01d62",
                version: "flags@311",
                startedAt: clock.at(-21),
                finishedAt: clock.at(-20),
                triggeredBy: "@sgupta",
                prNumbers: [311],
            },
            {
                id: "d-5102",
                service: "search-api",
                repo: "halyard/search",
                environment: "production",
                kind: "code",
                sha: "7f2b9e0c4a61d58e3b7c0a2f9d4e6b1c8a3f5d27",
                version: "2026.11.18-1",
                startedAt: clock.at(-158),
                finishedAt: clock.at(-154),
                triggeredBy: "@pmeyer",
                prNumbers: [771],
            },
            {
                id: "d-4830",
                service: "checkout-api",
                repo: "halyard/checkout-api",
                environment: "production",
                kind: "code",
                sha: "2c7e4a9b1f05d38e6a2c9f7b4d1e0a5c3b8f6d19",
                version: "2026.11.18-4",
                startedAt: clock.at(-34),
                finishedAt: clock.at(-31),
                triggeredBy: "@mchen",
                prNumbers: [1477],
            },
        ],
        metrics: [
            ...serviceMetrics(clock, "search-api", {
                ...window,
                overrides: {
                    "search-api.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 1150, rampMin: 4 }],
                    },
                    "search-api.http_5xx_rate": {
                        effects: [{ kind: "shift", at: ONSET + 2, delta: 0.9, rampMin: 4 }],
                    },
                    "search-api.dep.embeddings-svc.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 1020, rampMin: 4 }],
                    },
                    "search-api.dep.embeddings-svc.error_rate": {
                        effects: [{ kind: "shift", at: ONSET + 2, delta: 1.4, rampMin: 4 }],
                    },
                },
            }),
            ...serviceMetrics(clock, "embeddings-svc", {
                ...window,
                overrides: {
                    "embeddings-svc.rps": {
                        effects: [{ kind: "scale", at: ONSET, factor: 9.5, rampMin: 3 }],
                    },
                    "embeddings-svc.cpu": {
                        effects: [{ kind: "shift", at: ONSET, delta: 40, rampMin: 3 }],
                        ceil: 99,
                    },
                    "embeddings-svc.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 760, rampMin: 4 }],
                    },
                },
            }),
            ...serviceMetrics(clock, "checkout-api", window),
        ],
        logs: buildLogs(clock, "flag-rollout", [
            ...backgroundLogs("search-api", -180, 0),
            ...backgroundLogs("embeddings-svc", -180, 0),
            {
                service: "search-api",
                level: "warn",
                from: ONSET,
                to: 0,
                perMinute: 22,
                make: (r) => ({
                    message: `semantic rerank exceeded budget: took ${between(r, 600, 1900)}ms (budget 250ms) candidates=${between(r, 40, 200)}`,
                }),
            },
            {
                service: "search-api",
                level: "error",
                from: ONSET + 2,
                to: 0,
                perMinute: 5,
                make: () => ({
                    message:
                        "upstream embeddings-svc timeout after 1500ms on POST /internal/rerank",
                    stack: [
                        "at RerankClient.score (src/rerank/client.ts:64:11)",
                        "at rerankResults (src/rerank/index.ts:29:24)",
                        "at searchHandler (src/routes/search.ts:58:20)",
                    ],
                }),
            },
            {
                service: "embeddings-svc",
                level: "warn",
                from: ONSET + 1,
                to: 0,
                perMinute: 9,
                make: (r) => ({
                    message: `request queue depth ${between(r, 70, 400)} exceeds soft limit 64`,
                }),
            },
        ]),
        truth: {
            kind: "config_change",
            summary:
                "Flag search.semantic_rerank went from 10% to 100% (flags PR #311). Every search now calls embeddings-svc for reranking, which saturates it and pushes search-api p99 up.",
            culprit: ["deploy:d-cfg-311", "pr:flags#311"],
            relevant: [
                "deploy:d-cfg-311",
                "pr:flags#311",
                "metric:search-api.latency_p99",
                "dep:search-api>embeddings-svc",
                { service: "search-api", logContains: "semantic rerank exceeded budget" },
                { service: "search-api", logContains: "upstream embeddings-svc timeout" },
            ],
            redHerrings: [
                "deploy:d-5102",
                "pr:search#771",
                "deploy:d-4830",
                "pr:checkout-api#1477",
            ],
        },
    };
};
