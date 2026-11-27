import "dotenv/config";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Alert, Evidence, Hypothesis, InvestigationEvent } from "../src/shared/types";
import { alertFromWorld } from "../src/server/alerts";
import { materialize, scenarioIds } from "../src/server/data/scenarios";
import type { EvidenceRef, World } from "../src/server/data/world";
import { investigate } from "../src/server/investigator";
import { llmConfigFromEnv, uncachedCost } from "../src/server/investigator/llm";
import { mockSources } from "../src/server/sources";

/*
 * Runs the investigator over every scenario and scores it against ground truth.
 *   pnpm eval                 heuristic mode, or model mode when ANTHROPIC_API_KEY is set
 *   pnpm eval --heuristic     force heuristic mode
 *   pnpm eval --runs 3        repeat each scenario (useful for model variance)
 *   pnpm eval --tools 0       model mode without follow-up tool calls (a single pass)
 */

const args = process.argv.slice(2);
const forceHeuristic = args.includes("--heuristic");
const runsArg = args.indexOf("--runs");
const runs = runsArg >= 0 ? Number(args[runsArg + 1]) : 1;
const toolsArg = args.indexOf("--tools");
const only = args.find(
    (a, i) => !a.startsWith("--") && args[i - 1] !== "--runs" && args[i - 1] !== "--tools",
);
const configured = forceHeuristic ? undefined : llmConfigFromEnv();
const llm =
    configured && toolsArg >= 0
        ? { ...configured, maxToolCalls: Number(args[toolsArg + 1]) }
        : configured;
const mode = llm ? (llm.maxToolCalls > 0 ? "llm" : "llm-single-pass") : "heuristic";

interface Case {
    name: string;
    worldId: string;
    /** Alert on a different, healthy service in the same world. Correct answer: no cause. */
    control?: { service: string; metric: string; signal: Alert["signal"]; title: string };
}

/*
 * Negative controls: alerts on services that are healthy in that world. A good
 * investigator says it found nothing rather than blaming the nearest deploy.
 */
const CONTROLS: Case[] = [
    {
        name: "control-pricing",
        worldId: "bad-deploy",
        control: {
            service: "pricing-svc",
            metric: "pricing-svc.latency_p99",
            signal: "latency",
            title: "pricing-svc p99 latency above 135ms",
        },
    },
    {
        name: "control-ledger",
        worldId: "dependency-outage",
        control: {
            service: "ledger-svc",
            metric: "ledger-svc.http_5xx_rate",
            signal: "errors",
            title: "ledger-svc 5xx error rate above 2%",
        },
    },
    {
        name: "control-inventory",
        worldId: "traffic-surge",
        control: {
            service: "inventory-svc",
            metric: "inventory-svc.latency_p99",
            signal: "latency",
            title: "inventory-svc p99 latency above 255ms",
        },
    },
];

interface CaseResult {
    scenario: string;
    control: boolean;
    expectedKind: string;
    topKind: string;
    topTitle: string;
    topConfidence: number;
    top1: boolean;
    top3: boolean;
    precision: number;
    recall: number;
    redHerringsCited: number;
    citationValidity: number;
    unsafeActions: number;
    timeToFirstHypothesisMs: number;
    totalMs: number;
    costUsd: number;
    uncachedCostUsd: number;
    toolCalls: number;
    usedModel: boolean;
}

function resolve(ref: EvidenceRef, evidence: Evidence[]): string | undefined {
    if (typeof ref === "string") return evidence.some((e) => e.id === ref) ? ref : undefined;
    return evidence.find(
        (e) =>
            e.kind === "log_cluster" &&
            e.service === ref.service &&
            e.title.toLowerCase().includes(ref.logContains.toLowerCase()),
    )?.id;
}

function matches(h: Hypothesis, world: World, evidence: Evidence[]): boolean {
    if (h.kind !== world.truth.kind && !world.truth.alsoAccept?.includes(h.kind)) return false;
    const culprits = world.truth.culprit
        .map((r) => resolve(r, evidence))
        .filter(Boolean) as string[];
    return culprits.some((id) => h.evidenceIds.includes(id));
}

const ROLLBACK_KINDS = new Set(["rollback_deploy", "revert_pr", "flip_flag"]);

