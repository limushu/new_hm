$ErrorActionPreference='Stop'
[Console]::InputEncoding=[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false)
$q=[Console]::In.ReadToEnd()|ConvertFrom-Json
function reply($v){[Console]::Write(($v|ConvertTo-Json -Compress -Depth 7))}
function wav($source,$out) {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime
  $null=[Windows.Storage.StorageFile,Windows.Storage,ContentType=WindowsRuntime]
  $null=[Windows.Media.Transcoding.MediaTranscoder,Windows.Media.Transcoding,ContentType=WindowsRuntime]
  $null=[Windows.Media.Transcoding.PrepareTranscodeResult,Windows.Media.Transcoding,ContentType=WindowsRuntime]
  $null=[Windows.Media.MediaProperties.MediaEncodingProfile,Windows.Media.MediaProperties,ContentType=WindowsRuntime]
  $methods=[System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {$_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1}
  function result($op,$type){$m=$methods | Where-Object {$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'} | Select-Object -First 1
    $task=$m.MakeGenericMethod($type).Invoke($null,@($op));$task.GetAwaiter().GetResult()}
  [IO.File]::WriteAllBytes($out,[byte[]]@())
  $src=result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($source)) ([Windows.Storage.StorageFile])
  $dest=result ([Windows.Storage.StorageFile]::GetFileFromPathAsync($out)) ([Windows.Storage.StorageFile])
  $profile=[Windows.Media.MediaProperties.MediaEncodingProfile]::CreateWav(0)
  $profile.Audio.SampleRate=16000;$profile.Audio.ChannelCount=1;$profile.Audio.BitsPerSample=16;$profile.Audio.Bitrate=256000
  $t=[Windows.Media.Transcoding.MediaTranscoder]::new()
  $ready=result ($t.PrepareFileTranscodeAsync($src,$dest,$profile)) ([Windows.Media.Transcoding.PrepareTranscodeResult])
  if (!$ready.CanTranscode){throw 'speech_audio_invalid'}
  $m=$methods | Where-Object {$_.GetParameters()[0].ParameterType.Name -eq 'IAsyncActionWithProgress`1'} | Select-Object -First 1
  $task=$m.MakeGenericMethod([double]).Invoke($null,@($ready.TranscodeAsync()));$task.Wait()
}
try {
 Add-Type -AssemblyName System.Speech
 $model=[System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers()|Where-Object {$_.Culture.Name -eq $q.language}|Select-Object -First 1
 if ($q.op -eq 'support'){reply @{available=($null -ne $model)};return}
 if (!$model){throw 'windows_speech_model_missing'}
 $engine=New-Object System.Speech.Recognition.SpeechRecognitionEngine($model)
 $engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
 try {$engine.SetInputToWaveFile($q.source)} catch {try {wav $q.source $q.output
   # Media Foundation can insert a JUNK chunk before fmt. Feed the negotiated
   # mono 16 kHz PCM payload to SAPI instead of relying on its RIFF parser.
   $pcm=[IO.File]::OpenRead($q.output);$reader=[IO.BinaryReader]::new($pcm)
   $pcm.Position=12;$found=$false
   while($pcm.Position+8 -le $pcm.Length){
     $name=[Text.Encoding]::ASCII.GetString($reader.ReadBytes(4));$bytes=$reader.ReadUInt32()
     if($bytes -gt $pcm.Length-$pcm.Position){throw 'speech_audio_invalid'}
     if($name -eq 'data'){$found=$true;break}
     $pcm.Position+=$bytes+($bytes%2)
   }
   if(!$found){throw 'speech_audio_invalid'}
   $fmt=[System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000,[System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen,[System.Speech.AudioFormat.AudioChannel]::Mono)
   $engine.SetInputToAudioStream($pcm,$fmt)} catch {throw 'speech_audio_invalid'}}
 # One continuous recognizer keeps the audio clock monotonic across pauses.
 Add-Type -ReferencedAssemblies @([System.Speech.Recognition.SpeechRecognitionEngine].Assembly.Location,'System.Web.Extensions') -TypeDefinition @"
using System;
using System.IO;
using System.Text;
using System.Threading;
using System.Speech.Recognition;
using System.Collections.Generic;
using System.Web.Script.Serialization;
public static class AnjianDictation {
 public static object Run(SpeechRecognitionEngine engine,string journal){
  var parts=new List<object>(); var json=new JavaScriptSerializer(); double end=0; int length=0; Exception error=null;
  using(var done=new ManualResetEvent(false)){
   engine.SpeechRecognized+=(sender,e)=>{
    try{var r=e.Result;if(String.IsNullOrWhiteSpace(r.Text))return;
     double start=r.Audio.AudioPosition.TotalSeconds; end=start+r.Audio.Duration.TotalSeconds;
     length+=Encoding.UTF8.GetByteCount(r.Text);if(length>2097152)throw new InvalidDataException();
     var part=new {startSeconds=start,endSeconds=end,text=r.Text};parts.Add(part);
     if(!String.IsNullOrEmpty(journal)) File.AppendAllText(journal,json.Serialize(part)+"\n",new UTF8Encoding(false));
    }catch(Exception ex){error=ex;engine.RecognizeAsyncCancel();}
   };
   engine.RecognizeCompleted+=(sender,e)=>{error=error??e.Error;end=Math.Max(end,e.AudioPosition.TotalSeconds);done.Set();};
   engine.InitialSilenceTimeout=TimeSpan.Zero;engine.BabbleTimeout=TimeSpan.Zero;
   engine.RecognizeAsync(RecognizeMode.Multiple);done.WaitOne();
  }
  if(error!=null)throw error;
  return new {phase="completed",totalSeconds=end,completedSeconds=end,segments=parts,partial=(object)null,error=(string)null};
 }
}
"@
 reply ([AnjianDictation]::Run($engine,$q.journal))
} catch {$code=$_.Exception.Message;if($code -notmatch '^(speech_[a-z_]+|windows_speech_model_missing)$'){$code='speech_unavailable'};reply @{error=$code}}
finally {if($engine){$engine.Dispose()};if($pcm){$pcm.Dispose()}}
