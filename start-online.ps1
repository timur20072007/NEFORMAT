param([switch]$Stop)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot

$dockerCommand = Get-Command docker -ErrorAction SilentlyContinue
if ($dockerCommand) { $dockerPath = $dockerCommand.Source }
else { $dockerPath = Join-Path $env:ProgramFiles 'Docker/Docker/resources/bin/docker.exe' }
if (!(Test-Path -LiteralPath $dockerPath)) { throw 'Install and start Docker Desktop first.' }

$engineVersion = & $dockerPath info --format '{{.ServerVersion}}'
if ($LASTEXITCODE -ne 0 -or !($engineVersion | Out-String).Trim()) {
    throw 'Start Docker Desktop and wait until its engine is running.'
}

$localDir = Join-Path $PSScriptRoot '.local'
$publicUrlPath = Join-Path $localDir 'public-url.txt'
if ($Stop) {
    & $dockerPath compose --profile online down
    if ($LASTEXITCODE -ne 0) { throw 'Could not stop containers.' }
    if (Test-Path -LiteralPath $publicUrlPath) { Remove-Item -LiteralPath $publicUrlPath }
    Write-Host 'Website and tunnel stopped. Files in data are preserved.'
    exit 0
}

New-Item -ItemType Directory -Path $localDir -Force | Out-Null
$tokenPath = Join-Path $localDir 'ngrok-authtoken.txt'
$previousToken = $env:NGROK_AUTHTOKEN
$token = $previousToken
if (!$token -and (Test-Path -LiteralPath $tokenPath)) {
    $token = [IO.File]::ReadAllText($tokenPath).Trim()
}

$enteredToken = !$token
if ($enteredToken) {
    Write-Host 'Get your ngrok authtoken at https://dashboard.ngrok.com/get-started/your-authtoken'
    $token = (Read-Host 'Paste your ngrok authtoken').Trim()
}
if ($token.Length -lt 20 -or $token -match '\s') {
    throw 'The authtoken is missing or incomplete. Copy the full value from ngrok and paste it without the command.'
}

if (Test-Path -LiteralPath $publicUrlPath) { Remove-Item -LiteralPath $publicUrlPath }
$env:NGROK_AUTHTOKEN = $token
try {
    Write-Host 'Building the shop and starting ngrok.'
    & $dockerPath compose up --build --detach --wait --wait-timeout 180 web tunnel
    if ($LASTEXITCODE -ne 0) {
        $tunnelLog = (& $dockerPath compose logs --no-color --tail 30 tunnel 2>&1 | Out-String)
        if ($tunnelLog -match '\bERR_NGROK_\d+\b') { throw "ngrok error: $($Matches[0])" }
        throw 'Could not start the Docker containers.'
    }

    $publicUrl = $null
    $headers = @{ 'ngrok-skip-browser-warning' = 'true' }
    for ($attempt = 0; $attempt -lt 16; $attempt++) {
        $tunnelLog = (& $dockerPath compose logs --no-color --tail 80 tunnel 2>&1 | Out-String)
        $urlMatches = [regex]::Matches($tunnelLog, '\burl=(https://[a-z0-9.-]+)')
        if ($urlMatches.Count) {
            $candidate = $urlMatches[$urlMatches.Count - 1].Groups[1].Value
            try {
                $sessionStatus = Invoke-RestMethod -Uri "$candidate/api/me" -Headers $headers -TimeoutSec 5
                if ($sessionStatus.PSObject.Properties.Name -contains 'user') {
                    $publicUrl = $candidate
                    break
                }
            } catch {
                # The endpoint may take a moment to become reachable.
            }
        }
        if ($tunnelLog -match '\bERR_NGROK_\d+\b') { Write-Host "ngrok error: $($Matches[0])"; break }
        Start-Sleep -Seconds 2
    }
    if (!$publicUrl) { throw 'ngrok has not returned a working HTTPS address. Check your authtoken and internet connection.' }

    if ($enteredToken) { [IO.File]::WriteAllText($tokenPath, $token) }
    [IO.File]::WriteAllText($publicUrlPath, $publicUrl + [Environment]::NewLine)
    Write-Host ('PUBLIC WEBSITE: ' + $publicUrl) -ForegroundColor Green
    Write-Host 'Address saved in .local/public-url.txt.'
    Write-Host 'Keep your computer, internet and Docker Desktop running. To stop, run stop-online.bat.'
} finally {
    $env:NGROK_AUTHTOKEN = $previousToken
}