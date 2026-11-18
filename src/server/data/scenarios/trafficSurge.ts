import { backgroundLogs, catalogue } from "../common";
import { between, buildLogs } from "../generate";
import { serviceMetrics } from "../org";
import type { ScenarioDef } from "../world";

const SURGE = -16;

export const trafficSurge: ScenarioDef = (clock) => {
    const window = { from: -180, to: 0, stepMin: 1 };
    return {
        id: "traffic-surge",
        name: "Campaign traffic surge",
        blurb: "checkout-api latency rises with 2.6x traffic from a marketing email. The autoscaler is at its ceiling; an earlier flag change is a distraction.",
        alert: {
            title: "checkout-api p99 latency above 720ms",
            service: "checkout-api",
            severity: "high",
            signal: "latency",
            metric: "checkout-api.latency_p99",
            description: "latency_p99 > 720ms for 10m across checkout routes",
            labels: { env: "production", region: "us-east-1" },
        },
        ...catalogue(),
        pullRequests: [
            {
                repo: "halyard/flags",
                number: 309,
                title: "checkout: enable express_pay for everyone",
                author: "@mchen",
                mergedAt: clock.at(-66),
                mergeSha: "4d8b1f6a3c09e27d5a4b8f1c6e3d0a9b7f2c5e48",
                labels: ["flags", "checkout"],
                body: "Express pay has been at 50% for two weeks with no error budget impact.",
                files: [
                    {
                        path: "flags/checkout/express_pay.yaml",
                        additions: 1,
                        deletions: 1,
                        patch: `@@ -4,6 +4,6 @@ rules:
   - segment: everyone
-    rollout: 50
+    rollout: 100`,
                    },
                ],
            },
            {
                repo: "halyard/checkout-api",
                number: 1476,
                title: "Update express pay button copy",
                author: "@lpetrov",
                mergedAt: clock.at(-120),
                mergeSha: "0e6c3a9f2b84d17e5c0a3f9b6d2e8a1c4f7b3d95",
                labels: ["copy"],
                body: "Copy change from the design review.",
                files: [
                    {
                        path: "src/i18n/en.json",
                        additions: 1,
                        deletions: 1,
                        patch: `@@ -88,3 +88,3 @@
-  "express_pay.cta": "Pay faster",
+  "express_pay.cta": "Express checkout",`,
                    },
                ],
            },
        ],
        deploys: [
            {
                id: "d-cfg-309",
                service: "checkout-api",
                repo: "halyard/flags",
                environment: "production",
                kind: "config",
                sha: "4d8b1f6a3c09e27d5a4b8f1c6e3d0a9b7f2c5e48",
                version: "flags@309",
                startedAt: clock.at(-61),
                finishedAt: clock.at(-60),
                triggeredBy: "@mchen",
                prNumbers: [309],
            },
            {
                id: "d-4801",
                service: "checkout-api",
                repo: "halyard/checkout-api",
                environment: "production",
                kind: "code",
                sha: "0e6c3a9f2b84d17e5c0a3f9b6d2e8a1c4f7b3d95",
                version: "2026.11.18-1",
                startedAt: clock.at(-104),
                finishedAt: clock.at(-100),
                triggeredBy: "@lpetrov",
                prNumbers: [1476],
            },
        ],
        metrics: [
            ...serviceMetrics(clock, "checkout-api", {
                ...window,
                overrides: {
                    "checkout-api.rps": {
                        effects: [{ kind: "scale", at: SURGE, factor: 2.6, rampMin: 5 }],
                        daily: 0,
                    },
                    "checkout-api.cpu": {
                        effects: [{ kind: "shift", at: SURGE + 2, delta: 55, rampMin: 5 }],
                        daily: 0,
                        ceil: 98,
                    },
                    "checkout-api.latency_p99": {
                        effects: [{ kind: "shift", at: SURGE + 4, delta: 860, rampMin: 5 }],
                    },
                    "checkout-api.http_5xx_rate": {
                        effects: [{ kind: "shift", at: SURGE + 6, delta: 0.45, rampMin: 4 }],
                    },
                    "checkout-api.dep.pricing-svc.latency_p99": {
                        effects: [{ kind: "scale", at: SURGE, factor: 1.3, rampMin: 5 }],
                    },
                },
            }),
            ...serviceMetrics(clock, "pricing-svc", {
                ...window,
                overrides: {
                    "pricing-svc.rps": {
                        effects: [{ kind: "scale", at: SURGE, factor: 2.4, rampMin: 5 }],
                        daily: 0,
                    },
                },
            }),
            ...serviceMetrics(clock, "payments-svc", window),
            ...serviceMetrics(clock, "inventory-svc", window),
            ...serviceMetrics(clock, "notifications-worker", window),
        ],
        logs: buildLogs(clock, "traffic-surge", [
            ...backgroundLogs("checkout-api", -180, 0),
            ...backgroundLogs("pricing-svc", -180, 0),
            ...backgroundLogs("payments-svc", -180, 0),
            ...backgroundLogs("inventory-svc", -180, 0),
            {
                service: "checkout-api",
                level: "warn",
                from: SURGE + 3,
                to: 0,
                perMinute: 14,
                make: (r) => ({
                    message: `event loop lag ${between(r, 120, 640)}ms, request queued for ${between(r, 200, 900)}ms`,
                }),
            },
            {
                service: "checkout-api",
                level: "warn",
                from: SURGE + 5,
                to: 0,
                perMinute: 1,
                make: (r) => ({
                    message: `HorizontalPodAutoscaler checkout-api at maxReplicas=12, desired=${between(r, 24, 31)}`,
                }),
            },
            {
                service: "notifications-worker",
                level: "info",
                from: SURGE - 2,
                to: SURGE - 1,
                perMinute: 1,
                make: () => ({
                    message:
                        "campaign bf-early-access dispatched to 1240512 recipients (email, push)",
                }),
            },
        ]),
        truth: {
            kind: "capacity",
            summary:
                "A marketing campaign drove checkout traffic to 2.6x. checkout-api is CPU-bound at its HPA ceiling of 12 replicas, so requests queue and p99 rises. No change lines up with the onset.",
            culprit: ["metric:checkout-api.rps"],
            relevant: [
                "metric:checkout-api.rps",
                "metric:checkout-api.cpu",
                "metric:checkout-api.latency_p99",
                { service: "checkout-api", logContains: "HorizontalPodAutoscaler" },
                { service: "checkout-api", logContains: "event loop lag" },
            ],
            redHerrings: [
                "deploy:d-cfg-309",
                "pr:flags#309",
                "deploy:d-4801",
                "pr:checkout-api#1476",
            ],
        },
    };
};
