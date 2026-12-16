$ErrorActionPreference = "Stop"

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$envPath = Join-Path $projectRoot ".env"
$examplePath = Join-Path $projectRoot ".env.example"

if (Test-Path -LiteralPath $envPath) {
    Write-Output "An existing .env file was found and left unchanged."
    Write-Output "Review it before starting Docker; this script does not launch the application."
    exit 0
}

function New-SecretHex([int]$byteCount) {
    $bytes = New-Object byte[] $byteCount
    $generator = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try {
        $generator.GetBytes($bytes)
    }
    finally {
        $generator.Dispose()
    }
    return ([System.BitConverter]::ToString($bytes)).Replace("-", "").ToLowerInvariant()
}

$postgresPassword = New-SecretHex 24
$jwtSecret = New-SecretHex 32
$dataEncryptionKey = New-SecretHex 32
$adminPassword = New-SecretHex 16
$content = [System.IO.File]::ReadAllText($examplePath)
$content = $content.Replace(
    "DATABASE_URL=postgres://mikasa:change-this-password@localhost:5432/mikasa_school",
    "DATABASE_URL=postgres://mikasa:$postgresPassword@localhost:5432/mikasa_school"
)
$content = $content.Replace("POSTGRES_PASSWORD=replace-with-a-unique-password", "POSTGRES_PASSWORD=$postgresPassword")
$content = $content.Replace("JWT_SECRET=replace-with-a-long-random-secret", "JWT_SECRET=$jwtSecret")
$content = $content.Replace("DATA_ENCRYPTION_KEY=replace-with-a-unique-64-character-hex-key", "DATA_ENCRYPTION_KEY=$dataEncryptionKey")
$content = $content.Replace("ADMIN_PASSWORD=change-this-password", "ADMIN_PASSWORD=$adminPassword")

[System.IO.File]::WriteAllText($envPath, $content, [System.Text.Encoding]::ASCII)
Write-Output "Created .env with unique random database, JWT, encryption, and administrator secrets."
Write-Output "Open .env and save the ADMIN_PASSWORD somewhere secure before continuing."
Write-Output "No Docker services or application processes were started."
