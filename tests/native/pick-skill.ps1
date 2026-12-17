# Use the Windows picker of this isolated test instance only. No global keystrokes.
param([int]$TaskPid, [string]$ExpectedExecutable, [string]$Title, [string]$File, [switch]$Cancel)
$ErrorActionPreference = 'Stop'
if ((Get-Process -Id $TaskPid).Path -ne $ExpectedExecutable -or
    [IO.Path]::GetDirectoryName($ExpectedExecutable) -ne [IO.Path]::GetDirectoryName($File) -or
    [IO.Path]::GetFileName($File) -notin @('proof.md', 'proof-files', 'editable-fixtures', 'measure-test.json', 'proof-archive.zip', 'proof-bundle.zip', 'proof-export.zip', 'sample-panel.json')) { throw 'Unexpected task or file' }
Add-Type -TypeDefinition @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class SkillDialog {
  [DllImport("user32.dll")] static extern bool IsChild(IntPtr parent, IntPtr child);
  [DllImport("user32.dll")] static extern IntPtr GetDlgItem(IntPtr dlg, int id);
  [DllImport("user32.dll", CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr SendMessage(IntPtr window, uint message, int arg, IntPtr data);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string type, string name);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint message, int arg, string file);
  [DllImport("user32.dll", CharSet=CharSet.Unicode,EntryPoint="SendMessageW")] static extern IntPtr ReadText(IntPtr window, uint message, int arg, StringBuilder value);
  [DllImport("user32.dll")] static extern bool PostMessageW(IntPtr window, uint message, int arg, IntPtr source);
  [DllImport("user32.dll",CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int capacity);
  delegate bool Visit(IntPtr hwnd, IntPtr ignored);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr hwnd, Visit visit, IntPtr ignored);
  static IntPtr navigated;
  static int submits;
  static DateTime nextAttempt;
  public static string state = "no matching dialog owned by the test application";
  [DllImport("user32.dll")] static extern bool IsWindowEnabled(IntPtr hwnd);
  static string EditValue(IntPtr edit) {
    var text = new StringBuilder(4096);
    ReadText(edit, 0x000D, text.Capacity, text);
    return text.ToString();
  }
  static bool FolderStep(IntPtr window, IntPtr edit, IntPtr ok, string file, uint pid) {
    if (nextAttempt > DateTime.UtcNow) return false;
    if (!IsWindowEnabled(window)) { state="folder dialog disabled"; return false; }
    // Explorer can finish restoring a previous location after the dialog opens.
    // Wait for initialization and type into the verified child edit, just as
    // the save dialog does. WM_SETTEXT alone need not update IFileDialog.
    if (submits==0) System.Threading.Thread.Sleep(550);
    bool inside = AtFolder(window,file);
    if(!inside){
      SendMessage(edit,0x00B1,0,new IntPtr(-1));
      foreach(char key in file) SendMessage(edit,0x0102,(int)key,new IntPtr(1));
      System.Threading.Thread.Sleep(350);
    }
    uint owner;
    GetWindowThreadProcessId(window,out owner);
    if(owner!=pid || !IsChild(window,edit) || !IsChild(window,ok))return false;
    string entered=EditValue(edit);
    bool exact=String.Equals(file,entered,StringComparison.OrdinalIgnoreCase);
    bool atTarget=AtFolder(window,file);
    state="folder edit matches="+exact+"; folder location matches="+atTarget+"; enabled="+IsWindowEnabled(ok)+"; attempts="+submits;
    if (!exact && !(atTarget && (entered.Length==0 || String.Equals(entered,System.IO.Path.GetFileName(file),StringComparison.OrdinalIgnoreCase)))) return false;
    if(!IsWindowEnabled(ok))return false;
    // Some shell versions navigate first. Revalidate the exact selection
    // before every click and wait for the owned window to close.
    if(PostMessageW(ok,0x00F5,0,IntPtr.Zero)) {
      navigated=window;
      submits++;
      nextAttempt=DateTime.UtcNow.AddMilliseconds(900);
    }
    return false;
  }
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr h);
  static IntPtr DestinationEdit(IntPtr dialog) {
    IntPtr found=IntPtr.Zero;
    EnumChildWindows(dialog,(hwnd,unused)=>{
      if(GetDlgCtrlID(hwnd)!=1001 && GetDlgCtrlID(hwnd)!=41477) return true;
      var name=new StringBuilder(64);
      GetClassName(hwnd,name,name.Capacity);
      var original = new StringBuilder(256);
      ReadText(hwnd, 0x000D, original.Capacity, original);
      if(name.ToString()=="Edit"){
        string text=original.ToString();
        if(text=="会话运行记录.json" || text=="会话运行记录" || text=="案笺技能包.zip" || text=="案笺技能包")found=hwnd;
      }
      return found==IntPtr.Zero;
    },IntPtr.Zero);
    return found;
  }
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
      if(submits==0) state="matching dialog; waiting for edit and OK controls";
      bool folder = System.IO.Directory.Exists(file) && (
        (title == "选择本次只读检索的文件夹" && System.IO.Path.GetFileName(file)=="proof-files") ||
        (title == "选择本次会话的工作区" && System.IO.Path.GetFileName(file)=="editable-fixtures"));
      bool saveReport=((title=="保存脱敏运行记录" && System.IO.Path.GetFileName(file)=="measure-test.json") ||
        (title=="导出已核对的技能包" && System.IO.Path.GetFileName(file)=="proof-export.zip")) &&
        !System.IO.File.Exists(file) && !System.IO.Directory.Exists(file);
      bool archive=System.IO.File.Exists(file) && ((title=="选择会话导出包" && System.IO.Path.GetFileName(file)=="proof-archive.zip") ||
        (title=="选择案笺本机组件 JSON" && System.IO.Path.GetFileName(file)=="sample-panel.json") ||
        (title=="选择包含资料的技能包" && System.IO.Path.GetFileName(file)=="proof-bundle.zip"));
      if (title == "导出当前版本的技能说明" || ((folder||saveReport||archive) && cancelFolder)) {
        var cancel = GetDlgItem(window,2);
        return cancel!=IntPtr.Zero && PostMessageW(window, 0x0111, 2, cancel);
      }
      if (!folder && !saveReport && !archive && (title != "选择一份 SKILL.md" || !System.IO.File.Exists(file))) return false;

      IntPtr edit = IntPtr.Zero;
      if (saveReport) {
        edit=DestinationEdit(window);
      } else if (folder) {
        edit=GetDlgItem(window,1152);
      } else {
        var input = GetDlgItem(window,1148);
        if (input == IntPtr.Zero) continue;
        var combo = FindWindowEx(input, IntPtr.Zero,"ComboBox",null);
        if (combo==IntPtr.Zero) continue;
        edit = FindWindowEx(combo, IntPtr.Zero,"Edit",null);
      }
      if (!IsChild(window,edit)) continue;
      if(saveReport){
        var className=new StringBuilder(64);
        GetClassName(edit,className,className.Capacity);
        if(className.ToString()!="Edit") throw new Exception("Unexpected destination control "+className);
      }
      var ok = GetDlgItem(window,1);
      if (edit == IntPtr.Zero || ok == IntPtr.Zero) continue;
      if (folder) return FolderStep(window,edit,ok,file,id);
      if (saveReport) {
        // IFileDialog tracks edits, not just the child control's WM_SETTEXT.
        SendMessage(edit,0x00B1,0,new IntPtr(-1));
        foreach (char key in file) SendMessage(edit,0x0102,(int)key,new IntPtr(1));
        System.Threading.Thread.Sleep(450);
      } else {
        SendMessage(edit, 0x000C, 0, file);
      }
      var entered = new StringBuilder(1024);
      ReadText(edit, 0x000D, 1024, entered);
      if (!String.Equals(file,entered.ToString())) throw new Exception("Unverified destination");
      if(saveReport) return PostMessageW(ok,0x00F5,0,IntPtr.Zero);
      return PostMessageW(window, 0x0111, 1, ok);
    }
    if(navigated==IntPtr.Zero) return false;
    uint owner;
    GetWindowThreadProcessId(navigated,out owner);
    return owner!=id;
  }
}
'@
$end = [datetime]::Now.AddSeconds(14)
do {
  if ([SkillDialog]::Select($TaskPid, $Title, $File, $Cancel.IsPresent)) { exit 0 }
  Start-Sleep -Milliseconds 180
} while ([datetime]::Now -lt $end)
throw ('Test picker not ready: '+[SkillDialog]::state)
