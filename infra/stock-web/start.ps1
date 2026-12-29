# Je démarre seulement les exécutables du dossier vérifié. Chaque entreprise
# dispose de sa base et de son identité. Je ne charge aucun fichier de secrets.
[CmdletBinding()]
param([ValidateSet("Initialize","Verify","Serve")][string]$Action = "Verify")
$ErrorActionPreference = "Stop"
Set-StrictMode -Version Latest
$mode = (Get-Content -LiteralPath (Join-Path $PSScriptRoot "edition.txt") -Raw).Trim()
if ($mode -cnotin @("trial","company")) { throw "Édition inconnue." }
if ($env:DONJ_STOCK_MODE -and $env:DONJ_STOCK_MODE -cne $mode) { throw "Édition incompatible." }
$env:DONJ_STOCK_MODE = $mode
$admin = Join-Path $PSScriptRoot "stock-admin.exe"
$server = Join-Path $PSScriptRoot "stock-api.exe"

# Une erreur d'initialisation doit interrompre la procédure avant toute autre commande.
function Invoke-StockAdministration([string]$Command) {
    & $admin $Command
    if ($LASTEXITCODE -ne 0) { throw "Commande refusée par le serveur de stock." }
}

if ($Action -eq "Initialize") {
    if (!$env:DONJ_STOCK_ADMIN_USERNAME -or !$env:DONJ_STOCK_RUNTIME_ROLE -or !$env:DONJ_STOCK_ADMIN_DATABASE_URL) {
        throw "Renseignez le compte initial, le rôle et la connexion de préparation."
    }
    Invoke-StockAdministration "init"
    # Je passe le secret sur le flux d'entrée du seul enfant, sans le faire
    # transiter par une ligne de commande ou un fichier de configuration.
    $password = Read-Host "Mot de passe initial" -AsSecureString
    $info = [System.Diagnostics.ProcessStartInfo]::new($admin,"bootstrap")
    $info.UseShellExecute = $false
    $info.RedirectStandardInput = $true
    $process = [System.Diagnostics.Process]::Start($info)
    $pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($password)
    try {
        $writer = [System.IO.StreamWriter]::new($process.StandardInput.BaseStream,[System.Text.UTF8Encoding]::new($false))
        $writer.WriteLine([Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer))
        $writer.Dispose()
        $process.WaitForExit()
        if ($process.ExitCode -ne 0) { throw "Compte initial non créé." }
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
        $password.Dispose()
        $process.Dispose()
    }
    if ($mode -ceq "trial") { Invoke-StockAdministration "populate-persistent-trial" }
    return
}

# Le compte du serveur web ne doit jamais hériter de la connexion propriétaire.
if ($env:DONJ_STOCK_ADMIN_DATABASE_URL) { throw "Utilisez une session distincte sans privilèges de préparation." }
Invoke-StockAdministration "verify"
if ($Action -eq "Serve") {
    if ($env:DONJ_STOCK_WEB_PROFILE -cnotin @("intranet","hosted") -or !$env:DONJ_STOCK_WEB_ORIGIN) {
        throw "Configurez le profil réseau et l’origine HTTPS."
    }
    & $server
    if ($LASTEXITCODE -ne 0) { throw "Le serveur de stock s'est arrêté en erreur." }
}
