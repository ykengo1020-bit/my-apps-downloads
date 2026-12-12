# Creates "Minecraft AI" shortcuts on the Desktop and in the Start menu.
# They start the app window directly (no black console window).
$app = Split-Path -Parent $PSScriptRoot
$exe = Join-Path $app 'node_modules\electron\dist\electron.exe'
$ico = Join-Path $app 'desktop\icon.ico'
if (-not (Test-Path $exe)) { exit 1 }
$shell = New-Object -ComObject WScript.Shell
$places = @([Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs'))
foreach ($dir in $places) {
  if (-not $dir) { continue }
  $lnk = $shell.CreateShortcut((Join-Path $dir 'Minecraft AI.lnk'))
  $lnk.TargetPath = $exe
  $lnk.Arguments = '"' + $app + '"'
  $lnk.WorkingDirectory = $app
  $lnk.IconLocation = $ico + ',0'
  $lnk.Description = 'Minecraft AI control panel'
  $lnk.Save()
}
exit 0
