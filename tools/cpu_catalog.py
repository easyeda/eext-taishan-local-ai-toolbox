"""Build reviewed CPU manifests from HF repository metadata, never execute discovery results."""
import json
from pathlib import Path
from urllib.request import urlopen
import sys

def read(repo):
    if '--cached' in sys.argv:
        return json.loads(Path('.research',repo+'_meta').read_bytes())
    with urlopen('https://huggingface.co/api/models/JasonYANG170/'+repo+'?blobs=true',timeout=30) as res:
        return json.load(res)

def manifest(repo,tasks,kind,include):
    data=read(repo)
    assert data['id']=='JasonYANG170/'+repo
    files={}
    for entry in data["siblings"]:
        p=entry["rfilename"]
        if not include(p): continue
        assert not p.startswith(('/','.')) and '..' not in p and '\\' not in p
        files[p]=[entry["size"],entry.get("lfs",{}).get("sha256",entry["blobId"])]
    return dict(repo=repo,rev=data["sha"],tasks=tasks,files=files,kind=kind)

if __name__=="__main__":
    file=Path("bridge/catalog.json")
    models=json.loads(file.read_bytes())
    silk="FLUX.2-klein-4B-EDA-Silkscreen"
    allow=set(models['silk']['files'])|{'setup_models.py'}
    models['silk']=manifest(silk+"-RKNN-RKLLM",[],"npu",lambda p:p in allow or p.startswith("pcb_silk/"))
    models['cpu_silk']=manifest(silk,[],"cpu_silk",lambda p:(p in allow or p.startswith("pcb_silk/")) and 'rockchip/' not in p)
    for key in ('symbol','footprint','layout','component'):
        m=models[key]
        repo=m['repo'].replace('-RKNN-RKLLM','-ONNX')
        models['cpu_'+key]=manifest(repo,m['tasks'],'vision',lambda p:not p.startswith('.'))
    for key in ('small','base','large','e5'):
        repo='multilingual-e5-small-ONNX' if key=='e5' else 'bge-'+key+'-zh-v1.5-ONNX'
        model="onnx/model.onnx" if key=='base' else "onnx/model_quantized.onnx"
        m=manifest(repo,[],'embedding',lambda p:p in ('README.md','config.json','tokenizer.json',model))
        assert model in m['files'] and 'tokenizer.json' in m['files']
        models['cpu_'+key]=m
    for k,m in models.items():
        m["device"]="CPU" if k.startswith("cpu_") else "NPU"
        m["chips"]=["rk3566","rk3576","rk3588"] if k.startswith("cpu_") else [c for c in ("rk3576","rk3588") if any(c in p.lower() for p in m["files"])]
        assert m["chips"]
    file.write_text(json.dumps(models,indent=2)+"\n")


