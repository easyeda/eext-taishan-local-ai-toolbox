"""OpenAI-compatible HTTP adapter for a selected set of board models."""
import base64
import hmac
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import re
import secrets
import ssl
import stat
import struct
import threading
import time


_SPECIALISTS = {"symbol", "footprint", "component", "layout"}
_SPECIALISTS |= {"cpu_" + name for name in _SPECIALISTS}
_CHAT = {"qwen_eda_s", "qwen_eda_m", "qwen_vl_s", "qwen_vl_m",
         "qwen_text", "cpu_chat", "cpu_onnx", "robot"} | _SPECIALISTS
ENDPOINTS = {
    **dict.fromkeys(sorted(_CHAT), "chat/completions"),
    **dict.fromkeys(("cpu_small", "cpu_base", "cpu_large", "cpu_e5"), "embeddings"),
    **dict.fromkeys(("flux", "cpu_draw"), "images/generations"),
}
_POST_PATHS = {"/v1/" + name for name in ENDPOINTS.values()}


def server_tls_context(directory):
    """Load the board user's certificate and key without opening a password prompt."""
    directory = Path(directory)
    cert, key = directory / "tls.crt", directory / "tls.key"
    try:
        for path in (directory, cert, key):
            info = path.lstat()
            expected = stat.S_ISDIR if path == directory else stat.S_ISREG
            if not expected(info.st_mode):
                raise ValueError(f"请使用真实目录及普通证书和密钥文件，不要使用符号链接：{path}")
            if os.name == "posix":
                if info.st_uid != os.getuid() or info.st_mode & 0o022:
                    raise ValueError(f"{path} 须归当前用户所有，且其他用户不可写")
                if path == key and info.st_mode & 0o077:
                    raise ValueError(f"请将私钥 {key} 的权限设为 600，仅允许当前用户读写")
    except OSError:
        raise ValueError(f"请在 {directory} 放置可读取的 PEM 证书链 tls.crt 和私钥 tls.key") from None
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.minimum_version = ssl.TLSVersion.TLSv1_2
    try:
        context.load_cert_chain(cert, key, password=lambda: b"")
    except (OSError, ValueError):
        raise ValueError("无法加载 TLS 证书。请核对 tls.crt 的 PEM 证书链和配套的无口令 tls.key 私钥") from None
    return context


class _Error(Exception):
    def __init__(self, message, param=None, status=400, code="invalid_request"):
        self.status = status
        kind = {401: "authentication_error", 429: "rate_limit_error"}.get(
            status, "server_error" if status >= 500 else "invalid_request_error")
        self.data = {"error": dict(message=message, type=kind, param=param, code=code)}


def _text(value, limit):
    return (isinstance(value, str) and 0 < len(value) <= limit and value.strip()
            and not re.search(r"[\x00\ud800-\udfff]", value))


def _validate_image(url):
    if not isinstance(url, str) or not re.match(r"^data:image/(png|jpeg);base64,", url):
        raise _Error("只接受内嵌的 PNG 或 JPEG 图片。", "messages")
    data = url.split(",", 1)[1]
    try:
        raw = base64.b64decode(data, validate=True)
    except ValueError:
        raise _Error("图片的 Base64 编码无效。", "messages") from None
    signature = b"\x89PNG\r\n\x1a\n" if url.startswith("data:image/png;") else b"\xff\xd8\xff"
    if not raw.startswith(signature) or len(raw) > 10 * 2**20:
        raise _Error("请选择 10 MiB 以内的 PNG 或 JPEG 图片。", "messages")


def _messages(items):
    if not isinstance(items, list) or not 1 <= len(items) <= 32:
        raise _Error("请提供 1 至 32 条消息。", "messages")
    messages, image, length = [], None, 0
    for item in items:
        if not isinstance(item, dict) or item.get("role") not in ("system", "developer", "user", "assistant"):
            raise _Error("不支持该消息角色。", "messages")
        role = "system" if item["role"] == "developer" else item["role"]
        parts = item.get("content")
        if isinstance(parts, str):
            parts = [dict(type="text", text=parts)]
        if not isinstance(parts, list) or not 1 <= len(parts) <= 32:
            raise _Error("消息内容应为文本或内容数组。", "messages")
        text = []
        for part in parts:
            if isinstance(part, dict) and part.get("type") == "text" and _text(part.get("text"), 16000):
                text.append(part["text"])
                length += len(part["text"])
            elif (isinstance(part, dict) and part.get("type") == "image_url" and
                  isinstance(part.get("image_url"), dict) and role == "user"):
                if image or item is not items[-1]:
                    raise _Error("仅支持在最后一条用户消息中附一张图片。", "messages")
                image = part["image_url"].get("url")
                _validate_image(image)
            else:
                raise _Error("请选择非空文本或内嵌图片。", "messages")
        messages.append(dict(role=role, content="\n".join(text)))
    if length > 16000:
        raise _Error("对话超过 16000 字，请缩短上下文。", "messages")
    return messages, image


