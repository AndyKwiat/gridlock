#!/usr/bin/env bash
# Build and deploy to https://gridlock.akwiat.com (static site on radify)
set -euo pipefail
cd "$(dirname "$0")"
bun install
bun test
bun run build
radify deploy gridlock dist
