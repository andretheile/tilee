# The hub under stress

Made by `node eval/stress.mjs table` from `2026-12-19-pc-2026-12-19.json`, `2026-12-20-pc-2026-12-19-soak.json`. Each scenario ran in a hub of its own, started from its own copy of the run's seeded accounts, on one machine (eval/README.md, "The hub under stress"). A scenario passed when every verdict held; the verdicts' bounds are named in each scenario's file. Times compare only between runs on the same machine.

| Run | Machine | Accounts, runners, pages | Commit |
| --- | --- | --- | --- |
| pc-2026-12-19 | AMD Ryzen 7 9800X3D 8-Core Processor, 16 cores, 12 GB, Linux 6.8.0-155-generic x64, Node v24.22.3 | 1000, 100, 100 | 610eb40f |
| pc-2026-12-19-soak | AMD Ryzen 7 9800X3D 8-Core Processor, 16 cores, 12 GB, Linux 6.8.0-155-generic x64, Node v24.22.3 | 1000, 100, 100 | 610eb40f |

| Run | Scenario | Outcome | Key numbers | Seconds |
| --- | --- | --- | --- | --- |
| pc-2026-12-19 | hub-kill | passed | down 397, 392, 396 ms; everyone back after 2.2 s at the last; gaps 669, 485, 491 ms; 428 runs accepted (13 done (read when the stream opened again), 415 done) | 111 |
| pc-2026-12-19 | hub-stop | passed | down 767, 616, 713 ms; everyone back after 2.9 s at the last; gaps 770, 823, 743 ms; 434 runs accepted (414 done, 20 done (read when the stream opened again)) | 105 |
| pc-2026-12-19 | signins | failed: everyone is in at the end, each having come back when told to, within 180 s (measured {"in":273,"of":1000,"lastInS":31.8}) | 273 of 1000 in after 31.8 s, 8.6/s; refusals 25002× 429 busy, 727× 429 too_many_attempts | 34 |
| pc-2026-12-19 | noisy | passed | loop 99th 1.4 / 1.3 / 1.6 ms (baseline / page flood / workspace flood); flood requests 1085 and 313493 | 216 |
| pc-2026-12-19 | chats | passed | 100 runners: 100 at once, lag 2.4/1334.7 ms, loop 99th 5.1 ms; 200 runners: 200 at once, lag 2.1/1394.8 ms, loop 99th 7 ms; 400 runners: 400 at once, lag 2.9/1920.1 ms, loop 99th 19.9 ms; 800 runners: 800 at once, lag 33.8/9959.5 ms, loop 99th 59.1 ms | 355 |
| pc-2026-12-19 | streams | passed | 5000 streams open; 120 bytes of heap per stream (resident 33292); loop 99th at rest 1.3 ms; fan-out to 5000/5000 in 132.7 ms at the last | 72 |
| pc-2026-12-19 | herd | passed | morning: 100/100 ran once, start median 13.6 s, last end 26.4 s after the minute; 0 starts refused; room for 25: 100/100 ran once, start median 258.6 s, last end 900.3 s after the minute; 150 starts refused | 1494 |
| pc-2026-12-19 | big | passed | longest pause 28 ms; big.board 5.3 ms, big.chat 5.6 ms, big.data-get 7.2 ms, big.data-put 14.5 ms, big.history 4.9 ms, big.search 1.7 ms, big.snapshot 448.2 ms | 226 |
| pc-2026-12-19 | runner-loss | passed | dropped: 50/50 ended ({"done":50}), last after 6 s; restarted: 50/50 ended ({"failed":50}), last after 309 s | 332 |
| pc-2026-12-19 | slow-readers | passed | hub cut 100 of 100 slow streams; RSS 446 → 471 MB (most); growth in the last half 0.3 MB a minute | 161 |
| pc-2026-12-19-soak | soak | passed | heap 0.2 MB an hour, open files 584 → 586, streams 100 → 100, log 0 MB an hour over 240 minutes | 14440 |
