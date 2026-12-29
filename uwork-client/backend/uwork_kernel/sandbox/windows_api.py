"""Windows AppContainer Win32 API 封装（ctypes；§3.20.8）。

基于 windows_ctypes 的常量/结构体，封装 profile/SID、ACL、SECURITY_CAPABILITIES
进程创建、管道读取、Job Object 回收。测试可注入假 DLL 对象。
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes
import subprocess
from collections.abc import Mapping, Sequence
from typing import Any

from uwork_kernel.sandbox.windows_ctypes import (
    _JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    _PROCESS_INFORMATION,
    _SECURITY_ATTRIBUTES,
    _SECURITY_CAPABILITIES,
    _SID_AND_ATTRIBUTES,
    _STARTUPINFOEXW,
    CREATE_NO_WINDOW,
    CREATE_SUSPENDED,
    CREATE_UNICODE_ENVIRONMENT,
    DACL_SECURITY_INFORMATION,
    EXTENDED_STARTUPINFO_PRESENT,
    HANDLE_FLAG_INHERIT,
    HRESULT_ALREADY_EXISTS,
    JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
    SE_FILE_OBJECT,
    SE_GROUP_ENABLED,
    STARTF_USESTDHANDLES,
    WAIT_OBJECT_0,
    WAIT_TIMEOUT,
    ChildProcess,
    build_explicit_access,
    configure_win32_argtypes,
    is_volume_root,
)

_READ_CHUNK_BYTES = 8192


class Win32Api:
    """Win32 DLL 调用封装；测试可注入假 DLL 对象避免真实调用。"""

    def __init__(
        self,
        *,
        kernel32: Any = None,
        advapi32: Any = None,
        userenv: Any = None,
        ole32: Any = None,
    ) -> None:
        self._injected = any(
            dll is not None for dll in (kernel32, advapi32, userenv, ole32))
        if not self._injected:
            win_dll = getattr(ctypes, "WinDLL", None)
            if win_dll is None:
                raise OSError("Win32 DLL 不可用（非 Windows 平台）")
            kernel32 = win_dll("kernel32.dll", use_last_error=True)
            advapi32 = win_dll("advapi32.dll", use_last_error=True)
            userenv = win_dll("userenv.dll", use_last_error=True)
            ole32 = win_dll("ole32.dll", use_last_error=True)
        self.kernel32 = kernel32
        self.advapi32 = advapi32
        self.userenv = userenv
        self.ole32 = ole32
        if not self._injected:
            try:
                configure_win32_argtypes(kernel32, advapi32, userenv, ole32)
            except Exception as exc:
                raise OSError("Win32 AppContainer API 不可用") from exc

    def _last_error(self) -> int:
        getter = getattr(ctypes, "get_last_error", None)
        return int(getter()) if callable(getter) else 0

    def has_required_apis(self) -> bool:
        required = (
            (self.kernel32, ("CreateProcessW", "InitializeProcThreadAttributeList",
                             "UpdateProcThreadAttribute", "CreateJobObjectW")),
            (self.advapi32, ("ConvertStringSidToSidW", "SetEntriesInAclW",
                             "GetNamedSecurityInfoW", "SetNamedSecurityInfoW")),
            (self.userenv, ("CreateAppContainerProfile",
                            "DeriveAppContainerSidFromAppContainerName")),
        )
        return all(hasattr(dll, name) for dll, names in required for name in names)

    def sid_to_string(self, psid_value: int) -> str:
        ptr = ctypes.c_wchar_p()
        if not self.advapi32.ConvertSidToStringSidW(
                ctypes.c_void_p(psid_value), ctypes.byref(ptr)):
            raise OSError(f"ConvertSidToStringSidW failed: error={self._last_error()}")
        try:
            if ptr.value is None:
                raise OSError("ConvertSidToStringSidW returned NULL")
            return str(ptr.value)
        finally:
            self.kernel32.LocalFree(ptr)

    def string_to_sid(self, sid: str) -> int:
        psid = ctypes.c_void_p()
        if not self.advapi32.ConvertStringSidToSidW(
                ctypes.c_wchar_p(sid), ctypes.byref(psid)):
            raise OSError(f"ConvertStringSidToSidW failed: error={self._last_error()}")
        return int(psid.value or 0)

    def free_sid(self, psid_value: int) -> None:
        if psid_value:
            self.kernel32.LocalFree(ctypes.c_void_p(psid_value))

    def _derive_sid(self, container_name: str) -> str | None:
        psid = ctypes.c_void_p()
        hr = self.userenv.DeriveAppContainerSidFromAppContainerName(
            ctypes.c_wchar_p(container_name), ctypes.byref(psid))
        if int(hr) & 0xFFFFFFFF != 0:
            return None
        try:
            return self.sid_to_string(int(psid.value or 0))
        finally:
            if psid.value:
                self.ole32.CoTaskMemFree(psid)

    def create_appcontainer_profile(
        self, container_name: str, display_name: str, description: str
    ) -> str:
        psid = ctypes.c_void_p()
        hr = self.userenv.CreateAppContainerProfile(
            ctypes.c_wchar_p(container_name), ctypes.c_wchar_p(display_name),
            ctypes.c_wchar_p(description), None, ctypes.c_uint32(0),
            ctypes.byref(psid))
        code = int(hr) & 0xFFFFFFFF
        if code == HRESULT_ALREADY_EXISTS:
            existing = self._derive_sid(container_name)
            if existing is None:
                raise OSError("AppContainer profile exists but SID unavailable")
            return existing
        if code != 0:
            raise OSError(f"CreateAppContainerProfile failed: HRESULT=0x{code:08x}")
        try:
            return self.sid_to_string(int(psid.value or 0))
        finally:
            if psid.value:
                self.ole32.CoTaskMemFree(psid)

    def set_path_ace(
        self, path: str, psid_value: int, access_mask: int,
        access_mode: int, *, inherit: bool = True,
    ) -> bool:
        if is_volume_root(path):
            return False
        p_sd = ctypes.c_void_p()
        p_dacl = ctypes.c_void_p()
        rc = self.advapi32.GetNamedSecurityInfoW(
            ctypes.c_wchar_p(path), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            None, None, ctypes.byref(p_dacl), None, ctypes.byref(p_sd))
        if int(rc) != 0 or not p_dacl.value:
            if p_sd.value:
                self.kernel32.LocalFree(p_sd)
            return False
        entry = build_explicit_access(psid_value, access_mask, access_mode, inherit)
        new_dacl = ctypes.c_void_p()
        rc2 = self.advapi32.SetEntriesInAclW(
            1, ctypes.byref(entry), p_dacl, ctypes.byref(new_dacl))
        if int(rc2) != 0 or not new_dacl.value:
            self.kernel32.LocalFree(p_sd)
            return False
        rc3 = self.advapi32.SetNamedSecurityInfoW(
            ctypes.c_wchar_p(path), SE_FILE_OBJECT, DACL_SECURITY_INFORMATION,
            None, None, new_dacl, None)
        self.kernel32.LocalFree(new_dacl)
        self.kernel32.LocalFree(p_sd)
        return int(rc3) == 0

    def _create_pipe(self) -> tuple[Any, Any]:
        sa = _SECURITY_ATTRIBUTES(
            nLength=ctypes.sizeof(_SECURITY_ATTRIBUTES),
            lpSecurityDescriptor=None, bInheritHandle=True)
        read_h = ctypes.wintypes.HANDLE()
        write_h = ctypes.wintypes.HANDLE()
        if not self.kernel32.CreatePipe(
                ctypes.byref(read_h), ctypes.byref(write_h), ctypes.byref(sa), 0):
            raise OSError(f"CreatePipe failed: error={self._last_error()}")
        self.kernel32.SetHandleInformation(read_h, HANDLE_FLAG_INHERIT, 0)
        return read_h.value, write_h.value

    def _build_security_capabilities(
        self, container_sid: str, capability_sids: Sequence[str]
    ) -> tuple[int, list[int], _SECURITY_CAPABILITIES, Any, Any]:
        app_psid = self.string_to_sid(container_sid)
        cap_psids: list[int] = []
        entries: list[_SID_AND_ATTRIBUTES] = []
        try:
            for cap_sid in capability_sids:
                cap_psid = self.string_to_sid(cap_sid)
                cap_psids.append(cap_psid)
                entries.append(_SID_AND_ATTRIBUTES(
                    Sid=ctypes.c_void_p(cap_psid), Attributes=SE_GROUP_ENABLED))
            sec_cap = _SECURITY_CAPABILITIES()
            sec_cap.AppContainerSid = ctypes.c_void_p(app_psid)
            sec_cap.CapabilityCount = len(entries)
            sec_cap.Reserved = 0
            cap_array = (_SID_AND_ATTRIBUTES * len(entries))(*entries) if entries else None
            sec_cap.Capabilities = (
                ctypes.cast(cap_array, ctypes.POINTER(_SID_AND_ATTRIBUTES))
                if cap_array is not None else None)
            size = ctypes.c_size_t(0)
            self.kernel32.InitializeProcThreadAttributeList(
                None, 1, 0, ctypes.byref(size))
            attr_buf = (ctypes.c_byte * size.value)()
            attr_list = ctypes.cast(attr_buf, ctypes.c_void_p)
            if not self.kernel32.InitializeProcThreadAttributeList(
                    attr_list, 1, 0, ctypes.byref(size)):
                raise OSError(
                    f"InitializeProcThreadAttributeList failed: error={self._last_error()}")
            if not self.kernel32.UpdateProcThreadAttribute(
                    attr_list, 0, PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES,
                    ctypes.byref(sec_cap), ctypes.sizeof(sec_cap), None, None):
                self.kernel32.DeleteProcThreadAttributeList(attr_list)
                raise OSError(
                    f"UpdateProcThreadAttribute failed: error={self._last_error()}")
        except Exception:
            self.free_sid(app_psid)
            for psid in cap_psids:
                self.free_sid(psid)
            raise
        return app_psid, cap_psids, sec_cap, attr_list, (attr_buf, cap_array)

    def create_process(
        self, command: Sequence[str], *, cwd: str, env: Mapping[str, str],
        container_sid: str, capability_sids: Sequence[str],
    ) -> ChildProcess:
        k = self.kernel32
        stdout_read, stdout_write = self._create_pipe()
        stderr_read, stderr_write = self._create_pipe()
        app_psid = 0
        cap_psids: list[int] = []
        attr_list = None
        try:
            app_psid, cap_psids, sec_cap, attr_list, _keep = (
                self._build_security_capabilities(container_sid, capability_sids))
            si_ex = _STARTUPINFOEXW()
            si_ex.StartupInfo.cb = ctypes.sizeof(si_ex)
            si_ex.StartupInfo.dwFlags = STARTF_USESTDHANDLES
            si_ex.StartupInfo.hStdInput = None
            si_ex.StartupInfo.hStdOutput = stdout_write
            si_ex.StartupInfo.hStdError = stderr_write
            si_ex.lpAttributeList = attr_list
            env_block = None
            if env:
                env_str = "\x00".join(
                    f"{key}={value}" for key, value in sorted(
                        env.items(), key=lambda item: item[0].upper())
                ) + "\x00\x00"
                env_block = ctypes.create_unicode_buffer(env_str)
            command_line = ctypes.create_unicode_buffer(
                subprocess.list2cmdline(list(command)))
            pi = _PROCESS_INFORMATION()
            flags = (EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT
                     | CREATE_NO_WINDOW | CREATE_SUSPENDED)
            created = k.CreateProcessW(
                None, command_line, None, None, True, flags,
                ctypes.cast(env_block, ctypes.c_void_p) if env_block is not None else None,
                ctypes.c_wchar_p(cwd), ctypes.byref(si_ex), ctypes.byref(pi))
            if attr_list is not None:
                k.DeleteProcThreadAttributeList(attr_list)
                attr_list = None
            if not created:
                error = self._last_error()
                k.CloseHandle(stdout_read)
                k.CloseHandle(stderr_read)
                raise OSError(f"CreateProcessW failed: error={error}")
            k.CloseHandle(stdout_write)
            k.CloseHandle(stderr_write)
            stdout_write = 0
            stderr_write = 0
            job = k.CreateJobObjectW(None, None)
            if not job:
                k.TerminateProcess(pi.hProcess, 1)
                k.CloseHandle(pi.hThread)
                k.CloseHandle(pi.hProcess)
                k.CloseHandle(stdout_read)
                k.CloseHandle(stderr_read)
                raise OSError("CreateJobObjectW failed")
            info = _JOBOBJECT_EXTENDED_LIMIT_INFORMATION()
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
            if not k.SetInformationJobObject(
                    job, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS,
                    ctypes.byref(info), ctypes.sizeof(info)):
                error = self._last_error()
                k.TerminateProcess(pi.hProcess, 1)
                k.CloseHandle(job)
                k.CloseHandle(pi.hThread)
                k.CloseHandle(pi.hProcess)
                k.CloseHandle(stdout_read)
                k.CloseHandle(stderr_read)
                raise OSError(f"SetInformationJobObject failed: error={error}")
            if not k.AssignProcessToJobObject(job, pi.hProcess):
                error = self._last_error()
                k.TerminateProcess(pi.hProcess, 1)
                k.CloseHandle(job)
                k.CloseHandle(pi.hThread)
                k.CloseHandle(pi.hProcess)
                k.CloseHandle(stdout_read)
                k.CloseHandle(stderr_read)
                raise OSError(f"AssignProcessToJobObject failed: error={error}")
            if k.ResumeThread(pi.hThread) == 0xFFFFFFFF:
                error = self._last_error()
                k.TerminateJobObject(job, 1)
                k.CloseHandle(job)
                k.CloseHandle(pi.hThread)
                k.CloseHandle(pi.hProcess)
                k.CloseHandle(stdout_read)
                k.CloseHandle(stderr_read)
                raise OSError(f"ResumeThread failed: error={error}")
            k.CloseHandle(pi.hThread)
            return ChildProcess(
                pid=int(pi.dwProcessId), process_handle=pi.hProcess,
                job_handle=job, stdout_handle=stdout_read, stderr_handle=stderr_read)
        except Exception:
            if attr_list is not None:
                k.DeleteProcThreadAttributeList(attr_list)
            for write_h in (stdout_write, stderr_write):
                if write_h:
                    k.CloseHandle(write_h)
            raise
        finally:
            self.free_sid(app_psid)
            for psid in cap_psids:
                self.free_sid(psid)

    def read_pipe(self, handle: Any, limit: int) -> tuple[bytes, bool]:
        chunks: list[bytes] = []
        total = 0
        buf = (ctypes.c_ubyte * _READ_CHUNK_BYTES)()
        read = ctypes.wintypes.DWORD(0)
        while True:
            ok = self.kernel32.ReadFile(
                handle, buf, _READ_CHUNK_BYTES, ctypes.byref(read), None)
            count = int(read.value) if ok else 0
            if count:
                chunk = bytes(buf[:count])
                remaining = limit - total
                if count > remaining:
                    chunks.append(chunk[:remaining])
                    return b"".join(chunks), True
                chunks.append(chunk)
                total += count
            if not ok or count == 0:
                return b"".join(chunks), False

    def wait_process(self, handle: Any, timeout_ms: int) -> bool:
        result = self.kernel32.WaitForSingleObject(handle, timeout_ms)
        if result == WAIT_OBJECT_0:
            return True
        if result == WAIT_TIMEOUT:
            return False
        raise OSError(f"WaitForSingleObject failed: error={self._last_error()}")

    def get_exit_code(self, handle: Any) -> int:
        code = ctypes.wintypes.DWORD(0)
        if not self.kernel32.GetExitCodeProcess(handle, ctypes.byref(code)):
            raise OSError(f"GetExitCodeProcess failed: error={self._last_error()}")
        return int(code.value)

    def terminate_job(self, job_handle: Any) -> None:
        if job_handle:
            self.kernel32.TerminateJobObject(job_handle, 1)

    def close_handle(self, handle: Any) -> None:
        if handle:
            self.kernel32.CloseHandle(handle)
