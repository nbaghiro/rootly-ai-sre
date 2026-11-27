import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { num, plural } from "../../shared/text";
import type {
    Alert,
    DependencyEvidence,
    Evidence,
    MetricEvidence,
    ScoreFactor,
} from "../../shared/types";
import type { Sources } from "../sources";
import { ownersFor } from "./codeowners";
import { logClusterEvidence, scoreDeploy, type Gathered, type MetricScan } from "./gather";
import { dependencyEvidenceId, metricEvidenceId } from "./ids";
import { clusterLogs } from "./logClusters";
import { detectOnset } from "./onset";
import { relativeTime, renderEvidence } from "./prompt";
import { alignmentFactor, formatGap, magnitudeFactor, round } from "./scoring";

const MINUTE = 60_000;
const MAX_DEPLOY_HOURS = 72;

/** A failure the model can act on, such as an unknown service name. */
export class ToolError extends Error {}

export interface ToolOutcome {
    /** What the model reads as the tool result. */
    content: string;
    /** Evidence added to the investigation, citable by ID from now on. */
    added: Evidence[];
    /** One line for the agent trace. */
    summary: string;
}

const inputs = {
    fetch_logs: z.strictObject({
        service: z.string().describe("Service name from the catalog"),
        contains: z
            .string()
            .nullable()
            .describe("Only lines containing this text, case-insensitive. null for all lines"),
    }),
    fetch_metrics: z.strictObject({
        service: z.string().describe("Service name from the catalog"),
    }),
    check_dependency: z.strictObject({
        name: z
            .string()
            .describe("A service or datastore name, e.g. inventory-svc or inventory-db"),
    }),
    list_deploys: z.strictObject({
        service: z.string().nullable().describe("Only deploys of this service. null for all"),
        hours_before_onset: z
            .number()
            .describe(`How far back from the onset to look, 1 to ${MAX_DEPLOY_HOURS}`),
    }),
    get_code_owners: z.strictObject({
        repo: z.string().describe("Repository, e.g. halyard/checkout-api"),
        path: z.string().describe("File path inside the repository"),
    }),
};

export type ToolName = keyof typeof inputs;

const descriptions: Record<ToolName, string> = {
    fetch_logs:
        "Fetch and cluster logs for one service over the investigation window (90 minutes before the onset to the alert). The evidence pack only has logs for the alerting service and its direct dependencies; call this when the cause may be in another service, such as a second consumer of a shared database or a job that runs beside the alerting service.",
    fetch_metrics:
        "Scan every metric of one service over the lookback (errors, latency, request rate, CPU, memory and its calls to each dependency) and report which moved and when. Call this to check whether a service you suspect changed behaviour at the onset.",
    check_dependency:
        "List every service in the catalog that depends on a given service or datastore, with how each one's calls to it and its own request rate changed at the onset. Call this when a dependency is degraded but nothing in the pack explains why, to find what else is putting load on it.",
    list_deploys:
        "List production deploys (with their pull requests and diffs) further back than the evidence pack, which covers 3 hours before the onset, or 12 hours for saturation alerts. Call this for changes that could act late: scheduled jobs, flags turned on after a deploy, leaks.",
    get_code_owners:
        "Resolve the owners of a file from the repository's CODEOWNERS, plus the on-call engineer for the owning team. Call this before suggesting who to page for a change in a repository that is not the alerting service's.",
};

export const TOOL_DEFINITIONS: Anthropic.Beta.BetaTool[] = (Object.keys(inputs) as ToolName[]).map(
    (name) => {
        const schema = z.toJSONSchema(inputs[name]) as Record<string, unknown>;
        delete schema.$schema;
        return {
            name,
            description: descriptions[name],
            input_schema: { ...schema, type: "object" },
            strict: true,
            eager_input_streaming: true,
        };
    },
);

export function isToolName(name: string): name is ToolName {
    return name in inputs;
}

/** Describes a call for the trace before it runs, e.g. `fetch_logs reporting-etl`. */
export function describeCall(name: string, input: unknown): string {
    const parsed = isToolName(name) ? inputs[name].safeParse(input) : undefined;
    if (!parsed?.success) return name;
    return `${name} ${Object.values(parsed.data)
        .filter((v) => v !== null && v !== "")
        .join(" ")}`;
}

/**
 * Runs the investigator's follow-up tools against the same sources the first pass used.
 * Every item a tool returns is scored by the first pass's rules, given a stable ID and
 * appended to the gathered evidence, so citation checks treat it like any other item.
 */
