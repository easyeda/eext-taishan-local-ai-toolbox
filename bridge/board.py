"""Sent through the authenticated SSH channel. Requires Python 3.8+ on Linux."""
import base64
import glob
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
import tempfile
import time
from urllib.request import urlopen, Request
from zipfile import ZipFile

ROOT = Path.home() / ".local" / "share" / "taishan-ai"
CHIPS = ("rk3566", "rk3576", "rk3588")
QWEN_VL = {"qwen_eda_s","qwen_eda_m","qwen_vl_s","qwen_vl_m"}


def read(path):
    try:
        return Path(path).read_text(errors="replace").strip("\0\n ")
    except OSError:
        return ""


DEFAULT_SOURCE = "https://huggingface.co"
CONFIG = Path.home()/".config"/"tsp-eda"/"settings.json"
SOURCE = DEFAULT_SOURCE


def settings(change=None):
    global ROOT,SOURCE
    cfg = json.loads(read(CONFIG) or "{}")
    default = str(Path.home()/".local"/"share")
    if change is not None:
        cfg = {k:change[k] for k in ("base","sources","source")}
    base = Path(cfg.get("base") or default).expanduser()
    if not base.is_absolute() or ".." in base.parts:
        raise ValueError("请输入板端绝对路径")
    base = base.resolve()
    sources = cfg.get("sources",[DEFAULT_SOURCE])
    source = cfg.get("source",DEFAULT_SOURCE)
    if not isinstance(sources,list) or not 1<=len(sources)<=30 or source not in sources or DEFAULT_SOURCE not in sources:
        raise ValueError("请保留默认源并选择有效的仓库源")
    for url in sources:
        if not re.fullmatch(r"https://[a-zA-Z0-9.-]+(?::[0-9]{1,5})?(?:/[\w.-]+)*",url) or ".." in url:
            raise ValueError("请输入有效 HTTPS 仓库根地址")
    ROOT = base/"taishan-ai"
    SOURCE = source
    if ROOT.is_symlink():
        raise ValueError("模型根目录不能为符号链接")
    result = dict(base=str(base),source=source,sources=sources)
    if change is not None:
        if base == Path(default).resolve():
            base.mkdir(parents=True,exist_ok=True)
        if not base.is_dir():
            raise ValueError("请先在板端创建或挂载该目录")
        ROOT.mkdir(exist_ok=True,mode=0o700)
        st = ROOT.stat()
        if st.st_uid != os.getuid() or st.st_mode & 0o022:
            raise ValueError("模型目录须归当前用户所有且其他用户不可写")
        with tempfile.TemporaryFile(dir=ROOT):
            pass
        CONFIG.parent.mkdir(exist_ok=True,parents=True)
        with tempfile.NamedTemporaryFile(dir=CONFIG.parent,mode="w",delete=False) as f:
            json.dump(result,f)
        Path(f.name).replace(CONFIG)
    return result



def chip():
    ident = (read("/proc/device-tree/compatible") + " " +
             read("/sys/devices/soc0/soc_id") + " " + read("/proc/device-tree/model")).lower()
    ident += " " + read("/sys/firmware/devicetree/base/compatible").lower()
    ident += " " + " ".join(line.lower() for line in read("/proc/cpuinfo").splitlines() if line.lower().startswith("hardware"))
    known = set(re.findall(r"rk(?:3566|3576|3588)",ident))
    if known:
        return next(iter(known)) if len(known)==1 else ""
    m = re.search(r"rk\d{4}", ident)
    return m.group() if m else ""


def sample_cpu():
    rows = []
    for line in read("/proc/stat").splitlines():
        if not line.startswith("cpu"):
            break
        ticks = list(map(int, line.split()[1:9]))
        rows.append((sum(ticks), sum(ticks[3:5])))
    return rows


def _counter(value):
    return int(value) if re.fullmatch(r"[0-9]{1,20}", value) else None


def gpu_metrics():
    """Read the devfreq or Mali driver counters, never infer load from clock speed."""
    load = freq = temp = None
    for node in sorted(glob.glob("/sys/class/devfreq/*")):
        if not re.search(r"gpu|mali", node, re.I):
            continue
        # Rockchip exports e.g. "12@300000000Hz" as well as percent-only values.
        value = read(node + "/load") or read(node + "/device/utilisation")
        match = re.fullmatch(r"(\d{1,3}(?:\.\d+)?)\s*%?\s*(?:@\s*(\d+)\s*(?:Hz)?)?", value, re.I)
        if match and float(match[1]) <= 100:
            load = float(match[1])
        freq = _counter(read(node + "/cur_freq")) or (_counter(match[2] or "") if match else None)
        if load is not None or freq is not None:
            break
    if load is None:
        for path in (glob.glob("/sys/class/misc/mali*/device/utilisation")
                     + glob.glob("/sys/kernel/debug/mali*/utilisation")
                     + glob.glob("/sys/class/drm/card*/device/gpu_busy_percent")):
            match = re.fullmatch(r"(\d{1,3}(?:\.\d+)?)\s*%?", read(path))
            if match and float(match[1]) <= 100:
                load = float(match[1])
                break
    for zone in sorted(glob.glob("/sys/class/thermal/thermal_zone*")):
        if "gpu" in read(zone + "/type").lower():
            value = read(zone + "/temp")
            if re.fullmatch(r"-?\d{1,6}", value) and -60000 <= int(value) <= 150000:
                temp = round(int(value) / 1000, 1)
                break
    return dict(load=load, freq=freq, temp=temp)


def _ipv4(name):
    """Linux SIOCGIFADDR on a local descriptor; no network request or ip utility."""
    try:
        import fcntl
        import socket
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            ifreq = os.fsencode(name)[:15].ljust(40, b"\0")
            return socket.inet_ntoa(fcntl.ioctl(sock, 0x8915, ifreq)[20:24])
    except (OSError, ImportError, UnicodeError):
        return ""


def network_metrics():
    """Pick one usable default route, or an active adapter on an isolated LAN."""
    routes = {}
    for line in read("/proc/net/route").splitlines():
        fields = line.split()
        if len(fields) < 8 or fields[1] != "00000000" or fields[7] != "00000000":
            continue
        try:
            name, flags, metric = fields[0], int(fields[3], 16), int(fields[6])
        except ValueError:
            continue
        if flags & 1 and not flags & 0x200:  # RTF_UP and not RTF_REJECT
            routes[name] = min(metric, routes.get(name, metric))

    candidates = []
    for node in glob.glob("/sys/class/net/*"):
        name = os.path.basename(node)
        if name == "lo":
            continue
        state = read(node + "/operstate")
        carrier = read(node + "/carrier")
        if state in ("down", "lowerlayerdown", "notpresent", "dormant") or carrier == "0":
            up = False
        elif state == "up" or carrier == "1":
            up = True
        else:
            up = None
        ip = _ipv4(name)
        priority = (up is False, name not in routes, routes.get(name, 0), up is None,
                    not ip, not os.path.exists(node + "/device"), name)
        candidates.append((priority, node, name, ip, up))

    if not candidates:
        return dict(name="", ip="", up=None, speed=None, rx=None, tx=None, time=time.monotonic())
    _, node, name, ip, up = min(candidates)
    speed = _counter(read(node + "/speed"))
    if not speed or speed >= 0xffffffff or up is False:
        speed = None
    # SSH and WS both use short-lived workers. The client differences these
    # counters across polls using the board clock, without a second sampling wait.
    return dict(name=name, ip=ip, up=up, speed=speed,
                rx=_counter(read(node + "/statistics/rx_bytes")),
                tx=_counter(read(node + "/statistics/tx_bytes")), time=time.monotonic())


