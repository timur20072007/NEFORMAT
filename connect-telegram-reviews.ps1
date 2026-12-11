$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot '.env'
Write-Host 'Create a bot in @BotFather and add it as an admin to https://t.me/neformat_otziiv.'
$secret = Read-Host 'Paste the bot token (input hidden)' -AsSecureString
$pointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
try {
    $tokenValue = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($pointer).Trim()
    if ($tokenValue -notmatch '^[0-9]+:[A-Za-z0-9_-]+$') {
        throw 'Invalid token. Paste only the token from BotFather.'
    }
    $configLines = @(if (Test-Path -LiteralPath $configPath) { [IO.File]::ReadAllLines($configPath) })
    $configLines = @($configLines | Where-Object { $_ -notmatch '^\s*TELEGRAM_REVIEWS_BOT_TOKEN=' })
    $configLines += 'TELEGRAM_REVIEWS_BOT_TOKEN=' + $tokenValue
    [IO.File]::WriteAllLines($configPath, [string[]]$configLines, (New-Object Text.UTF8Encoding($false)))
    Write-Host 'Token saved. Restart NEFORMAT to connect the reviews group.'
} finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($pointer)
    $tokenValue = $null
    $configLines = $null
}
