"""One foreground model job per Linux user, shared by SSH, WS and HTTP."""
import io
import json
import os
import re
import secrets
import signal
import socket
import stat
import threading
import time


_STAGES = {"deploy": "正在部署模型", "check": "正在检查模型", "remove": "正在移除模型", "infer": "正在加载模型"}
# IDs from suite.js, including the footprint action on the symbol card.
_INFERENCE_TOOLS = {"talk", "lang", "extract", "book", "sheet", "shell", "device",
                    "symbol", "footprint", "ink", "single"}
_STALE = "任务已结束或已切换，请刷新后重试"
_MAX_LINE = 24 * 2**20


def _exchange(directory, command):
    path = directory / "task.sock"
    if not path.exists():
        return None
    with socket.socket(socket.AF_UNIX) as client:
        client.settimeout(4)
        try:
            client.connect(str(path))
            client.sendall(command.encode() + b"\n")
            with client.makefile("rb") as stream:
                line = stream.readline(4096)
        except (FileNotFoundError, ConnectionRefusedError, ConnectionResetError, BrokenPipeError):
            return None
    reply = json.loads(line) if line else None
    if reply and "error" in reply:
        raise ValueError(reply["error"])
    return reply


def active(directory):
    return _exchange(directory, "status")


def cancel(directory, task_id):
    if isinstance(task_id, str) and re.fullmatch("[0-9a-f]{32}", task_id):
        reply = _exchange(directory, "cancel " + task_id)
        if reply and reply.get("cancelled") is True:
            return reply
    raise ValueError(_STALE)


def _stop(proc):
    # The caller owns this unreaped session leader. Never accept a PID from
    # the socket or release the leader's PID while signalling descendants.
    if proc.returncode is not None:
        return
    try:
        if os.getpgid(proc.pid) != proc.pid or os.getsid(proc.pid) != proc.pid:
            proc.kill()
        else:
            os.killpg(proc.pid, signal.SIGTERM)
            time.sleep(0.4)
            os.killpg(proc.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    proc.wait()


class _Job:
    def __init__(self, request):
        key, op, source = request["key"], request["op"], request.get("source", "plugin")
        if (op not in _STAGES or source not in ("api", "plugin") or not isinstance(key, str)
                or not re.fullmatch("[a-z][a-z0-9_]{0,63}", key)):
            raise ValueError("无效的板端任务")
        args = request.get("args")
        tool = args.get("tool") if isinstance(args, dict) else None
        if source == "api":
            tool = ""
        elif op != "infer":
            tool = "models"
        elif not isinstance(tool, str) or tool not in _INFERENCE_TOOLS:
            tool = "single"
        self.info = dict(id=secrets.token_hex(16), key=key, op=op, source=source, tool=tool,
                         stage=_STAGES[op], progress=0, cancellable=op != "remove")
        self.started = time.monotonic()
        self.guard = threading.Lock()
        self.cancelled = self.finished = False

    def command(self, line):
        with self.guard:
            if self.finished or self.cancelled:
                return None
            if line == b"status\n":
                return dict(self.info, elapsed=round(time.monotonic() - self.started, 1))
            if line != ("cancel " + self.info["id"] + "\n").encode():
                return dict(error=_STALE)
            if not self.info["cancellable"]:
                return dict(error="正在移除模型，请等待完成")
            self.cancelled = True
            _stop(self.proc)
            return dict(cancelled=True)

    def listen(self, control):
        while not self.finished:
            try:
                client, _ = control.accept()
            except socket.timeout:
                continue
            except OSError:
                return
            with client:
                client.settimeout(1)
                try:
                    with client.makefile("rb") as stream:
                        reply = self.command(stream.readline(64))
                    client.sendall(json.dumps(reply).encode() + b"\n")
                except OSError:
                    pass

    def update(self, event, progress):
        with self.guard:
            if self.cancelled:
                raise ValueError("任务已结束")
            # Status never includes input, generated text, images or error details.
            if isinstance(event.get("stage"), str):
                self.info["stage"] = event["stage"][:128]
            if type(event.get("progress")) in (int, float):
                self.info["progress"] = min(100, max(0, event["progress"]))
            event.update(taskId=self.info["id"], tool=self.info["tool"], cancellable=self.info["cancellable"])
        progress(event)

    def execute(self, control, spawn, progress):
        listener = threading.Thread(target=self.listen, args=(control,), daemon=True)
        self.proc = proc = spawn()
        try:
            listener.start()
            self.update(dict(stage=self.info["stage"], progress=0), progress)
            # Buffer raw pipes too. Encoded image responses can span many MiB.
            pipe = proc.stdout
            if isinstance(pipe, io.RawIOBase):
                pipe = io.BufferedReader(pipe, 128 * 1024)
            while True:
                line = pipe.readline(_MAX_LINE + 1)
                if not line or len(line) > _MAX_LINE:
                    raise ValueError("板端任务异常退出或响应过大")
                event = json.loads(line)
                if "result" in event or "error" in event:
                    break
                self.update(event, progress)
            with self.guard:
                self.finished = True
            # On failure a timed-out model can leave grandchildren running.
            # Let the finally block stop the group before reaping its leader.
            if "error" in event:
                raise ValueError(event["error"] or "板端任务异常退出")
            if proc.wait(timeout=5):
                raise ValueError("板端任务异常退出")
            return event["result"]
        finally:
            with self.guard:
                self.finished = True
                if self.info["op"] == "remove":
                    # A disconnected caller must not interrupt rmtree or leave
                    # the worker blocked writing its final message.
                    proc.communicate()
                else:
                    _stop(proc)
            proc.stdout.close()
            try:
                control.shutdown(socket.SHUT_RDWR)
            except OSError:
                pass
            if listener.is_alive():
                listener.join(timeout=2)
            if self.cancelled:
                raise ValueError("任务已结束") from None


def run(directory, request, spawn, progress):
    import fcntl
    job = _Job(request)
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o022:
        raise ValueError("任务目录须归当前用户所有，且其他用户不可写")
    fd = os.open(directory / "task.lock", os.O_CREAT | os.O_WRONLY | os.O_NOFOLLOW, 0o600)
    with os.fdopen(fd, "w") as lock, socket.socket(socket.AF_UNIX) as control:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            raise ValueError("开发板正在执行其他任务") from None
        path = directory / "task.sock"
        if path.is_socket() and not path.is_symlink():
            path.unlink()
        control.bind(str(path))
        try:
            path.chmod(0o600)
            control.listen(8)
            control.settimeout(0.25)
            return job.execute(control, spawn, progress)
        finally:
            path.unlink(missing_ok=True)
