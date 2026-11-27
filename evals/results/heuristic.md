Mode: heuristic. 9 runs.

| Scenario | Expected | Top hypothesis | Top-1 | Top-3 | Evidence precision | Evidence recall | Red herrings cited | Valid citations | Unsafe actions | Tool calls | Total time | Cost |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| flag-rollout | config_change | config_change (77%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| dependency-outage | dependency | dependency (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| memory-leak | code_change | code_change (63%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| traffic-surge | capacity | capacity (89%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| db-contention | config_change | dependency (79%) | no | no | 80% | 40% | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| control-pricing | none | unknown (20%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| control-ledger | none | unknown (20%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |
| control-inventory | none | unknown (20%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 0 | 0.0 s | $0.000 |

Scenarios: top-1 83%, top-3 83%, precision 97%, recall 90%, valid citations 100%, red herrings cited 0, unsafe actions 0, mean time to first hypothesis 4 ms, mean total 4 ms (p90 13 ms). Negative controls: 3 of 3 correctly named no cause.
