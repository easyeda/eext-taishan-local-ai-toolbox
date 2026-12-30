"""Per-user API on the board. Only the authenticated connectors control it."""
import json
import os
import secrets
import socket
import threading
from functools import partial

if __package__:
    from .openai_api import ENDPOINTS, create_server, server_tls_context
else:
    from openai_api import ENDPOINTS, create_server, server_tls_context


def _exchange(directory, command):
    path = directory / "api.sock"
    if not path.exists():
        return {}
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(4)
        try:
            client.connect(str(path))
            client.sendall(json.dumps(command).encode() + b"\n")
            with client.makefile("rb") as stream:
                response = json.loads(stream.readline(16384))
        except (FileNotFoundError, ConnectionRefusedError):
            return {}
        except (ConnectionResetError, BrokenPipeError):
            if command:
                raise ValueError("API 状态已变化，请刷新后重试") from None
            return {}
    if "error" in response:
        raise ValueError(response["error"])
    return response


def active(directory):
    # A daemon started before the upgrade may still include credentials.
    state = _exchange(directory, {})
    return {k: state[k] for k in ("enabled", "lan", "https", "port", "models", "instance") if k in state}


def api_key(directory):
    # Never send an unknown command to a pre-upgrade daemon.
    instance = active(directory).get("instance")
    if not instance:
        raise ValueError("请先关闭旧服务，再重新启用 API")
    reply = _exchange(directory, {"action": "key"})
    if reply.get("instance") != instance or not reply.get("token"):
        raise ValueError("API 状态已变化，请刷新后重试")
    return dict(instance=instance, token=reply["token"])


def status(directory, catalog, rows):
    endpoints = {k: ENDPOINTS[k] for k in catalog if k in ENDPOINTS}
    state = active(directory)
    if not state:
        # Never persist the bearer credential or automatically reopen a LAN port.
        try:
            saved = json.loads((directory / "api.json").read_bytes())
            if not isinstance(saved, dict) or not isinstance(saved.get("models"),list):
                saved = {}
        except (OSError, ValueError):
            saved = {}
        port = saved.get("port")
        state = dict(enabled=False, lan=False, https=False, port=port if type(port) is int and 1024 <= port <= 65535 else 8000,
                     models=[k for k in saved.get("models", []) if isinstance(k,str) and k in endpoints and rows[k]["ready"]])
    legacy = bool(state.get("enabled") and not state.get("instance"))
    return dict(state, protocol=2, legacy=legacy, supported=list(endpoints), endpoints=endpoints)


def _validate(args, catalog, rows):
    if args.get("enabled") is False:
        return dict(enabled=False)
    port, lan, keys = args.get("port"), args.get("lan", False), args.get("models")
    https = args.get("https", True)
    if args.get("enabled") is not True or type(lan) is not bool or type(https) is not bool:
        raise ValueError("请检查 API 开关和局域网设置")
    if type(port) is not int or not 1024 <= port <= 65535:
        raise ValueError("端口须为 1024 至 65535 之间的整数")
    if not isinstance(keys, list) or not 1 <= len(keys) <= len(catalog):
        raise ValueError("请至少选择一个已部署的模型")
    if not all(isinstance(k, str) and k in ENDPOINTS and k in catalog and
               rows[k]["ready"] and rows[k]["size"] is not None for k in keys):
        raise ValueError("只能选择已部署且支持 API 的模型")
    return dict(enabled=True, port=port, lan=lan, https=lan and https, models=list(dict.fromkeys(keys)))


