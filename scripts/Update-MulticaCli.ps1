[CmdletBinding()]
param(
    [Parameter(Mandatory)] [string] $ExecutablePath,
    [Parameter(Mandatory)] [ValidatePattern('^v?[0-9]+\.[0-9]+\.[0-9]+$')] [string] $TargetVersion
)

$ErrorActionPreference = 'Stop'
$exe = Get-Item -LiteralPath $ExecutablePath
if ($exe.PSIsContainer -or $exe.Name -ne 'multica.exe' -or ($exe.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Select a standalone multica.exe.'
}

function Read-CliVersion($Path) {
    $output = & $Path version --output json
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the CLI version.' }
    return $output | ConvertFrom-Json
}

function Save-ReleaseAsset($Release, $Name, $Destination) {
    $assets = @($Release.assets | Where-Object { $_.name -ceq $Name })
    if ($assets.Count -ne 1) { throw "Missing release asset $Name." }
    $asset = $assets[0]
    if ($asset.url -notmatch '^https://api\.github\.com/repos/multica-ai/multica/releases/assets/[0-9]+$' -or
        $asset.digest -notmatch '^sha256:[0-9a-f]{64}$') {
        throw "Unexpected asset metadata for $Name."
    }
    $argsForCurl = @('-fLsS', '--proto-redir', '=https', '--connect-timeout', '6', '--max-time', '30',
        '--retry', '1', '-H', 'Accept: application/octet-stream', '-o', $Destination, ($asset.url + '?download=1'))
    & curl.exe @argsForCurl
    if ($LASTEXITCODE -ne 0) { throw "Could not download $Name through the GitHub Releases API." }
    $digest = (Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash.ToLowerInvariant()
    if ("sha256:$digest" -cne $asset.digest) { throw "GitHub SHA-256 mismatch for $Name." }
    return $digest
}

$before = Read-CliVersion $exe.FullName
$target = $TargetVersion.TrimStart('v')
if ($before.os -ne 'windows' -or $before.arch -notin @('amd64', 'arm64')) { throw 'Unsupported CLI platform.' }
if ([version]$target -lt [version]$before.version) { throw 'The requested version would downgrade the CLI.' }
if ($target -eq $before.version) {
    [pscustomobject]@{ before = $before.version; after = $target; outcome = 'already_current' }
    return
}
$api = 'https://api.github.com/repos/multica-ai/multica/releases'
$releaseJson = & curl.exe -fsS --connect-timeout 6 --max-time 20 "$api/tags/v$target"
if ($LASTEXITCODE -ne 0) { throw 'GitHub release metadata was unavailable.' }
$release = $releaseJson | ConvertFrom-Json
if ($release.tag_name -cne "v$target") { throw 'Unexpected release tag.' }

$backup = Join-Path $exe.DirectoryName "multica-$($before.version).backup.exe"
if (Test-Path -LiteralPath $backup) { throw "Backup already exists: $backup" }
$archiveName = "multica-cli-$target-windows-$($before.arch).zip"
$stage = Join-Path $exe.DirectoryName ('.multica-update-' + [guid]::NewGuid().ToString('N'))
[IO.Directory]::CreateDirectory($stage) | Out-Null
$checksums = Join-Path $stage 'checksums.txt'
$archive = Join-Path $stage $archiveName
$candidate = Join-Path $stage 'multica.exe'
try {
    $null = Save-ReleaseAsset $release 'checksums.txt' $checksums
    $digest = Save-ReleaseAsset $release $archiveName $archive
    $line = '^{0}\s+\*?{1}\s*$' -f $digest, [regex]::Escape($archiveName)
    if (!(Select-String -LiteralPath $checksums -Pattern $line -Quiet)) { throw 'Release manifest SHA-256 mismatch.' }

    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $zip = [IO.Compression.ZipFile]::OpenRead($archive)
    try {
        $entries = @($zip.Entries | Where-Object { $_.Name -ceq 'multica.exe' })
        if ($entries.Count -ne 1) { throw 'Unexpected executable layout in the official ZIP.' }
        [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $candidate)
    } finally {
        $zip.Dispose()
    }
    $preview = Read-CliVersion $candidate
    if ($preview.version -ne $target -or $preview.arch -ne $before.arch) { throw 'Unexpected version or architecture.' }
    [IO.File]::Replace($candidate, $exe.FullName, $backup)
    try {
        $after = Read-CliVersion $exe.FullName
        if ($after.version -ne $target -or $after.commit -ne $preview.commit) { throw 'Update readback failed.' }
    } catch {
        [IO.File]::Replace($backup, $exe.FullName, $null)
        throw
    }
    [pscustomobject]@{
        before = $before.version; after = $after.version; commit = $after.commit
        outcome = 'updated'; backup = $backup
    }
} finally {
    foreach ($file in @($checksums, $archive, $candidate)) {
        if (Test-Path -LiteralPath $file -PathType Leaf) { [IO.File]::Delete($file) }
    }
    [IO.Directory]::Delete($stage, $false)
}