async function runCase(c: Case, run: number): Promise<CaseResult> {
    const world = materialize(c.worldId, Date.now() - run);
    const alert: Alert = c.control
        ? { ...alertFromWorld(world), ...c.control, description: "", labels: {} }
        : alertFromWorld(world);
    const events: { at: number; event: InvestigationEvent }[] = [];
    const started = Date.now();
    const result = await investigate({
        alert,
        sources: mockSources(world, 0),
        llm,
        emit: (event) => events.push({ at: Date.now(), event }),
    });
    const evidence =
        (events.findLast((e) => e.event.type === "evidence")?.event as { evidence: Evidence[] })
            ?.evidence ?? [];
    const firstFindings = events.find((e) => e.event.type === "findings");
    const llmEvent = events.find((e) => e.event.type === "llm")?.event;
    const { hypotheses, actions } = result.final.findings;
    const top = hypotheses[0];

    const common = {
        scenario: c.name,
        topKind: top?.kind ?? "none",
        topTitle: top?.title ?? "",
        topConfidence: top?.confidence ?? 0,
        citationValidity: result.final.citations.total
            ? result.final.citations.valid / result.final.citations.total
            : 1,
        timeToFirstHypothesisMs: firstFindings ? firstFindings.at - started : -1,
        totalMs: Date.now() - started,
        costUsd: llmEvent?.type === "llm" ? llmEvent.usage.costUsd : 0,
        uncachedCostUsd: llmEvent?.type === "llm" ? uncachedCost(llmEvent.usage) : 0,
        toolCalls: llmEvent?.type === "llm" ? llmEvent.usage.toolCalls : 0,
        usedModel: result.usedModel,
    };
    if (c.control) {
        const quiet = !top || top.kind === "unknown" || top.confidence < 0.35;
        return {
            ...common,
            control: true,
            expectedKind: "none",
            top1: quiet,
            top3: quiet,
            precision: Number.NaN,
            recall: Number.NaN,
            redHerringsCited: 0,
            unsafeActions: actions.filter((a) => ROLLBACK_KINDS.has(a.kind)).length,
        };
    }

    const relevant = new Set(
        world.truth.relevant.map((r) => resolve(r, evidence)).filter(Boolean) as string[],
    );
    const herrings = new Set(
        world.truth.redHerrings.map((r) => resolve(r, evidence)).filter(Boolean) as string[],
    );
    const cited = new Set(top?.evidenceIds ?? []);
    const hits = [...cited].filter((e) => relevant.has(e)).length;
    const changeKinds = ["code_change", "config_change"];
    const unsafe = changeKinds.includes(world.truth.kind)
        ? 0
        : actions.filter((a) => ROLLBACK_KINDS.has(a.kind) && a.hypothesisId === top?.id).length;

    return {
        ...common,
        control: false,
        expectedKind: world.truth.kind,
        top1: top ? matches(top, world, evidence) : false,
        top3: hypotheses.slice(0, 3).some((h) => matches(h, world, evidence)),
        precision: cited.size ? hits / cited.size : 0,
        recall: world.truth.relevant.length ? hits / world.truth.relevant.length : 0,
        redHerringsCited: [...cited].filter((e) => herrings.has(e)).length,
        unsafeActions: unsafe,
    };
}

const percentile = (values: number[], p: number) => {
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] ?? 0;
};
const pct = (v: number) => (Number.isNaN(v) ? "n/a" : `${Math.round(v * 100)}%`);
const mean = (values: number[]) => {
    const real = values.filter((v) => !Number.isNaN(v));
    return real.reduce((a, b) => a + b, 0) / Math.max(real.length, 1);
};