def _chat_args(key, meta, body):
    stream = body.get("stream", False)
    if not isinstance(stream, bool):
        raise _Error("stream 应为布尔值。", "stream")
    if body.get("tools") or body.get("functions"):
        raise _Error("此模型不支持工具调用。", "tools")
    maximum = 8192 if key == "cpu_chat" else 512
    limit = body.get("max_completion_tokens", body.get("max_tokens", min(maximum, 4096)))
    if type(limit) is not int or limit < 1:
        raise _Error("输出上限应为正整数。", "max_tokens")
    args = dict(stream=stream, limit=min(limit, maximum))
    messages, image = _messages(body.get("messages"))
    task, tasks = body.get("task", ""), meta.get("tasks", [])
    if key in _SPECIALISTS and not task:
        task = tasks[0] if len(tasks) == 1 else messages[-1]["content"].strip()
    if task or key in _SPECIALISTS:
        if not image or task not in tasks:
            raise _Error("请提供图片和有效的专项任务。可选任务为 " + "、".join(tasks), "task")
        return dict(args, image=image.split(",", 1)[1], task=task)
    if image and key in ("qwen_text", "cpu_onnx"):
        raise _Error("此模型仅支持文本。", "messages")
    if image and not messages[-1]["content"]:
        messages[-1]["content"] = "请描述这张图片。"
    if key == "cpu_chat":
        if image:
            messages[-1]["content"] = [dict(type="text", text=messages[-1]["content"]),
                                       dict(type="image_url", image_url=dict(url=image))]
        args["jsonMode"] = body.get("response_format") == {"type": "json_object"}
        return dict(args, messages=messages)
    if key == "cpu_onnx" and all(m["role"] != "system" for m in messages):
        return dict(args, messages=messages)
    # RKLLM accepts a single user prompt, so include earlier turns as plain text.
    prompt = messages[0]["content"] if len(messages) == 1 else "\n".join(
        m["role"] + ": " + m["content"] for m in messages)
    cap = {"robot": 512, "cpu_onnx": 16000}.get(key, 1200)
    if not _text(prompt, cap) or "<image>" in prompt or "<audio>" in prompt:
        raise _Error(f"请提供 {cap} 字以内的对话，不要手动插入媒体占位符。", "messages")
    if image:
        args["image"] = image.split(",", 1)[1]
    return dict(args, prompt=prompt)


def _image_args(key, body):
    if body.get("response_format", "b64_json") != "b64_json":
        raise _Error("仅支持 b64_json 格式的 PNG 输出。", "response_format")
    prompt = body.get("prompt")
    if not _text(prompt, 600):
        raise _Error("请提供 1 至 600 字的画面描述。", "prompt")
    seed = body.get("seed", secrets.randbits(31))
    if type(seed) is not int or not 0 <= seed < 2**31:
        raise _Error("随机种子应为 0 至 2147483647 的整数。", "seed")
    args = dict(prompt=prompt, seed=seed)
    if key == "flux":
        # Construct a bounded board in memory. Never accept file paths or CLI options.
        board = body.get("board", {"width_mm": 44, "height_mm": 22})
        if (not isinstance(board, dict) or set(board) != {"width_mm", "height_mm"} or
                not all(type(n) in (int, float) and 3 <= n <= 500 for n in board.values())):
            raise _Error("矩形板框需提供 width_mm 与 height_mm，范围为 3 至 500 mm。", "board")
        w, h = board["width_mm"], board["height_mm"]
        args["board"] = json.dumps(dict(name="EasyEDA", width_mm=w, height_mm=h,
                                        outline=dict(rect=[0, 0, w, h]), pads=[], holes=[],
                                        components=[], keepouts=[]))
    return args


