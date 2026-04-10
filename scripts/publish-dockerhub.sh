#!/usr/bin/env bash
# Publish floomhq/floom-docker to Docker Hub.
#
# Prerequisites:
#   docker login --username floomhq
#
# Usage:
#   ./scripts/publish-dockerhub.sh [VERSION]
#   VERSION defaults to 0.1.0 if not specified.

set -euo pipefail
cd "$(dirname "$0")/.."

VERSION="${1:-0.1.0}"
IMAGE="floomhq/floom-docker"

echo "==> Building ${IMAGE}:latest ..."
docker build -t "${IMAGE}:latest" .

echo "==> Tagging ${IMAGE}:${VERSION} ..."
docker tag "${IMAGE}:latest" "${IMAGE}:${VERSION}"

echo "==> Pushing ${IMAGE}:latest ..."
docker push "${IMAGE}:latest"

echo "==> Pushing ${IMAGE}:${VERSION} ..."
docker push "${IMAGE}:${VERSION}"

echo "==> Done. Published:"
echo "    ${IMAGE}:latest"
echo "    ${IMAGE}:${VERSION}"