def metrics():
    before = sample_cpu()
    time.sleep(0.32)
    loads = [round(max(0, min(100, 100*(1-(b-a)/(y-x)))), 1) if y > x else None
             for (x, a), (y, b) in zip(before, sample_cpu())]
    mem = {k: int(v)*1024 for k, v in re.findall(r"(\w+):\s*(\d+)", read("/proc/meminfo"))}
    disk = shutil.disk_usage(ROOT if ROOT.exists() else ROOT.parent if ROOT.parent.exists() else Path.home())
    npu = []
    for path in ["/sys/kernel/debug/rknpu/load"] + glob.glob("/sys/class/devfreq/*npu*/load"):
        npu = [int(x) for x in re.findall(r"(\d+)\s*%", read(path))]
        if npu:
            break
    freq = next((read(p) for p in glob.glob("/sys/class/devfreq/*npu*/cur_freq")), "")
    temp = next((read(p+"/temp") for p in sorted(glob.glob("/sys/class/thermal/thermal_zone*"))
                 if re.search("cpu|soc|package", read(p+"/type"), re.I)), "")
    return dict(cpu=loads, memory=[mem.get("MemAvailable", mem.get("MemFree")), mem.get("MemTotal")],
                gpu=gpu_metrics(), network=network_metrics(),
                disk=[disk.free, disk.total], npu=npu, freq=int(freq) if freq.isdigit() else None,
                temp=round(int(temp)/1000, 1) if temp.isdigit() else None,
                uptime=int(float(read("/proc/uptime").split()[0])), host=platform.node(),
                model=read("/proc/device-tree/model"), chip=chip(), arch=platform.machine(),
                kernel=platform.release(), python=platform.python_version(),
                driver=read("/sys/kernel/debug/rknpu/version") or read("/sys/module/rknpu/version"))


def classify(models):
    result = []
    for m in models:
        owner, _, repo = m.get("id","").partition("/")
        if owner!="JasonYANG170" or not re.fullmatch(r"[A-Za-z0-9_.-]{1,120}",repo):
            continue
        files = [item["rfilename"].lower() for item in m.get("siblings",[])]
        chips = sorted({chip for path in files if path.endswith((".rknn",".rkllm",".zip"))
                        for chip in CHIPS if chip in path})
        if "intel-npu" in repo.lower():
            device = "Intel NPU"
            chips = []
        elif chips or any(p.endswith((".rknn",".rkllm")) for p in files):
            device = "NPU"
        elif any(p.endswith((".onnx",".gguf")) for p in files):
            device = "CPU"
            chips = list(CHIPS)
        else:
            device = "LoRA" if "adapter_config.json" in files else "未分类"
        result.append(dict(repo=repo,device=device,chips=chips))
    if not result:
        raise ValueError("仓库源未返回有效模型列表")
    return result


def discover():
    with urlopen(SOURCE+"/api/models?author=JasonYANG170&full=true",timeout=12) as resp:
        return dict(items=classify(json.loads(resp.read(8*2**20))))


EMBED = """
import json, numpy as np, onnxruntime as ort
from pathlib import Path
from tokenizers import Tokenizer
import sys
lines=json.loads(Path(sys.argv[1]).read_bytes())
tok=Tokenizer.from_file("tokenizer.json")
tok.enable_truncation(max_length=512)
tok.enable_padding(pad_id=tok.token_to_id("[PAD]") or tok.token_to_id("<pad>") or 0)
batch=tok.encode_batch(lines)
feed={k:np.array([getattr(t,a) for t in batch],dtype=np.int64)
      for k,a in [('input_ids','ids'),('attention_mask','attention_mask'),('token_type_ids','type_ids')]}
session=ort.InferenceSession(str(next(Path("onnx").glob("model*.onnx"))),providers=["CPUExecutionProvider"])
vec=session.run(None,{i.name:feed[i.name] for i in session.get_inputs()})[0]
if vec.ndim==3:
    mask=feed["attention_mask"][:,:,None]
    vec=(vec*mask).sum(1)/mask.sum(1) if sys.argv[2]=="cpu_e5" else vec[:,0]
vec=vec/np.maximum(np.linalg.norm(vec,axis=1,keepdims=True),1e-12)
if sys.argv[3:] == ["vectors"]: print(json.dumps(vec.tolist(),allow_nan=False))
elif len(sys.argv)>3: print(json.dumps((vec[1:]@vec[0]).tolist()))
else: print(json.dumps({"cosine_similarity":round(float(vec[0]@vec[1]),6),"dimensions":int(vec.shape[1])}))
"""



def select(meta, soc):
    return {p: f for p, f in meta["files"].items()
            if not any(c in p.lower() for c in CHIPS if c != soc)}


def inventory(catalog, soc):
    rows = {}
    for key, meta in catalog.items():
        target = ROOT / key
        status = read(target / ".ready")
        compatible = any(status == rev + "/" + soc for rev in meta.get("compatibleRevs", ()))
        match = status == meta["rev"] + "/" + soc or compatible
        rows[key] = dict(ready=match, exists=target.is_dir(), version=meta["rev"][:8], compatible=compatible,
                         size=sum(f[0] for f in select(meta, soc).values()) if soc in meta["chips"] else None)
    return rows


def emit(**args):
    print(json.dumps(args), flush=True)


def verify(path, spec):
    size, digest = spec
    if path.stat().st_size != size:
        return False
    # HF ordinary Git blobs include their header. LFS objects use SHA-256.
    h = hashlib.sha256() if len(digest) == 64 else hashlib.sha1(f"blob {size}\0".encode())
    with path.open("rb") as src:
        for block in iter(lambda: src.read(2**20), b""):
            h.update(block)
    return h.hexdigest() == digest


def download(url, dest, spec, offset, total):
    dest.parent.mkdir(exist_ok=True, parents=True)
    size = spec[0]
    if dest.exists() and verify(dest, spec):
        return
    part = dest.with_name(dest.name+".part")
    start = part.stat().st_size if part.exists() else 0
    if start >= size:
        if verify(part, spec):
            part.replace(dest)
            return
        part.unlink()
        start = 0
    headers = {"Range": f"bytes={start}-"} if start else {}
    with urlopen(Request(url, headers=headers), timeout=90) as res:
        if res.status == 200:
            start = 0
        elif res.status != 206 or not res.headers.get("Content-Range","").startswith(f"bytes {start}-"):
            raise ValueError("下载范围异常，请重试")
        last = 0
        with part.open("ab" if start else "wb") as out:
            while True:
                buf = res.read(2**20)
                if not buf:
                    break
                if out.tell()+len(buf) > size:
                    raise ValueError("下载长度超出清单")
                out.write(buf)
                if time.monotonic()-last > 1:
                    emit(progress=int(95*(offset+out.tell())/total), stage="下载 "+dest.name)
                    last = time.monotonic()
    if part.stat().st_size < size:
        raise ValueError("下载中断，重新部署可续传")
    emit(progress=int(95*(offset+size)/total), stage="校验 "+dest.name)
    if not verify(part, spec):
        part.unlink()
        raise ValueError(dest.name+" 校验失败，请重试")
    part.replace(dest)


def run(cwd, *args, timeout=900, output_limit=65536):
    env = dict(os.environ, PYTHONUTF8="1", PYTHONDONTWRITEBYTECODE="1")
    result = subprocess.run(args, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                            stderr=subprocess.PIPE, timeout=timeout, env=env)
    stdout = result.stdout.decode(errors="replace").strip()
    stderr = result.stderr.decode(errors="replace").strip()
    if result.returncode:
        raise RuntimeError((stderr or stdout or "进程退出 "+str(result.returncode))[-1800:])
    return stdout[-output_limit:] or stderr[-3000:]


def robot_dir(folder):
    return next(p.parent for p in (folder/"kit").rglob("install.sh") if (p.parent/"run.py").is_file())


def unpack(archive, folder):
    with ZipFile(archive) as z:
        if sum(x.file_size for x in z.infolist()) > shutil.disk_usage(folder).free:
            raise ValueError("解压空间不足")
        for item in z.infolist():
            path = Path(item.filename)
            if path.is_absolute() or ".." in path.parts:
                raise ValueError("压缩包路径异常")
        z.extractall(folder/"kit")


