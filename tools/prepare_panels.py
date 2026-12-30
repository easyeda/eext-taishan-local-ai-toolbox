"""Bootstrap exact upstream checkouts, then regenerate the six adapted panels."""
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

from assemble import assemble
from project import ROOT, TOOLS, SDK_OUTPUT

CACHE = ROOT / ".research"
CAD = CACHE / "device-model-generator"


def run(*args, cwd=ROOT):
    subprocess.run(args, cwd=cwd, check=True)


def fetch_panels():
    pins = json.loads((TOOLS / "upstreams.json").read_bytes())
    CACHE.mkdir(exist_ok=True)
    for name, commit in pins.items():
        dest = CACHE / name
        if not dest.exists():
            run("git", "init", "-q", dest)
        if not (dest / ".git").is_dir():
            raise RuntimeError(f"Not an upstream Git checkout: {dest}")
        head = subprocess.run(["git", "rev-parse", "--verify", "-q", "HEAD"], cwd=dest,
                              capture_output=True, text=True).stdout.strip()
        if not head:
            run("git", "fetch", "--depth=1", f"https://github.com/easyeda/eext-{name}.git", commit, cwd=dest)
            run("git", "-c", "core.autocrlf=false", "checkout", "--detach", commit, cwd=dest)
        elif head != commit:
            raise RuntimeError(f"Expected {name} at {commit}. Preserve your changes and move {dest} before rebuilding.")


def install_deps():
    # Keep the CAD/libraries dependency tree separate from the SDK compiler.
    sources = [TOOLS / "panel-build" / name for name in ("package.json", "package-lock.json")]
    same = all((CACHE / p.name).is_file() and p.read_bytes() == (CACHE / p.name).read_bytes() for p in sources)
    deps = json.loads(sources[0].read_bytes())["dependencies"]
    if same and all((CACHE / "node_modules" / dep / "package.json").is_file()
                    and json.loads((CACHE / "node_modules" / dep / "package.json").read_bytes())["version"] == version
                    for dep, version in deps.items()):
        return
    for p in sources:
        shutil.copyfile(p, CACHE / p.name)
    run(shutil.which("npm.cmd") or "npm", "ci", "--ignore-scripts", "--no-fund", "--no-audit", cwd=CACHE)


def main():
    os.chdir(ROOT)
    fetch_panels()
    install_deps()
    run("node", "--input-type=module", "-e", """
        import { buildCadRuntime } from './config/cad-runtime-assets.mjs';
        import fs from 'node:fs/promises';
        await fs.mkdir('dist/assets/cad-runtime', { recursive: true });
        await fs.mkdir('dist/third-party', { recursive: true });
        await buildCadRuntime(new URL('./dist/', import.meta.url));
    """, cwd=CAD)
    SDK_OUTPUT.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(dir=ROOT / "build", prefix="panels-") as staging:
        run("node", TOOLS / "integrate.mjs", staging)
        assemble(Path(staging))


if __name__ == "__main__":
    main()
