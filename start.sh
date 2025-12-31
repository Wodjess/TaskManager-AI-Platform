#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "Creating .env with VITE_API_URL for the frontend..."
  printf 'VITE_API_URL="http://localhost:8000/api/v1"\n' > .env
fi

if ! rg --quiet '^VITE_API_URL=' .env; then
  echo "Adding VITE_API_URL to existing .env..."
  printf '\nVITE_API_URL="http://localhost:8000/api/v1"\n' >> .env
fi

if [[ ! -d node_modules ]]; then
  echo "Installing frontend dependencies..."
  npm install --legacy-peer-deps
fi

echo "Starting frontend dev server on http://127.0.0.1:5173"
npm run dev -- --host 127.0.0.1 --port 5173
