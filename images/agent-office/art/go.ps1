$s = $PSScriptRoot; Remove-Item "$s\go.log" -ErrorAction SilentlyContinue
$list = @('--background', '--factory-startup', '--python', "`"$s\go.py`"", '--') + $args
try { Start-Process -FilePath "$env:LOCALAPPDATA\Microsoft\WindowsApps\blender-launcher.exe" -ArgumentList $list -WindowStyle Hidden -ErrorAction Stop } catch { Write-Host "Blender did not start: $($_.Exception.Message)"; exit 1 }
$sw = [Diagnostics.Stopwatch]::StartNew()
while ($sw.Elapsed.TotalSeconds -lt 580) { Start-Sleep -Milliseconds 300; if ((Test-Path "$s\go.log") -and (Select-String -Path "$s\go.log" -Pattern '^(DONE|FAILED)' -Quiet)) { break } }
Get-Content "$s\go.log" | Where-Object { $_ -notmatch 'Deprecat|use_nodes' } | Select-Object -Last 40
