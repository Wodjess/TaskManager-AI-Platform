#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

if [[ ! -f .env ]]; then
  echo "Creating .env with VITE_API_URL for the frontend..."
  printf 'VITE_API_URL="http://95.81.100.78:8000/api/v1"\n' > .env
fi

if ! rg --quiet '^VITE_API_URL=' .env; then
  echo "Adding VITE_API_URL to existing .env..."
  printf '\nVITE_API_URL="http://95.81.100.78:8000/api/v1"\n' >> .env
fi

IMAGE_NAME="frontend"
CONTAINER_NAME="frontend"
NETWORK_NAME="bmnet"

echo "Building Docker image ${IMAGE_NAME}..."
docker build -t "${IMAGE_NAME}" -f Dockerfile.frontend .

if docker ps -a --format '{{.Names}}' | rg --quiet "^${CONTAINER_NAME}$"; then
  echo "Removing existing container ${CONTAINER_NAME}..."
  docker rm -f "${CONTAINER_NAME}"
fi

echo "Starting container ${CONTAINER_NAME} on http://0.0.0.0:5173..."
docker run -d \
  --name "${CONTAINER_NAME}" \
  --env-file .env \
  -p 5173:5173 \
  "${IMAGE_NAME}"

if ! docker network inspect "${NETWORK_NAME}" >/dev/null 2>&1; then
  echo "Creating network ${NETWORK_NAME}..."
  docker network create "${NETWORK_NAME}"
fi

if ! docker network inspect "${NETWORK_NAME}" \
  -f '{{range $id, $container := .Containers}}{{println $container.Name}}{{end}}' \
  | rg --quiet "^${CONTAINER_NAME}$"; then
  echo "Connecting ${CONTAINER_NAME} to network ${NETWORK_NAME}..."
  docker network connect "${NETWORK_NAME}" "${CONTAINER_NAME}"
fi
