#!/usr/bin/env python3
"""Build a Panther extension ZIP and manage releases on its existing Store item."""

import argparse
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile


ROOT = Path(__file__).resolve().parents[2]
BRAND = (ROOT / "packages/shared/src/forkBrand.ts").read_text()
ITEM = BRAND.split('PANTHER_CHROME_STORE_ID = "', 1)[1].split('"', 1)[0]
CONNECT = BRAND.split('PANTHER_CONNECT_URL = "', 1)[1].split('"', 1)[0]
PUBLISHER = "6751667e-2699-4b1e-953f-b12f2c2baafe"
ITEM_PATH = f"/v2/publishers/{PUBLISHER}/items/{ITEM}"
API = "https://chromewebstore.googleapis.com"
REQUIRED = {"worker.js", "titlecat-content.js", "workspace-content.js"}
CONNECT_MARKER = f"panther-connect-runtime={CONNECT}".encode()
CONNECT_HOST = f"https://*.{urllib.parse.urlparse(CONNECT).hostname}/*"


def version_parts(version):
    parts = version.split(".")
    if len(parts) != 4 or any(
        not part.isascii() or not part.isdigit() or str(int(part)) != part
        or int(part) > 65535 for part in parts
    ) or not any(map(int, parts)):
        raise ValueError(f"Invalid extension version {version!r}")
    return tuple(map(int, parts))


def inspect_package(archive):
    with zipfile.ZipFile(archive) as package:
        manifest = json.loads(package.read("manifest.json"))
        version_parts(manifest["version"])
        if (
            manifest.get("name") != "Panther for Chrome"
            or manifest.get("manifest_version") != 3
            or "key" in manifest
            or "update_url" in manifest
            or "identity" not in manifest.get("permissions", [])
            or not REQUIRED.issubset(package.namelist())
            or CONNECT_MARKER not in package.read("worker.js")
            or CONNECT_HOST not in manifest.get("host_permissions", [])
            or manifest.get("side_panel", {}).get("default_path") not in package.namelist()
            or not any(
                CONNECT_MARKER in package.read(name)
                for name in package.namelist() if name.startswith("assets/") and name.endswith(".js")
            )
        ):
            raise ValueError("The package is missing Panther's Store manifest, scripts, or Connect configuration.")
        return manifest["version"]


def build(version, output):
    version_parts(version)
    if output.exists():
        raise ValueError(f"Output already exists: {output}")
    with tempfile.TemporaryDirectory(prefix="panther-store-build-") as work:
        built = Path(work) / "extension"
        subprocess.run(
            [str(ROOT / "node_modules/.bin/vp"), "run", "--filter", "@t3tools/web",
             "build:chrome-extension", "--outDir", str(built)],
            cwd=ROOT, check=True,
            env={**os.environ, "PANTHER_CHROME_VERSION": version, "VITE_PANTHER_CONNECT_URL": CONNECT},
        )
        with zipfile.ZipFile(output, "x", compression=zipfile.ZIP_DEFLATED) as package:
            for file in sorted(built.rglob("*")):
                if file.is_file():
                    package.write(file, file.relative_to(built))
    if inspect_package(output) != version:
        raise ValueError("The extension ZIP has the wrong version.")
    print(f"{output}  {hashlib.sha256(output.read_bytes()).hexdigest()}")


def store_token():
    account = "chrome-web-store@titlecat.iam.gserviceaccount.com"
    result = subprocess.run(
        ["gcloud", "auth", "print-access-token", "--quiet", "--project=titlecat",
         f"--impersonate-service-account={account}",
         "--scopes=https://www.googleapis.com/auth/chromewebstore"],
        capture_output=True, text=True, timeout=30,
    )
    if result.returncode or not result.stdout.strip():
        raise ValueError("Could not authenticate as the TitleCat Store publisher service account.")
    return result.stdout.strip()


def store_request(token, action, body=None):
    uploading = action == "upload"
    request = urllib.request.Request(
        API + ("/upload" if uploading else "") + ITEM_PATH + ":" + action,
        data=body,
        headers={"Content-Type": "application/zip" if uploading else "application/json"},
    )
    request.add_unredirected_header("Authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=45) as response:
            result = json.load(response)
    except urllib.error.HTTPError as error:
        raise ValueError(f"Chrome Web Store returned HTTP {error.code} for {action}.") from None
    item_name = ITEM_PATH.removeprefix("/v2/")
    if (
        result.get("itemId", ITEM) != ITEM
        or result.get("name", item_name) != item_name
        or (action == "fetchStatus" and not (result.get("itemId") or result.get("name")))
    ):
        raise ValueError("Google did not confirm the intended Store item.")
    return result


def display_status(status):
    for label in ("published", "submitted"):
        revision = status.get(f"{label}ItemRevisionStatus", {})
        versions = ", ".join(channel["crxVersion"] for channel in revision.get("distributionChannels", []))
        print(f"{label.capitalize()} {versions or '—'} {revision.get('state', 'none')}")


def submit(token, archive, state):
    version = inspect_package(archive)
    if (
        state.get("submittedItemRevisionStatus", {}).get("state") in {"PENDING_REVIEW", "STAGED"}
        or state.get("lastAsyncUploadState") == "IN_PROGRESS"
    ):
        raise ValueError("A Panther revision is already processing, pending review, or staged.")
    published = state.get("publishedItemRevisionStatus", {}).get("distributionChannels", [])
    if not published or any(version_parts(c["crxVersion"]) >= version_parts(version) for c in published):
        raise ValueError("Use a version higher than the published Panther version.")
    upload = store_request(token, "upload", archive.read_bytes())
    upload_state = upload.get("uploadState")
    deadline = time.monotonic() + 180
    while upload_state == "IN_PROGRESS" and time.monotonic() < deadline:
        time.sleep(3)
        upload_state = store_request(token, "fetchStatus").get("lastAsyncUploadState")
    if upload_state != "SUCCEEDED" or upload.get("crxVersion", version) != version:
        raise ValueError(f"Upload did not confirm the intended package ({upload_state}). Check dashboard status.")
    result = store_request(token, "publish", b'{"publishType":"DEFAULT_PUBLISH"}')
    print(f"Submission for {version} · {result.get('state', 'unknown')}")
    latest = store_request(token, "fetchStatus")
    display_status(latest)
    revisions = (latest.get(f"{label}ItemRevisionStatus", {}) for label in ("published", "submitted"))
    if not any(
        c.get("crxVersion") == version
        for revision in revisions
        for c in revision.get("distributionChannels", [])
    ):
        raise ValueError("Submission started. Check the dashboard for the intended version before retrying.")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    package = commands.add_parser("package", help="Build and validate a Store ZIP locally.")
    package.add_argument("version")
    package.add_argument("output", type=Path)
    commands.add_parser("status", help="Read the live and submitted Store revisions.")
    publish = commands.add_parser("publish", help="Submit the ZIP for automatic publication after review.")
    publish.add_argument("archive", type=Path)
    args = parser.parse_args()
    if args.action == "package":
        build(args.version, args.output)
        return
    token = store_token()
    state = store_request(token, "fetchStatus")
    display_status(state)
    if args.action == "publish":
        submit(token, args.archive, state)


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.SubprocessError, zipfile.BadZipFile) as error:
        sys.exit(str(error))
