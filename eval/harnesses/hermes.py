#!/opt/hermes/.venv/bin/python
"""Hermes Agent in the place where a workspace has its OpenCode (README.md): it takes the options that the runner gives
OpenCode 1.19 (crates/runner/src/agents/opencode.rs), and says what Hermes does in OpenCode's lines.

Hermes runs as a library in this process. Its own command starts a service that stays and does the work. That one would be
outside of the run, and a workspace takes no command from there."""

import argparse
import json
import os
import re
import sys
import traceback
import uuid
from pathlib import Path

HERMES = Path("/opt/hermes")
HARNESS = Path("/opt/harness")
# What Hermes calls its tools, in the words of OpenCode 1.19.
TOOLS = {"terminal": "bash", "todo_list": "todowrite", "web_extract": "webfetch", "web_search": "websearch"}


def options(args):
    parser = argparse.ArgumentParser()
    for name in ("--format", "--dir", "--session", "--model", "--variant", "--title"):
        parser.add_argument(name)
    return parser.parse_args(args)


def toolsets(rules):
    """The groups of tools that these rules of OpenCode leave to Hermes. Its tools for files, its memory, its skills and
    its helpers are out, as OpenCode's are: in a workspace an agent does everything by commands."""
    return ["terminal", "todo"] + (["web"] if rules.get("webfetch") == "allow" else [])


def thinking(effort):
    """How hard the model thinks: as its server has it unless it is said, which is what OpenCode leaves it to. Left out,
    Hermes would ask for a medium effort."""
    return {"enabled": True, **({"effort": effort} if effort else {})}


def went_wrong(result):
    """What a tool says went wrong. A command that ended with another code than 0 has not: OpenCode counts it so, too."""
    try:
        said = json.loads(result)
    except (TypeError, ValueError):
        return None
    if not isinstance(said, dict) or not said.get("error") or said.get("exit_code", -1) >= 0:
        return None
    return str(said["error"])


class Lines:
    """The lines of one run."""

    def __init__(self, out, session, model):
        self.out, self.session, self.model = out, session, model
        self.texts = 0

    def write(self, kind, part=None, **more):
        line = {"type": kind, "sessionID": self.session, **more}
        if part is not None:
            line["part"] = part
        # In one piece: Hermes may use several tools at once.
        self.out.write(f"{json.dumps(line)}\n")
        self.out.flush()

    def begins(self):
        provider, _, name = self.model.partition("/")
        self.write("step_start", {"providerID": provider, "modelID": name})

    def says(self, text):
        if text and text.strip():
            self.texts += 1
            self.write("text", {"id": f"text-{self.texts}", "text": text.strip()})

    def has_used(self, call, name, its_input, result):
        wrong = went_wrong(result)
        state = {"status": "error", "error": wrong} if wrong else {"status": "completed"}
        self.write("tool_use", {"callID": call, "tool": TOOLS.get(name, name), "state": {"input": its_input, **state}})

    def ends(self, tokens):
        self.write("step_finish", {"reason": "stop", "tokens": {"input": tokens, "cache": {"read": 0, "write": 0}}})

    def fails(self, message):
        self.write("error", error={"name": "HermesError", "data": {"message": message}})


def run(args, out):
    asked, model = options(args), json.loads((HARNESS / "model.json").read_text())
    home = Path.home() / ".local/share/hermes"
    session = asked.session or f"hermes-{uuid.uuid4().hex}"
    # A name that came from here, and nothing that leads elsewhere.
    if not re.fullmatch(r"hermes-[0-9a-f]{32}", session):
        raise ValueError("there is no such session")
    kept = home / "sessions-of-tilee" / f"{session}.json"
    history = json.loads(kept.read_text()) if asked.session else None
    prompt = sys.stdin.read()
    os.chdir(asked.dir)

    kept.parent.mkdir(parents=True, exist_ok=True)
    settings = {
        "model": {"default": model["name"], "provider": "custom", "base_url": model["url"], "context_length": model["context"]},
        "terminal": {"backend": "local", "cwd": asked.dir, "home_mode": "real"},
        # It would put its list of steps behind a search for tools, which pays with dozens of them. With the few that it has here
        # the search is most of what the model sees, and a small one calls nothing else.
        "tools": {"tool_search": {"enabled": "off"}},
        # The search that both OpenCodes have here (opencode.mjs). By itself it would go on to another when Exa has enough of it.
        "web": {"backend": "exa", "provider_tier": {"exa": "free", "parallel": "paid", "firecrawl": "paid", "keenable": "paid"}},
    }
    (home / "config.yaml").write_text(json.dumps(settings))
    os.environ.update(
        HERMES_HOME=str(home),
        HERMES_RUNTIME_DIR=str(HERMES / "tools"),
        HERMES_DISABLE_LAZY_INSTALLS="1",
        # What a command may do is for the user it runs as. Nobody is there to be asked.
        HERMES_YOLO_MODE="1",
        TERMINAL_CWD=asked.dir,
    )
    sys.path.insert(0, str(HERMES))
    from agent.ssl_verify import install_truststore

    install_truststore()
    from run_agent import AIAgent

    lines = Lines(out, session, asked.model or f"local/{model['name']}")
    lines.begins()
    agent = AIAgent(
        base_url=model["url"],
        api_key="none",
        provider="custom",
        model=lines.model.partition("/")[2],
        max_tokens=model["output"],
        quiet_mode=True,
        enabled_toolsets=toolsets(json.loads(os.environ.get("OPENCODE_PERMISSION", "{}"))),
        reasoning_config=thinking(asked.variant),
        skip_context_files=True,
        skip_memory=True,
        skip_background_review=True,
        session_id=session,
        cwd=asked.dir,
        tool_complete_callback=lines.has_used,
        interim_assistant_callback=lambda text, **_: lines.says(text),
    )
    result = agent.run_conversation(prompt, conversation_history=history)
    kept.write_text(json.dumps(result["messages"], default=str))
    if result.get("failed") or not result.get("final_response"):
        lines.fails(str(result.get("error") or result.get("turn_exit_reason") or "Hermes gave no answer"))
        return 1
    lines.says(result["final_response"])
    lines.ends(result.get("last_prompt_tokens") or 0)
    return 0


def main(args):
    if args == ["auth", "list"]:
        print("└  1 credentials")
        return 0
    if args[:1] != ["run"]:
        print((HARNESS / "version").read_text().strip())
        return 0
    # Whatever Hermes prints goes to the runner's log, and only the lines of the run to where it reads them.
    out = os.fdopen(os.dup(1), "w")
    os.dup2(2, 1)
    try:
        code = run(args[1:], out)
    except Exception as error:
        traceback.print_exc()
        Lines(out, "", "local/").fails(f"{type(error).__name__}: {error}")
        code = 1
    out.flush()
    sys.stdout.flush()
    sys.stderr.flush()
    # Threads of its own, such as those that watch a terminal, would hold a process that has nothing more to say.
    os._exit(code)


if __name__ == "__main__":
    main(sys.argv[1:]) and sys.exit(1)
