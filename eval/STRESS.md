# The hub under stress

Made by `node eval/stress.mjs table` from `2026-12-25-new-soak.json`, `2026-12-25-new.json`, `2026-12-25-old-again-2.json`, `2026-12-25-old-again.json`, `2026-12-25-old.json`. Each scenario ran in a hub of its own, started from its own copy of the run's seeded accounts, on one machine (eval/README.md, "The hub under stress"). A scenario passed when every verdict held; the verdicts' bounds are named in each scenario's file. Times compare only between runs on the same machine.

| Run | Server | Machine | Accounts, runners, pages | Commit |
| --- | --- | --- | --- | --- |
| new-soak | new | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 80db4866 |
| new | new | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 80db4866 |
| old-again-2 | old | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | e744c3d4 |
| old-again | old | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | e744c3d4 |
| old | old | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 34c27a81 |

| Run | Scenario | Outcome | Key numbers | Seconds |
| --- | --- | --- | --- | --- |
| new-soak | soak | passed | memory 3.5 MB an hour, open files 567 → 568, streams 100 → 100, log 0 MB an hour over 30 minutes | 1889 |
| new | hub-kill | passed | down 72, 67, 60 ms; everyone back after 4.5 s at the last; gaps 198, 68, 226 ms; 438 runs accepted (389 done, 49 done (read when the stream opened again)) | 99 |
| new | hub-stop | passed | down 226, 159, 113 ms; everyone back after 4.9 s at the last; gaps 59, 206, 200 ms; 437 runs accepted (429 done, 8 done (read when the stream opened again)) | 100 |
| new | signins | passed | 1000 of 1000 in after 127.3 s, 7.9/s; refusals 54432× 429 busy | 132 |
| new | noisy | passed | wait 99th 1.1 / 0.9 / 3 ms (baseline / page flood / workspace flood); flood requests 1153 and 141362 | 211 |
| new | chats | passed | 100 runners: 100 at once, lag 1.4/24.2 ms, wait 99th 1.3 ms; 200 runners: 200 at once, lag 2.1/76.2 ms, wait 99th 1.4 ms; 400 runners: 400 at once, lag 2.4/66.8 ms, wait 99th 1.3 ms; 800 runners: 800 at once, lag 3.8/169.6 ms, wait 99th 1.6 ms | 300 |
| new | streams | passed | 5000 streams open; 16386 bytes of memory per stream; wait 99th at rest 1.3 ms; fan-out to 5000/5000 in 81.5 ms at the last | 86 |
| new | herd | passed | morning: 100/100 ran once, start median 19.5 s, last end 31.6 s after the minute; 0 starts refused; room for 25: 100/100 ran once, start median 329.7 s, last end 971.7 s after the minute; 225 starts refused | 1544 |
| new | big | passed | longest wait 6.6 ms; big.board 9.5 ms, big.chat 1.9 ms, big.data-get 9.3 ms, big.data-put 69.7 ms, big.history 11.6 ms, big.search 2 ms, big.snapshot 70.6 ms | 221 |
| new | runner-loss | passed | dropped: 50/50 ended ({"done":50}), last after 6 s; restarted: 50/50 ended ({"failed":50}), last after 303 s | 321 |
| new | slow-readers | passed | hub cut 100 of 100 slow streams; RSS 134 → 164 MB (most); growth in the last half 0.5 MB a minute | 153 |
| old-again-2 | hub-stop | passed | down 2258, 2450, 2188 ms; everyone back after 2.4 s at the last; gaps 2253, 2425, 2155 ms; 400 runs accepted (365 done, 35 done (read when the stream opened again)) | 109 |
| old-again-2 | signins | failed: everyone is in at the end, each having come back when told to, within 180 s (measured {"in":424,"of":1000,"lastInS":31}) | 424 of 1000 in after 31 s, 13.7/s; refusals 23453× 429 busy, 576× 429 too_many_attempts | 39 |
| old-again-2 | big | passed | longest wait 16.4 ms; big.board 12 ms, big.chat 10.7 ms, big.data-get 13.9 ms, big.data-put 56 ms, big.history 8.1 ms, big.search 3.3 ms, big.snapshot 170.7 ms | 218 |
| old-again | hub-kill | failed: the hub's log after each start holds no error (measured {"errorLines":1}) | down 2251, 2594, 2146 ms; everyone back after 2.8 s at the last; gaps 2223, 2590, 2096 ms; 400 runs accepted (361 done, 39 done (read when the stream opened again)) | 104 |
| old-again | noisy | passed | wait 99th 2.5 / 1.5 / 7.8 ms (baseline / page flood / workspace flood); flood requests 1007 and 149410 | 215 |
| old-again | chats | passed | 100 runners: 100 at once, lag 2.5/90.3 ms, wait 99th 22.1 ms; 200 runners: 200 at once, lag 2.8/61.1 ms, wait 99th 21.5 ms; 400 runners: 400 at once, lag 1.9/37 ms, wait 99th 17.3 ms; 800 runners: 800 at once, lag 3.1/99.6 ms, wait 99th 84.4 ms | 312 |
| old-again | streams | passed | 5000 streams open; 27496 bytes of memory per stream; wait 99th at rest 1.9 ms; fan-out to 5000/5000 in 101.4 ms at the last | 88 |
| old | hub-kill | failed: the hub's log after each start holds no error (measured {"errorLines":3}) | down 3014, 3315, 3564 ms; everyone back after 3.3 s at the last; gaps 2998, 3317, 3553 ms; 387 runs accepted (361 done, 26 done (read when the stream opened again)) | 119 |
| old | hub-stop | passed | down 3858, 2943, 2974 ms; everyone back after 2.2 s at the last; gaps 4206, 1, 10 ms; 389 runs accepted (339 done, 50 done (read when the stream opened again)) | 123 |
| old | signins | failed: everyone is in at the end, each having come back when told to, within 180 s (measured {"in":409,"of":1000,"lastInS":31.4}) | 409 of 1000 in after 31.4 s, 13/s; refusals 23657× 429 busy, 591× 429 too_many_attempts | 43 |
| old | noisy | passed | wait 99th 11.3 / 3.4 / 8.3 ms (baseline / page flood / workspace flood); flood requests 1069 and 98582 | 225 |
| old | chats | passed | 100 runners: 100 at once, lag 3/68.2 ms, wait 99th 32 ms; 200 runners: 200 at once, lag 2.5/58.1 ms, wait 99th 36.3 ms; 400 runners: 400 at once, lag 2.8/54.9 ms, wait 99th 35.7 ms; 800 runners: 800 at once, lag 4/517.1 ms, wait 99th 687.6 ms | 342 |
| old | streams | passed | 5000 streams open; 26752 bytes of memory per stream; wait 99th at rest 3.3 ms; fan-out to 5000/5000 in 142.3 ms at the last | 97 |
| old | herd | passed | morning: 100/100 ran once, start median 16.1 s, last end 28.2 s after the minute; 0 starts refused; room for 25: 100/100 ran once, start median 256.6 s, last end 898.4 s after the minute; 150 starts refused | 1457 |
| old | big | passed | longest wait 15.7 ms; big.board 12 ms, big.chat 10.6 ms, big.data-get 15.3 ms, big.data-put 59.7 ms, big.history 8.9 ms, big.search 3.3 ms, big.snapshot 179.7 ms | 223 |
| old | runner-loss | passed | dropped: 50/50 ended ({"done":50}), last after 6 s; restarted: 50/50 ended ({"failed":50}), last after 312 s | 339 |
| old | slow-readers | passed | hub cut 100 of 100 slow streams; RSS 416 → 429 MB (most); growth in the last half -3.1 MB a minute | 163 |
