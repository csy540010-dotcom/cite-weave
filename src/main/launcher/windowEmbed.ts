/**
 * 桌面软件窗口映射（右侧边栏内 / 远程操控，试验性，仅 Windows）：
 * - 通过常驻 PowerShell + Win32 帮助进程（EnumWindows / SetWindowLongPtr / SetWindowPos 等）
 *   找到已启动程序的窗口，将其改为归属 CiteWeave 主窗口的无边框顶层浮窗，
 *   并锚定在右侧边栏舞台区域上方（Electron/Chromium 的 DirectComposition 合成层会盖住
 *   WS_CHILD 子窗口，因此不使用 SetParent 子窗口嵌入）；
 * - 以“程序会话”为单位跟踪该程序（同一 .exe）的所有窗口与归属它的弹窗：
 *   登录界面切换到主窗口（新窗口）时自动改为映射主窗口；之后弹出的新窗口/对话框
 *   自动映射并叠放在舞台内；原来的主窗口关闭或隐藏到托盘后自动退出侧栏映射；
 * - 支持随主窗口移动/缩放同步位置、主窗口最小化/恢复时同步显隐、打开弹窗时隐藏；
 * - 「返回独立窗口」清除归属关系并恢复所有受管窗口的原样式、尺寸与位置；
 * - 只允许映射用户已添加到启动器的程序；非 .exe 类快捷方式回退为系统方式打开；
 * - 映射失败不会关闭程序窗口，会给出原因并回退到外部窗口使用。
 */
import { app, BrowserWindow, ipcMain, screen, shell } from 'electron'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import type {
  LauncherApp,
  LauncherEmbedRect,
  LauncherEmbedResult,
  LauncherEmbedState
} from '../../shared/launcherTypes'
import { OFFICIAL_PLUGIN_IDS } from '../../shared/pluginTypes'
import { isOfficialPluginEnabled } from '../plugins/pluginManager'
import { getSelectedLauncherApp, launchLauncherApp } from './desktopLauncher'

