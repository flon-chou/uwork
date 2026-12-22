"""跨进程 E2E/PoC 本地 SMTP 测试收件箱（tests/support 共享设施）。

云端 DevLogMailSender 日志零正文后（§12），跨进程测试不再从 server 日志解析邮件，
改由官方 PUT /api/v1/admin/email-config 把测试库邮件通道指向本收件箱走真实 SMTP 同步投递；
验证码与密码重置令牌按收件人精确提取，不落日志、不反解库内摘要。
"""

from __future__ import annotations

import email
import email.policy
import re
import socketserver
import threading
import time

import httpx

from tests.support.cloud_stack import ops_login

_CODE_PATTERN = r"您的验证码是\s*(\d{6})"
_RESET_TOKEN_PATTERN = r"重置密码（30 分钟内有效）：\s*([A-Za-z0-9_-]{30,})"


class _SmtpInboxHandler(socketserver.StreamRequestHandler):
    def handle(self) -> None:
        self.connection.settimeout(15)
        inbox: SmtpInbox = self.server.inbox  # type: ignore[attr-defined]
        rcpts: list[str] = []
        self._reply("220 localhost ESMTP UWorkTestInbox")
        try:
            while True:
                raw = self.rfile.readline(1024 * 1024)
                if not raw:
                    return
                line = raw.rstrip(b"\r\n")
                verb, _, rest = line.partition(b" ")
                cmd = verb.decode("ascii", errors="ignore").upper()
                if cmd in ("EHLO", "HELO"):
                    self._write(b"250-localhost\r\n250-AUTH LOGIN PLAIN\r\n250 8BITMIME\r\n")
                elif cmd == "AUTH":
                    if not self._handle_auth(rest):
                        return
                elif cmd == "MAIL":
                    rcpts = []
                    self._reply("250 OK")
                elif cmd == "RCPT":
                    rcpt = self._parse_rcpt(rest)
                    if rcpt:
                        rcpts.append(rcpt)
                    self._reply("250 OK")
                elif cmd == "DATA":
                    self._reply("354 End data with <CR><LF>.<CR><LF>")
                    lines: list[bytes] = []
                    while True:
                        data_line = self.rfile.readline(10 * 1024 * 1024)
                        if not data_line:
                            return
                        clean = data_line.rstrip(b"\r\n")
                        if clean == b".":
                            break
                        if clean.startswith(b".."):
                            clean = clean[1:]
                        lines.append(clean)
                    self._store(inbox, rcpts, b"\r\n".join(lines))
                    rcpts = []
                    self._reply("250 Message accepted")
                elif cmd == "RSET":
                    rcpts = []
                    self._reply("250 OK")
                elif cmd == "NOOP":
                    self._reply("250 OK")
                elif cmd == "QUIT":
                    self._reply("221 Bye")
                    return
                else:
                    self._reply("500 Command not recognized")
        except OSError:
            return

    def _handle_auth(self, rest: bytes) -> bool:
        mechanism, _, tail = rest.partition(b" ")
        mech = mechanism.decode("ascii", errors="ignore").upper()
        if mech == "LOGIN":
            if not tail.strip():
                self._reply("334 VXNlcm5hbWU6")
                if not self.rfile.readline(65536):
                    return False
            self._reply("334 UGFzc3dvcmQ6")
            if not self.rfile.readline(65536):
                return False
            self._reply("235 2.7.0 Authentication successful")
            return True
        if mech == "PLAIN":
            if not tail.strip():
                self._reply("334 ")
                if not self.rfile.readline(65536):
                    return False
            self._reply("235 2.7.0 Authentication successful")
            return True
        self._reply("504 Unrecognized authentication type")
        return True

    @staticmethod
    def _parse_rcpt(rest: bytes) -> str:
        target = rest.decode("utf-8", errors="ignore").strip()
        if target.upper().startswith("TO:"):
            target = target[3:].strip()
        if target.startswith("<") and ">" in target:
            return target[1 : target.index(">")].strip().lower()
        parts = target.split()
        return parts[0].strip().lower() if parts else ""

    @staticmethod
    def _store(inbox: SmtpInbox, rcpts: list[str], payload: bytes) -> None:
        message = email.message_from_bytes(payload, policy=email.policy.default)
        subject = str(message["subject"] or "")
        part = message.get_body(preferencelist=("plain",)) if message.is_multipart() else message
        body = part.get_content() if part is not None else ""
        if not isinstance(body, str):
            body = ""
        for rcpt in set(rcpts):
            inbox._record(rcpt, subject, body)

    def _reply(self, text: str) -> None:
        self._write(text.encode("ascii") + b"\r\n")

    def _write(self, data: bytes) -> None:
        self.wfile.write(data)


class _ThreadedSmtpServer(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

    def __init__(self, address: tuple[str, int], inbox: SmtpInbox) -> None:
        self.inbox = inbox
        super().__init__(address, _SmtpInboxHandler)


class SmtpInbox:
    """本地 ESMTP 收件箱：接收云端真实 SMTP 投递并按收件人内存索引，只供测试断言读取。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._messages: list[tuple[str, str, str]] = []
        self._server = _ThreadedSmtpServer(("127.0.0.1", 0), self)
        self.port = self._server.server_address[1]
        self._thread = threading.Thread(
            target=self._server.serve_forever, name="e2e-smtp-inbox", daemon=True
        )
        self._thread.start()

    def close(self) -> None:
        self._server.shutdown()
        self._server.server_close()
        self._thread.join(timeout=5)

    def _record(self, rcpt: str, subject: str, body: str) -> None:
        with self._lock:
            self._messages.append((rcpt.lower(), subject, body))

    def _extract(self, email_addr: str, pattern: str, kind: str, timeout_s: float = 5.0) -> str:
        needle = email_addr.strip().lower()
        regex = re.compile(pattern)
        deadline = time.monotonic() + timeout_s
        while True:
            with self._lock:
                for rcpt, _subject, body in reversed(self._messages):
                    if rcpt != needle:
                        continue
                    match = regex.search(body)
                    if match:
                        return match.group(1)
            if time.monotonic() >= deadline:
                raise AssertionError(f"本地 SMTP 收件箱未收到 {email_addr} 的{kind}邮件")
            time.sleep(0.05)

    def mail_code(self, email_addr: str, timeout_s: float = 5.0) -> str:
        return self._extract(email_addr, _CODE_PATTERN, "验证码", timeout_s)

    def reset_token(self, email_addr: str, timeout_s: float = 5.0) -> str:
        return self._extract(email_addr, _RESET_TOKEN_PATTERN, "密码重置", timeout_s)


def configure_smtp_mail(server_base: str, inbox: SmtpInbox) -> None:
    """经官方邮件配置端点把指定测试栈投递指向本地收件箱（凭证由服务端信封加密落库）。"""
    resp = httpx.put(
        f"{server_base}/api/v1/admin/email-config",
        headers={"Authorization": ops_login(server_base)},
        json={
            "provider_type": "smtp",
            "connection": {
                "provider": "custom",
                "host": "127.0.0.1",
                "port": inbox.port,
                "security_mode": "none",
                "username": "e2e-smtp@uwork.local",
            },
            "credential": "e2e-smtp-credential",
            "from_email": "noreply@uwork.local",
            "from_display": "UWork E2E",
        },
        trust_env=False,
        timeout=30,
    )
    assert resp.status_code == 200, resp.text
