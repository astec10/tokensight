param(
    [Parameter(Mandatory)]
    [ValidatePattern('^[a-zA-Z0-9_.][a-zA-Z0-9_.-]*@[a-zA-Z0-9][a-zA-Z0-9_.-]*$')]
    [string]$Destino
)
$ssh = Get-Command ssh.exe -ErrorAction Stop
$sshArgs = @(
    '-N', '-T',
    '-o', 'BatchMode=yes',
    '-o', 'ExitOnForwardFailure=yes',
    '-o', 'ConnectTimeout=10',
    '-o', 'ServerAliveInterval=15',
    '-o', 'ServerAliveCountMax=3',
    '-L', '127.0.0.1:8765:127.0.0.1:8765',
    $Destino
)
Write-Host 'Túnel TokenSight em 127.0.0.1:8765. Use Ctrl+C para encerrar.'
while ($true) {
    & $ssh.Source @sshArgs
    if ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq 130 -or $LASTEXITCODE -eq -1073741510) { break }
    Write-Host 'Túnel desconectado. Nova tentativa em 10 segundos.'
    Start-Sleep -Seconds 10
}
