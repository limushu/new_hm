# Use the Windows picker of this isolated test instance only. No global keystrokes.
param([int]$TaskPid, [string]$ExpectedExecutable, [string]$Title, [string]$File, [switch]$Cancel)
$ErrorActionPreference = 'Stop'
if ((Get-Process -Id $TaskPid).Path -ne $ExpectedExecutable -or
    [IO.Path]::GetDirectoryName($ExpectedExecutable) -ne [IO.Path]::GetDirectoryName($File) -or
    [IO.Path]::GetFileName($File) -notin @('proof.md', 'proof-files')) { throw 'Unexpected task or file' }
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
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
  delegate bool Visit(IntPtr hwnd, IntPtr ignored);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, Visit visit, IntPtr ignored);
  static IntPtr navigated;
  static bool AtFolder(IntPtr dialog,string expected){
    bool matched=false;
    EnumChildWindows(dialog,(hwnd,unused)=>{
      var name=new StringBuilder(128);
      GetClassName(hwnd,name,name.Capacity);
      if(name.ToString()=="ToolbarWindow32"){
        var path = new StringBuilder(2048);
        ReadText(hwnd, 0x000D, 2048, path);
        if (path.ToString().EndsWith(expected,StringComparison.OrdinalIgnoreCase)) matched=true;
      }
      return !matched;
    },IntPtr.Zero);
    return matched;
  }
  public static bool Select(uint id, string title, string file, bool cancelFolder) {
    IntPtr window = IntPtr.Zero;
    while ((window = FindWindowEx(IntPtr.Zero,window,"#32770",title)) != IntPtr.Zero) {
      uint pid;
      GetWindowThreadProcessId(window, out pid);
      if (pid != id) continue;
      bool folder = title == "选择本次只读检索的文件夹" &&
        System.IO.Path.GetFileName(file)=="proof-files" && System.IO.Directory.Exists(file);
      if (title == "导出当前版本的技能说明" || (folder && cancelFolder)) {
        var cancel = GetDlgItem(window,2);
        return cancel!=IntPtr.Zero && PostMessageW(window, 0x0111, 2, cancel);
      }
      if (!folder && (title != "选择一份 SKILL.md" || !System.IO.File.Exists(file))) return false;
      IntPtr edit = IntPtr.Zero;
      if(folder) {
        edit = GetDlgItem(window,1152);
      } else {
        var input = GetDlgItem(window,1148);
        if (input == IntPtr.Zero) continue;
        var combo = FindWindowEx(input, IntPtr.Zero,"ComboBox",null);
        if (combo==IntPtr.Zero) continue;
        edit = FindWindowEx(combo, IntPtr.Zero,"Edit",null);
      }
      if (!IsChild(window,edit)) continue;
      var ok = GetDlgItem(window,1);
      if (edit == IntPtr.Zero || ok == IntPtr.Zero) continue;
      if (folder && window==navigated) {
        if(!AtFolder(window,file)) return false;
        return PostMessageW(window, 0x0111, 1, ok);
      }
      SendMessage(edit, 0x000C, 0, file);
      var entered = new StringBuilder(1024);
      ReadText(edit, 0x000D, 1024, entered);
      if (!String.Equals(file,entered.ToString())) throw new Exception("Unverified destination");
      if (!PostMessageW(window, 0x0111, 1, ok)) return false;
      if(!folder) return true;
      navigated=window;
      return false;
    }
    return navigated!=IntPtr.Zero;
  }
}
'@
$end = [datetime]::Now.AddSeconds(14)
do {
  if ([SkillDialog]::Select($TaskPid, $Title, $File, $Cancel.IsPresent)) { exit 0 }
  Start-Sleep -Milliseconds 180
} while ([datetime]::Now -lt $end)
throw 'Test picker not ready'
