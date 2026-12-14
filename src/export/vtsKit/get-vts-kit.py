"""Verify and unpack the local VTS conversion kit ZIP."""
import hashlib
import io
import sys
import zipfile
from pathlib import Path

KIT_VERSION = "0.1.0"
KIT_FILE = "vts-kit-0.1.0.zip"
KIT_SHA256 = "bd0c6ae40d25957ae33357b913bdd1d3b89e5ab1a29bb35215b274f5db371a8f"

for stream in (sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass

here = Path(__file__).resolve().parent
kit = here / "vts-kit"
if kit.exists():
    have = (kit / "VERSION").read_text(encoding="utf-8").strip() if (kit / "VERSION").is_file() else "unknown"
    if have == KIT_VERSION:
        print(f"vts-kit {KIT_VERSION} is already here. Next: read vts-kit/AGENTS.md")
        sys.exit(0)
    sys.exit(f"vts-kit/ already exists (version {have}); this package expects {KIT_VERSION}. "
             "Rename or remove that folder, then run this script again.")

data = (here / KIT_FILE).read_bytes()
digest = hashlib.sha256(data).hexdigest()
if digest != KIT_SHA256:
    sys.exit(f"SHA-256 mismatch, nothing was unpacked.\n  expected {KIT_SHA256}\n  got      {digest}")

with zipfile.ZipFile(io.BytesIO(data)) as archive:
    for name in archive.namelist():
        if not name.startswith("vts-kit/") or ".." in Path(name).parts:
            sys.exit(f"unexpected path in the archive, nothing was unpacked: {name}")
    archive.extractall(here)
print(f"unpacked vts-kit {KIT_VERSION} into {kit}\nNext: read vts-kit/AGENTS.md from start to finish and follow it.")
