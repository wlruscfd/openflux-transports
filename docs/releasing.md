# Releasing a transport

[Back to README](../README.en.md) · [Русская версия](releasing.ru.md)

## Before signing

1. Edit `<id>/src/<id>.js` and shared modules in `lib/`.
2. Bump `version` in `<id>/manifest.json` and in the script metadata (`Transport.info().version`). The package file name is `<id>-<version>.flux`; `update.json` stable `version`, `url` and `wire`/`api` must agree.
3. Run the read-only checks:

```bash
python tools/check.py
python tools/check.py --server ../server --app ../app
```

`check.py` verifies seven active module directories (`mailru`, `cupsonline`, `bitrix`, `pruffme`, `dion`, `ktalk`, `bitrix-call`), manifest/source/update/package agreement, package SHA-256, catalog entries, signatures against the project keys declared in `server/transport/script/trust.go`, source bundling with `scriptbundle`, and copies in `server/nodeagent/scriptpkgs`, `relay/internal/relay/scriptpkgs`, the embedded AntiNet node packages and `app/app/src/main/assets/transports` when `--server`/`--relay`/`--antinet`/`--app` are given. A known mismatch is never fixed by editing a signed `.flux` by hand.

## Signing

The primary path is the workspace script:

```powershell
./tools/Sign-Transports.ps1 -Only <id>
```

It reads the shared key `~/oflx-keys/script-signing.key` (never copy the private key into the repository or create per-transport keys), bundles the source with `scriptbundle`, signs and verifies the package with `scriptsign`, writes `update.json`, stores results under `build/signed-transports`, updates the repository package/update index and copies `bitrix`/`pruffme`/`bitrix-call` into `server/nodeagent/scriptpkgs` and `dion` into the app assets when present.

Without the workspace wrapper, `tools/build.py` remains the fallback packer:

```bash
python tools/build.py --server ../server --key /path/to/transports_priv.key --notes "what changed"
```

It rewrites `<id>/<id>-<version>.flux` and `<id>/update.json` for the selected modules. Commit the new package and index together; keep old signed versions for rollback.

## Catalog and publication

`catalog.json` is the list the app reads from `main`. Add an entry only for a transport that should appear in the app; changing a module also means checking whether the node embeds a copy (`server/nodeagent/scriptpkgs`) and whether the app bundles a copy. A `wire` change needs a matching app/node release. Publication (push/catalog update) is a separate owner decision; local commits and signed packages do not publish themselves.

The app fetches `catalog.json` and each `update.json`, downloads a newer package whose SHA-256 matches, and keeps the built-in transport as fallback. If a new package does not connect twice within 45 s while the built-in transport works, the app rolls back to the previous package or built-in implementation. Keep the previous `.flux` available in the repository for rollback.
