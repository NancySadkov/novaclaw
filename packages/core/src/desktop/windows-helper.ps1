$ErrorActionPreference = "Stop"
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = [Text.UTF8Encoding]::new($false)

try {

Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing, UIAutomationClient, UIAutomationTypes, WindowsBase -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Windows.Automation;

public static class NovaWindowsComputer {
  public delegate bool EnumWindowsProc(IntPtr hwnd, IntPtr lParam);

  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct GUITHREADINFO {
    public int cbSize, flags;
    public IntPtr hwndActive, hwndFocus, hwndCapture, hwndMenuOwner, hwndMoveSize, hwndCaret;
    public RECT rcCaret;
  }

  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern bool EnumWindows(EnumWindowsProc callback, IntPtr lParam);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hwnd);
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern IntPtr GetWindowDpiAwarenessContext(IntPtr hwnd);
  [DllImport("user32.dll")] static extern int GetAwarenessFromDpiAwarenessContext(IntPtr context);
  [DllImport("user32.dll")] static extern IntPtr MonitorFromWindow(IntPtr hwnd, uint flags);
  [DllImport("user32.dll")] static extern uint GetDpiForSystem();
  [DllImport("shcore.dll")] static extern int GetDpiForMonitor(IntPtr monitor, int type, out uint dpiX, out uint dpiY);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hwnd);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr hwnd, uint command);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr hwnd, out RECT rect);
  [DllImport("user32.dll")] static extern bool ClientToScreen(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll", EntryPoint = "GetWindowLongPtrW")] static extern IntPtr GetWindowLongPtr(IntPtr hwnd, int index);
  [DllImport("user32.dll")] static extern bool GetLayeredWindowAttributes(IntPtr hwnd, out uint colorKey, out byte alpha, out uint flags);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int index);
  [DllImport("user32.dll")] static extern bool ScreenToClient(IntPtr hwnd, ref POINT point);
  [DllImport("user32.dll")] static extern IntPtr ChildWindowFromPointEx(IntPtr hwnd, POINT point, uint flags);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
  [DllImport("user32.dll", EntryPoint = "PostMessageW")] static extern bool PostMessage(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam);
  [DllImport("user32.dll", EntryPoint = "SendMessageTimeoutW")] static extern IntPtr SendMessageTimeout(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
  [DllImport("user32.dll")] static extern bool GetGUIThreadInfo(uint thread, ref GUITHREADINFO info);
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint attach, uint attachTo, bool value);
  [DllImport("user32.dll")] static extern bool GetKeyboardState(byte[] state);
  [DllImport("user32.dll")] static extern bool SetKeyboardState(byte[] state);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern short VkKeyScan(char value);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint code, uint mapType);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out RECT value, int size);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attribute, out int value, int size);
  [DllImport("gdi32.dll")] static extern IntPtr CreateRectRgn(int left, int top, int right, int bottom);
  [DllImport("gdi32.dll")] static extern int CombineRgn(IntPtr destination, IntPtr first, IntPtr second, int mode);
  [DllImport("gdi32.dll")] static extern bool DeleteObject(IntPtr handle);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(POINT point);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr hwnd, IntPtr after, int x, int y, int width, int height, uint flags);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr hwnd, uint flags);

  const uint WM_NULL = 0x0000, WM_KEYDOWN = 0x0100, WM_KEYUP = 0x0101, WM_CHAR = 0x0102, WM_SYSKEYDOWN = 0x0104, WM_SYSKEYUP = 0x0105;
  const uint WM_MOUSEMOVE = 0x0200, WM_MOUSEWHEEL = 0x020A, WM_MOUSEHWHEEL = 0x020E;
  const uint SMTO_ABORTIFHUNG = 0x0002;
  const int GWL_EXSTYLE = -20;
  const long WS_EX_TRANSPARENT = 0x20, WS_EX_LAYERED = 0x80000;
  const int DWMWA_EXTENDED_FRAME_BOUNDS = 9, DWMWA_CLOAKED = 14;
  const int RGN_AND = 1, RGN_DIFF = 4, NULLREGION = 1;
  const ushort VK_SHIFT = 0x10, VK_CONTROL = 0x11, VK_MENU = 0x12, VK_LWIN = 0x5B;

  public sealed class WindowInfo {
    public string handle;
    public int processID;
    public string executable;
    public string title;
    public string className;
    public bool visible;
    public bool minimized;
    public bool foreground;
    public bool covered;
    public int x, y, width, height;
    public string commandLine = "";
    public string cwd = "";
  }

  public static int[] Screen() {
    return new int[] { GetSystemMetrics(76), GetSystemMetrics(77), GetSystemMetrics(78), GetSystemMetrics(79) };
  }

  public static Bitmap CaptureScreen() {
    Flashed = false;
    var screen = Screen();
    var bitmap = new Bitmap(Math.Max(1, screen[2]), Math.Max(1, screen[3]), PixelFormat.Format32bppArgb);
    using (var graphics = Graphics.FromImage(bitmap))
      graphics.CopyFromScreen(screen[0], screen[1], 0, 0, new Size(bitmap.Width, bitmap.Height), CopyPixelOperation.SourceCopy);
    return bitmap;
  }

  public static IntPtr TopWindowAt(int screenX, int screenY) {
    var point = new POINT { X = screenX, Y = screenY };
    var hwnd = WindowFromPoint(point);
    if (hwnd == IntPtr.Zero) throw new InvalidOperationException("no window is at that point of the screen");
    var root = GetAncestor(hwnd, 2);
    return root == IntPtr.Zero ? hwnd : root;
  }

  public static void DpiAware() {
    try { if (SetProcessDpiAwarenessContext(new IntPtr(-4))) return; } catch { }
    SetProcessDPIAware();
  }

  static string ExeOf(uint pid) {
    using (var process = Process.GetProcessById((int)pid)) {
      try { return System.IO.Path.GetFileName(process.MainModule.FileName); }
      catch { return process.ProcessName + ".exe"; }
    }
  }

  static string ClassOf(IntPtr hwnd) {
    var name = new StringBuilder(256);
    GetClassName(hwnd, name, name.Capacity);
    return name.ToString();
  }

  static RECT FrameOf(IntPtr hwnd) {
    RECT rect;
    if (DwmGetWindowAttribute(hwnd, DWMWA_EXTENDED_FRAME_BOUNDS, out rect, Marshal.SizeOf(typeof(RECT))) == 0 &&
        rect.Right > rect.Left && rect.Bottom > rect.Top) return rect;
    if (!GetWindowRect(hwnd, out rect)) throw new InvalidOperationException("window rectangle is unreadable");
    return rect;
  }

  static bool CanOcclude(IntPtr hwnd) {
    if (!IsWindowVisible(hwnd) || IsIconic(hwnd)) return false;
    int cloaked;
    if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0) return false;
    var style = GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64();
    if ((style & WS_EX_TRANSPARENT) != 0) return false;
    if ((style & WS_EX_LAYERED) != 0) {
      uint colorKey, flags; byte alpha;
      if (!GetLayeredWindowAttributes(hwnd, out colorKey, out alpha, out flags)) return false;
      if ((flags & 1) != 0 || ((flags & 2) != 0 && alpha < 255)) return false;
    }
    return true;
  }

  static bool IsCovered(IntPtr hwnd, RECT frame) {
    var remaining = CreateRectRgn(frame.Left, frame.Top, frame.Right, frame.Bottom);
    try {
      var screenLeft = GetSystemMetrics(76); var screenTop = GetSystemMetrics(77);
      var screen = CreateRectRgn(screenLeft, screenTop, screenLeft + GetSystemMetrics(78), screenTop + GetSystemMetrics(79));
      var kind = CombineRgn(remaining, remaining, screen, RGN_AND);
      DeleteObject(screen);
      var above = hwnd;
      while (kind != NULLREGION && (above = GetWindow(above, 3)) != IntPtr.Zero) {
        if (!CanOcclude(above)) continue;
        RECT other;
        try { other = FrameOf(above); } catch { continue; }
        var occluder = CreateRectRgn(other.Left, other.Top, other.Right, other.Bottom);
        kind = CombineRgn(remaining, remaining, occluder, RGN_DIFF);
        DeleteObject(occluder);
      }
      return kind == NULLREGION;
    } finally { DeleteObject(remaining); }
  }

  public static WindowInfo Inspect(IntPtr hwnd) {
    if (hwnd == IntPtr.Zero || !IsWindow(hwnd)) throw new InvalidOperationException("window no longer exists");
    uint pid;
    GetWindowThreadProcessId(hwnd, out pid);
    var minimized = IsIconic(hwnd);
    var frame = FrameOf(hwnd);
    var title = new StringBuilder(1024);
    GetWindowText(hwnd, title, title.Capacity);
    return new WindowInfo {
      handle = hwnd.ToInt64().ToString(CultureInfo.InvariantCulture), processID = checked((int)pid), executable = ExeOf(pid),
      title = title.ToString(), className = ClassOf(hwnd),
      visible = IsWindowVisible(hwnd), minimized = minimized, foreground = GetForegroundWindow() == hwnd,
      covered = !minimized && IsCovered(hwnd, frame),
      x = frame.Left, y = frame.Top, width = frame.Right - frame.Left, height = frame.Bottom - frame.Top
    };
  }

  public static WindowInfo[] Find(string executable) {
    var result = new List<WindowInfo>();
    EnumWindows((hwnd, ignored) => {
      try {
        if (!IsWindowVisible(hwnd)) return true;
        var info = Inspect(hwnd);
        if (!String.Equals(info.executable, executable, StringComparison.OrdinalIgnoreCase)) return true;
        if (String.IsNullOrWhiteSpace(info.title)) return true;
        if (!info.minimized && (info.width < 320 || info.height < 200)) return true;
        result.Add(info);
      } catch { }
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }

  static string Titles(IEnumerable<WindowInfo> windows) {
    var names = new List<string>();
    foreach (var window in windows) names.Add("\"" + (window.title.Length > 80 ? window.title.Substring(0, 80) + "..." : window.title) + "\"");
    return String.Join(", ", names);
  }

  public static WindowInfo Bind(string executable, string title) {
    var found = Find(executable);
    if (found.Length == 0) throw new InvalidOperationException("no visible top-level window belongs to " + executable);
    var candidates = new List<WindowInfo>();
    foreach (var window in found)
      if (String.IsNullOrEmpty(title) || window.title.IndexOf(title, StringComparison.OrdinalIgnoreCase) >= 0) candidates.Add(window);
    if (candidates.Count == 0)
      throw new InvalidOperationException("no " + executable + " window has a title containing \"" + title + "\"; open windows: " + Titles(found));
    if (candidates.Count > 1)
      throw new InvalidOperationException(candidates.Count + " " + executable + " windows match; bind again with `title` set to a distinctive part of one of: " + Titles(candidates));
    return Usable(new IntPtr(Int64.Parse(candidates[0].handle, CultureInfo.InvariantCulture)));
  }

  public static void RestoreBehind(IntPtr hwnd) {
    var user = GetForegroundWindow();
    ShowWindow(hwnd, 4);
    SetWindowPos(hwnd, new IntPtr(1), 0, 0, 0, 0, 0x0001 | 0x0002 | 0x0010);
    if (ProcessOf(user) != ProcessOf(hwnd)) RestoreForeground(user, ProcessOf(hwnd));
    for (var waited = 0; waited < 500 && IsIconic(hwnd); waited += 25) Thread.Sleep(25);
  }

  public static WindowInfo Usable(IntPtr hwnd) {
    var info = Inspect(hwnd);
    if (!info.visible) throw new InvalidOperationException("window is not visible");
    if (info.minimized) {
      RestoreBehind(hwnd);
      info = Inspect(hwnd);
      if (info.minimized) throw new InvalidOperationException("the window is minimized and could not be restored behind the others");
    }
    if (info.width < 1 || info.height < 1) throw new InvalidOperationException("window has no usable area");
    return info;
  }

  static bool Blank(Bitmap bitmap) {
    var first = bitmap.GetPixel(0, 0).ToArgb();
    for (var row = 0; row < 16; row++)
      for (var column = 0; column < 16; column++) {
        var pixel = bitmap.GetPixel(column * (bitmap.Width - 1) / 15, row * (bitmap.Height - 1) / 15).ToArgb();
        if (pixel != first) return false;
      }
    return (first & 0x00ffffff) == 0;
  }

  public static bool Flashed;

  static bool StopsPainting(WindowInfo info) {
    return info.className.StartsWith("Chrome_WidgetWin", StringComparison.Ordinal) || info.className.StartsWith("Mozilla", StringComparison.Ordinal);
  }

  public static Bitmap Capture(IntPtr hwnd, WindowInfo info) {
    Flashed = false;
    if (info.covered && StopsPainting(info)) return Flash(hwnd, info);
    RECT window;
    if (!GetWindowRect(hwnd, out window)) throw new InvalidOperationException("window rectangle is unreadable");
    var full = new Bitmap(Math.Max(1, window.Right - window.Left), Math.Max(1, window.Bottom - window.Top), PixelFormat.Format32bppArgb);
    try {
      bool printed;
      using (var graphics = Graphics.FromImage(full)) {
        var hdc = graphics.GetHdc();
        try { printed = PrintWindow(hwnd, hdc, 2); } finally { graphics.ReleaseHdc(hdc); }
      }
      var crop = Rectangle.Intersect(new Rectangle(info.x - window.Left, info.y - window.Top, info.width, info.height), new Rectangle(0, 0, full.Width, full.Height));
      if (printed && crop.Width > 0 && crop.Height > 0) {
        var frame = full.Clone(crop, PixelFormat.Format32bppArgb);
        if (!Blank(frame)) return frame;
        frame.Dispose();
      }
    } finally { full.Dispose(); }
    return Flash(hwnd, info);
  }

  [DllImport("dwmapi.dll")] static extern int DwmFlush();
  static readonly IntPtr HWND_TOPMOST = new IntPtr(-1), HWND_NOTOPMOST = new IntPtr(-2);
  const uint SWP_RAISE = 0x0001 | 0x0002 | 0x0010 | 0x0200;
  const long WS_EX_TOPMOST = 0x8;

  static Bitmap Visible(WindowInfo info) {
    var screen = new Bitmap(Math.Max(1, info.width), Math.Max(1, info.height), PixelFormat.Format32bppArgb);
    using (var graphics = Graphics.FromImage(screen)) graphics.CopyFromScreen(info.x, info.y, 0, 0, new Size(screen.Width, screen.Height), CopyPixelOperation.SourceCopy);
    return screen;
  }

  static long Checksum(Bitmap bitmap) {
    long sum = 17;
    for (var row = 0; row < 48; row++)
      for (var column = 0; column < 48; column++)
        sum = sum * 31 + bitmap.GetPixel(column * (bitmap.Width - 1) / 47, row * (bitmap.Height - 1) / 47).ToArgb();
    return sum;
  }

  static bool Topmost(IntPtr hwnd) { return hwnd != IntPtr.Zero && (GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64() & WS_EX_TOPMOST) != 0; }

  public static int FlashMs;
  const int RepaintWaitMs = 400;

  static Bitmap Flash(IntPtr hwnd, WindowInfo info) {
    Flashed = true;
    var above = GetWindow(hwnd, 3);
    var wasTopmost = Topmost(hwnd);
    var started = Environment.TickCount;
    SetWindowPos(hwnd, HWND_TOPMOST, 0, 0, 0, 0, SWP_RAISE);
    RECT placed;
    GetWindowRect(hwnd, out placed);
    SetWindowPos(hwnd, IntPtr.Zero, placed.Left + 1, placed.Top, 0, 0, 0x0001 | 0x0004 | 0x0010 | 0x0200);
    SetWindowPos(hwnd, IntPtr.Zero, placed.Left, placed.Top, 0, 0, 0x0001 | 0x0004 | 0x0010 | 0x0200);
    try {
      DwmFlush();
      var stale = Visible(info);
      var staleSum = Checksum(stale);
      Bitmap latest = stale;
      while (Environment.TickCount - started < RepaintWaitMs) {
        Thread.Sleep(25);
        DwmFlush();
        var frame = Visible(info);
        latest.Dispose();
        latest = frame;
        if (Checksum(frame) == staleSum) continue;
        Thread.Sleep(40);
        DwmFlush();
        latest.Dispose();
        latest = Visible(info);
        break;
      }
      return latest;
    } finally {
      if (wasTopmost) SetWindowPos(hwnd, above == IntPtr.Zero ? HWND_TOPMOST : above, 0, 0, 0, 0, SWP_RAISE);
      else {
        SetWindowPos(hwnd, HWND_NOTOPMOST, 0, 0, 0, 0, SWP_RAISE);
        if (above != IntPtr.Zero && !Topmost(above)) SetWindowPos(hwnd, above, 0, 0, 0, 0, SWP_RAISE);
      }
      FlashMs = Environment.TickCount - started;
    }
  }

  static readonly Mutex ScreenLock = new Mutex(false, "Local\\NovaClawDesktopScreen");
  static int locks = 0;

  public static void Lock() {
    if (locks++ > 0) return;
    try {
      if (!ScreenLock.WaitOne(20000)) { locks--; throw new TimeoutException("another NovaClaw instance has held this screen for 20 seconds"); }
    } catch (AbandonedMutexException) { }
  }

  public static void Unlock() {
    if (locks == 0 || --locks > 0) return;
    try { ScreenLock.ReleaseMutex(); } catch { }
  }

  public static void CloseWindow(IntPtr hwnd) {
    Inspect(hwnd);
    Post(hwnd, 0x0010, IntPtr.Zero, IntPtr.Zero);
  }

  public static WindowInfo Describe(IntPtr hwnd) {
    var info = Inspect(hwnd);
    info.commandLine = CommandLineOf((uint)info.processID);
    info.cwd = CwdOf((uint)info.processID);
    return info;
  }

  public static WindowInfo[] List() {
    var result = new List<WindowInfo>();
    var known = new Dictionary<int, string[]>();
    EnumWindows((hwnd, ignored) => {
      try {
        if (!IsWindowVisible(hwnd)) return true;
        int cloaked;
        if (DwmGetWindowAttribute(hwnd, DWMWA_CLOAKED, out cloaked, sizeof(int)) == 0 && cloaked != 0) return true;
        if ((GetWindowLongPtr(hwnd, GWL_EXSTYLE).ToInt64() & 0x80) != 0) return true;
        var info = Inspect(hwnd);
        if (String.IsNullOrWhiteSpace(info.title)) return true;
        if (!info.minimized && (info.width < 2 || info.height < 2)) return true;
        string[] process;
        if (!known.TryGetValue(info.processID, out process)) {
          process = new[] { CommandLineOf((uint)info.processID), CwdOf((uint)info.processID) };
          known[info.processID] = process;
        }
        info.commandLine = process[0];
        info.cwd = process[1];
        result.Add(info);
      } catch { }
      return true;
    }, IntPtr.Zero);
    return result.ToArray();
  }

  static IntPtr Packed(int x, int y) { return new IntPtr(unchecked((int)(((uint)(y & 0xffff) << 16) | (uint)(x & 0xffff)))); }

  static IntPtr Deepest(IntPtr top, int screenX, int screenY, out POINT client) {
    var current = top;
    while (true) {
      var point = new POINT { X = screenX, Y = screenY };
      ScreenToClient(current, ref point);
      var child = ChildWindowFromPointEx(current, point, 0x0001 | 0x0002 | 0x0004);
      if (child == IntPtr.Zero || child == current) { client = point; return current; }
      current = child;
    }
  }

  static void Settle(IntPtr hwnd) {
    IntPtr ignored;
    SendMessageTimeout(hwnd, WM_NULL, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 2000, out ignored);
    SendMessageTimeout(hwnd, WM_NULL, IntPtr.Zero, IntPtr.Zero, SMTO_ABORTIFHUNG, 2000, out ignored);
  }

  static void Post(IntPtr hwnd, uint message, IntPtr wParam, IntPtr lParam) {
    if (!PostMessage(hwnd, message, wParam, lParam))
      throw new InvalidOperationException("the window refused the input message (it may run with higher privileges than NovaClaw)");
  }

  static void RequireInside(WindowInfo info, ref int x, ref int y) {
    if (x == info.width) x = info.width - 1;
    if (y == info.height) y = info.height - 1;
    if (x < 0 || y < 0 || x >= info.width || y >= info.height) throw new ArgumentOutOfRangeException("point", "point lies outside the approved window");
  }

  public static void Move(IntPtr hwnd, int x, int y) {
    var info = Usable(hwnd);
    RequireInside(info, ref x, ref y);
    POINT client;
    var target = Deepest(hwnd, info.x + x, info.y + y, out client);
    Post(target, WM_MOUSEMOVE, IntPtr.Zero, Packed(client.X, client.Y));
    Settle(target);
  }

  public static IntPtr LastClicked = IntPtr.Zero;

  static void FindClickable(AutomationElement parent, int screenX, int screenY, ref AutomationElement best, ref double area, ref int budget) {
    if (budget-- <= 0) return;
    var walker = TreeWalker.ControlViewWalker;
    var child = walker.GetFirstChild(parent);
    while (child != null && budget-- > 0) {
      try {
        if (Array.IndexOf(Actionable, child.Current.ControlType) >= 0 && child.Current.IsEnabled) {
          var box = child.Current.BoundingRectangle;
          if (!box.IsEmpty && screenX >= box.Left && screenX <= box.Right && screenY >= box.Top && screenY <= box.Bottom) {
            object pattern;
            var size = box.Width * box.Height;
            if (size < area && child.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) {
              best = child;
              area = size;
            }
          }
        }
        FindClickable(child, screenX, screenY, ref best, ref area, ref budget);
      } catch {
      }
      child = walker.GetNextSibling(child);
    }
  }

  static bool AccessibleClick(IntPtr hwnd, int screenX, int screenY) {
    var info = Usable(hwnd);
    var root = AutomationElement.FromHandle(hwnd);
    var page = PageOf(root, info.title);
    var mismatch = PageMismatch(root, page);
    if (mismatch != null) throw new InvalidOperationException(mismatch);
    AutomationElement best = null;
    double area = double.MaxValue;
    var budget = 2000;
    try {
      FindClickable(page ?? root, screenX, screenY, ref best, ref area, ref budget);
      if (best == null) return false;
      ((InvokePattern)best.GetCurrentPattern(InvokePattern.Pattern)).Invoke();
      return true;
    } catch {
      return false;
    }
  }

  static bool Inside(AutomationElement element, AutomationElement ancestor) {
    if (element == null || ancestor == null) return false;
    var walker = TreeWalker.ControlViewWalker;
    var current = element;
    for (var depth = 0; depth < 64 && current != null; depth++) {
      try {
        if (current.Equals(ancestor)) return true;
        current = walker.GetParent(current);
      } catch {
        return false;
      }
    }
    return false;
  }

  static AutomationElement ActionableAt(AutomationElement element) {
    var walker = TreeWalker.ControlViewWalker;
    var current = element;
    for (var depth = 0; depth < 12 && current != null; depth++) {
      try {
        var type = current.Current.ControlType;
        if (Array.IndexOf(Actionable, type) >= 0) return current;
        if (type == ControlType.Document) return null;
        current = walker.GetParent(current);
      } catch {
        return null;
      }
    }
    return null;
  }

  /** Invoke a named control instead of a screen point, so the action cannot land on another tab or on a moved element. */
  public static string ClickTarget(IntPtr hwnd, string target) {
    var info = Usable(hwnd);
    var root = AutomationElement.FromHandle(hwnd);
    var page = PageOf(root, info.title);
    var mismatch = PageMismatch(root, page);
    if (mismatch != null) throw new InvalidOperationException(mismatch);
    var found = page != null ? FindNamed(page, target, true) : null;
    var inPage = found != null;
    if (found == null) found = FindNamed(root, target, false);
    if (found == null)
      throw new InvalidOperationException(
        "no clickable element inside the visible page is named \"" + Shorten(target) +
        "\"; call elements and pass one of the names it lists");
    var box = found.Current.BoundingRectangle;
    if (!box.IsEmpty && box.Width >= 1 && box.Height >= 1) {
      var live = ActionableAt(AutomationElement.FromPoint(new System.Windows.Point(box.X + box.Width / 2, box.Y + box.Height / 2)));
      if (live != null && (page != null ? Inside(live, page) : Inside(live, root))) found = live;
    }
    object pattern;
    if (found.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) {
      ((InvokePattern)pattern).Invoke();
    } else if (found.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) {
      ((SelectionItemPattern)pattern).Select();
    } else {
      throw new InvalidOperationException(
        "\"" + Shorten(target) + "\" exposes no direct action; click its x,y with method accessibility instead");
    }
    var pageLabel = inPage ? "page \"" + Shorten(PageName(page)) + "\"" : "the window's own controls";
    return "invoked \"" + Shorten(target) + "\" from " + pageLabel;
  }

  static uint ProcessOf(IntPtr hwnd) {
    uint pid;
    if (hwnd == IntPtr.Zero) return 0;
    GetWindowThreadProcessId(hwnd, out pid);
    return pid;
  }

  static bool Stolen(IntPtr user, uint targetProcess) {
    var now = GetForegroundWindow();
    return now != IntPtr.Zero && now != user && ProcessOf(now) == targetProcess;
  }

  static void RestoreForeground(IntPtr user, uint targetProcess) {
    if (user == IntPtr.Zero || targetProcess == 0) return;
    for (var attempt = 0; attempt < 2; attempt++) {
      if (!Stolen(user, targetProcess)) return;
      uint pid;
      var thread = GetWindowThreadProcessId(GetForegroundWindow(), out pid);
      var attached = thread != 0 && AttachThreadInput(GetCurrentThreadId(), thread, true);
      SetForegroundWindow(user);
      if (attached) AttachThreadInput(GetCurrentThreadId(), thread, false);
      if (GetForegroundWindow() == user) return;
      Thread.Sleep(5);
    }
  }

  static IntPtr Held = IntPtr.Zero;

  public static void Hold() { Lock(); Held = GetForegroundWindow(); }

  public static void Release(IntPtr target) {
    try { HandBack(target); } finally { Unlock(); }
  }

  static void HandBack(IntPtr target) {
    var user = Held;
    Held = IntPtr.Zero;
    if (user == IntPtr.Zero || target == IntPtr.Zero) return;
    var targetProcess = ProcessOf(target);
    if (targetProcess == 0 || ProcessOf(user) == targetProcess) return;
    var deadline = Environment.TickCount + 600;
    var became = 0;
    while (Environment.TickCount < deadline) {
      if (Stolen(user, targetProcess)) { became = Environment.TickCount; break; }
      Thread.Sleep(2);
    }
    while (became != 0 && Environment.TickCount - became < 250) Thread.Sleep(2);
    RestoreForeground(user, targetProcess);
    Thread.Sleep(15);
    RestoreForeground(user, targetProcess);
  }

  public static void Click(IntPtr hwnd, int x, int y, string button, int count, bool accessibility) {
    var info = Usable(hwnd);
    RequireInside(info, ref x, ref y);
    var root = AutomationElement.FromHandle(hwnd);
    var mismatch = PageMismatch(root, PageOf(root, info.title));
    if (mismatch != null) throw new InvalidOperationException(mismatch);
    var screenX = info.x + x;
    var screenY = info.y + y;
    if (accessibility && button.ToLowerInvariant() == "left" && count == 1) {
      if (!AccessibleClick(hwnd, screenX, screenY))
        throw new InvalidOperationException("no accessible control at that point can be invoked; click with the mouse method instead");
      return;
    }
    uint down, up, repeat; int held;
    switch (button.ToLowerInvariant()) {
      case "left": down = 0x0201; up = 0x0202; repeat = 0x0203; held = 0x0001; break;
      case "right": down = 0x0204; up = 0x0205; repeat = 0x0206; held = 0x0002; break;
      case "middle": down = 0x0207; up = 0x0208; repeat = 0x0209; held = 0x0010; break;
      default: throw new ArgumentException("unknown mouse button");
    }
    POINT client;
    var target = Deepest(hwnd, info.x + x, info.y + y, out client);
    var where = Packed(client.X, client.Y);
    Post(target, WM_MOUSEMOVE, IntPtr.Zero, where);
    for (var press = 0; press < count; press++) {
      Post(target, press % 2 == 1 ? repeat : down, new IntPtr(held), where);
      Post(target, up, IntPtr.Zero, where);
    }
    Settle(target);
    LastClicked = target;
  }

  static IntPtr KeyboardTarget(IntPtr hwnd) {
    uint pid;
    var thread = GetWindowThreadProcessId(hwnd, out pid);
    var info = new GUITHREADINFO();
    info.cbSize = Marshal.SizeOf(typeof(GUITHREADINFO));
    if (GetGUIThreadInfo(thread, ref info) && info.hwndFocus != IntPtr.Zero && (info.hwndFocus == hwnd || IsChild(hwnd, info.hwndFocus)))
      return info.hwndFocus;
    if (LastClicked != IntPtr.Zero && IsWindow(LastClicked) && IsChild(hwnd, LastClicked)) return LastClicked;
    return hwnd;
  }

  static bool Extended(ushort vk) {
    return vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 || vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 || vk == 0x2D || vk == 0x2E || vk == VK_LWIN;
  }

  static IntPtr KeyData(ushort vk, bool up, bool alt) {
    uint data = 1 | (MapVirtualKey(vk, 0) << 16);
    if (Extended(vk)) data |= 0x01000000;
    if (alt) data |= 0x20000000;
    if (up) data |= 0xC0000000;
    return new IntPtr(unchecked((int)data));
  }

  static void Mark(byte[] state, ushort vk, byte value) {
    state[vk] = value;
    if (vk == VK_SHIFT) state[0xA0] = value;
    if (vk == VK_CONTROL) state[0xA2] = value;
    if (vk == VK_MENU) state[0xA4] = value;
  }

  static void Press(IntPtr hwnd, ushort key, List<ushort> modifiers) {
    var target = KeyboardTarget(hwnd);
    uint pid;
    var targetThread = GetWindowThreadProcessId(target, out pid);
    var foreground = GetForegroundWindow();
    var sharesUserThread = foreground != IntPtr.Zero && GetWindowThreadProcessId(foreground, out pid) == targetThread;
    var alt = modifiers.Contains(VK_MENU);
    var down = alt ? WM_SYSKEYDOWN : WM_KEYDOWN;
    var up = alt ? WM_SYSKEYUP : WM_KEYUP;
    if (sharesUserThread) {
      IntPtr ignored;
      SendMessageTimeout(target, down, new IntPtr(key), KeyData(key, false, alt), SMTO_ABORTIFHUNG, 2000, out ignored);
      SendMessageTimeout(target, up, new IntPtr(key), KeyData(key, true, alt), SMTO_ABORTIFHUNG, 2000, out ignored);
      return;
    }
    var attached = targetThread != GetCurrentThreadId() && AttachThreadInput(GetCurrentThreadId(), targetThread, true);
    var saved = new byte[256];
    GetKeyboardState(saved);
    try {
      var state = (byte[])saved.Clone();
      foreach (var modifier in new ushort[] { VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN }) Mark(state, modifier, 0);
      foreach (var modifier in modifiers) Mark(state, modifier, 0x80);
      SetKeyboardState(state);
      foreach (var modifier in modifiers) Post(target, modifier == VK_MENU ? WM_SYSKEYDOWN : WM_KEYDOWN, new IntPtr(modifier), KeyData(modifier, false, alt));
      Post(target, down, new IntPtr(key), KeyData(key, false, alt));
      Post(target, up, new IntPtr(key), KeyData(key, true, alt));
      Settle(target);
      Thread.Sleep(30);
      for (var index = modifiers.Count - 1; index >= 0; index--) Post(target, WM_KEYUP, new IntPtr(modifiers[index]), KeyData(modifiers[index], true, false));
      Settle(target);
    } finally {
      SetKeyboardState(saved);
      if (attached) AttachThreadInput(GetCurrentThreadId(), targetThread, false);
    }
  }

  public static string Type(IntPtr hwnd, string text) {
    var info = Usable(hwnd);
    var dropsSurrogates = info.className.StartsWith("Mozilla", StringComparison.OrdinalIgnoreCase);
    var none = new List<ushort>();
    var pending = 0;
    var skipped = 0;
    foreach (char value in text) {
      if (value == '\r') continue;
      if (dropsSurrogates && Char.IsSurrogate(value)) { skipped++; continue; }
      if (value == '\n') { Press(hwnd, 0x0D, none); continue; }
      if (value == '\t') { Press(hwnd, 0x09, none); continue; }
      var target = KeyboardTarget(hwnd);
      Post(target, WM_CHAR, new IntPtr(value), new IntPtr(1));
      if (++pending % 24 == 0) { Settle(target); Thread.Sleep(5); }
    }
    Settle(KeyboardTarget(hwnd));
    return skipped == 0 ? "" : (skipped / 2) + " character(s) outside the Basic Multilingual Plane (emoji and similar) were NOT typed: Firefox drops them from background input.";
  }

  static ushort VirtualKey(string name, List<ushort> modifiers) {
    var key = name.ToLowerInvariant();
    if (key.Length == 1 && key[0] >= 'a' && key[0] <= 'z') return (ushort)Char.ToUpperInvariant(key[0]);
    if (key.Length == 1 && key[0] >= '0' && key[0] <= '9') return (ushort)key[0];
    int fn;
    if (key.StartsWith("f") && Int32.TryParse(key.Substring(1), out fn) && fn >= 1 && fn <= 24) return (ushort)(0x70 + fn - 1);
    switch (key) {
      case "return": case "enter": return 0x0D; case "escape": case "esc": return 0x1B;
      case "tab": return 0x09; case "space": return 0x20; case "backspace": return 0x08;
      case "delete": case "del": return 0x2E; case "insert": return 0x2D; case "home": return 0x24; case "end": return 0x23;
      case "left": case "arrowleft": return 0x25; case "up": case "arrowup": return 0x26;
      case "right": case "arrowright": return 0x27; case "down": case "arrowdown": return 0x28;
      case "plus": case "add": return 0xBB; case "minus": case "subtract": return 0xBD;
      case "page_up": case "pageup": case "prior": return 0x21; case "page_down": case "pagedown": case "next": return 0x22;
    }
    if (name.Length == 1) {
      var mapped = VkKeyScan(name[0]);
      if (mapped != -1) {
        if (((mapped >> 8) & 1) != 0 && !modifiers.Contains(VK_SHIFT)) modifiers.Add(VK_SHIFT);
        return (ushort)(mapped & 0xff);
      }
    }
    throw new ArgumentException("unknown key: " + name);
  }

  public static void KeyCombo(IntPtr hwnd, string spec) {
    Usable(hwnd);
    var parts = spec.Split('+');
    var modifiers = new List<ushort>();
    for (var i = 0; i < parts.Length - 1; i++) {
      switch (parts[i].ToLowerInvariant()) {
        case "ctrl": case "control": modifiers.Add(VK_CONTROL); break;
        case "alt": modifiers.Add(VK_MENU); break;
        case "shift": modifiers.Add(VK_SHIFT); break;
        case "win": case "meta": case "super": case "cmd": modifiers.Add(VK_LWIN); break;
        default: throw new ArgumentException("unknown modifier: " + parts[i]);
      }
    }
    var key = VirtualKey(parts[parts.Length - 1], modifiers);
    Press(hwnd, key, modifiers);
  }

  public static string Scroll(IntPtr hwnd, string direction, int amount, int x, int y) {
    var info = Usable(hwnd);
    if (x < 0 || y < 0 || x >= info.width || y >= info.height) { x = info.width / 2; y = info.height / 2; }
    var horizontal = direction == "left" || direction == "right";
    if (info.className.StartsWith("Mozilla", StringComparison.OrdinalIgnoreCase)) {
      ushort arrow = direction == "up" ? (ushort)0x26 : direction == "down" ? (ushort)0x28 : direction == "left" ? (ushort)0x25 : (ushort)0x27;
      var none = new List<ushort>();
      for (var press = 0; press < amount * 2; press++) Press(hwnd, arrow, none);
      return "Firefox ignores wheel messages unless the real mouse is over it, so " + (amount * 2) + " arrow-key presses were sent instead. " +
             "Arrow keys scroll whatever has keyboard focus: if nothing moved, click an empty part of the page first.";
    }
    POINT client;
    var target = Deepest(hwnd, info.x + x, info.y + y, out client);
    var sign = direction == "up" || direction == "right" ? 1 : -1;
    for (var notch = 0; notch < amount; notch++)
      Post(target, horizontal ? WM_MOUSEHWHEEL : WM_MOUSEWHEEL, new IntPtr(unchecked((int)((uint)(sign * 120) << 16))), Packed(info.x + x, info.y + y));
    Settle(target);
    return "";
  }

  static string Shorten(string text) {
    if (String.IsNullOrEmpty(text)) return "";
    return text.Length > 70 ? text.Substring(0, 70) + "..." : text;
  }

  static bool NamesMatch(string left, string right) {
    if (String.IsNullOrEmpty(left) || String.IsNullOrEmpty(right)) return false;
    if (String.Equals(left, right, StringComparison.OrdinalIgnoreCase)) return true;
    return left.StartsWith(right, StringComparison.OrdinalIgnoreCase) ||
           right.StartsWith(left, StringComparison.OrdinalIgnoreCase);
  }

  static AutomationElement[] Documents(AutomationElement root) {
    try {
      var found = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Document));
      var list = new List<AutomationElement>();
      foreach (AutomationElement document in found) list.Add(document);
      return list.ToArray();
    } catch {
      return new AutomationElement[0];
    }
  }

  static string SelectedTabName(AutomationElement root) {
    try {
      var tabs = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.TabItem));
      foreach (AutomationElement tab in tabs) {
        try {
          object pattern;
          if (!tab.TryGetCurrentPattern(SelectionItemPattern.Pattern, out pattern)) continue;
          if (((SelectionItemPattern)pattern).Current.IsSelected) return tab.Current.Name ?? "";
        } catch {
        }
      }
    } catch {
    }
    return null;
  }

  static AutomationElement PageOf(AutomationElement root, string title) {
    var documents = Documents(root);
    var selected = SelectedTabName(root);
    AutomationElement named = null, largest = null, selectedDocument = null;
    double area = 0;
    foreach (AutomationElement document in documents) {
      string name; System.Windows.Rect rect;
      try { name = document.Current.Name ?? ""; rect = document.Current.BoundingRectangle; } catch { continue; }
      if (selectedDocument == null && selected != null && NamesMatch(name, selected)) selectedDocument = document;
      if (named == null && name.Length > 0 && NamesMatch(name, title)) named = document;
      var size = rect.Width * rect.Height;
      if (size > area) { area = size; largest = document; }
    }
    return selectedDocument ?? named ?? largest ?? (documents.Length > 0 ? documents[0] : null);
  }

  static string PageName(AutomationElement page) {
    if (page == null) return "";
    try { return page.Current.Name ?? ""; } catch { return ""; }
  }

  static string PageMismatch(AutomationElement root, AutomationElement page) {
    if (page == null) return null;
    var selected = SelectedTabName(root);
    if (String.IsNullOrEmpty(selected)) return null;
    var name = PageName(page);
    if (NamesMatch(name, selected)) return null;
    foreach (AutomationElement document in Documents(root))
      if (NamesMatch(PageName(document), selected)) return
        "the window is showing the tab \"" + Shorten(selected) + "\", not the page \"" + Shorten(name) +
        "\"; click that tab by its name first, then repeat";
    return null;
  }

  static AutomationElement FindNamed(AutomationElement root, string target, bool intoDocuments) {
    AutomationElement contains = null;
    var request = ElementRequest(AutomationElementMode.Full);
    request.TreeScope = TreeScope.Element;
    {
      var walker = TreeWalker.ControlViewWalker;
      var stack = new Stack<AutomationElement>();
      stack.Push(root);
      var budget = 4000;
      while (stack.Count > 0 && budget-- > 0) {
        var current = stack.Pop();
        string name = "";
        ControlType type = null;
        try { name = current.Cached.Name ?? ""; type = current.Cached.ControlType; } catch { }
        if (type != null && Array.IndexOf(Actionable, type) >= 0) {
          if (String.Equals(name, target, StringComparison.OrdinalIgnoreCase)) return current;
          if (contains == null && name.IndexOf(target, StringComparison.OrdinalIgnoreCase) >= 0) contains = current;
        }
        try {
          var child = walker.GetFirstChild(current, request);
          while (child != null) {
            if (intoDocuments || type != ControlType.Document) stack.Push(child);
            child = walker.GetNextSibling(child, request);
          }
        } catch {
        }
      }
    }
    return contains;
  }

  static CacheRequest TreeRequest() {
    var request = new CacheRequest();
    request.TreeScope = TreeScope.Element | TreeScope.Descendants;
    request.TreeFilter = Automation.RawViewCondition;
    request.AutomationElementMode = AutomationElementMode.None;
    request.Add(AutomationElement.NameProperty);
    request.Add(AutomationElement.ControlTypeProperty);
    request.Add(ValuePattern.ValueProperty);
    return request;
  }

  static bool Emit(AutomationElement element, AutomationElement parent, StringBuilder text, ref AutomationElement lastParent, int limit) {
    if (text.Length >= limit) return true;
    var type = element.Cached.ControlType;
    var name = element.Cached.Name ?? "";
    if (type == ControlType.Text && name.Length > 0) {
      if (!ReferenceEquals(parent, lastParent) && text.Length > 0) text.Append('\n');
      text.Append(name);
      lastParent = parent;
      return true;
    }
    var wrote = false;
    foreach (AutomationElement child in element.CachedChildren) wrote |= Emit(child, element, text, ref lastParent, limit);
    if (wrote) return true;
    var line = name;
    if (type == ControlType.Edit || type == ControlType.ComboBox) {
      var value = element.GetCachedPropertyValue(ValuePattern.ValueProperty, true) as string;
      if (!String.IsNullOrEmpty(value)) line = name.Length == 0 ? value : name + ": " + value;
    } else if (type == ControlType.Image && name.Length > 0) line = "[image: " + name + "]";
    if (line.Length == 0) return false;
    if (text.Length > 0) text.Append('\n');
    text.Append(line);
    lastParent = null;
    return true;
  }

  public static string ReadText(IntPtr hwnd) {
    var info = Inspect(hwnd);
    var root = AutomationElement.FromHandle(hwnd);
    var page = (PageOf(root, info.title) ?? root).GetUpdatedCache(TreeRequest());
    var text = new StringBuilder();
    AutomationElement lastParent = null;
    const int limit = 100000;
    Emit(page, null, text, ref lastParent, limit);
    var result = text.ToString().Trim();
    if (result.Length == 0) throw new InvalidOperationException("the application exposes no readable text through Windows accessibility; take a screenshot instead");
    if (result.Length >= limit) result = result.Substring(0, limit) + "\n[read_text truncated at " + limit + " characters]";
    return result;
  }

  static readonly ControlType[] Actionable = {
    ControlType.Hyperlink, ControlType.Button, ControlType.Edit, ControlType.CheckBox, ControlType.RadioButton, ControlType.ComboBox,
    ControlType.ListItem, ControlType.TabItem, ControlType.TreeItem, ControlType.DataItem, ControlType.SplitButton
  };

  static CacheRequest ElementRequest(AutomationElementMode mode) {
    var request = new CacheRequest();
    request.AutomationElementMode = mode;
    request.Add(AutomationElement.NameProperty);
    request.Add(AutomationElement.ControlTypeProperty);
    request.Add(AutomationElement.BoundingRectangleProperty);
    request.Add(ValuePattern.ValueProperty);
    return request;
  }

  static void Surround(AutomationElement element, List<AutomationElement> found, CacheRequest request, ref int budget) {
    var child = TreeWalker.ControlViewWalker.GetFirstChild(element, request);
    while (child != null && budget-- > 0) {
      var type = child.Cached.ControlType;
      if (type != ControlType.Document) {
        if (Array.IndexOf(Actionable, type) >= 0) found.Add(child);
        Surround(child, found, request, ref budget);
      }
      child = TreeWalker.ControlViewWalker.GetNextSibling(child, request);
    }
  }

  static bool Nameless(string text) {
    foreach (var value in text) if (Char.IsLetterOrDigit(value)) return false;
    return true;
  }

  public static string Elements(IntPtr hwnd, string match) {
    var info = Usable(hwnd);
    var root = AutomationElement.FromHandle(hwnd);
    var page = PageOf(root, info.title);
    var conditions = new List<Condition>();
    foreach (var type in Actionable) conditions.Add(new PropertyCondition(AutomationElement.ControlTypeProperty, type));
    var found = new List<AutomationElement>();
    if (page != null) { var budget = 4000; Surround(root, found, ElementRequest(AutomationElementMode.Full), ref budget); }
    var outsidePage = found.Count;
    var view = new System.Windows.Rect(info.x, info.y, info.width, info.height);
    var pageView = view;
    if (page != null) {
      var pageBox = page.Current.BoundingRectangle;
      if (!pageBox.IsEmpty) pageView.Intersect(pageBox);
    }
    using (ElementRequest(AutomationElementMode.None).Activate())
      foreach (AutomationElement element in (page ?? root).FindAll(TreeScope.Descendants, new OrCondition(conditions.ToArray()))) found.Add(element);
    var lines = new List<string>();
    var beyond = 0; var hidden = 0;
    const int limit = 150;
    for (var index = 0; index < found.Count; index++) {
      var element = found[index];
      var visible = index < outsidePage ? view : pageView;
      var name = element.Cached.Name ?? "";
      var value = element.GetCachedPropertyValue(ValuePattern.ValueProperty, true) as string ?? "";
      var role = element.Cached.ControlType.ProgrammaticName.Replace("ControlType.", "").ToLowerInvariant();
      if (Nameless(name) && Nameless(value) && role != "edit") continue;
      if (!String.IsNullOrEmpty(match) && name.IndexOf(match, StringComparison.OrdinalIgnoreCase) < 0 && value.IndexOf(match, StringComparison.OrdinalIgnoreCase) < 0) continue;
      var box = element.Cached.BoundingRectangle;
      if (box.IsEmpty || box.Width < 1 || box.Height < 1) { hidden++; continue; }
      if (visible.IsEmpty || !visible.Contains(new System.Windows.Point(box.X + box.Width / 2, box.Y + box.Height / 2))) { hidden++; continue; }
      var centerX = box.X + box.Width / 2 - info.x; var centerY = box.Y + box.Height / 2 - info.y;
      if (lines.Count >= limit) { beyond++; continue; }
      var label = name.Length > 120 ? name.Substring(0, 120) + "..." : name;
      if (value.Length > 0 && value != name) label += " = " + (value.Length > 80 ? value.Substring(0, 80) + "..." : value);
      lines.Add(String.Format(CultureInfo.InvariantCulture, "{0},{1} {2} \"{3}\"",
        Math.Round(centerX * 1000 / info.width), Math.Round(centerY * 1000 / info.height), role, label.Replace("\r", " ").Replace("\n", " ")));
    }
    if (lines.Count == 0)
      return String.IsNullOrEmpty(match)
        ? "No clickable element is exposed inside the window's visible area."
        : "No clickable element matching \"" + match + "\" is inside the window's visible area" + (hidden > 0 ? " (" + hidden + " matching elements are scrolled out of view)." : ".");
    var header = "page \"" + Shorten(PageName(page)) + "\". x,y is the centre on the 0-1000 grid; prefer click target \"name\" over x,y, because a point can land on another tab.";
    var footer = (beyond > 0 ? "\n" + beyond + " more not listed: narrow the list with `match`." : "") +
                 (hidden > 0 ? "\n" + hidden + " further elements are scrolled out of view." : "");
    return header + "\n" + String.Join("\n", lines) + footer;
  }

  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint access, bool inherit, uint pid);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint flags, uint pid);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Module32FirstW(IntPtr snapshot, ref MODULEENTRY32 entry);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern bool Module32NextW(IntPtr snapshot, ref MODULEENTRY32 entry);
  [DllImport("kernel32.dll")] static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, int size, out IntPtr read);
  [DllImport("kernel32.dll")] static extern bool WriteProcessMemory(IntPtr process, IntPtr address, byte[] buffer, int size, out IntPtr written);
  [DllImport("kernel32.dll")] static extern IntPtr VirtualAllocEx(IntPtr process, IntPtr address, IntPtr size, uint type, uint protect);
  [DllImport("kernel32.dll")] static extern bool VirtualProtectEx(IntPtr process, IntPtr address, IntPtr size, uint protect, out uint previous);
  [DllImport("kernel32.dll")] static extern bool FlushInstructionCache(IntPtr process, IntPtr address, IntPtr size);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  [DllImport("ntdll.dll")] static extern int NtQueryInformationProcess(IntPtr process, int infoClass, IntPtr info, int size, out int returned);
  [DllImport("kernel32.dll")] static extern bool IsWow64Process(IntPtr process, out bool wow64);

  static string CommandLineOf(uint pid) {
    var process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return "";
    try {
      int needed;
      NtQueryInformationProcess(process, 60, IntPtr.Zero, 0, out needed);
      if (needed <= 0 || needed > (1 << 20)) return "";
      var buffer = Marshal.AllocHGlobal(needed);
      try {
        if (NtQueryInformationProcess(process, 60, buffer, needed, out needed) != 0) return "";
        var length = (ushort)Marshal.ReadInt16(buffer);
        var text = Marshal.ReadIntPtr(buffer, IntPtr.Size);
        return text == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text, length / 2);
      } finally { Marshal.FreeHGlobal(buffer); }
    } catch { return ""; } finally { CloseHandle(process); }
  }

  static string UnicodeAt(IntPtr process, int length, long address) {
    if (length <= 0 || address == 0) return "";
    return Encoding.Unicode.GetString(ReadBytes(process, address, length));
  }

  static string CwdOf(uint pid) {
    var process = OpenProcess(0x0400 | 0x0010, false, pid);
    if (process == IntPtr.Zero) return "";
    try {
      bool wow64;
      if (!IsWow64Process(process, out wow64)) return "";
      int returned;
      string path;
      var size = IntPtr.Size * 6;
      var info = Marshal.AllocHGlobal(size);
      try {
        if (wow64) {
          if (NtQueryInformationProcess(process, 26, info, IntPtr.Size, out returned) != 0) return "";
          var peb = Marshal.ReadIntPtr(info).ToInt64();
          if (peb == 0) return "";
          long parameters = BitConverter.ToUInt32(ReadBytes(process, peb + 0x10, 4), 0);
          var unicode = ReadBytes(process, parameters + 0x24, 8);
          path = UnicodeAt(process, BitConverter.ToUInt16(unicode, 0), BitConverter.ToUInt32(unicode, 4));
        } else {
          if (NtQueryInformationProcess(process, 0, info, size, out returned) != 0) return "";
          var peb = Marshal.ReadIntPtr(info, IntPtr.Size).ToInt64();
          var parameters = BitConverter.ToInt64(ReadBytes(process, peb + 0x20, 8), 0);
          var unicode = ReadBytes(process, parameters + 0x38, 16);
          path = UnicodeAt(process, BitConverter.ToUInt16(unicode, 0), BitConverter.ToInt64(unicode, 8));
        }
      } finally { Marshal.FreeHGlobal(info); }
      return path.Length > 3 && path.EndsWith("\\") ? path.Substring(0, path.Length - 1) : path;
    } catch { return ""; } finally { CloseHandle(process); }
  }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
  public struct MODULEENTRY32 {
    public uint dwSize, th32ModuleID, th32ProcessID, GlblcntUsage, ProccntUsage;
    public IntPtr modBaseAddr; public uint modBaseSize; public IntPtr hModule;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 256)] public string szModule;
    [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string szExePath;
  }

  public static int[] ClientCenter(IntPtr hwnd) {
    RECT rect;
    if (!GetClientRect(hwnd, out rect)) throw new InvalidOperationException("cannot read the client area");
    var point = new POINT { X = rect.Right / 2, Y = rect.Bottom / 2 };
    if (!ClientToScreen(hwnd, ref point)) throw new InvalidOperationException("cannot map the client area to the screen");
    var awareness = GetAwarenessFromDpiAwarenessContext(GetWindowDpiAwarenessContext(hwnd));
    if (awareness > 1) return new[] { point.X, point.Y };
    uint dpiX = 96, dpiY = 96;
    var monitor = MonitorFromWindow(hwnd, 2);
    if (monitor != IntPtr.Zero) {
      uint x, y;
      if (GetDpiForMonitor(monitor, 0, out x, out y) == 0) { dpiX = x; dpiY = y; }
    }
    var scale = awareness == 0 ? dpiX / 96.0 : ((double)dpiX / Math.Max(1u, GetDpiForSystem()));
    if (scale <= 0 || Math.Abs(scale - 1.0) < 0.01) return new[] { point.X, point.Y };
    return new[] { (int)Math.Round(point.X / scale), (int)Math.Round(point.Y / scale) };
  }

  public static int PidOf(IntPtr hwnd) { uint pid; GetWindowThreadProcessId(hwnd, out pid); return (int)pid; }
  public static IntPtr Open(uint pid) {
    var process = OpenProcess(0x0008 | 0x0010 | 0x0020 | 0x0400, false, pid);
    if (process == IntPtr.Zero) throw new InvalidOperationException("cannot open the process (it may be elevated, protected, or already gone)");
    return process;
  }
  public static void Close(IntPtr process) { CloseHandle(process); }
  public static string MainModule(uint pid, out long baseAddress) {
    var snapshot = CreateToolhelp32Snapshot(0x08 | 0x10, pid);
    if (snapshot == new IntPtr(-1)) throw new InvalidOperationException("cannot list the process modules");
    try {
      var entry = new MODULEENTRY32(); entry.dwSize = (uint)Marshal.SizeOf(typeof(MODULEENTRY32));
      if (!Module32FirstW(snapshot, ref entry)) throw new InvalidOperationException("no module found");
      baseAddress = entry.modBaseAddr.ToInt64();
      return entry.szModule;
    } finally { CloseHandle(snapshot); }
  }
  static byte[] ReadBytes(IntPtr process, long address, int size) {
    var buffer = new byte[size]; IntPtr read;
    if (!ReadProcessMemory(process, new IntPtr(address), buffer, size, out read)) throw new InvalidOperationException("cannot read the process memory");
    return buffer;
  }
  static int I32(byte[] value, int offset) { return BitConverter.ToInt32(value, offset); }
  static string ImportName(IntPtr process, long address) {
    var bytes = ReadBytes(process, address, 128);
    var end = Array.IndexOf(bytes, (byte)0);
    return Encoding.ASCII.GetString(bytes, 0, end < 0 ? bytes.Length : end);
  }
  public static long FindSlot(IntPtr process, long baseAddress, string library, string function, out bool is64) {
    var dos = ReadBytes(process, baseAddress, 0x40);
    var pe = baseAddress + I32(dos, 0x3C);
    var nt = ReadBytes(process, pe, 0x120);
    is64 = (ushort)BitConverter.ToInt16(nt, 24) == 0x20B;
    var directory = 24 + (is64 ? 112 : 96);
    var imports = I32(nt, directory + 8);
    if (imports == 0) return -1;
    for (var descriptor = 0; descriptor < 512; descriptor++) {
      var row = ReadBytes(process, baseAddress + imports + descriptor * 20, 20);
      var nameRva = I32(row, 12); var firstThunk = I32(row, 16); var original = I32(row, 0);
      if (nameRva == 0 && firstThunk == 0) break;
      if (!string.Equals(ImportName(process, baseAddress + nameRva), library, StringComparison.OrdinalIgnoreCase)) continue;
      var size = is64 ? 8 : 4;
      var thunks = baseAddress + (original != 0 ? original : firstThunk);
      for (var index = 0; index < 4096; index++) {
        var entry = ReadBytes(process, thunks + index * size, size);
        var value = is64 ? BitConverter.ToInt64(entry, 0) : BitConverter.ToUInt32(entry, 0);
        if (value == 0) break;
        var ordinal = is64 ? value < 0 : (value & 0x80000000L) != 0;
        if (ordinal) continue;
        if (string.Equals(ImportName(process, baseAddress + value + 2), function, StringComparison.OrdinalIgnoreCase))
          return baseAddress + firstThunk + index * size;
      }
    }
    return -1;
  }
  public static long SlotValue(IntPtr process, long slot) { return BitConverter.ToInt64(ReadBytes(process, slot, 8), 0); }
  public static void PatchSlot(IntPtr process, long slot, long value) {
    uint previous;
    if (!VirtualProtectEx(process, new IntPtr(slot), new IntPtr(8), 0x04, out previous)) throw new InvalidOperationException("cannot make the import writable");
    IntPtr written;
    if (!WriteProcessMemory(process, new IntPtr(slot), BitConverter.GetBytes(value), 8, out written)) throw new InvalidOperationException("cannot write the import");
    uint ignored;
    VirtualProtectEx(process, new IntPtr(slot), new IntPtr(8), previous, out ignored);
    FlushInstructionCache(process, new IntPtr(slot), new IntPtr(8));
  }
  static long Stub(IntPtr process, byte[] code) {
    var address = VirtualAllocEx(process, IntPtr.Zero, new IntPtr(64), 0x3000, 0x40);
    if (address == IntPtr.Zero) throw new InvalidOperationException("cannot allocate a stub in the process");
    IntPtr written;
    if (!WriteProcessMemory(process, address, code, code.Length, out written)) throw new InvalidOperationException("cannot write a stub in the process");
    FlushInstructionCache(process, address, new IntPtr(code.Length));
    return address.ToInt64();
  }
  public static long HwndStub(IntPtr process, long hwnd, bool is64) {
    var code = new byte[is64 ? 11 : 6];
    if (is64) { code[0] = 0x48; code[1] = 0xB8; Buffer.BlockCopy(BitConverter.GetBytes(hwnd), 0, code, 2, 8); code[10] = 0xC3; }
    else { code[0] = 0xB8; Buffer.BlockCopy(BitConverter.GetBytes((uint)hwnd), 0, code, 1, 4); code[5] = 0xC3; }
    return Stub(process, code);
  }
  public static long FlagStub(IntPtr process, int value) {
    var code = new byte[] { 0xB8, 0, 0, 0, 0, 0xC3 };
    Buffer.BlockCopy(BitConverter.GetBytes(value), 0, code, 1, 4);
    return Stub(process, code);
  }
  public static long PointStub(IntPtr process, int x, int y, bool is64) {
    var code = is64
      ? new byte[] { 0xC7, 0x01, 0, 0, 0, 0, 0xC7, 0x41, 0x04, 0, 0, 0, 0, 0xB8, 1, 0, 0, 0, 0xC3 }
      : new byte[] { 0x8B, 0x44, 0x24, 0x04, 0xC7, 0x00, 0, 0, 0, 0, 0xC7, 0x40, 0x04, 0, 0, 0, 0, 0xB8, 1, 0, 0, 0, 0xC3 };
    Buffer.BlockCopy(BitConverter.GetBytes(x), 0, code, is64 ? 2 : 6, 4);
    Buffer.BlockCopy(BitConverter.GetBytes(y), 0, code, is64 ? 9 : 13, 4);
    return Stub(process, code);
  }
}
'@

