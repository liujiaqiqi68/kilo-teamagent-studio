"""Select the single synthetic CSV in an owned Windows file dialog, if VS Code used one."""
from pathlib import Path
import ctypes as c
from ctypes import wintypes as w
import os, sys, time
import testlab

box=testlab.inside_run(Path(sys.argv[1]))
file=testlab.inside_run(box/"示例 项目"/"upgraded.csv")
if not file.is_file():raise SystemExit(2)
owner=int((box/"controlled.pid").read_text("ascii"))
u=c.WinDLL("user32",use_last_error=True)
H=c.c_void_p
def bind(name, ret, *args):
    f=getattr(u,name);f.restype=ret;f.argtypes=list(args);return f
pidof=bind("GetWindowThreadProcessId",w.DWORD,H,c.POINTER(w.DWORD))
gw=bind("GetWindow",H,H,c.c_uint)
gdi=bind("GetDlgItem",H,H,c.c_int)
classof=bind("GetClassNameW",c.c_int,H,w.LPWSTR,c.c_int)
textof=bind("GetWindowTextW",c.c_int,H,w.LPWSTR,c.c_int)
send=bind("SendMessageW",c.c_ssize_t,H,c.c_uint,c.c_size_t,c.c_void_p)
post=bind("PostMessageW",w.BOOL,H,c.c_uint,c.c_size_t,c.c_ssize_t)
visible=bind("IsWindowVisible",w.BOOL,H)
cb=c.WINFUNCTYPE(w.BOOL,H,c.c_ssize_t)
enum=bind("EnumWindows",w.BOOL,cb,c.c_ssize_t)
children=bind("EnumChildWindows",w.BOOL,H,cb,c.c_ssize_t)
def pid(h):
    a=w.DWORD();pidof(h,c.byref(a));return a.value
def cls(h):
    a=c.create_unicode_buffer(128);classof(h,a,len(a));return a.value
def title(h):
    a=c.create_unicode_buffer(128);textof(h,a,len(a));return a.value
def find(now):
    windows=[]
    enum(cb(lambda h,p:windows.append(h) is None),0)
    for h in windows:
        if not visible(h) or cls(h)!="#32770":continue
        if pid(h)!=owner and (not gw(h,4) or pid(gw(h,4))!=owner):continue
        if not any(k in title(h) for k in ("登记","选择文件","打开","Open","Select")):continue
        container=gdi(h,1148) or gdi(h,1152);edits=[]
        if container and cls(container)=="Edit":edits.append(container)
        if container:children(container,cb(lambda child,p:edits.append(child) is None if cls(child)=="Edit" else True),0)
        if not edits or not gdi(h,1):continue
        s=c.create_unicode_buffer(str(file))
        if send(edits[0],0xC,0,c.cast(s,H)) and post(gdi(h,1),0xF5,0,0):return True
    return False
end=time.monotonic()+10
while time.monotonic()<end:
    if find(time.monotonic()):print("native-owner-file-picker");raise SystemExit(0)
    time.sleep(.12)
raise SystemExit(2)
