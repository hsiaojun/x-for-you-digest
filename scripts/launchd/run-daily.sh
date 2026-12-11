#!/bin/zsh
# Opt-in external daily runner for macOS launchd.
# Preserves all hard capture limits, stops immediately on auth/challenge errors,
# and performs zero automatic retries.

set -u

PROJECT_DIR="${X_INTEL_PROJECT_DIR:-$(cd "$(dirname "$0")/../.." && pwd)}"
LOG_DIR="${PROJECT_DIR}/logs"
mkdir -p "${LOG_DIR}"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

cd "${PROJECT_DIR}" || exit 1

TIMESTAMP="$(date '+%Y-%m-%d %H:%M:%S')"
echo "[${TIMESTAMP}] Starting scheduled x-for-you-digest daily run" >> "${LOG_DIR}/launchd.log"

# Single run only; zero retry loop if Playwright / X returns login_required, challenge, or rate_limited.
npm run daily >> "${LOG_DIR}/launchd.log" 2>&1
EXIT_CODE=$?

END_TIMESTAMP="$(date '+%Y-%m-%d %H:%M:%S')"
echo "[${END_TIMESTAMP}] Finished scheduled daily run (exit=${EXIT_CODE})" >> "${LOG_DIR}/launchd.log"

exit "${EXIT_CODE}"