/** 常驻窗口映射辅助脚本（纯 ASCII，避免 PowerShell 5.1 脚本编码问题）。 */
const HELPER_SOURCE = `$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class CiteWeaveEmbed {
  public delegate bool EnumWindowsProc(IntPtr hWnd, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc cb, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool IsZoomed(IntPtr hWnd);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hWnd, StringBuilder sb, int max);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hWnd, uint cmd);
  [DllImport("user32.dll", EntryPoint="GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hWnd, int index);
  [DllImport("user32.dll", EntryPoint="SetWindowLongPtrW")] static extern IntPtr SetWindowLongPtr(IntPtr hWnd, int index, IntPtr value);
  [DllImport("user32.dll", SetLastError=true)] static extern bool SetWindowPos(IntPtr hWnd, IntPtr after, int x, int y, int cx, int cy, uint flags);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr value);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hWnd, uint flags);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)] static extern bool QueryFullProcessImageName(IntPtr h, uint flags, StringBuilder name, ref uint size);

  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }

  class Original {
    public long Style; public long ExStyle; public int Left, Top, Right, Bottom;
    public long Host; public long OrigOwner; public bool KeepOwner; public bool Maximized;
    public int Seq;
    public int HiddenSinceTick;
    public int LastFixTick; public int FixLeft, FixTop, FixW, FixH;
  }

  class SessionState {
    public long Host; public string Exe = "";
    public int X, Y, W, H;
    public bool Shown;
    public long Primary;
    public int EmptySinceTick;
    public int LastScanTick;
    public long Seq;
  }

  class PidCacheEntry { public string Path = ""; public int Tick; }

  static Dictionary<long, Original> saved = new Dictionary<long, Original>();
  static SessionState session = null;
  static HashSet<long> ignored = new HashSet<long>();
  static Dictionary<long, int> ownerFail = new Dictionary<long, int>();
  static Dictionary<uint, PidCacheEntry> pidCache = new Dictionary<uint, PidCacheEntry>();

  public static void InitDpi() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch {}
    try { SetProcessDPIAware(); } catch {}
  }

  static string GetImage(uint pid) {
    IntPtr h = OpenProcess(0x1000, false, pid);
    if (h == IntPtr.Zero) return "";
    try {
      StringBuilder sb = new StringBuilder(1024);
      uint size = 1024;
      if (QueryFullProcessImageName(h, 0, sb, ref size)) return sb.ToString();
      return "";
    } finally { CloseHandle(h); }
  }

  static string GetImageCached(uint pid) {
    int now = Environment.TickCount;
    PidCacheEntry entry;
    if (pidCache.TryGetValue(pid, out entry)) {
      int life = entry.Path.Length == 0 ? 600 : 3000;
      if (unchecked(now - entry.Tick) < life) return entry.Path;
    }
    string img = GetImage(pid);
    if (pidCache.Count > 128) pidCache.Clear();
    PidCacheEntry fresh = new PidCacheEntry();
    fresh.Path = img; fresh.Tick = now;
    pidCache[pid] = fresh;
    return img;
  }

  static string WindowTitle(IntPtr h) {
    StringBuilder sb = new StringBuilder(512);
    GetWindowText(h, sb, 512);
    return sb.ToString();
  }

  static string ClassName(IntPtr h) {
    StringBuilder sb = new StringBuilder(256);
    GetClassName(h, sb, 256);
    return sb.ToString();
  }

  static bool ExcludedClass(string cn) {
    if (cn == "Progman" || cn == "WorkerW" || cn == "Shell_TrayWnd" || cn == "Shell_SecondaryTrayWnd") return true;
    if (cn == "IME" || cn == "MSCTFIME UI" || cn == "SysShadow" || cn == "#32768") return true;
    if (cn == "ToolTip" || cn == "tooltips_class32" || cn == "WxTrayIconMessageWindow") return true;
    if (cn == "GDI+ Hook Window Class") return true;
    return false;
  }

  static bool IsCloaked(IntPtr h) {
    int cloaked = 0;
    try {
      int hr = DwmGetWindowAttribute(h, 14, out cloaked, 4);
      if (hr != 0) return false;
    } catch { return false; }
    return cloaked != 0;
  }

  public static string Find(string exePath) {
    string target = System.IO.Path.GetFullPath(exePath).ToLowerInvariant();
    string targetName = System.IO.Path.GetFileName(target);
    IntPtr best = IntPtr.Zero; long bestArea = 0;
    IntPtr bestAny = IntPtr.Zero; long bestAnyArea = 0;
    EnumWindows((h, l) => {
      if (!IsWindowVisible(h)) return true;
      if (GetWindow(h, 4) != IntPtr.Zero) return true;
      if (IsCloaked(h)) return true;
      uint pid; GetWindowThreadProcessId(h, out pid);
      if (pid == 0) return true;
      string img = GetImageCached(pid).ToLowerInvariant();
      if (img.Length == 0) return true;
      bool match = img == target || System.IO.Path.GetFileName(img) == targetName;
      if (!match) return true;
      RECT r; GetWindowRect(h, out r);
      long w = (long)r.Right - r.Left, hgt = (long)r.Bottom - r.Top;
      if (w < 150 || hgt < 100) return true;
      string cn = ClassName(h);
      if (ExcludedClass(cn)) return true;
      string title = WindowTitle(h);
      long area = w * hgt;
      if (title.Length > 0 && area > bestArea) { bestArea = area; best = h; }
      if (area > bestAnyArea) { bestAnyArea = area; bestAny = h; }
      return true;
    }, IntPtr.Zero);
    if (best == IntPtr.Zero) best = bestAny;
    if (best == IntPtr.Zero) return "NONE";
    return best.ToInt64().ToString() + "\\t" + Convert.ToBase64String(Encoding.UTF8.GetBytes(WindowTitle(best)));
  }

  static void TryShow(IntPtr hwnd) {
    try { ShowWindow(hwnd, 5); } catch {}
  }

  static long ExpectedOwner(Original o) {
    if (o.KeepOwner && IsWindow(new IntPtr(o.OrigOwner))) return o.OrigOwner;
    return o.Host;
  }

  static bool TargetRect(long hv, Original o, out int tx, out int ty, out int tw, out int th) {
    tx = 0; ty = 0; tw = 0; th = 0;
    if (session == null) return false;
    if (session.W < 2 || session.H < 2) return false;
    bool page = System.IO.Path.GetFileName(session.Exe) == "weixin.exe"
      && o.Right - o.Left >= 420 && o.Bottom - o.Top >= 300 && (o.ExStyle & 0x80L) == 0
      && ClassName(new IntPtr(hv)) != "#32770";
    if (page || hv == session.Primary || session.Primary == 0) {
      tx = session.X; ty = session.Y; tw = session.W; th = session.H;
      return true;
    }
    int ow = o.Right - o.Left, oh = o.Bottom - o.Top;
    if (ow < 120) ow = 120;
    if (oh < 80) oh = 80;
    tw = Math.Min(ow, session.W);
    th = Math.Min(oh, session.H);
    if (tw < 1) tw = 1;
    if (th < 1) th = 1;
    tx = session.X + (session.W - tw) / 2;
    ty = session.Y + (session.H - th) / 2;
    return true;
  }

  // Map a new window belonging to the current app session.
  static bool MapWindow(long hv) {
    if (session == null) return false;
    if (saved.ContainsKey(hv)) return true;
    IntPtr hwnd = new IntPtr(hv);
    if (!IsWindow(hwnd)) return false;
    int now = Environment.TickCount;
    int failUntil;
    if (ownerFail.TryGetValue(hv, out failUntil) && unchecked(failUntil - now) > 0) return false;
    if (IsIconic(hwnd)) ShowWindow(hwnd, 9);
    RECT r; GetWindowRect(hwnd, out r);
    Original o = new Original();
    o.Style = GetWindowLongPtr(hwnd, -16).ToInt64();
    o.ExStyle = GetWindowLongPtr(hwnd, -20).ToInt64();
    o.Left = r.Left; o.Top = r.Top; o.Right = r.Right; o.Bottom = r.Bottom;
    o.Host = session.Host;
    o.Maximized = IsZoomed(hwnd);
    o.OrigOwner = GetWindow(hwnd, 4).ToInt64();
    o.KeepOwner = o.OrigOwner != 0 && o.OrigOwner != o.Host && saved.ContainsKey(o.OrigOwner);
    long expectedOwner = o.KeepOwner ? o.OrigOwner : o.Host;
    long oldOwner = o.OrigOwner;
    session.Seq += 1;
    o.Seq = (int)session.Seq;
    ShowWindow(hwnd, 0);
    long style = o.Style & 0xFFFFFFFFL;
    style &= ~(0x00CF0000L | 0x80000000L | 0x01000000L | 0x20000000L);
    style |= 0x80000000L | 0x10000000L; // WS_POPUP | WS_VISIBLE
    long ex = o.ExStyle & ~(0x00040000L | 0x00000100L | 0x00000200L); // drop APPWINDOW / 3D edges
    ex |= 0x00000080L; // WS_EX_TOOLWINDOW
    SetWindowLongPtr(hwnd, -16, new IntPtr(style));
    SetWindowLongPtr(hwnd, -20, new IntPtr(ex));
    if (oldOwner != expectedOwner) {
      SetWindowLongPtr(hwnd, -8, new IntPtr(expectedOwner));
      int tries = 0;
      while (tries < 3 && GetWindow(hwnd, 4).ToInt64() != expectedOwner) {
        tries++;
        SetWindowLongPtr(hwnd, -8, new IntPtr(expectedOwner));
      }
      if (GetWindow(hwnd, 4).ToInt64() != expectedOwner) {
        // rollback and keep the window independent
        SetWindowLongPtr(hwnd, -8, new IntPtr(oldOwner));
        SetWindowLongPtr(hwnd, -16, new IntPtr(o.Style));
        SetWindowLongPtr(hwnd, -20, new IntPtr(o.ExStyle));
        int rw = o.Right - o.Left, rh = o.Bottom - o.Top;
        if (rw < 120) rw = 120;
        if (rh < 80) rh = 80;
        SetWindowPos(hwnd, IntPtr.Zero, o.Left, o.Top, rw, rh, 0x0004 | 0x0020 | 0x0040);
        TryShow(hwnd);
        ownerFail[hv] = unchecked(now + 2000);
        if (ownerFail.Count > 64) ownerFail.Clear();
        return false;
      }
    }
    saved[hv] = o;
    int tx, ty, tw, th;
    if (TargetRect(hv, o, out tx, out ty, out tw, out th)) {
      o.FixLeft = tx; o.FixTop = ty; o.FixW = tw; o.FixH = th; o.LastFixTick = now;
      uint flags = 0x0004u | 0x0010u | 0x0020u;
      if (session.Shown) flags |= 0x0040u;
      SetWindowPos(hwnd, IntPtr.Zero, tx, ty, tw, th, flags);
    }
    BringToTop(hv);
    return true;
  }

  // Bring a mapped window to the top of the mapped window group (above host and siblings).
  static long TopManagedSibling() {
    if (session == null) return 0;
    long hostVal = session.Host;
    long top = 0;
    EnumWindows((h, l) => {
      long v = h.ToInt64();
      if (v == hostVal) return false;
      if (saved.ContainsKey(v)) { top = v; return false; }
      return true;
    }, IntPtr.Zero);
    return top;
  }

  static void BringToTop(long hv) {
    if (session == null) return;
    IntPtr hwnd = new IntPtr(hv);
    if (!IsWindow(hwnd)) return;
    long top = TopManagedSibling();
    if (top == hv) return;
    IntPtr insertAfter;
    if (top == 0) insertAfter = IntPtr.Zero;
    else insertAfter = GetWindow(new IntPtr(top), 3); // GW_HWNDPREV (the window above the current top)
    if (insertAfter == hwnd) return;
    SetWindowPos(hwnd, insertAfter, 0, 0, 0, 0, 0x0001u | 0x0002u | 0x0010u); // NOSIZE | NOMOVE | NOACTIVATE
  }

  static void EnsureSecondaryAbovePrimary() {
    if (session == null || !session.Shown) return;
    if (saved.Count < 2) return;
    Original primaryOrig;
    if (session.Primary == 0 || !saved.TryGetValue(session.Primary, out primaryOrig)) return;
    int primarySeq = primaryOrig.Seq;
    long top = TopManagedSibling();
    if (top != 0 && top != session.Primary) return;
    if (top == 0) BringToTop(session.Primary);
    List<long> newer = new List<long>();
    foreach (KeyValuePair<long, Original> kv in saved) {
      if (kv.Key != session.Primary && kv.Value.Seq > primarySeq) newer.Add(kv.Key);
    }
    newer.Sort(delegate(long a, long b) { return saved[a].Seq.CompareTo(saved[b].Seq); });
    for (int i = 0; i < newer.Count; i++) BringToTop(newer[i]);
  }

  static bool IsWechatBrowser(string img) {
    if (session == null || System.IO.Path.GetFileName(session.Exe) != "weixin.exe") return false;
    string root = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
    string browser = System.IO.Path.Combine(root, "Tencent", "xwechat", "xplugin", "plugins", "RadiumWMPF", "WeChatAppEx.exe");
    return String.Equals(img, browser, StringComparison.OrdinalIgnoreCase);
  }

  static bool IsEligibleNew(IntPtr h) {
    if (session == null) return false;
    long hv = h.ToInt64();
    if (saved.ContainsKey(hv) || ignored.Contains(hv)) return false;
    if (!IsWindow(h) || !IsWindowVisible(h) || IsIconic(h)) return false;
    if (IsCloaked(h)) return false;
    uint pid; GetWindowThreadProcessId(h, out pid);
    if (pid == 0) return false;
    string img = GetImageCached(pid).ToLowerInvariant();
    bool sameExe = img.Length > 0 && img == session.Exe;
    long ownerVal = GetWindow(h, 4).ToInt64();
    bool ownedByManaged = ownerVal != 0 && saved.ContainsKey(ownerVal);
    bool browser = IsWechatBrowser(img);
    if (!sameExe && !browser && !ownedByManaged) return false;
    string cn = ClassName(h);
    if (ExcludedClass(cn)) return false;
    long ex = GetWindowLongPtr(h, -20).ToInt64();
    if ((ex & 0x08000000L) != 0) return false; // WS_EX_NOACTIVATE (menus, pickers, tooltips)
    RECT r; GetWindowRect(h, out r);
    int w = r.Right - r.Left, hh = r.Bottom - r.Top;
    if (w < 120 || hh < 80) return false;
    if (browser && (w < 420 || hh < 300 || (ex & 0x80L) != 0)) return false;
    string title = WindowTitle(h);
    if (title.Length == 0) {
      if (w < 240 || hh < 180) return false;
      if ((ex & 0x00000080L) != 0) return false; // WS_EX_TOOLWINDOW
    }
    if (ownerVal != 0 && ownerVal != session.Host && !saved.ContainsKey(ownerVal)) {
      uint opid; GetWindowThreadProcessId(new IntPtr(ownerVal), out opid);
      string oimg = opid == 0 ? "" : GetImageCached(opid).ToLowerInvariant();
      if (oimg != session.Exe && !IsWechatBrowser(oimg)) return false;
    }
    return true;
  }

  static List<long> ScanTargets() {
    List<long> list = new List<long>();
    if (session == null) return list;
    List<long> stale = new List<long>();
    foreach (long g in ignored) { if (!IsWindow(new IntPtr(g))) stale.Add(g); }
    for (int i = 0; i < stale.Count; i++) ignored.Remove(stale[i]);
    EnumWindows((h, l) => {
      long hv = h.ToInt64();
      if (saved.ContainsKey(hv)) return true;
      if (IsEligibleNew(h)) list.Add(hv);
      return true;
    }, IntPtr.Zero);
    return list;
  }

  static bool MapWithOwner(long hv, int depth) {
    if (session == null) return false;
    if (saved.ContainsKey(hv)) return true;
    if (hv <= 0) return false;
    IntPtr hwnd = new IntPtr(hv);
    if (!IsWindow(hwnd)) return false;
    if (depth < 4) {
      long ow = GetWindow(hwnd, 4).ToInt64();
      if (ow != 0 && ow != session.Host && !saved.ContainsKey(ow)) {
        uint opid; GetWindowThreadProcessId(new IntPtr(ow), out opid);
        string oimg = opid == 0 ? "" : GetImageCached(opid).ToLowerInvariant();
        if (oimg == session.Exe) {
          IntPtr oh = new IntPtr(ow);
          if (IsWindow(oh) && IsWindowVisible(oh) && !IsIconic(oh) && IsEligibleNew(oh)) {
            MapWithOwner(ow, depth + 1);
          }
        }
      }
    }
    return MapWindow(hv);
  }

  static void SelectPrimary() {
    if (session == null) return;
    long best = 0; long bestArea = -1;
    foreach (KeyValuePair<long, Original> kv in saved) {
      IntPtr h = new IntPtr(kv.Key);
      if (!IsWindow(h)) continue;
      Original o = kv.Value;
      long ow = o.Right - o.Left, oh = o.Bottom - o.Top;
      if (ow < 1) ow = 1;
      if (oh < 1) oh = 1;
      long area = ow * oh;
      // Preserve the original base window. New pages are ordered above it by Seq.
      if (System.IO.Path.GetFileName(session.Exe) == "weixin.exe") area = Int32.MaxValue - o.Seq;
      if (area > bestArea || (area == bestArea && (best == 0 || kv.Key < best))) {
        bestArea = area; best = kv.Key;
      }
    }
    session.Primary = best;
  }

  static void LayoutAll(bool showWindow) {
    if (session == null || !session.Shown) return;
    int now = Environment.TickCount;
    List<long> keys = new List<long>(saved.Keys);
    for (int i = 0; i < keys.Count; i++) {
      long hv = keys[i];
      Original o;
      if (!saved.TryGetValue(hv, out o)) continue;
      IntPtr hwnd = new IntPtr(hv);
      if (!IsWindow(hwnd)) continue;
      long expected = ExpectedOwner(o);
      if (expected != 0 && IsWindow(new IntPtr(expected)) && GetWindow(hwnd, 4).ToInt64() != expected) {
        SetWindowLongPtr(hwnd, -8, new IntPtr(expected));
      }
      int tx, ty, tw, th;
      if (!TargetRect(hv, o, out tx, out ty, out tw, out th)) continue;
      RECT r; GetWindowRect(hwnd, out r);
      int cw = r.Right - r.Left, ch = r.Bottom - r.Top;
      bool off = Math.Abs(r.Left - tx) > 1 || Math.Abs(r.Top - ty) > 1
        || Math.Abs(cw - tw) > 1 || Math.Abs(ch - th) > 1;
      bool needShow = showWindow && !IsWindowVisible(hwnd);
      if (!off && !needShow) continue;
      bool sameTarget = o.FixW == tw && o.FixH == th && o.FixLeft == tx && o.FixTop == ty;
      if (!needShow && sameTarget && unchecked(now - o.LastFixTick) < 1200) continue;
      o.LastFixTick = now; o.FixLeft = tx; o.FixTop = ty; o.FixW = tw; o.FixH = th;
      uint flags = 0x0004u | 0x0010u; // NOZORDER | NOACTIVATE
      if (needShow) flags |= 0x0020u | 0x0040u; // FRAMECHANGED | SHOWWINDOW
      SetWindowPos(hwnd, IntPtr.Zero, tx, ty, tw, th, flags);
    }
  }

  static void QuietRestore(long hv) {
    Original o;
    if (!saved.TryGetValue(hv, out o)) return;
    saved.Remove(hv);
    IntPtr hwnd = new IntPtr(hv);
    // children that relied on this window as owner fall back to host ownership
    List<long> keys = new List<long>(saved.Keys);
    for (int i = 0; i < keys.Count; i++) {
      Original c;
      if (saved.TryGetValue(keys[i], out c) && c.KeepOwner && c.OrigOwner == hv) {
        c.KeepOwner = false;
        if (session != null && IsWindow(new IntPtr(session.Host))) {
          SetWindowLongPtr(new IntPtr(keys[i]), -8, new IntPtr(session.Host));
        }
      }
    }
    if (!IsWindow(hwnd)) return;
    ShowWindow(hwnd, 0);
    long curOwner = GetWindow(hwnd, 4).ToInt64();
    if (curOwner != 0) {
      SetWindowLongPtr(hwnd, -8, IntPtr.Zero);
      int tries = 0;
      while (tries < 3 && GetWindow(hwnd, 4).ToInt64() == curOwner) {
        tries++;
        ShowWindow(hwnd, 0);
        SetWindowLongPtr(hwnd, -8, IntPtr.Zero);
      }
    }
    SetWindowLongPtr(hwnd, -16, new IntPtr(o.Style & ~0x10000000L)); // stay hidden for now
    SetWindowLongPtr(hwnd, -20, new IntPtr(o.ExStyle));
    int w = o.Right - o.Left, h = o.Bottom - o.Top;
    if (w < 120) w = 120;
    if (h < 80) h = 80;
    SetWindowPos(hwnd, IntPtr.Zero, o.Left, o.Top, w, h, 0x0004 | 0x0020);
  }

  static string OkResult() {
    if (session == null) return "NONE";
    long primary = session.Primary;
    if (primary == 0 || !saved.ContainsKey(primary)) {
      primary = 0;
      foreach (long k in saved.Keys) { primary = k; break; }
      session.Primary = primary;
    }
    if (primary == 0) return "WAIT";
    IntPtr ph = new IntPtr(primary);
    if (!IsWindow(ph)) return "WAIT";
    string title = WindowTitle(ph);
    return "OK|" + primary.ToString() + "|" + Convert.ToBase64String(Encoding.UTF8.GetBytes(title));
  }

  static string RestoreAll() {
    long primaryHwnd = session != null ? session.Primary : 0;
    List<long> keys = new List<long>(saved.Keys);
    // hide everything first
    for (int i = 0; i < keys.Count; i++) {
      IntPtr h = new IntPtr(keys[i]);
      if (IsWindow(h)) ShowWindow(h, 0);
    }
    // clear ownership so restoring styles does not shuffle owner groups
    for (int i = 0; i < keys.Count; i++) {
      IntPtr h = new IntPtr(keys[i]);
      if (IsWindow(h)) SetWindowLongPtr(h, -8, IntPtr.Zero);
    }
    for (int i = 0; i < keys.Count; i++) {
      long hv = keys[i];
      Original o;
      if (!saved.TryGetValue(hv, out o)) continue;
      IntPtr h = new IntPtr(hv);
      if (!IsWindow(h)) continue;
      long origOwner = o.OrigOwner;
      if (origOwner == o.Host) origOwner = 0;
      if (origOwner != 0 && IsWindow(new IntPtr(origOwner))) {
        SetWindowLongPtr(h, -8, new IntPtr(origOwner));
      }
      SetWindowLongPtr(h, -16, new IntPtr(o.Style | 0x10000000L));
      SetWindowLongPtr(h, -20, new IntPtr(o.ExStyle));
      int w = o.Right - o.Left, hh = o.Bottom - o.Top;
      if (w < 120) w = 120;
      if (hh < 80) hh = 80;
      SetWindowPos(h, IntPtr.Zero, o.Left, o.Top, w, hh, 0x0004 | 0x0020 | 0x0040);
      if (o.Maximized) ShowWindow(h, 3);
      else {
        ShowWindow(h, 9);
        ShowWindow(h, 5);
      }
    }
    saved.Clear();
    ignored.Clear();
    ownerFail.Clear();
    pidCache.Clear();
    session = null;
    if (primaryHwnd != 0 && IsWindow(new IntPtr(primaryHwnd))) {
      try { SetForegroundWindow(new IntPtr(primaryHwnd)); } catch {}
    }
    return "OK";
  }

  public static string Attach(long hwndVal, long hostVal, int x, int y, int w, int h, string exeB64) {
    IntPtr hwnd = new IntPtr(hwndVal), host = new IntPtr(hostVal);
    if (!IsWindow(hwnd)) return "GONE";
    if (!IsWindow(host)) return "HOST_GONE";
    if (session != null) RestoreAll();
    string exePath = "";
    try { exePath = Encoding.UTF8.GetString(Convert.FromBase64String(exeB64)).Trim(); } catch { exePath = ""; }
    if (exePath.Length == 0) return "BAD_EXE";
    string exeNorm;
    try { exeNorm = System.IO.Path.GetFullPath(exePath).ToLowerInvariant(); } catch { exeNorm = exePath.ToLowerInvariant(); }
    SessionState s = new SessionState();
    s.Host = hostVal; s.Exe = exeNorm;
    s.X = x; s.Y = y; s.W = w; s.H = h;
    s.Shown = true; s.Primary = hwndVal;
    session = s;
    saved.Clear(); ignored.Clear(); ownerFail.Clear(); pidCache.Clear();
    // windows that already existed before mapping are not swept into the session
    List<long> existing = new List<long>();
    EnumWindows((hh, l) => {
      long v = hh.ToInt64();
      if (v != hwndVal && IsEligibleNew(hh)) existing.Add(v);
      return true;
    }, IntPtr.Zero);
    for (int i = 0; i < existing.Count; i++) ignored.Add(existing[i]);
    if (!MapWindow(hwndVal)) {
      bool alive = IsWindow(hwnd);
      ignored.Clear();
      saved.Clear();
      session = null;
      return alive ? "OWNER_FAILED" : "GONE";
    }
    SelectPrimary();
    string title = WindowTitle(hwnd);
    return "OK|" + hwndVal.ToString() + "|" + Convert.ToBase64String(Encoding.UTF8.GetBytes(title));
  }

  public static string Move(int x, int y, int w, int h) {
    if (session == null) return "NONE";
    session.X = x; session.Y = y; session.W = w; session.H = h;
    if (session.Shown) LayoutAll(false);
    return "OK";
  }

  public static string SetVisible(bool visible) {
    if (session == null) return "NONE";
    session.Shown = visible;
    if (!visible) {
      List<long> keys = new List<long>(saved.Keys);
      for (int i = 0; i < keys.Count; i++) {
        IntPtr h = new IntPtr(keys[i]);
        if (IsWindow(h)) ShowWindow(h, 0);
      }
      return "OK";
    }
    if (!IsWindow(new IntPtr(session.Host))) return "HOST_GONE";
    foreach (KeyValuePair<long, Original> kv in saved) kv.Value.HiddenSinceTick = 0;
    LayoutAll(true);
    return "OK";
  }

  public static string Status() {
    if (session == null) return "NONE";
    if (saved.Count == 0) return "WAIT";
    return "ALIVE";
  }

  public static string Sync(int x, int y, int w, int h) {
    if (session == null) return "NONE";
    int now = Environment.TickCount;
    if (now == 0) now = 1;
    if (!IsWindow(new IntPtr(session.Host))) {
      RestoreAll();
      return "HOST_GONE";
    }
    if (w > 1 && h > 1 && (x != session.X || y != session.Y || w != session.W || h != session.H)) {
      session.X = x; session.Y = y; session.W = w; session.H = h;
      if (session.Shown) LayoutAll(false);
    }
    // drop destroyed windows
    List<long> dead = new List<long>();
    foreach (long key in saved.Keys) {
      if (!IsWindow(new IntPtr(key))) dead.Add(key);
    }
    for (int i = 0; i < dead.Count; i++) saved.Remove(dead[i]);
    if (session.Shown) {
      // release windows the app hid/minimized (e.g. closed to tray, login window dismissed)
      List<long> release = new List<long>();
      List<long> keys = new List<long>(saved.Keys);
      for (int i = 0; i < keys.Count; i++) {
        long hv = keys[i];
        Original o;
        if (!saved.TryGetValue(hv, out o)) continue;
        IntPtr hwnd = new IntPtr(hv);
        bool hidden = !IsWindowVisible(hwnd) || IsIconic(hwnd);
        if (hidden) {
          if (o.HiddenSinceTick == 0) o.HiddenSinceTick = now;
          else if (unchecked(now - o.HiddenSinceTick) > 500) release.Add(hv);
        } else {
          o.HiddenSinceTick = 0;
        }
      }
      for (int i = 0; i < release.Count; i++) QuietRestore(release[i]);
      // discover new windows of the same program (login -> main window, dialogs, ...)
      if (session.LastScanTick == 0 || unchecked(now - session.LastScanTick) >= 400) {
        session.LastScanTick = now;
        List<long> targets = ScanTargets();
        for (int i = targets.Count - 1; i >= 0; i--) {
          long hv = targets[i];
          if (!saved.ContainsKey(hv)) MapWithOwner(hv, 0);
        }
      }
    }
    if (saved.Count == 0) {
      if (session.EmptySinceTick == 0) session.EmptySinceTick = now;
      else if (unchecked(now - session.EmptySinceTick) > 3000) {
        session = null;
        ignored.Clear();
        return "NONE";
      }
      if (session.EmptySinceTick == 0) session.EmptySinceTick = now;
      return "WAIT";
    }
    session.EmptySinceTick = 0;
    if (!session.Shown) return OkResult();
    long before = session.Primary;
    SelectPrimary();
    bool primaryChanged = before != session.Primary;
    LayoutAll(false);
    if (primaryChanged) {
      if (session.Primary != 0) BringToTop(session.Primary);
      Original primaryOrig;
      int primarySeq = 0;
      if (session.Primary != 0 && saved.TryGetValue(session.Primary, out primaryOrig)) primarySeq = primaryOrig.Seq;
      List<long> newer = new List<long>();
      foreach (KeyValuePair<long, Original> kv in saved) {
        if (kv.Key != session.Primary && kv.Value.Seq > primarySeq) newer.Add(kv.Key);
      }
      newer.Sort(delegate(long a, long b) { return saved[a].Seq.CompareTo(saved[b].Seq); });
      for (int i = 0; i < newer.Count; i++) BringToTop(newer[i]);
    } else {
      EnsureSecondaryAbovePrimary();
    }
    return OkResult();
  }

  public static string Detach() {
    if (session == null && saved.Count == 0) return "OK";
    return RestoreAll();
  }

  public static string Close(long hwndVal) {
    IntPtr hwnd = new IntPtr(hwndVal);
    if (!IsWindow(hwnd)) return "GONE";
    PostMessage(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
    return "OK";
  }
}
'@
[CiteWeaveEmbed]::InitDpi()
[Console]::Out.WriteLine('READY')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Length -eq 0) { continue }
  $parts = $line.Split('|')
  $id = $parts[0]
  $cmd = $parts[1]
  try {
    $result = ''
    switch ($cmd) {
      'find' {
        $path = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($parts[2]))
        $result = [CiteWeaveEmbed]::Find($path)
      }
      'attach' { $result = [CiteWeaveEmbed]::Attach([long]$parts[2], [long]$parts[3], [int]$parts[4], [int]$parts[5], [int]$parts[6], [int]$parts[7], [string]$parts[8]) }
      'move' { $result = [CiteWeaveEmbed]::Move([int]$parts[2], [int]$parts[3], [int]$parts[4], [int]$parts[5]) }
      'hide' { $result = [CiteWeaveEmbed]::SetVisible($false) }
      'show' { $result = [CiteWeaveEmbed]::SetVisible($true) }
      'status' { $result = [CiteWeaveEmbed]::Status() }
      'sync' { $result = [CiteWeaveEmbed]::Sync([int]$parts[2], [int]$parts[3], [int]$parts[4], [int]$parts[5]) }
      'detach' { $result = [CiteWeaveEmbed]::Detach() }
      'close' { $result = [CiteWeaveEmbed]::Close([long]$parts[2]) }
      'ping' { $result = 'PONG' }
      default { throw ('unknown command: ' + $cmd) }
    }
    [Console]::Out.WriteLine($id + '|ok|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$result)))
    [Console]::Out.Flush()
  } catch {
    $msg = $_.Exception.Message
    [Console]::Out.WriteLine($id + '|err|' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$msg)))
    [Console]::Out.Flush()
  }
}
`

