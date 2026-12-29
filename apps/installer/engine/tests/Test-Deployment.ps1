# J'exerce le moteur Windows comme une bibliothèque .NET 4.8, sans fenêtre,
# registre ni raccourci. Le ZIP réel est optionnel pour refaire aussi la recette
# d'intégration avec les paquets vérifiés, sans démarrer le moindre programme.
[CmdletBinding()]
param([string]$Payload)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
$engine = Split-Path $PSScriptRoot -Parent
$root = [IO.Path]::GetFullPath((Join-Path $engine '..\..\..\.temp'))
$work = Join-Path $root ('dj-' + [guid]::NewGuid().ToString('N').Substring(0,12))
$null = New-Item -ItemType Directory -Path $work
$outside = New-Item -ItemType Directory -Path (Join-Path $work 'extérieur')
$null = New-Item -ItemType Junction -Path (Join-Path $work 'jonction') -Target $outside.FullName

# Le petit paquet de recette ne contient que des noms et des octets fictifs. Chaque
# échec simule une erreur différente pendant la fabrication ou le transport.
function New-SampleZip([string]$Case) {
    $file = Join-Path $work "$Case.zip"
    $out = [IO.File]::Open($file, [IO.FileMode]::CreateNew)
    $zip = [IO.Compression.ZipArchive]::new($out, [IO.Compression.ZipArchiveMode]::Create)
    $sha = [Security.Cryptography.SHA256]::Create()
    $lines = [Collections.Generic.List[string]]::new()
    $groups = [ordered]@{
        all = @('LICENCE-DONJ-STOCK-PRO.txt','DonjManager.exe')
        server = @('node.exe','LICENSE.node.txt','server.cjs','database.cjs','private.cjs','first-run.cjs','config.cjs','gateway.cjs')
        runtime = @('resources/api/stock-api.exe','resources/web/index.html','resources/postgresql/bin/postgres.exe')
        desktop = @('DonjStockPro.exe','resources/edition.txt','vulkan-1.dll')
    }
    try {
        foreach ($group in $groups.Keys) {
            foreach ($name in $groups[$group]) {
                foreach ($edition in @('trial','company')) {
                    $bytes = [Text.Encoding]::UTF8.GetBytes("$edition-$name")
                    if ($name -eq 'resources/edition.txt') { $bytes = [Text.Encoding]::UTF8.GetBytes($edition) }
                    $hash = [BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','').ToLowerInvariant()
                    $stream = $zip.CreateEntry("objects/$hash").Open()
                    try {
                        if ($Case -eq 'corrupt' -and $name -eq 'DonjManager.exe') { $bytes[0] = 0 }
                        $stream.Write($bytes, 0, $bytes.Length)
                    } finally { $stream.Dispose() }
                    $dest = if ($Case -eq 'escape' -and $name -eq 'DonjManager.exe') { '../DonjManager.exe' } else { $name }
                    $lines.Add((@($group, $edition, $bytes.Length, $hash, $dest) -join [char]9))
                }
            }
        }
        if ($Case -eq 'duplicate') { $lines.Add($lines[0]) }
        $writer = [IO.StreamWriter]::new($zip.CreateEntry('manifest-v1.tsv').Open())
        try { foreach ($line in $lines) { $writer.WriteLine($line) } } finally { $writer.Dispose() }
    } finally { $sha.Dispose(); $zip.Dispose(); $out.Dispose() }
    return $file
}

# Le compilateur embarque la ressource exactement comme le futur assistant WPF.
function Invoke-DeploymentTest([string]$Zip, [string]$Case) {
    $hash = (Get-FileHash -LiteralPath $Zip).Hash
    if ($Case -eq 'digest') { $hash = '0' * 64 }
    $source = Join-Path $work "$Case.cs"
    $dll = Join-Path $work "$Case.dll"
    Set-Content -LiteralPath $source -Encoding UTF8 -Value ('namespace Donj.Setup { internal static class Assets { public const string PayloadHash = "' + $hash + '"; } }')
    $compiler = "$env:WINDIR\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
    $files = (Get-ChildItem -LiteralPath $engine -Filter 'Deployment*.cs' -File).FullName
    & $compiler /nologo /target:library /warnaserror /codepage:65001 /langversion:5 /r:System.IO.Compression.dll /r:Microsoft.CSharp.dll "/resource:$Zip,payload.zip" "/out:$dll" $source $files "$PSScriptRoot\DeploymentTests.cs"
    if ($LASTEXITCODE -ne 0) { throw 'Échec de compilation du moteur.' }
    $assembly = [Reflection.Assembly]::LoadFile($dll)
    $method = if ($Case -eq 'valid') { 'Run' } else { 'Reject' }
    $argsForTest = [string[]]@($work)
    $null = $assembly.GetType('Donj.Setup.DeploymentTests').GetMethod($method).Invoke($null, $argsForTest)
    Write-Output "OK $Case"
}
foreach ($case in @('digest','duplicate','escape','corrupt')) {
    Invoke-DeploymentTest (New-SampleZip $case) $case
}
if (-not $Payload) { $Payload = New-SampleZip 'valid' }
Invoke-DeploymentTest ([IO.Path]::GetFullPath($Payload)) 'valid'
if ((Get-ChildItem -LiteralPath $outside.FullName -Force)) { throw 'Écriture hors du dossier autorisé.' }
Write-Output "Recette isolée terminée dans $work"
