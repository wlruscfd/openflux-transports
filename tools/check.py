#!/usr/bin/env python3
"""Checks that sources, manifests, packages and indexes agree. Changes nothing.

    python tools/check.py [--only dion,ktalk]
    python tools/check.py --server ../server [--relay ../openflux-relay]
        [--antinet ../openflux-antinet-module] [--app ../app]
"""
import argparse
import hashlib
import json
import os
import re
import subprocess
import sys
import tempfile
import zipfile

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
RAW = "https://raw.githubusercontent.com/wlruscfd/openflux-transports/main"
EXPECTED_MODULES = ("mailru", "cupsonline", "bitrix", "pruffme", "dion", "ktalk", "bitrix-call")
OBSOLETE_MODULES = ("yandex", "vyandex", "boards", "oneme-webrtc", "oneme-iceinject")
SCRIPT_VERSION = re.compile(r'^\s*(?:name:\s*"[^"]*",\s*)?version:\s*"([^"]+)"', re.M)
OFFICIAL_KEY = re.compile(r'const\s+[A-Za-z0-9_]*KeyHex\s*=\s*"([0-9a-f]{64})"')
SHARED_FIELDS = ("id", "version", "wire", "api")


def read(path):
    with open(path, "rb") as f:
        return f.read()


def read_json(path):
    return json.loads(read(path).decode("utf-8"))


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_layout():
    errors = []
    for tid in OBSOLETE_MODULES:
        if os.path.exists(os.path.join(ROOT, tid)):
            errors.append("obsolete module directory %s exists" % tid)
    modules = sorted(d for d in os.listdir(ROOT) if os.path.isfile(os.path.join(ROOT, d, "manifest.json")))
    if modules != sorted(EXPECTED_MODULES):
        missing = sorted(set(EXPECTED_MODULES) - set(modules))
        extra = sorted(set(modules) - set(EXPECTED_MODULES))
        if missing:
            errors.append("missing module directories: %s" % ", ".join(missing))
        if extra:
            errors.append("unexpected module directories: %s" % ", ".join(extra))
    return errors, modules


def check_module(tid):
    errors = []
    base = os.path.join(ROOT, tid)
    manifest = read_json(os.path.join(base, "manifest.json"))
    version = manifest["version"]
    if manifest["id"] != tid:
        errors.append("manifest id is %s" % manifest["id"])
    if not isinstance(manifest.get("name"), str) or not manifest["name"].strip():
        errors.append("manifest name is empty")
    if manifest.get("wire", 1) not in (1, 2):
        errors.append("manifest wire is %r" % manifest.get("wire"))
    if manifest.get("api", 1) not in (1, 2):
        errors.append("manifest api is %r" % manifest.get("api"))

    source = read(os.path.join(base, "src", tid + ".js")).decode("utf-8")
    found = SCRIPT_VERSION.findall(source)
    if found != [version]:
        errors.append("manifest version %s, script version %s" % (version, ", ".join(found) or "not found"))

    index = read_json(os.path.join(base, "update.json"))
    if set(index) != {"format", "id", "channels"} or index.get("format") != 1:
        errors.append("update.json format is not 1 with format/id/channels")
    if index["id"] != tid:
        errors.append("update.json id is %s" % index["id"])
    channels = index.get("channels", {})
    if set(channels) != {"stable"} or not isinstance(channels.get("stable"), dict):
        errors.append("update.json must contain only the stable channel")
        return errors, None
    stable = channels["stable"]
    for field in ("version", "wire", "api"):
        if stable.get(field, 1) != manifest.get(field, 1):
            errors.append("update.json %s %s, manifest %s" % (field, stable.get(field), manifest.get(field)))
    expected_name = "%s-%s.flux" % (tid, version)
    if stable.get("url") != expected_name:
        errors.append("update.json points to %s, expected %s" % (stable.get("url"), expected_name))
    if not isinstance(stable.get("sha256"), str) or not re.fullmatch(r"[0-9a-f]{64}", stable["sha256"]):
        errors.append("update.json sha256 is missing or malformed")

    package = os.path.join(base, stable.get("url", ""))
    if not os.path.isfile(package):
        errors.append("package %s is missing" % stable.get("url"))
        return errors, None
    if digest(read(package)) != stable.get("sha256"):
        errors.append("sha256 in update.json does not match %s" % stable.get("url"))
    with zipfile.ZipFile(package) as archive:
        names = set(archive.namelist())
        for required in ("manifest.json", "main.js", "package.sig"):
            if required not in names:
                errors.append("package %s is missing %s" % (stable.get("url"), required))
        packed = json.loads(archive.read("manifest.json").decode("utf-8"))
    for field in SHARED_FIELDS:
        if packed.get(field, 1) != manifest.get(field, 1):
            errors.append("package %s %s, manifest %s" % (field, packed.get(field), manifest.get(field)))
    return errors, package