[NovaWindowsComputer]::DpiAware()

function To-Handle([string]$Value) {
  $parsed = [Int64]::Parse($Value, [Globalization.CultureInfo]::InvariantCulture)
  if ($parsed -le 0) { throw "window handle must be positive" }
  return [IntPtr]::new($parsed)
}

$script:Pointers = @{}

function Save-Pointer([string]$Key, [int]$PointX, [int]$PointY) {
  $script:Pointers[$Key] = @($PointX, $PointY, [NovaWindowsComputer]::LastClicked)
}

function Read-Pointer([string]$Key) {
  $saved = $script:Pointers[$Key]
  if ($null -eq $saved) { return $null }
  [NovaWindowsComputer]::LastClicked = $saved[2]
  return @($saved[0], $saved[1])
}

function Save-Png([Drawing.Bitmap]$Image, [string]$Destination) {
  $directory = [IO.Path]::GetDirectoryName($Destination)
  if ($directory) { [IO.Directory]::CreateDirectory($directory) | Out-Null }
  $Image.Save($Destination, [Drawing.Imaging.ImageFormat]::Png)
}

function Invoke-Input([IntPtr]$Hwnd, [string]$Key, $Spec) {
  switch ([string]$Spec.kind) {
    "move" {
      [NovaWindowsComputer]::Move($Hwnd, [int]$Spec.x, [int]$Spec.y)
      Save-Pointer $Key ([int]$Spec.x) ([int]$Spec.y)
      return "moved"
    }
    "click" {
      if ($null -ne $Spec.x -and $null -ne $Spec.y) { $px = [int]$Spec.x; $py = [int]$Spec.y }
      else {
        $saved = Read-Pointer $Key
        if ($null -eq $saved) { throw "no pointer position is known for this window yet; give x and y" }
        $px = $saved[0]; $py = $saved[1]
      }
      $count = 1
      if ($null -ne $Spec.count) { $count = [int]$Spec.count }
      [NovaWindowsComputer]::Click($Hwnd, $px, $py, [string]$Spec.button, $count, [bool]$Spec.accessibility)
      Save-Pointer $Key $px $py
      return "clicked"
    }
    "invoke" { return [NovaWindowsComputer]::ClickTarget($Hwnd, [string]$Spec.name) }
    "type" {
      Read-Pointer $Key | Out-Null
      $typed = [NovaWindowsComputer]::Type($Hwnd, [string]$Spec.text)
      if ([bool]$Spec.submit) { [NovaWindowsComputer]::KeyCombo($Hwnd, "Return") }
      return $typed
    }
    "key" {
      Read-Pointer $Key | Out-Null
      [NovaWindowsComputer]::KeyCombo($Hwnd, [string]$Spec.keys)
      return "pressed"
    }
    "scroll" {
      $saved = Read-Pointer $Key
      $px = -1; $py = -1
      if ($null -ne $saved) { $px = $saved[0]; $py = $saved[1] }
      return [NovaWindowsComputer]::Scroll($Hwnd, [string]$Spec.direction, [int]$Spec.amount, $px, $py)
    }
    "close" {
      [NovaWindowsComputer]::CloseWindow($Hwnd)
      return "asked the window to close"
    }
    default { throw "unknown input: $($Spec.kind)" }
  }
}