type EmbedSession = {
  win: BrowserWindow
  appPath: string
  appName: string
  exe: string
  hwnd: string
  title: string
  rect: LauncherEmbedRect
}

let session: EmbedSession | null = null
/** 渲染层当前是否希望映射窗口可见（打开弹窗时为 false，关闭后恢复 true）。 */
let rendererVisible = true
let pollTimer: NodeJS.Timeout | null = null
const guardedWindows = new WeakSet<BrowserWindow>()

const delay = (ms: number): Promise<void> => new Promise((resolveDelay) => setTimeout(resolveDelay, ms))

function helperScriptPath(): string {
  const dir = join(app.getPath('userData'), 'launcher')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, 'embed-helper.ps1')
  try {
    writeFileSync(file, HELPER_SOURCE, 'utf8')
  } catch {
    /* 写入失败时仍尝试使用旧文件 */
  }
  return file
}

class EmbedHelper {
  private proc: ChildProcessWithoutNullStreams | null = null
  private readyPromise: Promise<void> | null = null
  private readyResolve: (() => void) | null = null
  private readyReject: ((error: Error) => void) | null = null
  private readyTimer: NodeJS.Timeout | null = null
  private buffer = ''
  private seq = 0
  private pending = new Map<number, { resolve: (value: string) => void; reject: (error: Error) => void; timer: NodeJS.Timeout }>()

