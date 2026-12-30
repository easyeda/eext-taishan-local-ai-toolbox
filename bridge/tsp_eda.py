"""Foreground per-user LAN service. Run with tsp-eda on the board."""
import asyncio
import hashlib
import hmac
import ipaddress
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import subprocess
import sys
import time

try:
    from websockets.legacy.server import serve
except ImportError:
    from websockets import serve

BASE = Path(__file__).resolve().parent
if __package__:
    from .openai_api import server_tls_context
else:
    # The installed entry uses python3 -I, which omits the script directory.
    sys.path.insert(0, str(BASE))
    from openai_api import server_tls_context

CATALOG = json.loads((BASE/"catalog.json").read_bytes())
SECRET = secrets.token_hex(24)
PORT = 49379
running = None


def pairing_hosts(cert):
    """Advertise only board addresses in the leaf certificate's SAN extension."""
    try:
        info = ssl._ssl._test_decode_cert(str(cert))
    except AttributeError:
        raise ValueError("当前 Python 无法读取证书 SAN，请安装支持 OpenSSL 的 CPython 3.8 或更新版本") from None
    except (OSError, ValueError):
        raise ValueError("无法读取 tls.crt，请将服务器证书放在 PEM 证书链首位") from None
    if not ssl.cert_time_to_seconds(info["notBefore"]) <= time.time() <= ssl.cert_time_to_seconds(info["notAfter"]):
        raise ValueError("tls.crt 尚未生效或已过期，请检查开发板时间并更新证书")
    names = info.get("subjectAltName", ())
    host = os.environ.get("TSP_EDA_HOST", "").lower()
    if host and not re.fullmatch(r"[0-9.]+", host):
        labels = host.split(".")
        if len(host) > 253 or labels[-1].isdigit() or not all(
                re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", label) for label in labels):
            raise ValueError("TSP_EDA_HOST 只填写证书中的域名，不要包含协议、端口或路径")
        # A wildcard can stand for one complete leftmost DNS label.
        allowed = {host}
        if len(labels) >= 3:
            allowed.add("*." + ".".join(labels[1:]))
        if not any(kind == "DNS" and name.lower() in allowed for kind, name in names):
            raise ValueError("TSP_EDA_HOST 与 tls.crt 的 DNS SAN 不匹配，请核对域名")
        return [host]
    try:
        addresses = subprocess.check_output(["hostname", "-I"], text=True, stderr=subprocess.DEVNULL).split()
    except (OSError, subprocess.CalledProcessError):
        addresses = []
    addresses.append("127.0.0.1")
    valid = {name for kind, name in names if kind == "IP Address"}
    matches = [addr for addr in dict.fromkeys(addresses) if ":" not in addr and
               addr in valid and (not host or host == addr) and not ipaddress.ip_address(addr).is_unspecified]
    if not matches:
        raise ValueError("tls.crt 的 IP SAN 未匹配本机 IPv4 地址，请使用匹配的证书，或将 TSP_EDA_HOST 设为证书中的域名")
    return matches


async def invoke(op, args, job=None):
    req = dict(op=op, args=args, catalog=CATALOG, key=args.get("key"))
    proc = await asyncio.create_subprocess_exec(sys.executable,"-I","-B",str(BASE/"board.py"),
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,limit=24*2**20)
    try:
        proc.stdin.write(json.dumps(req).encode())
        await proc.stdin.drain()
        proc.stdin.close()
        async for line in proc.stdout:
            msg = json.loads(line)
            if "error" in msg:
                raise ValueError(msg["error"])
            if "result" in msg:
                return msg["result"]
            if job is not None:
                job.update(msg)
        raise ValueError("板端任务退出，请检查可用内存")
    finally:
        await proc.wait()


async def task(op,args,job):
    try:
        job.update(result=await invoke(op,args,job),done=True)
    except Exception as exc:
        job.update(error=str(exc),done=True)


async def handle(ws,path=None):
    global running
    nonce = secrets.token_hex(24)
    await ws.send(json.dumps(dict(nonce=nonce)))
    try:
        proof = await asyncio.wait_for(ws.recv(),10)
    except asyncio.TimeoutError:
        return
    expected = hmac.new(SECRET.encode(),nonce.encode(),hashlib.sha256).hexdigest()
    if not isinstance(proof,str) or not hmac.compare_digest(proof.encode(),expected.encode()):
        await ws.close(4003,"Invalid pairing")
        return
    await ws.send('{"paired":true}')
    job = {}
    async for raw in ws:
        ident = None
        try:
            req = json.loads(raw)
            ident,op,args = int(req["id"]),req["op"],req.get("args", {})
            if op in ("status","discover","api_key"):
                result = await invoke(op,{})
            elif op=="job":
                result = job
            elif op=="disconnect":
                return
            elif op=="cancel":
                result = await invoke(op,{"id":args.get("id")})
            elif running and not running.done():
                raise ValueError("板端已有任务正在运行")
            elif op in ("settings","api"):
                result = await invoke(op,args)
            elif op in ("deploy","remove","check","infer") and args["key"] in CATALOG:
                job = dict(done=False,progress=0,stage="板端处理中")
                running = asyncio.create_task(task(op,args,job))
                result = {}
            else:
                raise ValueError("未知请求")
            response = dict(id=ident,data=result)
        except Exception as exc:
            response = dict(id=ident,error=str(exc))
        await ws.send(json.dumps(response,ensure_ascii=False))


async def main():
    os.umask(0o077)
    directory = Path.home() / ".config" / "tsp-eda"
    context = server_tls_context(directory)
    hosts = pairing_hosts(directory / "tls.crt")
    async with serve(handle, "0.0.0.0", PORT, ssl=context, max_size=18*2**20, compression=None, ping_timeout=60):
        print("泰山派 AI · WSS 加密直连。请确保电脑信任证书，连接域名或 IP 与证书 SAN 匹配。")
        print("复制电脑可访问的完整地址到 EDA，勿分享配对信息。保持本窗口开启，Ctrl+C 退出。")
        for host in hosts:
            print(f"wss://{host}:{PORT}/#{SECRET}",flush=True)
        await asyncio.Future()


if __name__=="__main__":
    try:
        asyncio.run(main())
    except KeyboardInterrupt:
        pass
    except ValueError as exc:
        sys.exit(str(exc))
    except OSError as exc:
        sys.exit("无法启动，请检查是否已运行 tsp-eda。"+str(exc))

