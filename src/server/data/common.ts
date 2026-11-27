import { between, hex, pick, type LogSpec } from "./generate";
import { CODEOWNERS, FLAGS, PAST_INCIDENTS, SERVICES, TEAMS } from "./org";

export function catalogue() {
    return {
        services: SERVICES,
        teams: TEAMS,
        codeowners: CODEOWNERS,
        flags: FLAGS,
        pastIncidents: PAST_INCIDENTS,
    };
}

const ROUTES: Record<string, string[]> = {
    "api-gateway": ["GET /v1/products", "GET /v1/search", "POST /v1/checkout/confirm"],
    "checkout-api": ["POST /v1/checkout/confirm", "GET /v1/cart", "POST /v1/cart/items"],
    "payments-svc": ["POST /internal/charges", "POST /internal/refunds"],
    "ledger-svc": ["POST /internal/entries", "GET /internal/balances"],
    "search-api": ["GET /v1/search", "GET /v1/search/suggest"],
    "embeddings-svc": ["POST /internal/embed", "POST /internal/rerank"],
    "inventory-svc": ["GET /internal/stock", "POST /internal/reservations"],
    "pricing-svc": ["POST /internal/quote", "POST /internal/promo/quote"],
    "notifications-worker": ["job send_email", "job send_push"],
    "reporting-etl": ["job daily_sales_rollup", "job stock_snapshot"],
};

const SKUS = ["SKU-10442", "SKU-20871", "SKU-31007", "SKU-48812", "SKU-55120", "SKU-60231"];

/**
 * Routine logs every service emits: sampled access logs and a steady trickle of warnings
 * that are present before and after any incident.
 */
export function backgroundLogs(service: string, from: number, to: number): LogSpec[] {
    const routes = ROUTES[service] ?? ["GET /healthz"];
    const specs: LogSpec[] = [
        {
            service,
            level: "info",
            from,
            to,
            perMinute: 3,
            make: (r) => ({
                message: `${pick(r, routes)} 200 in ${between(r, 8, 140)}ms`,
            }),
        },
        {
            service,
            level: "warn",
            from,
            to,
            perMinute: 0.4,
            make: (r) => ({
                message: `slow downstream call to ${pick(r, ["redis", "config-svc"])} took ${between(r, 120, 320)}ms`,
            }),
        },
    ];
    if (service === "checkout-api" || service === "pricing-svc") {
        specs.push({
            service,
            level: "warn",
            from,
            to,
            perMinute: 0.8,
            make: (r) => ({ message: `pricing cache miss for sku=${pick(r, SKUS)}` }),
        });
    }
    if (service === "checkout-api") {
        specs.push({
            service,
            level: "warn",
            from,
            to,
            perMinute: 0.5,
            make: (r) => ({
                message: `deprecated header X-Client-Version used by client=ios-${between(r, 5, 7)}.${between(r, 0, 9)}`,
            }),
        });
    }
    if (service === "payments-svc") {
        specs.push({
            service,
            level: "warn",
            from,
            to,
            perMinute: 0.3,
            make: (r) => ({
                message: `idempotency key reused for charge ch_${hex(r, 12)}, returning cached result`,
            }),
        });
    }
    return specs;
}
