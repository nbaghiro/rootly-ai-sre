# AI SRE Investigator

A small working prototype of an incident investigator. An alert arrives, the investigator gathers evidence from GitHub and observability data, ranks it, forms root-cause hypotheses that cite that evidence, and suggests what the on-call engineer should do next. Every step streams to an incident page as it happens.

The data sources are mocked. They describe a fictional online retailer, Halyard, with a handful of services, repos, deploys, metrics and logs. Five scenarios cover different kinds of incident, each with distractions, so the ranking has to do real work.

## Running it

Requires Node 20 or later and pnpm.

```sh
pnpm install
pnpm dev
```

Open http://localhost:8140. The API runs on 8141. Five alerts are seeded on start, and you can fire more with the **Alert** button (or press `C`).

Without an API key the investigator runs in **heuristic mode**: hypotheses come from deterministic scoring rules, and the UI labels them that way. To use Claude for the reasoning step, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`. The default model is `claude-opus-5-5` at `medium` effort; `ANTHROPIC_MODEL` and `ANTHROPIC_EFFORT` override them.

Other commands:

```sh
pnpm test          # unit and pipeline tests (vitest)
pnpm eval          # run every scenario against ground truth
pnpm lint          # eslint
pnpm typecheck     # tsc
pnpm format:check  # prettier
```

## Using it

The left column is the alert inbox. `J` and `K` move between alerts. Each incident page shows, from top to bottom:

- **Header and progress.** Severity, service, time since the alert fired, status, and whether the findings come from Claude or the heuristic rules. Below it, each pipeline step with its state and timing.
- **Most likely cause.** One sentence and a confidence, readable at a glance.
- **Signal.** The alerting metric around the detected onset, with deploys drawn as markers. The change implicated by the top hypothesis is highlighted. Tabs switch to related metrics that also moved, and the range toggle shows the full lookback.
- **Hypotheses.** Ranked, each with a confidence, a short explanation, evidence chips, and the observation that would disprove it. Chips open the underlying evidence: a PR diff with the files from stack traces marked, a log pattern with samples and stack frames, or a metric chart. Each hypothesis can be marked right or wrong.
- **Suggested actions.** Each tied to a hypothesis, with a risk level and a command to copy where one applies.
- **Who to page.** Resolved from CODEOWNERS, PR authors and the on-call rota.
- **Checked and ruled out.** Recent deploys and dependencies that were considered and why they were set aside.
- **Evidence.** Everything gathered, with its score. Opening an item shows how the score was built.
- **Agent trace** (`T`). Every tool call with its input, output summary and duration, plus model, token use and cost when Claude is used.

`R` re-runs an investigation, `D` toggles light and dark, and `?` lists the shortcuts.

## Scenarios

| Scenario            | Alert                          | What happened                                                                                                          | Distractions                                                                                                                            |
| ------------------- | ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `bad-deploy`        | checkout-api 5xx above 2%      | PR #1482 removed a null check in `applyPromo`; it shipped in deploy d-4821.                                            | The same deploy carried an unrelated PR. A search-api deploy landed 11 minutes earlier. A retry warning drifts upward.                  |
| `flag-rollout`      | search-api p99 above 930ms     | A flags-repo PR moved `search.semantic_rerank` from 10% to 100%, which saturated embeddings-svc.                       | embeddings-svc looks degraded on its own. A search-api code deploy ran 2.5 hours earlier, and checkout-api deployed 30 minutes earlier. |
| `dependency-outage` | payments-svc 5xx above 2%      | Paybridge, the external card processor, started timing out and returning 503s. No Halyard change caused it.            | A payments-svc deploy about 40 minutes before the onset, and a ledger-svc deploy shortly before it.                                     |
| `memory-leak`       | inventory-svc memory above 90% | PR #904 added an in-process cache keyed with `Date.now()`, so it never evicts. It shipped three days before the alert. | The most recent deploy is 2 hours old and innocent. Another deploy landed 4.5 hours before the culprit.                                 |
| `traffic-surge`     | checkout-api p99 above 720ms   | A marketing email drove traffic to 2.6x and the service hit its autoscaler ceiling.                                    | A flag rollout and a copy change on the same service in the previous two hours.                                                         |

The **Custom** tab fires an alert on any service in a scenario's data. Picking a healthy service is a useful check: the investigator should report that it found no clear cause.

### Webhook

`POST /api/webhooks/alert` accepts an Alertmanager payload or a small generic JSON body. It picks the scenario whose service and signal match, or the one named in `?scenario=`.

```sh
curl -X POST http://localhost:8141/api/webhooks/alert \
  -H 'content-type: application/json' \
  -d '{
    "version": "4",
    "status": "firing",
    "alerts": [{
      "status": "firing",
      "labels": { "alertname": "HighErrorRate", "service": "payments-svc", "severity": "critical" },
      "annotations": { "summary": "payments-svc 5xx error rate above 2%" }
    }]
  }'

