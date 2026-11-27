import type { MetricSeries, SignalKind } from "../../shared/types";
import { buildSeries, type SeriesSpec } from "./generate";
import type { Clock, CodeownersRule, FeatureFlag, MetricDef, ServiceDef, Team } from "./world";

/*
 * Halyard is a fictional online retailer. Every scenario shares this catalogue of services,
 * teams and ownership, and adds its own changes, metrics and logs on top.
 */

type MetricSuffix = "http_5xx_rate" | "latency_p99" | "rps" | "cpu" | "memory_rss";

interface Baseline {
    http_5xx_rate: number;
    latency_p99: number;
    rps: number;
    cpu: number;
    memory_rss: number;
}

const BASELINES: Record<string, Baseline> = {
    "api-gateway": { http_5xx_rate: 0.12, latency_p99: 180, rps: 2400, cpu: 38, memory_rss: 420 },
    "checkout-api": { http_5xx_rate: 0.08, latency_p99: 240, rps: 310, cpu: 34, memory_rss: 610 },
    "payments-svc": { http_5xx_rate: 0.1, latency_p99: 420, rps: 120, cpu: 22, memory_rss: 540 },
    "ledger-svc": { http_5xx_rate: 0.03, latency_p99: 60, rps: 140, cpu: 18, memory_rss: 380 },
    "search-api": { http_5xx_rate: 0.05, latency_p99: 310, rps: 880, cpu: 41, memory_rss: 900 },
    "embeddings-svc": { http_5xx_rate: 0.02, latency_p99: 95, rps: 260, cpu: 52, memory_rss: 2100 },
    "inventory-svc": { http_5xx_rate: 0.04, latency_p99: 85, rps: 520, cpu: 29, memory_rss: 560 },
    "pricing-svc": { http_5xx_rate: 0.02, latency_p99: 45, rps: 600, cpu: 24, memory_rss: 330 },
    "notifications-worker": {
        http_5xx_rate: 0.0,
        latency_p99: 900,
        rps: 40,
        cpu: 12,
        memory_rss: 300,
    },
    "reporting-etl": { http_5xx_rate: 0.0, latency_p99: 1400, rps: 3, cpu: 14, memory_rss: 820 },
};

function standardMetrics(service: string, memoryLimit = 2048): MetricDef[] {
    return [
        {
            key: `${service}.http_5xx_rate`,
            label: "5xx error rate",
            unit: "%",
            signal: "errors",
            threshold: 2,
        },
        {
            key: `${service}.latency_p99`,
            label: "p99 latency",
            unit: "ms",
            signal: "latency",
            threshold: (BASELINES[service]?.latency_p99 ?? 200) * 3,
        },
        { key: `${service}.rps`, label: "Requests / s", unit: "req/s", signal: "throughput" },
        { key: `${service}.cpu`, label: "CPU", unit: "%", signal: "saturation", threshold: 85 },
        {
            key: `${service}.memory_rss`,
            label: "Memory RSS (max pod)",
            unit: "MB",
            signal: "saturation",
            threshold: Math.round(memoryLimit * 0.9),
        },
    ];
}

function dependencyMetrics(service: string, target: string): MetricDef[] {
    return [
        {
            key: `${service}.dep.${target}.latency_p99`,
            label: `${target} call p99`,
            unit: "ms",
            signal: "latency",
        },
        {
            key: `${service}.dep.${target}.error_rate`,
            label: `${target} call errors`,
            unit: "%",
            signal: "errors",
        },
    ];
}

function service(def: Omit<ServiceDef, "metrics">): ServiceDef {
    return {
        ...def,
        metrics: [
            ...standardMetrics(def.name),
            ...def.dependsOn.flatMap((target) => dependencyMetrics(def.name, target)),
        ],
    };
}

export const SERVICES: ServiceDef[] = [
    service({
        name: "api-gateway",
        repo: "halyard/edge",
        team: "platform",
        tier: 1,
        dependsOn: ["checkout-api", "search-api", "inventory-svc"],
    }),
    service({
        name: "checkout-api",
        repo: "halyard/checkout-api",
        team: "checkout",
        tier: 1,
        dependsOn: ["payments-svc", "pricing-svc", "inventory-svc"],
    }),
    service({
        name: "payments-svc",
        repo: "halyard/payments",
        team: "payments",
        tier: 1,
        dependsOn: ["paybridge", "ledger-svc"],
    }),
    service({
        name: "ledger-svc",
        repo: "halyard/ledger",
        team: "payments",
        tier: 1,
        dependsOn: [],
    }),
    service({
        name: "search-api",
        repo: "halyard/search",
        team: "discovery",
        tier: 2,
        dependsOn: ["embeddings-svc"],
    }),
    service({
        name: "embeddings-svc",
        repo: "halyard/embeddings",
        team: "discovery",
        tier: 2,
        dependsOn: [],
    }),
    service({
        name: "inventory-svc",
        repo: "halyard/inventory",
        team: "fulfillment",
        tier: 1,
        dependsOn: ["inventory-db"],
    }),
    service({
        name: "pricing-svc",
        repo: "halyard/pricing",
        team: "checkout",
        tier: 2,
        dependsOn: [],
    }),
    service({
        name: "notifications-worker",
        repo: "halyard/notifications",
        team: "growth",
        tier: 3,
        dependsOn: ["mailrelay"],
    }),
    service({
        name: "reporting-etl",
        repo: "halyard/reporting",
        team: "data",
        tier: 3,
        dependsOn: ["inventory-db"],
    }),
];