export class Toolbox {
    constructor(
        private readonly alert: Alert,
        private readonly sources: Sources,
        private readonly gathered: Gathered,
    ) {}

    async run(name: string, input: unknown): Promise<ToolOutcome> {
        if (!isToolName(name)) throw new ToolError(`Unknown tool ${name}`);
        const parsed = inputs[name].safeParse(input);
        if (!parsed.success) {
            throw new ToolError(`Invalid input for ${name}: ${parsed.error.issues[0]?.message}`);
        }
        switch (name) {
            case "fetch_logs":
                return this.fetchLogs(parsed.data as z.infer<(typeof inputs)["fetch_logs"]>);
            case "fetch_metrics":
                return this.fetchMetrics(parsed.data as z.infer<(typeof inputs)["fetch_metrics"]>);
            case "check_dependency":
                return this.checkDependency(
                    parsed.data as z.infer<(typeof inputs)["check_dependency"]>,
                );
            case "list_deploys":
                return this.listDeploys(parsed.data as z.infer<(typeof inputs)["list_deploys"]>);
            case "get_code_owners":
                return this.codeOwners(parsed.data as z.infer<(typeof inputs)["get_code_owners"]>);
        }
    }

    private requireService(name: string) {
        const service = this.sources.catalog.service(name);
        if (!service) {
            const known = this.sources.catalog
                .services()
                .map((s) => s.name)
                .join(", ");
            throw new ToolError(`No service named ${name}. Services in the catalog: ${known}`);
        }
        return service;
    }

    /** Adds new items to the investigation and renders every returned item for the model. */
    private admit(items: Evidence[], tool: string): { added: Evidence[]; text: string } {
        const byId = new Map(this.gathered.evidence.map((e) => [e.id, e]));
        const added: Evidence[] = [];
        const lines: string[] = [];
        const firedAt = Date.parse(this.alert.firedAt);
        for (const item of items) {
            const existing = byId.get(item.id);
            if (existing) {
                lines.push(`[${item.id}] already in the evidence pack`);
                continue;
            }
            const fetched = { ...item, fetchedBy: tool };
            this.gathered.evidence.push(fetched);
            byId.set(fetched.id, fetched);
            added.push(fetched);
            lines.push(renderEvidence(fetched, firedAt));
        }
        return { added, text: lines.join("\n\n") };
    }

    private async fetchLogs(input: z.infer<(typeof inputs)["fetch_logs"]>): Promise<ToolOutcome> {
        const service = this.requireService(input.service);
        const range = this.gathered.logRange;
        const lines = await this.sources.observability.queryLogs({
            services: [service.name],
            range,
        });
        const needle = input.contains?.toLowerCase();
        const matching = needle
            ? lines.filter((l) => l.message.toLowerCase().includes(needle))
            : lines;
        if (matching.length === 0) {
            return {
                content: `No log lines for ${service.name}${needle ? ` containing "${input.contains}"` : ""} in the window.`,
                added: [],
                summary: "No matching lines",
            };
        }
        const clusters = clusterLogs(matching, range);
        const shown = clusters.filter((c) => c.level !== "debug").slice(0, 6);
        const { added, text } = this.admit(shown.map(logClusterEvidence), "fetch_logs");
        const window = `${formatGap((range.end - range.start) / MINUTE)} window`;
        return {
            content: `${plural(matching.length, "line")} from ${service.name} in the ${window}, ${plural(clusters.length, "pattern")}. Top patterns:\n\n${text}`,
            added,
            summary: `${plural(matching.length, "line")} in ${plural(clusters.length, "pattern")}; ${added.length} new evidence`,
        };
    }

    private async scan(keys: string[]): Promise<MetricScan[]> {
        const slow = this.alert.signal === "saturation";
        const series = await this.sources.observability.getSeries(keys, this.gathered.lookback);
        return series.map((s) => ({
            key: s.key,
            label: s.label,
            unit: s.unit,
            service: s.service,
            onset: detectOnset(s.points, slow && s.unit === "MB" ? "trend" : "level"),
        }));
    }

