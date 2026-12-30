"""Check the SDK archive and its entry points before release."""
import json
import subprocess
from zipfile import ZipFile

from deb import package_bytes
from project import DEB_ASSET, DEB_NAME, DOC_FILES, EXE_NAME, MANIFEST, PACKAGE, ROOT, SDK_OUTPUT


def verify(package=PACKAGE):
    files = {"extension.json", "dist/index.js", "iframe/index.html", *DOC_FILES}
    files.update(p.relative_to(ROOT).as_posix() for p in (ROOT / "iframe/modules").rglob("*") if p.is_file())
    with ZipFile(package) as archive:
        members = [m.filename for m in archive.infolist() if not m.is_dir()]
        if set(members) != files or len(members) != len(files):
            raise ValueError(f"Unexpected package contents: {files.symmetric_difference(members)}")
        if any(name.endswith((".py",".pyc",".pyo",".spec",".ts",".map","-source.zip")) for name in members):
            raise ValueError("Source files must not be packaged in the EEXT")
        if json.loads(archive.read("extension.json")) != MANIFEST:
            raise ValueError("Packaged extension.json differs from the SDK project")
        for member in members:
            if archive.read(member) != (ROOT / member).read_bytes():
                raise ValueError(f"Stale or corrupt build: {member}")
        page = archive.read("iframe/index.html")
        if (any(marker in page for marker in (b"__BRIDGE_VERSION__",b"__DEB_",b"__EXE_"))
                or any(name.encode() not in page for name in (DEB_NAME, EXE_NAME))):
            raise ValueError("Missing or invalid connector download details")
        helper = "iframe/modules/" + EXE_NAME
        if [name for name in members if name.lower().endswith(".exe")] != [helper]:
            raise ValueError("Expected exactly one embedded SSH executable")
        executable = archive.read(helper)
        if not executable.startswith(b"MZ") or executable != (SDK_OUTPUT / EXE_NAME).read_bytes():
            raise ValueError("Invalid or mismatched embedded SSH helper")
        asset = "iframe/modules/" + DEB_ASSET
        if [name for name in members if name.endswith(".deb")] != [asset]:
            raise ValueError("Expected exactly one embedded ARM64 DEB")
        if not archive.read(asset) == (SDK_OUTPUT / DEB_NAME).read_bytes() == package_bytes():
            raise ValueError("Embedded DEB, release DEB and connector sources differ")
    subprocess.run(["node", ROOT / "tools/verify_entry.mjs"], cwd=ROOT, check=True)
    print(f"Verified {len(files)} package files including {EXE_NAME} and {DEB_NAME}")


if __name__ == "__main__":
    verify()