export const EXTERNAL_DEPENDENCIES: Record<string, { name: string; statusPage: string }> = {
    paybridge: { name: "Paybridge (card processor)", statusPage: "https://status.paybridge.io" },
    mailrelay: { name: "Mailrelay (email delivery)", statusPage: "https://status.mailrelay.com" },
    "inventory-db": { name: "inventory Postgres (RDS)", statusPage: "" },
};

export const TEAMS: Team[] = [
    {
        name: "Platform",
        handle: "@halyard/platform",
        onCall: "@rsato",
        members: ["@rsato", "@ebrandt"],
    },
    {
        name: "Checkout",
        handle: "@halyard/checkout",
        onCall: "@mchen",
        members: ["@mchen", "@aokafor", "@lpetrov"],
    },
    {
        name: "Payments",
        handle: "@halyard/payments",
        onCall: "@dvaldez",
        members: ["@dvaldez", "@kim-j", "@tnakamura"],
    },
    {
        name: "Discovery",
        handle: "@halyard/discovery",
        onCall: "@pmeyer",
        members: ["@pmeyer", "@sgupta"],
    },
    {
        name: "Fulfillment",
        handle: "@halyard/fulfillment",
        onCall: "@oadeyemi",
        members: ["@oadeyemi", "@hlarsen", "@bwu"],
    },
    { name: "Growth", handle: "@halyard/growth", onCall: "@cfontaine", members: ["@cfontaine"] },
    {
        name: "Data",
        handle: "@halyard/data",
        onCall: "@rmensah",
        members: ["@rmensah", "@ivolkov"],
    },
];

export function teamOf(service: string): Team | undefined {
    const def = SERVICES.find((s) => s.name === service);
    return TEAMS.find((t) => t.name.toLowerCase() === def?.team);
}

export const CODEOWNERS: Record<string, CodeownersRule[]> = {
    "halyard/checkout-api": [
        { pattern: "*", owners: ["@halyard/checkout"] },
        { pattern: "src/promo/", owners: ["@aokafor", "@halyard/checkout"] },
        { pattern: "src/payments/", owners: ["@halyard/payments", "@halyard/checkout"] },
    ],
    "halyard/payments": [
        { pattern: "*", owners: ["@halyard/payments"] },
        { pattern: "src/psp/", owners: ["@kim-j", "@halyard/payments"] },
    ],
    "halyard/ledger": [{ pattern: "*", owners: ["@halyard/payments"] }],
    "halyard/search": [
        { pattern: "*", owners: ["@halyard/discovery"] },
        { pattern: "src/rerank/", owners: ["@sgupta"] },
    ],
    "halyard/embeddings": [{ pattern: "*", owners: ["@halyard/discovery"] }],
    "halyard/inventory": [
        { pattern: "*", owners: ["@halyard/fulfillment"] },
        { pattern: "src/catalog/", owners: ["@hlarsen", "@halyard/fulfillment"] },
    ],
    "halyard/pricing": [{ pattern: "*", owners: ["@halyard/checkout"] }],
    "halyard/notifications": [{ pattern: "*", owners: ["@halyard/growth"] }],
    "halyard/edge": [{ pattern: "*", owners: ["@halyard/platform"] }],
    "halyard/reporting": [
        { pattern: "*", owners: ["@halyard/data"] },
        { pattern: "src/jobs/", owners: ["@ivolkov", "@halyard/data"] },
    ],
    "halyard/flags": [
        { pattern: "*", owners: ["@halyard/platform"] },
        { pattern: "flags/search/", owners: ["@halyard/discovery"] },
        { pattern: "flags/payments/", owners: ["@halyard/payments"] },
        { pattern: "flags/checkout/", owners: ["@halyard/checkout"] },
    ],
};