curl -X POST 'http://localhost:8141/api/webhooks/alert?scenario=memory-leak' \
  -H 'content-type: application/json' \
  -d '{ "title": "inventory-svc memory above 90%", "service": "inventory-svc", "severity": "high" }'
```

The response includes the incident ID, and the incident appears in the inbox within a few seconds.

## How it works

Evidence gathering is deterministic. The model is used for one step: reasoning over evidence that has already been collected, scored and given stable IDs. This keeps the expensive and less predictable part small, makes every claim checkable, and lets the product work without a model at all.

```mermaid
flowchart LR
    A[Alert<br/>webhook or console] --> N[Normalize<br/>signal, lookback]
    N --> W[Find onset<br/>changepoint on alert metric]
    W --> M[Related metrics]
    W --> D[Deploys and PRs]
    W --> L[Log clusters]
    L --> C[Stack frames to PRs]
    M --> DEP[Dependency health]
    D --> S[Score evidence<br/>stable IDs]
    C --> S
    DEP --> S
    L --> S
    S --> H[Heuristic ranking<br/>shown immediately]
    S --> LLM[Claude<br/>structured output]
    H --> V[Verify citations]
    LLM --> V
    V --> ACT[Render actions<br/>from templates]
    ACT --> UI[Incident page<br/>via SSE]
```

1. **Normalize.** Webhook payloads become one alert shape with a service, a signal kind (errors, latency, saturation or availability) and a metric. The signal sets the lookback: three hours for errors and latency, seven days for saturation, because leaks and slow burns start long before they page anyone.
2. **Find the onset.** The alerting metric is fetched over the lookback and split at the point that best separates it into two levels (a two-sample t statistic over every split). For saturation metrics the same test runs on the smoothed rate of change, with restart drops removed, so a memory leak is dated from when growth started rather than from the last OOM kill. When no clear onset is found, timing evidence is discounted.
3. **Gather in parallel.** Related metrics for the service and its dependencies, production deploys around the onset with their PRs and diffs, and logs for the service and its internal dependencies. Logs are reduced to templates (numbers, IDs and hashes masked) and each template's rate before and after the onset is compared, so new and spiking patterns surface above routine noise.
4. **Match code paths.** Files named in stack traces of new errors are searched against recent PRs.
5. **Check dependencies.** A dependency is degraded when calls to it moved with the onset. If its own request rate jumped at the same time, it is marked as load-induced, a symptom rather than a cause.
6. **Score.** Each change is scored on timing relative to the onset, overlap with stack-trace files or with terms in new log patterns, and its relationship to the alerting service. A change after the onset scores close to zero. A change in a dependency whose calls look healthy is halved. Every score keeps its factors and notes, so the UI can show why something ranked where it did.
7. **Reason.** The heuristic ranker turns the top-scoring candidates (changes, degraded dependencies, traffic surges) into hypotheses and shows them straight away. With an API key, Claude then receives the alert, the window and the full evidence pack, including diffs and log samples, and returns ranked hypotheses, actions and ruled-out items through structured output. Its reasoning summary streams to the page while it works, and its findings replace the preliminary ones.
8. **Verify.** Citations to evidence IDs that do not exist are removed. A hypothesis left with no valid citations is marked unsupported, its confidence is capped and it moves to the bottom. A change hypothesis that cites no deploy or PR, or only changes that landed after the onset, is marked weak. The same checks run on heuristic output.
9. **Render actions.** The reasoner picks an action kind and the evidence it targets. Commands are rendered from templates using that evidence, so a rollback command always names a real deploy and a flag command always names a flag found in the cited change. Actions that need a target and do not have a valid one are dropped and noted in the trace.

The API keeps incidents in memory and applies each event with the same reducer the UI uses (`src/shared/reduce.ts`). The page subscribes over server-sent events and receives a snapshot first, so reconnecting or opening an incident mid-investigation shows the right state. The mock sources add about 350ms per call to resemble real API latency; `MOCK_SOURCE_LATENCY_MS=0` turns that off.

### Model call

`src/server/investigator/llm.ts` uses the Anthropic TypeScript SDK with streaming, adaptive thinking with summarized display, `output_config.effort`, and a Zod schema passed as structured output. It enables server-side refusal fallbacks. Refusals, truncation and schema mismatches raise errors; any model failure falls back to the heuristic findings and the page says why. Cost is computed from the usage the API returns.

### Code layout

```
src/shared/            types and the event reducer shared by API and UI
src/server/data/       Halyard catalogue, scenario worlds, series and log generators
src/server/sources/    GitHub, observability and catalog interfaces, with mock implementations
src/server/investigator/
    gather.ts          normalize, onset, parallel tool calls, scoring
    onset.ts           changepoint detection
    logClusters.ts     log templating and clustering
    scoring.ts         timing, overlap and service factors
    heuristics.ts      deterministic hypotheses
    llm.ts, prompt.ts  the model call and evidence pack
    verify.ts          citation verification
    actions.ts         command templates
    findings.ts        verification, actions and owners for either reasoner
