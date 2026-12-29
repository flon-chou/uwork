"""Windows AppContainer 沙箱 mocked 单测（开发机 macOS，不经真实 Win32 调用）。

覆盖：探针（平台/build/API）、profile SID 创建与复用、ACL 授权/拒绝计划、
ACL Win32 封装、SECURITY_CAPABILITIES 结构与能力 SID、进程创建参数/Job Object、
沙箱执行编排（超时/输出上限/句柄回收）与 SandboxedBackend 分派。
真机 Windows 验证待 Windows 环境。
"""

from __future__ import annotations

import asyncio
import ctypes
import json
import sys
from pathlib import Path
from typing import Any

import pytest

import uwork_kernel.sandbox.windows as windows
from uwork_kernel.sandbox.backend import SandboxedBackend
from uwork_kernel.sandbox.config import (
    MountSpec,
    SandboxCapability,
    SandboxConfig,
    SandboxMode,
    build_child_env,
    detect_capability,
)
from uwork_kernel.sandbox.windows_api import Win32Api
from uwork_kernel.sandbox.windows_ctypes import (
    _SECURITY_CAPABILITIES,
    _SID_AND_ATTRIBUTES,
    ACL_DENY_ALL,
    ACL_FULL_ACCESS,
    ACL_READ_EXECUTE,
    CREATE_NO_WINDOW,
    CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT,
    DENY_ACCESS,
    EXTENDED_STARTUPINFO_PRESENT,
    HRESULT_ALREADY_EXISTS,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
    SE_GROUP_ENABLED,
    SET_ACCESS,
    ChildProcess,
)


@pytest.fixture(autouse=True)
def _reset_cache() -> Any:
    windows.reset_windows_sandbox_cache()
    yield
    windows.reset_windows_sandbox_cache()


class FakeApi:
    def __init__(
        self,
        *,
        apis: bool = True,
        wait_result: bool = True,
        pipe_results: dict[str, tuple[bytes, bool]] | None = None,
        exit_code: int = 0,
    ) -> None:
        self._apis = apis
        self.wait_result = wait_result
        self.pipe_results = pipe_results or {
            "out": (b"out", False), "err": (b"err", False)}
        self.exit_code = exit_code
        self.profile_calls: list[tuple[str, str, str]] = []
        self.sid_calls: list[str] = []
        self.freed_sids: list[int] = []
        self.acl_calls: list[tuple[str, int, int, int, bool]] = []
        self.process_calls: list[dict[str, Any]] = []
        self.terminated_jobs: list[Any] = []
        self.closed_handles: list[Any] = []

    def has_required_apis(self) -> bool:
        return self._apis

    def create_appcontainer_profile(
        self, name: str, display_name: str, description: str
    ) -> str:
        self.profile_calls.append((name, display_name, description))
        return "S-1-15-2-100-200-300"

    def string_to_sid(self, sid: str) -> int:
        self.sid_calls.append(sid)
        return 1000 + len(self.sid_calls)

    def free_sid(self, psid_value: int) -> None:
        self.freed_sids.append(psid_value)

    def set_path_ace(
        self, path: str, psid_value: int, access_mask: int,
        access_mode: int, *, inherit: bool = True,
    ) -> bool:
        self.acl_calls.append((path, psid_value, access_mask, access_mode, inherit))
        return True

    def create_process(
        self, command: list[str], *, cwd: str, env: dict[str, str],
        container_sid: str, capability_sids: tuple[str, ...],
    ) -> ChildProcess:
        self.process_calls.append({
            "command": command, "cwd": cwd, "env": env,
            "container_sid": container_sid,
            "capability_sids": capability_sids,
        })
        return ChildProcess(
            pid=42, process_handle="ph", job_handle="job",
            stdout_handle="out", stderr_handle="err")

    def read_pipe(self, handle: Any, limit: int) -> tuple[bytes, bool]:
        return self.pipe_results[handle]

    def wait_process(self, handle: Any, timeout_ms: int) -> bool:
        return self.wait_result

    def get_exit_code(self, handle: Any) -> int:
        return self.exit_code

    def terminate_job(self, job_handle: Any) -> None:
        self.terminated_jobs.append(job_handle)

    def close_handle(self, handle: Any) -> None:
        self.closed_handles.append(handle)


