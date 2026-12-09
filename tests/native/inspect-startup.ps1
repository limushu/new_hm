param([int]$TaskPid, [string]$ExpectedExecutable, [string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$process = Get-Process -Id $TaskPid -ErrorAction SilentlyContinue
if (!$process) { Write-Output 'Owned process has exited'; exit 0 }
if ($process.Path -ne [IO.Path]::GetFullPath($ExpectedExecutable)) { throw 'Startup inspection target mismatch' }
$all = @(Get-CimInstance Win32_Process)
$owned = [Collections.Generic.HashSet[int]]::new()
[void]$owned.Add($TaskPid)
do {
  $previous = $owned.Count
  foreach ($item in $all) {
    if ($owned.Contains([int]$item.ParentProcessId)) { [void]$owned.Add([int]$item.ProcessId) }
  }
} while ($owned.Count -ne $previous)
$children = @($all | Where-Object { $owned.Contains([int]$_.ProcessId) } |
  Select-Object ProcessId, ParentProcessId, Name, CommandLine)
$listeners = @(Get-NetTCPConnection -State Listen -ErrorAction SilentlyContinue |
  Where-Object { $owned.Contains([int]$_.OwningProcess) } |
  Select-Object LocalAddress, LocalPort, OwningProcess)
$state = @{ processes = $children; listeners = $listeners; mainWindow = $process.MainWindowTitle }
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class StartupWindow {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left, Top, Right, Bottom; }
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr window, out Rect rect);
 [DllImport("user32.dll")] public static extern bool GetClientRect(IntPtr window, out Rect rect);
 [DllImport("user32.dll")] public static extern uint GetDpiForWindow(IntPtr window);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr context);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr window, IntPtr dc, uint flags);
 public static double[] LogicalClient(IntPtr window) {
   var previous = SetThreadDpiAwarenessContext(new IntPtr(-4));
   try {
     Rect rect;
     if (!GetClientRect(window, out rect)) throw new InvalidOperationException("Client size unavailable");
     var scale = GetDpiForWindow(window) / 96.0;
     return new double[] { Math.Round(rect.Right / scale), Math.Round(rect.Bottom / scale) };
   } finally { SetThreadDpiAwarenessContext(previous); }
 }
}
'@
# Read physical coordinates before converting once to logical pixels. Without
# matching the app's awareness Windows already virtualizes GetClientRect at 125%.
[void][StartupWindow]::SetThreadDpiAwarenessContext([IntPtr](-4))
if ($process.MainWindowHandle -ne [IntPtr]::Zero) {
  $window = $process.MainWindowHandle
  $logical = [StartupWindow]::LogicalClient($window)
  $rect = New-Object StartupWindow+Rect
  [void][StartupWindow]::GetWindowRect($process.MainWindowHandle, [ref]$rect)
  $bitmap = New-Object Drawing.Bitmap (($rect.Right - $rect.Left), ($rect.Bottom - $rect.Top))
  $graphics = [Drawing.Graphics]::FromImage($bitmap)
  $dc = $graphics.GetHdc()
  try { [void][StartupWindow]::PrintWindow($process.MainWindowHandle, $dc, 2) }
  finally { $graphics.ReleaseHdc($dc); $graphics.Dispose() }
  $bitmap.Save((Join-Path $OutputDirectory 'startup-window.png'), [Drawing.Imaging.ImageFormat]::Png)
  $colors = [Collections.Generic.HashSet[int]]::new()
  for ($y = 100; $y -lt $bitmap.Height - 20; $y += 9) {
    for ($x = 250; $x -lt $bitmap.Width - 20; $x += 9) {
      [void]$colors.Add($bitmap.GetPixel($x, $y).ToArgb())
    }
  }
  $state.windowImage = @{
    width = $bitmap.Width; height = $bitmap.Height; renderedColors = $colors.Count
    clientWidth = $logical[0]
    clientHeight = $logical[1]
  }
  $bitmap.Dispose()
}
$state | ConvertTo-Json -Depth 5 | Set-Content (Join-Path $OutputDirectory 'startup-processes.json')