def check_catalog(modules):
    errors = []
    catalog = read_json(os.path.join(ROOT, "catalog.json"))
    if set(catalog) != {"format", "transports"} or catalog.get("format") != 1:
        errors.append("catalog.json must contain only format 1 and transports")
    entries = catalog.get("transports")
    if not isinstance(entries, list):
        errors.append("catalog.json transports must be a list")
        return errors
    ids = []
    for entry in entries:
        if not isinstance(entry, dict) or set(entry) != {"id", "name", "update"}:
            errors.append("catalog entry must have only id, name and update")
            continue
        tid = entry["id"]
        ids.append(tid)
        if not isinstance(entry.get("name"), str) or not entry["name"].strip():
            errors.append("%s has an empty name" % tid)
        if entry.get("update") != "%s/%s/update.json" % (RAW, tid):
            errors.append("%s has an unexpected update address" % tid)
        if tid in OBSOLETE_MODULES:
            errors.append("%s is obsolete and must not be listed" % tid)
        if tid not in modules:
            errors.append("%s has no module directory" % tid)
    if len(ids) != len(set(ids)):
        errors.append("catalog.json contains duplicate transport ids")
    if tuple(ids) != EXPECTED_MODULES:
        errors.append("catalog.json must list exactly %s in order, got %s" % (", ".join(EXPECTED_MODULES), ", ".join(ids)))
    return errors


def run(server, *command):
    try:
        result = subprocess.run(command, cwd=server, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
    except OSError as exc:
        return str(exc)
    if result.returncode:
        return result.stdout.decode("utf-8", "replace").strip() or "exit code %d" % result.returncode
    return ""


def check_with_server(server, packages):
    errors = []
    suffix = ".exe" if os.name == "nt" else ""
    with tempfile.TemporaryDirectory() as temp:
        tools = {}
        for tool in ("scriptsign", "scriptbundle"):
            tools[tool] = os.path.join(temp, tool + suffix)
            failure = run(server, "go", "build", "-mod=readonly", "-o", tools[tool], "./transport/script/cmd/" + tool)
            if failure:
                return ["%s does not build: %s" % (tool, failure)]
        trust = read(os.path.join(server, "transport", "script", "trust.go")).decode("utf-8")
        keys = OFFICIAL_KEY.findall(trust)
        if not keys:
            return ["no project keys found in server/transport/script/trust.go"]
        key_paths = []
        for index, key in enumerate(keys):
            path = os.path.join(temp, "project-%d.pub" % index)
            with open(path, "w", encoding="ascii") as f:
                f.write(key + "\n")
            key_paths.append(path)
        for tid, package in packages.items():
            if not any(run(server, tools["scriptsign"], "verify", key, package) == "" for key in key_paths):
                errors.append("%s: signature does not match any project key" % tid)
            flat = os.path.join(temp, tid + ".js")
            entry = os.path.join(ROOT, tid, "src", tid + ".js")
            failure = run(server, tools["scriptbundle"], "-entry", entry, "-out", flat)
            if failure:
                errors.append("%s: bundle failed: %s" % (tid, failure))
                continue
            with zipfile.ZipFile(package) as archive:
                packed = archive.read("main.js")
            if packed.replace(b"\r\n", b"\n") != read(flat).replace(b"\r\n", b"\n"):
                errors.append("%s: source differs from the signed package" % tid)
    return errors


def check_copies(folder, packages):
    errors = []
    if not os.path.isdir(folder):
        return ["%s does not exist" % folder]
    for name in sorted(os.listdir(folder)):
        tid, extension = os.path.splitext(name)
        if extension != ".flux" or tid not in packages:
            continue
        if digest(read(os.path.join(folder, name))) != digest(read(packages[tid])):
            errors.append("%s differs from %s" % (os.path.join(folder, name), os.path.basename(packages[tid])))
    return errors


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--only", default="", help="comma-separated transport ids")
    parser.add_argument("--server", help="openflux-server checkout: verify signatures, sources and the node copies")
    parser.add_argument("--relay", help="openflux-relay checkout: verify internal/relay/scriptpkgs copies")
    parser.add_argument("--antinet", help="openflux-antinet-module checkout: verify embedded native node packages")
    parser.add_argument("--app", help="openflux-app checkout: verify the bundled copies")
    args = parser.parse_args()

    layout_errors, modules = check_layout()
    only = [x.strip() for x in args.only.split(",") if x.strip()]
    unknown = sorted(set(only) - set(modules))
    if unknown:
        parser.error("unknown transports: " + ", ".join(unknown))

    failed = False
    packages = {}

    def report(name, errors):
        nonlocal failed
        failed = failed or bool(errors)
        print("%-16s %s" % (name, "ok" if not errors else "FAIL"))
        for error in errors:
            print("    " + error)

    report("layout", layout_errors)
    for tid in only or modules:
        try:
            errors, package = check_module(tid)
        except (OSError, KeyError, ValueError, zipfile.BadZipFile) as exc:
            errors, package = ["cannot read module: %s" % exc], None
        if package:
            packages[tid] = package
        report(tid, errors)
    report("catalog", check_catalog(modules))
    if args.server:
        server = os.path.abspath(args.server)
        report("signatures", check_with_server(server, packages))
        report("node copies", check_copies(os.path.join(server, "nodeagent", "scriptpkgs"), packages))
    if args.relay:
        relay = os.path.abspath(args.relay)
        report("relay copies", check_copies(os.path.join(relay, "internal", "relay", "scriptpkgs"), packages))
    if args.antinet:
        antinet = os.path.abspath(args.antinet)
        report("antinet copies", check_copies(os.path.join(antinet, "examples", "moduleopenflux", "native", "openflux", "nodeagent", "scriptpkgs"), packages))
    if args.app:
        folder = os.path.join(os.path.abspath(args.app), "app", "src", "main", "assets", "transports")
        report("app copies", check_copies(folder, packages))
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
