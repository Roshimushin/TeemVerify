# Brings this copy of the code up to date with main on GitHub, then notes the extension's
# latest commit in extension/build.txt, which tells the extension to reload itself.
# Only ever fast-forwards: with uncommitted edits or another branch checked out, it changes
# nothing and says why in update.log.

$root = Split-Path $PSScriptRoot -Parent
$repo = Split-Path $root -Parent
$log = Join-Path $root 'update.log'
$env:GIT_TERMINAL_PROMPT = '0'

# Logs a message once, not every 5 minutes.
function Write-Log($text) {
    $last = if (Test-Path $log) { Get-Content $log -Tail 1 } else { '' }
    if (-not $last -or -not $last.EndsWith("  $text")) {
        Add-Content $log ("{0}  {1}" -f (Get-Date -Format 'yyyy-MM-dd HH:mm'), $text)
    }
    Write-Host $text
}

$branch = git -C $repo branch --show-current
if ($branch -ne 'main') { Write-Log "Not updated: this copy is on '$branch', not main."; exit 1 }
if (git -C $repo status --porcelain --untracked-files=no) {
    Write-Log 'Not updated: there are uncommitted edits in this copy.'; exit 1
}

git -C $repo fetch --quiet origin main
if ($LASTEXITCODE -ne 0) { Write-Log "Not updated: couldn't reach GitHub."; exit 1 }
git -C $repo merge --quiet --ff-only origin/main
if ($LASTEXITCODE -ne 0) { Write-Log "Not updated: this copy has changes that aren't on GitHub."; exit 1 }

$build = git -C $repo log -1 --format=%H -- teem-verify/extension
$buildFile = Join-Path $root 'extension/build.txt'
$current = if (Test-Path $buildFile) { (Get-Content $buildFile -Raw).Trim() } else { '' }
if ($build -and $build -ne $current) { Set-Content $buildFile $build -Encoding ascii }
Write-Log ("Up to date at {0}" -f (git -C $repo rev-parse --short HEAD))
