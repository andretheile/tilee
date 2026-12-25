# The hub under load

Made by `node eval/load.mjs table` from `2026-12-25-new-5000.json`, `2026-12-25-new-fresh.json`, `2026-12-25-new.json`, `2026-12-25-old-5000.json`, `2026-12-25-old-fresh.json`, `2026-12-25-old.json`. Each run started a hub of its own on one machine, seeded it with made-up accounts and went through the stages in order (eval/README.md, "The hub under load"). The wait is how long the hub took for a question that needs nothing, asked every 50 ms; its memory and its processor's time are those of its process and of the programs it started, and the processor column says how many cores that was on average. Numbers compare only between runs on the same machine.

| Run | Server | Machine | Accounts, runners, pages | Seeding | Start (median of 3) | Ramp gave way |
| --- | --- | --- | --- | --- | --- | --- |
| new-5000 | new | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 5000, 100, 100 | 109 s, data 746 MB (hub.sqlite 14 MB) | 31 ms (10 accounts: 29 ms) | ×512: the benchmark could not keep the pace (0 actions skipped, its own loop's 99th 210.1 ms) |
| new-fresh | new | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 21 s, data 151 MB (hub.sqlite 4 MB) | – | – |
| new | new | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 23 s, data 151 MB (hub.sqlite 4 MB) | 32 ms (10 accounts: 29 ms) | ×512: the benchmark could not keep the pace (0 actions skipped, its own loop's 99th 164.9 ms) |
| old-5000 | old | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 5000, 100, 100 | 146 s, data 745 MB (hub.sqlite 14 MB) | 7662 ms (10 accounts: 571 ms) | ×256: 1 of 100 questions that need nothing waited 49275.2 ms or longer; the benchmark could not keep the pace (12563 actions skipped, its own loop's 99th 124.7 ms) |
| old-fresh | old | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 28 s, data 151 MB (hub.sqlite 4 MB) | – | – |
| old | old | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 26 s, data 151 MB (hub.sqlite 4 MB) | 1813 ms (10 accounts: 550 ms) | ×256: 1 of 100 questions that need nothing waited 19745.3 ms or longer; the benchmark could not keep the pace (7109 actions skipped, its own loop's 99th 96.6 ms) |

| Run | Stage | Wait ms: median / 99th / longest | Memory MB: start → end (most) | Processor (cores) | Processor ms a request | Requests | Failed | Slowest kind (99th) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| new-5000 | first | 0.8 / 1.2 / 2.9 | 38 → 42 (42) | 0.09 | – | 0 (0.0/s) | 0 | – |
| new-5000 | idle | 0.8 / 1.2 / 1.8 | 42 → 42 (42) | 0.005 | – | 0 (0.0/s) | 0 | – |
| new-5000 | connected | 0.6 / 2.7 / 19 | 77 → 135 (202) | 0.149 | 2.75 | 3994 (54.3/s) | 344 (200× 404 not_found, 144× 429 busy) | page.sign-in 152 ms |
| new-5000 | active | 0.5 / 0.8 / 1.0 | 135 → 142 (142) | 0.02 | 1.16 | 1138 (17.2/s) | 0 | page.tile-doc 17 ms |
| new-5000 | ramp ×2 | 0.4 / 0.7 / 1.0 | 142 → 144 (144) | 0.028 | 0.83 | 2021 (33.7/s) | 0 | page.chat-send 5.8 ms |
| new-5000 | ramp ×4 | 0.4 / 0.7 / 3.2 | 144 → 146 (146) | 0.043 | 0.68 | 3817 (63.6/s) | 0 | page.chat-send 18 ms |
| new-5000 | ramp ×8 | 0.4 / 0.8 / 2.0 | 146 → 147 (147) | 0.069 | 0.54 | 7597 (126.6/s) | 0 | page.tile-doc 16 ms |
| new-5000 | ramp ×16 | 0.5 / 1.0 / 4.2 | 147 → 149 (149) | 0.134 | 0.55 | 14710 (245.2/s) | 0 | page.tile-doc 15 ms |
| new-5000 | ramp ×32 | 0.4 / 1.4 / 6.3 | 149 → 151 (151) | 0.188 | 0.39 | 28918 (482.0/s) | 0 | page.tile-doc 14 ms |
| new-5000 | ramp ×64 | 0.4 / 1.1 / 5.2 | 151 → 151 (151) | 0.326 | 0.34 | 57703 (961.7/s) | 0 | page.tile-doc 14 ms |
| new-5000 | ramp ×128 | 0.4 / 1.8 / 6.0 | 152 → 153 (153) | 0.61 | 0.32 | 114911 (1915.2/s) | 0 | page.tile-doc 26 ms |
| new-5000 | ramp ×256 | 0.4 / 3.4 / 6.2 | 155 → 159 (159) | 0.999 | 0.26 | 227112 (3785.2/s) | 0 | page.tile-doc 116 ms |
| new-5000 | ramp ×512 | 0.6 / 6.7 / 18 | 173 → 186 (186) | 0.824 | 0.25 | 198081 (3301.3/s) | 0 | page.tile-doc 1680 ms |
| new-fresh | most board-reads | 1.1 / 8.0 / 27 | 34 → 78 (78) | 3.139 | 0.51 | 62764 (6214.3/s) | 0 | page.board-read 20 ms |
| new-fresh | most tile-reads | 1.1 / 2.4 / 5.0 | 78 → 78 (78) | 2.994 | 0.08 | 398730 (39478.2/s) | 0 | page.tile-read 3.3 ms |
| new-fresh | most tile-writes | 0.7 / 1.7 / 1.7 | 81 → 82 (82) | 2.703 | 0.37 | 73885 (7315.3/s) | 0 | page.tile-write 16 ms |
| new | first | 0.8 / 1.3 / 4.9 | 39 → 42 (42) | 0.025 | – | 0 (0.0/s) | 0 | – |
| new | idle | 0.7 / 1.0 / 2.9 | 42 → 42 (42) | 0.005 | – | 0 (0.0/s) | 0 | – |
| new | connected | 0.7 / 1.8 / 13 | 65 → 130 (194) | 0.158 | 2.94 | 4012 (53.8/s) | 362 (200× 404 not_found, 162× 429 busy) | page.sign-in 171 ms |
| new | active | 0.6 / 0.9 / 1.1 | 131 → 138 (138) | 0.022 | 1.29 | 1131 (17.1/s) | 0 | page.tile-doc 22 ms |
| new | ramp ×2 | 0.6 / 0.8 / 2.3 | 138 → 140 (140) | 0.034 | 1 | 2046 (34.1/s) | 0 | page.data-put 8.7 ms |
| new | ramp ×4 | 0.5 / 0.8 / 1.8 | 140 → 141 (141) | 0.052 | 0.82 | 3807 (63.5/s) | 0 | page.chat-send 15 ms |
| new | ramp ×8 | 0.5 / 0.9 / 5.0 | 141 → 143 (143) | 0.08 | 0.65 | 7335 (122.3/s) | 0 | page.tile-doc 14 ms |
| new | ramp ×16 | 0.5 / 0.8 / 5.8 | 143 → 144 (144) | 0.122 | 0.5 | 14515 (241.9/s) | 0 | page.tile-doc 20 ms |
| new | ramp ×32 | 0.5 / 1.0 / 5.3 | 145 → 146 (146) | 0.202 | 0.42 | 29107 (485.1/s) | 0 | page.query 18 ms |
| new | ramp ×64 | 0.4 / 1.4 / 5.0 | 146 → 147 (147) | 0.325 | 0.34 | 57712 (961.9/s) | 0 | page.query 15 ms |
| new | ramp ×128 | 0.4 / 2.2 / 4.8 | 148 → 150 (150) | 0.571 | 0.3 | 114794 (1913.2/s) | 0 | page.query 40 ms |
| new | ramp ×256 | 0.4 / 4.1 / 13 | 151 → 158 (160) | 0.968 | 0.26 | 224404 (3740.1/s) | 0 | page.tile-doc 178 ms |
| new | ramp ×512 | 0.5 / 6.5 / 9.4 | 169 → 183 (184) | 0.816 | 0.23 | 214789 (3573.9/s) | 0 | page.tile-doc 1583 ms |
| new | most board-reads | 0.6 / 2.3 / 2.8 | 182 → 182 (182) | 3.171 | 0.48 | 66505 (6584.7/s) | 0 | page.board-read 14 ms |
| new | most tile-reads | 0.7 / 2.7 / 3.8 | 182 → 182 (182) | 2.953 | 0.09 | 343761 (34035.7/s) | 0 | page.tile-read 4.0 ms |
| new | most tile-writes | 0.6 / 3.7 / 5.1 | 182 → 182 (182) | 2.546 | 0.42 | 61922 (6130.9/s) | 0 | page.tile-write 18 ms |
| new | sleep | 0.6 / 0.9 / 16 | 182 → 184 (184) | 0.013 | 1.3 | 851 (10.0/s) | 26 (26× 404 not_found) | page.tile-doc 157 ms |
| old-5000 | first | 1.3 / 2.1 / 5.4 | 240 → 217 (240) | 0.064 | – | 0 (0.0/s) | 0 | – |
| old-5000 | idle | 1.2 / 1.7 / 6.0 | 217 → 217 (217) | 0.019 | – | 0 (0.0/s) | 0 | – |
| old-5000 | connected | 0.9 / 6.1 / 56 | 266 → 389 (446) | 0.207 | 3.91 | 4004 (52.9/s) | 154 (154× 429 busy) | runner.snapshot 212 ms |
| old-5000 | active | 0.9 / 1.5 / 12 | 389 → 353 (393) | 0.052 | 2.96 | 1164 (17.6/s) | 0 | page.query 18 ms |
| old-5000 | ramp ×2 | 0.7 / 1.8 / 6.3 | 353 → 361 (361) | 0.063 | 1.81 | 2083 (34.7/s) | 0 | page.chat-send 7.3 ms |
| old-5000 | ramp ×4 | 0.7 / 1.1 / 3.4 | 361 → 368 (368) | 0.087 | 1.37 | 3805 (63.4/s) | 0 | page.chat-send 14 ms |
| old-5000 | ramp ×8 | 0.6 / 1.1 / 2.7 | 369 → 384 (387) | 0.124 | 0.99 | 7492 (124.9/s) | 0 | page.chat-send 18 ms |
| old-5000 | ramp ×16 | 0.7 / 2.9 / 7.3 | 386 → 393 (393) | 0.198 | 0.81 | 14680 (244.7/s) | 0 | page.query 15 ms |
| old-5000 | ramp ×32 | 0.7 / 4.4 / 12 | 391 → 396 (398) | 0.344 | 0.71 | 29014 (483.6/s) | 0 | page.chat-send 19 ms |
| old-5000 | ramp ×64 | 0.6 / 4.1 / 12 | 398 → 404 (406) | 0.568 | 0.59 | 57589 (959.8/s) | 0 | page.chat-send 29 ms |
| old-5000 | ramp ×128 | 2.7 / 17 / 21 | 403 → 418 (419) | 1.014 | 0.53 | 115165 (1919.4/s) | 0 | page.query 58 ms |
| old-5000 | ramp ×256 | 3479 / 49275 / 54357 | 431 → 853 (856) | 2.67 | 1.11 | 144723 (2412.1/s) | 18 (16× 0 timeout, 2× 404 unknown_query) | runner.run-events 27975 ms |
| old-fresh | most board-reads | 33 / 66 / 70 | 236 → 392 (392) | 1.393 | 1.2 | 11748 (1163.2/s) | 0 | page.board-read 80 ms |
| old-fresh | most tile-reads | 6.0 / 12 / 19 | 405 → 470 (470) | 1.583 | 0.2 | 78728 (7794.9/s) | 0 | page.tile-read 14 ms |
| old-fresh | most tile-writes | 14 / 34 / 62 | 473 → 492 (492) | 1.859 | 0.67 | 27729 (2772.9/s) | 0 | page.tile-write 51 ms |
| old | first | 1.3 / 2.0 / 5.2 | 233 → 210 (259) | 0.035 | – | 0 (0.0/s) | 0 | – |
| old | idle | 1.2 / 1.6 / 2.7 | 210 → 211 (211) | 0.02 | – | 0 (0.0/s) | 0 | – |
| old | connected | 1.0 / 8.1 / 23 | 284 → 322 (431) | 0.217 | 4.11 | 4012 (52.8/s) | 162 (162× 429 busy) | runner.snapshot 222 ms |
| old | active | 0.8 / 1.2 / 5.7 | 321 → 335 (335) | 0.047 | 2.77 | 1125 (17.0/s) | 0 | page.tile-doc 13 ms |
| old | ramp ×2 | 0.7 / 1.4 / 2.6 | 335 → 346 (346) | 0.059 | 1.75 | 2019 (33.6/s) | 0 | page.chat-send 7.1 ms |
| old | ramp ×4 | 0.7 / 1.3 / 8.0 | 347 → 352 (352) | 0.089 | 1.4 | 3811 (63.5/s) | 0 | page.query 15 ms |
| old | ramp ×8 | 0.6 / 1.1 / 1.5 | 358 → 368 (370) | 0.122 | 1 | 7321 (122.0/s) | 0 | page.tile-doc 17 ms |
| old | ramp ×16 | 0.6 / 2.9 / 6.4 | 369 → 372 (374) | 0.195 | 0.8 | 14620 (243.7/s) | 0 | page.tile-doc 18 ms |
| old | ramp ×32 | 0.7 / 1.2 / 4.9 | 373 → 379 (382) | 0.34 | 0.7 | 28975 (482.9/s) | 0 | page.chat-send 21 ms |
| old | ramp ×64 | 0.6 / 1.1 / 5.5 | 382 → 396 (397) | 0.569 | 0.59 | 57708 (961.8/s) | 0 | page.chat-send 28 ms |
| old | ramp ×128 | 2.5 / 17 / 55 | 395 → 414 (415) | 1.032 | 0.54 | 115077 (1918.0/s) | 0 | page.chat-send 42 ms |
| old | ramp ×256 | 848 / 19745 / 20762 | 429 → 878 (879) | 1.909 | 0.7 | 164125 (2735.4/s) | 1 (1× 404 unknown_query) | page.search 20153 ms |
| old | most board-reads | 54 / 86 / 87 | 883 → 885 (885) | 1.195 | 1.5 | 8046 (796.6/s) | 0 | page.board-read 97 ms |
| old | most tile-reads | 12 / 71 / 81 | 885 → 884 (885) | 1.425 | 0.37 | 39246 (3885.7/s) | 0 | page.tile-read 22 ms |
| old | most tile-writes | 27 / 57 / 81 | 884 → 885 (885) | 1.806 | 1.13 | 16076 (1591.7/s) | 0 | page.tile-write 56 ms |
| old | sleep | 1.1 / 9.3 / 37 | 885 → 610 (885) | 0.048 | 4.38 | 860 (11.0/s) | 0 | runner.snapshot 221 ms |

## The old and the new server

The hub in TypeScript and the one in Rust that takes its place, each with the same accounts and the same work on the same machine. The stage `most` comes after the ramp, which goes on until a hub gives way: its numbers are those of a hub that was just asked for too much. A run with that stage alone says what a fresh one gives.

### old-5000, new-5000

| What | Old server | New server |
| --- | --- | --- |
| Start with all accounts, to the first answer | 7,662 ms | 31 ms |
| Memory with nobody there | 217 MB | 42 MB |
| Memory with the runners and the pages connected | 389 MB | 135 MB |
| Memory, the most over the whole run | 856 MB | 202 MB |
| Processor in the active stage | 5.2 % of a core | 2 % of a core |
| The most requests a second that it held, as people mix them | 1,919 a second | 3,785 a second |
| … and within how long it answered 99 of 100 questions that need nothing | 17 ms | 3.4 ms |
| `page.board` as people use it: half within, 99 of 100 within | 9.2 ms, 20 ms | 7.6 ms, 14 ms |
| `page.tile-doc` as people use it: half within, 99 of 100 within | 3.3 ms, 6.7 ms | 2.1 ms, 17 ms |
| `page.data-get` as people use it: half within, 99 of 100 within | 1.8 ms, 3.0 ms | 1.6 ms, 2.8 ms |
| `page.data-put` as people use it: half within, 99 of 100 within | 3.5 ms, 6.2 ms | 2.5 ms, 5.0 ms |
| `page.query` as people use it: half within, 99 of 100 within | 4.7 ms, 18 ms | 3.8 ms, 9.1 ms |
| `page.shared-data` as people use it: half within, 99 of 100 within | 2.5 ms, 5.9 ms | 1.7 ms, 5.3 ms |
| `page.search` as people use it: half within, 99 of 100 within | 3.5 ms, 8.9 ms | 2.0 ms, 13 ms |
| `page.chat-send` as people use it: half within, 99 of 100 within | 7.6 ms, 12 ms | 4.5 ms, 6.7 ms |

### old-fresh, new-fresh

| What | Old server | New server |
| --- | --- | --- |
| Memory, the most over the whole run | 492 MB | 82 MB |
| Most board-reads a second | 1,163 a second | 6,214 a second |
| … and the processor's time for each | 1.2 ms | 0.51 ms |
| Most tile-reads a second | 7,795 a second | 39,478 a second |
| … and the processor's time for each | 0.2 ms | 0.08 ms |
| Most tile-writes a second | 2,773 a second | 7,315 a second |
| … and the processor's time for each | 0.67 ms | 0.37 ms |

### old, new

| What | Old server | New server |
| --- | --- | --- |
| Start with all accounts, to the first answer | 1,813 ms | 32 ms |
| Memory with nobody there | 211 MB | 42 MB |
| Memory with the runners and the pages connected | 322 MB | 130 MB |
| Memory, the most over the whole run | 885 MB | 194 MB |
| Processor in the active stage | 4.7 % of a core | 2.2 % of a core |
| The most requests a second that it held, as people mix them | 1,918 a second | 3,740 a second |
| … and within how long it answered 99 of 100 questions that need nothing | 17 ms | 4.1 ms |
| `page.board` as people use it: half within, 99 of 100 within | 8.5 ms, 17 ms | 5.9 ms, 16 ms |
| `page.tile-doc` as people use it: half within, 99 of 100 within | 3.1 ms, 13 ms | 2.5 ms, 22 ms |
| `page.data-get` as people use it: half within, 99 of 100 within | 1.7 ms, 3.6 ms | 1.8 ms, 2.8 ms |
| `page.data-put` as people use it: half within, 99 of 100 within | 2.9 ms, 6.4 ms | 2.7 ms, 5.2 ms |
| `page.query` as people use it: half within, 99 of 100 within | 4.3 ms, 5.2 ms | 4.7 ms, 8.6 ms |
| `page.shared-data` as people use it: half within, 99 of 100 within | 1.7 ms, 4.2 ms | 1.8 ms, 5.1 ms |
| `page.search` as people use it: half within, 99 of 100 within | 3.1 ms, 8.1 ms | 2.4 ms, 14 ms |
| `page.chat-send` as people use it: half within, 99 of 100 within | 7.6 ms, 12 ms | 5.3 ms, 8.1 ms |
| Most board-reads a second | 797 a second | 6,585 a second |
| … and the processor's time for each | 1.5 ms | 0.48 ms |
| Most tile-reads a second | 3,886 a second | 34,036 a second |
| … and the processor's time for each | 0.37 ms | 0.09 ms |
| Most tile-writes a second | 1,592 a second | 6,131 a second |
| … and the processor's time for each | 1.13 ms | 0.42 ms |

## new-5000: requests of the active stage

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

## new: requests of the active stage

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

## old-5000: requests of the active stage

| Kind | Count | Median ms | 95th | 99th | Longest | Failures |
| --- | --- | --- | --- | --- | --- | --- |
| chat.run | 9 | 12038 | 12046 | 12046 | 12046 | – |
| page.chat-send | 9 | 7.6 | 12 | 12 | 12 | – |
| page.data-get | 400 | 1.8 | 2.5 | 3.0 | 5.1 | – |
| page.data-put | 144 | 3.5 | 4.9 | 6.2 | 8.3 | – |
| page.query | 31 | 4.7 | 11 | 18 | 18 | – |
| page.search | 64 | 3.5 | 5.2 | 8.9 | 8.9 | – |
| page.shared-data | 204 | 2.5 | 4.4 | 5.9 | 8.4 | – |
| page.shared-list | 102 | 2.1 | 2.8 | 3.3 | 4.0 | – |
| page.tile-doc | 102 | 3.3 | 5.6 | 6.7 | 8.8 | – |
| runner.query-answer | 27 | 1.6 | 2.9 | 5.0 | 5.0 | – |
| runner.run-events | 63 | 2.1 | 4.1 | 6.5 | 6.5 | – |
| runner.trigger-answer | 9 | 1.3 | 2.4 | 2.4 | 2.4 | – |

## old: requests of the active stage

| Kind | Count | Median ms | 95th | 99th | Longest | Failures |
| --- | --- | --- | --- | --- | --- | --- |
| chat.run | 9 | 12038 | 12046 | 12046 | 12046 | – |
| page.chat-send | 9 | 7.6 | 12 | 12 | 12 | – |
| page.data-get | 419 | 1.7 | 2.2 | 3.6 | 7.8 | – |
| page.data-put | 140 | 2.9 | 3.9 | 6.4 | 6.6 | – |
| page.query | 26 | 4.3 | 5.2 | 5.2 | 5.2 | – |
| page.search | 61 | 3.1 | 3.8 | 8.1 | 8.1 | – |
| page.shared-data | 182 | 1.7 | 3.6 | 4.2 | 4.3 | – |
| page.shared-list | 91 | 1.8 | 2.2 | 4.2 | 4.2 | – |
| page.tile-doc | 91 | 3.1 | 5.6 | 13 | 13 | – |
| runner.query-answer | 25 | 1.5 | 1.8 | 2.2 | 2.2 | – |
| runner.run-events | 63 | 2.0 | 3.8 | 5.0 | 5.0 | – |
| runner.trigger-answer | 9 | 1.2 | 1.9 | 1.9 | 1.9 | – |
