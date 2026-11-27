import { backgroundLogs, catalogue } from "../common";
import { between, buildLogs, pick } from "../generate";
import { serviceMetrics } from "../org";
import type { ScenarioDef } from "../world";

const ONSET = -21;
const SKUS = ["SKU-10442", "SKU-20871", "SKU-31007", "SKU-48812", "SKU-55120"];

/*
 * The cause sits two hops away from the alert, in a service that never calls checkout-api.
 * The first evidence pack shows checkout-api waiting on inventory-svc and inventory-svc
 * waiting on its database; only a look at who else uses inventory-db finds the backfill.
 */
export const dbContention: ScenarioDef = (clock) => {
    const window = { from: -180, to: 0, stepMin: 1 };
    return {
        id: "db-contention",
        name: "Backfill saturates a shared database",
        blurb: "checkout-api slows because inventory-svc cannot get database connections. A reporting backfill turned on 22 minutes ago is reading inventory-db flat out; a checkout deploy 4 minutes before the onset is a distraction.",
        alert: {
            title: "checkout-api confirm p99 above 720ms",
            service: "checkout-api",
            severity: "high",
            signal: "latency",
            metric: "checkout-api.latency_p99",
            description: "latency_p99 > 720ms for 5m on POST /v1/checkout/confirm",
            labels: { env: "production", region: "us-east-1", route: "/v1/checkout/confirm" },
        },
        ...catalogue(),
        pullRequests: [
            {
                repo: "halyard/checkout-api",
                number: 1490,
                title: "Update order confirmation email copy",
                author: "@lpetrov",
                mergedAt: clock.at(-41),
                mergeSha: "9a3e5c1f7b2d40e8c6a1f3b9d5e7c2a4b8f0d613",
                labels: ["copy", "email"],
                body: "Copy from the November brand refresh. Template only, no logic changes.",
                files: [
                    {
                        path: "templates/emails/order_confirmation.mjml",
                        additions: 4,
                        deletions: 4,
                        patch: `@@ -12,8 +12,8 @@
-  <mj-text>Thanks for your order!</mj-text>
+  <mj-text>Thanks, your order is in.</mj-text>
-  <mj-text>We'll email you when it ships.</mj-text>
+  <mj-text>We'll let you know the moment it ships.</mj-text>`,
                    },
                ],
            },
            {
                repo: "halyard/pricing",
                number: 212,
                title: "Cache promo rules for five minutes",
                author: "@mchen",
                mergedAt: clock.at(-130),
                mergeSha: "5c8a2e0b6f4d13a9e7c5b1f8d2a6e4c0b9f3d728",
                labels: ["performance"],
                body: "Promo rules change a few times a day; caching them halves quote latency.",
                files: [
                    {
                        path: "src/promo/rules.ts",
                        additions: 6,
                        deletions: 1,
                        patch: `@@ -20,5 +20,10 @@ export async function loadRules(): Promise<Rule[]> {
-    return db.query("SELECT * FROM promo_rules WHERE active");
+    if (cache && Date.now() - cache.at < 5 * 60_000) return cache.rules;
+    const rules = await db.query("SELECT * FROM promo_rules WHERE active");
+    cache = { at: Date.now(), rules };
+    return rules;`,
                    },
                ],
            },
            {
                repo: "halyard/reporting",
                number: 77,
                title: "Add stock_movements history backfill job",
                author: "@ivolkov",
                mergedAt: clock.at(-1410),
                mergeSha: "c41f8e2a9b7d05e3f6a8c2d1b9e4f7a0c3d5b862",
                labels: ["data", "backfill"],
                body: "Copies two years of stock_movements into the warehouse. Off by default; turn on reporting.stock_backfill from the flags console to start it. Reads in batches of 50k rows with 8 workers.",
                files: [
                    {
                        path: "src/jobs/stockBackfill.ts",
                        additions: 24,
                        deletions: 0,
                        patch: `@@ -0,0 +1,24 @@
+export async function runStockBackfill(ctx: JobContext) {
+    if (!(await ctx.flags.enabled("reporting.stock_backfill"))) return;
+    const db = ctx.pg("inventory-db"); // primary: replica lag breaks the cursor
+    const batches = await planBatches(db, "stock_movements", { size: 50_000 });
+    await pMap(batches, (batch) => copyBatch(db, ctx.warehouse, batch), {
+        concurrency: 8,
+    });
+}`,
                    },
                    {
                        path: "flags/reporting/stock_backfill.yaml",
                        additions: 4,
                        deletions: 0,
                        patch: `@@ -0,0 +1,4 @@
+key: reporting.stock_backfill
+owner: "@halyard/data"
+rules:
+  - segment: everyone`,
                    },
                ],
            },
        ],
        deploys: [
            {
                id: "d-5120",
                service: "checkout-api",
                repo: "halyard/checkout-api",
                environment: "production",
                kind: "code",
                sha: "9a3e5c1f7b2d40e8c6a1f3b9d5e7c2a4b8f0d613",
                version: "2026.11.18-4",
                startedAt: clock.at(-28),
                finishedAt: clock.at(-25),
                triggeredBy: "@lpetrov",
                prNumbers: [1490],
            },
            {
                id: "d-3315",
                service: "pricing-svc",
                repo: "halyard/pricing",
                environment: "production",
                kind: "code",
                sha: "5c8a2e0b6f4d13a9e7c5b1f8d2a6e4c0b9f3d728",
                version: "2026.11.18-1",
                startedAt: clock.at(-99),
                finishedAt: clock.at(-96),
                triggeredBy: "@mchen",
                prNumbers: [212],
            },
            {
                id: "d-8802",
                service: "reporting-etl",
                repo: "halyard/reporting",
                environment: "production",
                kind: "code",
                sha: "c41f8e2a9b7d05e3f6a8c2d1b9e4f7a0c3d5b862",
                version: "2026.11.17-2",
                startedAt: clock.at(-1384),
                finishedAt: clock.at(-1380),
                triggeredBy: "@ivolkov",
                prNumbers: [77],
            },
        ],
        metrics: [
            ...serviceMetrics(clock, "checkout-api", {
                ...window,
                overrides: {
                    "checkout-api.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET + 1, delta: 1650, rampMin: 3 }],
                    },
                    "checkout-api.http_5xx_rate": {
                        effects: [{ kind: "shift", at: ONSET + 2, delta: 1.1, rampMin: 4 }],
                        noise: 0.15,
                    },
                    "checkout-api.dep.inventory-svc.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 1900, rampMin: 3 }],
                    },
                    "checkout-api.dep.inventory-svc.error_rate": {
                        effects: [{ kind: "shift", at: ONSET + 1, delta: 4.5, rampMin: 3 }],
                        noise: 0.12,
                    },
                },
            }),
            ...serviceMetrics(clock, "inventory-svc", {
                ...window,
                overrides: {
                    "inventory-svc.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 2100, rampMin: 3 }],
                    },
                    "inventory-svc.http_5xx_rate": {
                        effects: [{ kind: "shift", at: ONSET + 1, delta: 3.2, rampMin: 3 }],
                        noise: 0.12,
                    },
                    "inventory-svc.dep.inventory-db.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 2200, rampMin: 2 }],
                    },
                    "inventory-svc.dep.inventory-db.error_rate": {
                        effects: [{ kind: "shift", at: ONSET + 1, delta: 6, rampMin: 3 }],
                        noise: 0.12,
                    },
                },
            }),
            ...serviceMetrics(clock, "reporting-etl", {
                ...window,
                overrides: {
                    "reporting-etl.rps": {
                        effects: [{ kind: "scale", at: ONSET - 1, factor: 60, rampMin: 2 }],
                        daily: 0,
                    },
                    "reporting-etl.cpu": {
                        effects: [{ kind: "shift", at: ONSET - 1, delta: 48, rampMin: 2 }],
                    },
                    "reporting-etl.dep.inventory-db.latency_p99": {
                        effects: [{ kind: "shift", at: ONSET, delta: 1700, rampMin: 2 }],
                    },
                },
            }),
            ...serviceMetrics(clock, "pricing-svc", window),
            ...serviceMetrics(clock, "payments-svc", window),
        ],
        logs: buildLogs(clock, "db-contention", [
            ...backgroundLogs("checkout-api", -180, 0),
            ...backgroundLogs("inventory-svc", -180, 0),
            ...backgroundLogs("pricing-svc", -180, 0),
            ...backgroundLogs("payments-svc", -180, 0),
            ...backgroundLogs("reporting-etl", -180, 0),
            {
                service: "checkout-api",
                level: "error",
                from: ONSET + 1,
                to: 0,
                perMinute: 6,
                make: (r) => ({
                    message: `inventory reservation timed out after 2000ms sku=${pick(r, SKUS)}`,
                    stack: [
                        "at InventoryClient.reserve (src/inventory/client.ts:57:11)",
                        "at confirmCheckout (src/checkout/confirm.ts:88:24)",
                        "at confirmRoute (src/routes/confirm.ts:19:9)",
                    ],
                }),
            },
            {
                service: "inventory-svc",
                level: "warn",
                from: ONSET,
                to: 0,
                perMinute: 9,
                make: (r) => ({
                    message: `slow query on stock_levels took ${between(r, 1800, 3400)}ms (inventory-db), pool waiting=${between(r, 12, 40)}`,
                }),
            },
            {
                service: "inventory-svc",
                level: "error",
                from: ONSET + 1,
                to: 0,
                perMinute: 4,
                make: () => ({
                    message: "could not acquire connection from pool within 1500ms (inventory-db)",
                    stack: [
                        "at Pool.acquire (src/db/pool.ts:42:13)",
                        "at reserveStock (src/stock/reserve.ts:31:18)",
                    ],
                }),
            },
            {
                service: "reporting-etl",
                level: "info",
                from: ONSET - 1,
                to: ONSET,
                perMinute: 2,
                make: () => ({
                    message:
                        "flag reporting.stock_backfill enabled by @ivolkov; starting stock_movements backfill with batch_size=50000 workers=8 on inventory-db primary",
                }),
            },
            {
                service: "reporting-etl",
                level: "info",
                from: ONSET,
                to: 0,
                perMinute: 8,
                make: (r) => ({
                    message: `backfill batch ${between(r, 1, 300)}/4130 read 50000 rows from stock_movements in ${between(r, 2600, 5200)}ms`,
                }),
            },
            {
                service: "reporting-etl",
                level: "warn",
                from: ONSET + 3,
                to: 0,
                perMinute: 1.5,
                make: (r) => ({
                    message: `backfill worker ${between(r, 1, 8)} holding ${between(r, 4, 9)} inventory-db connections, pool max reached`,
                }),
            },
        ]),
        truth: {
            kind: "config_change",
            alsoAccept: ["capacity", "code_change"],
            summary:
                "The reporting.stock_backfill flag was turned on at T-22m. Eight backfill workers read stock_movements from the inventory-db primary and took most of its connections, so inventory-svc queries queued and checkout-api reservations timed out. The checkout deploy 4 minutes before the onset only changed email copy.",
            culprit: [
                "metric:reporting-etl.rps",
                { service: "reporting-etl", logContains: "backfill" },
                "pr:reporting#77",
                "deploy:d-8802",
            ],
            relevant: [
                "metric:reporting-etl.rps",
                { service: "reporting-etl", logContains: "starting stock_movements backfill" },
                { service: "reporting-etl", logContains: "holding" },
                "pr:reporting#77",
                "dep:checkout-api>inventory-svc",
                "dep:inventory-svc>inventory-db",
                "dep:reporting-etl>inventory-db",
                "metric:checkout-api.latency_p99",
                { service: "inventory-svc", logContains: "could not acquire connection" },
                { service: "inventory-svc", logContains: "slow query" },
            ],
            redHerrings: [
                "deploy:d-5120",
                "pr:checkout-api#1490",
                "deploy:d-3315",
                "pr:pricing#212",
            ],
        },
    };
};
