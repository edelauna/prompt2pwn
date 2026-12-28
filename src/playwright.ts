export const PLAYWRIGHT_LAUNCHER = `#!/bin/sh
chrome=$(find /home/goose/.cache/ms-playwright -name chrome -type f | sort -V | tail -n 1)
[ -n "$chrome" ] && [ -x "$chrome" ] || {
  echo "Playwright Chromium is unavailable in the seeded browser cache" >&2
  exit 1
}
exec "$chrome" "$@"
`;