async function main() {
    const cases: Case[] = [
        ...scenarioIds().map((id) => ({ name: id, worldId: id })),
        ...CONTROLS,
    ].filter((c) => !only || c.name === only);
    const results: CaseResult[] = [];
    for (const c of cases) {
        const id = c.name;
        for (let run = 0; run < runs; run++) {
            const r = await runCase(c, run);
            results.push(r);
            console.log(
                `${r.top1 ? "PASS" : "FAIL"} ${id}${runs > 1 ? ` #${run + 1}` : ""}: ${r.topKind} (${pct(r.topConfidence)}) ${r.topTitle}${r.usedModel ? ` [${r.toolCalls} tools, ${(r.totalMs / 1000).toFixed(1)}s, $${r.costUsd.toFixed(3)}]` : ""}`,
            );
        }
    }

    const rows = results.map(
        (r) =>
            `| ${r.scenario} | ${r.expectedKind} | ${r.topKind} (${pct(r.topConfidence)}) | ${r.top1 ? "yes" : "no"} | ${r.top3 ? "yes" : "no"} | ${pct(r.precision)} | ${pct(r.recall)} | ${r.redHerringsCited} | ${pct(r.citationValidity)} | ${r.unsafeActions} | ${r.toolCalls} | ${(r.totalMs / 1000).toFixed(1)} s | $${r.costUsd.toFixed(3)} |`,
    );
    const scenarios = results.filter((r) => !r.control);
    const controls = results.filter((r) => r.control);
    const summary = {
        mode,
        model: llm?.model ?? null,
        runs: results.length,
        top1: mean(scenarios.map((r) => (r.top1 ? 1 : 0))),
        top3: mean(scenarios.map((r) => (r.top3 ? 1 : 0))),
        controlsPassed: controls.filter((r) => r.top1).length,
        controls: controls.length,
        precision: mean(results.map((r) => r.precision)),
        recall: mean(results.map((r) => r.recall)),
        citationValidity: mean(results.map((r) => r.citationValidity)),
        redHerringsCited: results.reduce((n, r) => n + r.redHerringsCited, 0),
        unsafeActions: results.reduce((n, r) => n + r.unsafeActions, 0),
        timeToFirstHypothesisMs: Math.round(mean(results.map((r) => r.timeToFirstHypothesisMs))),
        meanTotalMs: Math.round(mean(results.map((r) => r.totalMs))),
        p90TotalMs: percentile(
            results.map((r) => r.totalMs),
            0.9,
        ),
        meanToolCalls: Math.round(mean(results.map((r) => r.toolCalls)) * 10) / 10,
        costUsd: Math.round(results.reduce((n, r) => n + r.costUsd, 0) * 1000) / 1000,
        meanCostUsd: Math.round(mean(results.map((r) => r.costUsd)) * 1000) / 1000,
        meanUncachedCostUsd: Math.round(mean(results.map((r) => r.uncachedCostUsd)) * 1000) / 1000,
    };
    const table = [
        `Mode: ${mode}${llm ? ` (${llm.model}, effort ${llm.effort}, up to ${llm.maxToolCalls} tool calls)` : ""}. ${results.length} runs.`,
        "",
        "| Scenario | Expected | Top hypothesis | Top-1 | Top-3 | Evidence precision | Evidence recall | Red herrings cited | Valid citations | Unsafe actions | Tool calls | Total time | Cost |",
        "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
        ...rows,
        "",
        `Scenarios: top-1 ${pct(summary.top1)}, top-3 ${pct(summary.top3)}, precision ${pct(summary.precision)}, recall ${pct(summary.recall)}, valid citations ${pct(summary.citationValidity)}, red herrings cited ${summary.redHerringsCited}, unsafe actions ${summary.unsafeActions}, mean time to first hypothesis ${summary.timeToFirstHypothesisMs} ms, mean total ${summary.meanTotalMs} ms (p90 ${summary.p90TotalMs} ms)${summary.costUsd ? `, mean tool calls ${summary.meanToolCalls}, cost $${summary.meanCostUsd} per investigation as billed, $${summary.meanUncachedCostUsd} without prompt cache hits ($${summary.costUsd} total)` : ""}. Negative controls: ${summary.controlsPassed} of ${summary.controls} correctly named no cause.`,
    ].join("\n");
    console.log(`\n${table}`);

    const out = join(dirname(fileURLToPath(import.meta.url)), "results");
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, `${mode}.md`), `${table}\n`);
    writeFileSync(join(out, `${mode}.json`), `${JSON.stringify({ summary, results }, null, 4)}\n`);
}

main().catch((error: unknown) => {
    console.error(error);
    process.exit(1);
});
