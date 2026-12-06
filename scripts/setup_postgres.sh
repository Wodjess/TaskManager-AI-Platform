#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCHEMA_PATH="${ROOT_DIR}/SQL design/source/schema.sql"
SEED_PATH="${ROOT_DIR}/SQL design/source/02-seed-super-admin.sql"
TASK_COMPLETION_ESTIMATION_MIGRATION_PATH="${ROOT_DIR}/backend/migrations/003_create_task_completion_estimation_tables.sql"

CONTAINER_NAME="bm-postgres"
IMAGE="pgvector/pgvector:pg16"
NETWORK_NAME="bmnet"
VOLUME_NAME="bm-postgres-data"

POSTGRES_DB="bmdb"
POSTGRES_USER="bmuser"
# Credentials come from the environment (see .env.example), never from this file.
POSTGRES_PASSWORD="${POSTGRES_PASSWORD:?Set POSTGRES_PASSWORD (see .env.example)}"
# Password for the super admin created by SQL design/source/02-seed-super-admin.sql.
SUPER_ADMIN_PASSWORD="${SUPER_ADMIN_PASSWORD:?Set SUPER_ADMIN_PASSWORD (see .env.example)}"

RESET_DB="${RESET_DB:-false}"

if [[ ! -f "${SCHEMA_PATH}" ]]; then
  echo "Schema file not found at ${SCHEMA_PATH}" >&2
  exit 1
fi

if [[ ! -f "${SEED_PATH}" ]]; then
  echo "Seed file not found at ${SEED_PATH}" >&2
  exit 1
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is not installed or not on PATH." >&2
  exit 1
fi

if ! docker network inspect "${NETWORK_NAME}" >/dev/null 2>&1; then
  echo "Creating docker network ${NETWORK_NAME}..."
  docker network create "${NETWORK_NAME}" >/dev/null
fi

if docker ps -a --format '{{.Names}}' | grep -qx "${CONTAINER_NAME}"; then
  echo "Removing existing container ${CONTAINER_NAME}..."
  docker rm -f "${CONTAINER_NAME}" >/dev/null
fi

if [[ "${RESET_DB}" == "true" ]]; then
  if docker volume ls --format '{{.Name}}' | grep -qx "${VOLUME_NAME}"; then
    echo "Removing existing volume ${VOLUME_NAME} (RESET_DB=true)..."
    docker volume rm "${VOLUME_NAME}" >/dev/null
  fi
fi

docker volume create "${VOLUME_NAME}" >/dev/null

TEMP_DIR="$(mktemp -d)"
trap 'rm -rf "${TEMP_DIR}"' EXIT

cp "${SCHEMA_PATH}" "${TEMP_DIR}/01-schema.sql"
cp "${SEED_PATH}" "${TEMP_DIR}/02-seed-super-admin.sql"
HAS_TASK_COMPLETION_MIGRATION="false"
if [[ -f "${TASK_COMPLETION_ESTIMATION_MIGRATION_PATH}" ]]; then
  cp "${TASK_COMPLETION_ESTIMATION_MIGRATION_PATH}" "${TEMP_DIR}/03-task-completion-estimation.sql"
  HAS_TASK_COMPLETION_MIGRATION="true"
fi

echo "Starting ${CONTAINER_NAME}..."
DOCKER_ARGS=(
  -d
  --name "${CONTAINER_NAME}"
  --restart unless-stopped
  --network "${NETWORK_NAME}"
  -p 5432:5432
  -e POSTGRES_DB="${POSTGRES_DB}"
  -e POSTGRES_USER="${POSTGRES_USER}"
  -e POSTGRES_PASSWORD="${POSTGRES_PASSWORD}"
  -e SUPER_ADMIN_PASSWORD="${SUPER_ADMIN_PASSWORD}"
  -v "${VOLUME_NAME}:/var/lib/postgresql/data"
  -v "${TEMP_DIR}/01-schema.sql:/docker-entrypoint-initdb.d/01-schema.sql:ro"
  -v "${TEMP_DIR}/02-seed-super-admin.sql:/docker-entrypoint-initdb.d/02-seed-super-admin.sql:ro"
)

if [[ "${HAS_TASK_COMPLETION_MIGRATION}" == "true" ]]; then
  DOCKER_ARGS+=(
    -v "${TEMP_DIR}/03-task-completion-estimation.sql:/docker-entrypoint-initdb.d/03-task-completion-estimation.sql:ro"
  )
fi

DOCKER_ARGS+=("${IMAGE}")

docker run "${DOCKER_ARGS[@]}" >/dev/null

echo "PostgreSQL container is up. Connection string:"
echo "postgresql+asyncpg://${POSTGRES_USER}:${POSTGRES_PASSWORD}@${CONTAINER_NAME}:5432/${POSTGRES_DB}"

echo "Note: init scripts run only on a fresh data directory. Set RESET_DB=true to recreate the volume."
