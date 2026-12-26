# The hub under stress

Made by `node eval/stress.mjs table` from `2026-12-25-all.json`, `2026-12-25-everybody.json`, `2026-12-25-soak.json`, `2026-12-26-rush.json`. Each scenario ran in a hub of its own, started from its own copy of the run's seeded accounts, on one machine (eval/README.md, "The hub under stress"). A scenario passed when every verdict held; the verdicts' bounds are named in each scenario's file. Times compare only between runs on the same machine.

| Run | Machine | Accounts, runners, pages | Commit |
| --- | --- | --- | --- |
| all | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 80db4866 |
| everybody | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 5000, 100, 100 | b3cfe490 |
| soak | Intel(R) Xeon(R) Processor @ 2.10GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 80db4866 |
| rush | Intel(R) Xeon(R) Processor @ 2.80GHz, 4 cores, 16 GB, Linux 6.18.44-fc-v5705 x64, Node v22.24.0 | 1000, 100, 100 | 5b06c7a3 |

| Run | Scenario | Outcome | Key numbers | Seconds |
| --- | --- | --- | --- | --- |
| all | hub-kill | passed | down 72, 67, 60 ms; everyone back after 4.5 s at the last; gaps 198, 68, 226 ms; 438 runs accepted (389 done, 49 done (read when the stream opened again)) | 99 |
| all | hub-stop | passed | down 226, 159, 113 ms; everyone back after 4.9 s at the last; gaps 59, 206, 200 ms; 437 runs accepted (429 done, 8 done (read when the stream opened again)) | 100 |
| all | signins | passed | 1000 of 1000 in after 127.3 s, 7.9/s; refusals 54432× 429 busy | 132 |
| all | noisy | passed | wait 99th 1.1 / 0.9 / 3 ms (baseline / page flood / workspace flood); flood requests 1153 and 141362 | 211 |
| all | chats | passed | 100 runners: 100 at once, lag 1.4/24.2 ms, wait 99th 1.3 ms; 200 runners: 200 at once, lag 2.1/76.2 ms, wait 99th 1.4 ms; 400 runners: 400 at once, lag 2.4/66.8 ms, wait 99th 1.3 ms; 800 runners: 800 at once, lag 3.8/169.6 ms, wait 99th 1.6 ms | 300 |
| all | streams | passed | 5000 streams open; 16386 bytes of memory per stream; wait 99th at rest 1.3 ms; fan-out to 5000/5000 in 81.5 ms at the last | 86 |
| all | herd | passed | morning: 100/100 ran once, start median 19.5 s, last end 31.6 s after the minute; 0 starts refused; room for 25: 100/100 ran once, start median 329.7 s, last end 971.7 s after the minute; 225 starts refused | 1544 |
| all | big | passed | longest wait 6.6 ms; big.board 9.5 ms, big.chat 1.9 ms, big.data-get 9.3 ms, big.data-put 69.7 ms, big.history 11.6 ms, big.search 2 ms, big.snapshot 70.6 ms | 221 |
| all | runner-loss | passed | dropped: 50/50 ended ({"done":50}), last after 6 s; restarted: 50/50 ended ({"failed":50}), last after 303 s | 321 |
| all | slow-readers | passed | hub cut 100 of 100 slow streams; RSS 134 → 164 MB (most); growth in the last half 0.5 MB a minute | 153 |
| everybody | everybody | passed | 5000 workspaces asleep take 0.014 of a core, wait 99th 1.2 ms; with 1000 tiles shared with everybody a board opens in 6.2 ms (99th 15) and the list of them in 37 ms (99th 44.2); with 2000 pages open one is saved in 2.8 ms (99th 8.3) | 129 |
| soak | soak | passed | memory 3.5 MB an hour, open files 567 → 568, streams 100 → 100, log 0 MB an hour over 30 minutes | 1889 |
| rush | rush | passed | with the limits nobody set 15 of 40 get a code (429 too_many_mails); 5/s: wait 99th 2.7 ms, front page 99th 17.7 ms, 0.186 cores, 0 failed; 20/s: wait 99th 5.9 ms, front page 99th 16.2 ms, 0.201 cores, 0 failed; 80/s: wait 99th 8.7 ms, front page 99th 74.4 ms, 0.767 cores, 0 failed; 160/s: wait 99th 5.6 ms, front page 99th 95.1 ms, 1.442 cores, 0 failed; 199 accounts made; 103 of 153 at once into 103 places in 28.3 s | 102 |
