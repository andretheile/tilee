# The hub under load

Made by `node eval/load.mjs table` from `2026-12-19-pc-2026-12-19-1000.json`, `2026-12-19-pc-2026-12-19-5000.json`. Each run started a hub of its own on one machine, seeded it with made-up accounts and went through the stages in order (eval/README.md, "The hub under load"). The main loop's delay is that of the stage alone, measured in the hub's process; the hub's memory is its whole process (its workers included); the processor column is the share of one core the hub used over the stage. Numbers compare only between runs on the same machine.

| Run | Machine | Accounts, runners, pages | Seeding | Start (median of 3) | Ramp gave way |
| --- | --- | --- | --- | --- | --- |
| pc-2026-12-19-1000 | AMD Ryzen 7 9800X3D 8-Core Processor, 16 cores, 12 GB, Linux 6.8.0-155-generic x64, Node v24.22.3 | 1000, 100, 100 | 57 s, data 71 MB (hub.sqlite 5 MB) | 361 ms (10 accounts: 361 ms) | ×128: the main loop's 99th of 100 was 187.2 ms; 2.6 % of requests failed or were refused; the benchmark could not keep the pace (4130 actions skipped, its own loop's 99th 5.4 ms) |
| pc-2026-12-19-5000 | AMD Ryzen 7 9800X3D 8-Core Processor, 16 cores, 12 GB, Linux 6.8.0-155-generic x64, Node v24.22.3 | 5000, 100, 100 | 322 s, data 348 MB (hub.sqlite 18 MB) | 408 ms (10 accounts: 363 ms) | ×128: the main loop's 99th of 100 was 189.6 ms; 2.4 % of requests failed or were refused; the benchmark could not keep the pace (4327 actions skipped, its own loop's 99th 4.9 ms) |

| Run | Stage | Main loop ms: median / 99th / longest | Hub RSS MB: start → end (most) | Processor (cores) | Requests | Failed | Slowest kind (99th) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| pc-2026-12-19-1000 | idle | 0.1 / 1.2 / 318 | 259 → 269 (269) | 0.042 | 0 (0.0/s) | 0 | – |
| pc-2026-12-19-1000 | connected | 0.1 / 3.1 / 310 | 305 → 417 (504) | 0.218 | 3976 (53.5/s) | 126 (126× 429 busy) | runner.snapshot 396 ms |
| pc-2026-12-19-1000 | active | 0.1 / 1.4 / 9.2 | 417 → 419 (419) | 0.043 | 1102 (16.6/s) | 0 | page.chat-send 24 ms |
| pc-2026-12-19-1000 | ramp ×2 | 0.1 / 1.4 / 12 | 420 → 416 (420) | 0.057 | 2067 (34.5/s) | 0 | page.search 12 ms |
| pc-2026-12-19-1000 | ramp ×4 | 0.1 / 1.4 / 21 | 416 → 426 (426) | 0.071 | 3789 (63.1/s) | 0 | page.search 15 ms |
| pc-2026-12-19-1000 | ramp ×8 | 0.1 / 1.5 / 8.9 | 426 → 433 (433) | 0.098 | 7418 (123.6/s) | 0 | runner.run-events 18 ms |
| pc-2026-12-19-1000 | ramp ×16 | 0.1 / 2.5 / 14 | 433 → 435 (435) | 0.155 | 14483 (241.4/s) | 0 | page.chat-send 21 ms |
| pc-2026-12-19-1000 | ramp ×32 | 0.1 / 6.5 / 30 | 435 → 436 (436) | 0.264 | 29075 (484.6/s) | 0 | page.chat-send 23 ms |
| pc-2026-12-19-1000 | ramp ×64 | 0.1 / 13 / 33 | 436 → 577 (577) | 0.428 | 57425 (957.1/s) | 0 | page.search 38 ms |
| pc-2026-12-19-1000 | ramp ×128 | 0.1 / 187 / 362 | 577 → 607 (607) | 0.634 | 102297 (1705.0/s) | 2623 (1332× 0 UND_ERR_CONNECT_TIMEOUT, 1291× 0 ECONNRESET) | page.search 51395 ms |
| pc-2026-12-19-1000 | sleep | 0.1 / 1.3 / 169 | 607 → 609 (609) | 0.035 | 863 (11.1/s) | 0 | runner.snapshot 258 ms |
| pc-2026-12-19-5000 | idle | 0.1 / 1.1 / 356 | 277 → 279 (279) | 0.025 | 0 (0.0/s) | 0 | – |
| pc-2026-12-19-5000 | connected | 0.1 / 1.5 / 32 | 294 → 408 (472) | 0.182 | 3976 (53.4/s) | 126 (126× 429 busy) | runner.snapshot 401 ms |
| pc-2026-12-19-5000 | active | 0.1 / 1.5 / 7.6 | 408 → 407 (410) | 0.044 | 1125 (16.9/s) | 0 | page.chat-send 22 ms |
| pc-2026-12-19-5000 | ramp ×2 | 0.1 / 1.3 / 21 | 407 → 404 (407) | 0.059 | 2071 (34.5/s) | 0 | page.query 17 ms |
| pc-2026-12-19-5000 | ramp ×4 | 0.1 / 1.5 / 8.0 | 404 → 406 (406) | 0.074 | 3867 (64.5/s) | 0 | page.query 17 ms |
| pc-2026-12-19-5000 | ramp ×8 | 0.1 / 1.5 / 9.6 | 406 → 410 (410) | 0.1 | 7387 (123.1/s) | 0 | page.query 22 ms |
| pc-2026-12-19-5000 | ramp ×16 | 0.1 / 2.5 / 24 | 410 → 412 (412) | 0.162 | 14655 (244.3/s) | 0 | page.query 21 ms |
| pc-2026-12-19-5000 | ramp ×32 | 0.1 / 6.2 / 21 | 412 → 423 (423) | 0.264 | 28793 (479.9/s) | 0 | page.query 28 ms |
| pc-2026-12-19-5000 | ramp ×64 | 0.1 / 14 / 32 | 423 → 568 (568) | 0.447 | 57514 (958.6/s) | 0 | page.query 48 ms |
| pc-2026-12-19-5000 | ramp ×128 | 0.1 / 190 / 350 | 568 → 607 (607) | 0.635 | 102422 (1707.0/s) | 2486 (1419× 0 UND_ERR_CONNECT_TIMEOUT, 1067× 0 ECONNRESET) | page.search 49692 ms |
| pc-2026-12-19-5000 | sleep | 0.1 / 1.3 / 246 | 607 → 609 (609) | 0.036 | 859 (9.8/s) | 0 | runner.trigger-answer 251 ms |

