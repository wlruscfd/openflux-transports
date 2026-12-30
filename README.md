# openflux-transports

**English** | [Русский](README.ru.md)

Signed JavaScript transport packages and the catalog used by the OpenFlux Android app. The app downloads a package listed in `catalog.json` and runs it in its script host instead of the built-in transport of the same id.

## Where it fits

| Repository | Relation |
| --- | --- |
| [openflux-app](https://github.com/wlruscfd/openflux-app) | Downloads `catalog.json`, `update.json` and packages; verifies signatures and rolls back on failure |
| [openflux-server](https://github.com/wlruscfd/openflux-server) | Embeds `bitrix`, `pruffme` and `bitrix-call` packages for nodes and verifies project signatures |
| [openflux-relay](https://github.com/wlruscfd/openflux-relay) | Keeps its own pinned copies of the three public script packages |

## Quick start

```bash
python tools/check.py
python tools/check.py --server ../server --relay ../openflux-relay --antinet ../openflux-antinet-module --app ../app
```

`tools/check.py` is read-only. It checks the seven active modules (`mailru`, `cupsonline`, `bitrix`, `pruffme`, `dion`, `ktalk`, `bitrix-call`), `catalog.json`, manifest/source/update/package versions, SHA-256 values, and optionally signatures against `server/transport/script/trust.go`, bundled sources and copies in the server node packages, relay `scriptpkgs`, embedded AntiNet node packages and app assets. Python 3 is required; `--server` needs Go to build `scriptsign`/`scriptbundle`.

## Build and check

The transport list, versions and package names live in `catalog.json` and each module's `manifest.json` — do not keep a second hard-coded list here. Version rules:

- `manifest.json` version, script metadata version, `update.json` stable version and the `<id>-<version>.flux` file name must match.
- A package must verify under a project key trusted by the app/server; `wire` and `api` changes need matching clients and nodes.
- Bump both `manifest.json` and the script metadata before signing; check the result with `tools/check.py --server ../server --app ../app`.

The normal signing entry point is `../tools/Sign-Transports.ps1 -Only <id>` from the workspace root. It uses the shared key in `~/oflx-keys/script-signing.key`, writes `build/signed-transports`, updates the repository package and copies the result into the node/app where applicable. `tools/build.py` remains a fallback packer for a standalone checkout. Details: [docs/releasing.md](docs/releasing.md).

## Repository layout

| Path | Purpose |
| --- | --- |
| `catalog.json` | List of transports the app reads from `main` |
| `<id>/manifest.json`, `<id>/src/<id>.js` | Source metadata and script |
| `<id>/update.json`, `<id>/<id>-<version>.flux` | Stable channel index and signed package |
| `lib/` | Shared modules inlined by `scriptbundle` |
| `tools/check.py` | Read-only version, package, catalog and optional signature check |
| `tools/build.py` | Fallback packer/signer for a standalone checkout |
| `docs/` | Release process and DION notes |

## Documentation

- [Release process](docs/releasing.md)
- [DION](docs/dion.md)
- [Scripted transports in the server](https://github.com/wlruscfd/openflux-server/blob/main/docs/scripted-transports.md)

## Limitations

- Adding or dropping a transport is a catalog change; the app only uses packages whose id and `wire` it supports.
- Publishing is a separate decision: a local commit or signed package does not update the public catalog automatically.
- `python tools/check.py` reports mismatches without modifying packages; fix source/manifest/update together rather than editing a signed package.

## License

Packages follow the OpenFlux project license (GNU GPL v3.0 or later); see the [openflux-server](https://github.com/wlruscfd/openflux-server) repository for license texts.
