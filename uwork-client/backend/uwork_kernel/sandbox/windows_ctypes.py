"""Windows AppContainer Win32 常量、结构体与 argtypes 配置（§3.20.8）。

非 win32 可安全导入；真实调用只在 win32 或注入假 DLL 对象时发生。
"""

from __future__ import annotations

import ctypes
import ctypes.wintypes
import ntpath
from dataclasses import dataclass
from typing import Any

HRESULT_ALREADY_EXISTS = 0x800700B7
PROC_THREAD_ATTRIBUTE_SECURITY_CAPABILITIES = 0x00020009
EXTENDED_STARTUPINFO_PRESENT = 0x00080000
CREATE_UNICODE_ENVIRONMENT = 0x00000400
CREATE_NO_WINDOW = 0x08000000
CREATE_SUSPENDED = 0x00000004
STARTF_USESTDHANDLES = 0x00000100
HANDLE_FLAG_INHERIT = 0x00000001
WAIT_OBJECT_0 = 0x0
WAIT_TIMEOUT = 0x102
INFINITE = 0xFFFFFFFF
SE_FILE_OBJECT = 1
DACL_SECURITY_INFORMATION = 0x00000004
CONTAINER_INHERIT_ACE = 0x2
OBJECT_INHERIT_ACE = 0x1
SET_ACCESS = 2
DENY_ACCESS = 3
TRUSTEE_IS_SID = 0
TRUSTEE_IS_UNKNOWN = 0
SE_GROUP_ENABLED = 0x00000004
FILE_GENERIC_READ = 0x00120089
FILE_GENERIC_WRITE = 0x00120116
FILE_GENERIC_EXECUTE = 0x001200A0
DELETE = 0x00010000
FILE_DELETE_CHILD = 0x00000040
GENERIC_ALL = 0x10000000
ACL_FULL_ACCESS = (
    FILE_GENERIC_READ | FILE_GENERIC_WRITE | FILE_GENERIC_EXECUTE
    | DELETE | FILE_DELETE_CHILD
)
ACL_READ_EXECUTE = FILE_GENERIC_READ | FILE_GENERIC_EXECUTE
ACL_READ = FILE_GENERIC_READ
ACL_DENY_ALL = ACL_FULL_ACCESS | GENERIC_ALL
JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x00002000
JOB_OBJECT_EXTENDED_LIMIT_INFORMATION_CLASS = 9


class _SID_AND_ATTRIBUTES(ctypes.Structure):
    _fields_ = [("Sid", ctypes.c_void_p), ("Attributes", ctypes.wintypes.DWORD)]


class _TRUSTEE_W(ctypes.Structure):
    _fields_ = [
        ("pMultipleTrustee", ctypes.c_void_p),
        ("MultipleTrusteeOperation", ctypes.c_uint32),
        ("TrusteeForm", ctypes.c_uint32),
        ("TrusteeType", ctypes.c_uint32),
        ("ptstrName", ctypes.c_void_p),
    ]


class _EXPLICIT_ACCESS_W(ctypes.Structure):
    _fields_ = [
        ("grfAccessPermissions", ctypes.c_uint32),
        ("grfAccessMode", ctypes.c_uint32),
        ("grfInheritance", ctypes.c_uint32),
        ("Trustee", _TRUSTEE_W),
    ]


class _SECURITY_ATTRIBUTES(ctypes.Structure):
    _fields_ = [
        ("nLength", ctypes.wintypes.DWORD),
        ("lpSecurityDescriptor", ctypes.c_void_p),
        ("bInheritHandle", ctypes.wintypes.BOOL),
    ]


class _STARTUPINFOW(ctypes.Structure):
    _fields_ = [
        ("cb", ctypes.wintypes.DWORD),
        ("lpReserved", ctypes.c_wchar_p),
        ("lpDesktop", ctypes.c_wchar_p),
        ("lpTitle", ctypes.c_wchar_p),
        ("dwX", ctypes.wintypes.DWORD),
        ("dwY", ctypes.wintypes.DWORD),
        ("dwXSize", ctypes.wintypes.DWORD),
        ("dwYSize", ctypes.wintypes.DWORD),
        ("dwXCountChars", ctypes.wintypes.DWORD),
        ("dwYCountChars", ctypes.wintypes.DWORD),
        ("dwFillAttribute", ctypes.wintypes.DWORD),
        ("dwFlags", ctypes.wintypes.DWORD),
        ("wShowWindow", ctypes.wintypes.WORD),
        ("cbReserved2", ctypes.wintypes.WORD),
        ("lpReserved2", ctypes.c_void_p),
        ("hStdInput", ctypes.wintypes.HANDLE),
        ("hStdOutput", ctypes.wintypes.HANDLE),
        ("hStdError", ctypes.wintypes.HANDLE),
    ]


