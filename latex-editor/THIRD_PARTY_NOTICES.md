# Third-party notices

Folio includes copies of the following rule packages for [Vale](https://github.com/vale-cli/vale), unmodified, in `vale-styles/`. Each folder keeps its original license file.

| Folder | Source | Version | License |
|---|---|---|---|
| `vale-styles/proselint` | https://github.com/vale-cli/proselint | commit da570fb (2026-11-23) | BSD 3-Clause, © 2019 errata.ai |
| `vale-styles/write-good` | https://github.com/vale-cli/write-good | commit 4f4bd93 (2026-11-23) | MIT, © 2019 errata.ai |
| `vale-styles/ai-tells`, `vale-styles/config` | https://github.com/tbhb/vale-ai-tells | commit 51f646e (2026-10-11) | MIT, © 2025-2026 Tony Burns |

Folio does not include these programs; it downloads them on request from their official sources:

- **Vale** 3.29.0 (MIT): https://github.com/vale-cli/vale/releases, checked against the release's checksums file.
- **LanguageTool** (LGPL 2.1): https://languagetool.org/download/
- **Eclipse Temurin Java** (GPL 2 with Classpath Exception): https://adoptium.net, checked against Adoptium's published checksum.

Folio's npm dependencies (CodeMirror, pdf.js, Harper, Express, esbuild) are listed in `package.json` with their own licenses.
