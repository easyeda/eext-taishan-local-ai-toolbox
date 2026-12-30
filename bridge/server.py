"""Loopback-only SSH helper for the TaiShan EDA window."""
import hmac
import io
import json
import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import re
import secrets
import sys
import threading
import time

import paramiko

HERE = Path(__file__).parent
CATALOG = json.loads((HERE/"catalog.json").read_bytes())


def bundle_worker(*modules):
    # SSH workers have no installed package. Load only the connector's bundled
    # modules, separately from the request JSON received from the UI.
    prefix = bytearray(b"import sys, types\n")
    for name in modules:
        source = (HERE / (name + ".py")).read_bytes()
        prefix.extend(f"mod = sys.modules['{name}'] = types.ModuleType('{name}')\n".encode())
        prefix.extend(b"exec(" + repr(source).encode("ascii") + b", mod.__dict__)\n")
    return bytes(prefix) + (HERE/"board.py").read_bytes()


WORKER = bundle_worker("tasks")
MANAGEMENT = bundle_worker("tasks", "openai_api", "api_service")
KNOWN = Path.home()/".taishan-ai"/"known_hosts.json"
ADDRESS = "127.0.0.1"
PORT = 49378
TOKEN = secrets.token_hex(8)
LOCK = threading.RLock()


class NewHost(Exception):
    pass


class VerifyHost(paramiko.MissingHostKeyPolicy):
    def __init__(self, accepted):
        self.accepted = accepted
        self.trust = None

    def missing_host_key(self, client, hostname, key):
        store = json.loads(KNOWN.read_bytes()) if KNOWN.exists() else {}
        fp = key.fingerprint
        if hostname in store:
            if store[hostname] != fp:
                raise ValueError("SSH 主机指纹已变更，已阻止连接。请在板端核对后按使用说明处理。")
        elif self.accepted != fp:
            raise NewHost(fp)
        else:
            self.trust = (hostname,fp)

    def remember(self):
        if self.trust:
            KNOWN.parent.mkdir(exist_ok=True, mode=0o700)
            data = json.loads(KNOWN.read_bytes()) if KNOWN.exists() else {}
            data[self.trust[0]] = self.trust[1]
            tmp = KNOWN.with_suffix(".tmp")
            tmp.write_text(json.dumps(data))
            tmp.replace(KNOWN)


def parse_key(data, phrase):
    if not data or len(data) > 65536:
        raise ValueError("请选择 SSH 私钥文件")
    for cls in (paramiko.Ed25519Key, paramiko.ECDSAKey, paramiko.RSAKey):
        try:
            return cls.from_private_key(io.StringIO(data), password=phrase or None)
        except (paramiko.SSHException, ValueError, TypeError, IndexError):
            continue
    raise ValueError("私钥格式或口令不正确，请使用 OpenSSH / PEM 私钥")


def connect(form):
    host, port = form["host"].strip(), int(form["port"])
    if not re.fullmatch(r"[A-Za-z0-9_:.-]{1,253}",host) or not 0 < port < 65536:
        raise ValueError("请检查主机地址与端口")
    auth = form["auth"]
    options = dict(allow_agent=auth=="agent", look_for_keys=False)
    if auth == "key":
        options["pkey"] = parse_key(form["privateKey"],form.get("phrase"))
    elif auth == "password":
        options["password"] = form["password"]
    elif auth != "agent":
        raise ValueError("请选择认证方式")
    client = paramiko.SSHClient()
    policy = VerifyHost(form.get("fingerprint"))
    client.set_missing_host_key_policy(policy)
    try:
        client.connect(host, port=port, username=form["user"].strip(), timeout=10,
                       banner_timeout=12, auth_timeout=18, **options)
        policy.remember()
        client.get_transport().set_keepalive(20)
        return client
    except Exception:
        client.close()
        raise


def remote(client, op, args, progress=None):
    request = dict(catalog=CATALOG,op=op,key=args.get("key"),
                   args={k:args[k] for k in ("image","board","task","tool","prompt","rank","messages","limit","jsonMode","stream","thinking","negative","mask","steps","seed","guidance","base","sources","source") if k in args})
    if op=="api":
        request["args"] = {k:args[k] for k in ("enabled","port","lan","https","models") if k in args}
    elif op=="cancel":
        request["args"] = {"id":args.get("id")}
    worker = MANAGEMENT if op in ("api","api_key","status","settings","remove") else WORKER
    trans = client.get_transport()
    if not trans or not trans.is_active():
        raise ValueError("SSH 已断开，请重新连接")
    with trans.open_session(timeout=10) as channel:
        channel.settimeout(20 if op=="status" else 1800)
        channel.set_combine_stderr(True)
        # Command is constant except for the byte count of the bundled script.
        channel.exec_command('python3 -I -u -c "import sys;__ssh_worker__=sys.stdin.buffer.read(%d);exec(__ssh_worker__)"' % len(worker))
        channel.sendall(worker + json.dumps(request).encode())
        channel.shutdown_write()
        stream = channel.makefile("rb", 65536)
        while True:
            line = stream.readline(24*2**20)
            if not line:
                raise ValueError("未收到板端响应，请检查 SSH 连接、Python 3 和板端可用内存")
            try:
                msg = json.loads(line)
            except (ValueError, UnicodeError):
                raise ValueError("板端返回异常，请检查 python3 环境。"+line[:300].decode(errors="replace"))
            if "error" in msg:
                raise ValueError(msg["error"])
            if "result" in msg:
                return msg["result"]
            if progress:
                progress(msg)


