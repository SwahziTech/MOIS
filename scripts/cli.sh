#!/usr/bin/env sh
# Runs a command with THIS project's own sign-ins (same as scripts/cli.ps1): the tokens in .env.cli at the project
# root (private, never committed). Without .env.cli the computer-wide sign-in is used.
#   sh scripts/cli.sh npx supabase db push
root="$(cd "$(dirname "$0")/.." && pwd)"
if [ -f "$root/.env.cli" ]; then
  while IFS= read -r line || [ -n "$line" ]; do
    case "$line" in ''|\#*) continue ;; esac
    name="${line%%=*}"; value="${line#*=}"
    name="$(echo "$name" | tr -d ' ')"; value="$(echo "$value" | sed -e 's/^[[:space:]"'\'']*//' -e 's/[[:space:]"'\'']*$//')"
    [ -n "$value" ] && export "$name=$value"
  done < "$root/.env.cli"
else
  echo "No .env.cli here - using the computer-wide sign-in." >&2
fi
cd "$root" && exec "$@"
