# Je construis une sonde .NET Framework séparée de l'assistant WPF. Chaque
# passage travaille sous .temp dans un dossier court et inédit. Je conserve
# le rapport et les bases synthétiques sans toucher aux programmes installés.
[CmdletBinding(DefaultParameterSetName='Run')]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Run')][Alias('Exe')][string]$Installer,
    [Parameter(ParameterSetName='Run')][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256,
    [Parameter(ParameterSetName='Run')][switch]$ServerOnly,
    [Parameter(Mandatory=$true,ParameterSetName='Compile')][switch]$CompileOnly
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..\..'))
$base = Join-Path $root '.temp'
$null = [IO.Directory]::CreateDirectory($base)
if ((Get-Item -LiteralPath $base -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) {
    throw 'La recette exige un dossier .temp local non redirigé.'
}
$job = New-Item -ItemType Directory -Path (Join-Path $base ('it-' + [guid]::NewGuid().ToString('N').Substring(0,12)))
$work = $job.FullName
Write-Output "Dossier de recette réservé : $work"
$setup = Split-Path $PSScriptRoot -Parent
$hostFile = Join-Path $setup 'manager\ServerHost.cs'
$shared = @(Get-ChildItem -LiteralPath (Join-Path $setup 'shared') -Filter '*.cs' -File | Select-Object -ExpandProperty FullName)
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$runner = Join-Path $work 'SmokePackage.exe'

# Aucun point d'entrée de l'assistant, du gestionnaire graphique ni du moteur
# d'installation n'est recompilé ici. Le test doit les lire dans le vrai paquet.
$oldTemp = $env:TEMP
$oldTmp = $env:TMP
$oldTestNode = $env:DONJ_SETUP_TEST_NODE
try {
    $env:TEMP = $work
    $env:TMP = $work
    & $compiler /nologo /target:exe /platform:x64 /langversion:5 /codepage:65001 /warnaserror /nowarn:0649 /r:System.Net.Http.dll /r:System.Security.dll /r:System.Web.Extensions.dll "/out:$runner" "$PSScriptRoot\SmokePackage.cs" $hostFile $shared
    if ($LASTEXITCODE -ne 0) { throw 'Échec de compilation de la sonde de recette.' }
    if ($CompileOnly) { Write-Output 'Sonde compilée sans lancement.'; return }

    # Le chemin et l'empreinte sont les seuls arguments du processus. Les
    # identifiants fictifs sont générés en mémoire par la sonde.
    $package = Get-Item -LiteralPath $Installer -Force
    if ($package.PSIsContainer -or $package.Extension -ne '.exe' -or ($package.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Indiquez le fichier exécutable local du programme d''installation.'
    }
    $hash = (Get-FileHash -LiteralPath $package.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    if ($ExpectedSha256 -and $hash -ne $ExpectedSha256) { throw 'Empreinte de l''assistant différente de la version prévue.' }
    # Le navigateur doit utiliser les dépendances du développeur. La sonde
    # n'essaie jamais de charger un script trouvé dans le dossier déployé.
    if ($env:DONJ_SETUP_BROWSER_TEST -eq '1') {
        $env:DONJ_SETUP_TEST_NODE = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    }
    if ($ServerOnly) { & $runner $package.FullName $hash --server-only }
    else { & $runner $package.FullName $hash }
    if ($LASTEXITCODE -ne 0) { throw 'Recette du programme d''installation non validée. Consultez la dernière étape annoncée.' }
    Write-Output "Rapport : $work\recette.json"
} finally {
    $env:TEMP = $oldTemp
    $env:TMP = $oldTmp
    $env:DONJ_SETUP_TEST_NODE = $oldTestNode
}