class Session:
    def __init__(self):
        self.client = None
        self.session = None
        self.job = {}
        self.last = 0

    def close(self):
        if self.client:
            self.client.close()
        self.__init__()

    def task(self, client, op, args, job):
        try:
            result = remote(client, op, args, job.update)
            job.update(done=True, result=result)
        except Exception as exc:
            job.update(done=True, error=str(exc) or type(exc).__name__)

    def handle(self, op, args):
        with LOCK:
            if op=="connect":
                if self.client:
                    if self.job.get("done") is False:
                        raise ValueError("已有任务正在运行，请等待完成")
                    self.close()
                try:
                    self.client = connect(args)
                except NewHost as exc:
                    return dict(fingerprint=str(exc))
                except paramiko.AuthenticationException:
                    raise ValueError("SSH 认证失败，请检查用户名及凭据")
                self.last = time.monotonic()
                self.session = secrets.token_urlsafe(24)
                return dict(session=self.session)
            if not self.client or self.session != args.get("session"):
                raise ValueError("会话已失效，请重新连接")
            self.last = time.monotonic()
            if op=="disconnect":
                self.close()
                return {}
            if op=="job":
                return dict(self.job)
            if op in ("deploy","check","remove","infer") and args["key"] in CATALOG:
                if self.job.get("done") is False:
                    raise ValueError("正在执行其他任务")
                self.job = dict(done=False,stage="板端处理中",progress=0)
                threading.Thread(target=self.task,args=(self.client,op,args,self.job),daemon=True).start()
                return {}
            if op in ("settings","api"):
                if self.job.get("done") is False:
                    raise ValueError("任务进行中")
                return remote(self.client,op,args)
            if op not in ("status","discover","cancel","api_key"):
                raise ValueError("操作无效")
            client = self.client
        return remote(client,op,args if op=="cancel" else {})


STATE = Session()


class API(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def reply(self, status, obj):
        data = json.dumps(obj,ensure_ascii=False).encode()
        self.send_response(status)
        self.send_header("Content-Type","application/json; charset=utf-8")
        self.send_header("Cache-Control","no-store")
        self.send_header("Access-Control-Allow-Origin","*")
        self.send_header("Access-Control-Allow-Methods","POST, OPTIONS")
        self.send_header("Access-Control-Allow-Headers","Content-Type, X-TaiShan")
        self.send_header("Access-Control-Allow-Private-Network","true")
        self.send_header("Content-Length",str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_OPTIONS(self):
        self.reply(200,{})

    def do_POST(self):
        self.connection.settimeout(30)
        if self.headers.get("Host") != f"{ADDRESS}:{PORT}" or not hmac.compare_digest(
                self.headers.get("X-TaiShan","").encode(), TOKEN.encode()):
            return self.reply(403,dict(error="配对码无效，请复制本机助手窗口中的配对码"))
        try:
            length = int(self.headers.get("Content-Length","0"))
            if not 0 < length <= 18*2**20:
                raise ValueError("请求过大或为空")
            data = json.loads(self.rfile.read(length))
            self.reply(200,STATE.handle(self.path[1:],data))
        except Exception as exc:
            self.reply(400,dict(error=str(exc) or type(exc).__name__))


class Server(ThreadingHTTPServer):
    # On Windows SO_REUSEADDR can give two helpers the same pairing port.
    allow_reuse_address = sys.platform != "win32"

    def service_actions(self):
        if STATE.client and time.monotonic()-STATE.last > 900:
            with LOCK:
                if STATE.job.get("done") is not False and time.monotonic()-STATE.last > 900:
                    STATE.close()


if __name__=="__main__":
    try:
        server = Server((ADDRESS, PORT),API)
    except OSError:
        input("无法启动本机助手，端口 49378 已占用。请检查是否已打开助手，按回车退出。")
        sys.exit(1)
    print("\n  泰山派  ·  本地 AI 助手     /     SSH\n")
    print("  本机配对码    "+TOKEN+"\n")
    print("  在嘉立创 EDA 中打开「泰山派 AI → 打开控制台」，输入配对码。")
    print("  仅监听 127.0.0.1:49378。请保留本窗口，使用完毕按 Ctrl+C 结束。",flush=True)
    try:
        with server:
            server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        STATE.close()

