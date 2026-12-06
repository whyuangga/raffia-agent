/**
 * Kendali PC, tahap 3a: read and operate other apps' windows through Windows UI Automation.
 *
 * One small PowerShell script (Windows PowerShell 5.1 ships with every Windows 10/11) does the work. It is written
 * once to a temp file and started with `-File <script> <base64 JSON>`: the request (window handle, element path,
 * text to type…) travels as base64 data, so nothing the model writes ever becomes PowerShell code.
 *
 * Everything that can be decided without Windows lives here as plain functions (and is unit-tested):
 * key names → SendKeys, risky-step rules, blocked apps, password / OTP fields, the element list the model reads.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync, existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";

// ---------- PowerShell side ----------

/**
 * The UI Automation script. Pure ASCII (Windows PowerShell reads BOM-less files in the ANSI code page; the file is
 * written with a BOM anyway). Ops: list, read, click, type, keys, focus (3a); scroll, drag, wait (3b). Always prints
 * one JSON object. With `shot` set, steps also return a small JPEG of the window for the live view (never for a
 * blocked window, never sent to the model).
 */
export const UIA_SCRIPT = String.raw`
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
function Out-Json($o) { [Console]::Out.Write(($o | ConvertTo-Json -Depth 8 -Compress)) }
function Fail([string]$code, [string]$msg) { throw ('RAFFIA|' + $code + '|' + $msg) }
try {
  $req = [System.Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([string]$args[0])) | ConvertFrom-Json
} catch { Out-Json @{ ok = $false; error = 'bad_request'; message = [string]$_ }; exit 0 }

try {
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -AssemblyName WindowsBase
Add-Type -AssemblyName System.Windows.Forms
if (-not ('RaffiaWin' -as [type])) {
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
public static class RaffiaWin {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int n);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("kernel32.dll")] public static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, uint x, uint y, uint d, UIntPtr e);
  [DllImport("user32.dll")] public static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);
  public static bool Activate(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return true;
    uint p;
    uint fgThread = GetWindowThreadProcessId(fg, out p);
    uint me = GetCurrentThreadId();
    bool attached = false;
    if (fgThread != 0 && fgThread != me) attached = AttachThreadInput(me, fgThread, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (attached) AttachThreadInput(me, fgThread, false);
    if (GetForegroundWindow() != h) {
      keybd_event(0x12, 0, 0, UIntPtr.Zero);
      keybd_event(0x12, 0, 2, UIntPtr.Zero);
      SetForegroundWindow(h);
    }
    System.Threading.Thread.Sleep(120);
    return GetForegroundWindow() == h;
  }
  public static void Click(int x, int y, bool dbl) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(40);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    if (dbl) {
      System.Threading.Thread.Sleep(70);
      mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
      mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
    }
  }
  public static void RightClick(int x, int y) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(40);
    mouse_event(0x0008, 0, 0, 0, UIntPtr.Zero);
    mouse_event(0x0010, 0, 0, 0, UIntPtr.Zero);
  }
  // Mouse wheel: one notch = 120; vertical positive = up, horizontal positive = right
  public static void Wheel(int x, int y, int delta, bool horizontal, int notches) {
    SetCursorPos(x, y);
    System.Threading.Thread.Sleep(40);
    for (int i = 0; i < notches; i++) {
      mouse_event(horizontal ? 0x01000u : 0x0800u, 0, 0, unchecked((uint)delta), UIntPtr.Zero);
      System.Threading.Thread.Sleep(50);
    }
  }
  // Press, move in small steps (apps only start a drag after the mouse moved a bit), release
  public static void Drag(int x1, int y1, int x2, int y2) {
    SetCursorPos(x1, y1);
    System.Threading.Thread.Sleep(60);
    mouse_event(0x0002, 0, 0, 0, UIntPtr.Zero);
    System.Threading.Thread.Sleep(150);
    for (int i = 1; i <= 15; i++) {
      SetCursorPos(x1 + (x2 - x1) * i / 15, y1 + (y2 - y1) * i / 15);
      System.Threading.Thread.Sleep(25);
    }
    System.Threading.Thread.Sleep(200);
    mouse_event(0x0004, 0, 0, 0, UIntPtr.Zero);
  }
  public static uint PidOf(IntPtr h) { uint p; GetWindowThreadProcessId(h, out p); return p; }
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X; public int Y; }
  [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(POINT p);
  [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr h, uint flags);
  // The top-level window under a screen point (0 = none)
  public static long RootAt(int x, int y) {
    POINT p; p.X = x; p.Y = y;
    IntPtr w = WindowFromPoint(p);
    if (w == IntPtr.Zero) return 0;
    return GetAncestor(w, 2).ToInt64();
  }
  public static int[] Rect(IntPtr h) {
    RECT r;
    if (!GetWindowRect(h, out r)) return null;
    return new int[] { r.Left, r.Top, r.Right, r.Bottom };
  }
  static string Jpeg(Bitmap b, long quality) {
    ImageCodecInfo jpeg = null;
    foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) { if (c.MimeType == "image/jpeg") jpeg = c; }
    if (jpeg == null) return null;
    using (EncoderParameters ep = new EncoderParameters(1)) {
      ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, quality);
      using (MemoryStream ms = new MemoryStream()) {
        b.Save(ms, jpeg, ep);
        return Convert.ToBase64String(ms.ToArray());
      }
    }
  }
  // Tahap 4 (vision models): the window's picture with a numbered box over each element (boxes = x, y, w, h, number
  // in picture pixels) and a dashed coordinate grid every grid picture pixels, labelled at the top and left edge
  public static string MarkedShot(IntPtr h, double scale, int[] boxes, int grid, long quality) {
    RECT r;
    if (IsIconic(h) || !GetWindowRect(h, out r)) return null;
    int w = r.Right - r.Left, ht = r.Bottom - r.Top;
    if (w < 8 || ht < 8 || w > 10000 || ht > 10000) return null;
    using (Bitmap full = new Bitmap(w, ht)) {
      using (Graphics g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc();
        bool ok = PrintWindow(h, dc, 2);
        g.ReleaseHdc(dc);
        if (!ok) return null;
      }
      int nw = Math.Max(1, (int)(w * scale)), nh = Math.Max(1, (int)(ht * scale));
      using (Bitmap pic = new Bitmap(nw, nh)) {
        using (Graphics g2 = Graphics.FromImage(pic)) {
          g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g2.DrawImage(full, 0, 0, nw, nh);
          g2.SmoothingMode = SmoothingMode.AntiAlias;
          if (grid > 0) {
            using (Pen gp = new Pen(Color.FromArgb(160, 230, 30, 30), 1))
            using (Font gf = new Font("Arial", 10, FontStyle.Bold, GraphicsUnit.Pixel))
            using (SolidBrush gt = new SolidBrush(Color.FromArgb(230, 200, 20, 20)))
            using (SolidBrush gb = new SolidBrush(Color.FromArgb(200, 255, 255, 255))) {
              gp.DashStyle = DashStyle.Dash;
              for (int x = grid; x < nw; x += grid) {
                g2.DrawLine(gp, x, 0, x, nh);
                string s = x.ToString();
                SizeF z = g2.MeasureString(s, gf);
                g2.FillRectangle(gb, x + 1, 1, z.Width, z.Height);
                g2.DrawString(s, gf, gt, x + 1, 1);
              }
              for (int y = grid; y < nh; y += grid) {
                g2.DrawLine(gp, 0, y, nw, y);
                string s = y.ToString();
                SizeF z = g2.MeasureString(s, gf);
                g2.FillRectangle(gb, 1, y + 1, z.Width, z.Height);
                g2.DrawString(s, gf, gt, 1, y + 1);
              }
            }
          }
          if (boxes != null) {
            using (Pen bp = new Pen(Color.FromArgb(230, 20, 110, 230), 2))
            using (Font bf = new Font("Arial", 11, FontStyle.Bold, GraphicsUnit.Pixel))
            using (SolidBrush lb = new SolidBrush(Color.FromArgb(235, 20, 110, 230)))
            using (SolidBrush wt = new SolidBrush(Color.White)) {
              for (int i = 0; i + 4 < boxes.Length; i += 5) {
                int bx = boxes[i], by = boxes[i + 1], bw = Math.Max(1, boxes[i + 2]), bh = Math.Max(1, boxes[i + 3]);
                g2.DrawRectangle(bp, bx, by, bw, bh);
                string s = boxes[i + 4].ToString();
                SizeF z = g2.MeasureString(s, bf);
                float ly = by - z.Height;
                if (ly < 0) ly = by;
                g2.FillRectangle(lb, bx, ly, z.Width, z.Height);
                g2.DrawString(s, bf, wt, bx, ly);
              }
            }
          }
        }
        return Jpeg(pic, quality);
      }
    }
  }
  // The window's own picture (PrintWindow: also when other windows cover it), scaled down to a small JPEG
  public static string Shot(IntPtr h, int maxW) {
    RECT r;
    if (IsIconic(h) || !GetWindowRect(h, out r)) return null;
    int w = r.Right - r.Left, ht = r.Bottom - r.Top;
    if (w < 8 || ht < 8 || w > 10000 || ht > 10000) return null;
    using (Bitmap full = new Bitmap(w, ht)) {
      using (Graphics g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc();
        bool ok = PrintWindow(h, dc, 2);
        g.ReleaseHdc(dc);
        if (!ok) return null;
      }
      double s = Math.Min(1.0, (double)maxW / w);
      int nw = Math.Max(1, (int)(w * s)), nh = Math.Max(1, (int)(ht * s));
      using (Bitmap small = new Bitmap(nw, nh)) {
        using (Graphics g2 = Graphics.FromImage(small)) {
          g2.InterpolationMode = InterpolationMode.HighQualityBicubic;
          g2.DrawImage(full, 0, 0, nw, nh);
        }
        ImageCodecInfo jpeg = null;
        foreach (ImageCodecInfo c in ImageCodecInfo.GetImageEncoders()) { if (c.MimeType == "image/jpeg") jpeg = c; }
        if (jpeg == null) return null;
        using (EncoderParameters ep = new EncoderParameters(1)) {
          ep.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 60L);
          using (MemoryStream ms = new MemoryStream()) {
            small.Save(ms, jpeg, ep);
            return Convert.ToBase64String(ms.ToArray());
          }
        }
      }
    }
  }
}
'@
}
[void][RaffiaWin]::SetProcessDPIAware()
} catch { Out-Json @{ ok = $false; error = 'uia_unavailable'; message = [string]$_ }; exit 0 }

$AE = [System.Windows.Automation.AutomationElement]
$walker = [System.Windows.Automation.TreeWalker]::ControlViewWalker
$ACTIONABLE = @('Button','CheckBox','ComboBox','Edit','Hyperlink','ListItem','MenuItem','RadioButton','Slider','Spinner','SplitButton','TabItem','TreeItem','DataItem','Document','HeaderItem')
$SHELL_CLASSES = @('Shell_TrayWnd','Shell_SecondaryTrayWnd','Progman','WorkerW')
$procNames = @{}

function Get-Cursor { $p = [System.Windows.Forms.Cursor]::Position; @{ x = $p.X; y = $p.Y } }
function Type-Of($el) { $el.Current.ControlType.ProgrammaticName -replace '^ControlType\.', '' }
function Proc-Name([int]$id) {
  if (-not $procNames.ContainsKey($id)) {
    $n = ''
    try { $n = (Get-Process -Id $id -ErrorAction Stop).ProcessName } catch {}
    $procNames[$id] = $n
  }
  $procNames[$id]
}
function Norm([string]$s) { (' ' + (($s.ToLowerInvariant()) -replace '[^\p{L}\p{N}]+', ' ').Trim() + ' ') }
function Win-Info($w) {
  $c = $w.Current
  $h = [int64]$c.NativeWindowHandle
  $fg = [RaffiaWin]::GetForegroundWindow().ToInt64()
  @{ hwnd = $h; title = [string]$c.Name; process = (Proc-Name $c.ProcessId); procId = $c.ProcessId; cls = [string]$c.ClassName; focused = ($h -eq $fg); minimized = [RaffiaWin]::IsIconic([IntPtr]$h) }
}
# Blocked windows (the agent's own app, sign-in prompts, web browsers, bank apps, password managers): never read or touched
function Deny-Reason($info) {
  $d = $req.deny
  if ($null -eq $d) { return $null }
  if (@($d.pids) -contains [int]$info.procId) { return 'self' }
  $p = Norm $info.process
  foreach ($n in @($d.system)) { if ($p -eq (' ' + $n + ' ')) { return 'system' } }
  foreach ($n in @($d.browsers)) { if ($p -eq (' ' + $n + ' ')) { return 'browser' } }
  $t = Norm $info.title
  foreach ($n in @($d.names)) {
    if ($p -eq (' ' + $n + ' ')) { return 'blocked' }
    if ($t.Contains(' ' + $n + ' ')) { return 'blocked' }
  }
  return $null
}
function Get-Window([int64]$hwnd) {
  if ($hwnd -eq 0) { $hwnd = [RaffiaWin]::GetForegroundWindow().ToInt64() }
  if (-not [RaffiaWin]::IsWindow([IntPtr]$hwnd)) { Fail 'window_gone' 'window not found' }
  $w = $null
  try { $w = $AE::FromHandle([IntPtr]$hwnd) } catch {}
  if ($null -eq $w) { Fail 'window_gone' 'window not found' }
  $info = Win-Info $w
  $why = Deny-Reason $info
  if ($why) { Fail ('blocked_' + $why) ([string]$info.process) }
  @{ el = $w; info = $info }
}
function Find-ByPath($win, [string]$p) {
  $el = $win
  if (-not $p) { return $win }
  foreach ($seg in $p.Split('.')) {
    $n = [int]$seg
    $ch = $walker.GetFirstChild($el)
    for ($k = 0; $k -lt $n -and $null -ne $ch; $k++) { $ch = $walker.GetNextSibling($ch) }
    if ($null -eq $ch) { return $null }
    $el = $ch
  }
  $el
}
function Same-Element($el, $t) { ((Type-Of $el) -eq [string]$t.type) -and ([string]$el.Current.Name -eq [string]$t.name) }
# The element the model picked: same place in the tree, else the one element with the same id / name and type.
# A path "@<hwnd>/0.1" is inside a pop-up menu of the same app (right-click menus are windows of their own).
function Resolve-Target($win, $t) {
  $root = $win
  $p = [string]$t.path
  if ($p.StartsWith('@')) {
    $cut = $p.IndexOf('/')
    if ($cut -lt 2) { Fail 'stale' 'element not found' }
    $ph = [int64]$p.Substring(1, $cut - 1)
    $p = $p.Substring($cut + 1)
    $root = $null
    if ([RaffiaWin]::IsWindow([IntPtr]$ph)) { try { $root = $AE::FromHandle([IntPtr]$ph) } catch {} }
    if ($null -eq $root -or $root.Current.ProcessId -ne $win.Current.ProcessId) { Fail 'stale' 'the menu has closed' }
  }
  $el = Find-ByPath $root $p
  if ($null -ne $el -and (Same-Element $el $t)) { return $el }
  $prop = $null; $val = $null
  if ($t.aid) { $prop = $AE::AutomationIdProperty; $val = [string]$t.aid }
  elseif ($t.name) { $prop = $AE::NameProperty; $val = [string]$t.name }
  if ($null -ne $prop) {
    $cond = [System.Windows.Automation.PropertyCondition]::new($prop, $val)
    $found = @($root.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond) | Where-Object { Same-Element $_ $t })
    if ($found.Count -eq 1) { return $found[0] }
  }
  Fail 'stale' 'element not found'
}
function Contains-Element($outer, $inner) {
  $x = $inner
  for ($i = 0; $i -lt 60 -and $null -ne $x; $i++) {
    if ([System.Windows.Automation.Automation]::Compare($x, $outer)) { return $true }
    $x = $walker.GetParent($x)
  }
  $false
}
function Point-Of($el) {
  try { return $el.GetClickablePoint() } catch {}
  $r = $el.Current.BoundingRectangle
  if ($r.IsEmpty -or $r.Width -le 0 -or $r.Height -le 0) { return $null }
  [System.Windows.Point]::new($r.X + $r.Width / 2, $r.Y + $r.Height / 2)
}
function Try-Patterns($el) {
  $P = [System.Windows.Automation.InvokePattern]::Pattern
  try { $el.GetCurrentPattern($P).Invoke(); return 'invoke' } catch {}
  try { $el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle(); return 'toggle' } catch {}
  try { $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select(); return 'select' } catch {}
  try {
    $ec = $el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern)
    if ($ec.Current.ExpandCollapseState -eq [System.Windows.Automation.ExpandCollapseState]::Collapsed) { $ec.Expand() } else { $ec.Collapse() }
    return 'expand'
  } catch {}
  $null
}
# Open pop-ups of the same app: right-click menus (#32768), drop-downs, WPF / XAML pop-ups
function Get-Popups($win) {
  $c0 = $win.Current
  $all = $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
  foreach ($p in $all) {
    try {
      $c = $p.Current
      if ($c.NativeWindowHandle -eq 0 -or $c.NativeWindowHandle -eq $c0.NativeWindowHandle -or $c.ProcessId -ne $c0.ProcessId -or $c.IsOffscreen) { continue }
      $cls = [string]$c.ClassName
      if (($cls -eq '#32768') -or ((Type-Of $p) -eq 'Menu') -or ($cls -match 'Popup|DropDown|ComboLBox')) { $p }
    } catch {}
  }
}
function Scroll-Of($el, [bool]$vert) {
  try {
    $s = $el.GetCurrentPattern([System.Windows.Automation.ScrollPattern]::Pattern)
    if ($vert -and $s.Current.VerticallyScrollable) { return $s }
    if (-not $vert -and $s.Current.HorizontallyScrollable) { return $s }
  } catch {}
  $null
}
function Scroll-Pos($s, [bool]$vert) {
  try { if ($vert) { return [double]$s.Current.VerticalScrollPercent } else { return [double]$s.Current.HorizontalScrollPercent } } catch {}
  $null
}
# Live view picture (only when asked; the window was already checked against the deny list)
function Shot-Of([int64]$h) {
  if (-not $req.shot -or $h -eq 0) { return $null }
  try { return [RaffiaWin]::Shot([IntPtr]$h, [int]$req.shot) } catch { return $null }
}
# Tahap 4: a point on the vision screenshot -> the screen, only while the window has not moved or changed size
function Point-At($w, $at) {
  $g = $req.geom
  if ($null -eq $g -or $null -eq $at) { Fail 'no_geom' 'no screenshot' }
  $h = [IntPtr][int64]$w.info.hwnd
  $r = [RaffiaWin]::Rect($h)
  if ($null -eq $r) { Fail 'window_gone' 'window not found' }
  $gr = @($g.rect)
  if ($gr.Count -ne 4 -or [int]$r[0] -ne [int]$gr[0] -or [int]$r[1] -ne [int]$gr[1] -or [int]$r[2] -ne [int]$gr[2] -or [int]$r[3] -ne [int]$gr[3]) { Fail 'moved' 'the window moved or changed size' }
  $s = [double]$g.scale
  if ($s -le 0) { Fail 'no_geom' 'bad scale' }
  $sx = [int][Math]::Round([int]$r[0] + [double]$at.x / $s)
  $sy = [int][Math]::Round([int]$r[1] + [double]$at.y / $s)
  if ($sx -lt [int]$r[0] -or $sx -ge [int]$r[2] -or $sy -lt [int]$r[1] -or $sy -ge [int]$r[3]) { Fail 'outside' 'the point is outside the window' }
  @{ x = $sx; y = $sy }
}
# The top-level window under the point must be this window or another window of the same app (its menu / dialog)
function Point-Owner($w, $pt) {
  $mine = [int64]$w.info.hwnd
  $root = [RaffiaWin]::RootAt([int]$pt.x, [int]$pt.y)
  if ($root -eq $mine) { return }
  if ($root -ne 0 -and [RaffiaWin]::PidOf([IntPtr]$root) -eq [RaffiaWin]::PidOf([IntPtr]$mine)) { return }
  $what = ''
  try {
    $info = Win-Info ($AE::FromHandle([IntPtr]$root))
    $why = Deny-Reason $info
    $what = if ($why) { 'blocked:' + $why } else { [string]$info.process }
  } catch {}
  Fail 'covered' $what
}
function Has-Focus($el) {
  $f = $null
  try { $f = $AE::FocusedElement } catch {}
  if ($null -eq $f) { return $false }
  Contains-Element $el $f
}
function Describe-Item($el, [string]$p) {
  $c = $el.Current
  $type = Type-Of $el
  $r = $c.BoundingRectangle
  $item = [ordered]@{ path = $p; type = $type; name = [string]$c.Name; aid = [string]$c.AutomationId; enabled = $c.IsEnabled; focused = $c.HasKeyboardFocus; password = $c.IsPassword }
  if (-not $r.IsEmpty) { $item.rect = @([int]$r.X, [int]$r.Y, [int]$r.Width, [int]$r.Height) }
  if (-not $c.IsPassword -and @('Edit','ComboBox','Document','Spinner','Slider','DataItem','ListItem','TreeItem') -contains $type) {
    try {
      $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
      $item.value = [string]$vp.Current.Value
      $item.readonly = $vp.Current.IsReadOnly
    } catch {
      if ($type -eq 'Document' -or $type -eq 'Edit') {
        try { $item.value = [string]$el.GetCurrentPattern([System.Windows.Automation.TextPattern]::Pattern).DocumentRange.GetText(4000) } catch {}
      }
    }
    if ($null -ne $item.value -and $item.value.Length -gt [int]$req.maxValue) { $item.value = $item.value.Substring(0, [int]$req.maxValue); $item.cut = $true }
  }
  if (@('CheckBox','RadioButton','Button','MenuItem','ListItem','TreeItem') -contains $type) {
    try { $item.toggle = [string]$el.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Current.ToggleState } catch {}
  }
  if (@('ListItem','TabItem','RadioButton','TreeItem','DataItem') -contains $type) {
    try { $item.selected = $el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Current.IsSelected } catch {}
  }
  if (@('ComboBox','MenuItem','TreeItem','SplitButton') -contains $type) {
    try { $item.expanded = [string]$el.GetCurrentPattern([System.Windows.Automation.ExpandCollapsePattern]::Pattern).Current.ExpandCollapseState } catch {}
  }
  $item
}
$script:cut = $false
$script:visited = 0
$sw = [Diagnostics.Stopwatch]::StartNew()
$items = New-Object System.Collections.ArrayList
function Walk($el, [string]$p, [int]$depth) {
  if ($depth -gt 40) { $script:cut = $true; return }
  $child = $walker.GetFirstChild($el)
  $i = 0
  while ($null -ne $child) {
    if ($script:visited -ge [int]$req.maxVisit -or $sw.ElapsedMilliseconds -gt [int]$req.maxMs -or $items.Count -ge [int]$req.maxItems) { $script:cut = $true; return }
    $script:visited++
    $cp = if ($p) { $p + '.' + $i } else { [string]$i }
    # An element can vanish while it is read (menus closing, lists updating): skip it, keep the rest
    try {
      if (-not $child.Current.IsOffscreen) {
        $type = Type-Of $child
        if (($ACTIONABLE -contains $type) -or ($type -eq 'Text' -and $child.Current.Name)) { [void]$items.Add((Describe-Item $child $cp)) }
        if ($type -ne 'Document' -or -not $req.skipDocChildren) { Walk $child $cp ($depth + 1) }
      }
    } catch {}
    try { $child = $walker.GetNextSibling($child) } catch { $child = $null }
    $i++
  }
}
function Read-All($win) {
  $n = 0
  foreach ($p in @(Get-Popups $win)) {
    $start = $items.Count
    $ph = [int64]$p.Current.NativeWindowHandle
    Walk $p '' 0
    for ($k = $start; $k -lt $items.Count; $k++) { $items[$k].path = '@' + $ph + '/' + $items[$k].path; $items[$k].popup = $true }
    $n++
  }
  Walk $win '' 0
  $n
}
function Prev-Moved {
  if (-not $req.watch -or $null -eq $req.prev) { return $false }
  $c = Get-Cursor
  ([Math]::Abs($c.x - [int]$req.prev.x) + [Math]::Abs($c.y - [int]$req.prev.y)) -gt [int]$req.watch
}
function After-Info {
  Start-Sleep -Milliseconds ([int]$req.settleMs)
  $fgh = [RaffiaWin]::GetForegroundWindow().ToInt64()
  $fg = $null
  try {
    $info = Win-Info ($AE::FromHandle([IntPtr]$fgh))
    $why = Deny-Reason $info
    $fg = if ($why) { @{ hwnd = $fgh; blocked = $why; process = $info.process } } else { @{ hwnd = $fgh; title = $info.title; process = $info.process } }
  } catch {}
  $alive = [RaffiaWin]::IsWindow([IntPtr][int64]$req.hwnd)
  # The picture: a dialog of the same app in front (e.g. Save As), else the window itself
  $shot = $null
  if ($req.shot) {
    $sh = 0
    if ($null -ne $fg -and -not $fg.blocked -and $alive -and [RaffiaWin]::PidOf([IntPtr]$fgh) -eq [RaffiaWin]::PidOf([IntPtr][int64]$req.hwnd)) { $sh = $fgh }
    elseif ($alive) { $sh = [int64]$req.hwnd }
    $shot = Shot-Of $sh
  }
  @{ cursor = (Get-Cursor); foreground = $fg; windowAlive = $alive; shot = $shot }
}

try {
  switch ([string]$req.op) {
    'list' {
      $wins = New-Object System.Collections.ArrayList
      $all = $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)
      foreach ($w in $all) {
        try {
          $c = $w.Current
          if (-not $c.Name -or $c.NativeWindowHandle -eq 0 -or ($SHELL_CLASSES -contains $c.ClassName)) { continue }
          $info = Win-Info $w
          $why = Deny-Reason $info
          if ($why) { $info.title = ''; $info.blocked = $why }
          [void]$wins.Add($info)
        } catch {}
      }
      Out-Json @{ ok = $true; windows = @($wins); cursor = (Get-Cursor) }
    }
    'read' {
      $w = Get-Window ([int64]$req.hwnd)
      $pops = Read-All $w.el
      Out-Json @{ ok = $true; window = $w.info; items = @($items); cut = $script:cut; visited = $script:visited; popups = $pops; cursor = (Get-Cursor); shot = (Shot-Of $w.info.hwnd) }
    }
    'snap' {
      $w = Get-Window ([int64]$req.hwnd)
      $h = [IntPtr][int64]$w.info.hwnd
      # A minimized window has no picture: show it again without taking the keyboard focus
      if ([RaffiaWin]::IsIconic($h)) { [void][RaffiaWin]::ShowWindow($h, 4); Start-Sleep -Milliseconds 300 }
      $pops = Read-All $w.el
      $r = [RaffiaWin]::Rect($h)
      if ($null -eq $r) { Fail 'window_gone' 'window not found' }
      $ww = [int]$r[2] - [int]$r[0]
      $wh = [int]$r[3] - [int]$r[1]
      if ($ww -lt 8 -or $wh -lt 8) { Fail 'no_picture' 'the window has no size' }
      $s = [Math]::Min(1.0, [Math]::Min([double]$req.maxW / $ww, [double]$req.maxH / $wh))
      $pw = [int][Math]::Floor($ww * $s)
      $ph = [int][Math]::Floor($wh * $s)
      $boxes = New-Object System.Collections.Generic.List[int]
      for ($k = 0; $k -lt $items.Count; $k++) {
        $it = $items[$k]
        # Menus are windows of their own (not in this picture): listed, but not boxed
        if ($it.popup -or $null -eq $it.rect) { continue }
        $rc = @($it.rect)
        $bx = [int](([int]$rc[0] - [int]$r[0]) * $s)
        $by = [int](([int]$rc[1] - [int]$r[1]) * $s)
        $bw = [int]([int]$rc[2] * $s)
        $bh = [int]([int]$rc[3] * $s)
        if ($bx + $bw -le 0 -or $by + $bh -le 0 -or $bx -ge $pw -or $by -ge $ph) { continue }
        $boxes.Add($bx); $boxes.Add($by); $boxes.Add($bw); $boxes.Add($bh); $boxes.Add($k + 1)
      }
      $img = [RaffiaWin]::MarkedShot($h, $s, $boxes.ToArray(), [int]$req.grid, [int64]$req.quality)
      if ($null -eq $img) { Fail 'no_picture' 'the window could not be pictured' }
      Out-Json @{ ok = $true; window = $w.info; items = @($items); cut = $script:cut; visited = $script:visited; popups = $pops; image = $img; rect = @($r); scale = $s; width = $pw; height = $ph; cursor = (Get-Cursor) }
    }
    'point' {
      $w = Get-Window ([int64]$req.hwnd)
      $pt = Point-At $w $req.at
      Point-Owner $w $pt
      $el = $null
      try {
        $hit = $AE::FromPoint([System.Windows.Point]::new([double]$pt.x, [double]$pt.y))
        if ($null -ne $hit) { $el = @{ type = (Type-Of $hit); name = [string]$hit.Current.Name; password = $hit.Current.IsPassword } }
      } catch {}
      Out-Json @{ ok = $true; screen = $pt; element = $el; cursor = (Get-Cursor) }
    }
    'focus' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $ok = [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)
      if (-not $ok) { Fail 'no_focus' 'could not bring the window to the front' }
      $a = After-Info
      Out-Json @{ ok = $true; window = $w.info; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    'click' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $right = ([string]$req.button -eq 'right')
      if ($null -ne $req.at) {
        if (-not [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) { Fail 'no_focus' 'could not bring the window to the front' }
        $pt = Point-At $w $req.at
        Point-Owner $w $pt
        if ($right) { [RaffiaWin]::RightClick([int]$pt.x, [int]$pt.y) } else { [RaffiaWin]::Click([int]$pt.x, [int]$pt.y, [bool]$req.double) }
        $a = After-Info
        Out-Json @{ ok = $true; how = 'point'; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
        break
      }
      $el = Resolve-Target $w.el $req.target
      if (-not $el.Current.IsEnabled) { Fail 'disabled' 'element is disabled' }
      $how = $null
      # An item of an open menu: bringing the window to the front would close the menu
      $inMenu = ([string]$req.target.path).StartsWith('@')
      $front = if ($inMenu) { $true } else { [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd) }
      $pt = Point-Of $el
      if ($front -and $null -ne $pt) {
        $hit = $null
        try { $hit = $AE::FromPoint($pt) } catch {}
        if ($null -ne $hit -and ((Contains-Element $el $hit) -or (Contains-Element $hit $el))) {
          if ($right) { [RaffiaWin]::RightClick([int]$pt.X, [int]$pt.Y) } else { [RaffiaWin]::Click([int]$pt.X, [int]$pt.Y, [bool]$req.double) }
          $how = 'mouse'
        }
      }
      # Covered: the menu key (Shift+F10) on the focused element opens the same menu
      if ($null -eq $how -and $right -and $front -and -not $inMenu) {
        try { $el.SetFocus() } catch {}
        Start-Sleep -Milliseconds 60
        if (Has-Focus $el) { [System.Windows.Forms.SendKeys]::SendWait('+{F10}'); $how = 'keys' }
      }
      if ($null -eq $how -and -not $req.double -and -not $right) { $how = Try-Patterns $el }
      if ($null -eq $how) { Fail 'not_clickable' 'element is covered or cannot be clicked' }
      $a = After-Info
      Out-Json @{ ok = $true; how = $how; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    'type' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $el = Resolve-Target $w.el $req.target
      if ($el.Current.IsPassword) { Fail 'password' 'password field' }
      if (-not $el.Current.IsEnabled) { Fail 'disabled' 'element is disabled' }
      $front = [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)
      $how = $null
      if ($req.clear) {
        try {
          $vp = $el.GetCurrentPattern([System.Windows.Automation.ValuePattern]::Pattern)
          if (-not $vp.Current.IsReadOnly) { $vp.SetValue([string]$req.text); $how = 'value' }
        } catch {}
      }
      if ($null -eq $how) {
        if (-not $front) { Fail 'no_focus' 'could not bring the window to the front' }
        try { $el.SetFocus() } catch {}
        Start-Sleep -Milliseconds 60
        if (-not (Has-Focus $el)) { Fail 'no_focus' 'the field did not take the keyboard focus' }
        if ($req.clear) {
          [System.Windows.Forms.SendKeys]::SendWait('^a')
          if (-not [string]$req.text) { [System.Windows.Forms.SendKeys]::SendWait('{DEL}') }
        }
        if ([string]$req.sendkeys) { [System.Windows.Forms.SendKeys]::SendWait([string]$req.sendkeys) }
        $how = 'keys'
      }
      if ($req.enter) {
        if (-not $front) { Fail 'no_focus' 'could not bring the window to the front' }
        try { $el.SetFocus() } catch {}
        [System.Windows.Forms.SendKeys]::SendWait('{ENTER}')
      }
      $a = After-Info
      Out-Json @{ ok = $true; how = $how; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    'keys' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      if (-not [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) { Fail 'no_focus' 'could not bring the window to the front' }
      [System.Windows.Forms.SendKeys]::SendWait([string]$req.sendkeys)
      $a = After-Info
      Out-Json @{ ok = $true; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    'scroll' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $dir = [string]$req.direction
      $vert = ($dir -eq 'up' -or $dir -eq 'down')
      $fwd = ($dir -eq 'down' -or $dir -eq 'right')
      if ($null -ne $req.at) {
        if (-not [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) { Fail 'no_focus' 'could not bring the window to the front' }
        $pt = Point-At $w $req.at
        Point-Owner $w $pt
        $delta = if ($vert) { if ($fwd) { -120 } else { 120 } } else { if ($fwd) { 120 } else { -120 } }
        [RaffiaWin]::Wheel([int]$pt.x, [int]$pt.y, $delta, (-not $vert), [Math]::Max(1, [Math]::Min(10, [int]$req.amount)) * 4)
        $a = After-Info
        Out-Json @{ ok = $true; how = 'wheel'; before = $null; position = $null; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
        break
      }
      $el = $null
      if ($req.target) { $el = Resolve-Target $w.el $req.target }
      $sp = $null
      if ($null -ne $el) {
        # The element itself or the list / page around it
        $x = $el
        for ($i = 0; $i -lt 40 -and $null -ne $x; $i++) {
          $sp = Scroll-Of $x $vert
          if ($null -ne $sp) { break }
          if ([System.Windows.Automation.Automation]::Compare($x, $w.el)) { break }
          $x = $walker.GetParent($x)
        }
      } else {
        # No element given: the biggest area of the window that scrolls that way
        $best = 0
        $cond = [System.Windows.Automation.PropertyCondition]::new($AE::IsScrollPatternAvailableProperty, $true)
        foreach ($c in @($w.el) + @($w.el.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond))) {
          try {
            if ($c.Current.IsOffscreen) { continue }
            $s = Scroll-Of $c $vert
            if ($null -eq $s) { continue }
            $r = $c.Current.BoundingRectangle
            $area = $r.Width * $r.Height
            if ($area -gt $best) { $best = $area; $sp = $s }
          } catch {}
        }
      }
      $n = [Math]::Max(1, [Math]::Min(10, [int]$req.amount))
      $how = $null
      $before = $null
      if ($null -ne $sp) {
        $before = Scroll-Pos $sp $vert
        $amt = if ($fwd) { [System.Windows.Automation.ScrollAmount]::LargeIncrement } else { [System.Windows.Automation.ScrollAmount]::LargeDecrement }
        for ($i = 0; $i -lt $n; $i++) {
          try { if ($vert) { $sp.ScrollVertical($amt) } else { $sp.ScrollHorizontal($amt) } } catch { break }
        }
        $how = 'scroll'
      } elseif ([RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) {
        # No scroll support: the mouse wheel over the element (or the middle of the window), if nothing covers it
        $pt = $null
        if ($null -ne $el) { $pt = Point-Of $el } else {
          $r = $w.el.Current.BoundingRectangle
          if (-not $r.IsEmpty) { $pt = [System.Windows.Point]::new($r.X + $r.Width / 2, $r.Y + $r.Height / 2) }
        }
        if ($null -ne $pt) {
          $hit = $null
          try { $hit = $AE::FromPoint($pt) } catch {}
          if ($null -ne $hit -and (Contains-Element $w.el $hit)) {
            $delta = if ($vert) { if ($fwd) { -120 } else { 120 } } else { if ($fwd) { 120 } else { -120 } }
            [RaffiaWin]::Wheel([int]$pt.X, [int]$pt.Y, $delta, (-not $vert), $n * 4)
            $how = 'wheel'
          }
        }
      }
      if ($null -eq $how) { Fail 'not_scrollable' 'nothing here scrolls that way' }
      $pos = $null
      if ($null -ne $sp) { Start-Sleep -Milliseconds 120; $pos = Scroll-Pos $sp $vert }
      $a = After-Info
      Out-Json @{ ok = $true; how = $how; before = $before; position = $pos; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    'drag' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      if ($null -ne $req.at) {
        if (-not [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) { Fail 'no_focus' 'could not bring the window to the front' }
        $q1 = Point-At $w $req.at
        $q2 = Point-At $w $req.toAt
        try { Point-Owner $w $q1 } catch { Fail 'covered' 'from' }
        try { Point-Owner $w $q2 } catch { Fail 'covered' 'to' }
        [RaffiaWin]::Drag([int]$q1.x, [int]$q1.y, [int]$q2.x, [int]$q2.y)
        $a = After-Info
        Out-Json @{ ok = $true; how = 'point'; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
        break
      }
      $src = Resolve-Target $w.el $req.target
      $dst = Resolve-Target $w.el $req.to
      if (-not $src.Current.IsEnabled) { Fail 'disabled' 'element is disabled' }
      if (-not [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) { Fail 'no_focus' 'could not bring the window to the front' }
      $p1 = Point-Of $src
      $p2 = Point-Of $dst
      if ($null -eq $p1 -or $null -eq $p2) { Fail 'not_clickable' 'element has no place on the screen' }
      # Both ends must really be under the mouse (not covered by another window)
      $h1 = $null; $h2 = $null
      try { $h1 = $AE::FromPoint($p1) } catch {}
      try { $h2 = $AE::FromPoint($p2) } catch {}
      if ($null -eq $h1 -or -not ((Contains-Element $src $h1) -or (Contains-Element $h1 $src))) { Fail 'not_clickable' 'from' }
      if ($null -eq $h2 -or -not ((Contains-Element $dst $h2) -or (Contains-Element $h2 $dst))) { Fail 'not_clickable' 'to' }
      [RaffiaWin]::Drag([int]$p1.X, [int]$p1.Y, [int]$p2.X, [int]$p2.Y)
      $a = After-Info
      Out-Json @{ ok = $true; how = 'mouse'; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    'wait' {
      # until: appears (text shows up in the window), gone (text disappears), window (a window with this title opens)
      $mode = [string]$req.until
      $q = Norm ([string]$req.text)
      $clock = [Diagnostics.Stopwatch]::StartNew()
      $met = $false
      $hit = $null
      $taken = $false
      while ($true) {
        if (Prev-Moved) { $taken = $true; break }
        if ($mode -eq 'window') {
          foreach ($x in $AE::RootElement.FindAll([System.Windows.Automation.TreeScope]::Children, [System.Windows.Automation.Condition]::TrueCondition)) {
            try {
              $c = $x.Current
              if (-not $c.Name -or $c.NativeWindowHandle -eq 0 -or ($SHELL_CLASSES -contains $c.ClassName)) { continue }
              $info = Win-Info $x
              if (Deny-Reason $info) { continue }
              if ((Norm $info.title).Contains($q)) { $hit = @{ hwnd = $info.hwnd; title = $info.title; process = $info.process }; $met = $true; break }
            } catch {}
          }
        } elseif (-not [RaffiaWin]::IsWindow([IntPtr][int64]$req.hwnd)) {
          if ($mode -eq 'gone') { $met = $true } else { Fail 'window_gone' 'window not found' }
        } else {
          $w = Get-Window ([int64]$req.hwnd)
          $items.Clear(); $script:visited = 0; $script:cut = $false; $sw.Restart()
          [void](Read-All $w.el)
          $found = $false
          foreach ($it in $items) {
            if ((Norm ([string]$it.name)).Contains($q) -or ($null -ne $it.value -and (Norm ([string]$it.value)).Contains($q))) { $found = $true; $hit = @{ type = $it.type; name = [string]$it.name }; break }
          }
          $met = if ($mode -eq 'gone') { -not $found } else { $found }
        }
        if ($met -or $clock.ElapsedMilliseconds -ge [int]$req.waitMs) { break }
        Start-Sleep -Milliseconds 800
      }
      if ($taken) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $opened = $null
      if ($mode -eq 'window') { $opened = $hit; $hit = $null } elseif ($mode -eq 'gone') { $hit = $null }
      $a = After-Info
      Out-Json @{ ok = $true; met = $met; waitedMs = $clock.ElapsedMilliseconds; found = $hit; opened = $opened; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive; shot = $a.shot }
    }
    default { Out-Json @{ ok = $false; error = 'bad_request'; message = 'unknown op' } }
  }
} catch {
  $m = [string]$_.Exception.Message
  if ($m.StartsWith('RAFFIA|')) {
    $parts = $m.Split('|', 3)
    Out-Json @{ ok = $false; error = $parts[1]; message = $parts[2] }
  } else {
    Out-Json @{ ok = $false; error = 'error'; message = $m }
  }
}
`;

