@echo off
rem Launch Muse Creative Campus from the project-local runtime copy.
rem Electron cannot start directly from the aDrive virtual disk, so the
rem runtime is mirrored to a local disk cache first. Project data stays in
rem local\userdata\muse-creative-campus inside this project folder.
setlocal
set "ROOT=%~dp0"
set "SRC=%ROOT%local\MuseCreativeCampus"
set "CACHE=%LOCALAPPDATA%\MuseCreativeCampus\runtime"
set "MUSE_CAMPUS_DESKTOP_USERDATA=%ROOT%local\userdata\muse-creative-campus"
set "ELECTRON_RUN_AS_NODE="
rem Optional local-only remote-backend configuration (gitignored local\remote-campus-env.cmd).
if exist "%ROOT%local\remote-campus-env.cmd" call "%ROOT%local\remote-campus-env.cmd"

if not exist "%SRC%\Muse Creative Campus.exe" (
  echo [Muse Campus] Missing runtime folder: %SRC%
  pause
  exit /b 1
)
if not exist "%LOCALAPPDATA%\MuseCreativeCampus" mkdir "%LOCALAPPDATA%\MuseCreativeCampus" >nul 2>nul
robocopy "%SRC%" "%CACHE%" /MIR /NFL /NDL /NJH /NJS /NP >nul
if errorlevel 8 (
  echo [Muse Campus] Failed to sync the local runtime cache from aDrive.
  pause
  exit /b 1
)
start "" "%CACHE%\Muse Creative Campus.exe"
endlocal