  private clearReady(): void {
    if (this.readyTimer) {
      clearTimeout(this.readyTimer)
      this.readyTimer = null
    }
    this.readyResolve = null
    this.readyReject = null
  }

  private failAll(error: Error): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
    if (this.readyReject) {
      const rejectReady = this.readyReject
      this.clearReady()
      rejectReady(error)
    }
    this.readyPromise = null
    this.proc = null
  }

  private handleLine(line: string): void {
    if (line === 'READY') {
      const resolveReady = this.readyResolve
      this.clearReady()
      resolveReady?.()
      return
    }
    const first = line.indexOf('|')
    const second = first >= 0 ? line.indexOf('|', first + 1) : -1
    if (first <= 0 || second < 0) return
    const id = Number(line.slice(0, first))
    const status = line.slice(first + 1, second)
    let payload = ''
    try {
      payload = Buffer.from(line.slice(second + 1), 'base64').toString('utf8')
    } catch {
      payload = ''
    }
    const entry = this.pending.get(id)
    if (!entry) return
    this.pending.delete(id)
    clearTimeout(entry.timer)
    if (status === 'ok') entry.resolve(payload)
    else entry.reject(new Error(payload || '窗口映射辅助命令失败'))
  }

  private ensure(): Promise<void> {
    if (this.proc && this.readyPromise) return this.readyPromise
    const script = helperScriptPath()
    const proc = spawn(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] }
    ) as ChildProcessWithoutNullStreams
    this.proc = proc
    this.buffer = ''
    this.readyPromise = new Promise<void>((resolveReady, rejectReady) => {
      this.readyResolve = resolveReady
      this.readyReject = rejectReady
    })
    this.readyTimer = setTimeout(() => {
      const rejectReady = this.readyReject
      this.clearReady()
      rejectReady?.(new Error('窗口映射辅助进程启动超时'))
      try {
        proc.kill()
      } catch {
        /* ignore */
      }
    }, 15000)
    proc.stdout.setEncoding('utf8')
    proc.stdout.on('data', (chunk: string) => {
      this.buffer += chunk
      let index = this.buffer.indexOf('\n')
      while (index >= 0) {
        const line = this.buffer.slice(0, index).replace(/\r$/, '')
        this.buffer = this.buffer.slice(index + 1)
        if (line) this.handleLine(line)
        index = this.buffer.indexOf('\n')
      }
    })
    proc.stderr.setEncoding('utf8')
    proc.stderr.on('data', () => {
      /* 错误信息通过命令响应传回，忽略 stderr 噪声 */
    })
    proc.on('error', (error) => {
      if (this.proc === proc) this.failAll(error instanceof Error ? error : new Error(String(error)))
    })
    proc.on('exit', () => {
      if (this.proc === proc) this.failAll(new Error('窗口映射辅助进程已退出'))
    })
    return this.readyPromise
  }

  async command(cmd: string, args: string[] = [], timeoutMs = 15000): Promise<string> {
    await this.ensure()
    const proc = this.proc
    if (!proc) throw new Error('窗口映射辅助进程不可用')
    const id = ++this.seq
    const line = `${id}|${cmd}${args.length > 0 ? `|${args.join('|')}` : ''}\n`
    return new Promise<string>((resolveCommand, rejectCommand) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        rejectCommand(new Error(`窗口映射操作超时（${cmd}）`))
      }, timeoutMs)
      this.pending.set(id, { resolve: resolveCommand, reject: rejectCommand, timer })
      try {
        proc.stdin.write(line)
      } catch (error) {
        clearTimeout(timer)
        this.pending.delete(id)
        rejectCommand(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }
}

