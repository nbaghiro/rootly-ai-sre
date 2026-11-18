import { backgroundLogs, catalogue } from "../common";
import { between, buildLogs, pick } from "../generate";
import { serviceMetrics } from "../org";
import type { ScenarioDef } from "../world";

const ONSET = -9;

export const badDeploy: ScenarioDef = (clock) => {
    const window = { from: -180, to: 0, stepMin: 1 };
    return {
        id: "bad-deploy",
        name: "Bad deploy spikes 5xx",
        blurb: "checkout-api starts failing confirm requests minutes after a deploy that bundled two PRs.",
        alert: {
            title: "checkout-api 5xx error rate above 2%",
            service: "checkout-api",
            severity: "critical",
            signal: "errors",
            metric: "checkout-api.http_5xx_rate",
            description: "http_5xx_rate > 2% for 5m on POST /v1/checkout/confirm",
            labels: { env: "production", region: "us-east-1", route: "/v1/checkout/confirm" },
        },
        ...catalogue(),
        pullRequests: [
            {
                repo: "halyard/checkout-api",
                number: 1482,
                title: "Quote promos through pricing-svc v2",
                author: "@aokafor",
                mergedAt: clock.at(-41),
                mergeSha: "a3f9c1e7d2b84f60c1e9a7b3d5f2c8e1a4b6d903",
                labels: ["promo", "pricing-v2"],
                body: "Moves promo application onto the pricing-svc v2 quote endpoint so promo maths lives in one place. Carts without a promo are filtered out earlier in cartTotals, so the early return here is no longer needed.",
                files: [
                    {
                        path: "src/promo/applyPromo.ts",
                        additions: 9,
                        deletions: 11,
                        patch: `@@ -34,19 +34,17 @@ export async function applyPromo(cart: Cart, ctx: PricingContext): Promise<Cart> {
     const span = ctx.tracer.startSpan("promo.apply");
     try {
-        if (!cart.promo?.code) {
-            return cart;
-        }
-        const code = cart.promo.code.trim().toUpperCase();
-        const discount = await ctx.pricing.quotePromoV1(code, cart.subtotal);
-        if (!discount) {
-            return { ...cart, promo: { ...cart.promo, status: "invalid" } };
-        }
-        return { ...cart, discount, total: cart.subtotal - discount.amount };
+        const code = normalizePromoCode(cart.promo.code);
+        const quote = await ctx.pricing.quotePromo({
+            code,
+            items: cart.items,
+            currency: cart.currency,
+        });
+        return quote.valid
+            ? { ...cart, discount: quote.discount, total: quote.total }
+            : { ...cart, promo: { ...cart.promo, status: "invalid" } };
     } finally {
         span.end();
     }`,
                    },
                    {
                        path: "src/promo/normalize.ts",
                        additions: 6,
                        deletions: 0,
                        patch: `@@ -0,0 +1,6 @@
+export function normalizePromoCode(code: string): string {
+    return code
+        .trim()
+        .toUpperCase()
+        .replace(/[^A-Z0-9-]/g, "");
+}`,
                    },
                    {
                        path: "src/clients/pricing.ts",
                        additions: 14,
                        deletions: 2,
                        patch: `@@ -52,8 +52,20 @@ export class PricingClient {
-    async quotePromoV1(code: string, subtotal: number): Promise<Discount | null> {
-        return this.post("/internal/promo/quote", { code, subtotal });
+    async quotePromo(input: PromoQuoteInput): Promise<PromoQuote> {
+        return this.post("/v2/internal/promo/quote", input, { timeoutMs: 800 });
     }`,
                    },
                ],
            },
            {
                repo: "halyard/checkout-api",
                number: 1480,
                title: "Lower cart hydration log level to debug",
                author: "@lpetrov",
                mergedAt: clock.at(-63),
                mergeSha: "5be20d4419a7c3f0e8d16b2a9c4f7e3d1a0b8c52",
                labels: ["observability"],
                body: "Cart hydration logs were 30% of our log volume. Moves them to debug.",
                files: [
                    {
                        path: "src/cart/hydrate.ts",
                        additions: 2,
                        deletions: 2,
                        patch: `@@ -88,7 +88,7 @@ export async function hydrateCart(id: string, ctx: Ctx): Promise<Cart> {
-    ctx.log.info({ cartId: id, items: cart.items.length }, "cart hydrated");
+    ctx.log.debug({ cartId: id, items: cart.items.length }, "cart hydrated");`,
                    },
                ],
            },
            {
                repo: "halyard/search",
                number: 774,
                title: "Tune result snippet length for mobile",
                author: "@pmeyer",
                mergedAt: clock.at(-48),
                mergeSha: "c81d0f3a5e92b7d46a1f0c8e3b5d72a9e4f16b08",
                labels: ["search"],
                body: "Shortens snippets from 160 to 120 characters on narrow viewports.",
                files: [
                    {
                        path: "src/render/snippet.ts",
                        additions: 3,
                        deletions: 1,
                        patch: `@@ -12,5 +12,7 @@ export function snippet(text: string, viewport: Viewport): string {
-    const max = 160;
+    const max = viewport.width < 480 ? 120 : 160;`,
                    },
                ],
            },
        ],
        deploys: [
            {
                id: "d-4821",
                service: "checkout-api",
                repo: "halyard/checkout-api",
                environment: "production",
                kind: "code",
                sha: "a3f9c1e7d2b84f60c1e9a7b3d5f2c8e1a4b6d903",
                version: "2026.11.18-3",
                startedAt: clock.at(-13),
                finishedAt: clock.at(-10),
                triggeredBy: "@aokafor",
                prNumbers: [1480, 1482],
            },
            {
                id: "d-4817",
                service: "search-api",
                repo: "halyard/search",
                environment: "production",
                kind: "code",
                sha: "c81d0f3a5e92b7d46a1f0c8e3b5d72a9e4f16b08",
                version: "2026.11.18-2",
                startedAt: clock.at(-24),
                finishedAt: clock.at(-21),
                triggeredBy: "@pmeyer",
                prNumbers: [774],
            },
            {
                id: "d-4809",
                service: "checkout-api",
                repo: "halyard/checkout-api",
                environment: "production",
                kind: "code",
                sha: "9d4e1b7c03a5f8e2d6b19c4a7e0f3d5b8a2c1e64",
                version: "2026.11.18-1",
                startedAt: clock.at(-172),
                finishedAt: clock.at(-169),
                triggeredBy: "@mchen",
                prNumbers: [],
            },
        ],
        metrics: [
            ...serviceMetrics(clock, "checkout-api", {
                ...window,
                overrides: {
                    "checkout-api.http_5xx_rate": {
                        effects: [{ kind: "shift", at: ONSET, delta: 6.8, rampMin: 2 }],
                        noise: 0.12,
                    },
                    "checkout-api.latency_p99": {
                        effects: [{ kind: "scale", at: ONSET, factor: 1.15, rampMin: 2 }],
                    },
                },
            }),
            ...serviceMetrics(clock, "payments-svc", window),
            ...serviceMetrics(clock, "pricing-svc", window),
            ...serviceMetrics(clock, "inventory-svc", window),
            ...serviceMetrics(clock, "search-api", window),
        ],
        logs: buildLogs(clock, "bad-deploy", [
            ...backgroundLogs("checkout-api", -180, 0),
            ...backgroundLogs("pricing-svc", -180, 0),
            ...backgroundLogs("payments-svc", -180, 0),
            ...backgroundLogs("inventory-svc", -180, 0),
            {
                service: "checkout-api",
                level: "error",
                from: ONSET,
                to: 0,
                perMinute: 16,
                make: () => ({
                    message:
                        "TypeError: Cannot read properties of undefined (reading 'code') in POST /v1/checkout/confirm",
                    stack: [
                        "at applyPromo (src/promo/applyPromo.ts:36:52)",
                        "at computeTotals (src/cart/cartTotals.ts:118:23)",
                        "at confirmCheckout (src/routes/checkout.ts:77:18)",
                        "at Layer.handle (node_modules/express/lib/router/layer.js:95:5)",
                    ],
                }),
            },
            {
                service: "checkout-api",
                level: "error",
                from: ONSET,
                to: 0,
                perMinute: 16,
                make: (r) => ({
                    message: `POST /v1/checkout/confirm 500 in ${between(r, 11, 40)}ms`,
                }),
            },
            {
                service: "checkout-api",
                level: "warn",
                from: -180,
                to: 0,
                perMinute: (minute) => (minute < -40 ? 0.6 : 1.1),
                make: (r) => ({
                    message: `inventory reservation retry sku=${pick(r, ["SKU-10442", "SKU-48812", "SKU-60231"])} attempt=${between(r, 1, 3)}`,
                }),
            },
        ]),
        truth: {
            kind: "code_change",
            summary:
                "PR #1482 removed the early return for carts without a promo, so applyPromo dereferences cart.promo.code on undefined. It shipped in deploy d-4821.",
            culprit: ["pr:checkout-api#1482", "deploy:d-4821"],
            relevant: [
                "pr:checkout-api#1482",
                "deploy:d-4821",
                "metric:checkout-api.http_5xx_rate",
                { service: "checkout-api", logContains: "Cannot read properties of undefined" },
                { service: "checkout-api", logContains: "POST /v1/checkout/confirm <num>" },
            ],
            redHerrings: [
                "pr:checkout-api#1480",
                "deploy:d-4817",
                "pr:search#774",
                { service: "checkout-api", logContains: "inventory reservation retry" },
            ],
        },
    };
};
