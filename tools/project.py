"""Paths and identity shared by panel generation and distribution."""
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
TOOLS = ROOT / "tools"
SDK_OUTPUT = ROOT / "build" / "dist"
# Keep the README and its relative links intact in all three distribution formats.
DOC_FILES = (
    "README.md", "CHANGELOG.md", "docs/usage.md", "docs/development.md",
    *(f"docs/screenshots/{name}.png" for name in (
        "api-tasks", "artwork", "chat", "component", "connection", "dashboard", "datasheet",
        "dip", "dip-eda", "enclosure", "features", "flux-jade", "flux-orbit",
        "knowledge", "qwen-accuracy", "qwen-examples",
        "rainbow", "symbol", "symbol-eda",
        "task-list", "translation", "websocket",
    )),
)
MANIFEST = json.loads((ROOT / "extension.json").read_bytes())
NAME = MANIFEST["name"]
VERSION = MANIFEST["version"]
if not re.fullmatch(r"[a-zA-Z0-9_-]+", NAME) or not re.fullmatch(r"[0-9]+(?:\.[0-9]+){2}", VERSION):
    raise ValueError("Invalid extension name or release version")
if not re.fullmatch(r"[a-z0-9]{32}", MANIFEST["uuid"]):
    raise ValueError("A stable extension UUID is required before SDK packaging")
DEB_NAME = f"tsp-eda_{VERSION}_arm64.deb"
DEB_ASSET = "tsp-eda_arm64.deb"
EXE_NAME = "TaiShanBridge.exe"
PACKAGE = SDK_OUTPUT / f"{NAME}_v{VERSION}.eext"
RELEASE = ROOT / "release" / VERSION