const helper = new EmbedHelper()

function hostHandle(win: BrowserWindow): string {
  const buf = win.getNativeWindowHandle()
  if (buf.length >= 8) return buf.readBigUInt64LE(0).toString()
  return String(buf.readUInt32LE(0))
}

function sanitizeRect(raw: unknown): LauncherEmbedRect {
  const src = (raw && typeof raw === 'object' ? raw : {}) as Partial<LauncherEmbedRect>
  const num = (value: unknown): number => (Number.isFinite(Number(value)) ? Math.round(Number(value)) : 0)
  return {
    x: num(src.x),
    y: num(src.y),
    width: Math.max(1, num(src.width)),
    height: Math.max(1, num(src.height))
  }
}

function physicalRect(win: BrowserWindow, rect: LauncherEmbedRect): { x: number; y: number; width: number; height: number } {
  const content = win.getContentBounds()
  const x = Math.min(Math.max(content.x, content.x + rect.x), content.x + Math.max(0, content.width - 1))
  const y = Math.min(Math.max(content.y, content.y + rect.y), content.y + Math.max(0, content.height - 1))
  const width = Math.max(1, Math.min(rect.width, content.x + content.width - x))
  const height = Math.max(1, Math.min(rect.height, content.y + content.height - y))
  return screen.dipToScreenRect(win, { x, y, width, height })
}

