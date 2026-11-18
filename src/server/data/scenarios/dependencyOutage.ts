import { backgroundLogs, catalogue } from "../common";
import { between, buildLogs } from "../generate";
import { serviceMetrics } from "../org";
import type { ScenarioDef } from "../world";

const ONSET = -8;

export const dependencyOutage: ScenarioDef = (clock) => {
    const window = { from: -180, to: 0, stepMin: 1 };
    return {
        id: "dependency-outage",
        name: "Card processor degrades",
        blurb: "payments-svc errors climb because Paybridge is slow and returning 503s. Two nearby deploys are unrelated.",
        alert: {
            title: "payments-svc 5xx error rate above 2%",
            service: "payments-svc",
            severity: "critical",
            signal: "errors",
            metric: "payments-svc.http_5xx_rate",
            description: "http_5xx_rate > 2% for 5m on POST /internal/charges",
            labels: { env: "production", region: "us-east-1", route: "/internal/charges" },
        },
        ...catalogue(),
        pullRequests: [
            {
                repo: "halyard/payments",
                number: 2291,
                title: "Upgrade pino to 9.5 and add request id to log context",
                author: "@tnakamura",
                mergedAt: clock.at(-70),
                mergeSha: "b04e7a2c9f1d35e8a6b2c0f4d9e7a1b3c5f8d206",
                labels: ["dependencies", "observability"],
                body: "Routine upgrade. Adds requestId to the base logger so we can join logs with traces.",
                files: [
                    {
                        path: "package.json",
                        additions: 1,
                        deletions: 1,
                        patch: `@@ -31,7 +31,7 @@
-    "pino": "8.19.0",
+    "pino": "9.5.0",`,
                    },
                    {
                        path: "src/logging/logger.ts",
                        additions: 5,
                        deletions: 2,
                        patch: `@@ -1,9 +1,12 @@
 import pino from "pino";
-export const logger = pino({ level: process.env.LOG_LEVEL ?? "info" });
+export const logger = pino({
+    level: process.env.LOG_LEVEL ?? "info",
+    mixin: () => ({ requestId: currentRequestId() }),
+});`,
                    },
                ],
            },
            {
                repo: "halyard/payments",
                number: 2288,
                title: "Add jitter to ledger client retries",
                author: "@kim-j",
                mergedAt: clock.at(-82),
                mergeSha: "61d9f3b0a7e24c58b1f6a3d0c9e2b7f4a8d5c130",
                labels: ["reliability"],
                body: "Retries to ledger-svc now back off with full jitter instead of a fixed 100ms.",
                files: [
                    {
                        path: "src/ledger/client.ts",
                        additions: 4,
                        deletions: 1,
                        patch: `@@ -40,7 +40,10 @@ export class LedgerClient {
-        await sleep(100);
+        const cap = Math.min(2000, 100 * 2 ** attempt);
+        await sleep(Math.random() * cap);`,
                    },
                ],
            },
            {
                repo: "halyard/ledger",
                number: 318,
                title: "Add index on entries(created_at)",
                author: "@dvaldez",
                mergedAt: clock.at(-25),
                mergeSha: "f3a8c1e6d0b94f27a5c3e8b1d6f0a9c2e7b4d518",
                labels: ["database"],
                body: "Speeds up the daily reconciliation query. Built concurrently, no table lock.",
                files: [
                    {
                        path: "migrations/0142_entries_created_at_idx.sql",
                        additions: 2,
                        deletions: 0,
                        patch: `@@ -0,0 +1,2 @@
+CREATE INDEX CONCURRENTLY IF NOT EXISTS entries_created_at_idx
+    ON entries (created_at);`,
                    },
                ],
            },
        ],
        deploys: [
            {
                id: "d-2207",
                service: "payments-svc",
                repo: "halyard/payments",
                environment: "production",
                kind: "code",
                sha: "b04e7a2c9f1d35e8a6b2c0f4d9e7a1b3c5f8d206",
                version: "2026.11.18-2",
                startedAt: clock.at(-49),
                finishedAt: clock.at(-46),
                triggeredBy: "@tnakamura",
                prNumbers: [2288, 2291],
            },
            {
                id: "d-0931",
                service: "ledger-svc",
                repo: "halyard/ledger",
                environment: "production",
                kind: "code",
                sha: "f3a8c1e6d0b94f27a5c3e8b1d6f0a9c2e7b4d518",
                version: "2026.11.18-1",
                startedAt: clock.at(-12),
                finishedAt: clock.at(-10),
                triggeredBy: "@dvaldez",
                prNumbers: [318],
            },
        ],
        metrics: [
            ...serviceMetrics(clock, "payments-svc", {
                ...window,
                overrides: {
                    "payments-svc.http_5xx_rate": {
                        effects: [{ kind: "shift", at: ONSET + 1, delta: 7.5, rampMin: 3 }],
                        noise: 0.15,
                    },
                    "payments-svc.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 3400, rampMin: 2 }],
                    },
                    "payments-svc.dep.paybridge.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 3600, rampMin: 2 }],
                    },
                    "payments-svc.dep.paybridge.error_rate": {
                        effects: [{ kind: "shift", at: ONSET, delta: 21, rampMin: 2 }],
                        noise: 0.1,
                    },
                },
            }),
            ...serviceMetrics(clock, "ledger-svc", window),
        ],
        logs: buildLogs(clock, "dependency-outage", [
            ...backgroundLogs("payments-svc", -180, 0),
            ...backgroundLogs("ledger-svc", -180, 0),
            {
                service: "payments-svc",
                level: "error",
                from: ONSET,
                to: 0,
                perMinute: 11,
                make: (r) => ({
                    message: `paybridge charge failed: 503 Service Unavailable on POST /v2/charges attempt=${between(r, 1, 3)}`,
                    stack: [
                        "at PaybridgeClient.charge (src/psp/paybridgeClient.ts:88:15)",
                        "at createCharge (src/charges/createCharge.ts:41:30)",
                        "at chargesRoute (src/routes/charges.ts:22:12)",
                    ],
                }),
            },
            {
                service: "payments-svc",
                level: "error",
                from: ONSET,
                to: 0,
                perMinute: 7,
                make: () => ({
                    message: "timeout after 4000ms calling paybridge POST /v2/charges",
                    stack: [
                        "at PaybridgeClient.charge (src/psp/paybridgeClient.ts:91:13)",
                        "at createCharge (src/charges/createCharge.ts:41:30)",
                    ],
                }),
            },
            {
                service: "payments-svc",
                level: "info",
                from: -46,
                to: 0,
                perMinute: 2,
                make: (r) => ({
                    message: `ledger entry written in ${between(r, 4, 30)}ms`,
                }),
            },
        ]),
        truth: {
            kind: "dependency",
            summary:
                "Paybridge, the external card processor, started timing out and returning 503s. No Halyard change lines up with the onset, so rolling back would not help.",
            culprit: ["dep:payments-svc>paybridge"],
            relevant: [
                "dep:payments-svc>paybridge",
                "metric:payments-svc.http_5xx_rate",
                { service: "payments-svc", logContains: "paybridge charge failed" },
                { service: "payments-svc", logContains: "timeout after" },
            ],
            redHerrings: [
                "deploy:d-2207",
                "pr:payments#2291",
                "pr:payments#2288",
                "deploy:d-0931",
                "pr:ledger#318",
            ],
        },
    };
};