UV_URL = ("https://files.pythonhosted.org/packages/c3/9c/539451da25a0501c0512317f41678d73a97601e29693ea0737a4b3967c24/"
          "uv-0.14.0-py3-none-manylinux2014_aarch64.manylinux_2_17_aarch64.musllinux_1_1_aarch64.whl")
UV_HASH = "8e0f49f43a6b8dffa1101e53543e751f8ef2b89e2554b820dfd556bc4a4ae3c3"
RK_URL = ("https://raw.githubusercontent.com/airockchip/rknn-llm/fb810a5e1233222602a9e54611b9897cfb98de5b/"
          "examples/3rdparty/rknn/Linux/librknn_api/aarch64/librknnrt.so")
RK_HASH = "d31fc19c85b85f6091b2bd0f6af9d962d5264a4e410bfb536402ec92bac738e8"
PIL_TEST = "from PIL import Image, ImageOps; ImageOps.pad(Image.new('RGB',(1,1)),(2,2));Image.Resampling.LANCZOS"


def works(cwd, *cmd):
    try:
        run(cwd, *cmd, timeout=45)
        return True
    except (RuntimeError, OSError, subprocess.TimeoutExpired):
        return False


def get_binary(url, digest, path):
    if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == digest:
        return
    with urlopen(url, timeout=100) as response:
        data = response.read(32*2**20)
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError(path.name+" 下载校验失败")
    tmp = path.with_suffix(".tmp")
    tmp.write_bytes(data)
    tmp.replace(path)


def get_uv():
    if shutil.which("uv"):
        return shutil.which("uv")
    emit(stage="准备独立 Python 安装工具",progress=96)
    tools = ROOT/".tools"
    tools.mkdir(exist_ok=True)
    wheel = tools/"uv.whl"
    get_binary(UV_URL,UV_HASH,wheel)
    exe = tools/"uv"
    with ZipFile(wheel) as z:
        name = next(n for n in z.namelist() if n.endswith("/scripts/uv"))
        with z.open(name) as src, (tools/"uv.new").open("wb") as out:
            shutil.copyfileobj(src,out)
    (tools/"uv.new").chmod(0o700)
    (tools/"uv.new").replace(exe)
    return str(exe)


def environment(folder, key):
    py = str(folder/".venv/bin/python")
    cpu = key.startswith("cpu_")
    if not cpu and key not in ("silk","robot"):
        for exe in (py,sys.executable):
            if works(folder,exe,"-I","-c",PIL_TEST):
                return exe
    emit(progress=96,stage="补齐 Python 依赖 · "+("Pillow" if key not in ("silk","robot") else key))
    base = shutil.which("python3.11")
    if not base and not cpu and key!="silk" and (3,10)<=sys.version_info[:2]<=(3,12):
        base = sys.executable
    probe = "import pip,sys;assert "+("sys.version_info[:2]==(3,11)" if key=="silk" or cpu
             else "(3,10)<=sys.version_info[:2]<=(3,12)")
    if not works(folder,py,"-c",probe):
        if not base or not works(folder,base,"-m","venv",".venv") or not works(folder,py,"-c",probe):
            uv = get_uv()
            run(folder,uv,"venv","--allow-existing","--seed","--python","3.11",".venv")
            run(folder,py,"-c",probe)
    if key == "robot":
        return py
    if cpu:
        if key in ("cpu_draw","cpu_paint"):
            deps=["numpy>=1.26,<3","onnxruntime==1.32.0","transformers==4.57.6","Pillow>=10.2,<14"]
        elif key=="cpu_silk":
            deps=["numpy>=1.26,<2","scipy>=1.13,<1.18","shapely>=2,<3","Pillow>=10.2,<14"]
        elif key in ("cpu_small","cpu_large","cpu_base","cpu_e5","cpu_onnx"):
            deps=["numpy>=1.26,<3","onnxruntime==1.32.0","tokenizers>=0.21,<0.24"]
        else:
            deps=["-r","requirements.txt"]
        emit(progress=97,stage="安装 CPU 推理依赖")
        run(folder,py,"-m","pip","install","--disable-pip-version-check","--only-binary=:all:",*deps,timeout=1750)
        return py
    packages = (["-r","requirements-rk.txt","rknn-toolkit-lite2==2.3.2"]
                if key=="silk" else ["Pillow>=10.2,<14"])
    run(folder,py,"-m","pip","install","--disable-pip-version-check","--only-binary=:all:",*packages)
    run(folder,py,"-c",PIL_TEST)
    return py


def library_path(folder,key):
    private = ROOT/".libs"
    paths = [str(private/sub) for sub in ("usr/lib/aarch64-linux-gnu","lib/aarch64-linux-gnu")]
    if key in ("silk","flux","qwen_text") or key in QWEN_VL:
        paths.insert(0,str(folder/"runtime"))
    os.environ["LD_LIBRARY_PATH"] = ":".join(paths + ([os.environ["LD_LIBRARY_PATH"]] if os.getenv("LD_LIBRARY_PATH") else []))


def native_libs(folder,key):
    """Extract missing Debian libraries privately. Never elevate or replace the system ABI."""
    private = ROOT/".libs"
    library_path(folder,key)
    for so,pkg in [("libgomp.so.1","libgomp1"),("libstdc++.so.6","libstdc++6"),("libz.so.1","zlib1g")]:
        probe = "import ctypes;ctypes.CDLL("+repr(so)+")"
        if works(folder,sys.executable,"-c",probe):
            continue
        emit(progress=96,stage="补齐运行库 · "+pkg)
        if not (shutil.which("apt-get") and shutil.which("dpkg-deb")):
            raise ValueError("缺少 "+so+"，此系统没有可用的 APT 包管理工具")
        private.mkdir(exist_ok=True)
        with tempfile.TemporaryDirectory(dir=private) as tmp:
            run(tmp,"apt-get","download",pkg)
            run(tmp,"dpkg-deb","-x",str(next(Path(tmp).glob("*.deb"))),str(private))
        run(folder,sys.executable,"-c",probe)
    if key in ("silk","flux"):
        probe="import ctypes;ctypes.CDLL('librknnrt.so')"
        if not works(folder,sys.executable,"-c",probe):
            (folder/"runtime").mkdir(exist_ok=True)
            get_binary(RK_URL,RK_HASH,folder/"runtime/librknnrt.so")
            run(folder,sys.executable,"-c",probe)


LLAMA_DIR = "llama-b13742"
LLAMA_URL = "https://github.com/ggml-org/llama.cpp/releases/download/b13742/llama-b13742-bin-ubuntu-arm64.tar.gz"
LLAMA_HASH = "2d37964595b1d76347eb628007e3258cde3161f23045f2876f8aa3d7369591e6"


def llama_path(folder):
    native=folder/LLAMA_DIR/"native-server"
    if native.is_file():
        return str(native)
    return shutil.which("llama-server") or str(folder/LLAMA_DIR/"llama-server")


