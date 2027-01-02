# Third-party notices

Tilee's own code is under the Apache License 2.0 (`LICENSE`, `NOTICE`). This file names what in this
repository others made, under which licence, and what a copy has to carry.

## In this repository

### Fonts: Newsreader, Plus Jakarta Sans, JetBrains Mono

- **Where:** `shell/src/fonts/`, six WOFF2 files (Latin and Latin Extended). A built shell carries
  them too, under hashed names.
- **Origin:** unchanged copies of files of the npm packages `@fontsource-variable/newsreader`,
  `@fontsource-variable/plus-jakarta-sans` and `@fontsource-variable/jetbrains-mono`, version 5.3.1.
- **Licence:** SIL Open Font License 1.1.
- **Copyright:**
  - Copyright 2020 The Newsreader Project Authors (http://github.com/productiontype/Newsreader)
  - Copyright 2020 The Plus Jakarta Sans Project Authors (https://github.com/tokotype/PlusJakartaSans)
  - Copyright 2020 The JetBrains Mono Project Authors (https://github.com/JetBrains/JetBrainsMono)
- **What a copy carries:** `shell/src/fonts/OFL.txt`, which holds these copyright lines and the
  licence's whole text.

### Font: Iosevka Tilee, made from Iosevka

- **Where:** `shell/src/looks/fonts/`, two WOFF2 files. A built shell carries them too, under hashed
  names.
- **Origin:** changed copies of files of the npm package `@fontsource/iosevka`, version 5.3.1: fewer
  signs, and drawn larger. `iosevka_tilee.py` in the same folder makes them.
- **Licence:** SIL Open Font License 1.1.
- **Copyright:** Copyright (c) 2015-2023, Renzhi Li (aka. Belleve Invis, belleve@typeof.net)
- **What a copy carries:** `shell/src/looks/fonts/OFL.txt`, which holds this copyright line and the
  licence's whole text.

### Font: Familjen Grotesk

- **Where:** `shell/src/looks/fonts/`, two WOFF2 files (Latin and Latin Extended). A built shell
  carries them too, under hashed names.
- **Origin:** unchanged copies of files of the npm package
  `@fontsource-variable/familjen-grotesk`, version 5.3.1.
- **Licence:** SIL Open Font License 1.1.
- **Copyright:** Copyright 2021 The Familjen Grotesk Project Authors
  (https://github.com/Familjen-Sthlm/Familjen-Grotesk)
- **What a copy carries:** `shell/src/looks/fonts/OFL.txt`, which holds this copyright line and the
  licence's whole text.

### Fonts: Besley Tilee and Libre Franklin Tilee, from Besley and Libre Franklin

- **Where:** `shell/src/looks/fonts/`, four WOFF2 files (Latin and Latin Extended-A of each). A built
  shell carries them too, under hashed names.
- **Origin:** changed copies of files of the npm packages `@fontsource-variable/besley` and
  `@fontsource-variable/libre-franklin`, version 5.3.1, with fewer signs and weights, and Besley with
  a lower line. `leaf_fonts.py` in the same folder makes them.
- **Licence:** SIL Open Font License 1.1.
- **Copyright:** Copyright 2020 The Besley Project Authors
  (https://github.com/indestructible-type/Besley); Copyright 2020 The Libre Franklin Project Authors
  (https://github.com/googlefonts/Libre-Franklin)
- **What a copy carries:** `shell/src/looks/fonts/OFL.txt`, which holds these copyright lines and the
  licence's whole text.

### Font: Atkinson Tilee, from Atkinson Hyperlegible Next

- **Where:** `shell/src/looks/fonts/`, two WOFF2 files (Latin and Latin Extended-A). A built shell
  carries them too, under hashed names.
- **Origin:** changed copies of files of the npm package
  `@fontsource-variable/atkinson-hyperlegible-next`, version 5.3.1, with fewer signs and weights.
  `lines_fonts.py` in the same folder makes them.
- **Licence:** SIL Open Font License 1.1.
- **Copyright:** Copyright 2020-2024 The Atkinson Hyperlegible Next Project Authors
  (https://github.com/googlefonts/atkinson-hyperlegible-next)
- **What a copy carries:** `shell/src/looks/fonts/OFL.txt`, which holds this copyright line and the
  licence's whole text.

### Font: Rubik Tilee, from Rubik

- **Where:** `shell/src/looks/fonts/`, two WOFF2 files (Latin and Latin Extended-A). A built shell
  carries them too, under hashed names, and so does the program of Tilee Server.
- **Origin:** changed copies of files of the npm package `@fontsource-variable/rubik`, version 6.0.1,
  with fewer signs and weights. `tilee_fonts.py` in the same folder makes them.
- **Licence:** SIL Open Font License 1.1.
- **Copyright:** Copyright 2015 The Rubik Project Authors (https://github.com/googlefonts/rubik)
- **What a copy carries:** `shell/src/looks/fonts/OFL.txt`, which holds this copyright line and the
  licence's whole text.

### The photos of the film of a person's page

- **Where:** `e2e/films/photos/`, three JPEG files, cut and made smaller. `docs/media/page.gif` and
  `shell/src/clips/minute.mp4` show them, and `shell/src/page/lake.jpg` is a smaller copy of the first.
- **Origin:** Wikimedia Commons: `lake.jpg` is
  [Loch Cameron on a foggy autumn morning](https://commons.wikimedia.org/wiki/File:Loch_Cameron_on_a_foggy_autumn_morning.jpg)
  by Pseudopanax, `trail.jpg` is
  [Bij de Duvelsdel](https://commons.wikimedia.org/wiki/File:Bij_de_Duvelsdel_(30880400502).jpg) by Alex Hoekerd, and
  `hills.jpg` is [Am Weißbrunnsee](https://commons.wikimedia.org/wiki/File:Am_Wei%C3%9Fbrunnsee.JPG) by Dr. Ekkard Daume.
- **Licence:** the first is in the public domain, the other two are given to everybody under CC0 1.0.

### Scripts for the charts of tiles: Chart.js and its adapter for dates

- **Where:** `crates/scripts/carried/`, compiled into the hub, which serves them to tiles.
- **Origin:** unchanged files of the npm packages `chart.js`, version 4.5.1, and
  `chartjs-adapter-date-fns`, version 3.0.0. In them are `@kurkle/color` and `date-fns`.
- **Licence:** MIT.
- **Copyright:** Chart.js Contributors, Jukka Kurkela, Sasha Koss and Lesha Koss; the lines are in
  `crates/scripts/carried/LICENSE.md`.
- **What a copy carries:** that file, which the hub's image has in `/usr/share/tilee/libraries`.

### The example of EmbeddingGemma's model card

- **Where:** `docker/embed/reference.json`.
- **What:** the Quick Start example from the model card of `google/embeddinggemma-2`, and the vectors
  that Google's checkpoint gives for it. The embedding service compares its own vectors against these.
- **Licence:** the model's, Apache License 2.0 (`docker/embed/model.json`).

### The spoken example of the speech service

- **Where:** `docker/speech/reference.wav`.
- **What:** one German sentence of our own, spoken by the Piper voice `de_DE-thorsten-high`. No person
  said it. The speech service must understand it before it is ready.
- **Licence:** the recordings that the voice was made from are Thorsten Müller's
  [Thorsten-Voice](https://www.thorsten-voice.de/) dataset, given to everybody under CC0 1.0.

### The licence of OpenCode

- **Where:** `docker/opencode/LICENSE`, an unchanged copy from
  [anomalyco/opencode](https://github.com/anomalyco/opencode). The program itself is not in this repository.
- **Licence:** MIT. **Copyright:** Copyright (c) 2025 opencode
- **What a copy carries:** the workspace image that a release publishes has OpenCode in it, and this file
  in `/opt/board/opencode`.

## Fetched when installing or building, not in this repository

These are not part of this repository. Each comes under its own licence:

- **The JavaScript packages** listed in `pnpm-lock.yaml`. Each one carries its licence in its own
  folder under `node_modules`, and a built image carries them that way too.
- **The Rust crates** listed in `Cargo.lock`, compiled into the programs under
  `crates/`. Each one names its licence in its own `Cargo.toml`: MIT, Apache 2.0, ISC, Zlib,
  BSD-2-Clause, BSD-3-Clause, Unicode-3.0, CDLA-Permissive-2.0, IJG or MPL-2.0. `cargo tree --edges normal --format '{p} {l}'` lists
  them. The one under MPL-2.0 is `option-ext`, unchanged, in Tilee Server for the Mac; its source is on
  [crates.io](https://crates.io/crates/option-ext). Compiled in with them are the C sources of libwebp (`libwebp-sys`, Copyright 2010 Google Inc.,
  BSD-3-Clause) and of SQLite (`libsqlite3-sys`), which is in the public domain, and in Tilee Server for Windows the
  part of Microsoft's WebView2 that finds the browser engine of the system (`webview2-com-sys`, Copyright (C) Microsoft
  Corporation, BSD-3-Clause). This software is based in
  part on the work of the Independent JPEG Group (`jpeg-encoder`).
- **The ONNX Runtime** by Microsoft (MIT licence), with which the embedding service computes its model,
  taken from its Python package (`docker/embed/requirements.txt`) while `docker/embed.Dockerfile` is built. Its
  licence and those of what is in it are beside it in the image, in `/opt/embed/lib`.
- **The embedding model's files**, downloaded while `docker/embed.Dockerfile` is built:
  - Google's EmbeddingGemma 2 (Apache License 2.0)
  - onnx-community's ONNX build of it

  `docker/embed/model.json` names both, with their revisions and SHA-256 sums.
- **The Python packages** of the speech service (`docker/speech/requirements.txt`): sherpa-onnx (Apache License
  2.0), with the ONNX Runtime (MIT) in it, and NumPy (BSD-3-Clause).
- **The speech model's files**, downloaded while `docker/speech.Dockerfile` is built. The model is
  [Parakeet Ultra](https://huggingface.co/moondream/parakeet-ultra) by Moondream, who trained
  [Parakeet TDT 0.6B v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) by NVIDIA further. Both are
  licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), and neither company has to do
  with Tilee. The files are the sherpa-onnx project's conversion of it to ONNX, with its weights rounded
  to 8 bits; the build of the image only moves the weights into a file of their own.
  `docker/speech/model.json` names them, with their revision and SHA-256 sums.
- **The Python packages of the workspace image** (`docker/python/requirements.txt`), installed while
  `docker/workspace.Dockerfile` is built: python-calamine, openpyxl and et-xmlfile, each under the
  MIT licence (et-xmlfile has code of Python's standard library, under the Python licence, too),
  which each carries in its own `*.dist-info` folder in the image.
- **The base images** named in `docker/*.Dockerfile`, and the Debian packages installed into them.
- **The coding agents' command-line programs** that `docker/workspace.Dockerfile` installs into the
  workspace image. Each comes under its vendor's own terms, and a built workspace image contains them. The
  one that a release publishes has only OpenCode, which is under the MIT licence.
- **Docker's command-line program and Docker Compose** (Apache License 2.0), copied from Docker's own
  image into those of the provisioner and of the ready server.
