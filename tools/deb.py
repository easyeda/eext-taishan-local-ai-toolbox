"""Build the ARM64 connector from the bridge sources without a Linux host."""
import gzip
import io
import tarfile

from project import DEB_NAME, ROOT, SDK_OUTPUT, VERSION

SOURCE = ROOT / "bridge"


def tar(files):
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf,mode="w",format=tarfile.GNU_FORMAT) as t:
        for file, (content,mode) in files.items():
            header = tarfile.TarInfo("./"+file)
            header.mode = mode
            header.size = len(content)
            t.addfile(header,io.BytesIO(content))
    return gzip.compress(buf.getvalue(), compresslevel=9, mtime=0)


def member(name,data):
    header = f"{name+'/':<16}{0:<12}{0:<6}{0:<6}{'100644':<8}{len(data):<10}" + chr(96)+"\n"
    assert len(header)==60
    return header.encode()+data+b"\n"*(len(data)%2)


def package_bytes():
    metadata = SOURCE / "debian"
    control = (metadata / "control").read_text("utf-8").replace("@VERSION@", VERSION).encode()
    launcher = (metadata / "tsp-eda").read_text("utf-8").encode()
    files = {"usr/bin/tsp-eda": (launcher, 0o755)}
    for file in ("board.py","tasks.py","api_service.py","openai_api.py","tsp_eda.py","catalog.json"):
        files["usr/lib/tsp-eda/"+file]=((SOURCE / file).read_bytes(),0o644)
    return (b"!<arch>\n"+member("debian-binary",b"2.0\n")+
            member("control.tar.gz",tar({"control":(control,0o644)}))+
            member("data.tar.gz",tar(files)))


def build(out):
    out.mkdir(parents=True,exist_ok=True)
    data = package_bytes()
    (out/DEB_NAME).write_bytes(data)
    print(f"Built {out / DEB_NAME} ({len(data)} bytes)")
    return data


if __name__ == "__main__":
    build(SDK_OUTPUT)

