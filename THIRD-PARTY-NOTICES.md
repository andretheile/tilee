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

### Day.js

- **Where:** `hub/test/fixtures/embed-widgets/stunden/index.html`. This is test data for measuring
  the search for tiles, and the hub never serves it.
- **What:** `dayjs.min.js` of Day.js 1.11.13, unchanged, plus the parts of its German locale
  (`dayjs/locale/de`) that the widget uses. It is there because a widget that a coding agent writes
  sometimes copies a library like this.
- **Origin:** the npm package `dayjs`, version 1.11.13.
- **Licence:** MIT.

```
MIT License

Copyright (c) 2018-present, iamkun

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

### The example of EmbeddingGemma's model card

- **Where:** `embed/reference.json`.
- **What:** the Quick Start example from the model card of `google/embeddinggemma-2`, and the vectors
  that Google's checkpoint gives for it. The embedding service compares its own vectors against these.
- **Licence:** the model's, Apache License 2.0 (`embed/model.json`).

## Fetched when installing or building, not in this repository

These are not part of this repository. Each comes under its own licence:

- **The JavaScript packages** listed in `pnpm-lock.yaml`. Each one carries its licence in its own
  folder under `node_modules`, and a built image carries them that way too.
- **The Python packages** of the embedding service (`embed/requirements.txt`).
- **The embedding model's files**, downloaded while `docker/embed.Dockerfile` is built:
  - Google's EmbeddingGemma 2 (Apache License 2.0)
  - onnx-community's ONNX build of it

  `embed/model.json` names both, with their revisions and SHA-256 sums.
- **The base images** named in `docker/*.Dockerfile`, and the Debian packages installed into them.
- **The coding agents' command-line programs** that `docker/workspace.Dockerfile` installs into the
  workspace image. Each comes under its vendor's own terms, and a built workspace image contains them.