## pc-2026-12-19-1000: requests of the active stage

| Kind | Count | Median ms | 95th | 99th | Longest | Failures |
| --- | --- | --- | --- | --- | --- | --- |
| chat.run | 9 | 12038 | 12059 | 12059 | 12059 | – |
| page.chat-send | 9 | 9.6 | 24 | 24 | 24 | – |
| page.data-get | 417 | 0.9 | 2.0 | 6.3 | 7.9 | – |
| page.data-put | 133 | 2.7 | 5.5 | 10 | 11 | – |
| page.query | 29 | 3.8 | 6.6 | 6.8 | 6.8 | – |
| page.search | 65 | 2.0 | 5.7 | 12 | 12 | – |
| page.shared-data | 170 | 1.8 | 4.6 | 7.6 | 12 | – |
| page.shared-list | 85 | 1.1 | 3.7 | 9.2 | 9.2 | – |
| page.tile-doc | 85 | 2.3 | 4.9 | 12 | 12 | – |
| runner.query-answer | 28 | 2.5 | 3.6 | 4.4 | 4.4 | – |
| runner.run-events | 63 | 2.8 | 8.2 | 16 | 16 | – |
| runner.trigger-answer | 9 | 0.9 | 3.5 | 3.5 | 3.5 | – |

## pc-2026-12-19-5000: requests of the active stage

| Kind | Count | Median ms | 95th | 99th | Longest | Failures |
| --- | --- | --- | --- | --- | --- | --- |
| chat.run | 9 | 12034 | 12062 | 12062 | 12062 | – |
| page.chat-send | 9 | 9.3 | 22 | 22 | 22 | – |
| page.data-get | 418 | 0.8 | 2.0 | 6.7 | 22 | – |
| page.data-put | 155 | 2.7 | 4.7 | 8.7 | 9.7 | – |
| page.query | 32 | 4.0 | 11 | 21 | 21 | – |
| page.search | 60 | 2.0 | 5.0 | 8.7 | 8.7 | – |
| page.shared-data | 170 | 1.4 | 4.1 | 5.1 | 5.6 | – |
| page.shared-list | 85 | 1.1 | 2.3 | 6.9 | 6.9 | – |
| page.tile-doc | 85 | 2.1 | 3.6 | 10 | 10 | – |
| runner.query-answer | 30 | 2.7 | 9.8 | 20 | 20 | – |
| runner.run-events | 63 | 2.8 | 6.5 | 11 | 11 | – |
| runner.trigger-answer | 9 | 1.9 | 7.2 | 7.2 | 7.2 | – |
