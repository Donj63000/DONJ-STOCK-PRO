# Je garde un point de preparation autonome. Le lanceur cree un dossier neuf
# pour eviter tout remplacement des bases ou ressources d'une autre edition.
param(
  [Parameter(Mandatory=$true)]
  [ValidateSet("trial", "company")]
  [string]$Edition
)
$ErrorActionPreference = "Stop"
& node (Join-Path $PSScriptRoot "package-win.cjs") $Edition --prepare-only
if ($LASTEXITCODE -ne 0) { throw "Preparation du paquet impossible." }