def _config(tmp_path: Path, *, network: bool = True) -> tuple[SandboxConfig, Path]:
    root = tmp_path / "workspace"
    root.mkdir(exist_ok=True)
    data_root = tmp_path / "data"
    data_root.mkdir(exist_ok=True)
    cfg = SandboxConfig.for_execution_root(
        root, data_root=data_root, mode=SandboxMode.WINDOWS,
        network_allow=network)
    return cfg, root


def test_probe_requires_win32_build_and_apis(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    assert windows.probe_windows_appcontainer() == SandboxCapability(
        False, SandboxMode.UNAVAILABLE, "unsupported_platform")
    monkeypatch.setattr(sys, "platform", "win32")
    monkeypatch.setattr(windows, "windows_build_number", lambda: 7600)
    old = windows.probe_windows_appcontainer(api=FakeApi(apis=True))
    assert old == SandboxCapability(
        False, SandboxMode.WINDOWS, "windows_build_too_old")
    monkeypatch.setattr(windows, "windows_build_number", lambda: 19045)
    missing = windows.probe_windows_appcontainer(api=FakeApi(apis=False))
    assert missing == SandboxCapability(
        False, SandboxMode.WINDOWS, "appcontainer_api_unavailable")
    ok = windows.probe_windows_appcontainer(api=FakeApi(apis=True))
    assert ok == SandboxCapability(True, SandboxMode.WINDOWS, "")
    monkeypatch.setattr(
        sys, "platform", "win32", raising=False)
    monkeypatch.setattr(
        windows, "probe_windows_appcontainer",
        lambda: SandboxCapability(True, SandboxMode.WINDOWS, ""))
    assert detect_capability() == SandboxCapability(
        True, SandboxMode.WINDOWS, "")


def test_win32_api_rejects_non_windows() -> None:
    with pytest.raises(OSError):
        Win32Api()


def test_network_capability_sids_follow_network_allow(tmp_path: Path) -> None:
    allow_cfg, _ = _config(tmp_path, network=True)
    deny_cfg, _ = _config(tmp_path, network=False)
    assert windows.network_capability_sids(allow_cfg) == (
        "S-1-15-3-1", "S-1-15-3-2", "S-1-15-3-3")
    assert windows.network_capability_sids(deny_cfg) == ()


def test_container_name_is_deterministic_and_config_sensitive(
    tmp_path: Path,
) -> None:
    cfg, root = _config(tmp_path)
    first = windows.container_name_for(cfg)
    assert first.startswith("uwork_sb_") and len(first) <= 64
    assert windows.container_name_for(cfg) == first
    other = SandboxConfig.for_execution_root(
        root, data_root=tmp_path / "data", mode=SandboxMode.WINDOWS,
        network_allow=False)
    assert windows.container_name_for(other) != first


def test_acl_specs_grant_root_cli_system_and_deny_sensitive(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = tmp_path / "workspace"
    data_root = tmp_path / "data"
    managed = data_root / "managed-bin"
    managed.mkdir(parents=True)
    root.mkdir()
    (root / ".ssh").mkdir()
    (root / ".ssh" / "config").write_text("secret", encoding="utf-8")
    (root / "cert.pem").write_text("secret", encoding="utf-8")
    bin_path = (
        data_root / "capabilities" / "plugins" / "pluginbbbb22"
        / "com.uwork" / "cli" / "bin" / "demo-cli"
    )
    bin_path.parent.mkdir(parents=True)
    bin_path.write_text("#!/bin/sh\necho ok\n", encoding="utf-8")
    sibling = bin_path.parent / "sibling.txt"
    sibling.write_text("sibling", encoding="utf-8")
    (managed / "registry.json").write_text(json.dumps({
        "version": 1,
        "entries": [{"name": "demo-cli", "bin_path": str(bin_path.resolve())}],
    }), encoding="utf-8")
    sysroot = tmp_path / "Windows"
    program_files = tmp_path / "Program Files"
    sysroot.mkdir()
    program_files.mkdir()
    monkeypatch.setenv("SystemRoot", str(sysroot))
    monkeypatch.setenv("ProgramFiles", str(program_files))
    monkeypatch.delenv("ProgramFiles(x86)", raising=False)
    cfg = SandboxConfig.for_execution_root(
        root, data_root=data_root, mode=SandboxMode.WINDOWS)
    specs = windows.windows_acl_specs(cfg)
    grants = {s.path: s for s in specs if not s.deny}
    denies = {s.path: s for s in specs if s.deny}
    assert grants[cfg.execution_root].mask == ACL_FULL_ACCESS
    managed_real = str(managed.resolve())
    bin_real = str(bin_path.resolve())
    assert managed_real in grants
    assert grants[managed_real].mask == ACL_READ_EXECUTE
    assert bin_real in grants and grants[bin_real].mask == ACL_READ_EXECUTE
    assert str(sibling.resolve()) not in grants
    assert str(sysroot.resolve()) in grants
    assert grants[str(sysroot.resolve())].mask == ACL_READ_EXECUTE
    assert str(program_files.resolve()) in grants
    assert any(path.endswith(".ssh") for path in denies)
    assert any(path.endswith("cert.pem") for path in denies)
    assert all(spec.mask == ACL_DENY_ALL for spec in specs if spec.deny)
    assert specs[-1].deny is True


def test_execute_applies_acl_runs_child_with_capabilities_and_closes_handles(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg, root = _config(tmp_path, network=True)
    (root / ".ssh").mkdir()
    (root / ".ssh" / "config").write_text("secret", encoding="utf-8")
    monkeypatch.setenv("SECRET_TOKEN", "leak")
    api = FakeApi(exit_code=7)
    sandbox = windows.WindowsAppContainerSandbox(cfg, api=api)
    result = asyncio.run(sandbox.execute(
        ["cmd.exe", "/c", "echo hi"], cwd=str(root), timeout=5.0))
    assert result.exit_code == 7
    assert result.stdout == b"out" and result.stderr == b"err"
    assert api.profile_calls and api.profile_calls[0][0] == windows.container_name_for(cfg)
    assert api.sid_calls == ["S-1-15-2-100-200-300"]
    assert api.freed_sids
    root_acl = [c for c in api.acl_calls if c[0] == cfg.execution_root]
    assert root_acl and root_acl[0][2] == ACL_FULL_ACCESS
    assert root_acl[0][3] == SET_ACCESS
    deny_acl = [c for c in api.acl_calls if c[0].endswith(".ssh")]
    assert deny_acl and deny_acl[0][2] == ACL_DENY_ALL
    assert deny_acl[0][3] == DENY_ACCESS
    call = api.process_calls[0]
    assert call["command"] == ["cmd.exe", "/c", "echo hi"]
    assert call["cwd"] == str(root)
    assert call["container_sid"] == "S-1-15-2-100-200-300"
    assert call["capability_sids"] == ("S-1-15-3-1", "S-1-15-3-2", "S-1-15-3-3")
    assert "SECRET_TOKEN" not in call["env"]
    assert call["env"]["HOME"] == str(root)
    assert set(api.closed_handles) == {"out", "err", "ph", "job"}
    # 第二次执行命中 profile/ACL 缓存，不重复建 profile 与设 ACL
    acl_call_count = len(api.acl_calls)
    api.process_calls.clear()
    asyncio.run(sandbox.execute(["cmd.exe"], cwd=str(root), timeout=5.0))
    assert len(api.profile_calls) == 1
    assert len(api.acl_calls) == acl_call_count
    assert len(api.process_calls) == 1


def test_execute_timeout_terminates_job(tmp_path: Path) -> None:
    cfg, root = _config(tmp_path)
    api = FakeApi(wait_result=False)
    sandbox = windows.WindowsAppContainerSandbox(cfg, api=api)
    result = asyncio.run(sandbox.execute(["cmd.exe"], cwd=str(root), timeout=0.01))
    assert result.timed_out is True and result.exit_code == -1
    assert result.stderr == b"timed out"
    assert api.terminated_jobs == ["job"]


def test_execute_output_limit_terminates_job(tmp_path: Path) -> None:
    from uwork_kernel.sandbox.base import OUTPUT_LIMIT_SENTINEL

    cfg, root = _config(tmp_path)
    api = FakeApi(pipe_results={
        "out": (b"x" * 100, True), "err": (b"", False)})
    sandbox = windows.WindowsAppContainerSandbox(cfg, api=api)
    result = asyncio.run(sandbox.execute(["cmd.exe"], cwd=str(root), timeout=5.0))
    assert result.output_limit_exceeded is True
    assert result.stderr == OUTPUT_LIMIT_SENTINEL
    assert result.stdout == b"x" * 100
    assert api.terminated_jobs == ["job"]


def test_backend_dispatches_windows_mode_to_appcontainer_backend(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    cfg, root = _config(tmp_path)
    api = FakeApi(exit_code=0)
    monkeypatch.setattr(windows, "Win32Api", lambda: api)
    backend = SandboxedBackend(
        cfg, capability=SandboxCapability(True, SandboxMode.WINDOWS, ""))
    result = asyncio.run(backend.exec_shell(
        ["cmd.exe", "/c", "echo hi"], cwd=str(root), timeout=5.0))
    assert result.exit_code == 0 and result.stdout == b"out"
    assert api.process_calls


class _FakeKernel32:
    def __init__(self) -> None:
        self.calls: list[tuple[str, Any]] = []
        self.last_sec_cap: _SECURITY_CAPABILITIES | None = None
        self.create_flags: int | None = None
        self.command_line: str | None = None
        self.job_limit_flags: int | None = None
        self.resumed = False
        self.closed: list[Any] = []

    def LocalFree(self, ptr: Any) -> int:
        self.calls.append(("LocalFree", ptr))
        return 0

    def CloseHandle(self, handle: Any) -> int:
        self.closed.append(handle)
        return 1

    def CreatePipe(self, read_ptr: Any, write_ptr: Any, sa: Any, size: int) -> int:
        read_ptr._obj.value = len(self.closed) + 100
        write_ptr._obj.value = len(self.closed) + 200
        return 1

    def SetHandleInformation(self, handle: Any, flag: int, mask: int) -> int:
        return 1

    def CreateJobObjectW(self, attrs: Any, name: Any) -> int:
        return 77

    def SetInformationJobObject(
        self, job: Any, info_class: int, info_ptr: Any, size: int
    ) -> int:
        self.job_limit_flags = info_ptr._obj.BasicLimitInformation.LimitFlags
        return 1

    def AssignProcessToJobObject(self, job: Any, process: Any) -> int:
        return 1

    def ResumeThread(self, thread: Any) -> int:
        self.resumed = True
        return 0

    def TerminateJobObject(self, job: Any, code: int) -> int:
        return 1

    def TerminateProcess(self, process: Any, code: int) -> int:
        return 1

    def InitializeProcThreadAttributeList(
        self, attr: Any, count: int, flags: int, size_ptr: Any
    ) -> int:
        if not attr:
            size_ptr._obj.value = 64
            return 0
        return 1

    def UpdateProcThreadAttribute(
        self, attr: Any, flags: int, attr_id: int, value_ptr: Any,
        size: int, prev: Any, ret: Any,
    ) -> int:
        assert attr_id == PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES
        self.last_sec_cap = value_ptr._obj
        return 1

    def DeleteProcThreadAttributeList(self, attr: Any) -> None:
        return None

    def CreateProcessW(
        self, app: Any, cmdline: Any, proc_attrs: Any, thread_attrs: Any,
        inherit: bool, flags: int, env: Any, cwd: Any, startup: Any, pi_ptr: Any,
    ) -> int:
        self.create_flags = flags
        self.command_line = cmdline.value
        self.cwd = cwd.value
        pi = pi_ptr._obj
        pi.hProcess = 55
        pi.hThread = 66
        pi.dwProcessId = 1234
        return 1

    def ReadFile(
        self, handle: Any, buf: Any, size: int, read_ptr: Any, overlapped: Any
    ) -> int:
        return 0

    def WaitForSingleObject(self, handle: Any, timeout: int) -> int:
        return 0

    def GetExitCodeProcess(self, handle: Any, code_ptr: Any) -> int:
        code_ptr._obj.value = 9
        return 1

class _FakeAdvapi32:
    def __init__(self) -> None:
        self.acl_entry: Any = None
        self.new_dacl_ptr: Any = None
        self.set_dacl_ptr: Any = None
        self.sid_map = {
            "S-1-15-2-1-2-3": 0x501,
            "S-1-15-3-1": 0x601,
            "S-1-15-3-3": 0x603,
        }
        self.sid_order: list[str] = []

    def ConvertStringSidToSidW(self, sid: Any, out: Any) -> int:
        value = sid.value
        self.sid_order.append(value)
        out._obj.value = self.sid_map[value]
        return 1

    def ConvertSidToStringSidW(self, psid: Any, out: Any) -> int:
        out._obj.value = "S-1-15-2-1-2-3"
        return 1

    def GetNamedSecurityInfoW(
        self, path: Any, obj_type: int, info: int, owner: Any, group: Any,
        dacl_ptr: Any, sacl: Any, sd_ptr: Any,
    ) -> int:
        dacl_ptr._obj.value = 11
        sd_ptr._obj.value = 12
        return 0

    def SetEntriesInAclW(
        self, count: int, entry_ptr: Any, old_dacl: Any, new_dacl_ptr: Any
    ) -> int:
        self.acl_entry = entry_ptr._obj
        self.new_dacl_ptr = new_dacl_ptr._obj.value
        new_dacl_ptr._obj.value = 33
        return 0

    def SetNamedSecurityInfoW(
        self, path: Any, obj_type: int, info: int, owner: Any, group: Any,
        dacl: Any, sacl: Any,
    ) -> int:
        self.set_dacl_ptr = dacl.value
        return 0


class _FakeUserenv:
    def __init__(self, hr: int = 0) -> None:
        self.hr = hr
        self.profile_names: list[str] = []
        self.derive_names: list[str] = []

    def CreateAppContainerProfile(
        self, name: Any, display: Any, desc: Any, caps: Any, count: int,
        psid_ptr: Any,
    ) -> int:
        self.profile_names.append(name.value)
        if self.hr == HRESULT_ALREADY_EXISTS:
            return self.hr
        psid_ptr._obj.value = 0x99
        return 0

    def DeriveAppContainerSidFromAppContainerName(
        self, name: Any, psid_ptr: Any
    ) -> int:
        self.derive_names.append(name.value)
        psid_ptr._obj.value = 0x88
        return 0


class _FakeOle32:
    def __init__(self) -> None:
        self.freed: list[Any] = []

    def CoTaskMemFree(self, ptr: Any) -> None:
        self.freed.append(ptr)


def _fake_api(
    *, userenv_hr: int = 0
) -> tuple[Win32Api, _FakeKernel32, _FakeAdvapi32, _FakeUserenv, _FakeOle32]:
    k = _FakeKernel32()
    a = _FakeAdvapi32()
    u = _FakeUserenv(userenv_hr)
    o = _FakeOle32()
    return Win32Api(kernel32=k, advapi32=a, userenv=u, ole32=o), k, a, u, o


def test_win32_api_profile_create_and_reuse_mocked_ctypes() -> None:
    api, _k, _a, u, o = _fake_api()
    assert api.create_appcontainer_profile("uwork_sb_x", "UWork", "desc") == (
        "S-1-15-2-1-2-3")
    assert u.profile_names == ["uwork_sb_x"]
    assert o.freed  # profile SID 经 CoTaskMemFree 释放
    api2, _k2, _a2, u2, o2 = _fake_api(userenv_hr=HRESULT_ALREADY_EXISTS)
    assert api2.create_appcontainer_profile("uwork_sb_x", "UWork", "desc") == (
        "S-1-15-2-1-2-3")
    assert u2.derive_names == ["uwork_sb_x"]
    assert o2.freed


def test_win32_api_set_path_ace_mocked_ctypes() -> None:
    api, k, a, _u, _o = _fake_api()
    assert api.set_path_ace("/tmp/root", 0x99, ACL_DENY_ALL, DENY_ACCESS) is True
    assert a.acl_entry.grfAccessPermissions == ACL_DENY_ALL
    assert a.acl_entry.grfAccessMode == DENY_ACCESS
    assert a.acl_entry.grfInheritance == 3
    assert a.acl_entry.Trustee.ptstrName == 0x99
    assert a.set_dacl_ptr == 33
    assert len(k.calls) == 2  # new_dacl 与 p_sd 均 LocalFree
    assert api.set_path_ace("C:\\", 0x99, ACL_FULL_ACCESS, SET_ACCESS) is False


def test_win32_api_security_capabilities_structure() -> None:
    api, k, a, _u, _o = _fake_api()
    app_psid, cap_psids, sec_cap, _attr_list, keep = (
        api._build_security_capabilities(
            "S-1-15-2-1-2-3", ["S-1-15-3-1", "S-1-15-3-3"]))
    assert app_psid == 0x501 and cap_psids == [0x601, 0x603]
    assert sec_cap.AppContainerSid == 0x501
    assert sec_cap.CapabilityCount == 2
    caps = ctypes.cast(
        sec_cap.Capabilities, ctypes.POINTER(_SID_AND_ATTRIBUTES))
    assert [int(caps[i].Sid) for i in range(2)] == [0x601, 0x603]
    assert [caps[i].Attributes for i in range(2)] == [SE_GROUP_ENABLED] * 2
    assert a.sid_order == ["S-1-15-2-1-2-3", "S-1-15-3-1", "S-1-15-3-3"]
    assert keep is not None
    api.free_sid(app_psid)
    for psid in cap_psids:
        api.free_sid(psid)


def test_win32_api_create_process_flags_job_and_cleanup(tmp_path: Path) -> None:
    api, k, _a, _u, _o = _fake_api()
    child = api.create_process(
        ["cmd.exe", "/c", "echo hi"], cwd=str(tmp_path),
        env={"PATH": "C:\\Windows", "HOME": str(tmp_path)},
        container_sid="S-1-15-2-1-2-3",
        capability_sids=["S-1-15-3-1", "S-1-15-3-3"],
    )
    assert child.pid == 1234 and child.process_handle == 55
    assert child.job_handle == 77
    assert k.create_flags == (
        EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT
        | CREATE_NO_WINDOW | CREATE_SUSPENDED)
    assert k.command_line == "cmd.exe /c \"echo hi\""
    assert k.job_limit_flags == JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    assert k.resumed is True
    assert k.last_sec_cap is not None
    assert k.last_sec_cap.CapabilityCount == 2
    # 进程创建后关闭写端与线程句柄
    assert 66 in k.closed


def test_win32_api_read_pipe_returns_capped_output() -> None:
    api, k, _a, _u, _o = _fake_api()

    class _ReadKernel(_FakeKernel32):
        def __init__(self) -> None:
            super().__init__()
            self.chunks = [b"abcd", b"efgh"]

        def ReadFile(self, handle: Any, buf: Any, size: int,
                     read_ptr: Any, overlapped: Any) -> int:
            if not self.chunks:
                read_ptr._obj.value = 0
                return 0
            chunk = self.chunks.pop(0)
            ctypes.memmove(buf, chunk, len(chunk))
            read_ptr._obj.value = len(chunk)
            return 1

    read_k = _ReadKernel()
    api2 = Win32Api(kernel32=read_k, advapi32=_FakeAdvapi32(),
                    userenv=_FakeUserenv(), ole32=_FakeOle32())
    data, limited = api2.read_pipe(1, 5)
    assert data == b"abcde" and limited is True


def test_build_child_env_includes_windows_baseline_without_secrets(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SystemRoot", "C:\\Windows")
    monkeypatch.setenv("PATHEXT", ".EXE;.CMD")
    monkeypatch.setenv("SECRET_TOKEN", "leak")
    cfg = SandboxConfig(
        mode=SandboxMode.WINDOWS,
        mounts=(MountSpec(str(tmp_path), True),),
        execution_root=str(tmp_path),
    )
    env = build_child_env(cfg)
    assert env["SystemRoot"] == "C:\\Windows"
    assert env["PATHEXT"] == ".EXE;.CMD"
    assert "SECRET_TOKEN" not in env
