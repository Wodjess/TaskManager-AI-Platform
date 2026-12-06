#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "ERROR: .env not found in project root: $ROOT_DIR/.env" >&2
  echo "Create a .env file with at least DATABASE_URL and JWT_SECRET_KEY." >&2
  exit 1
fi

echo "Building and starting services..."
docker compose up --build -d

echo ""
echo "Backend is running:"
echo "  - Health: http://localhost:8000/health"
echo "  - OpenAPI: http://localhost:8000/openapi.json"
echo ""
echo "To view logs: docker compose logs -f backend"
echo "To stop:      docker compose down"
