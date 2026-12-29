# Ce script prepare uniquement les composants PostgreSQL necessaires a DONJ STOCK PRO.
# Je verifie la taille et l'empreinte de l'archive officielle avant toute extraction afin
# de ne jamais livrer un moteur de base incomplet ou modifie pendant le telechargement.
param(
  [string]$DestinationDirectory
)

$ErrorActionPreference = "Stop"
$scriptDirectory = Split-Path -Parent $MyInvocation.MyCommand.Path
$desktopDirectory = [System.IO.Path]::GetFullPath((Join-Path $scriptDirectory ".."))
$cacheDirectory = Join-Path $desktopDirectory ".cache"
$archiveName = "postgresql-18.4-2-windows-x64-binaries.zip"
$archivePath = Join-Path $cacheDirectory $archiveName
$expectedSize = 337445815
$expectedSha256 = "02E239529ED7833D169F98D915D3FEFFE0813264B08B3AE353E78E8B9C97E1A6"

if ([string]::IsNullOrWhiteSpace($DestinationDirectory)) {
  throw "Destination neuve obligatoire."
}

$destinationPath = [System.IO.Path]::GetFullPath($DestinationDirectory)

# Je refuse toute autre cible, meme sous apps\desktop, avant un telechargement ou un nettoyage.
function Assert-PostgresDestination {
  & node (Join-Path $scriptDirectory "package-safety.cjs") $destinationPath
  if ($LASTEXITCODE -ne 0) { throw "Destination PostgreSQL refusee." }
}
Assert-PostgresDestination

function Assert-DesktopChildPath {
  param([string]$PathToCheck)

  $desktopPrefix = $desktopDirectory.TrimEnd('\') + '\'
  if (-not $PathToCheck.StartsWith($desktopPrefix, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "Le chemin PostgreSQL doit rester dans apps\desktop : $PathToCheck"
  }
}

function Assert-LastCommandSucceeded {
  param([string]$Operation)

  if ($LASTEXITCODE -ne 0) {
    throw "$Operation a echoue avec le code $LASTEXITCODE."
  }
}

Assert-DesktopChildPath -PathToCheck $destinationPath
if (-not (Test-Path -LiteralPath $archivePath -PathType Leaf)) {
  throw "Archive officielle PostgreSQL absente du cache. Consultez le guide de fabrication hors ligne."
}

$archiveInfo = Get-Item -LiteralPath $archivePath
if ($archiveInfo.Length -ne $expectedSize) {
  throw "L'archive PostgreSQL a une taille inattendue ($($archiveInfo.Length) octets)."
}

# Je calcule l'empreinte avec .NET pour conserver le controle meme quand le script
# Windows PowerShell est lance depuis un terminal PowerShell plus recent.
$hashAlgorithm = [System.Security.Cryptography.SHA256]::Create()
$archiveStream = [System.IO.File]::OpenRead($archivePath)
try {
  $actualHash = [System.BitConverter]::ToString($hashAlgorithm.ComputeHash($archiveStream)).Replace('-', '')
}
finally {
  $archiveStream.Dispose()
  $hashAlgorithm.Dispose()
}
if ($actualHash -ne $expectedSha256) {
  throw "L'empreinte SHA-256 de PostgreSQL est invalide : $actualHash"
}

# Je decompresse seulement les repertoires et les notices indispensables.
# Une reservation utilisee ou deja presente n'est jamais nettoyee ni reutilisee.
Assert-PostgresDestination
New-Item -ItemType Directory -Path $destinationPath -ErrorAction Stop | Out-Null
& tar.exe -xf $archivePath -C $destinationPath --strip-components=1 "pgsql/bin" "pgsql/lib" "pgsql/share" "pgsql/server_license.txt" "pgsql/commandlinetools_3rd_party_licenses.txt"
Assert-LastCommandSucceeded -Operation "L'extraction de PostgreSQL"
foreach ($component in @("postgres", "initdb", "pg_ctl", "psql", "createdb", "pg_dump", "pg_restore")) {
  if (-not (Test-Path -LiteralPath (Join-Path $destinationPath "bin\$component.exe") -PathType Leaf)) {
    throw "Composant PostgreSQL requis absent : $component"
  }
}
Write-Host "PostgreSQL 18 controle et extrait dans le dossier reserve."
