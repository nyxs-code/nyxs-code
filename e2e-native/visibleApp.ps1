# Opens the test app as the user opens Nyxs: on screen and with the focus. The test build starts off
# every monitor (src-tauri/src/test_data_dir.rs), so its window is brought here once it is there.
#
# Everything the app starts (agents, terminals, a browser for a sign-in) ends with this script, which
# ends when the app is closed or when whoever started it goes: its standard input closes then.
param([string]$Exe, [string]$Name, [int]$Slot = 0, [int]$Slots = 1)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Runtime.InteropServices;
using System.Text;

public static class Win {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] struct BASIC { public long a, b; public uint Flags; public UIntPtr c, d; public uint e; public UIntPtr f; public uint g, h; }
  [StructLayout(LayoutKind.Sequential)] struct IO { public ulong a, b, c, d, e, f; }
  [StructLayout(LayoutKind.Sequential)] struct EXTENDED { public BASIC Basic; public IO Io; public UIntPtr a, b, c, d; }
  delegate bool Each(IntPtr w, IntPtr l);
  [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool SetInformationJobObject(IntPtr j, int c, ref EXTENDED i, int s);
  [DllImport("kernel32.dll", SetLastError = true)] static extern bool AssignProcessToJobObject(IntPtr j, IntPtr p);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("user32.dll")] static extern bool EnumWindows(Each f, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr w, out uint pid);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out RECT r);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr c);
  [DllImport("user32.dll")] static extern uint GetDpiForSystem();
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern bool SystemParametersInfo(uint a, uint b, out RECT r, uint c);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr w, IntPtr after, int x, int y, int cx, int cy, uint f);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr w, int how);
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr w);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();

  // This process and all it starts from here on: closed with it, whatever ends it.
  public static void TieToThis() {
    IntPtr job = CreateJobObject(IntPtr.Zero, null);
    EXTENDED e = new EXTENDED();
    e.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
    if (!SetInformationJobObject(job, 9, ref e, Marshal.SizeOf(typeof(EXTENDED))) || !AssignProcessToJobObject(job, GetCurrentProcess()))
      throw new System.ComponentModel.Win32Exception();
  }

  public static IntPtr MainOf(int pid) {
    IntPtr found = IntPtr.Zero; long best = 0;
    EnumWindows(delegate (IntPtr w, IntPtr l) {
      uint of; GetWindowThreadProcessId(w, out of);
      RECT r;
      if (of != pid || !IsWindowVisible(w) || !GetWindowRect(w, out r)) return true;
      long size = (long)(r.R - r.L) * (r.B - r.T);
      if (size > best && r.R - r.L > 400) { best = size; found = w; }
      return true;
    }, IntPtr.Zero);
    return found;
  }

  public static bool Bring(IntPtr w, int slot, int slots) {
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    RECT area; SystemParametersInfo(0x30, 0, out area, 0);
    double scale = GetDpiForSystem() / 96.0;
    int room = (area.R - area.L) / slots, high = area.B - area.T;
    int cx = Math.Min((int)(1408 * scale), room), cy = Math.Min((int)(1054 * scale), high);
    SetWindowPos(w, IntPtr.Zero, area.L + room * slot + (room - cx) / 2, area.T + (high - cy) / 2, cx, cy, 0x14);
    // Windows only gives the focus to a window the user asked for: restored from minimized, it counts.
    ShowWindow(w, 6); ShowWindow(w, 9);
    SetForegroundWindow(w);
    return GetForegroundWindow() == w;
  }
}
'@
[Win]::TieToThis()

$start = New-Object System.Diagnostics.ProcessStartInfo $Exe
$start.UseShellExecute = $false
# What the app prints isn't kept anywhere.
$start.RedirectStandardOutput = $true
$start.RedirectStandardError = $true
$app = [System.Diagnostics.Process]::Start($start)
$null = $app.StandardOutput.BaseStream.CopyToAsync([System.IO.Stream]::Null)
$null = $app.StandardError.BaseStream.CopyToAsync([System.IO.Stream]::Null)
$asked = [Console]::OpenStandardInput().ReadAsync((New-Object byte[] 1), 0, 1)

$until = (Get-Date).AddSeconds(90)
$window = [IntPtr]::Zero
while ($window -eq [IntPtr]::Zero -and !$app.HasExited -and !$asked.IsCompleted -and (Get-Date) -lt $until) {
  Start-Sleep -Milliseconds 200
  $window = [Win]::MainOf($app.Id)
}
if ($window -ne [IntPtr]::Zero) {
  Start-Sleep -Milliseconds 500
  $front = [Win]::Bring($window, $Slot, $Slots)
  [Console]::Out.WriteLine("open $Name $($app.Id) $front")
} else { [Console]::Out.WriteLine("none $Name") }
[Console]::Out.Flush()
while (!$app.HasExited -and !$asked.IsCompleted) { Start-Sleep -Milliseconds 250 }
[Console]::Out.WriteLine("closed $Name")
