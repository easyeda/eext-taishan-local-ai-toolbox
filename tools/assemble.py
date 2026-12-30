"""Generate the in-editor console with the offline SSH and WS connectors."""
import hashlib
import json
import shutil

import deb
import exe
from project import DEB_ASSET, DEB_NAME, EXE_NAME, ROOT, SDK_OUTPUT, VERSION

IFRAME = ROOT / "iframe"
SRC = IFRAME / "src"


def text(name):
    return (SRC / name).read_text(encoding="utf-8")


def assemble(generated):
    """Only the SDK entry and the assets assembled here enter the EEXT."""
    if 'data-silkscreen-layer="top"' not in (generated / "ink.html").read_text(encoding="utf-8"):
        raise RuntimeError("Missing the top-side silkscreen patch")
    connector = deb.build(SDK_OUTPUT)
    (generated / DEB_ASSET).write_bytes(connector)
    helper = exe.build(SDK_OUTPUT)
    shutil.copyfile(helper, generated / EXE_NAME)
    assets = {
        f.relative_to(generated).as_posix(): hashlib.sha256(f.read_bytes()).hexdigest()
        for f in sorted(generated.rglob("*")) if f.is_file()
    }
    required = {"ink.html", "symbol.html", "footprint.html", "shell.html", "device.html",
                "docs/manual.json", "docs/md.js", "shell/engine.js", "notices/UPSTREAM.txt"}
    if missing := required.difference(assets):
        raise RuntimeError(f"Missing panel assets: {sorted(missing)}")
    catalog = json.loads((ROOT / "bridge/catalog.json").read_bytes())
    for meta in catalog.values():
        files = meta.pop("files")
        meta["sample"] = sum(v[0] for k, v in files.items() if "rk3576" not in k.lower())

    # The panels share a classic-script scope. Keep initialization in dependency order.
    scripts = [
        text("core/app.js").replace("/*CATALOG*/{}", json.dumps(catalog)),
        text("core/dashboard.js"),
        text("core/ws.js"),
        text("core/catalog.js"),
        (generated / "docs/md.js").read_text(encoding="utf-8").replace("</script", r"<\/script") + ";",
        text("ai/markdown.js"),
        text("ai/inference.js"),
        text("ai/qwen.js"),
        text("ai/dependencies.js"),
        text("ai/progress.js"),
        text("ai/suite.js").replace("/*ASSETS*/{}", json.dumps(assets)),
        text("ai/texttools.js"),
        text("ai/eda-write.js"),
        text("ai/pdf-mode.js"),
        text("core/profile.js"),
        text("core/connection.js"),
    ]
    css = "\n".join(text(name) for name in ["core/style.css", "core/dashboard.css", "ai/suite.css", "ai/markdown.css", "ai/progress.css"])
    html = (text("core/index.html").replace("<!--SUITE-->", text("ai/suite.html"))
            .replace("/*STYLE*/", css).replace("/*APP*/", "\n".join(scripts))
            .replace("__BRIDGE_VERSION__", VERSION)
            .replace("__EXE_NAME__", EXE_NAME).replace("__EXE_SIZE__", f"{helper.stat().st_size/1024**2:.1f} MiB")
            .replace("__DEB_NAME__", DEB_NAME).replace("__DEB_ASSET__", DEB_ASSET)
            .replace("__DEB_SIZE__", f"{len(connector)/1024:.1f} KiB"))
    modules = IFRAME / "modules"
    # Never accidentally package an unrelated file left in a generated folder.
    extra = [p for p in modules.rglob("*") if p.is_file() and p.relative_to(modules).as_posix() not in assets]
    if extra:
        raise RuntimeError(f"Unexpected files in iframe/modules. Move them before rebuilding: {extra[:3]}")
    shutil.copytree(generated, modules, dirs_exist_ok=True)
    (IFRAME / "index.html").write_bytes(html.encode("utf-8"))
    print(f"Generated iframe/index.html and {len(assets)} assets, bridge {VERSION}")
