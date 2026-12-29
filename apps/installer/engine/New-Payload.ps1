# Chaque édition est contrôlée avant assemblage. Les composants identiques (notamment
# Electron et PostgreSQL) n'occupent qu'une fois de la place dans le programme livré.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Trial,
    [Parameter(Mandatory)][string]$Company,
    [Parameter(Mandatory)][string]$Web,
    [Parameter(Mandatory)][string]$Manager,
    [Parameter(Mandatory)][string]$Output,
    [string]$NodePath = (Get-Command node.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source,
    [string]$NodeLicense,
    [string]$ServerDirectory
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression
if (-not $NodeLicense) { $NodeLicense = Join-Path $PSScriptRoot '..\assets\node-v22.17.1-LICENSE.txt' }
if (-not $ServerDirectory) { $ServerDirectory = Join-Path $PSScriptRoot '..\server' }

# Je contrôle chaque parent, car une jonction pourrait substituer un paquet ou un dossier de données.
function Get-PlainPath([string]$Path) {
    $full = [IO.Path]::GetFullPath($Path)
    for ($cursor = $full; $cursor; $cursor = [IO.Path]::GetDirectoryName($cursor)) {
        if ([IO.File]::GetAttributes($cursor) -band [IO.FileAttributes]::ReparsePoint) {
            throw "Lien interdit dans le chemin de fabrication $full."
        }
    }
    return $full
}

# Le serveur sert le client navigateur compilé séparément. La variante Electron
# exige son pont natif et empêcherait la connexion d'un navigateur ordinaire.
function Get-WebFiles([string]$Directory) {
    if ($Directory -notmatch '^[A-Za-z]:[\\/]') { throw 'Chemin web absolu requis.' }
    $folder = Get-PlainPath $Directory
    $children = @(Get-ChildItem -LiteralPath $folder -Force)
    if ($children.Count -ne 2 -or $children.Name -cnotcontains 'index.html' -or $children.Name -cnotcontains 'assets') {
        throw 'Le dossier web doit contenir seulement index.html et assets.'
    }
    $index = Get-PlainPath (Join-Path $folder 'index.html')
    $assets = Get-PlainPath (Join-Path $folder 'assets')
    if (-not [IO.File]::Exists($index) -or -not [IO.Directory]::Exists($assets)) { throw 'Structure web incorrecte.' }
    $files = [ordered]@{ 'index.html' = $index }
    foreach ($asset in (Get-ChildItem -LiteralPath $assets -Force | Sort-Object Name)) {
        if ($asset.PSIsContainer -or $asset.Length -eq 0 -or
            $asset.Name -cnotmatch '^[A-Za-z0-9_][A-Za-z0-9_.-]*-[A-Za-z0-9_-]{8,32}\.(js|css|png|svg|webp|jpg|jpeg|woff2?)$') {
            throw "Ressource web inattendue $($asset.Name)."
        }
        $files.Add('assets/' + $asset.Name, (Get-PlainPath $asset.FullName))
    }
    $html = [IO.File]::ReadAllText($index)
    $entry = $false
    foreach ($ref in [regex]::Matches($html, '(?:src|href)="(?:\./|/)?(assets/[^"]+)"')) {
        $name = $ref.Groups[1].Value
        if ($files.Keys -cnotcontains $name) { throw "Ressource web absente $name." }
        if ($name.EndsWith('.js')) { $entry = $true }
    }
    if (-not $entry) { throw "Point d’entrée JavaScript du client web absent." }
    return $files
}

# Je reprends le contrôle indépendant du paquet Electron. Un rapport manquant arrête
# la fabrication pour éviter d'en fabriquer un à partir d'une installation déjà utilisée.
function Get-EditionManifest([string]$Directory, [string]$Edition) {
    $directory = Get-PlainPath $Directory
    $report = Get-PlainPath (Join-Path (Split-Path $directory -Parent) 'verification.json')
    $verifier = Join-Path $PSScriptRoot '..\..\desktop\scripts\verify-package.cjs'
    $null = & $NodePath $verifier $directory $Edition
    if ($LASTEXITCODE -ne 0) { throw "Paquet non conforme pour $Edition." }
    $manifest = Get-Content -LiteralPath $report -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($manifest.edition -cne $Edition -or $manifest.files.Count -ne $manifest.count) {
        throw 'Rapport de vérification incompatible.'
    }
    return $manifest
}

# Je lis et compresse le même fichier verrouillé en lecture. Le manifeste ne contient
# aucun chemin du poste de fabrication, uniquement la destination relative et son empreinte.
function Add-PayloadFile([string]$Group, [string]$Edition, [string]$Name, [string]$File, [string]$Expected) {
    if ($Name -match '[\x00-\x1f\\:]|^/|(^|/)\.{1,2}(/|$)') { throw "Nom de fichier interdit $Name." }
    $inputFile = [IO.File]::OpenRead((Get-PlainPath $File))
    try {
        $digest = [BitConverter]::ToString($sha.ComputeHash($inputFile)).Replace('-', '').ToLowerInvariant()
        if ($Expected -and $digest -ne $Expected) { throw "Empreinte invalide pour $Name." }
        if ($objects.Add($digest)) {
            $entry = $archive.CreateEntry("objects/$digest", [IO.Compression.CompressionLevel]::Optimal)
            $inputFile.Position = 0
            $stream = $entry.Open()
            try { $inputFile.CopyTo($stream) } finally { $stream.Dispose() }
        }
        $lines.Add((@($Group, $Edition, $inputFile.Length, $digest, $Name) -join [char]9))
    } finally { $inputFile.Dispose() }
}

# Le binaire de distribution et sa notice font une paire. Toute mise à jour de Node
# impose de vérifier les deux fichiers avant d'autoriser la fabrication suivante.
$NodePath = Get-PlainPath $NodePath
$NodeLicense = Get-PlainPath $NodeLicense
$nodeHash = '0F1098A455C7058DAAACCD660D3A71DFED1CC0FFE8BEA826170A7807D36FCEF2'
$licenseHash = '1AE62E2015784BA438DB7B04EBD33F3C4FF3EFDB824C111C4ECECD99945FD52D'
if ((Get-FileHash -LiteralPath $NodePath).Hash -ne $nodeHash -or
    (Get-FileHash -LiteralPath $NodeLicense).Hash -ne $licenseHash) {
    throw 'Runtime Node.js 22.17.1 ou licence inattendus.'
}
$Manager = Get-PlainPath $Manager
$Output = [IO.Path]::GetFullPath($Output)
$null = Get-PlainPath ([IO.Path]::GetDirectoryName($Output))
$ServerDirectory = Get-PlainPath $ServerDirectory
$webFiles = Get-WebFiles $Web
if ($Output.StartsWith([IO.Path]::GetFullPath($Web).TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Le fichier ZIP doit rester hors du client web.'
}
$packages = [ordered]@{ trial = [IO.Path]::GetFullPath($Trial); company = [IO.Path]::GetFullPath($Company) }
$reports = @{}
foreach ($edition in $packages.Keys) {
    if ($Output.StartsWith($packages[$edition].TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Le fichier ZIP doit rester hors des paquets contrôlés.'
    }
    $reports[$edition] = Get-EditionManifest $packages[$edition] $edition
}
if ($reports.trial.packageVersion -ne $reports.company.packageVersion) { throw 'Versions différentes.' }

# Je crée exclusivement une nouvelle archive. En cas d'échec, aucun fichier existant
# n'est remplacé et aucune empreinte exploitable n'est renvoyée au compilateur.
$lines = [Collections.Generic.List[string]]::new()
$objects = [Collections.Generic.HashSet[string]]::new()
$outputFile = [IO.File]::Open($Output, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
try {
    $archive = [IO.Compression.ZipArchive]::new($outputFile, [IO.Compression.ZipArchiveMode]::Create)
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        Add-PayloadFile 'all' '*' 'DonjManager.exe' $Manager ''
        Add-PayloadFile 'server' '*' 'node.exe' $NodePath $nodeHash
        Add-PayloadFile 'server' '*' 'LICENSE.node.txt' $NodeLicense $licenseHash
        foreach ($name in $webFiles.Keys) {
            Add-PayloadFile 'server' '*' "resources/web/$name" $webFiles[$name] ''
        }
        # Liste fermée des modules requis par le serveur. Les tests ne sont jamais livrés.
        foreach ($name in @('server.cjs', 'config.cjs', 'private.cjs', 'database.cjs', 'gateway.cjs', 'first-run.cjs')) {
            Add-PayloadFile 'server' '*' $name (Join-Path $ServerDirectory $name) ''
        }
        foreach ($edition in $packages.Keys) {
            foreach ($file in $reports[$edition].files) {
                $group = switch -Regex ($file.name) {
                    '^LICENCE-DONJ-STOCK-PRO\.txt$' { 'all'; break }
                    '^resources/(api|postgresql)/' { 'runtime'; break }
                    '^resources/web/' { 'desktop'; break }
                    default { 'desktop' }
                }
                Add-PayloadFile $group $edition $file.name (Join-Path $packages[$edition] $file.name) $file.sha256
            }
        }
        $writer = [IO.StreamWriter]::new($archive.CreateEntry('manifest-v1.tsv').Open(), [Text.UTF8Encoding]::new($false))
        try { foreach ($line in $lines) { $writer.WriteLine($line) } } finally { $writer.Dispose() }
    } finally { $sha.Dispose(); $archive.Dispose() }
} finally { $outputFile.Dispose() }
(Get-FileHash -LiteralPath $Output -Algorithm SHA256).Hash
