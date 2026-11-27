Mode: llm-single-pass (claude-opus-5-5, effort medium, up to 0 tool calls). 27 runs.

| Scenario | Expected | Top hypothesis | Top-1 | Top-3 | Evidence precision | Evidence recall | Red herrings cited | Valid citations | Unsafe actions | Tool calls | Total time | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 10.5 s | $0.055 |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 10.0 s | $0.024 |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 10.1 s | $0.025 |
| flag-rollout | config_change | config_change (90%) | yes | yes | 67% | 67% | 0 | 100% | 0 | 0 | 10.7 s | $0.053 |
| flag-rollout | config_change | config_change (90%) | yes | yes | 67% | 67% | 0 | 100% | 0 | 0 | 10.3 s | $0.053 |
| flag-rollout | config_change | config_change (90%) | yes | yes | 67% | 67% | 0 | 100% | 0 | 0 | 9.5 s | $0.052 |
| dependency-outage | dependency | dependency (88%) | yes | yes | 80% | 100% | 0 | 100% | 0 | 0 | 10.8 s | $0.052 |
| dependency-outage | dependency | dependency (88%) | yes | yes | 80% | 100% | 0 | 100% | 0 | 0 | 13.6 s | $0.031 |
| dependency-outage | dependency | dependency (88%) | yes | yes | 80% | 100% | 0 | 100% | 0 | 0 | 11.7 s | $0.028 |
| memory-leak | code_change | code_change (90%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.5 s | $0.048 |
| memory-leak | code_change | code_change (90%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.8 s | $0.024 |
| memory-leak | code_change | code_change (90%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 9.5 s | $0.022 |
| traffic-surge | capacity | capacity (80%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 15.7 s | $0.062 |
| traffic-surge | capacity | capacity (80%) | yes | yes | 83% | 100% | 0 | 100% | 0 | 0 | 17.3 s | $0.040 |
| traffic-surge | capacity | capacity (75%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 16.8 s | $0.038 |
| db-contention | config_change | dependency (75%) | no | no | 67% | 40% | 0 | 100% | 0 | 0 | 14.9 s | $0.060 |
| db-contention | config_change | dependency (75%) | no | no | 67% | 40% | 0 | 100% | 0 | 0 | 12.6 s | $0.030 |
| db-contention | config_change | dependency (75%) | no | no | 67% | 40% | 0 | 100% | 0 | 0 | 15.0 s | $0.034 |
| control-pricing | none | unknown (35%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 16.9 s | $0.063 |
| control-pricing | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 14.5 s | $0.033 |
| control-pricing | none | unknown (50%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 16.6 s | $0.036 |
| control-ledger | none | unknown (25%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 10.1 s | $0.043 |
| control-ledger | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 10.9 s | $0.024 |
| control-ledger | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 9.6 s | $0.022 |
| control-inventory | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 11.5 s | $0.046 |
| control-inventory | none | unknown (25%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 8.5 s | $0.020 |
| control-inventory | none | unknown (30%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 8.6 s | $0.020 |

Scenarios: top-1 83%, top-3 83%, precision 85%, recall 84%, valid citations 100%, red herrings cited 0, unsafe actions 0, mean time to first hypothesis 4 ms, mean total 12055 ms (p90 16831 ms), mean tool calls 0, cost $0.038 per investigation as billed, $0.048 without prompt cache hits ($1.038 total). Negative controls: 9 of 9 correctly named no cause.