def compile_llama(folder):
    import tarfile
    if not all(shutil.which(tool) for tool in ("cmake","c++","make")):
        raise ValueError("系统需本机编译，请安装 sudo apt install cmake build-essential 后继续部署")
    archive=folder/"llama-src.tar.gz"
    download("https://codeload.github.com/ggml-org/llama.cpp/tar.gz/refs/tags/b13742",
             archive,[41924157,"3887dacf9c7cc39b6995399d0b3eeb7a4170caa06a4bb080c096b901dbcc5d15"],0,41924157)
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        with tarfile.open(archive) as tar:
            for member in tar:
                path=Path(member.name)
                if not member.isfile() or path.is_absolute() or ".." in path.parts:
                    continue
                dest=Path(tmp)/path
                dest.parent.mkdir(parents=True,exist_ok=True)
                with tar.extractfile(member) as src, dest.open("wb") as out:
                    shutil.copyfileobj(src,out)
        emit(progress=96,stage="正在配置板端推理库")
        run(tmp,"cmake","-S","llama.cpp-b13742","-B","build","-DCMAKE_BUILD_TYPE=Release",
            "-DLLAMA_BUILD_SERVER=ON","-DLLAMA_BUILD_TESTS=OFF","-DLLAMA_BUILD_EXAMPLES=OFF",
            "-DLLAMA_BUILD_UI=OFF","-DLLAMA_OPENSSL=OFF","-DBUILD_SHARED_LIBS=OFF","-DGGML_NATIVE=ON")
        with tempfile.TemporaryFile() as log:
            with subprocess.Popen(["cmake","--build","build","--target","llama-server","-j",
                                   "1" if chip()=="rk3566" else "2"],cwd=tmp,stdout=log,
                                   stderr=subprocess.STDOUT,stdin=subprocess.DEVNULL) as proc:
                while proc.poll() is None:
                    emit(progress=97,stage="旧系统首次编译 llama-server，可能耗时较长")
                    try:
                        proc.wait(timeout=25)
                    except subprocess.TimeoutExpired:
                        pass
                if proc.returncode:
                    log.seek(max(0,log.tell()-1800))
                    raise RuntimeError(log.read().decode(errors="replace"))
        run(tmp,"build/bin/llama-server","--version")
        (Path(tmp)/"build/bin/llama-server").replace(folder/LLAMA_DIR/"native-server")


def install_llama(folder):
    import tarfile
    if works(folder,llama_path(folder),"--version"):
        return
    archive=folder/"runtime.tar.gz"
    get_binary(LLAMA_URL,LLAMA_HASH,archive)
    root=folder/LLAMA_DIR
    root.mkdir(exist_ok=True)
    with tarfile.open(archive) as tar:
        for member in tar:
            path=Path(member.name)
            if path.parent!=Path(LLAMA_DIR) or not (path.name=="llama-server" or path.name.startswith("lib")):
                continue
            dest=root/path.name
            if member.issym() and Path(member.linkname).name==member.linkname:
                dest.unlink(missing_ok=True)
                dest.symlink_to(member.linkname)
            elif member.isfile():
                with tar.extractfile(member) as src, dest.open("wb") as f:
                    shutil.copyfileobj(src,f)
                dest.chmod(0o700)
    if not works(folder,llama_path(folder),"--version"):
        compile_llama(folder)


def read_sse(response):
    answer=""
    for line in response:
        if not line.startswith(b"data:"):
            continue
        data=line[5:].strip()
        if data==b"[DONE]":
            return dict(text=answer)
        if not data:
            continue
        event=json.loads(data)
        if event.get("error"):
            raise ValueError(str(event["error"])[:500])
        for choice in event.get("choices",[]):
            part=choice.get("delta",{}).get("content")
            if part:
                answer+=part
                emit(partial=answer)
    raise RuntimeError("CPU 输出流中断，请重试")


# Linux ARM64 ABI from the pinned Qwen3.5-4B-RKLLM rkllm/rkllm.h (RKLLM 2.0).
# Isolate native logs and failures from the board worker's JSON channel.
RK_STREAM=r"""
import ctypes as c, os, sys, json, codecs
out=os.fdopen(os.dup(1),"w",encoding="ascii")
os.dup2(2,1)
P,S,I,F,B=c.c_void_p,c.c_char_p,c.c_int32,c.c_float,c.c_bool
class Param(c.Structure):
    _fields_=[("model",S),("context",I),("limit",I),("top_k",I),("keep",I),
              ("sampling",F*5),("mirostat",I),("tau",F),("eta",F),
              ("skip",B),("ignore",B),("async_mode",B),("extend",c.c_uint32*30)]
class Input(c.Structure):
    # The input union spans 24 pointer-sized fields, only prompt is populated.
    _fields_=[("role",S),("think",B),("type",I),("prompt",S),("unused",P*23),
              ("positions",P),("position_count",c.c_size_t)]
class Request(c.Structure):
    _fields_=[("mode",I),("lora",P),("cache",P),("sampling",P),("save",P),("keep",I),("limit",I)]
Callback=c.CFUNCTYPE(I,c.POINTER(S),P,I)
class Callbacks(c.Structure):
    _fields_=[("result",Callback),("other",P*5)]
assert (c.sizeof(Param),c.sizeof(Input),c.sizeof(Request),c.sizeof(Callbacks))==(184,224,48,48)
def main():
    req=json.load(sys.stdin)
    lib=c.CDLL("./runtime/librkllmrt.so")
    lib.rkllm_createDefaultParam.restype=Param
    lib.rkllm_init.argtypes=[c.POINTER(P),c.POINTER(Param),c.POINTER(Callbacks)]
    lib.rkllm_set_chat_template.argtypes=[P,S,S,S]
    lib.rkllm_run.argtypes=[P,c.POINTER(Input),c.POINTER(Request),P]
    lib.rkllm_destroy.argtypes=[P]
    def check(code):
        if code: raise RuntimeError("RKLLM 返回 %d，请检查内存及 RKNPU 驱动"%code)
    failed=[]
    decoder=codecs.getincrementaldecoder("utf8")("replace")
    @Callback
    def receive(result,userdata,state):
        if state==3: failed.append(True)
        if state==0 and result and result[0]:
            text=decoder.decode(result[0])
            if text: print(json.dumps(text),file=out,flush=True)
        return 0
    think=req["thinking"]
    cfg=lib.rkllm_createDefaultParam()
    cfg.model=os.fsencode(req["path"])
    cfg.context=2048
    cfg.limit=req.get("limit") or (1024 if think else 512)
    cfg.top_k=1
    cfg.skip=not think
    cfg.async_mode=False
    handle=P()
    cb=Callbacks(receive)
    check(lib.rkllm_init(c.byref(handle),c.byref(cfg),c.byref(cb)))
    try:
        suffix=b"<|im_end|>\n<|im_start|>assistant\n<think>\n"
        if not think: suffix+=b"\n</think>\n\n"
        check(lib.rkllm_set_chat_template(handle,b"",b"<|im_start|>user\n",suffix))
        inp=Input(role=b"user",think=think,prompt=req["prompt"].encode())
        run=Request()
        check(lib.rkllm_run(handle,c.byref(inp),c.byref(run),None))
        if failed: check(-11)
    finally:
        lib.rkllm_destroy(handle)
try: main()
except Exception as exc:
    print(json.dumps(dict(error=str(exc))),file=out,flush=True)
    sys.exit(1)
"""


