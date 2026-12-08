# Runs a command with THIS project's own sign-ins (2026-12-08, the user: "each project folder can have different
# signed in accounts"). The tokens live in .env.cli at the project root — private, never committed (.gitignore: .env.*).
#
#   .\scripts\cli.ps1 npx supabase db push
#   .\scripts\cli.ps1 npx wrangler deploy
#   .\scripts\cli.ps1 gh pr list
#
# Without .env.cli the command runs with the computer-wide sign-in, as before.
$root = Split-Path -Parent $PSScriptRoot
$file = Join-Path $root '.env.cli'
if (Test-Path $file) {
  foreach ($line in Get-Content $file) {
    if ($line -match '^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)\s*$') {
      $value = $Matches[2].Trim('"').Trim("'")
      if ($value) { Set-Item -Path "Env:$($Matches[1])" -Value $value }
    }
  }
} else {
  Write-Host "No .env.cli here - using the computer-wide sign-in." -ForegroundColor Yellow
}
if ($args.Count -eq 0) { Write-Host 'Usage: .\scripts\cli.ps1 <command> [args]'; exit 1 }
# the command, then its own arguments, passed on one by one (2026-12-08: an @(...) expression passed none)
$cmd  = $args[0]
$rest = @()
if ($args.Count -gt 1) { $rest = $args[1..($args.Count - 1)] }
Push-Location $root
try { & $cmd @rest; exit $LASTEXITCODE } finally { Pop-Location }
