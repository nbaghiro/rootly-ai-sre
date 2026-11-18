import { backgroundLogs, catalogue } from "../common";
import { between, buildLogs, hex } from "../generate";
import { serviceMetrics } from "../org";
import type { ScenarioDef } from "../world";

const LEAK_START = -4160;
const LIMIT_MB = 2048;
const BASE_MB = 560;
const PER_HOUR = 61.5;
const CYCLE_MIN = ((LIMIT_MB - BASE_MB) / PER_HOUR) * 60;

/** Minutes (relative to the alert) at which the leaking pod hit its limit and restarted. */
const OOM_KILLS = [1, 2]
    .map((n) => LEAK_START + n * CYCLE_MIN)
    .filter((minute) => minute < 0)
    .map(Math.round);

export const memoryLeak: ScenarioDef = (clock) => {
    const week = { from: -10080, to: 0, stepMin: 15 };
    return {
        id: "memory-leak",
        name: "Slow memory leak",
        blurb: "inventory-svc keeps getting OOMKilled. The culprit shipped three days ago; the latest deploy is innocent.",
        alert: {
            title: "inventory-svc memory above 90% of limit",
            service: "inventory-svc",
            severity: "high",
            signal: "saturation",
            metric: "inventory-svc.memory_rss",
            description: `memory_rss > 1843MB (90% of ${LIMIT_MB}MB limit). ${OOM_KILLS.length} OOMKilled restarts in the last 72h.`,
            labels: { env: "production", region: "us-east-1", container: "inventory-svc" },
        },
        ...catalogue(),
        pullRequests: [
            {
                repo: "halyard/inventory",
                number: 904,
                title: "Cache SKU lookups in-process to cut catalog DB reads",
                author: "@hlarsen",
                mergedAt: clock.at(LEAK_START - 95),
                mergeSha: "d7c2e9a4f1b06e38c5a9d2f7b0e4c1a8f3d6b952",
                labels: ["performance", "catalog"],
                body: "Catalog reads were 40% of inventory-db load. Adds an in-process cache in front of getSku. Entries are keyed by sku + warehouse so stock stays correct per location.",
                files: [
                    {
                        path: "src/catalog/skuCache.ts",
                        additions: 21,
                        deletions: 0,
                        patch: `@@ -0,0 +1,21 @@
+import type { Sku } from "./types";
+
+const skuCache = new Map<string, Sku>();
+
+export async function getSkuCached(
+    sku: string,
+    warehouse: string,
+    load: (sku: string) => Promise<Sku>,
+): Promise<Sku> {
+    const key = \`\${sku}:\${warehouse}:\${Date.now()}\`;
+    const hit = skuCache.get(key);
+    if (hit) return hit;
+    const value = await load(sku);
+    skuCache.set(key, value);
+    return value;
+}
+
+export function skuCacheStats() {
+    return { entries: skuCache.size };
+}`,
                    },
                    {
                        path: "src/catalog/repository.ts",
                        additions: 3,
                        deletions: 1,
                        patch: `@@ -18,7 +18,9 @@ export class CatalogRepository {
     async getSku(sku: string, warehouse: string): Promise<Sku> {
-        return this.db.one("select * from skus where id = $1", [sku]);
+        return getSkuCached(sku, warehouse, (id) =>
+            this.db.one("select * from skus where id = $1", [id]),
+        );
     }`,
                    },
                ],
            },
            {
                repo: "halyard/inventory",
                number: 899,
                title: "Retry supplier sync on 429",
                author: "@bwu",
                mergedAt: clock.at(LEAK_START - 300),
                mergeSha: "3a9f6c0e2d71b48a5e3c9f1d7b0a6e4c2f8d5b17",
                labels: ["reliability"],
                body: "Supplier API rate limits us during the morning sync. Retry with backoff instead of failing the batch.",
                files: [
                    {
                        path: "src/suppliers/sync.ts",
                        additions: 8,
                        deletions: 2,
                        patch: `@@ -55,6 +55,12 @@ export async function syncSupplier(id: string) {
-    const res = await client.get(\`/suppliers/\${id}/stock\`);
+    const res = await retry(() => client.get(\`/suppliers/\${id}/stock\`), {
+        retries: 4,
+        retryOn: (err) => err.status === 429,
+    });`,
                    },
                ],
            },
            {
                repo: "halyard/inventory",
                number: 919,
                title: "Add structured fields to reservation logs",
                author: "@oadeyemi",
                mergedAt: clock.at(-150),
                mergeSha: "8e1b4d7a0c93f26e5b8a1d4c7f0e3b9a6d2c5f81",
                labels: ["observability"],
                body: "Adds reservationId and warehouse to reservation log lines.",
                files: [
                    {
                        path: "src/reservations/handler.ts",
                        additions: 2,
                        deletions: 1,
                        patch: `@@ -71,5 +71,6 @@ export async function reserve(req: ReserveRequest) {
-    log.info("reservation created");
+    log.info({ reservationId: r.id, warehouse: req.warehouse }, "reservation created");`,
                    },
                ],
            },
            {
                repo: "halyard/inventory",
                number: 921,
                title: "Bump zod to 3.23.8",
                author: "@renovate-bot",
                mergedAt: clock.at(-140),
                mergeSha: "c5f0a3e8b2d14f79a6c0e3b8d1f4a7c2e9b6d034",
                labels: ["dependencies"],
                body: "Automated dependency update.",
                files: [
                    {
                        path: "package.json",
                        additions: 1,
                        deletions: 1,
                        patch: `@@ -40,7 +40,7 @@
-    "zod": "3.22.4",
+    "zod": "3.23.8",`,
                    },
                ],
            },
        ],
        deploys: [
            {
                id: "d-7714",
                service: "inventory-svc",
                repo: "halyard/inventory",
                environment: "production",
                kind: "code",
                sha: "d7c2e9a4f1b06e38c5a9d2f7b0e4c1a8f3d6b952",
                version: "2026.11.15-2",
                startedAt: clock.at(LEAK_START - 4),
                finishedAt: clock.at(LEAK_START),
                triggeredBy: "@hlarsen",
                prNumbers: [904],
            },
            {
                id: "d-7698",
                service: "inventory-svc",
                repo: "halyard/inventory",
                environment: "production",
                kind: "code",
                sha: "3a9f6c0e2d71b48a5e3c9f1d7b0a6e4c2f8d5b17",
                version: "2026.11.15-1",
                startedAt: clock.at(LEAK_START - 274),
                finishedAt: clock.at(LEAK_START - 270),
                triggeredBy: "@bwu",
                prNumbers: [899],
            },
            {
                id: "d-7790",
                service: "inventory-svc",
                repo: "halyard/inventory",
                environment: "production",
                kind: "code",
                sha: "c5f0a3e8b2d14f79a6c0e3b8d1f4a7c2e9b6d034",
                version: "2026.11.18-1",
                startedAt: clock.at(-128),
                finishedAt: clock.at(-124),
                triggeredBy: "@oadeyemi",
                prNumbers: [919, 921],
            },
        ],
        metrics: [
            ...serviceMetrics(clock, "inventory-svc", {
                ...week,
                overrides: {
                    "inventory-svc.memory_rss": {
                        base: BASE_MB,
                        effects: [
                            { kind: "leak", at: LEAK_START, perHour: PER_HOUR, limit: LIMIT_MB },
                        ],
                        ceil: LIMIT_MB,
                    },
                    "inventory-svc.latency_p99": {
                        effects: [{ kind: "scale", at: LEAK_START, factor: 1.25, rampMin: 600 }],
                    },
                },
            }),
            ...serviceMetrics(clock, "checkout-api", week),
        ],
        logs: buildLogs(clock, "memory-leak", [
            ...backgroundLogs("inventory-svc", -1440, 0),
            {
                service: "inventory-svc",
                level: "info",
                from: -1440,
                to: 0,
                perMinute: 0.2,
                make: (r, minute) => {
                    const sinceRestart =
                        (((minute - LEAK_START) % CYCLE_MIN) + CYCLE_MIN) % CYCLE_MIN;
                    return {
                        message: `catalog sku cache stats entries=${Math.round(sinceRestart * 1180 + between(r, 0, 900))}`,
                    };
                },
            },
            {
                service: "inventory-svc",
                level: "warn",
                from: -1440,
                to: 0,
                perMinute: (minute) => {
                    const sinceRestart =
                        (((minute - LEAK_START) % CYCLE_MIN) + CYCLE_MIN) % CYCLE_MIN;
                    const position = sinceRestart / CYCLE_MIN;
                    return position < 0.6 ? 0 : 0.1 * Math.exp((position - 0.6) * 12);
                },
                make: (r) => ({
                    message: `GC pause ${between(r, 180, 900)}ms heap_used=${between(r, 1500, 1990)}MB`,
                }),
            },
            ...OOM_KILLS.filter((minute) => minute >= -1440).map((minute) => ({
                service: "inventory-svc",
                level: "error" as const,
                from: minute,
                to: minute + 1,
                perMinute: 1,
                make: (r: () => number) => ({
                    message: `container inventory-svc-7c9f-${hex(r, 5)} OOMKilled (exit 137), restarting`,
                }),
            })),
        ]),
        truth: {
            kind: "code_change",
            summary:
                "PR #904 added an in-process SKU cache keyed with Date.now(), so every lookup inserts a new entry and nothing is ever evicted. It shipped in deploy d-7714 about three days before the alert; memory has grown at a steady rate since.",
            culprit: ["pr:inventory#904", "deploy:d-7714"],
            relevant: [
                "pr:inventory#904",
                "deploy:d-7714",
                "metric:inventory-svc.memory_rss",
                { service: "inventory-svc", logContains: "GC pause" },
            ],
            redHerrings: [
                "deploy:d-7790",
                "pr:inventory#919",
                "pr:inventory#921",
                "deploy:d-7698",
                "pr:inventory#899",
            ],
        },
    };
};