class _PROCESS_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("hProcess", ctypes.wintypes.HANDLE),
        ("hThread", ctypes.wintypes.HANDLE),
        ("dwProcessId", ctypes.wintypes.DWORD),
        ("dwThreadId", ctypes.wintypes.DWORD),
    ]


class _SECURITY_CAPABILITIES(ctypes.Structure):
    _fields_ = [
        ("AppContainerSid", ctypes.c_void_p),
        ("Capabilities", ctypes.POINTER(_SID_AND_ATTRIBUTES)),
        ("CapabilityCount", ctypes.wintypes.DWORD),
        ("Reserved", ctypes.wintypes.DWORD),
    ]


class _STARTUPINFOEXW(ctypes.Structure):
    _fields_ = [
        ("StartupInfo", _STARTUPINFOW),
        ("lpAttributeList", ctypes.c_void_p),
    ]


class _JOBOBJECT_BASIC_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("PerProcessUserTimeLimit", ctypes.c_int64),
        ("PerJobUserTimeLimit", ctypes.c_int64),
        ("LimitFlags", ctypes.wintypes.DWORD),
        ("MinimumWorkingSetSize", ctypes.c_size_t),
        ("MaximumWorkingSetSize", ctypes.c_size_t),
        ("ActiveProcessLimit", ctypes.wintypes.DWORD),
        ("Affinity", ctypes.c_size_t),
        ("PriorityClass", ctypes.wintypes.DWORD),
        ("SchedulingClass", ctypes.wintypes.DWORD),
    ]


class _IO_COUNTERS(ctypes.Structure):
    _fields_ = [
        ("ReadOperationCount", ctypes.c_uint64),
        ("WriteOperationCount", ctypes.c_uint64),
        ("OtherOperationCount", ctypes.c_uint64),
        ("ReadTransferCount", ctypes.c_uint64),
        ("WriteTransferCount", ctypes.c_uint64),
        ("OtherTransferCount", ctypes.c_uint64),
    ]


class _JOBOBJECT_EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
    _fields_ = [
        ("BasicLimitInformation", _JOBOBJECT_BASIC_LIMIT_INFORMATION),
        ("IoInfo", _IO_COUNTERS),
        ("ProcessMemoryLimit", ctypes.c_size_t),
        ("JobMemoryLimit", ctypes.c_size_t),
        ("PeakProcessMemoryUsed", ctypes.c_size_t),
        ("PeakJobMemoryUsed", ctypes.c_size_t),
    ]


@dataclass(frozen=True)
class ChildProcess:
    pid: int
    process_handle: Any
    job_handle: Any
    stdout_handle: Any
    stderr_handle: Any


def is_volume_root(path: str) -> bool:
    drive, tail = ntpath.splitdrive(_os_normpath(path))
    return bool(drive) and tail in ("", "\\", "/")


def _os_normpath(path: str) -> str:
    return ntpath.normpath(path)


def build_explicit_access(
    psid_value: int, access_mask: int, access_mode: int, inherit: bool
) -> _EXPLICIT_ACCESS_W:
    entry = _EXPLICIT_ACCESS_W()
    entry.grfAccessPermissions = access_mask
    entry.grfAccessMode = access_mode
    entry.grfInheritance = (
        CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE if inherit else 0)
    entry.Trustee.pMultipleTrustee = None
    entry.Trustee.MultipleTrusteeOperation = 0
    entry.Trustee.TrusteeForm = TRUSTEE_IS_SID
    entry.Trustee.TrusteeType = TRUSTEE_IS_UNKNOWN
    entry.Trustee.ptstrName = ctypes.c_void_p(psid_value)
    return entry



