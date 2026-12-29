# Je construis un assistant Windows autonome avec le compilateur .NET Framework
# local. Les deux éditions passent le contrôle des fichiers avant compression.
[CmdletBinding(DefaultParameterSetName='Distribution')]
param(
    [Parameter(Mandatory,ParameterSetName='Distribution')][string]$Trial,
    [Parameter(Mandatory,ParameterSetName='Distribution')][string]$Company,
    [Parameter(Mandatory,ParameterSetName='Test')][switch]$Test
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$root = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..\..'))
$runtime = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319'
$csc = Join-Path $runtime 'csc.exe'
$work = Join-Path $root ('.temp\donj-' + [guid]::NewGuid().ToString('N').Substring(0,10))
$null = New-Item -ItemType Directory -Path $work
Write-Host "Travail dans $work"
$icon = Join-Path $work 'donj.ico'
& "$PSScriptRoot\New-Icon.ps1" -Path $icon
$flags = @('/nologo','/platform:x64','/optimize+','/warnaserror+','/debug-','/codepage:65001',
    "/win32icon:$icon", "/win32manifest:$PSScriptRoot\app.manifest",
    '/r:System.dll,System.Core.dll,System.Drawing.dll,System.Net.Http.dll,System.Security.dll,System.Web.Extensions.dll,System.IO.Compression.dll,System.Windows.Forms.dll,System.Xml.dll,Microsoft.CSharp.dll')
$common = @("$PSScriptRoot\AssemblyInfo.cs","$work\Assets.cs")
$common += @(Get-ChildItem "$PSScriptRoot\shared\*.cs","$PSScriptRoot\engine\Deployment*.cs" -File | ForEach-Object FullName)

# L'empreinte attendue est compilée dans l'assistant, en dehors du ZIP.
# Le gestionnaire n'a pas d'archive et ne sert jamais à installer.
function Set-PayloadHash([string]$Digest) {
    if ($Digest -notmatch '^[0-9a-f]{64}$') { throw 'Empreinte de fabrication absente.' }
    $source = 'namespace Donj.Setup { internal static class Assets { internal static readonly string PayloadHash = "' + $Digest.ToLowerInvariant() + '"; } }'
    [IO.File]::WriteAllText("$work\Assets.cs",$source)
}
Set-PayloadHash ('0' * 64)
$manager = "$work\DonjManager.exe"
$hostFiles = @(Get-ChildItem "$PSScriptRoot\manager\*.cs" -File | ForEach-Object FullName)
& $csc @flags /target:winexe /define:MANAGER "/out:$manager" @common @hostFiles
if ($LASTEXITCODE) { throw 'Échec de compilation du gestionnaire.' }
$ui = @(Get-ChildItem "$PSScriptRoot\wizard\*.cs" -File | ForEach-Object FullName)
$ui += @('/r:System.Xaml.dll',"/r:$runtime\WPF\PresentationCore.dll","/r:$runtime\WPF\PresentationFramework.dll","/r:$runtime\WPF\WindowsBase.dll",
    "/resource:$PSScriptRoot\wizard\Shell.xaml,shell.xaml","/resource:$root\apps\web\src\assets\donj.png,donj.png",
    "/resource:$root\LICENSE,license.txt","/resource:$PSScriptRoot\assets\warehouse.png,warehouse.png","/resource:$PSScriptRoot\assets\network.png,network.png")
if ($Test) {
    # Le programme de recette rend les vues hors écran et ne peut pas installer.
    & $csc @flags /target:exe /main:Donj.Setup.Tests "/out:$work\SetupTests.exe" @common @ui "$PSScriptRoot\tests\SetupTests.cs"
    if ($LASTEXITCODE) { throw 'Échec de compilation de la recette.' }
    & "$work\SetupTests.exe" $work
    if ($LASTEXITCODE) { throw 'Échec de la recette.' }
    return
}

$web = "$work\web"
& node.exe "$PSScriptRoot\build-web.cjs" $web
if ($LASTEXITCODE) { throw 'Échec de compilation du poste réseau.' }
$payload = "$work\payload.zip"
$hash = & "$PSScriptRoot\engine\New-Payload.ps1" -Trial (Resolve-Path -LiteralPath $Trial).Path -Company (Resolve-Path -LiteralPath $Company).Path -Web $web -Manager $manager -Output $payload
Set-PayloadHash $hash
$delivery = Join-Path $work 'DONJ-STOCK-PRO'
$null = New-Item -ItemType Directory -Path $delivery
$setup = Join-Path $delivery 'install.exe'
& $csc @flags /target:winexe "/out:$setup" @common @ui "/resource:$payload,payload.zip"
if ($LASTEXITCODE) { throw "Échec de compilation de l'assistant." }
$digest = (Get-FileHash -LiteralPath $setup -Algorithm SHA256).Hash
[IO.File]::WriteAllLines("$setup.sha256",@("$digest  install.exe"),[Text.Encoding]::ASCII)
Copy-Item -LiteralPath "$PSScriptRoot\LIRE-AVANT-INSTALLATION.txt" -Destination $delivery
Get-Item -LiteralPath $setup | Select-Object FullName,Length,@{Name='SHA256';Expression={$digest}}
