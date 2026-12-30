"""Build the Windows SSH connector once for both the EEXT and release ZIP."""
from importlib.util import find_spec
import subprocess
import sys
import sysconfig

from project import EXE_NAME, ROOT, SDK_OUTPUT


def build(out):
    if sysconfig.get_platform() != "win-amd64":
        raise SystemExit("Building TaiShanBridge.exe requires Windows and x64 Python.")
    if not all(find_spec(package) for package in ("paramiko", "PyInstaller")):
        raise SystemExit(f'Install the build dependencies: "{sys.executable}" -m pip install -r requirements-dev.txt')
    work = ROOT / "build" / "windows"
    work.mkdir(parents=True, exist_ok=True)
    out.mkdir(parents=True, exist_ok=True)
    source = ROOT / "bridge"
    bundled = ("catalog.json", "board.py", "tasks.py", "api_service.py", "openai_api.py")
    subprocess.run([
        sys.executable, "-m", "PyInstaller", "--onefile", "--noconfirm",
        "--name", EXE_NAME.removesuffix(".exe"), "--specpath", str(work),
        "--workpath", str(work / "work"), "--distpath", str(out),
        *(arg for file in bundled for arg in ("--add-data", f"{source / file}:.")),
        str(source / "server.py"),
    ], cwd=ROOT, check=True)

    from PyInstaller.archive.readers import CArchiveReader
    output = out / EXE_NAME
    contents = CArchiveReader(str(output))
    for filename in bundled:
        if contents.extract(filename) != (source / filename).read_bytes():
            raise RuntimeError(f"Stale SSH connector resource: {filename}")
    print(f"Built {output} ({output.stat().st_size} bytes)")
    return output


if __name__ == "__main__":
    build(SDK_OUTPUT)
