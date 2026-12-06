"""Windows process and directory handles used only by the test supervisor."""
import ctypes as C
from ctypes import wintypes as W
from contextlib import contextmanager
import msvcrt
import os
import stat
import subprocess
import sys
import threading
import time

kernel = C.WinDLL("kernel32", use_last_error=True)

def api(name, result, *args):
    func = getattr(kernel, name)
    func.argtypes, func.restype = args, result
    return func

create_file = api("CreateFileW", W.HANDLE, W.LPCWSTR, W.DWORD, W.DWORD, W.LPVOID, W.DWORD, W.DWORD, W.HANDLE)
close = api("CloseHandle", W.BOOL, W.HANDLE)
create_job = api("CreateJobObjectW", W.HANDLE, W.LPVOID, W.LPCWSTR)
set_job = api("SetInformationJobObject", W.BOOL, W.HANDLE, C.c_int, W.LPVOID, W.DWORD)
assign = api("AssignProcessToJobObject", W.BOOL, W.HANDLE, W.HANDLE)
terminate = api("TerminateJobObject", W.BOOL, W.HANDLE, W.UINT)
query = api("QueryInformationJobObject", W.BOOL, W.HANDLE, C.c_int, W.LPVOID, W.DWORD, W.LPVOID)

class Limits(C.Structure):
    _fields_ = [("process_time", C.c_int64), ("job_time", C.c_int64), ("flags", W.DWORD),
                ("min_ws", C.c_size_t), ("max_ws", C.c_size_t), ("processes", W.DWORD),
                ("affinity", C.c_size_t), ("priority", W.DWORD), ("scheduling", W.DWORD)]

class ExtendedLimits(C.Structure):
    _fields_ = [("basic", Limits), ("io", C.c_uint64 * 6), ("memory", C.c_size_t * 4)]

class Accounting(C.Structure):
    _fields_ = [("times", C.c_int64 * 4), ("faults", W.DWORD), ("total", W.DWORD),
                ("active", W.DWORD), ("finished", W.DWORD)]

def distinct_local_drive():
    drive_type=api("GetDriveTypeW",W.UINT,W.LPCWSTR)
    device=api("QueryDosDeviceW",W.DWORD,W.LPCWSTR,W.LPWSTR,W.DWORD)
    volume=api("GetVolumeNameForVolumeMountPointW",W.BOOL,W.LPCWSTR,W.LPWSTR,W.DWORD)
    target=C.create_unicode_buffer(32768)
    if drive_type("D:\\") not in (2,3) or not device("D:",target,len(target)):
        return False
    if target.value.startswith("\\??\\"):
        return False  # A substituted drive may actually point back into C:.
    d_volume=C.create_unicode_buffer(128)
    c_volume=C.create_unicode_buffer(128)
    return bool(volume("D:\\",d_volume,len(d_volume)) and volume("C:\\",c_volume,len(c_volume))
                and d_volume.value.casefold()!=c_volume.value.casefold())

@contextmanager
def pin_directory(path, *, owner=False, parent_owner=False):
    # Open the directory itself and omit FILE_SHARE_DELETE while its entries are examined.
    handle = create_file(str(path), 0x80 | (0x10000 if owner else 0), 0x7 if parent_owner else 0x3,
                         None, 3, 0x02000000 | 0x00200000, None)
    if handle == C.c_void_p(-1).value:
        raise C.WinError(C.get_last_error())
    try:
        yield handle
    finally:
        close(handle)

def dispose_directory(handle):
    # FileDispositionInfo marks the already-open empty directory for deletion on handle close.
    set_info=api("SetFileInformationByHandle",W.BOOL,W.HANDLE,C.c_int,W.LPVOID,W.DWORD)
    delete=C.c_ubyte(1)
    checked(set_info(handle,4,C.byref(delete),C.sizeof(delete)))

def dispose_owned_file(path, expected):
    # Hold the opened leaf without write/delete sharing and inspect that same object.
    # FILE_FLAG_OPEN_REPARSE_POINT prevents following a substituted link.
    handle = create_file(str(path), 0x80 | 0x10000, 1, None, 3, 0x00200000, None)
    if handle == C.c_void_p(-1).value:
        raise C.WinError(C.get_last_error())
    try:
        fd = msvcrt.open_osfhandle(handle, os.O_RDONLY | os.O_BINARY)
    except BaseException:
        close(handle)
        raise
    try:
        info = os.fstat(fd)
        if (info.st_dev, info.st_ino) != (expected.st_dev, expected.st_ino) or info.st_nlink != 1 or not stat.S_ISREG(info.st_mode) or info.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT:
            raise ValueError("Test file ownership changed; no deletion performed.")
        # FileDispositionInfoEx: DELETE | IGNORE_READONLY_ATTRIBUTE. Do not chmod by name.
        flags = W.DWORD(0x01 | 0x10)
        set_info = api("SetFileInformationByHandle", W.BOOL, W.HANDLE, C.c_int, W.LPVOID, W.DWORD)
        checked(set_info(handle, 21, C.byref(flags), C.sizeof(flags)))
    finally:
        os.close(fd)  # ownership of the Windows handle transferred to the descriptor


