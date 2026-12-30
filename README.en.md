# OpenFlux Transports

[Русский](README.md) | **English**

Signed JS transport catalog for [openflux-app](https://github.com/wlruscfd/openflux-app), managed exit nodes in [openflux-server](https://github.com/wlruscfd/openflux-server), [openflux-relay](https://github.com/wlruscfd/openflux-relay), and [openflux-antinet-module](https://github.com/wlruscfd/openflux-antinet-module). Packages run inside the embedded `goja` engine (host API 1 and 2).

The active transport catalog read by clients is [`catalog.json`](catalog.json). Obsolete modules (`yandex`, `vyandex`, `boards`, `oneme-webrtc`, `oneme-iceinject`) have been removed.

## Active transports

| ID | Name | Version | Wire / API | Index |
| --- | --- | --- | --- | --- |
| `mailru` | Mail.ru Docs | `1.2.1` | `1` / `1` | [update.json](mailru/update.json) |
| `cupsonline` | Cups Online | `1.1.2` | `1` / `1` | [update.json](cupsonline/update.json) |
| `bitrix` | Bitrix24 Board | `1.1.4` | `1` / `1` | [update.json](bitrix/update.json) |
| `pruffme` | PRUFFME | `1.3.2` | `2` / `1` | [update.json](pruffme/update.json) |
| `dion` | DION | `1.1.2` | `2` / `2` | [update.json](dion/update.json) · [module notes](docs/dion.md) |
| `ktalk` | Толк (`ktalk`) | `0.1.2` | `1` / `1` | [update.json](ktalk/update.json) |
| `bitrix-call` | Bitrix24 Call | `1.5.4` | `1` / `1` | [update.json](bitrix-call/update.json) |

## Quick start and verification

Run read-only validation of catalog entries, versions, SHA-256 checksums, project signatures, and embedded copies across sibling checkouts:

```bash
python tools/check.py
python tools/check.py --server ../server --relay ../openflux-relay --antinet ../openflux-antinet-module --app ../app
```

Signing and packaging:

- Workspace primary command: `./tools/Sign-Transports.ps1 -Only <id>` (signs with the single project key and updates packages, `update.json`, and bundled `bitrix`/`pruffme`/`bitrix-call`/`dion` copies).
- Standalone fallback packer: `python tools/build.py --server ../server --key /path/to/script-signing.key --notes "..." [--only id]`.

Version bumps and release steps are documented in [the release guide](docs/releasing.md).

## Layout

| Path | Purpose |
| --- | --- |
| `catalog.json` | Transport index fetched by the app from `main` |
| `<id>/manifest.json` | Module metadata (`id`, `version`, `wire`, `api`) |
| `<id>/src/<id>.js` | Transport JavaScript sources |
| `<id>/<id>-<version>.flux`, `<id>/update.json` | Signed package archive and `stable` channel index |
| `tools/check.py`, `tools/build.py` | Integrity checker and fallback packer |
| `docs/` | Notes on [DION](docs/dion.md) and [releasing](docs/releasing.md) |

## Known limitations

- Clients only accept packages signed by a trusted key declared in `server/transport/script/trust.go`. Never hand-edit `.flux` files.
- Changing `wire` requires a matching release of the app and exit node.
- Keep previous signed `.flux` packages in the repository so clients can roll back cleanly (after two failures within 45 s when a built-in transport works).