function sendEmbedState(win: BrowserWindow, state: LauncherEmbedState): void {
  if (win.isDestroyed()) return
  try {
    win.webContents.send('launcher:embed-state', state)
  } catch {
    /* ignore */
  }
}

function stopPoll(): void {
  if (pollTimer) {
    clearInterval(pollTimer)
    pollTimer = null
  }
}

function decodeBase64Text(value: string | undefined, fallback: string): string {
  if (!value) return fallback
  try {
    return Buffer.from(value, 'base64').toString('utf8')
  } catch {
    return fallback
  }
}

function startPoll(): void {
  stopPoll()
  let busy = false
  pollTimer = setInterval(() => {
    const current = session
    if (!current) {
      stopPoll()
      return
    }
    if (current.win.isDestroyed()) {
      void detachEmbeddedApp()
      return
    }
    if (busy || current.win.isMinimized()) return
    busy = true
    const phys = physicalRect(current.win, current.rect)
    helper
      .command('sync', [String(phys.x), String(phys.y), String(phys.width), String(phys.height)], 2500)
      .then((res) => {
        if (session !== current) return
        if (res === 'NONE' || res === 'HOST_GONE' || res === 'GONE') {
          session = null
          stopPoll()
          sendEmbedState(current.win, {
            active: false,
            appPath: current.appPath,
            appName: current.appName,
            reason: 'window-closed'
          })
          return
        }
        if (!res.startsWith('OK|')) return
        const parts = res.split('|')
        const hwnd = parts[1] || current.hwnd
        const title = decodeBase64Text(parts[2], current.title)
        if (hwnd !== current.hwnd || title !== current.title) {
          current.hwnd = hwnd
          current.title = title
          sendEmbedState(current.win, {
            active: true,
            appPath: current.appPath,
            appName: current.appName,
            title
          })
        }
      })
      .catch(() => undefined)
      .finally(() => {
        busy = false
      })
  }, 180)
}

