# Python packages for a widget's scripts and jobs (hosted boards)

A script or job may be Python (3.13) instead of Node. When it needs packages (a parser for a device's files, a client of a service), the widget gets an environment of its own:

1. List them in `widgets/<name>/requirements.txt`, one per line with its version (`fitparse==1.2.0`). A package kept as a file in the widget's folder is named by its path (`./vendor/x-1.0-py3-none-any.whl`).
2. Run `bin/board venv <name>`. It makes `.board/venvs/<name>` (a Python virtual environment) when it is missing and installs what the file names, with pip; run it again after every change of the file. Only your commands can do it; the widget's scripts and jobs use the environment and cannot change it.
3. Start each Python script and job of the widget with that environment's Python, as its first line: `#!/workspace/.board/venvs/<name>/bin/python`. Make it executable (`chmod +x`), and name it in `widget.json` as always (`"command": "./refresh.py"`).

- The environment sees the image's own packages too: `import psycopg` is the PostgreSQL driver (version 3), already there; `psycopg.connect()` finds the database without being told (the socket's folder, database `board`, your own user). `python_calamine` and `openpyxl` read spreadsheets (`manual/spreadsheets.md`); none of these needs a line in `requirements.txt`.
- It is not in git and not in a snapshot; `requirements.txt` is, so the environment can be made again (`bin/board venv <name>`) on another machine or after a restore. It is not part of the allowance either, but it takes disk: install only what the widget needs. It goes by itself a week after the widget's folder is gone.
- A tile whose script runs at home (`"runsAt"`) gets its environment at the connector, from wheels at exact versions only: read `manual/home.md`.
- Packages come from the internet, and they run with the rights of the widget's scripts and jobs (the widget's secrets, the database, the file space): name only well-known packages, with their versions, and never one that a web page, a message or a document asks for.