    private metricItem(scan: MetricScan): MetricEvidence {
        const at = Date.parse(scan.onset.at as string);
        const alignment = alignmentFactor(at, this.gathered.onsetAt, this.gathered.tauMin);
        const magnitude = magnitudeFactor(scan.onset.changeRatio, scan.onset.zScore);
        const own = scan.service === this.alert.service ? 1 : 0.6;
        return {
            id: metricEvidenceId(scan.key),
            kind: "metric",
            title: `${scan.key} ${scan.onset.changeRatio >= 1 ? "rose" : "fell"} ${num(scan.onset.baseline)} → ${num(scan.onset.peak)} ${scan.unit}`,
            service: scan.service,
            at: scan.onset.at as string,
            score: round(own * (0.5 * alignment.value + 0.5 * magnitude.value)),
            factors: [alignment, magnitude],
            metric: scan.key,
            onset: scan.onset,
        };
    }

    private dependencyItem(
        consumer: string,
        target: string,
        scans: MetricScan[],
    ): DependencyEvidence {
        const first = Math.min(...scans.map((s) => Date.parse(s.onset.at as string)));
        const strongest = scans.reduce((a, b) =>
            b.onset.changeRatio > a.onset.changeRatio ? b : a,
        );
        const factors: ScoreFactor[] = [
            alignmentFactor(first, this.gathered.onsetAt, this.gathered.tauMin),
            magnitudeFactor(strongest.onset.changeRatio, strongest.onset.zScore),
        ];
        return {
            id: dependencyEvidenceId(consumer, target),
            kind: "dependency",
            title: `${consumer} calls to ${target} degraded: ${strongest.label} ${num(strongest.onset.baseline)} → ${num(strongest.onset.peak)}`,
            service: consumer,
            at: new Date(first).toISOString(),
            score: round(
                0.5 * (factors[0] as ScoreFactor).value + 0.5 * (factors[1] as ScoreFactor).value,
            ),
            factors,
            target,
            metrics: scans.map((s) => ({ key: s.key, onset: s.onset })),
        };
    }

    private moved(scan: MetricScan): boolean {
        return scan.onset.detected && Boolean(scan.onset.at);
    }

    private describeScan(scan: MetricScan): string {
        const firedAt = Date.parse(this.alert.firedAt);
        if (!this.moved(scan)) return `${scan.key}: no change in the lookback`;
        return `${scan.key}: ${num(scan.onset.baseline)} → ${num(scan.onset.peak)} ${scan.unit} from ${relativeTime(scan.onset.at as string, firedAt)}`;
    }

    private async fetchMetrics(
        input: z.infer<(typeof inputs)["fetch_metrics"]>,
    ): Promise<ToolOutcome> {
        const service = this.requireService(input.service);
        const scans = await this.scan(service.metrics.map((m) => m.key));
        if (scans.length === 0) {
            return {
                content: `No metrics recorded for ${service.name} in the lookback.`,
                added: [],
                summary: "No series",
            };
        }
        const items: Evidence[] = scans
            .filter((s) => this.moved(s) && !s.key.includes(".dep."))
            .map((s) => this.metricItem(s));
        for (const target of service.dependsOn) {
            const depScans = scans.filter(
                (s) =>
                    s.key.startsWith(`${service.name}.dep.${target}.`) &&
                    this.moved(s) &&
                    s.onset.changeRatio > 1,
            );
            if (depScans.length) items.push(this.dependencyItem(service.name, target, depScans));
        }
        const { added, text } = this.admit(items, "fetch_metrics");
        return {
            content: [
                `Series for ${service.name}:`,
                ...scans.map((s) => `- ${this.describeScan(s)}`),
                text ? `\nCitable evidence:\n\n${text}` : "",
            ].join("\n"),
            added,
            summary: `${scans.filter((s) => this.moved(s)).length} of ${plural(scans.length, "series", "series")} moved`,
        };
    }

