# Use the Windows picker of this isolated test instance only. No global keystrokes.
param([int]$TaskPid, [string]$ExpectedExecutable, [string]$Title, [string]$File)
$ErrorActionPreference = 'Stop'
if ((Get-Process -Id $TaskPid).Path -ne $ExpectedExecutable -or
    [IO.Path]::GetDirectoryName($ExpectedExecutable) -ne [IO.Path]::GetDirectoryName($File) -or
    [IO.Path]::GetFileName($File) -ne 'proof.md') { throw 'Unexpected task or file' }
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SkillDialog {
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dlg, int id);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string type, string name);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, int arg, string file);
  [DllImport("user32.dll", CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr ReadText(IntPtr window, uint message, int arg, StringBuilder value);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, int arg, IntPtr source);
  public static bool Select(uint id, string title, string file) {
    IntPtr window = IntPtr.Zero;
    while ((window = FindWindowEx(IntPtr.Zero,window,"#32770",title)) != IntPtr.Zero) {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pid != id) continue;
      if (title == "导出当前版本的技能说明") {
        var cancel = GetDlgItem(window,2);
        return cancel!=IntPtr.Zero && PostMessageW(window, 0x0111, 2, cancel);
      }
      if (title != "选择一份 SKILL.md" || !System.IO.File.Exists(file)) return false;
      var input = GetDlgItem(window,1148);
      if (input == IntPtr.Zero) continue;
      var combo = FindWindowEx(input, IntPtr.Zero,"ComboBox",null);
      if (combo==IntPtr.Zero) continue;
      var edit = FindWindowEx(combo, IntPtr.Zero,"Edit",null);
      if (!IsChild(window,edit)) continue;
      var ok = GetDlgItem(window,1);
      if (edit == IntPtr.Zero || ok == IntPtr.Zero) continue;
      SendMessage(edit, 0x000C, 0, file);
      var entered = new StringBuilder(1024);
      ReadText(edit, 0x000D, 1024, entered);
      if (!String.Equals(file,entered.ToString())) throw new Exception("Unverified destination");
      return PostMessageW(window, 0x0111, 1, ok);
    }
    return false;
  }
}
'@
$end = [datetime]::Now.AddSeconds(14)
do {
  if ([SkillDialog]::Select($TaskPid, $Title, $File)) { exit 0 }
  Start-Sleep -Milliseconds 180
} while ([datetime]::Now -lt $end)
throw 'Test picker not ready'
