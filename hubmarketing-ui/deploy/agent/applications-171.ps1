param([Parameter(Mandatory=$true)][string]$Root)
$ErrorActionPreference='Stop'
$bundle=Join-Path $Root 'incoming\applications-1.0.171'
$status=Join-Path $Root 'applications-1.0.171-status.json'
$base='C:\Users\amat.arnaud\Documents\H-FLOW'
$server=Join-Path $base 'server'
$sage=Join-Path $base 'SageStockApi\bin\x86\Release\net8.0'
$backup=Join-Path $Root ('backups\applications-1.0.171-'+(Get-Date -Format 'yyyyMMdd-HHmmss'))
$agent=Join-Path $env:ProgramData 'HouseInsight\deploy-agent\deploy-agent.ps1'
$agentBackup=$agent+'.before-applications-1.0.171.bak'
function State($state,$message,$details=$null){@{state=$state;message=$message;at=(Get-Date).ToString('o');host=$env:COMPUTERNAME;backup=$backup;details=$details}|ConvertTo-Json -Depth 5|Set-Content $status -Encoding UTF8}
function Http($url,$method='GET',$body=$null){
 $r=[Net.HttpWebRequest]::Create($url);$r.Proxy=$null;$r.Timeout=5000;$r.ReadWriteTimeout=5000;$r.Method=$method
 if($null-ne $body){$r.ContentType='application/json';$b=[Text.Encoding]::UTF8.GetBytes(($body|ConvertTo-Json));$r.ContentLength=$b.Length;$s=$r.GetRequestStream();$s.Write($b,0,$b.Length);$s.Close()}
 $response=$r.GetResponse();try{$reader=New-Object IO.StreamReader($response.GetResponseStream());return ($reader.ReadToEnd()|ConvertFrom-Json)}finally{$response.Close()}
}
function WaitApi($url){for($i=0;$i-lt 15;$i++){try{return(Http $url)}catch{Start-Sleep -Seconds 2}}throw "Service indisponible: $url"}
function StopRuntime($task,$port,$exe,$argument){
 Stop-ScheduledTask -TaskName $task -ErrorAction Stop
 Start-Sleep -Seconds 2
 $connections=@(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue)
 foreach($processId in @($connections.OwningProcess|Select-Object -Unique)){
  $p=Get-CimInstance Win32_Process -Filter "ProcessId=$processId"
  if($p.ExecutablePath -ine $exe -or ($argument -and $p.CommandLine -notlike "*$argument*")){throw "Processus inattendu sur le port $port"}
  Stop-Process -Id $processId -Force
 }
}
$changed=$false
try{
 State 'validating' 'Verification des fichiers et sauvegarde'
 $manifest=Get-Content (Join-Path $bundle 'manifest.json') -Raw|ConvertFrom-Json
 $allowed=@('auth.js','routes.js','houseAccess.js','SageStockApi.dll','SageStockApi.pdb','SalesDocumentsController.cs')
 foreach($f in $manifest.files){if($allowed -notcontains $f.name){throw 'Fichier non autorise'};if((Get-FileHash (Join-Path $bundle $f.name) -Algorithm SHA256).Hash -ine $f.sha256){throw "Empreinte incorrecte: $($f.name)"}}
 if($manifest.files.Count -ne 6){throw 'Livraison incomplete'}
 New-Item -ItemType Directory -Path $backup -Force|Out-Null
 foreach($name in @('auth.js','routes.js','houseAccess.js')){if(Test-Path (Join-Path $server $name)){Copy-Item (Join-Path $server $name) (Join-Path $backup $name)}}
 foreach($name in @('SageStockApi.dll','SageStockApi.pdb')){Copy-Item (Join-Path $sage $name) (Join-Path $backup $name)}
 $configHash=(Get-FileHash (Join-Path $sage 'appsettings.json')).Hash
 $previous=Http 'http://127.0.0.1:5300/api/sage/config/database'
 State 'restarting' 'Mise a jour et redemarrage Sage et H-Flow'
 StopRuntime 'H-Flow SageStockApi' 5300 (Join-Path $sage 'SageStockApi.exe') ''
 $changed=$true
 foreach($name in @('SageStockApi.dll','SageStockApi.pdb')){Copy-Item (Join-Path $bundle $name) (Join-Path $sage $name) -Force}
 Copy-Item (Join-Path $bundle 'SalesDocumentsController.cs') (Join-Path $base 'SageStockApi\Controllers\SalesDocumentsController.cs') -Force
 Start-ScheduledTask -TaskName 'H-Flow SageStockApi'
 $sales=WaitApi 'http://127.0.0.1:5300/api/sage/sales/status'
 if($previous.activeDatabaseName -and $sales.database -ine $previous.activeDatabaseName){Http 'http://127.0.0.1:5300/api/sage/config/database' 'POST' @{databaseName=$previous.activeDatabaseName}|Out-Null;$sales=Http 'http://127.0.0.1:5300/api/sage/sales/status'}
 if(!$sales.ok -or $sales.salesVersion-ne 1){throw 'Connecteur de vente non disponible'}
 StopRuntime 'H-Flow Serveur' 80 'C:\Program Files\nodejs\node.exe' 'index.js'
 foreach($name in @('auth.js','routes.js','houseAccess.js')){Copy-Item (Join-Path $bundle $name) (Join-Path $server $name) -Force}
 Start-ScheduledTask -TaskName 'H-Flow Serveur'
 $flow=WaitApi 'http://127.0.0.1/api/health'
 $hi=Http 'http://127.0.0.1:4000/api/inventaire/sales/status'
 if((Get-FileHash (Join-Path $sage 'appsettings.json')).Hash-ne $configHash){throw 'Configuration Sage modifiee'}
 State 'ok' 'Sage et H-Flow mis a jour et redemarres' @{sage=$sales;hflow=$flow;magasin=$hi}
}catch{
 $message=$_.Exception.Message
 if($changed){
  try{
   Stop-ScheduledTask -TaskName 'H-Flow Serveur' -ErrorAction SilentlyContinue
   Stop-ScheduledTask -TaskName 'H-Flow SageStockApi' -ErrorAction SilentlyContinue
   Start-Sleep -Seconds 2
   Get-CimInstance Win32_Process | Where-Object {$_.ExecutablePath -ieq (Join-Path $sage 'SageStockApi.exe')} | ForEach-Object {Stop-Process -Id $_.ProcessId -Force}
   foreach($name in @('SageStockApi.dll','SageStockApi.pdb')){Copy-Item (Join-Path $backup $name) (Join-Path $sage $name) -Force}
   foreach($name in @('auth.js','routes.js','houseAccess.js')){if(Test-Path (Join-Path $backup $name)){Copy-Item (Join-Path $backup $name) (Join-Path $server $name) -Force}}
   Start-ScheduledTask -TaskName 'H-Flow SageStockApi';Start-ScheduledTask -TaskName 'H-Flow Serveur'
  }catch{$message+='; retour arriere: '+$_.Exception.Message}
 }
 State 'failed' $message
}finally{
 if(Test-Path (Join-Path $bundle 'request.json')){Move-Item (Join-Path $bundle 'request.json') (Join-Path $bundle 'processed-request.json') -Force}
 if(Test-Path $agentBackup){Copy-Item $agentBackup $agent -Force}
}
