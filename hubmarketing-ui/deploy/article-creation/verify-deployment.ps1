param([string]$Version='1.0.179')
$ErrorActionPreference='Stop'
$localStatus=Join-Path $env:ProgramData 'HouseInsight\article-creation-deployment.json'
$sharedStatus=$null
try{$share=Get-CimInstance Win32_Share -Filter "Name='Server-H01'";if($share){$sharedStatus=Join-Path $share.Path ('house-insight\article-creation-'+$Version+'-status.json')}}catch{}
function Save-Status($data){$data.at=(Get-Date).ToString('o');$json=$data|ConvertTo-Json -Depth 8;$json|Set-Content -LiteralPath $localStatus -Encoding utf8;if($sharedStatus){$json|Set-Content -LiteralPath $sharedStatus -Encoding utf8}}
function Request-Json([string]$route,[bool]$post=$false,[int]$timeout=5000){
 $r=[System.Net.HttpWebRequest]::Create('http://127.0.0.1:4000/api/articles'+$route);$r.Proxy=$null;$r.Timeout=$timeout;$r.ReadWriteTimeout=$timeout
 if($post){$r.Method='POST';$r.ContentType='application/json';$bytes=[Text.Encoding]::UTF8.GetBytes('{}');$r.ContentLength=$bytes.Length;$stream=$r.GetRequestStream();try{$stream.Write($bytes,0,$bytes.Length)}finally{$stream.Dispose()}}
 try{$response=$r.GetResponse();try{$reader=New-Object IO.StreamReader($response.GetResponseStream());$body=$reader.ReadToEnd();return($body|ConvertFrom-Json)}finally{$response.Close()}}
 catch [System.Net.WebException]{if($_.Exception.Response){$reader=New-Object IO.StreamReader($_.Exception.Response.GetResponseStream());try{$body=$reader.ReadToEnd()}finally{$reader.Dispose()};try{$errorBody=$body|ConvertFrom-Json;throw $errorBody.error}catch{throw $body}};throw}
}
try{
 Save-Status ([ordered]@{version=$Version;state='checking';ok=$false;database='HOUSE_TEST';message='Verification native depuis le serveur en cours.'})
 $ready=$false
 for($i=0;$i -lt 40;$i++){try{$me=Request-Json '/me';if($me.mode -eq 'native'){$ready=$true;break}}catch{};Start-Sleep -Seconds 3}
 if(!$ready){throw 'API Articles native indisponible apres redemarrage.'}
 $result=Request-Json '/self-test' $true 900000
 if(!$result.ok -or !$result.created -or !$result.verified -or !$result.removed){throw 'Le test natif ou son nettoyage ne sont pas confirmes.'}
 Save-Status ([ordered]@{version=$Version;state='ok';ok=$true;database='HOUSE_TEST';result=$result;message='Creation native, relecture, rejeu et nettoyage verifies sur le serveur.'})
 Write-Host ('Creation Sage verifiee dans HOUSE_TEST, reference technique nettoyee : '+$result.articleRef)
}catch{Save-Status ([ordered]@{version=$Version;state='failed';ok=$false;database='HOUSE_TEST';error=$_.Exception.Message});Write-Host ('Verification Articles en echec : '+$_.Exception.Message);exit 1}