/** Arguments for powershell.exe: run the script file with the request as base64 JSON. */
export function uiaArgs(scriptPath: string, request: Record<string, unknown>): string[] {
  const b64 = Buffer.from(JSON.stringify(request), "utf8").toString("base64");
  return ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-STA", "-File", scriptPath, b64];
}

/** Tests: the request sent to the script (from the argument list). */
export function decodeUiaRequest(args: string[]): Record<string, unknown> | null {
  const b64 = args[args.length - 1];
  if (!b64) return null;
  try {
    return JSON.parse(Buffer.from(b64, "base64").toString("utf8")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

let scriptPath: string | null = null;

/** Writes the script once per version (name has its hash) into the temp folder; returns its path. */
export function ensureUiaScript(dir = path.join(os.tmpdir(), "raffia-pc")): string {
  if (scriptPath && existsSync(scriptPath)) return scriptPath;
  const hash = createHash("sha256").update(UIA_SCRIPT).digest("hex").slice(0, 12);
  const file = path.join(dir, `uia-${hash}.ps1`);
  if (!existsSync(file)) {
    mkdirSync(dir, { recursive: true });
    // UTF-8 with BOM: Windows PowerShell 5.1 would read a BOM-less file in the ANSI code page
    writeFileSync(file, `\uFEFF${UIA_SCRIPT.replace(/\r?\n/g, "\r\n")}`, "utf8");
  }
  scriptPath = file;
  return file;
}

// ---------- results from the script ----------

export interface UiWindow {
  hwnd: number;
  title: string;
  process: string;
  procId: number;
  cls?: string;
  focused?: boolean;
  minimized?: boolean;
  /** self (Raffia), system (sign-in / admin prompts) or blocked (the user's list) */
  blocked?: string;
}

export interface UiItem {
  path: string;
  type: string;
  name: string;
  aid?: string;
  enabled?: boolean;
  focused?: boolean;
  password?: boolean;
  rect?: number[];
  value?: string;
  readonly?: boolean;
  cut?: boolean;
  toggle?: string;
  selected?: boolean;
  expanded?: string;
  /** Inside an open pop-up menu of the app (path "@<hwnd>/…") */
  popup?: boolean;
}

export interface UiPoint {
  x: number;
  y: number;
}

export interface UiReply {
  ok: boolean;
  error?: string;
  message?: string;
  windows?: UiWindow[];
  window?: UiWindow;
  items?: UiItem[];
  cut?: boolean;
  cursor?: UiPoint;
  how?: string;
  foreground?: { hwnd: number; title?: string; process?: string; blocked?: string } | null;
  windowAlive?: boolean;
  /** read: open pop-up menus included in the items */
  popups?: number;
  /** Live view: base64 JPEG of the window (only when the request had `shot`) */
  shot?: string | null;
  /** scroll: position in percent before / after (-1 = cannot scroll), null when the mouse wheel was used */
  before?: number | null;
  position?: number | null;
  /** wait: the condition was met (else the time ran out), how long it took, what was found / which window opened */
  met?: boolean;
  waitedMs?: number;
  found?: { type?: string; name?: string } | null;
  opened?: { hwnd: number; title?: string; process?: string } | null;
  /** snap (tahap 4): base64 JPEG with numbered boxes and a grid, the window rect [left, top, right, bottom], picture scale and size */
  image?: string | null;
  rect?: number[];
  scale?: number;
  width?: number;
  height?: number;
  /** point: the element under the point (screen coordinates in `screen`) */
  element?: { type?: string; name?: string; password?: boolean } | null;
  screen?: UiPoint;
}

/** The script's JSON (the last {...} line; PowerShell may print warnings before it). */
export function parseUiReply(stdout: string): UiReply | null {
  const text = stdout.replace(/^\uFEFF/, "").trim();
  if (!text) return null;
  const start = text.indexOf("{");
  if (start < 0) return null;
  try {
    const v = JSON.parse(text.slice(start)) as unknown;
    if (!v || typeof v !== "object" || typeof (v as UiReply).ok !== "boolean") return null;
    const r = v as UiReply;
    // ConvertTo-Json writes a one-element array as the element itself in some PowerShell versions
    if (r.windows && !Array.isArray(r.windows)) r.windows = [r.windows as unknown as UiWindow];
    if (r.items && !Array.isArray(r.items)) r.items = [r.items as unknown as UiItem];
    return r;
  } catch {
    return null;
  }
}

// ---------- names, blocked apps ----------

/** Same normalization as the script's Norm (without the padding): lower-case words split on anything else. */
export const normWords = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/**
 * Windows the agent never touches whatever the user's list says: Windows sign-in / password prompts and the lock
 * screen (the admin prompt runs on the secure desktop and is unreachable anyway). Raffia itself is matched by its
 * process id and process name.
 */
export const SYSTEM_BLOCKED_PROCESSES = ["consent", "credentialuibroker", "logonui", "lockapp"];
export const SELF_PROCESSES = ["raffia", "raffia agent"];

/**
 * Web browsers (process names, normalized): websites go through the browser plugin, which has the site blocklist,
 * the allowed-sites list, per-site approval and card masking. Kendali PC operating a browser window would skip all
 * of that (e.g. a bank site), so it never reads or touches one. Helium runs as chrome.exe.
 */
export const BROWSER_PROCESSES = [
  "chrome",
  "chromium",
  "msedge",
  "brave",
  "helium",
  "firefox",
  "librewolf",
  "waterfox",
  "floorp",
  "zen",
  "opera",
  "opera gx",
  "vivaldi",
  "arc",
  "thorium",
  "iexplore",
];

export interface DenyList {
  pids: number[];
  system: string[];
  browsers: string[];
  names: string[];
}

export function denyList(blockedApps: string[], selfPids: number[]): DenyList {
  const names = [...new Set(blockedApps.map(normWords).filter(Boolean))];
  return { pids: selfPids.filter((p) => Number.isInteger(p) && p > 0), system: [...SYSTEM_BLOCKED_PROCESSES, ...SELF_PROCESSES], browsers: [...BROWSER_PROCESSES], names };
}

/** Same rule as the script's Deny-Reason: Raffia, sign-in prompts, browsers, then the user's list (a process name, or whole words in the window title). */
export function denyReason(w: { procId?: number; process?: string; title?: string }, d: DenyList): "self" | "system" | "browser" | "blocked" | null {
  if (w.procId && d.pids.includes(w.procId)) return "self";
  const p = normWords(w.process ?? "");
  if (d.system.includes(p)) return SELF_PROCESSES.includes(p) ? "self" : "system";
  if (d.browsers.includes(p)) return "browser";
  const t = ` ${normWords(w.title ?? "")} `;
  for (const n of d.names) {
    if (p === n || t.includes(` ${n} `)) return "blocked";
  }
  return null;
}

// ---------- password / OTP fields ----------

const OTP_WORDS =
  /(?<![a-z])(otp|totp|2fa|mfa|pin)(?![a-z])|one[\s_-]?time|verification[\s_-]?code|verify[\s_-]?code|kode[\s_-]?(verifikasi|otp|keamanan|akses)|security[\s_-]?code|authenticator|passcode/;
const PASSWORD_WORDS = /pass(word|wd)?(?![a-z])|kata[\s_-]?sandi|sandi(?![a-z])|kata[\s_-]?kunci/;

/** Why the agent must not type into this field (the user does it via handoff), or null. */
export function secretField(el: { password?: boolean; name?: string; aid?: string; type?: string }): "password" | "otp" | null {
  if (el.password) return "password";
  if (el.type && el.type !== "Edit" && el.type !== "ComboBox" && el.type !== "Document") return null;
  const words = `${el.name ?? ""} ${el.aid ?? ""}`.toLowerCase();
  if (OTP_WORDS.test(words)) return "otp";
  if (PASSWORD_WORDS.test(words)) return "password";
  return null;
}

// ---------- card numbers ----------

function luhn(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** Card numbers in screen text become •••• before the model reads them. */
export function maskCards(text: string): string {
  return text.replace(/\b\d(?:[ -]?\d){12,18}\b/g, (m) => (luhn(m.replace(/[ -]/g, "")) ? "••••" : m));
}

// ---------- keyboard ----------

/** Text → SendKeys: + ^ % ~ ( ) { } [ ] are special and go in braces; new lines / tabs become keys. */
export function sendKeysText(text: string): string {
  let out = "";
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    if ("+^%~(){}[]".includes(ch)) out += `{${ch}}`;
    else if (ch === "\n") out += "{ENTER}";
    else if (ch === "\t") out += "{TAB}";
    else out += ch;
  }
  return out;
}

const KEY_NAMES: Record<string, string> = {
  enter: "{ENTER}",
  return: "{ENTER}",
  esc: "{ESC}",
  escape: "{ESC}",
  tab: "{TAB}",
  backspace: "{BACKSPACE}",
  delete: "{DEL}",
  del: "{DEL}",
  insert: "{INS}",
  ins: "{INS}",
  home: "{HOME}",
  end: "{END}",
  pageup: "{PGUP}",
  pgup: "{PGUP}",
  pagedown: "{PGDN}",
  pgdn: "{PGDN}",
  up: "{UP}",
  down: "{DOWN}",
  left: "{LEFT}",
  right: "{RIGHT}",
  space: " ",
  plus: "{+}",
  minus: "-",
  comma: ",",
  period: ".",
};
for (let i = 1; i <= 16; i++) KEY_NAMES[`f${i}`] = `{F${i}}`;

const MODS: Record<string, string> = { ctrl: "^", control: "^", shift: "+", alt: "%" };
const WIN_KEYS = new Set(["win", "windows", "meta", "super", "cmd", "lwin", "rwin"]);

export interface KeyCombo {
  /** SendKeys text */
  send: string;
  /** Tidy form for the user: "Ctrl+Shift+S" */
  label: string;
  /** Normalized, lower-case: "ctrl+shift+s" */
  norm: string;
}

/**
 * One combination ("ctrl+s", "Alt+F4", "enter", "ctrl+shift+n"), or several separated by spaces / commas
 * ("tab tab enter"). The Windows key is not supported (SendKeys cannot press it — and Win+R etc. stay out of reach).
 */
export function parseKeys(input: string): KeyCombo[] | { error: string } {
  const combos = input
    .trim()
    .split(/[\s,]+/)
    .filter(Boolean);
  if (!combos.length) return { error: "empty" };
  if (combos.length > 12) return { error: "too_many" };
  const out: KeyCombo[] = [];
  for (const combo of combos) {
    const parts = combo.toLowerCase().split("+").filter(Boolean);
    if (!parts.length) return { error: combo };
    if (parts.some((p) => WIN_KEYS.has(p))) return { error: "win" };
    const mods: string[] = [];
    let key = "";
    for (const [i, p] of parts.entries()) {
      if (MODS[p] && i < parts.length - 1) {
        const m = p === "control" ? "ctrl" : p;
        if (!mods.includes(m)) mods.push(m);
        continue;
      }
      if (i !== parts.length - 1) return { error: combo };
      key = p;
    }
    let send: string;
    let keyLabel: string;
    if (KEY_NAMES[key]) {
      send = KEY_NAMES[key]!;
      keyLabel = /^f\d+$/.test(key) ? key.toUpperCase() : key[0]!.toUpperCase() + key.slice(1);
    } else if (/^[a-z0-9]$/.test(key) || /^[`\-=[\];',./\\]$/.test(key)) {
      send = "+^%~(){}[]".includes(key) ? `{${key}}` : key;
      keyLabel = key.toUpperCase();
    } else {
      return { error: combo };
    }
    const order = ["ctrl", "shift", "alt"].filter((m) => mods.includes(m));
    // Modifiers apply to the next key only: ^+s = Ctrl+Shift+S
    out.push({
      send: order.map((m) => MODS[m]).join("") + send,
      label: [...order.map((m) => m[0]!.toUpperCase() + m.slice(1)), keyLabel].join("+"),
      norm: [...order, key].join("+"),
    });
  }
  return out;
}

// ---------- risky steps ----------

/** Shortcuts that send, delete, close or quit: they always ask first. */
const RISKY_KEYS = new Set([
  "enter",
  "return",
  "ctrl+enter",
  "ctrl+return",
  "shift+enter",
  "alt+f4",
  "ctrl+w",
  "ctrl+q",
  "ctrl+f4",
  "delete",
  "del",
  "shift+delete",
  "shift+del",
  "ctrl+delete",
  "ctrl+shift+delete",
  "ctrl+d",
]);

export function riskyKeys(combos: KeyCombo[]): boolean {
  return combos.some((c) => RISKY_KEYS.has(c.norm));
}

/** Button names that send, pay, delete, close, sign out, install, post… (Indonesian and English). */
const RISKY_WORDS =
  /(?<![\p{L}])(kirim\w*|send|hapus\w*|delete|remove|buang|bayar\w*|pay\w*|beli|buy|checkout|order|pesan sekarang|transfer|top ?up|install|pasang|uninstall|copot\w*|format|reset|keluar|sign ?out|log ?out|logout|tutup|close|exit|quit|submit|konfirmasi|confirm|setuju|agree|accept|terima|publish|terbitkan|posting|post|tweet|share|bagikan|unggah|upload|kosongkan|empty|jangan simpan|don'?t save|ganti|replace|overwrite|timpa|matikan|shut ?down|restart|mulai ulang|tanda ?tangan)(?![\p{L}])/iu;

export function riskyName(name: string): boolean {
  return RISKY_WORDS.test(name);
}

/** Dropping something on the Recycle Bin deletes it. */
const TRASH_WORDS = /(?<![\p{L}])(recycle bin|tempat sampah|sampah|trash|bin)(?![\p{L}])/iu;

/** A drag asks always when either end sounds risky (send, delete…) or the target is the Recycle Bin. */
export function riskyDrag(from: string, to: string): boolean {
  return riskyName(from) || riskyName(to) || TRASH_WORDS.test(to);
}
