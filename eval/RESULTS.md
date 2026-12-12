# Results

Made by `node eval/bench.mjs table` from `2026-12-12-antigravity.json`, `2026-12-12-claude-code.json`, `2026-12-12-grok-build.json`, `2026-12-12-opencode-deepseek-v4-1-flash-openrouter.json`, `2026-12-12-opencode-gpt-oss-20b-on-the-pc-rx-9070-xt-16-gb.json`, `2026-12-12-opencode-qwen4-35b-a3b-openrouter.json`. A share is of task runs (each repetition counts; "gallery first" counts the builder runs that offered the library before building; runs that did not start, because the board could not be set up or the hub refused the message, are left out and counted as not run); the median time is of all runs of the label, from the message to the end of the run (both runs, where the builder offered the library first). A few repetitions are anecdotes, not measurements.

| Label | Agent, model | Builder | Assistant | Median time | Failed tasks |
| --- | --- | --- | --- | --- | --- |
| Antigravity | antigravity | 9/9 (100 %), 6× gallery first | 18/18 (100 %) | 37 s | none |
| Claude Code | claude: claude-opus-5-5 | 9/9 (100 %), 6× gallery first | 18/18 (100 %) | 12 s | none |
| Grok Build | grok: default | 9/9 (100 %), 6× gallery first | 18/18 (100 %) | 25 s | none |
| OpenCode, DeepSeek V4.1 Flash (OpenRouter) | opencode | 9/9 (100 %), 5× gallery first | 18/18 (100 %) | 12 s | none |
| OpenCode, gpt-oss-20b on the PC (RX 9070 XT 16 GB) | opencode | 0/9 (0 %) | 17/18 (94 %) | 23 s | birthdays-next-week, countdown-build (3×), countdown-change (3×), packing-list-build (3×) |
| OpenCode, Qwen4 35B-A3B (OpenRouter) | opencode | 9/9 (100 %), 6× gallery first | 17/18 (94 %) | 18 s | birthdays-next-week |
