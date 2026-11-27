Mode: llm (claude-opus-5-5, effort medium, up to 4 tool calls). 27 runs.

| Scenario | Expected | Top hypothesis | Top-1 | Top-3 | Evidence precision | Evidence recall | Red herrings cited | Valid citations | Unsafe actions | Tool calls | Total time | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.6 s | $0.025 |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.7 s | $0.025 |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.8 s | $0.025 |
| flag-rollout | config_change | config_change (90%) | yes | yes | 67% | 67% | 0 | 100% | 0 | 0 | 9.7 s | $0.058 |
| flag-rollout | config_change | config_change (90%) | yes | yes | 71% | 83% | 0 | 100% | 0 | 0 | 11.3 s | $0.060 |
| flag-rollout | config_change | config_change (90%) | yes | yes | 67% | 67% | 0 | 100% | 0 | 0 | 10.1 s | $0.058 |
| dependency-outage | dependency | dependency (88%) | yes | yes | 80% | 100% | 0 | 100% | 0 | 0 | 11.1 s | $0.025 |
| dependency-outage | dependency | dependency (85%) | yes | yes | 80% | 100% | 0 | 100% | 0 | 0 | 10.6 s | $0.025 |
| dependency-outage | dependency | dependency (88%) | yes | yes | 80% | 100% | 0 | 100% | 0 | 0 | 11.4 s | $0.026 |
| memory-leak | code_change | code_change (90%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 13.8 s | $0.030 |
| memory-leak | code_change | code_change (90%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 10.3 s | $0.024 |
| memory-leak | code_change | code_change (88%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.1 s | $0.022 |
| traffic-surge | capacity | capacity (75%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 2 | 17.4 s | $0.042 |
| traffic-surge | capacity | capacity (75%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 2 | 17.8 s | $0.042 |
| traffic-surge | capacity | capacity (75%) | yes | yes | 83% | 100% | 0 | 100% | 0 | 2 | 19.6 s | $0.045 |
| db-contention | config_change | config_change (88%) | yes | yes | 83% | 50% | 0 | 100% | 0 | 3 | 17.4 s | $0.048 |
| db-contention | config_change | config_change (90%) | yes | yes | 83% | 50% | 0 | 100% | 0 | 3 | 13.6 s | $0.044 |
| db-contention | config_change | config_change (88%) | yes | yes | 83% | 50% | 0 | 100% | 0 | 2 | 12.6 s | $0.041 |
| control-pricing | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 16.3 s | $0.068 |
| control-pricing | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 1 | 13.5 s | $0.031 |
| control-pricing | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 1 | 16.1 s | $0.040 |
| control-ledger | none | unknown (25%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 8.4 s | $0.047 |
| control-ledger | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 11.0 s | $0.025 |
| control-ledger | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 10.6 s | $0.023 |
| control-inventory | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 11.5 s | $0.051 |
| control-inventory | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 11.6 s | $0.027 |
| control-inventory | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 10.6 s | $0.024 |

Scenarios: top-1 100%, top-3 100%, precision 88%, recall 87%, valid citations 100%, red herrings cited 0, unsafe actions 0, mean time to first hypothesis 4 ms, mean total 12380 ms (p90 17437 ms), mean tool calls 0.6, cost $0.037 per investigation as billed, $0.068 without prompt cache hits ($0.999 total). Negative controls: 9 of 9 correctly named no cause.
