param([string]$OutputDirectory=(Join-Path $PSScriptRoot 'bridge'))
$ErrorActionPreference='Stop'
$source=Join-Path $PSScriptRoot '..\..\server\modules\article-creation\native'
$taskBuild=Join-Path $env:TEMP ('house-article-build-'+[guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $taskBuild -Force | Out-Null
Copy-Item -LiteralPath (Join-Path $source 'Program.cs'),(Join-Path $source 'Platform.cs'),(Join-Path $source 'HouseArticleBridge.csproj'),(Join-Path $source 'Interop.Objets100cLib.dll') -Destination $taskBuild
& dotnet publish (Join-Path $taskBuild 'HouseArticleBridge.csproj') -c Release -o (Join-Path $taskBuild 'publish') --nologo
if($LASTEXITCODE -ne 0){throw 'Compilation native Sage en echec.'}
New-Item -ItemType Directory -Path $OutputDirectory -Force | Out-Null
Copy-Item -Path (Join-Path $taskBuild 'publish\*') -Destination $OutputDirectory -Recurse -Force
Write-Host ('Adaptateur Sage x86 pret : '+$OutputDirectory)
