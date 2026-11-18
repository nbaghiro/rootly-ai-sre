Mode: heuristic. 8 runs.

| Scenario | Expected | Top hypothesis | Top-1 | Top-3 | Evidence precision | Evidence recall | Red herrings cited | Valid citations | Unsafe actions | Time to first hypothesis |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| bad-deploy | code_change | code_change (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 14 ms |
| flag-rollout | config_change | config_change (77%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 3 ms |
| dependency-outage | dependency | dependency (92%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 2 ms |
| memory-leak | code_change | code_change (63%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 5 ms |
| traffic-surge | capacity | capacity (89%) | yes | yes | 100% | 100% | 0 | 100% | 0 | 4 ms |
| control-pricing | none | unknown (20%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 1 ms |
| control-ledger | none | unknown (20%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 1 ms |
| control-inventory | none | unknown (20%) | yes | yes | n/a | n/a | 0 | 100% | 0 | 1 ms |

Scenarios: top-1 100%, top-3 100%, precision 100%, recall 100%, valid citations 100%, red herrings cited 0, unsafe actions 0, mean time to first hypothesis 4 ms, mean total 4 ms. Negative controls: 3 of 3 correctly named no cause.