def npu_stream(folder,soc,prompt,thinking,limit=None):
    import threading
    req=dict(prompt=prompt,path=str(folder/soc/"model.rkllm"),thinking=thinking,
             limit=min(1024 if thinking else 512,max(1,int(limit))) if limit else None)
    text=""
    with subprocess.Popen([sys.executable,"-I","-u","-c",RK_STREAM],cwd=folder,
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as p:
        timer=threading.Timer(1650,p.kill)
        timer.start()
        try:
            p.stdin.write(json.dumps(req).encode())
            p.stdin.close()
            for line in p.stdout:
                piece=json.loads(line)
                if isinstance(piece,dict): raise RuntimeError(piece["error"])
                text+=piece
                text=text.replace("<|im_end|>","").replace("<|endoftext|>","")
                if thinking and "</think>" not in text:
                    emit(stage="模型思考中…",thinking=True)
                    continue
                emit(partial=text.split("</think>")[-1].strip(),thinking=False,stage="正在回答")
            if p.wait()!=0:
                raise RuntimeError("RKLLM 输出中断，请检查运行库、驱动和可用内存")
        finally:
            timer.cancel()
            if p.poll() is None: p.kill()
    if thinking and "</think>" not in text:
        raise ValueError("思考未在输出上限内结束，请缩短问题或关闭思考重试")
    return dict(text=text.split("</think>")[-1].strip())


ONNX_TEXT=r"""
import json,sys,os
def generate():
    import numpy as np, onnxruntime as ort
    from tokenizers import Tokenizer
    req=json.load(sys.stdin)
    tok=Tokenizer.from_file('tokenizer.json')
    parts=['<|im_start|>system\nYou are a helpful assistant.<|im_end|>\n']
    for item in req["messages"]:
        content=item["content"].replace("<|","< |")
        parts.append("<|im_start|>"+item["role"]+"\n"+content+"<|im_end|>\n")
    ids=tok.encode("".join(parts)+"<|im_start|>assistant\n",add_special_tokens=False).ids
    if len(ids)>4096: raise ValueError("输入超过 4096 token，请缩短问题或清空对话")
    opts=ort.SessionOptions()
    opts.intra_op_num_threads=min(4,os.cpu_count() or 1)
    opts.enable_cpu_mem_arena=False
    opts.enable_mem_pattern=False
    sess=ort.InferenceSession('onnx/model_fp16.onnx',opts,providers=['CPUExecutionProvider'])
    cache={i.name:np.empty((1,2,0,64),dtype=np.float16 if i.type=='tensor(float16)' else np.float32)
           for i in sess.get_inputs() if i.name.startswith('past_key_values.')}
    names=[i.name for i in sess.get_outputs()]
    if len(cache)!=48 or 'logits' not in names: raise ValueError("不匹配的 Qwen2.5 ONNX 导出格式")
    pos=0
    def step(tokens):
        nonlocal pos
        end=pos+len(tokens)
        feeds=dict(input_ids=np.array([tokens],dtype=np.int64),attention_mask=np.ones((1,end),np.int64),
                   position_ids=np.arange(pos,end,dtype=np.int64)[None,:],**cache)
        outputs=dict(zip(names,sess.run(None,feeds)))
        for name in cache:
            cache[name]=outputs[name.replace('past_key_values.','present.')]
        pos=end
        return outputs['logits'][0,-1].copy()
    for i in range(0,len(ids),32):
        logits=step(ids[i:i+32])
    answer=[]
    last=''
    for i in range(min(512,req["limit"])):
        t=int(np.argmax(logits))
        if t in (151643,151645,151644):break
        answer.append(t)
        text=tok.decode(answer,skip_special_tokens=True).rstrip('\ufffd')
        if text!=last:
            print(json.dumps(dict(partial=text)),flush=True)
            last=text
        logits=step([t])
    if not last.strip():raise ValueError("ONNX 未生成文本，请换个问题重试")
    print(json.dumps(dict(text=last)),flush=True)
try:generate()
except Exception as e:print(json.dumps(dict(error=str(e)[:600])),flush=True)
"""


def onnx_text(folder,args):
    import threading
    msgs=args.get("messages") or [dict(role="user",content=args.get("prompt",""))]
    if not isinstance(msgs,list) or len(msgs)>32 or any(not isinstance(m,dict) or
            m.get("role") not in ("user","assistant") or not isinstance(m.get("content"),str) for m in msgs):
        raise ValueError("Qwen2.5 ONNX 仅支持文本问答")
    if not msgs[-1]["content"].strip() or sum(len(m["content"]) for m in msgs)>16000:
        raise ValueError("请输入问题并缩短上下文")
    emit(stage="加载板端 Qwen2.5 ONNX",progress=10)
    with subprocess.Popen([".venv/bin/python","-I","-u","-c",ONNX_TEXT],cwd=folder,
            stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL) as p:
        timer=threading.Timer(1650,p.kill)
        timer.start()
        try:
            p.stdin.write(json.dumps(dict(messages=msgs,limit=int(args.get("limit") or 512))).encode())
            p.stdin.close()
            for line in p.stdout:
                event=json.loads(line)
                if "error" in event:raise RuntimeError(event["error"])
                if "text" in event:return event
                if args.get("stream"):emit(stage="ONNX 正在回答",partial=event["partial"])
            raise RuntimeError("ONNX 推理进程退出，请检查可用内存及运行库")
        finally:
            timer.cancel()
            if p.poll() is None:p.kill()


def chat(folder,args):
    import http.client, secrets, socket
    messages=args.get("messages") or [{"role":"user","content":args.get("prompt","")}]
    if not isinstance(messages,list) or not 1<=len(messages)<=32:
        raise ValueError("对话格式无效")
    has_image=False
    for message in messages:
        if set(message)!={"role","content"} or message["role"] not in ("system","user","assistant"):
            raise ValueError("消息角色无效")
        if isinstance(message["content"],str):
            continue
        for part in message["content"]:
            if part["type"]=="image_url":
                if not re.match(r"data:image/(png|jpeg|webp);base64,",part["image_url"]["url"]):
                    raise ValueError("只允许内嵌图片")
                has_image=True
            elif part["type"]!="text":
                raise ValueError("不支持此消息内容")
    with socket.socket() as s:
        s.bind(("127.0.0.1",0))
        port=s.getsockname()[1]
    token=secrets.token_hex(24)
    cmd=[llama_path(folder),"-m",str(next(folder.glob("Qwen*.gguf"))),"--host","127.0.0.1",
         "--port",str(port),"--api-key",token,"-c","16384","-np","1","-ngl","0","--no-webui"]
    if has_image:
        cmd+=["--mmproj",str(next(folder.glob("mmproj*.gguf")))]
    env={k:v for k,v in os.environ.items() if not k.startswith(("LLAMA_ARG_","HF_"))}
    env.update(HF_HUB_OFFLINE="1",LD_LIBRARY_PATH=str(folder/LLAMA_DIR)+":"+env.get("LD_LIBRARY_PATH",""))
    emit(stage="加载板端 Qwen3-VL",progress=10)
    with tempfile.TemporaryFile() as log:
        proc=subprocess.Popen(cmd,cwd=folder,env=env,stdout=log,stderr=log,stdin=subprocess.DEVNULL)
        headers={"Authorization":"Bearer "+token,"Content-Type":"application/json"}
        try:
            for _ in range(480):
                if proc.poll() is not None:
                    log.seek(0)
                    raise RuntimeError("模型启动失败，请检查内存和运行库。"+log.read().decode(errors="replace")[-550:])
                conn=http.client.HTTPConnection("127.0.0.1",port,timeout=3)
                try:
                    conn.request("GET","/v1/models",headers=headers)
                    if conn.getresponse().status==200: break
                except OSError:
                    pass
                finally:
                    conn.close()
                time.sleep(.5)
            else: raise TimeoutError("板端模型加载超时")
            body=dict(messages=messages,temperature=0.1,max_tokens=min(8192,max(1,int(args.get("limit") or 4096))),stream=args.get("stream") is True)
            if args.get("jsonMode"): body["response_format"]={"type":"json_object"}
            emit(stage="板端推理中",progress=42)
            conn=http.client.HTTPConnection("127.0.0.1",port,timeout=1650)
            conn.request("POST","/v1/chat/completions",json.dumps(body),headers)
            response=conn.getresponse()
            if body["stream"] and response.status==200:
                return read_sse(response)
            data=json.loads(response.read())
            if "error" in data: raise ValueError(str(data["error"])[:500])
            return dict(text=data["choices"][0]["message"]["content"])
        finally:
            proc.terminate()
            try: proc.wait(8)
            except subprocess.TimeoutExpired:
                proc.kill()
                proc.wait()


DIFFUSE = r"""
import numpy as np, onnxruntime as ort, base64, sys, json, gc
from transformers import CLIPTokenizer
from PIL import Image
from pathlib import Path
request=json.loads(Path(sys.argv[1]).read_bytes())
paint=sys.argv[2]=="cpu_paint"
seed=int(request.get("seed",42))%2**32
steps=max(1,min(30,int(request.get("steps",8))))
scale=min(15,max(1,float(request.get("guidance",7))))
rng=np.random.default_rng(seed)
def load(name):
    opt=ort.SessionOptions()
    opt.graph_optimization_level=ort.GraphOptimizationLevel.ORT_ENABLE_BASIC
    opt.enable_cpu_mem_arena=False
    opt.intra_op_num_threads=4
    return ort.InferenceSession(name+"/model.onnx",sess_options=opt,providers=["CPUExecutionProvider"])
tok=CLIPTokenizer.from_pretrained("tokenizer",local_files_only=True)
ids=tok([request.get("negative",""),request["prompt"]],padding="max_length",max_length=77,truncation=True,return_tensors="np").input_ids
enc=load("text_encoder")
features=enc.run(None,{"input_ids":ids.astype(np.int64 if "64" in enc.get_inputs()[0].type else np.int32)})[0]
del enc
x=rng.standard_normal((1,4,64,64),dtype=np.float32)
if paint:
    mask=np.frombuffer(base64.b64decode(request["mask"]),dtype=np.uint8).reshape(512,512)>0
    area=mask.reshape(64,8,64,8).mean((1,3)).astype("float32")[None,None]
    vae=load("vae_encoder")
    pixels=np.broadcast_to(mask.astype("float32")-1,(1,3,512,512)).copy()
    masked=vae.run(None,{vae.get_inputs()[0].name:pixels})[0][:,:4]*.18215
    del vae
alpha=np.cumprod(1-np.linspace(np.sqrt(.00085),np.sqrt(.012),1000)**2)
times=np.linspace(999,0,steps+1,dtype=int)
net=load("unet")
tmeta=next(i for i in net.get_inputs() if i.name=="timestep")
for i,t in enumerate(times[:-1]):
    z=np.concatenate([x,area,masked],axis=1) if paint else x
    ts=np.full([d if isinstance(d,int) else 2 for d in tmeta.shape],t,np.float32)
    guess=net.run(None,{"sample":np.repeat(z,2,axis=0),"timestep":ts,"encoder_hidden_states":features})[0]
    e=guess[:1]+scale*(guess[1:]-guess[:1])
    a,b=float(alpha[t]),float(alpha[times[i+1]])
    x=(((x-(1-a)**.5*e)/a**.5)*b**.5+(1-b)**.5*e).astype("float32")
    print(i+1,flush=True)
del net
gc.collect()
dec=load("vae_decoder")
rgb=dec.run(None,{dec.get_inputs()[0].name:x/.18215})[0][0]
if rgb.shape[0]==3:rgb=rgb.transpose(1,2,0)
Image.fromarray(np.clip((rgb+1)*127.5,0,255).astype("uint8")).save(sys.argv[3])
"""


def diffuse(folder,key,args,tmp):
    import selectors
    inp,out=Path(tmp)/"request.json",Path(tmp)/"result.png"
    inp.write_text(json.dumps(args))
    steps=max(1,min(30,int(args.get("steps",8))))
    env=dict(os.environ,HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1")
    with tempfile.TemporaryFile() as errors:
        proc=subprocess.Popen([".venv/bin/python","-I","-c",DIFFUSE,str(inp),key,str(out)],cwd=folder,
              env=env,stdout=subprocess.PIPE,stderr=errors,stdin=subprocess.DEVNULL)
        try:
            with selectors.DefaultSelector() as poll:
                poll.register(proc.stdout,selectors.EVENT_READ)
                while True:
                    if not poll.select(1600):raise TimeoutError("SD 板端推理超时")
                    line=proc.stdout.readline()
                    if not line: break
                    if line.strip().isdigit():
                        count=int(line)
                        emit(progress=int(count*95/steps),stage=f"板端去噪 {count}/{steps}")
            if proc.wait(10):
                errors.seek(0)
                raise RuntimeError(errors.read().decode(errors="replace")[-1000:] or "进程退出，请检查可用内存")
        finally:
            if proc.poll() is None:proc.kill();proc.wait()
    return dict(text="生成完成",png=base64.b64encode(out.read_bytes()).decode())



# Use the pinned ARM64 dependency bundle with a private CPython 3.11 environment.
def prepare_flux(folder):
    py = str(folder/".venv/bin/python")
    if not works(folder,py,"-I","-c","import sys;assert sys.version_info[:2]==(3,11)"):
        base=shutil.which("python3.11")
        if not base or not works(folder,base,"-m","venv","--without-pip",".venv"):
            run(folder,get_uv(),"venv","--allow-existing","--python","3.11",".venv")
    dest=folder/".venv/lib/python3.11/site-packages"
    dest.mkdir(parents=True,exist_ok=True)
    with ZipFile(folder/"runtime/linux-arm64-py311.zip") as archive:
        for info in archive.infolist():
            if info.is_dir() or not info.filename.startswith("Lib/site-packages/"):
                continue
            target=dest/info.filename[len("Lib/site-packages/"):]
            if dest.resolve() not in target.resolve().parents:
                raise ValueError("依赖包路径无效")
            target.parent.mkdir(parents=True,exist_ok=True)
            with archive.open(info) as src,target.open("wb") as out:
                shutil.copyfileobj(src,out)
    (folder/"runtime/sd-cli").chmod(0o700)


def prepare(folder,key):
    native_libs(folder,key)
    if key=="flux":
        return prepare_flux(folder)
    if key=="qwen_text":
        return
    if key=="cpu_chat":
        install_llama(folder)
    elif key=="robot":
        kit = robot_dir(folder)
        py = environment(kit,key)
        run(kit,"env","PYTHON="+py,"sh","install.sh")
    elif key=="silk" or key.startswith("cpu_") or key in QWEN_VL:
        environment(folder,key)
    else:
        py = environment(folder,key)
        run(folder,py,"run_rk.py","--fetch-runtime")


def vision_python(folder):
    local = folder/".venv/bin/python"
    if local.exists() and works(folder,str(local),"-I","-c",PIL_TEST):
        return str(local)
    return sys.executable



def check(folder, key, soc):
    if key=="flux":
        for name in ("flux-2-klein-4b-Q4_K_M.gguf","Qwen3-4B-Q4_K_M.gguf","flux2-vae.safetensors"):
            if (folder/"models"/name).stat().st_size < 100000000:
                raise RuntimeError("FLUX.2 权重不完整，请重新部署")
        run(folder,".venv/bin/python","-c","import pcb_silk.generate,pcb_silk.rknn_c,ctypes;ctypes.CDLL('librknnrt.so')")
        run(folder,"runtime/sd-cli","--help")
        return "FLUX.2 Klein 4B · ARM64 CPU 生图与 RKNN 构图运行库已就绪"
    if key in QWEN_VL:
        for name in ("model.rkllm","vision.rknn"):
            with (folder/soc/name).open("rb") as f:
                if f.read(128).startswith(b"version https://git-lfs"):
                    raise RuntimeError("请重新下载完整权重")
        probe = PIL_TEST + ";Image.Resampling.LANCZOS;import ctypes as c;" + \
            "[c.CDLL('./runtime/'+lib,mode=c.RTLD_GLOBAL) for lib in ['librknnrt.so','librkllmrt.so']];c.CDLL('./rk_bridge.so').infer"
        run(folder,vision_python(folder),"-I","-c",probe)
        return "Qwen3.5 · RKNN 视觉编码器、RKLLM 与图像依赖已就绪"
    if key=="qwen_text":
        with (folder/soc/"model.rkllm").open("rb") as f:
            if f.read(128).startswith(b"version https://git-lfs"):
                raise RuntimeError("RKLLM 权重未完整下载")
        run(folder,sys.executable,"-I","-c","import ctypes;ctypes.CDLL('./runtime/libprompt.so').generate")
        return "Qwen3.5-4B 权重和 RKLLM 2.0 接口已就绪"
    if key=="cpu_chat":
        run(folder,llama_path(folder),"--version")
        return "Qwen3-VL 板端运行库已就绪"
    if key.startswith("cpu_"):
        if key in ("cpu_draw","cpu_paint"):
            probe="import onnxruntime, numpy, PIL; from transformers import CLIPTokenizer"
        elif key=="cpu_silk":
            probe="import pcb_silk.generate"
        elif key in ("cpu_small","cpu_base","cpu_large","cpu_e5","cpu_onnx"):
            probe="import tokenizers, numpy, onnxruntime"
        else:
            probe="import torch, torchvision, onnxruntime, PIL; from transformers import AutoProcessor"
        return run(folder,".venv/bin/python","-c",probe+";print('CPU 推理环境可用')")
    if key == "robot":
        return run(robot_dir(folder), ".venv/bin/python", "run.py", "--check")
    if key == "silk":
        return run(folder, ".venv/bin/python", "-c",
                   "import pcb_silk.generate, rknnlite.api; print('彩印运行环境可用')")
    py = vision_python(folder)
    return run(folder, py, "-c", PIL_TEST) + run(
        folder, py, "run_rk.py", "--platform", soc, "--check")


def deploy(folder, key, meta, soc):
    folder.mkdir(exist_ok=True)
    (folder/".managed").touch()
    files = select(meta, soc)
    total = sum(f[0] for f in files.values())
    missing = sum(max(0, spec[0]-max((p.stat().st_size if p.exists() else 0)
                  for p in [folder/name, folder/(name+".part")])) for name, spec in files.items())
    if shutil.disk_usage(folder).free < missing + (2400 if meta.get("kind")=="vision" else 800 if key in ("silk","flux") or key.startswith("cpu_") else 128)*2**20:
        raise ValueError("可用磁盘空间不足，请先清理空间")
    (folder/".ready").unlink(missing_ok=True)
    offset = 0
    for name, spec in files.items():
        url = SOURCE+"/"+meta.get("owner","JasonYANG170")+"/{}/resolve/{}/{}".format(meta["repo"],meta["rev"],name)
        download(url, folder/name, spec, offset, total)
        offset += spec[0]
    emit(progress=96, stage="准备板端运行环境")
    if key == "robot":
        unpack(folder/next(iter(files)), folder)
    prepare(folder,key)
    emit(progress=99, stage="检查运行库")
    msg = check(folder, key, soc)
    (folder/".ready").write_text(meta["rev"]+"/"+soc)
    return dict(text=msg or "部署完成")


# Cap the sampling canvas rather than the printable PNG. The repository's
# default is close to 1 megapixel, too slow on an ARM CPU.
FLUX_RUN = """
from pcb_silk import generate
import sys
edge=int(sys.argv.pop(1))
def size(ratio):
    ratio=max(1/3,min(3,ratio))
    return (edge,max(128,64*round(edge/ratio/64))) if ratio>=1 else (max(128,64*round(edge*ratio/64)),edge)
generate.sampling_size=size
generate.main(sys.argv[1:])
"""


def run_flux(folder, out, *args):
    """Report the engine's real sampler state and stop its child on timeout."""
    started=time.monotonic()
    env=dict(os.environ,PYTHONUTF8="1",PYTHONDONTWRITEBYTECODE="1")
    engine=out/"engine.log"
    with subprocess.Popen(args,cwd=folder,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE,env=env) as proc:
        try:
            while True:
                try:
                    stdout,stderr=proc.communicate(timeout=5)
                    break
                except subprocess.TimeoutExpired:
                    if time.monotonic()-started>3600:
                        raise ValueError("FLUX.2 生成超时，请尝试快速模式")
                    detail=engine.read_bytes()[-4096:].decode(errors="replace") if engine.exists() else ""
                    steps=re.findall(r"(\d+)\s*/\s*4\s+-",detail)
                    done=min(4,int(steps[-1])) if steps else 0
                    stage=("正在解码" if done==4 else f"采样完成 {done} / 4 步" if done or "sampling started" in detail else
                           "加载权重与编码提示词" if detail else "RKNN 构图")
                    emit(progress=20+done*16,stage="FLUX.2 · "+stage)
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
    if proc.returncode:
        reason=(stderr or stdout).decode(errors="replace")
        if engine.exists():
            reason+="\n"+engine.read_bytes()[-650:].decode(errors="replace")
        raise RuntimeError((reason or "FLUX.2 运行失败，请检查可用内存")[-1450:])
    return stdout.decode(errors="replace")[-4096:]


def infer(folder, key, meta, soc, args):
    if key=="cpu_onnx":
        return onnx_text(folder,args)
    if key=="qwen_text":
        prompt=args.get("prompt","").strip()
        if not prompt or len(prompt)>1200 or "\0" in prompt or args.get("image"):
            raise ValueError("Qwen3.5-4B 仅接受 1–1200 字文本，请缩短输入")
        emit(progress=10,stage="Qwen3.5-4B · NPU 文本生成")
        if args.get("stream") is True:
            return npu_stream(folder,soc,prompt,args.get("thinking") is True,args.get("limit"))
        limit=min(512,max(1,int(args.get("limit") or 512)))
        return dict(text=run(folder,sys.executable,"-I","rk_chat.py","--platform",soc,
                             "--max-tokens",str(limit),"--",prompt,timeout=1650))
    with tempfile.TemporaryDirectory(dir=folder) as tmp:
        image = Path(tmp)/"input.png"
        if key=="cpu_chat":
            return chat(folder,args)
        if key in ("cpu_draw","cpu_paint"):
            return diffuse(folder,key,args,tmp)
        if meta.get("kind")=="embedding" and "input" in args:
            lines=args["input"]
            if not isinstance(lines,list) or not 1<=len(lines)<=32 or not all(
                    isinstance(s,str) and s.strip() and len(s)<=512 for s in lines):
                raise ValueError("每次可输入 1 至 32 段文本，每段不超过 512 字")
            inp=Path(tmp)/"texts.json"
            inp.write_text(json.dumps(lines))
            vectors=run(folder,".venv/bin/python","-I","-c",EMBED,str(inp),key,"vectors",output_limit=2**21)
            return dict(embeddings=json.loads(vectors))
        if meta.get("kind")=="embedding" and args.get("rank"):
            items=args["rank"]
            if not 1<=len(items)<=32 or not all(isinstance(s,str) and len(s)<=1300 for s in items):
                raise ValueError("检索片段过多或过长")
            inp=Path(tmp)/"texts.json"
            inp.write_text(json.dumps([args["prompt"][:512]]+items))
            return dict(scores=json.loads(run(folder,".venv/bin/python","-I","-c",EMBED,str(inp),key,"rank")))
        if meta.get("kind")=="embedding":
            lines = [s.strip() for s in args.get("prompt","").splitlines() if s.strip()]
            if len(lines)!=2 or sum(map(len,lines))>512:
                raise ValueError("请分两行输入两段文字，合计不超过 512 字")
            if key=="cpu_e5":
                lines=["query: "+line for line in lines]
            inp=Path(tmp)/"texts.json"
            inp.write_text(json.dumps(lines))
            return dict(text=run(folder,".venv/bin/python","-I","-c",EMBED,str(inp),key))
        if args.get("image"):
            data = base64.b64decode(args["image"], validate=True)
            if not data.startswith((b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")) or len(data)>10*2**20:
                raise ValueError("请选择 10 MiB 内的 PNG 或 JPEG")
            image.write_bytes(data)
        if key in QWEN_VL:
            task = args.get("task","")
            prompt = args.get("prompt","").strip()
            if task:
                if task not in meta["tasks"] or not image.exists() or prompt:
                    raise ValueError("请选择支持的专项任务并提供一张图片")
                options = ["--task",task]
            else:
                if not 0 < len(prompt) <= 1200 or any(t in prompt for t in ("<image>","<audio>","\0")):
                    raise ValueError("请输入 1 至 1200 字问题，图片占位符由程序添加")
                if not image.exists() and args.get("stream") is True:
                    return npu_stream(folder,soc,prompt,args.get("thinking") is True,args.get("limit"))
                options = ["--prompt="+prompt]
            limit = min(512,max(1,int(args.get("limit") or 256)))
            emit(progress=15,stage="RKNN 读图与 RKLLM 推理" if image.exists() else "RKLLM 文本推理")
            text=run(folder,vision_python(folder),"-I","run_rk.py","--platform",soc,
                     "--max-new-tokens",str(limit),*options,*([str(image)] if image.exists() else []))
            return dict(text=text)
        if key == "robot":
            text = args.get("prompt", "").strip()
            if not 0 < len(text) <= 512:
                raise ValueError("请输入 1 至 512 字指令")
            opt = ["--image",str(image)] if image.exists() else []
            return dict(text=run(robot_dir(folder), ".venv/bin/python", "run.py", "--text="+text, *opt))
        if not image.exists() and key!="flux":
            raise ValueError("缺少图片")
        if key in ("silk","cpu_silk","flux"):
            board = Path(tmp)/"board.json"
            board.write_text(json.dumps(json.loads(args["board"])))
            out = Path(tmp)/"out"
            common=["--board",str(board),"--layout-device","numpy" if key=="cpu_silk" else soc,"--out",str(out)]
            if key=="flux" and not image.exists():
                prompt=args.get("prompt","").strip()
                if not 0<len(prompt)<=600 or "\0" in prompt:
                    raise ValueError("请输入 1 至 600 字画面描述")
                edge={"fast":256,"fine":512}.get(args.get("task"),384)
                seed=int(args.get("seed",37)) % 2147483648
                emit(progress=20,stage=f"FLUX.2 · RKNN 构图及 CPU 生图 · {edge} px · 4 步")
                log=run_flux(folder,out,".venv/bin/python","-c",FLUX_RUN,str(edge),"--prompt="+prompt,
                        "--backend","cpu","--seed",str(seed),*common)
            else:
                log=run(folder,".venv/bin/python","run_device.py","--art",str(image),*common)
            png = out/"import.png"
            if png.stat().st_size > 15*2**20:
                raise ValueError("输出过大，请减小板图尺寸")
            return dict(text=log, png=base64.b64encode(png.read_bytes()).decode())
        task = args["task"]
        if task not in meta["tasks"]:
            raise ValueError("该模型不支持此任务")
        if meta.get("kind")=="vision":
            return dict(text=run(folder,".venv/bin/python","run_onnx.py",str(image),"--task",task,timeout=1700))
        return dict(text=run(folder,vision_python(folder),"run_rk.py","--platform",soc,str(image),"--task",task))


if __name__=="__main__" and "__file__" in globals():
    # The Debian launcher uses isolated mode. SSH preloads trusted modules instead.
    sys.path.insert(0,str(Path(__file__).resolve().parent))


def companion(name):
    from importlib import import_module
    return import_module("." + name, __package__) if __package__ else import_module(name)


def spawn_job(request):
    # Keep prompts and images off the command line. An unnamed file also avoids
    # deadlocking on pipe capacity while the new worker reads large requests.
    command=[sys.executable, "-I", "-B", "-u"]
    with tempfile.TemporaryFile() as payload:
        if "__ssh_worker__" in globals():
            payload.write(__ssh_worker__)
            command.extend(["-c", "import sys;exec(sys.stdin.buffer.read(%d))" % len(__ssh_worker__)])
        else:
            command.append(str(Path(__file__).resolve()))
        command.append("--execute-job")
        payload.write(json.dumps(request).encode())
        payload.seek(0)
        return subprocess.Popen(command, stdin=payload, stdout=subprocess.PIPE,
                                stderr=subprocess.DEVNULL, start_new_session=True)


def supervise(request, progress):
    # SSH may send SIGHUP on disconnect. Keep the supervisor reachable from
    # a reconnect until the worker completes, or clean up its process group.
    if request.get("source")=="plugin":
        import signal
        signal.signal(signal.SIGHUP, signal.SIG_IGN)
    return companion("tasks").run(CONFIG.parent, request, lambda: spawn_job(request), progress)


def api_invoke(catalog,key,args,progress):
    return supervise(dict(op="infer",catalog=catalog,key=key,args=args,source="api"),progress)


def main(request,execute=False):
    import fcntl
    os.umask(0o077)
    op, catalog = request["op"], request["catalog"]
    if op=="cancel":
        return companion("tasks").cancel(CONFIG.parent,request["args"].get("id"))
    if op=="api_key":
        return companion("api_service").api_key(CONFIG.parent)
    if not execute and op in ("deploy","remove","check","infer"):
        request["source"]="plugin"
        return supervise(request,lambda msg: emit(**msg))
    cfg = settings()
    if op=="settings":
        if companion("tasks").active(CONFIG.parent):
            raise ValueError("请先等待当前任务结束")
        if request["args"].get("base")!=cfg["base"] and companion("api_service").active(CONFIG.parent):
            raise ValueError("请先关闭模型 API，再切换模型目录")
        return settings(request["args"])
    if op=="discover":
        return discover()
    soc = chip()
    if op in ("status","api"):
        rows = inventory(catalog,soc)
        service=companion("api_service")
        if op=="api":
            return service.configure(CONFIG.parent,request["args"],catalog,rows,api_invoke)
        return dict(settings=cfg,metrics=dict(metrics(),chatStream=True),models=rows,
                    api=service.status(CONFIG.parent,catalog,rows),task=companion("tasks").active(CONFIG.parent))
    key = request["key"]
    meta = catalog[key]
    if not re.fullmatch("[a-z][a-z0-9_]{0,63}",key):
        raise ValueError("未知模型")
    if ROOT.parent!=Path.home()/".local"/"share" and not ROOT.exists():
        raise ValueError("请检查模型存储挂载点")
    ROOT.mkdir(parents=True,exist_ok=True)
    if ROOT.stat().st_uid != os.getuid() or ROOT.stat().st_mode & 0o022:
        raise ValueError("模型目录必须由当前用户独占写入")
    folder = ROOT/key
    if folder.is_symlink():
        raise ValueError("目录异常")
    if folder.is_dir() and any(folder.iterdir()) and not ((folder/".managed").is_file() or (folder/".ready").is_file()):
        # Accept pre-1.1 partial downloads only if they match the original manifest.
        old = any((folder/name).is_file() and verify(folder/name,spec)
                  for name,spec in meta["files"].items() if spec[0]<100000)
        if key=="robot":
            old = any((folder/(name+suffix)).is_file() for name in meta["files"] for suffix in ("",".part"))
        if not old:
            raise ValueError("发现非插件目录，已停止操作")
    with (ROOT/".lock").open("a") as lock:
        try:
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("开发板正在执行其他任务")
        if op == "remove":
            if key in companion("api_service").active(CONFIG.parent).get("models",[]):
                raise ValueError("请先在模型 API 中取消共享该模型，或关闭 API")
            if folder.is_dir():
                shutil.rmtree(folder)
            return dict(text="已移除模型及下载缓存")
        if soc not in meta["chips"] or platform.machine().lower() not in ("aarch64","arm64"):
            raise ValueError("该权重不适配当前芯片或系统架构")
        if op == "deploy":
            return deploy(folder,key,meta,soc)
        if not inventory(catalog,soc)[key]["ready"]:
            raise ValueError("请先完成部署")
        if request.get("source")=="api" and op=="infer":
            library_path(folder,key)
            return infer(folder,key,meta,soc,request["args"])
        native_libs(folder,key)
        if op in ("check","infer"):
            try:
                msg = check(folder,key,soc)
            except (RuntimeError,OSError,StopIteration):
                emit(progress=96,stage="检测到缺失依赖，正在修复")
                prepare(folder,key)
                msg = check(folder,key,soc)
            if op=="check":
                return dict(text=msg or "运行环境检查通过")
        if op == "infer":
            return infer(folder,key,meta,soc,request["args"])
        raise ValueError("操作无效")


if __name__ == "__main__":
    try:
        emit(result=main(json.load(sys.stdin.buffer),execute=sys.argv[1:]==["--execute-job"]))
    except Exception as exc:
        emit(error=str(exc) or type(exc).__name__)