def exited(pid):
    open_process=api("OpenProcess",W.HANDLE,W.DWORD,W.BOOL,W.DWORD)
    wait=api("WaitForSingleObject",W.DWORD,W.HANDLE,W.DWORD)
    handle=open_process(0x100000,False,pid)  # SYNCHRONIZE only
    if not handle:
        if C.get_last_error()==87:
            return True
        raise C.WinError(C.get_last_error())
    try:
        return wait(handle,0)==0
    finally:
        close(handle)

@contextmanager
def report_lock():
    make=api("CreateMutexW",W.HANDLE,W.LPVOID,W.BOOL,W.LPCWSTR)
    wait=api("WaitForSingleObject",W.DWORD,W.HANDLE,W.DWORD)
    release=api("ReleaseMutex",W.BOOL,W.HANDLE)
    mutex=make(None,False,r"Local\TeamAgent-TestLab-report-commit")
    checked(mutex)
    try:
        if wait(mutex,30000) not in (0,0x80):
            raise RuntimeError("Timed out waiting to publish test reports.")
        try:
            yield
        finally:
            checked(release(mutex))
    finally:
        close(mutex)

def checked(ok):
    if not ok:
        raise C.WinError(C.get_last_error())

class JobProcess:
    """Popen-like lifetime for one local invocation and its own children."""
    def __init__(self,argv,*,env,cwd=None,stdout=None,stderr=None):
        self.job=create_job(None,None)
        checked(self.job)
        self.proc=None
        try:
            limits=ExtendedLimits()
            limits.basic.flags=0x2000
            checked(set_job(self.job,9,C.byref(limits),C.sizeof(limits)))
            self.proc=subprocess.Popen([sys.executable,"-B",__file__,"--gate",*map(str,argv)],env=env,cwd=cwd,
                                       stdin=subprocess.PIPE,stdout=stdout,stderr=stderr)
            checked(assign(self.job,int(self.proc._handle)))
            self.proc.stdin.write(b"G")
            self.proc.stdin.close()
        except BaseException:
            self.stop()
            raise

    def poll(self):
        return self.proc.poll()

    def wait(self,timeout=None):
        return self.proc.wait(timeout)

    def stop(self):
        if not self.job:
            return
        try:
            if self.proc:
                if not self.proc.stdin.closed:
                    self.proc.stdin.close()
                checked(terminate(self.job,125))
                self.proc.wait(timeout=10)
                until=time.monotonic()+10
                while True:
                    counts=Accounting()
                    checked(query(self.job,1,C.byref(counts),C.sizeof(counts),None))
                    if counts.active==0:
                        break
                    if time.monotonic()>until:
                        raise RuntimeError("Owned job still has running processes.")
                    time.sleep(.05)
        finally:
            close(self.job)
            self.job=None

@contextmanager
def pin_marker(path):
    handle=create_file(str(path),0x80,1,None,3,0x00200000,None)
    if handle==C.c_void_p(-1).value:
        raise C.WinError(C.get_last_error())
    try:
        yield
    finally:
        close(handle)

def run_owned(argv,env,disk_check):
    job=JobProcess(argv,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT)
    tail=bytearray()
    truncated=False
    def drain():
        nonlocal truncated
        with job.proc.stdout as pipe:
            while block:=pipe.read(8192):
                tail.extend(block)
                if len(tail)>131072:
                    del tail[:-131072]
                    truncated=True
    thread=threading.Thread(target=drain,daemon=True)
    try:
        thread.start()
        while job.poll() is None:
            disk_check()
            try:
                job.wait(.4)
            except subprocess.TimeoutExpired:
                pass
        result=job.proc.returncode
    finally:
        job.stop()
        if thread.ident is not None:
            thread.join(timeout=5)
    return result,(bytes(tail) if result==0 else b""),truncated

if __name__ == "__main__":
    if sys.argv[1:2] != ["--gate"] or sys.stdin.buffer.read(1) != b"G":
        raise SystemExit(125)
    from testlab import current
    current()
    raise SystemExit(subprocess.call(sys.argv[2:], stdin=subprocess.DEVNULL))
