"""Export the editable SDK project, also when building an unpacked source ZIP."""
from pathlib import Path
import re
from tempfile import TemporaryDirectory
from zipfile import ZIP_DEFLATED, ZipFile

from project import DOC_FILES, NAME, ROOT, SDK_OUTPUT, VERSION


# Allow specific configuration and data files. Only scan one level of source directories.
FILES = """
.edaignore .editorconfig .gitattributes .gitignore .sdk-manifest.json
.vscode/extensions.json .vscode/settings.json eslint.config.mjs extension.json
package.json package-lock.json requirements-dev.txt tsconfig.json build/dist/.gitignore
bridge/catalog.json bridge/list.json bridge/debian/control bridge/debian/tsp-eda
docs/licenses/easyeda-api-sdk-LICENSE
tools/panel-build/package.json tools/panel-build/package-lock.json
tools/upstreams.json
""".split() + list(DOC_FILES)
DIRECTORIES = {
    "bridge": {".py"},
    "build": {".ts"},
    "config": {".ts"},
    "src": {".ts"},
    "tools": {".py", ".mjs"},
    "tools/patches": {".patch"},
}
for panel in ("ai", "core", "device", "enclosure", "library", "shared", "silkscreen"):
    DIRECTORIES[f"iframe/src/{panel}"] = {".js", ".css", ".html"}
EXCLUDED = re.compile(r"(^|[._-])(tests?|spec|tmp|temp|bak|local|private|secrets?|credentials?|tokens?|keys?)([._-]|$)", re.I)


def source_files():
    for filename in FILES:
        path = ROOT / filename
        if path.resolve() != path or not path.is_file():
            raise ValueError(f"Missing or linked source file: {path}")
        yield path
    for directory, extensions in DIRECTORIES.items():
        for path in (ROOT / directory).iterdir():
            if path.suffix not in extensions or path.name.startswith(".") or EXCLUDED.search(path.stem):
                continue
            if path.is_file() and path.resolve() == path:
                yield path
    # The supplied npmrc is a comment-only example. Local overrides may contain credentials.
    npmrc = ROOT / ".npmrc"
    if npmrc.is_file() and npmrc.resolve() == npmrc:
        if all(not line.strip() or line.lstrip().startswith(b"#") for line in npmrc.read_bytes().splitlines()):
            yield npmrc


def main():
    SDK_OUTPUT.mkdir(parents=True, exist_ok=True)
    destination = SDK_OUTPUT / f"{NAME}_v{VERSION}-source.zip"
    with TemporaryDirectory(dir=SDK_OUTPUT) as tmp:
        archive = Path(tmp) / destination.name
        with ZipFile(archive, "w", compression=ZIP_DEFLATED, compresslevel=9) as output:
            for path in sorted(source_files()):
                output.write(path, f"{NAME}/{path.relative_to(ROOT).as_posix()}")
        archive.replace(destination)
    print(f"Source archive: {destination}")


if __name__ == "__main__":
    main()