function Invoke-Request($Request) {
  $operation = [string]$Request.op
  $key = [string]$Request.handle
  $acting = $operation -eq "input"
  if ($acting) { [NovaWindowsComputer]::Hold() }
  try {
    switch ($operation) {
      "screen" {
        $screen = [NovaWindowsComputer]::Screen()
        return (@{ x = $screen[0]; y = $screen[1]; width = $screen[2]; height = $screen[3] } | ConvertTo-Json -Compress)
      }
      "windows" { return (ConvertTo-Json -Compress -Depth 3 -InputObject @([NovaWindowsComputer]::List())) }
      "inspect" { return ([NovaWindowsComputer]::Describe((To-Handle $key)) | ConvertTo-Json -Compress) }
      "at" {
        $hwnd = [NovaWindowsComputer]::TopWindowAt([int]$Request.x, [int]$Request.y)
        return (@{ handle = $hwnd.ToInt64().ToString([Globalization.CultureInfo]::InvariantCulture) } | ConvertTo-Json -Compress)
      }
      "capture" {
        if ($key) {
          $hwnd = To-Handle $key
          [NovaWindowsComputer]::Lock()
          try {
            $info = [NovaWindowsComputer]::Usable($hwnd)
            $frame = [NovaWindowsComputer]::Capture($hwnd, $info)
          } finally { [NovaWindowsComputer]::Unlock() }
        } else {
          $frame = [NovaWindowsComputer]::CaptureScreen()
        }
        try {
          $region = $Request.region
          if ($null -ne $region) {
            $rx = [int]$region.x; $ry = [int]$region.y; $rw = [int]$region.width; $rh = [int]$region.height
            if ($rx -lt 0 -or $ry -lt 0 -or $rw -lt 1 -or $rh -lt 1 -or $rx + $rw -gt $frame.Width -or $ry + $rh -gt $frame.Height) { throw "the region lies outside the captured area" }
            $crop = $frame.Clone([Drawing.Rectangle]::new($rx, $ry, $rw, $rh), [Drawing.Imaging.PixelFormat]::Format32bppArgb)
            $frame.Dispose()
            $frame = $crop
          }
          Save-Png $frame ([IO.Path]::GetFullPath([string]$Request.path))
          return (@{ width = $frame.Width; height = $frame.Height; flashed = [NovaWindowsComputer]::Flashed; flashMs = [NovaWindowsComputer]::FlashMs } | ConvertTo-Json -Compress)
        } finally { $frame.Dispose() }
      }
      "input" { return Invoke-Input (To-Handle $key) $key $Request.input }
      "read_text" { return [NovaWindowsComputer]::ReadText((To-Handle $key)) }
      "elements" { return [NovaWindowsComputer]::Elements((To-Handle $key), [string]$Request.match) }
      "assist" {
        $hwnd = To-Handle $key
        $processID = [NovaWindowsComputer]::PidOf($hwnd)
        $folder = Join-Path ([IO.Path]::GetTempPath()) "novaclaw-computer"
        if (-not (Test-Path -LiteralPath $folder)) { [IO.Directory]::CreateDirectory($folder) | Out-Null }
        $stateFile = Join-Path $folder "assist-$processID.csv"
        if (Test-Path -LiteralPath $stateFile) { return "already assisting pid $processID" }
        $base = 0L
        $module = [NovaWindowsComputer]::MainModule([uint32]$processID, [ref]$base)
        $process = [NovaWindowsComputer]::Open([uint32]$processID)
        try {
          $is64 = $false
          [NovaWindowsComputer]::FindSlot($process, $base, "user32.dll", "GetForegroundWindow", [ref]$is64) | Out-Null
          if (-not $is64) { throw "assist is verified for 64-bit targets only; $module is 32-bit" }
          $center = [NovaWindowsComputer]::ClientCenter($hwnd)
          $hooks = @(
            @("GetForegroundWindow", "hwnd"),
            @("GetActiveWindow", "hwnd"),
            @("GetFocus", "hwnd"),
            @("IsWindowVisible", "flag"),
            @("GetCursorPos", "point")
          )
          $rows = @()
          $absent = @()
          foreach ($hook in $hooks) {
            $slot = [NovaWindowsComputer]::FindSlot($process, $base, "user32.dll", $hook[0], [ref]$is64)
            if ($slot -lt 0) { $absent += $hook[0]; continue }
            $original = [NovaWindowsComputer]::SlotValue($process, $slot)
            if ($hook[1] -eq "hwnd") { $stub = [NovaWindowsComputer]::HwndStub($process, $hwnd.ToInt64(), $is64) }
            elseif ($hook[1] -eq "flag") { $stub = [NovaWindowsComputer]::FlagStub($process, 1) }
            else { $stub = [NovaWindowsComputer]::PointStub($process, $center[0], $center[1], $is64) }
            [NovaWindowsComputer]::PatchSlot($process, $slot, $stub)
            $rows += "$($hook[0]),$slot,$original,$stub"
          }
          if ($rows.Count -eq 0) {
            throw "assist cannot help ${module}: it does not import the window-state functions, so it resolves them at runtime and an import patch cannot reach it"
          }
          Set-Content -LiteralPath $stateFile -Value $rows
          $summary = "assisting $module (pid $processID): patched $($rows.Count) import(s)"
          if ($absent.Count -gt 0) { $summary += "; not imported: $($absent -join ', ')" }
          return $summary
        } finally {
          [NovaWindowsComputer]::Close($process)
        }
      }
      "unassist" {
        $hwnd = To-Handle $key
        $processID = [NovaWindowsComputer]::PidOf($hwnd)
        $stateFile = Join-Path (Join-Path ([IO.Path]::GetTempPath()) "novaclaw-computer") "assist-$processID.csv"
        if (-not (Test-Path -LiteralPath $stateFile)) { return "nothing to restore for pid $processID" }
        $rows = Get-Content -LiteralPath $stateFile
        try { $process = [NovaWindowsComputer]::Open([uint32]$processID) }
        catch { Remove-Item -LiteralPath $stateFile -Force; return "the process is gone; nothing to restore" }
        try {
          $count = 0
          foreach ($row in $rows) {
            $parts = $row.Split(',')
            [NovaWindowsComputer]::PatchSlot($process, [long]$parts[1], [long]$parts[2])
            $count++
          }
          Remove-Item -LiteralPath $stateFile -Force
          return "restored $count import(s) in pid $processID"
        } finally {
          [NovaWindowsComputer]::Close($process)
        }
      }
      "assist-restore" {
        $folder = Join-Path ([IO.Path]::GetTempPath()) "novaclaw-computer"
        if (-not (Test-Path -LiteralPath $folder)) { return "nothing to restore" }
        $count = 0
        foreach ($file in (Get-ChildItem -LiteralPath $folder -Filter "assist-*.csv")) {
          $processID = [int]($file.BaseName -replace '^assist-', '')
          $rows = Get-Content -LiteralPath $file.FullName
          try { $process = [NovaWindowsComputer]::Open([uint32]$processID) }
          catch { Remove-Item -LiteralPath $file.FullName -Force; continue }
          try {
            foreach ($row in $rows) {
              $parts = $row.Split(',')
              [NovaWindowsComputer]::PatchSlot($process, [long]$parts[1], [long]$parts[2])
            }
          } finally { [NovaWindowsComputer]::Close($process) }
          Remove-Item -LiteralPath $file.FullName -Force
          $count++
        }
        return "restored $count stale assist session(s)"
      }
      default { throw "unknown operation: $operation" }
    }
  } finally {
    if ($acting) { try { [NovaWindowsComputer]::Release((To-Handle $key)) } catch { } }
  }
}

[Console]::Out.WriteLine('{"ready":true}')
[Console]::Out.Flush()
while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  if ($line.Trim().Length -eq 0) { continue }
  $id = $null
  try {
    $request = ConvertFrom-Json -InputObject $line
    $id = $request.id
    $output = @(Invoke-Request $request | ForEach-Object { [string]$_ }) -join "`n"
    $reply = @{ id = $id; ok = $true; output = $output }
  } catch {
    $failure = $_.Exception
    while ($failure.InnerException) { $failure = $failure.InnerException }
    $reply = @{ id = $id; ok = $false; error = $failure.Message }
  }
  [Console]::Out.WriteLine((ConvertTo-Json -Compress -InputObject $reply))
  [Console]::Out.Flush()
}

} catch {
  $failure = $_.Exception
  while ($failure.InnerException) { $failure = $failure.InnerException }
  [Console]::Error.WriteLine($failure.Message)
  exit 1
}
