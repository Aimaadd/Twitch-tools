param(
  [ValidateSet('menu', 'update-build', 'portable', 'installer', 'shortcut')]
  [string]$Action = 'menu'
)

$ErrorActionPreference = 'Stop'
$Root = Split-Path -Parent $PSScriptRoot
Set-Location $Root

function Write-Step([string]$Msg) {
  Write-Host "`n==> $Msg" -ForegroundColor Cyan
}

function Write-Ok([string]$Msg) {
  Write-Host "    [OK] $Msg" -ForegroundColor Green
}

function Write-WarnMsg([string]$Msg) {
  Write-Host "    [!] $Msg" -ForegroundColor Yellow
}

function Ensure-Tools {
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js n'est pas installe. Telecharge-le sur https://nodejs.org/"
  }
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw "npm est introuvable."
  }
}

function Stop-RunningOverlay {
  $procs = Get-Process -Name 'Twitch Overlay' -ErrorAction SilentlyContinue
  if ($procs) {
    Write-Step "Fermeture de Twitch Overlay en cours d'execution..."
    $procs | Stop-Process -Force -ErrorAction SilentlyContinue
    Start-Sleep -Milliseconds 800
    Write-Ok "Application fermee."
  }
}

function Update-Repo {
  if ((Test-Path '.git') -and (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Step "Mise a jour du code depuis Git..."
    $dirty = git status --porcelain
    if ($dirty) {
      Write-WarnMsg "Des modifications locales existent : git pull ignore pour ne rien ecraser."
    } else {
      git pull --ff-only
      Write-Ok "Depot a jour."
    }
  } else {
    Write-WarnMsg "Git non detecte ou dossier non versionne : etape git pull ignoree."
  }
}

function Install-Deps {
  Write-Step "Installation / mise a jour des dependances npm..."
  npm install
  if ($LASTEXITCODE -ne 0) { throw "npm install a echoue." }
  Write-Ok "Dependances pretes."
}

function Run-Tests {
  Write-Step "Verification des tests unitaires..."
  npm test
  if ($LASTEXITCODE -ne 0) { throw "Les tests unitaires ont echoue." }
  Write-Ok "Tous les tests passent."
}

function Build-Target([string]$ScriptName, [string]$Label) {
  Stop-RunningOverlay
  Write-Step "Creation de : $Label..."
  npm run $ScriptName
  if ($LASTEXITCODE -ne 0) { throw "La compilation ($ScriptName) a echoue." }
  Write-Ok "Compilation terminee !"
  Write-Host "`nFichiers generes dans $Root\dist :" -ForegroundColor White
  Get-ChildItem (Join-Path $Root 'dist') -Filter '*.exe' -ErrorAction SilentlyContinue |
    ForEach-Object { Write-Host "  - $($_.Name) ($([math]::Round($_.Length / 1MB, 1)) Mo)" -ForegroundColor Green }
}

function Create-DesktopShortcut {
  $exe = Join-Path $Root 'dist\Twitch Overlay.exe'
  if (-not (Test-Path $exe)) {
    throw "Fichier introuvable : $exe. Lance d'abord une compilation."
  }
  $desktop = [Environment]::GetFolderPath('Desktop')
  $lnkPath = Join-Path $desktop 'Twitch Overlay.lnk'
  $shell = New-Object -ComObject WScript.Shell
  $shortcut = $shell.CreateShortcut($lnkPath)
  $shortcut.TargetPath = $exe
  $shortcut.WorkingDirectory = Split-Path $exe
  $shortcut.IconLocation = (Join-Path $Root 'assets\icon.ico')
  $shortcut.Description = 'Twitch Overlay'
  $shortcut.Save()
  Write-Ok "Raccourci cree sur le Bureau : $lnkPath"
}

Ensure-Tools

if ($Action -eq 'menu') {
  Write-Host "=================================================" -ForegroundColor Magenta
  Write-Host "   Twitch Overlay - Installeur & Mises a jour" -ForegroundColor White
  Write-Host "=================================================" -ForegroundColor Magenta
  Write-Host ""
  Write-Host "  [1] Mettre a jour (Git + npm) et creer .exe portable + Setup"
  Write-Host "  [2] Creer uniquement le .exe portable (dist\Twitch Overlay.exe)"
  Write-Host "  [3] Creer l'installeur Windows Setup (dist\Twitch Overlay Setup.exe)"
  Write-Host "  [4] Creer un raccourci sur le Bureau vers Twitch Overlay.exe"
  Write-Host "  [Q] Quitter"
  Write-Host ""
  $choice = Read-Host "Votre choix (1-4, Q)"
  switch ($choice.ToUpper()) {
    '1' { $Action = 'update-build' }
    '2' { $Action = 'portable' }
    '3' { $Action = 'installer' }
    '4' { $Action = 'shortcut' }
    'Q' { exit 0 }
    default { Write-WarnMsg "Choix invalide."; exit 1 }
  }
}

switch ($Action) {
  'update-build' {
    Update-Repo
    Install-Deps
    Run-Tests
    Build-Target 'build:all' 'Twitch Overlay.exe (portable) + Twitch Overlay Setup.exe'
  }
  'portable' {
    Install-Deps
    Build-Target 'build' 'Twitch Overlay.exe (portable)'
  }
  'installer' {
    Install-Deps
    Build-Target 'build:installer' 'Twitch Overlay Setup.exe (installeur Windows)'
  }
  'shortcut' {
    Create-DesktopShortcut
  }
}