class _Service:
    def __init__(self, catalog, invoke, directory):
        self.catalog = catalog
        self.invoke = partial(invoke, catalog)
        self.directory = directory
        self.instance = secrets.token_hex(16)
        self.token = "sk-ts-" + secrets.token_urlsafe(32)
        self.server = None
        self.state = {}

    def _bind(self, cfg, tls=None):
        host = "0.0.0.0" if cfg["lan"] else "127.0.0.1"
        if cfg["https"] and tls is None:
            tls = server_tls_context(self.directory)
        models = {k: self.catalog[k] for k in cfg["models"]}
        try:
            return create_server(host, cfg["port"], self.token, models, self.invoke, tls=tls,
                                 allow_lan_http=cfg["lan"] and cfg["https"] is False)
        except OSError as exc:
            raise ValueError(f"无法监听端口 {cfg['port']}，请检查端口占用或改用其他端口") from exc

    def _start(self, server, cfg):
        # A key used over plaintext LAN HTTP must not carry over into a protected service.
        if self.state and (self.state["lan"], self.state["https"]) != (cfg["lan"], cfg["https"]):
            self.instance = secrets.token_hex(16)
            self.token = "sk-ts-" + secrets.token_urlsafe(32)
            server.token = self.token.encode()
        self.server = server
        self.state = dict(cfg, instance=self.instance)
        threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True).start()

    def change(self, cfg):
        old = self.server
        if not old.busy.acquire(blocking=False):
            raise ValueError("API 正在推理，请待任务结束后重试")
        try:
            if cfg["enabled"] and all(cfg[k] == self.state[k] for k in ("port", "lan", "https")):
                old.models = {k: self.catalog[k] for k in cfg["models"]}
                self.state = dict(cfg, instance=self.instance)
                return
            # Bind first when changing ports, so a conflict leaves the old API online.
            # Validate TLS before stopping even a loopback listener on the same port.
            tls = server_tls_context(self.directory) if cfg["enabled"] and cfg["https"] else None
            new = self._bind(cfg, tls) if cfg["enabled"] and cfg["port"] != self.state["port"] else None
            old.shutdown()
            old.server_close()
            old.models = {}
            self.server = None
            if not cfg["enabled"]:
                self.state = {}
                return
            try:
                self._start(new or self._bind(cfg, tls), cfg)
            except ValueError:
                # A change of scope on the same port requires releasing it first.
                self._start(self._bind(self.state, old.tls), self.state)
                raise
        finally:
            old.busy.release()

    def run(self, control, path, server, cfg):
        self._start(server, cfg)
        try:
            while self.server:
                client, _ = control.accept()
                with client:
                    client.settimeout(3)
                    try:
                        with client.makefile("rb") as stream:
                            command = json.loads(stream.readline(16384))
                        if command == {"action": "key"}:
                            reply = {"token": self.token, "instance": self.instance}
                        else:
                            if command:
                                self.change(command)
                            if not self.server:
                                path.unlink(missing_ok=True)
                            reply = self.state or {"enabled": False}
                    except (OSError, ValueError, KeyError, TypeError) as exc:
                        reply = {"error": str(exc)}
                    try:
                        client.sendall(json.dumps(reply).encode() + b"\n")
                    except OSError:
                        pass
        finally:
            control.close()


def _launch(directory, cfg, catalog, invoke):
    # The board worker is a short-lived, single-threaded Linux process. Fork
    # before starting any HTTP threads, keeping the trusted SSH bundle in memory.
    service = _Service(catalog, invoke, directory)
    path = directory / "api.sock"
    with socket.socket(socket.AF_UNIX) as control, service._bind(cfg) as server:
        if path.is_socket() and not path.is_symlink():
            path.unlink()
        control.bind(str(path))
        path.chmod(0o600)
        control.listen(8)
        if os.fork():
            return
        try:
            os.setsid()
            os.chdir("/")
            with open(os.devnull, "r+b") as null:
                for fd in range(3):
                    os.dup2(null.fileno(), fd)
            service.run(control, path, server, cfg)
        finally:
            os._exit(0)


def configure(directory, args, catalog, rows, invoke):
    import fcntl
    cfg = _validate(args, catalog, rows)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.stat()
    if info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError("API 配置目录须归当前用户所有，且其他用户不可写")
    with (directory / "api.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            if cfg["enabled"]:
                current = active(directory)
                if current.get("enabled") and not current.get("instance"):
                    raise ValueError("请先关闭旧服务，再重新启用 API")
            reply = _exchange(directory, cfg)
            if cfg["enabled"]:
                if not reply:
                    _launch(directory, cfg, catalog, invoke)
                saved = dict(port=cfg["port"], models=cfg["models"])
                (directory / "api.json").write_text(json.dumps(saved))
            return status(directory, catalog, rows)
        finally:
            fcntl.flock(lock, fcntl.LOCK_UN)
