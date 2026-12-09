$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$q=[Console]::In.ReadToEnd()|ConvertFrom-Json
function reply($v){[Console]::Write(($v|ConvertTo-Json -Compress -Depth 6))}
function localDate($v){[datetime]::new($v.year,$v.month,$v.day,$v.hour,$v.minute,0)}
try {
  $outlook=New-Object -ComObject Outlook.Application
  $ns=$outlook.GetNamespace('MAPI')
  $folder=$ns.GetDefaultFolder(9)
  $target=$folder.StoreID+':'+$folder.EntryID
  if ($q.op -eq 'targets'){reply @{targets=@(@{id=$target;title=$folder.Name})};return}
  if ($q.op -eq 'upsert' -and $target -ne $q.target){throw 'calendar_target_missing'}
  $owner=if($q.op -eq 'remove'){$q.eventId}else{$q.event.eventId}
  if ($q.external) {
    $ids=$q.external.Split(':')
    if($ids.Count -ne 3 -or ($ids -notmatch '^[0-9a-fA-F]+$').Count -gt 0){throw 'calendar_state_invalid'}
    try {$item=$ns.GetItemFromID($ids[2],$ids[0])} catch {
      if ($_.Exception.HResult -eq -2147221233){if($q.op -eq 'remove'){reply @{};return};throw 'calendar_copy_missing'}
      throw
    }
    if ($item.Class -ne 26 -or $item.UserProperties.Item('AnjianEventId').Value -cne $owner){throw 'calendar_copy_not_owned'}
    if($item.Parent.EntryID -ne $ids[1] -or $item.Parent.StoreID -ne $ids[0]){throw 'calendar_copy_moved'}
    if ($q.op -eq 'remove'){$item.Delete();reply @{};return}
    if ($target -ne ($ids[0]+':'+$ids[1])){throw 'calendar_copy_moved'}
  } else {
    if ($q.op -ne 'upsert'){throw 'calendar_state_invalid'}
    # A previous save can succeed before the local link is persisted.
    $field='AnjianEventId'
    if (!$folder.UserDefinedProperties.Find($field)){ $null=$folder.UserDefinedProperties.Add($field,1) }
    $safe=$owner.Replace("'","''")
    $matches=$folder.Items.Restrict("[$field] = '$safe'")
    if ($matches.Count -gt 1){throw 'calendar_duplicate_copies'}
    if ($matches.Count -eq 1){$item=$matches.Item(1);if($item.Class -ne 26){throw 'calendar_copy_not_owned'}}
    else {$item=$folder.Items.Add(1);$mark=$item.UserProperties.Add($field,1,$true);$mark.Value=$owner;$item.ReminderSet=$false}
  }
  $e=$q.event
  $item.Subject=$e.title;$item.Body=$e.notes;$item.Location=$e.location
  $item.AllDayEvent=[bool]$e.allDay;$item.Start=(localDate $e.start);$item.End=(localDate $e.end)
  $item.Save();reply @{id=($target+':'+$item.EntryID)}
} catch { $code=$_.Exception.Message;if($code -notmatch '^calendar_[a-z_]+$'){$code='windows_outlook_unavailable'};reply @{error=$code} }
