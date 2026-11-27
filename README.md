# AI SRE Investigator

A small working prototype of an incident investigator. An alert arrives, the investigator gathers evidence from GitHub and observability data, ranks it, forms root-cause hypotheses that cite that evidence, and suggests what the on-call engineer should do next. When the first evidence pack shows a symptom but not its cause, Claude can ask for more evidence through a few bounded tool calls. Every step streams to an incident page as it happens.

The data sources are mocked. They describe a fictional online retailer, Halyard, with a handful of services, repos, deploys, metrics, logs and past incidents. Six scenarios cover different kinds of incident, each with distractions, so the ranking has to do real work.

I built this for the Rootly AI Product Engineer take-home (the AI SRE Investigator prompt).

## Running it

Requires Node 20 or later and pnpm.

```sh
pnpm install
pnpm dev
```

Open http://localhost:8140. The API runs on 8141. Six alerts are seeded on start, and you can fire more with the **Alert** button (or press `C`).

Without an API key the investigator runs in **heuristic mode**: hypotheses come from deterministic scoring rules, and the UI labels them that way. To use Claude for the reasoning step, copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`. The default model is `claude-opus-5-5` at `medium` effort with up to 4 follow-up tool calls; `ANTHROPIC_MODEL`, `ANTHROPIC_EFFORT` and `ANTHROPIC_MAX_TOOL_CALLS` override them (`0` gives a single model pass).

Other commands:

```sh
pnpm test          # unit and pipeline tests (vitest)
pnpm eval          # run every scenario against ground truth (--runs 3, --tools 0, --heuristic)
pnpm lint          # eslint
pnpm typecheck     # tsc
pnpm format:check  # prettier
```

## Using it

The left column is the alert inbox. `J` and `K` move between alerts. Each incident page shows, from top to bottom:

- **Header and progress.** Severity, service, time since the alert fired, status, and whether the findings come from Claude or the heuristic rules. Below it, each pipeline step with its state and timing, including each tool call Claude made (for example `check_dependency inventory-db`).
- **Most likely cause.** One sentence and a confidence, readable at a glance.
- **Signal.** The alerting metric around the detected onset, with deploys drawn as markers. The change implicated by the top hypothesis is highlighted. Tabs switch to related metrics that also moved, and the range toggle shows the full lookback.
- **Hypotheses.** Ranked, each with a confidence, a short explanation, evidence chips, and the observation that would disprove it. Chips open the underlying evidence: a PR diff with the files from stack traces marked, a log pattern with samples and stack frames, or a metric chart. Each hypothesis can be marked right or wrong.
- **Suggested actions.** Each tied to a hypothesis, with a risk level and a command to copy where one applies.
- **Who to page.** Resolved from CODEOWNERS, PR authors and the on-call rota.
- **Checked and ruled out.** Recent deploys and dependencies that were considered and why they were set aside.
- **Similar past incidents.** Earlier incidents on the same service that match the signal or share terms with the new log patterns, with their cause and fix. They are shown as context and the model is told not to cite them.
- **Evidence.** Everything gathered, with its score. Opening an item shows how the score was built. Items Claude asked for are tagged with the tool that fetched them.
- **Agent trace** (`T`). Every pipeline step and every model tool call with its input, output summary and duration, plus model, turns, tool calls, token use and cost when Claude is used.

An alert on a service that no source knows about gets a "no telemetry" state: the page says what was checked, and the investigation stops without hypotheses or actions rather than reading another service's data.

`R` re-runs an investigation, `D` toggles light and dark, and `?` lists the shortcuts.

## Scenarios

| Scenario            | Alert                                | What happened                                                                                                                                                              | Distractions                                                                                                                                   |
| ------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `bad-deploy`        | checkout-api 5xx above 2%            | PR #1482 removed a null check in `applyPromo`; it shipped in deploy d-4821.                                                                                                | The same deploy carried an unrelated PR. A search-api deploy landed 11 minutes earlier. A retry warning drifts upward.                         |
| `flag-rollout`      | search-api p99 above 930ms           | A flags-repo PR moved `search.semantic_rerank` from 10% to 100%, which saturated embeddings-svc.                                                                           | embeddings-svc looks degraded on its own. A search-api code deploy ran 2.5 hours earlier, and checkout-api deployed 30 minutes earlier.        |
| `dependency-outage` | payments-svc 5xx above 2%            | Paybridge, the external card processor, started timing out and returning 503s. No Halyard change caused it.                                                                | A payments-svc deploy about 40 minutes before the onset, and a ledger-svc deploy shortly before it.                                            |
| `memory-leak`       | inventory-svc memory above 90%       | PR #904 added an in-process cache keyed with `Date.now()`, so it never evicts. It shipped three days before the alert.                                                     | The most recent deploy is 2 hours old and innocent. Another deploy landed 4.5 hours before the culprit.                                        |
| `traffic-surge`     | checkout-api p99 above 720ms         | A marketing email drove traffic to 2.6x and the service hit its autoscaler ceiling.                                                                                        | A flag rollout and a copy change on the same service in the previous two hours.                                                                |
| `db-contention`     | checkout-api confirm p99 above 720ms | A reporting backfill, turned on by a flag 22 minutes earlier, took most of the inventory-db connections. inventory-svc queries queued and checkout reservations timed out. | A checkout-api deploy 4 minutes before the onset (email copy only), a pricing-svc deploy, and inventory-svc looking like the cause on its own. |

`db-contention` is built so the first evidence pack is not enough. reporting-etl never calls checkout-api, so its logs and metrics are not gathered up front, and its job shipped 23 hours earlier, outside the deploy window. The pack shows checkout-api waiting on inventory-svc and inventory-svc waiting on its database. Finding the backfill takes a step the deterministic pipeline does not make: asking what else uses inventory-db.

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

The response includes the incident ID, and the incident appears in the inbox within a few seconds. A webhook for a service that no scenario has data for (for example `"service": "orders-svc"`) is answered with `"scenario": "no-data"`, and the incident shows the no-telemetry state.

## How it works

The first pass of evidence gathering is deterministic. The model reasons over evidence that has already been collected, scored and given stable IDs, and can ask for a few more items through tools that read the same sources. This keeps the expensive and less predictable part small, makes every claim checkable, and lets the product work without a model at all.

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
    L --> PI[Similar past incidents]
    S --> H[Heuristic ranking<br/>shown immediately]
    S --> LLM[Claude<br/>structured output]
    LLM <--> T[Follow-up tools<br/>up to 4 calls]
    T --> S
    PI --> LLM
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
7. **Past incidents.** A small incident history is searched for the same service, matched on signal and on terms shared with the new log patterns. Matches go to the page and to the model as context, never as citable evidence.
8. **Reason.** The heuristic ranker turns the top-scoring candidates (changes, degraded dependencies, traffic surges) into hypotheses and shows them straight away. With an API key, Claude then receives the alert, the window, the service catalog, the past incidents and the full evidence pack, including diffs and log samples, and returns ranked hypotheses, actions and ruled-out items through structured output. Its reasoning summary streams to the page while it works, and its findings replace the preliminary ones.
9. **Follow up.** Before answering, Claude can call up to four tools (described below). Each call is a trace step on the page, and everything a call returns is scored and added to the evidence with a stable ID, so it can be cited and checked like the first pack.
10. **Verify.** Citations to evidence IDs that do not exist are removed. A hypothesis left with no valid citations is marked unsupported, its confidence is capped and it moves to the bottom. A change hypothesis that cites no deploy, PR or flag change, or only changes that landed after the onset, is marked weak. When the alerting metric shows no clear onset, any named cause is marked weak and capped at 30%, because there is no change for it to explain. The same checks run on heuristic output.
11. **Render actions.** The reasoner picks an action kind and the evidence it targets. Commands are rendered from templates using that evidence, so a rollback command always names a real deploy and a flag command always names a flag found in the cited change. Actions that need a target and do not have a valid one are dropped and noted in the trace.

The API keeps incidents in memory and applies each event with the same reducer the UI uses (`src/shared/reduce.ts`). The page subscribes over server-sent events and receives a snapshot first, so reconnecting or opening an incident mid-investigation shows the right state. The mock sources add about 350ms per call to resemble real API latency; `MOCK_SOURCE_LATENCY_MS=0` turns that off.

### Model call and agent loop

`src/server/investigator/llm.ts` uses the Anthropic TypeScript SDK (`client.beta.messages.stream`) with adaptive thinking and summarized display, `output_config.effort`, a Zod schema passed as structured output, automatic prompt caching, and server-side refusal fallbacks (`fallbacks: "default"`). I checked these parameters against current API documentation and with live calls.

The loop is a manual one, because it needs to cap calls, stream each call into the trace and turn results into evidence. Each turn streams the model's reasoning summary. When the model stops with tool calls, the tools run in parallel, each as its own trace step, and their results go back in one message. Once the budget is used, any further call in that turn gets an error result, and the next request keeps the tools declared with `tool_choice: none` so the model has to answer. Unknown services, bad input and other tool failures go back to the model as error results; they do not fail the investigation.

The tools (`src/server/investigator/tools.ts`) read the same source interfaces the first pass uses:

| Tool                                        | What it returns                                                                                   |
| ------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| `fetch_logs(service, contains)`             | Clustered logs for any service in the catalog over the investigation window                       |
| `fetch_metrics(service)`                    | Every metric of a service, with which moved and when, plus its calls to each dependency           |
| `check_dependency(name)`                    | Every service that depends on a service or datastore, with how its calls and request rate changed |
| `list_deploys(service, hours_before_onset)` | Deploys up to 72 hours back, with PRs and diffs                                                   |
| `get_code_owners(repo, path)`               | CODEOWNERS for a file and the owning team's on-call                                               |

Refusals, truncation and schema mismatches raise errors; any model failure falls back to the heuristic findings and the page says why. Cost is computed per turn from the usage the API returns, priced by the model that served the turn, including prompt cache reads and writes.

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
    llm.ts, prompt.ts  the model loop and evidence pack
    tools.ts           follow-up tools the model can call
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
- **Evidence precision and recall:** of the evidence the top hypothesis cites, how much is relevant, and how much of the relevant evidence it cites. Relevant items the investigation never gathered count as missed.
- **Red herrings cited:** distractors cited by the top hypothesis.
- **Valid citations:** share of cited IDs that exist in the gathered evidence, measured before verification removes the bad ones.
- **Unsafe actions:** rollbacks, reverts or flag flips suggested for the top hypothesis when the cause is not a change, or any of them on a negative control.
- **Negative controls:** alerts on healthy services in a scenario's data. They pass when the top hypothesis is "unknown" or below 35% confidence.
- **Time to first hypothesis:** from alert to the first findings event.
- **Tool calls, total time and cost:** per investigation, from the usage the API returns. Cost is shown as billed and as it would be with no prompt cache hits.

Results on this machine on 27 November 2026, with mock latency set to zero. The model runs use `claude-opus-5-5` at `medium` effort, three runs per case (27 investigations per mode). The heuristic is deterministic, so it ran once. Full per-run tables are in `evals/results/` (`heuristic.md`, `llm-single-pass.md`, `llm.md`).

| Case              | Expected      | Heuristic top-1 | Single pass top-1 | Agent loop top-1 | Loop precision / recall | Loop tool calls | Loop time | Loop cost |
| ----------------- | ------------- | --------------- | ----------------- | ---------------- | ----------------------- | --------------- | --------- | --------- |
| bad-deploy        | code_change   | yes             | 3 of 3            | 3 of 3           | 100% / 100%             | 0.0             | 9.7 s     | $0.025    |
| flag-rollout      | config_change | yes             | 3 of 3            | 3 of 3           | 68% / 72%               | 0.0             | 10.3 s    | $0.059    |
| dependency-outage | dependency    | yes             | 3 of 3            | 3 of 3           | 80% / 100%              | 0.0             | 11.0 s    | $0.025    |
| memory-leak       | code_change   | yes             | 3 of 3            | 3 of 3           | 100% / 100%             | 0.0             | 11.0 s    | $0.025    |
| traffic-surge     | capacity      | yes             | 3 of 3            | 3 of 3           | 94% / 100%              | 2.0             | 18.2 s    | $0.043    |
| db-contention     | config_change | no              | 0 of 3            | 3 of 3           | 83% / 50%               | 2.7             | 14.5 s    | $0.044    |
| control-pricing   | none          | yes             | 3 of 3            | 3 of 3           | n/a / n/a               | 0.7             | 15.3 s    | $0.046    |
| control-ledger    | none          | yes             | 3 of 3            | 3 of 3           | n/a / n/a               | 0.0             | 10.0 s    | $0.032    |
| control-inventory | none          | yes             | 3 of 3            | 3 of 3           | n/a / n/a               | 0.0             | 11.2 s    | $0.034    |

Totals:

- **Heuristic:** top-1 83% on the six scenarios, 3 of 3 controls, precision 97%, recall 90%, valid citations 100%, 0 red herrings cited, 0 unsafe actions, a few milliseconds per investigation.
- **Claude, single pass (`--tools 0`):** top-1 83% on the six scenarios, 9 of 9 controls, precision 85%, recall 84%, valid citations 100%, 0 red herrings cited, 0 unsafe actions, mean 12.1 s per investigation (p90 16.8 s), $0.038 per investigation as billed ($0.048 with no cache hits).
- **Claude, agent loop (up to 4 tool calls):** top-1 100% on the six scenarios, 9 of 9 controls, precision 88%, recall 87%, valid citations 100%, 0 red herrings cited, 0 unsafe actions, mean 12.4 s per investigation (p90 17.4 s), $0.037 per investigation as billed ($0.068 with no cache hits).

What these numbers show, and what they do not:

- **The loop earns its cost on one kind of alert.** On the five original scenarios the first evidence pack is enough: the model makes no tool calls on four of them and gets the same answers as a single pass. On `db-contention` the single pass names inventory-db as a degraded dependency in every run, which is a reasonable reading of the pack and the wrong root cause. With tools, it checked who else uses inventory-db, fetched reporting-etl's logs and named the backfill flag in every run, citing evidence it had fetched itself. The heuristic cannot follow that path at all.
- **The loop needed a guard.** The first version of the loop failed the negative controls. On the pricing-svc control, which sits in the same mock world as the `bad-deploy` incident, the model used its tool calls to find that real checkout-api incident and blamed it with 92% confidence, in all three runs, and the ledger control blamed the Paybridge outage from the neighbouring scenario. Two changes fixed it: a prompt rule that a cause must explain the change in the alerting metric, and a verification rule that marks any named cause weak and caps it at 30% when the alerting metric shows no onset. Both changes were made after seeing these failures on these cases, so the 9 of 9 control result above is not an independent test of them.
- **Cost and latency.** A single pass costs about the same as a loop run that makes no tool calls. Investigations that use tools take longer (about 14 to 18 seconds against 10 to 11) and send roughly twice as many input tokens, most of it served from the prompt cache. Repeated runs of the same case also hit the cache for the evidence pack, which a real incident would not, so the uncached figure is the better estimate of production cost. The heuristic ranking appears in a few milliseconds in every mode, so the page is useful before the model finishes.
- **Precision is lower on `flag-rollout`.** The model cites more supporting items than the ground truth lists as relevant. I left the ground truth as it was rather than widen it to match the model.
- **Same authors, small sample.** I wrote the scenarios, the rules, the prompt and the tools, and tuned the prompt on these cases. The results show the design works on the incidents it was built around. They do not show how it does on alerts nobody wrote with it in mind.

## Limitations

- All data is mocked. The scenario worlds are internally consistent, but six scenarios and three controls are a small sample. I wrote the heuristics, the prompt and the scenarios together, and tuned the prompt and one verification rule after seeing model failures on these same cases (see Evals).
- Onset detection assumes one change per lookback window. Two overlapping incidents would be reported as one.
- Log clustering uses regex masking, which works for the structured messages here. Free-form logs from real services would need a learned template miner such as Drain.
- Code overlap matches file paths and shared terms. It does not read the diff for semantics; that is left to the model.
- Incidents and feedback live in memory and in `.data/feedback.jsonl`. Restarting the API clears them and seeds the six scenario alerts again.
- Actions are suggestions with commands to copy. Nothing is executed.
- The tool budget is a fixed call count. It does not adapt to how hard the alert is, and there is no separate time limit beyond the SDK request timeout.
- Tool results go into the conversation as text, so a long investigation re-sends earlier results on each turn. Prompt caching keeps this cheap at four calls; a larger budget would need trimming or summarising older results.
- The incident history is five hand-written records matched on service, signal and shared words. It shows the shape of the feature, not a retrieval system.
- `db-contention` is labelled a config change (the flag flip), and the eval also accepts capacity or code change for it, as long as a culprit item is cited. I first labelled it capacity, which made the eval count the correct mitigation (turning the flag off) as an unsafe action; I relabelled it and re-ran the evals. The heuristic files it as a dependency problem and fails either way.

## Taking it to production

- **Sources.** Replace the mock implementations behind `GitHubSource` and `ObservabilitySource` with adapters for GitHub (deployments API, PR files, CODEOWNERS), the deploy system, and the metrics and logs backends (Datadog, Prometheus, Loki, CloudWatch). The investigator only depends on those interfaces. Add caching and rate-limit handling per source, and time out a slow source without failing the investigation.
- **Service graph.** Build the dependency map from tracing data rather than a static catalogue, so dependency checks follow real call paths.
- **Durability.** Store incidents, events and evidence in Postgres, and run investigations on a queue so they survive restarts and can be retried. Keep the event log append-only; the UI already rebuilds state from it.
- **Trigger and delivery.** Deduplicate and group alerts before investigating, then post the headline and a link into the incident channel. Rootly's own incident objects would be the natural home for the findings.
- **Safety.** Keep actions as suggestions by default. Where automation is wanted, require explicit approval, check that the targeted deploy is still current, and log who ran what.
- **Data handling.** Redact secrets and personal data from logs before they reach the model, and record exactly what was sent for each investigation.
- **Observability of the investigator itself.** Trace each tool call and model call, and track latency, cost and verification failures per investigation.

## With more time

- Compare effort levels and models on the eval, and decide whether the heuristic scores should be passed to the model as priors or withheld to avoid anchoring it.
- Hold out scenarios the prompt was never tuned on, written by someone else, so the model numbers say something about generalisation.
- Add scenarios that stress the design: two simultaneous changes, a database migration, a partial regional outage, a noisy flapping alert, and an incident whose cause is outside the data sources.
- Let the tool budget depend on severity and on how ambiguous the first pass is, and stop early when the top hypothesis is already well supported.
- Use a learned log template miner and compare log rates against the same hour on previous days.
- Show a live view of the alerting metric after the alert, so the page shows whether a mitigation worked.

## How it improves over time

- **Feedback on hypotheses.** Engineers mark each hypothesis right or wrong on the page. Each vote is written to `.data/feedback.jsonl` with the incident, the hypothesis and its evidence. In production these become labelled examples.
- **Postmortems as labels.** A resolved incident's postmortem names the cause and the fix. Mapping that back to the evidence the investigator gathered produces ground truth in the same shape the eval already uses, so real incidents can join the eval set.
- **Tuning the rules.** With labelled incidents, the scoring weights and thresholds can be fit to data instead of chosen by hand, and checked against the eval before release.
- **Prior incidents.** The prototype matches a small mocked history on service, signal and shared log terms, and shows matches as context. In production this would index Rootly's own incident records by service, symptom and log template, so the investigator can say "this looks like INC-2368, which was fixed by cancelling a vacuum".
- **Regression testing.** Every change to prompts, models or rules runs against the growing eval set, with top-1 accuracy, citation validity, unsafe actions and cost tracked over time.

## AI-assisted development

I built this with Claude Code as a pair. I set the product direction and the architecture: deterministic gathering first, the model for reasoning, citations checked against stable evidence IDs, commands rendered from templates, and a bounded tool loop rather than an open-ended agent. Claude Code wrote much of the implementation, the scenario data and the tests under that direction, and I reviewed the changes, ran the app and the evals, and decided what to keep.

The eval harness was the main check on that work. It caught a real regression during this round: the first version of the tool loop used its extra calls on the negative controls to find a different, real incident in the same mock world and blamed it. The fix (a prompt rule and a verification check on alerts with no onset) went in only after the eval showed the failure, and the README records both results.