def _json(data):
    return json.dumps(data, ensure_ascii=False, allow_nan=False).encode("utf-8")


class _Handler(BaseHTTPRequestHandler):
    server_version = "TaiShanAI"
    sys_version = ""
    timeout = 20

    def log_message(self, *args):
        pass

    def _headers(self, status, mime, length=None):
        self.send_response(status)
        self.send_header("Content-Type", mime + "; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        if status == 409:
            # A client retry would restart the task the user just stopped.
            self.send_header("x-should-retry", "false")
        self.send_header("Connection", "close")
        if length is not None:
            self.send_header("Content-Length", str(length))
        self.end_headers()

    def _reply(self, obj, status=200):
        data = _json(obj)
        self._headers(status, "application/json", len(data))
        self.wfile.write(data)

    def _event(self, obj):
        if self.disconnected:
            return
        try:
            if not self.streaming:
                self._headers(200, "text/event-stream")
                self.streaming = True
            data = _json(obj) if obj is not None else b"[DONE]"
            self.wfile.write(b"data: " + data + b"\n\n")
            self.wfile.flush()
        except OSError:
            # Keep draining the worker until its model lock can be released.
            self.disconnected = True

    def _chat(self, key, body):
        meta = self.server.models[key]
        args = _chat_args(key, meta, body)
        info = dict(id="chatcmpl-" + secrets.token_hex(12), model=key, created=int(time.time()))
        sent = ""

        def chunk(delta, finish=None):
            self._event(dict(info, object="chat.completion.chunk",
                             choices=[dict(index=0, delta=delta, finish_reason=finish)]))

        def progress(event):
            nonlocal sent
            if not args["stream"]:
                return
            if not self.streaming:
                chunk({"role": "assistant"})
            # board.emit sends the entire answer so far, not individual tokens.
            text = event.get("partial")
            if text and text.startswith(sent) and text != sent:
                chunk({"content": text[len(sent):]})
                sent = text

        result = self.server.invoke(key, args, progress)
        text = result["text"]
        # Native runners can mix driver diagnostics into stdout.
        if not sent and meta.get("device") == "NPU":
            text = re.sub(r"(?im)^[ \t]*(?:[IWEVD][ \t]+)?(?:rkllm|rknn|rknpu)\s*:.*$", "", text).strip()
            if meta.get("kind") == "qwen_vl":
                text = text.split("</think>")[-1].strip()
        if args["stream"]:
            progress(dict(partial=text))
            chunk({}, "stop")
            self._event(None)
        else:
            message = dict(role="assistant", content=text)
            self._reply(dict(info, object="chat.completion",
                             choices=[dict(index=0, message=message, finish_reason="stop")]))

    def _embed(self, key, body):
        items = body.get("input")
        if isinstance(items, str):
            items = [items]
        if not isinstance(items, list) or not 1 <= len(items) <= 32 or not all(_text(s, 512) for s in items):
            raise _Error("请提供 1 至 32 段文本，每段最多 512 字。", "input")
        encoding = body.get("encoding_format", "float")
        if encoding not in ("float", "base64"):
            raise _Error("编码格式应为 float 或 base64。", "encoding_format")
        result = self.server.invoke(key, {"input": items}, lambda event: None)
        data = []
        for i, vec in enumerate(result["embeddings"]):
            if encoding == "base64":
                vec = base64.b64encode(struct.pack(f"<{len(vec)}f", *vec)).decode("ascii")
            data.append(dict(object="embedding", embedding=vec, index=i))
        self._reply(dict(object="list", model=key, data=data))

    def _body(self):
        lengths = self.headers.get_all("Content-Length", [])
        if self.headers.get("Transfer-Encoding") or len(lengths) != 1 or not re.fullmatch("[0-9]{1,9}", lengths[0]):
            raise _Error("请提供有效的 Content-Length。")
        size = int(lengths[0])
        if size > 15 * 2**20:
            raise _Error("请求超过 15 MiB。", status=413, code="request_too_large")
        try:
            obj = json.loads(self.rfile.read(size).decode("utf-8"))
        except (ValueError, RecursionError):
            raise _Error("请求体不是有效的 UTF-8 JSON。") from None
        if not isinstance(obj, dict):
            raise _Error("请求体应为 JSON 对象。")
        if type(obj.get("n", 1)) is not int or obj.get("n", 1) != 1:
            raise _Error("每次请求仅生成一个结果。", "n")
        return obj

    def _dispatch(self):
        auth = self.headers.get("Authorization", "").partition(" ")
        if auth[0].lower() != "bearer" or not hmac.compare_digest(auth[2].encode(), self.server.token):
            raise _Error("API 密钥无效。", status=401, code="invalid_api_key")
        path = self.path.split("?", 1)[0].rstrip("/")
        if self.command == "GET" and path == "/v1/models":
            models = [dict(id=k, object="model", created=self.server.created, owned_by="taishan")
                      for k in self.server.models]
            return self._reply(dict(object="list", data=models))
        if self.command != "POST" or path not in _POST_PATHS:
            raise _Error("未知的 API 地址。", status=404, code="not_found")
        if not self.server.busy.acquire(blocking=False):
            raise _Error("开发板忙，请稍后重试。", status=429, code="model_busy")
        try:
            body = self._body()
            key = body.get("model")
            if not isinstance(key, str) or not key:
                raise _Error("请指定模型 ID。", "model")
            if key not in self.server.models:
                raise _Error("模型不存在或未启用。", "model", 404, "model_not_found")
            if path != "/v1/" + ENDPOINTS[key]:
                raise _Error("此模型应使用 /v1/" + ENDPOINTS[key] + "。", "model")
            if path == "/v1/chat/completions":
                return self._chat(key, body)
            if path == "/v1/embeddings":
                return self._embed(key, body)
            result = self.server.invoke(key, _image_args(key, body), lambda event: None)
            self._reply(dict(created=int(time.time()), data=[dict(b64_json=result["png"])]))
        finally:
            self.server.busy.release()

    def _serve(self):
        self.streaming = self.disconnected = False
        try:
            return self._dispatch()
        except _Error as exc:
            error = exc
        except Exception as exc:
            # Never return subprocess logs, paths or Python tracebacks to clients.
            if isinstance(exc, ValueError) and "正在执行其他任务" in str(exc):
                error = _Error("开发板忙，请稍后重试。", status=429, code="model_busy")
            elif isinstance(exc, ValueError) and str(exc) == "任务已结束":
                error = _Error("任务已在工具箱中结束。", status=409, code="task_cancelled")
            else:
                error = _Error("推理失败，请检查模型部署和板端资源。", status=500, code="inference_error")
        if self.streaming:
            self._event(error.data)
            self._event(None)
        else:
            try:
                self._reply(error.data, error.status)
            except OSError:
                pass

    do_GET = do_POST = _serve


class _Server(ThreadingHTTPServer):
    """Keep status and model discovery responsive during inference, with bounded threads."""
    def process_request(self, request, client_address):
        if not self.connections.acquire(blocking=False):
            return self.shutdown_request(request)
        try:
            super().process_request(request, client_address)
        except Exception:
            self.connections.release()
            raise

    def process_request_thread(self, request, client_address):
        try:
            # Perform the handshake inside the bounded worker pool. A stalled
            # client must not block other clients or prevent server shutdown.
            if self.tls is not None:
                try:
                    request.settimeout(10)
                    request = self.tls.wrap_socket(request, server_side=True)
                except OSError:
                    request.close()
                    return
            super().process_request_thread(request, client_address)
        finally:
            self.connections.release()


def create_server(host, port, token, models, invoke, *, tls=None, allow_lan_http=False):
    """Return a bound server. The caller owns the serving thread and shutdown."""
    if not token or not models or set(models) - ENDPOINTS.keys():
        raise ValueError("请配置 API 密钥和受支持的模型。")
    if host != "127.0.0.1" and tls is None and allow_lan_http is not True:
        raise ValueError("请配置 HTTPS 证书或明确选择局域网 HTTP 模式。")
    server = _Server((host, port), _Handler)
    server.tls = tls
    server.token = token.encode()
    server.models = dict(models)
    server.invoke = invoke
    server.created = int(time.time())
    server.busy = threading.Lock()
    server.connections = threading.BoundedSemaphore(8)
    return server