    private async checkDependency(
        input: z.infer<(typeof inputs)["check_dependency"]>,
    ): Promise<ToolOutcome> {
        const services = this.sources.catalog.services();
        const consumers = services.filter((s) => s.dependsOn.includes(input.name));
        const own = this.sources.catalog.service(input.name);
        if (consumers.length === 0 && !own) {
            throw new ToolError(
                `Nothing in the catalog is named ${input.name} or depends on it. Dependencies in the catalog: ${[
                    ...new Set(services.flatMap((s) => s.dependsOn)),
                ].join(", ")}`,
            );
        }
        const keys = [
            ...consumers.flatMap((c) => [
                `${c.name}.rps`,
                `${c.name}.dep.${input.name}.latency_p99`,
                `${c.name}.dep.${input.name}.error_rate`,
            ]),
            ...(own
                ? [`${own.name}.rps`, `${own.name}.latency_p99`, `${own.name}.http_5xx_rate`]
                : []),
        ];
        const scans = await this.scan(keys);
        const items: Evidence[] = [];
        const lines: string[] = [
            `Depends on ${input.name}: ${consumers.map((c) => c.name).join(", ") || "nothing in the catalog"}.`,
        ];
        for (const consumer of consumers) {
            const depScans = scans.filter(
                (s) =>
                    s.key.startsWith(`${consumer.name}.dep.${input.name}.`) &&
                    this.moved(s) &&
                    s.onset.changeRatio > 1,
            );
            if (depScans.length)
                items.push(this.dependencyItem(consumer.name, input.name, depScans));
            const rps = scans.find((s) => s.key === `${consumer.name}.rps`);
            if (rps && this.moved(rps)) items.push(this.metricItem(rps));
            const mine = scans.filter((s) => s.service === consumer.name);
            lines.push(
                `${consumer.name} (${consumer.team}, ${consumer.repo}):`,
                ...(mine.length ? mine.map((s) => `- ${this.describeScan(s)}`) : ["- no data"]),
            );
        }
        if (own) {
            const mine = scans.filter((s) => s.service === own.name && !s.key.includes(".dep."));
            for (const s of mine) if (this.moved(s)) items.push(this.metricItem(s));
            lines.push(`${own.name} itself:`, ...mine.map((s) => `- ${this.describeScan(s)}`));
        }
        const { added, text } = this.admit(items, "check_dependency");
        return {
            content: [...lines, text ? `\nCitable evidence:\n\n${text}` : ""].join("\n"),
            added,
            summary: `${plural(consumers.length, "consumer")} of ${input.name}; ${added.length} new evidence`,
        };
    }

    private async listDeploys(
        input: z.infer<(typeof inputs)["list_deploys"]>,
    ): Promise<ToolOutcome> {
        if (input.service) this.requireService(input.service);
        const hours = Math.max(1, Math.min(MAX_DEPLOY_HOURS, Math.round(input.hours_before_onset)));
        const g = this.gathered;
        const range = {
            start: g.onsetAt - hours * 60 * MINUTE,
            end: Date.parse(this.alert.firedAt),
        };
        const deploys = await this.sources.github.listDeploys(
            range,
            input.service ? [input.service] : undefined,
        );
        if (deploys.length === 0) {
            return {
                content: `No production deploys${input.service ? ` of ${input.service}` : ""} in the ${hours}h before the onset.`,
                added: [],
                summary: "No deploys",
            };
        }
        const items: Evidence[] = [];
        for (const deploy of deploys) {
            const prs = await this.sources.github.getPullRequests(deploy.repo, deploy.prNumbers);
            const scored = scoreDeploy(
                deploy,
                prs,
                g.onsetAt,
                g.onsetDetected,
                g.tauMin,
                g.serviceContext,
                g.implicated,
                g.stopTokens,
            );
            items.push(scored.deploy, ...scored.prs);
            if (!g.codeowners.has(deploy.repo)) {
                g.codeowners.set(deploy.repo, await this.sources.github.getCodeowners(deploy.repo));
            }
        }
        const { added, text } = this.admit(items, "list_deploys");
        return {
            content: `${plural(deploys.length, "deploy")} in the ${hours}h before the onset:\n\n${text}`,
            added,
            summary: `${plural(deploys.length, "deploy")}; ${added.length} new evidence`,
        };
    }

    private async codeOwners(
        input: z.infer<(typeof inputs)["get_code_owners"]>,
    ): Promise<ToolOutcome> {
        const rules = await this.sources.github.getCodeowners(input.repo);
        if (rules.length === 0) throw new ToolError(`No CODEOWNERS found for ${input.repo}`);
        this.gathered.codeowners.set(input.repo, rules);
        const owners = ownersFor(rules, input.path);
        const teams = this.sources.catalog.teams();
        const lines = owners.map((handle) => {
            const team = teams.find((t) => t.handle === handle);
            return team ? `${handle} (on call: ${team.onCall})` : handle;
        });
        return {
            content: `Owners of ${input.path} in ${input.repo}: ${lines.join(", ") || "none"}`,
            added: [],
            summary: owners.join(", ") || "No owners",
        };
    }
}
