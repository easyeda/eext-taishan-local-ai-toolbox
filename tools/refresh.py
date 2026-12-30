"""Refresh only after reviewing upstream code and model cards."""
import json
import hashlib
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from urllib.request import urlopen

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

MODELS = {
    "symbol": ("Qwen3-VL-4B-EDA-Symbol-RKNN-RKLLM", ["symbol"]),
    "footprint": ("Qwen3-VL-4B-EDA-Footprint-RKNN-RKLLM", ["direct","measured","scaled","scaled_measured"]),
    "component": ("Qwen3-VL-4B-Component3D-RKNN-RKLLM", ["quad","dual","small"]),
    "layout": ("Qwen3-VL-8B-PCB-Layout-RKNN-RKLLM", ["style","route","layout","via","pair","layer"]),
    "silk": ("FLUX.2-klein-4B-EDA-Silkscreen-RKNN-RKLLM", []),
    "robot": ("rk-robot-assistant", []),
}

# Keep the installed directory keys stable across the EDA -> EasyEDA rename.
EASYEDA = {
    "qwen_eda_s": ("Qwen3.5-2B-EasyEDA-RKNN-RKLLM", "63aaa05b201cd46a26799b80646fd1d198b4e547"),
    "qwen_eda_m": ("Qwen3.5-4B-EasyEDA-RKNN-RKLLM", "141535a53021ebe6cd2020a588e9c779f154538a"),
}
EDA_TASKS = "symbol footprint callouts dual small quad layout route via pair layer style".split()
EDA_FILES = {"LICENSE", "LICENSE.rockchip", "README.md", "prompts.json", "rk.json",
             "rk_bridge.cpp", "rk_bridge.so", "run_rk.py", "training.json",
             "runtime/librkllmrt.so", "runtime/librknnrt.so"} | {
                 chip+"/"+name for chip in ("rk3576","rk3588") for name in ("vision.rknn","model.rkllm")}


def easyeda_manifest(key, data, prompts, old):
    repo, reviewed = EASYEDA[key]
    if data["id"] != "JasonYANG170/"+repo or data["sha"]!=reviewed:
        raise ValueError("Review the new EasyEDA revision before packaging: "+repo)
    files = {f["rfilename"]: [f["size"], f.get("lfs", {}).get("sha256", f["blobId"])]
             for f in data["siblings"] if f["rfilename"] in EDA_FILES}
    blob = hashlib.sha1(f"blob {len(prompts)}\0".encode()+prompts).hexdigest()
    if set(files)!=EDA_FILES or files["prompts.json"]!=[len(prompts),blob] or set(json.loads(prompts))!=set(EDA_TASKS):
        raise ValueError("Unexpected EasyEDA task list or file manifest: "+repo)
    compatible = []
    if all(old["files"].get(f)==files[f] for f in files if f.endswith((".so",".rkllm",".rknn")) or f=="prompts.json"):
        compatible = [rev for rev in [old["rev"],*old.get("compatibleRevs",[])] if rev!=data["sha"]]
    return dict(repo=repo,rev=data["sha"],tasks=EDA_TASKS,device="NPU",chips=["rk3576","rk3588"],
                kind="qwen_vl",family="easyeda",compatibleRevs=compatible,files=files)


def refresh_easyeda(old):
    for key,(repo,_) in EASYEDA.items():
        with urlopen("https://huggingface.co/api/models/JasonYANG170/"+repo+"?blobs=true", timeout=40) as res:
            meta=json.load(res)
        with urlopen(f"https://huggingface.co/JasonYANG170/{repo}/resolve/{meta['sha']}/prompts.json", timeout=30) as res:
            old[key]=easyeda_manifest(key,meta,res.read(),old[key])
    from bridge.board import discover
    Path("bridge/list.json").write_text(json.dumps(discover()["items"],ensure_ascii=False)+"\n",encoding="utf8")

def refresh(key):
    repo, tasks = MODELS[key]
    with urlopen("https://huggingface.co/api/models/JasonYANG170/"+repo+"?blobs=true", timeout=40) as res:
        meta = json.load(res)
    files = {}
    for f in meta["siblings"]:
        path = f["rfilename"]
        if key == "robot" and not (path.startswith("packages/RK") and path.endswith(".zip")):
            continue
        if key == "silk" and not (path.startswith(("models/rockchip/", "pcb_silk/")) or path in
                ["models/layout.npz","prompts.json","run_device.py","requirements-rk.txt","examples/demo.json","README.md"]):
            continue
        if path.startswith("."):
            continue
        files[path] = [f["size"], f.get("lfs",{}).get("sha256",f["blobId"])]
    if tasks:
        with urlopen(f"https://huggingface.co/JasonYANG170/{repo}/raw/main/task.json", timeout=25) as res:
            actual = list(json.load(res)["prompts"])
            print(key, actual)
            assert set(tasks) == set(actual)
    print(repo,meta["sha"],len(files))
    return key,dict(repo=repo, tasks=tasks, rev=meta["sha"], files=files)

if __name__=="__main__":
    catalog=Path("bridge/catalog.json")
    old=json.loads(catalog.read_text())
    if "--easyeda" not in sys.argv:
        with ThreadPoolExecutor(6) as pool:
            data = dict(pool.map(refresh,MODELS))
        for key, entry in data.items():
            old[key] = {**old.get(key,{}),**entry}
    refresh_easyeda(old)
    data = old
    catalog.write_text(json.dumps(data,indent=2)+"\n")
