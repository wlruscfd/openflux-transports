#!/usr/bin/env python3
"""Legacy fallback packer: packs and signs the catalog transports and rewrites their update.json.

Prefer the workspace wrapper ../tools/Sign-Transports.ps1 -Only <id>; this script remains
for a standalone checkout without the workspace root.

    python tools/build.py --server /path/to/openflux-server --key /path/to/transports_priv.key [--channel stable] [--notes "..."] [--only id,id]

Each listed <id>/manifest.json + <id>/src/<id>.js becomes <id>/<id>-<version>.flux, and <id>/update.json points the stable
channel at it. Clients accept a package only when it verifies under the project key built into the app.
"""
import argparse
import glob
import json
import os
import subprocess

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RAW = "https://raw.githubusercontent.com/wlruscfd/openflux-transports/main"
EXPECTED_MODULES = ("mailru", "cupsonline", "bitrix", "pruffme", "dion", "ktalk", "bitrix-call")


def load_catalog():
    path = os.path.join(ROOT, "catalog.json")
    with open(path, encoding="utf-8") as f:
        catalog = json.load(f)
    if set(catalog) != {"format", "transports"} or catalog.get("format") != 1:
        raise SystemExit("catalog.json: expected format 1 and only format/transports keys")
    entries = catalog.get("transports")
    if not isinstance(entries, list):
        raise SystemExit("catalog.json: transports must be a list")
    ids = []
    for entry in entries:
        if set(entry) != {"id", "name", "update"}:
            raise SystemExit("catalog.json: each entry must have only id, name and update")
        tid = entry["id"]
        if not isinstance(entry.get("name"), str) or not entry["name"].strip():
            raise SystemExit("catalog.json: %s has an empty name" % tid)
        if entry.get("update") != "%s/%s/update.json" % (RAW, tid):
            raise SystemExit("catalog.json: %s has an unexpected update address" % tid)
        ids.append(tid)
    if len(ids) != len(set(ids)):
        raise SystemExit("catalog.json: duplicate transport id")
    if set(ids) != set(EXPECTED_MODULES):
        raise SystemExit("catalog.json: expected exactly %s, got %s" % (", ".join(EXPECTED_MODULES), ", ".join(ids)))
    found = {os.path.basename(os.path.dirname(path)) for path in glob.glob(os.path.join(ROOT, "*", "manifest.json"))}
    if found != set(EXPECTED_MODULES):
        missing = sorted(set(EXPECTED_MODULES) - found)
        extra = sorted(found - set(EXPECTED_MODULES))
        raise SystemExit("module directories do not match catalog.json: missing=%s extra=%s" % (missing, extra))
    return ids


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--server", required=True)
    ap.add_argument("--key", default=os.path.expanduser("~/oflx-keys/script-signing.key"))
    ap.add_argument("--channel", default="stable")
    ap.add_argument("--notes", default="")
    ap.add_argument("--only", default="", help="comma-separated catalog transport ids to build (default: all)")
    args = ap.parse_args()

    catalog_ids = load_catalog()
    only = [x.strip() for x in args.only.split(",") if x.strip()]
    unknown = sorted(set(only) - set(catalog_ids))
    if unknown:
        ap.error("not in catalog.json: " + ", ".join(unknown))

    env = dict(os.environ, GOFLAGS="-mod=mod", GOPROXY="off")

    def sign(*a):
        subprocess.run(["go", "run", "./transport/script/cmd/scriptsign", *a], cwd=args.server, check=True, env=env)

    def bundle(entry, out):
        subprocess.run(["go", "run", "./transport/script/cmd/scriptbundle", "-entry", entry, "-out", out],
                       cwd=args.server, check=True, env=env)

    for tid in only or catalog_ids:
        base = os.path.join(ROOT, tid)
        manifest = os.path.join(base, "manifest.json")
        with open(manifest, encoding="utf-8") as f:
            version = json.load(f)["version"]
        name = "%s-%s.flux" % (tid, version)
        out = os.path.join(base, name)
        entry = os.path.join(base, "src", tid + ".js")
        flat = os.path.join(base, tid + ".bundle.js")
        bundle(entry, flat)
        sign("pack", os.path.abspath(args.key), manifest, flat, out)
        os.remove(flat)
        sign("index", "-channel=" + args.channel, "-url=" + name, "-notes=" + args.notes, os.path.join(base, "update.json"), out)
        print("built", os.path.relpath(out, ROOT))


if __name__ == "__main__":
    main()