function guardWindow(win: BrowserWindow): void {
  if (guardedWindows.has(win)) return
  guardedWindows.add(win)
  let closing = false
  win.on('close', (event) => {
    if (!session || session.win !== win || closing) return
    event.preventDefault()
    closing = true
    void detachEmbeddedApp().finally(() => {
      closing = false
      if (!win.isDestroyed()) win.close()
    })
  })
  win.webContents.on('did-start-loading', () => {
    if (session && session.win === win) void detachEmbeddedApp()
  })
  win.webContents.on('render-process-gone', () => {
    if (session && session.win === win) void detachEmbeddedApp()
  })
  const current = (): EmbedSession | null => (session && session.win === win && !win.isDestroyed() ? session : null)
  const reposition = (): void => {
    const active = current()
    if (!active || win.isMinimized()) return
    const phys = physicalRect(win, active.rect)
    void helper
      .command('move', [String(phys.x), String(phys.y), String(phys.width), String(phys.height)], 3000)
      .catch(() => undefined)
  }
  const syncVisibility = (show: boolean): void => {
    const active = current()
    if (!active) return
    if (show) {
      if (!rendererVisible) return
      void showSessionAt(active).catch(() => undefined)
      return
    }
    void helper.command('hide', [], 3000).catch(() => undefined)
  }
  win.on('move', reposition)
  win.on('resize', reposition)
  win.on('maximize', reposition)
  win.on('unmaximize', reposition)
  win.on('enter-full-screen', reposition)
  win.on('leave-full-screen', reposition)
  win.on('minimize', () => syncVisibility(false))
  win.on('restore', () => {
    // 等待窗口恢复后再同步位置与显示，避免使用最小化期间暂存的边界
    setTimeout(() => {
      reposition()
      syncVisibility(true)
    }, 140)
  })
  win.on('hide', () => syncVisibility(false))
  win.on('show', () => {
    reposition()
    syncVisibility(true)
  })
}

function resolveEmbedExe(candidate: LauncherApp): string | null {
  let target = candidate.path
  if (extname(target).toLowerCase() === '.lnk') {
    try {
      const info = shell.readShortcutLink(target)
      target = typeof info.target === 'string' ? info.target.trim() : ''
    } catch {
      return null
    }
  }
  if (!target) return null
  const resolved = resolve(target)
  const ext = extname(resolved).toLowerCase()
  if (ext !== '.exe' && ext !== '.com') return null
  if (!existsSync(resolved)) return null
  return resolved
}

async function findWindowForExe(exe: string): Promise<{ hwnd: string; title: string } | null> {
  const encoded = Buffer.from(exe, 'utf8').toString('base64')
  const res = await helper.command('find', [encoded], 6000)
  if (!res || res === 'NONE') return null
  const [hwnd, titleB64] = res.split('\t')
  if (!hwnd) return null
  let title = ''
  try {
    title = Buffer.from(titleB64 || '', 'base64').toString('utf8')
  } catch {
    title = ''
  }
  return { hwnd, title }
}