def configure_win32_argtypes(kernel32: Any, advapi32: Any, userenv: Any, ole32: Any) -> None:
    """设置真实 Win32 DLL 函数的 argtypes/restype（64 位句柄/指针必需）。"""
    k, a, u, o = kernel32, advapi32, userenv, ole32

    def setfn(dll: Any, name: str, args: list[Any], ret: Any) -> None:
        fn = getattr(dll, name)
        fn.argtypes = args
        fn.restype = ret

    w = ctypes.wintypes
    setfn(k, "LocalFree", [ctypes.c_void_p], ctypes.c_void_p)
    setfn(k, "CloseHandle", [w.HANDLE], w.BOOL)
    setfn(k, "WaitForSingleObject", [w.HANDLE, w.DWORD], w.DWORD)
    setfn(k, "GetExitCodeProcess", [w.HANDLE, ctypes.POINTER(w.DWORD)], w.BOOL)
    setfn(k, "TerminateProcess", [w.HANDLE, w.UINT], w.BOOL)
    setfn(k, "ResumeThread", [w.HANDLE], w.DWORD)
    setfn(k, "CreatePipe", [ctypes.POINTER(w.HANDLE), ctypes.POINTER(w.HANDLE),
                            ctypes.c_void_p, w.DWORD], w.BOOL)
    setfn(k, "SetHandleInformation", [w.HANDLE, w.DWORD, w.DWORD], w.BOOL)
    setfn(k, "CreateJobObjectW", [ctypes.c_void_p, w.LPCWSTR], w.HANDLE)
    setfn(k, "SetInformationJobObject", [w.HANDLE, ctypes.c_int,
                                         ctypes.c_void_p, w.DWORD], w.BOOL)
    setfn(k, "AssignProcessToJobObject", [w.HANDLE, w.HANDLE], w.BOOL)
    setfn(k, "TerminateJobObject", [w.HANDLE, w.UINT], w.BOOL)
    setfn(k, "ReadFile", [w.HANDLE, ctypes.c_void_p, w.DWORD,
                          ctypes.POINTER(w.DWORD), ctypes.c_void_p], w.BOOL)
    setfn(k, "CreateProcessW", [
        w.LPCWSTR, w.LPWSTR, ctypes.c_void_p, ctypes.c_void_p, w.BOOL, w.DWORD,
        ctypes.c_void_p, w.LPCWSTR, ctypes.c_void_p, ctypes.c_void_p], w.BOOL)
    setfn(k, "InitializeProcThreadAttributeList", [
        ctypes.c_void_p, w.DWORD, w.DWORD, ctypes.POINTER(ctypes.c_size_t)], w.BOOL)
    setfn(k, "UpdateProcThreadAttribute", [
        ctypes.c_void_p, w.DWORD, ctypes.c_size_t, ctypes.c_void_p,
        ctypes.c_size_t, ctypes.c_void_p, ctypes.c_void_p], w.BOOL)
    setfn(k, "DeleteProcThreadAttributeList", [ctypes.c_void_p], None)
    setfn(a, "ConvertStringSidToSidW", [w.LPCWSTR, ctypes.POINTER(ctypes.c_void_p)],
          w.BOOL)
    setfn(a, "ConvertSidToStringSidW", [ctypes.c_void_p,
                                        ctypes.POINTER(w.LPWSTR)], w.BOOL)
    setfn(a, "GetNamedSecurityInfoW", [
        w.LPCWSTR, w.DWORD, w.DWORD, ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p),
        ctypes.POINTER(ctypes.c_void_p), ctypes.POINTER(ctypes.c_void_p)], w.DWORD)
    setfn(a, "SetNamedSecurityInfoW", [
        w.LPWSTR, w.DWORD, w.DWORD, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.c_void_p, ctypes.c_void_p], w.DWORD)
    setfn(a, "SetEntriesInAclW", [
        w.ULONG, ctypes.c_void_p, ctypes.c_void_p,
        ctypes.POINTER(ctypes.c_void_p)], w.DWORD)
    setfn(u, "CreateAppContainerProfile", [
        w.LPCWSTR, w.LPCWSTR, w.LPCWSTR, ctypes.c_void_p, w.DWORD,
        ctypes.POINTER(ctypes.c_void_p)], ctypes.c_long)
    setfn(u, "DeriveAppContainerSidFromAppContainerName", [
        w.LPCWSTR, ctypes.POINTER(ctypes.c_void_p)], ctypes.c_long)
    setfn(o, "CoTaskMemFree", [ctypes.c_void_p], None)