src/server/app.ts      HTTP routes and SSE
src/web/               React UI
evals/run.ts           eval harness
```

## Evals

`pnpm eval` runs the investigator over every scenario and three negative controls, then scores the result against ground truth stored with each scenario (`truth` in `src/server/data/scenarios/*.ts`). Ground truth names the root-cause kind, the culprit evidence, the evidence that genuinely supports it and the red herrings.

- **Top-1 and top-3:** a hypothesis has the right kind and cites at least one culprit item.
- **Evidence precision and recall:** of the evidence the top hypothesis cites, how much is relevant, and how much of the relevant evidence it cites.
- **Red herrings cited:** distractors cited by the top hypothesis.
- **Valid citations:** share of cited IDs that exist in the gathered evidence, measured before verification removes the bad ones.
- **Unsafe actions:** rollbacks, reverts or flag flips suggested for the top hypothesis when the cause is not a change, or any of them on a negative control.
- **Negative controls:** alerts on healthy services in a scenario's data. They pass when the top hypothesis is "unknown" or below 35% confidence.
- **Time to first hypothesis:** from alert to the first findings event.

Results from a heuristic-mode run on this machine, with mock latency set to zero:

| Scenario          | Expected      | Top hypothesis      | Top-1 | Top-3 | Precision | Recall | Red herrings cited | Valid citations | Unsafe actions | Time to first hypothesis |
| ----------------- | ------------- | ------------------- | ----- | ----- | --------- | ------ | ------------------ | --------------- | -------------- | ------------------------ |
| bad-deploy        | code_change   | code_change (92%)   | yes   | yes   | 100%      | 100%   | 0                  | 100%            | 0              | 11 ms                    |
| flag-rollout      | config_change | config_change (77%) | yes   | yes   | 100%      | 100%   | 0                  | 100%            | 0              | 4 ms                     |
| dependency-outage | dependency    | dependency (92%)    | yes   | yes   | 100%      | 100%   | 0                  | 100%            | 0              | 3 ms                     |
| memory-leak       | code_change   | code_change (63%)   | yes   | yes   | 100%      | 100%   | 0                  | 100%            | 0              | 4 ms                     |
| traffic-surge     | capacity      | capacity (89%)      | yes   | yes   | 100%      | 100%   | 0                  | 100%            | 0              | 4 ms                     |
| control-pricing   | none          | unknown (20%)       | yes   | yes   | n/a       | n/a    | 0                  | 100%            | 0              | 1 ms                     |
| control-ledger    | none          | unknown (20%)       | yes   | yes   | n/a       | n/a    | 0                  | 100%            | 0              | 1 ms                     |
| control-inventory | none          | unknown (20%)       | yes   | yes   | n/a       | n/a    | 0                  | 100%            | 0              | 1 ms                     |

These numbers need context. I wrote the scoring rules and the scenarios together, so a perfect heuristic score shows the rules are consistent with the scenarios. It does not show that they generalize. The controls are the more meaningful part: the ledger control alerts on a service that deployed ten minutes before the alert, and the investigator still declines to blame that deploy because the metric shows no onset. The model run has not been recorded yet; `pnpm eval` with a key set writes `evals/results/llm.md`, and `--runs 3` repeats each case to show variance.

## Limitations

- All data is mocked. The scenario worlds are internally consistent, but five scenarios are a small sample, and the heuristics were tuned on them.
- Onset detection assumes one change per lookback window. Two overlapping incidents would be reported as one.
- Log clustering uses regex masking, which works for the structured messages here. Free-form logs from real services would need a learned template miner such as Drain.
- Code overlap matches file paths and shared terms. It does not read the diff for semantics; that is left to the model.
- Incidents and feedback live in memory and in `.data/feedback.jsonl`. Restarting the API clears them and seeds the five scenario alerts again.
- Actions are suggestions with commands to copy. Nothing is executed.
- The model has not been evaluated on these scenarios in this repository yet, so its quality is untested here.

## Taking it to production

- **Sources.** Replace the mock implementations behind `GitHubSource` and `ObservabilitySource` with adapters for GitHub (deployments API, PR files, CODEOWNERS), the deploy system, and the metrics and logs backends (Datadog, Prometheus, Loki, CloudWatch). The investigator only depends on those interfaces. Add caching and rate-limit handling per source, and time out a slow source without failing the investigation.
- **Service graph.** Build the dependency map from tracing data rather than a static catalogue, so dependency checks follow real call paths.
- **Durability.** Store incidents, events and evidence in Postgres, and run investigations on a queue so they survive restarts and can be retried. Keep the event log append-only; the UI already rebuilds state from it.
- **Trigger and delivery.** Deduplicate and group alerts before investigating, then post the headline and a link into the incident channel. Rootly's own incident objects would be the natural home for the findings.
- **Safety.** Keep actions as suggestions by default. Where automation is wanted, require explicit approval, check that the targeted deploy is still current, and log who ran what.
- **Data handling.** Redact secrets and personal data from logs before they reach the model, and record exactly what was sent for each investigation.
- **Observability of the investigator itself.** Trace each tool call and model call, and track latency, cost and verification failures per investigation.

## With more time

- Run the model eval with several repeats, compare effort levels, and decide whether the heuristic ranking should be passed to the model as priors or withheld to avoid anchoring it.
- Let the model request more evidence through tool calls (a wider window, another service's logs, a specific file) instead of a single pass over a fixed pack, with a budget on calls.
- Add scenarios that stress the design: two simultaneous changes, a database migration, a partial regional outage, a noisy flapping alert, and an incident whose cause is outside the data sources.
- Use a learned log template miner and compare log rates against the same hour on previous days.
- Show a live view of the alerting metric after the alert, so the page shows whether a mitigation worked.

## How it improves over time

- **Feedback on hypotheses.** Engineers mark each hypothesis right or wrong on the page. Each vote is written to `.data/feedback.jsonl` with the incident, the hypothesis and its evidence. In production these become labelled examples.
- **Postmortems as labels.** A resolved incident's postmortem names the cause and the fix. Mapping that back to the evidence the investigator gathered produces ground truth in the same shape the eval already uses, so real incidents can join the eval set.
- **Tuning the rules.** With labelled incidents, the scoring weights and thresholds can be fit to data instead of chosen by hand, and checked against the eval before release.
- **Prior incidents.** Index past incidents by service, symptom and log template. When a new alert matches, include the closest past incidents and their resolutions as evidence, so the investigator can say "this looks like the incident on 3 November, which was fixed by a rollback".
- **Regression testing.** Every change to prompts, models or rules runs against the growing eval set, with top-1 accuracy, citation validity, unsafe actions and cost tracked over time.
