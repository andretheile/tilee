# The hub under load

Made by `node eval/load.mjs table` from `2026-12-25-1000-accounts.json`, `2026-12-25-1000-fresh.json`, `2026-12-25-5000-accounts.json`. Each run started a hub of its own on one machine, seeded it with made-up accounts and went through the stages in order (eval/README.md, "The hub under load"). The wait is how long the hub took for a question that needs nothing, asked every 50 ms; its memory and its processor's time are those of its process and of the programs it started, and the processor column says how many cores that was on average. Numbers compare only between runs on the same machine.

| Run | Machine | Accounts, runners, pages | Seeding | Start (median of 3) | Ramp gave way |
| --- | --- | --- | --- | --- | --- |
| 1000-accounts | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 23 s, data 151 MB (hub.sqlite 4 MB) | 32 ms (10 accounts: 29 ms) | ×512: the benchmark could not keep the pace (0 actions skipped, its own loop's 99th 164.9 ms) |
| 1000-fresh | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 21 s, data 151 MB (hub.sqlite 4 MB) | – | – |
| 5000-accounts | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 5000, 100, 100 | 109 s, data 746 MB (hub.sqlite 14 MB) | 31 ms (10 accounts: 29 ms) | ×512: the benchmark could not keep the pace (0 actions skipped, its own loop's 99th 210.1 ms) |

| Run | Stage | Wait ms: median / 99th / longest | Memory MB: start → end (most) | Processor (cores) | Processor ms a request | Requests | Failed | Slowest kind (99th) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1000-accounts | first | 0.8 / 1.3 / 4.9 | 39 → 42 (42) | 0.025 | – | 0 (0.0/s) | 0 | – |
| 1000-accounts | idle | 0.7 / 1.0 / 2.9 | 42 → 42 (42) | 0.005 | – | 0 (0.0/s) | 0 | – |
| 1000-accounts | connected | 0.7 / 1.8 / 13 | 65 → 130 (194) | 0.158 | 2.94 | 4012 (53.8/s) | 362 (200× 404 not_found, 162× 429 busy) | page.sign-in 171 ms |
| 1000-accounts | active | 0.6 / 0.9 / 1.1 | 131 → 138 (138) | 0.022 | 1.29 | 1131 (17.1/s) | 0 | page.tile-doc 22 ms |
| 1000-accounts | ramp ×2 | 0.6 / 0.8 / 2.3 | 138 → 140 (140) | 0.034 | 1 | 2046 (34.1/s) | 0 | page.data-put 8.7 ms |
| 1000-accounts | ramp ×4 | 0.5 / 0.8 / 1.8 | 140 → 141 (141) | 0.052 | 0.82 | 3807 (63.5/s) | 0 | page.chat-send 15 ms |
| 1000-accounts | ramp ×8 | 0.5 / 0.9 / 5.0 | 141 → 143 (143) | 0.08 | 0.65 | 7335 (122.3/s) | 0 | page.tile-doc 14 ms |
| 1000-accounts | ramp ×16 | 0.5 / 0.8 / 5.8 | 143 → 144 (144) | 0.122 | 0.5 | 14515 (241.9/s) | 0 | page.tile-doc 20 ms |
| 1000-accounts | ramp ×32 | 0.5 / 1.0 / 5.3 | 145 → 146 (146) | 0.202 | 0.42 | 29107 (485.1/s) | 0 | page.query 18 ms |
| 1000-accounts | ramp ×64 | 0.4 / 1.4 / 5.0 | 146 → 147 (147) | 0.325 | 0.34 | 57712 (961.9/s) | 0 | page.query 15 ms |
| 1000-accounts | ramp ×128 | 0.4 / 2.2 / 4.8 | 148 → 150 (150) | 0.571 | 0.3 | 114794 (1913.2/s) | 0 | page.query 40 ms |
| 1000-accounts | ramp ×256 | 0.4 / 4.1 / 13 | 151 → 158 (160) | 0.968 | 0.26 | 224404 (3740.1/s) | 0 | page.tile-doc 178 ms |
| 1000-accounts | ramp ×512 | 0.5 / 6.5 / 9.4 | 169 → 183 (184) | 0.816 | 0.23 | 214789 (3573.9/s) | 0 | page.tile-doc 1583 ms |
| 1000-accounts | most board-reads | 0.6 / 2.3 / 2.8 | 182 → 182 (182) | 3.171 | 0.48 | 66505 (6584.7/s) | 0 | page.board-read 14 ms |
| 1000-accounts | most tile-reads | 0.7 / 2.7 / 3.8 | 182 → 182 (182) | 2.953 | 0.09 | 343761 (34035.7/s) | 0 | page.tile-read 4.0 ms |
| 1000-accounts | most tile-writes | 0.6 / 3.7 / 5.1 | 182 → 182 (182) | 2.546 | 0.42 | 61922 (6130.9/s) | 0 | page.tile-write 18 ms |
| 1000-accounts | sleep | 0.6 / 0.9 / 16 | 182 → 184 (184) | 0.013 | 1.3 | 851 (10.0/s) | 26 (26× 404 not_found) | page.tile-doc 157 ms |
| 1000-fresh | most board-reads | 1.1 / 8.0 / 27 | 34 → 78 (78) | 3.139 | 0.51 | 62764 (6214.3/s) | 0 | page.board-read 20 ms |
| 1000-fresh | most tile-reads | 1.1 / 2.4 / 5.0 | 78 → 78 (78) | 2.994 | 0.08 | 398730 (39478.2/s) | 0 | page.tile-read 3.3 ms |
| 1000-fresh | most tile-writes | 0.7 / 1.7 / 1.7 | 81 → 82 (82) | 2.703 | 0.37 | 73885 (7315.3/s) | 0 | page.tile-write 16 ms |
| 5000-accounts | first | 0.8 / 1.2 / 2.9 | 38 → 42 (42) | 0.09 | – | 0 (0.0/s) | 0 | – |
| 5000-accounts | idle | 0.8 / 1.2 / 1.8 | 42 → 42 (42) | 0.005 | – | 0 (0.0/s) | 0 | – |
| 5000-accounts | connected | 0.6 / 2.7 / 19 | 77 → 135 (202) | 0.149 | 2.75 | 3994 (54.3/s) | 344 (200× 404 not_found, 144× 429 busy) | page.sign-in 152 ms |
| 5000-accounts | active | 0.5 / 0.8 / 1.0 | 135 → 142 (142) | 0.02 | 1.16 | 1138 (17.2/s) | 0 | page.tile-doc 17 ms |
| 5000-accounts | ramp ×2 | 0.4 / 0.7 / 1.0 | 142 → 144 (144) | 0.028 | 0.83 | 2021 (33.7/s) | 0 | page.chat-send 5.8 ms |
| 5000-accounts | ramp ×4 | 0.4 / 0.7 / 3.2 | 144 → 146 (146) | 0.043 | 0.68 | 3817 (63.6/s) | 0 | page.chat-send 18 ms |
| 5000-accounts | ramp ×8 | 0.4 / 0.8 / 2.0 | 146 → 147 (147) | 0.069 | 0.54 | 7597 (126.6/s) | 0 | page.tile-doc 16 ms |
| 5000-accounts | ramp ×16 | 0.5 / 1.0 / 4.2 | 147 → 149 (149) | 0.134 | 0.55 | 14710 (245.2/s) | 0 | page.tile-doc 15 ms |
| 5000-accounts | ramp ×32 | 0.4 / 1.4 / 6.3 | 149 → 151 (151) | 0.188 | 0.39 | 28918 (482.0/s) | 0 | page.tile-doc 14 ms |
| 5000-accounts | ramp ×64 | 0.4 / 1.1 / 5.2 | 151 → 151 (151) | 0.326 | 0.34 | 57703 (961.7/s) | 0 | page.tile-doc 14 ms |
| 5000-accounts | ramp ×128 | 0.4 / 1.8 / 6.0 | 152 → 153 (153) | 0.61 | 0.32 | 114911 (1915.2/s) | 0 | page.tile-doc 26 ms |
| 5000-accounts | ramp ×256 | 0.4 / 3.4 / 6.2 | 155 → 159 (159) | 0.999 | 0.26 | 227112 (3785.2/s) | 0 | page.tile-doc 116 ms |
| 5000-accounts | ramp ×512 | 0.6 / 6.7 / 18 | 173 → 186 (186) | 0.824 | 0.25 | 198081 (3301.3/s) | 0 | page.tile-doc 1680 ms |

## 1000-accounts: requests of the active stage

| Kind | Count | Median ms | 95th | 99th | Longest | Failures |
| --- | --- | --- | --- | --- | --- | --- |
| chat.run | 9 | 12030 | 12047 | 12047 | 12047 | – |
| page.chat-send | 9 | 5.3 | 8.1 | 8.1 | 8.1 | – |
| page.data-get | 420 | 1.8 | 2.2 | 2.8 | 4.5 | – |
| page.data-put | 158 | 2.7 | 4.0 | 5.2 | 5.5 | – |
| page.query | 27 | 4.7 | 6.6 | 8.6 | 8.6 | – |
| page.search | 63 | 2.4 | 3.1 | 14 | 14 | – |
| page.shared-data | 174 | 1.8 | 3.8 | 5.1 | 5.3 | – |
| page.shared-list | 87 | 2.0 | 2.4 | 2.9 | 2.9 | – |
| page.tile-doc | 87 | 2.5 | 4.0 | 22 | 22 | – |
| runner.query-answer | 26 | 1.1 | 1.7 | 3.3 | 3.3 | – |
| runner.run-events | 62 | 2.0 | 3.0 | 4.6 | 4.6 | – |
| runner.trigger-answer | 9 | 0.9 | 1.3 | 1.3 | 1.3 | – |

## 5000-accounts: requests of the active stage

| Kind | Count | Median ms | 95th | 99th | Longest | Failures |
| --- | --- | --- | --- | --- | --- | --- |
| chat.run | 9 | 12033 | 12036 | 12036 | 12036 | – |
| page.chat-send | 9 | 4.5 | 6.7 | 6.7 | 6.7 | – |
| page.data-get | 422 | 1.6 | 2.0 | 2.8 | 4.1 | – |
| page.data-put | 164 | 2.5 | 3.6 | 5.0 | 10 | – |
| page.query | 33 | 3.8 | 5.6 | 9.1 | 9.1 | – |
| page.search | 56 | 2.0 | 2.7 | 13 | 13 | – |
| page.shared-data | 172 | 1.7 | 3.2 | 5.3 | 12 | – |
| page.shared-list | 86 | 1.9 | 2.7 | 4.7 | 4.7 | – |
| page.tile-doc | 86 | 2.1 | 3.1 | 17 | 17 | – |
| runner.query-answer | 29 | 1.0 | 1.6 | 1.6 | 1.6 | – |
| runner.run-events | 63 | 1.7 | 2.5 | 3.2 | 3.2 | – |
| runner.trigger-answer | 9 | 0.9 | 3.6 | 3.6 | 3.6 | – |
