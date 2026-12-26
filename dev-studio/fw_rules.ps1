# EnduroLog — правила брандмауэра Windows для раздачи APK (запуск с правами администратора).
# Открывает входящие TCP-порты HTTP/FTP сервера. Профиль Any, т.к. домашняя сеть
# помечена в Windows как Public (иначе правило Private не действовало бы).
$ErrorActionPreference = 'SilentlyContinue'

$rules = @(
  @{ Name='EnduroLog APK HTTP 8080';            Ports='8080' },
  @{ Name='EnduroLog APK FTP 2121';             Ports='2121' },
  @{ Name='EnduroLog APK FTP Passive 21200-21210'; Ports='21200-21210' }
)

foreach ($r in $rules) {
  Get-NetFirewallRule -DisplayName $r.Name | Remove-NetFirewallRule
  New-NetFirewallRule -DisplayName $r.Name -Direction Inbound -Protocol TCP `
      -LocalPort $r.Ports -Profile Any -Action Allow -Enabled True | Out-Null
}

$log = Join-Path $env:TEMP 'endurolog_fw_result.txt'
(Get-NetFirewallRule -DisplayName 'EnduroLog APK*' |
    Select-Object DisplayName, Enabled, Action, Direction |
    Format-Table -AutoSize | Out-String) | Set-Content -Path $log -Encoding UTF8
