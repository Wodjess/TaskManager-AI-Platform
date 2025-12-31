#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: .env not found in project root: $ROOT_DIR/.env" >&2
  echo "Create a .env file with at least VITE_API_URL." >&2
  exit 1
fi

if [[ ! -d node_modules ]]; then
  echo "Installing frontend dependencies..."
  npm install --legacy-peer-deps
fi

echo "Starting frontend dev server on http://127.0.0.1:5173"
npm run dev -- --host 127.0.0.1 --port 5173
