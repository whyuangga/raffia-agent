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
 * written with a BOM anyway). Ops: list, read, click, type, keys, focus. Always prints one JSON object.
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
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class RaffiaWin {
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
# The element the model picked: same place in the tree, else the one element with the same id / name and type
function Resolve-Target($win, $t) {
  $el = Find-ByPath $win ([string]$t.path)
  if ($null -ne $el -and (Same-Element $el $t)) { return $el }
  $prop = $null; $val = $null
  if ($t.aid) { $prop = $AE::AutomationIdProperty; $val = [string]$t.aid }
  elseif ($t.name) { $prop = $AE::NameProperty; $val = [string]$t.name }
  if ($null -ne $prop) {
    $cond = [System.Windows.Automation.PropertyCondition]::new($prop, $val)
    $found = @($win.FindAll([System.Windows.Automation.TreeScope]::Descendants, $cond) | Where-Object { Same-Element $_ $t })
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
  @{ cursor = (Get-Cursor); foreground = $fg; windowAlive = [RaffiaWin]::IsWindow([IntPtr][int64]$req.hwnd) }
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
      Walk $w.el '' 0
      Out-Json @{ ok = $true; window = $w.info; items = @($items); cut = $script:cut; visited = $script:visited; cursor = (Get-Cursor) }
    }
    'focus' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $ok = [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)
      if (-not $ok) { Fail 'no_focus' 'could not bring the window to the front' }
      $a = After-Info
      Out-Json @{ ok = $true; window = $w.info; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive }
    }
    'click' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      $el = Resolve-Target $w.el $req.target
      if (-not $el.Current.IsEnabled) { Fail 'disabled' 'element is disabled' }
      $how = $null
      $front = [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)
      $pt = Point-Of $el
      if ($front -and $null -ne $pt) {
        $hit = $null
        try { $hit = $AE::FromPoint($pt) } catch {}
        if ($null -ne $hit -and ((Contains-Element $el $hit) -or (Contains-Element $hit $el))) {
          [RaffiaWin]::Click([int]$pt.X, [int]$pt.Y, [bool]$req.double)
          $how = 'mouse'
        }
      }
      if ($null -eq $how -and -not $req.double) { $how = Try-Patterns $el }
      if ($null -eq $how) { Fail 'not_clickable' 'element is covered or cannot be clicked' }
      $a = After-Info
      Out-Json @{ ok = $true; how = $how; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive }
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
      Out-Json @{ ok = $true; how = $how; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive }
    }
    'keys' {
      $w = Get-Window ([int64]$req.hwnd)
      if (Prev-Moved) { Out-Json @{ ok = $false; error = 'takeover'; cursor = (Get-Cursor) }; break }
      if (-not [RaffiaWin]::Activate([IntPtr][int64]$w.info.hwnd)) { Fail 'no_focus' 'could not bring the window to the front' }
      [System.Windows.Forms.SendKeys]::SendWait([string]$req.sendkeys)
      $a = After-Info
      Out-Json @{ ok = $true; cursor = $a.cursor; foreground = $a.foreground; windowAlive = $a.windowAlive }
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