export const FLAGS: FeatureFlag[] = [
    {
        key: "search.semantic_rerank",
        service: "search-api",
        description: "Rerank search results with the embeddings model",
    },
    {
        key: "payments.psp_failover",
        service: "payments-svc",
        description: "Route card charges to the secondary processor",
    },
    {
        key: "checkout.express_pay",
        service: "checkout-api",
        description: "Show the express pay button",
    },
    {
        key: "reporting.stock_backfill",
        service: "reporting-etl",
        description: "Run the stock_movements history backfill",
    },
];

export interface PastIncidentRecord {
    id: string;
    title: string;
    service: string;
    signal: SignalKind;
    occurredAt: string;
    rootCause: string;
    resolution: string;
    /** Distinctive words from the incident's log patterns, matched against new ones. */
    terms: string[];
}

/** A small, fixed incident history. A real one would come from Rootly's incident records. */
export const PAST_INCIDENTS: PastIncidentRecord[] = [
    {
        id: "INC-2291",
        title: "checkout-api 5xx after cart refactor",
        service: "checkout-api",
        signal: "errors",
        occurredAt: "2026-09-14T16:20:00Z",
        rootCause:
            "A cart refactor read a field that older carts did not have and threw a TypeError.",
        resolution: "Rolled back the deploy, then shipped the fix with a test for legacy carts.",
        terms: ["typeerror", "cart", "promo"],
    },
    {
        id: "INC-2307",
        title: "Paybridge latency spike during their maintenance",
        service: "payments-svc",
        signal: "errors",
        occurredAt: "2026-10-02T03:10:00Z",
        rootCause: "Paybridge ran unannounced maintenance and returned 503s for 25 minutes.",
        resolution: "Enabled payments.psp_failover until Paybridge recovered.",
        terms: ["paybridge", "503", "timeout"],
    },
    {
        id: "INC-2340",
        title: "search-api slow after rerank experiment",
        service: "search-api",
        signal: "latency",
        occurredAt: "2026-10-21T18:45:00Z",
        rootCause: "An experiment sent every query through the embeddings reranker.",
        resolution:
            "Turned the experiment flag back down and added a capacity check to the rollout.",
        terms: ["rerank", "embeddings"],
    },
    {
        id: "INC-2352",
        title: "inventory-svc pods OOMKilled",
        service: "inventory-svc",
        signal: "saturation",
        occurredAt: "2026-08-07T11:05:00Z",
        rootCause: "A report endpoint loaded whole tables into memory.",
        resolution: "Raised the memory limit for the night, then paginated the query.",
        terms: ["oomkilled", "heap", "memory"],
    },
    {
        id: "INC-2368",
        title: "checkout-api slow during inventory-db vacuum",
        service: "checkout-api",
        signal: "latency",
        occurredAt: "2026-11-03T09:30:00Z",
        rootCause:
            "A manual VACUUM FULL on inventory-db locked stock tables during business hours.",
        resolution: "Cancelled the vacuum and moved database maintenance to the weekend window.",
        terms: ["inventory", "reservation", "pool", "stock"],
    },
];

export interface ServiceMetricsOptions {
    from: number;
    to: number;
    stepMin: number;
    overrides?: Partial<Record<string, Partial<SeriesSpec>>>;
}

const NOISE: Record<MetricSuffix, number> = {
    http_5xx_rate: 0.25,
    latency_p99: 0.06,
    rps: 0.04,
    cpu: 0.05,
    memory_rss: 0.01,
};

/**
 * Builds the standard series for a service and its dependency calls. `overrides` is keyed
 * by metric key and can replace any part of the series spec, usually `effects`.
 */
export function serviceMetrics(
    clock: Clock,
    name: string,
    options: ServiceMetricsOptions,
): MetricSeries[] {
    const def = SERVICES.find((s) => s.name === name);
    const baseline = BASELINES[name];
    if (!def || !baseline) throw new Error(`Unknown service ${name}`);
    return def.metrics.map((metric) => {
        const suffix = metric.key.split(".").at(-1) as string;
        const isDependency = metric.key.includes(".dep.");
        const base = isDependency
            ? suffix === "latency_p99"
                ? Math.round(baseline.latency_p99 * 0.45)
                : 0.05
            : baseline[suffix as MetricSuffix];
        const spec: SeriesSpec = {
            def: metric,
            service: name,
            from: options.from,
            to: options.to,
            stepMin: options.stepMin,
            base,
            noise: isDependency
                ? suffix === "latency_p99"
                    ? 0.07
                    : 0.3
                : NOISE[suffix as MetricSuffix],
            daily: suffix === "rps" || suffix === "cpu" ? 0.12 : 0,
            floor: 0,
            ceil: metric.unit === "%" ? 100 : undefined,
            ...options.overrides?.[metric.key],
        };
        return buildSeries(clock, spec);
    });
}
