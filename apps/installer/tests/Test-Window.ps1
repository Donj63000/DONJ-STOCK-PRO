# J'ouvre le véritable install.exe et contrôle uniquement la fenêtre de ce
# processus. Aucun clic sur Installer ni écriture de réglages sur ce poste.
param([Parameter(Mandatory)][string]$Installer)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
$exe = Get-Item -LiteralPath $Installer
if ($exe.Name -ne 'install.exe' -or $exe.VersionInfo.ProductName -ne 'DONJ STOCK PRO' -or
    ((Get-Content -LiteralPath "$($exe.FullName).sha256" -First 1).Split(' ')[0] -ne (Get-FileHash -LiteralPath $exe.FullName).Hash)) {
    throw 'Fichier de recette inattendu.'
}
$task = Start-Process -FilePath $exe.FullName -WorkingDirectory $exe.DirectoryName -PassThru -WindowStyle Hidden
try {
    for ($i=0; $i -lt 100; $i++) {
        $task.Refresh()
        if ($task.HasExited) { throw "L’assistant a quitté prématurément." }
        if ($task.MainWindowHandle -ne [IntPtr]::Zero) { break }
        Start-Sleep -Milliseconds 150
    }
    if ($task.MainWindowTitle -ne 'Installation de DONJ STOCK PRO') { throw 'Assistant absent ou erreur lors du chargement.' }
    $window = [Windows.Automation.AutomationElement]::FromHandle($task.MainWindowHandle)
    if ($window.Current.ProcessId -ne $task.Id) { throw 'Processus de recette incorrect.' }
    $buttons = [Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::ControlTypeProperty,[Windows.Automation.ControlType]::Button)
    $found = $window.FindAll([Windows.Automation.TreeScope]::Descendants, $buttons)
    $labels = @($found | ForEach-Object { $_.Current.Name })
    foreach ($name in @('Logiciel et serveur sélectionné','Logiciel seul','Serveur seul','Continuer   →','Annuler')) {
        if ($labels -notcontains $name) { throw "Bouton absent de la fenêtre initiale. $name" }
    }
    Write-Output 'Fenêtre Windows, titre et cinq boutons vérifiés.'
} finally {
    $task.Refresh()
    if (!$task.HasExited) {
        $null = $task.CloseMainWindow()
        if (!$task.WaitForExit(12000)) { throw 'La fermeture de la fenêtre de recette reste à confirmer.' }
    }
    $task.Dispose()
}
