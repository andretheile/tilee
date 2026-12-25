# What every workspace gets

The tests in this folder are about `workspace-template/`: the command `bin/board`, by which an agent, a tile's script or a person at a terminal asks for everything that Tilee does; the manuals that tell the agents of it; and the example tiles.

```sh
pnpm template:test            # builds what it needs first
pnpm template:test library    # one file of them
```

They run the command as an agent's run does, in a repository made from the template, and look at what it prints, at its exit code and at what is on the board then. What it asks for is answered by a real server, that of [`e2e/api`](../api/README.md), and not by a list of made-up answers: a command that asks for something the server does not know shows here.

`support/at-work.ts` is Ann with her workspace at work: `board` runs the command as she does herself or as a script does, and `chat`, `builder` and `routine` begin a run of an agent, whose commands go by that run's rights. `support/repository.ts` is a repository without a server, for what the command decides by itself. `support/stand-in-runner.ts` stands in for the runner, for the few things that the runner answers and not the server.

Which paths a run may use is not up to the command: that is in `crates/rules/src/run_paths.rs`, and [`e2e/workspace`](../workspace/README.md) shows that the runner keeps to it.