export async function openEmbeddedApp(
  win: BrowserWindow,
  appPath: string,
  rect: LauncherEmbedRect
): Promise<LauncherEmbedResult> {
  if (!isOfficialPluginEnabled(OFFICIAL_PLUGIN_IDS.desktopLauncher)) {
    return { ok: false, error: '桌面启动器插件已在插件页禁用，请先启用。' }
  }
  const candidate = await getSelectedLauncherApp(appPath)
  if (!candidate) {
    return { ok: false, error: '该程序尚未添加到启动器，请先在「添加程序」中勾选并保存。' }
  }
  if (process.platform !== 'win32') {
    await launchLauncherApp(candidate.path)
    return { ok: false, error: '窗口映射目前仅支持 Windows，已用系统方式打开。' }
  }
  const exe = resolveEmbedExe(candidate)
  if (!exe) {
    const launched = await launchLauncherApp(candidate.path)
    return {
      ok: false,
      error: launched.ok
        ? '该类快捷方式不支持映射窗口（仅支持 .exe 或指向 .exe 的快捷方式），已用系统方式打开。'
        : launched.error || '启动失败'
    }
  }
  if (session) await detachEmbeddedApp()
  guardWindow(win)
  const host = hostHandle(win)
  let found: { hwnd: string; title: string } | null = null
  try {
    found = await findWindowForExe(exe)
  } catch {
    found = null
  }
  if (!found) {
    const openError = await shell.openPath(candidate.path)
    if (openError) return { ok: false, error: `启动失败：${openError}` }
    const deadline = Date.now() + 22000
    while (Date.now() < deadline && !found) {
      await delay(400)
      try {
        found = await findWindowForExe(exe)
      } catch {
        found = null
      }
    }
  }
  if (!found) {
    return {
      ok: false,
      error: '已启动程序，但未找到可映射的主窗口（可能仍在加载、最小化到托盘或只显示了登录弹窗）；可稍后再次点击卡片重试。'
    }
  }
  const phys = physicalRect(win, rect)
  const exeB64 = Buffer.from(exe, 'utf8').toString('base64')
  let attachRes = ''
  try {
    attachRes = await helper.command(
      'attach',
      [
        found.hwnd,
        host,
        String(phys.x),
        String(phys.y),
        String(phys.width),
        String(phys.height),
        exeB64
      ],
      9000
    )
  } catch (error) {
    return { ok: false, error: `窗口映射失败：${error instanceof Error ? error.message : String(error)}` }
  }
  if (!attachRes.startsWith('OK')) {
    const reason =
      attachRes === 'OWNER_FAILED'
        ? '系统拒绝了窗口归属（该程序可能使用了受限的窗口框架）'
        : attachRes === 'GONE'
          ? '程序窗口已关闭'
          : attachRes === 'HOST_GONE'
            ? '主窗口已关闭'
            : attachRes === 'BAD_EXE'
              ? '程序路径无效'
              : '窗口映射失败'
    return { ok: false, error: `无法映射「${candidate.name}」窗口：${reason}，程序窗口仍可独立使用。` }
  }
  let primary = found.hwnd
  let title = found.title
  if (attachRes.startsWith('OK|')) {
    const parts = attachRes.split('|')
    if (parts[1]) primary = parts[1]
    const decoded = decodeBase64Text(parts[2], title)
    if (decoded) title = decoded
  }
  rendererVisible = true
  session = {
    win,
    appPath: candidate.path,
    appName: candidate.name,
    exe,
    hwnd: primary,
    title,
    rect
  }
  startPoll()
  sendEmbedState(win, { active: true, appPath: candidate.path, appName: candidate.name, title })
  return { ok: true, appPath: candidate.path, appName: candidate.name, title }
}

async function showSessionAt(active: EmbedSession): Promise<void> {
  if (active.win.isDestroyed() || active.win.isMinimized()) return
  const phys = physicalRect(active.win, active.rect)
  const moved = await helper.command('move', [String(phys.x), String(phys.y), String(phys.width), String(phys.height)], 3000)
  if (moved === 'NONE' || moved === 'HOST_GONE') return
  await helper.command('show', [], 3000)
}

export async function moveEmbeddedApp(rect: LauncherEmbedRect): Promise<{ ok: boolean; gone?: boolean }> {
  const current = session
  if (!current) return { ok: false }
  if (current.win.isDestroyed()) {
    await detachEmbeddedApp()
    return { ok: false, gone: true }
  }
  current.rect = rect
  const phys = physicalRect(current.win, rect)
  try {
    const res = await helper.command('move', [String(phys.x), String(phys.y), String(phys.width), String(phys.height)], 3000)
    if (res === 'NONE' || res === 'HOST_GONE') return { ok: false, gone: true }
    return { ok: res === 'OK' }
  } catch {
    return { ok: false }
  }
}

export async function setEmbeddedVisible(visible: boolean): Promise<{ ok: boolean; gone?: boolean }> {
  rendererVisible = visible
  const current = session
  if (!current) return { ok: false }
  try {
    if (visible) {
      await showSessionAt(current)
      return { ok: true }
    }
    const res = await helper.command('hide', [], 3000)
    if (res === 'NONE' || res === 'HOST_GONE') return { ok: false, gone: true }
    return { ok: res === 'OK' }
  } catch {
    return { ok: false }
  }
}

export async function detachEmbeddedApp(): Promise<{ ok: boolean }> {
  const current = session
  rendererVisible = true
  if (!current) return { ok: true }
  session = null
  stopPoll()
  try {
    await helper.command('detach', [], 6000)
  } catch {
    /* 窗口已关闭或辅助进程不可用时忽略 */
  }
  sendEmbedState(current.win, { active: false, appPath: current.appPath, appName: current.appName })
  return { ok: true }
}

export function getEmbedState(): LauncherEmbedState {
  if (!session) return { active: false }
  return { active: true, appPath: session.appPath, appName: session.appName, title: session.title }
}

export function registerLauncherEmbedHandlers(): void {
  ipcMain.handle('launcher:embed-open', (event, appPath: unknown, rect: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win) return { ok: false, error: '窗口无效' } satisfies LauncherEmbedResult
    return openEmbeddedApp(win, typeof appPath === 'string' ? appPath : '', sanitizeRect(rect))
  })
  ipcMain.handle('launcher:embed-move', (_event, rect: unknown) => moveEmbeddedApp(sanitizeRect(rect)))
  ipcMain.handle('launcher:embed-set-visible', (_event, visible: unknown) => setEmbeddedVisible(visible !== false))
  ipcMain.handle('launcher:embed-detach', () => detachEmbeddedApp())
  ipcMain.handle('launcher:embed-status', () => getEmbedState())
}
