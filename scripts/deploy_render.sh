#!/usr/bin/env bash
# Build the hosted image from the last commit (never the working tree), push it to Docker Hub, and
# deploy it on Render.
#
#   scripts/deploy_render.sh             build, push, deploy (needs RENDER_SERVICE)
#   scripts/deploy_render.sh --no-deploy build and push only
#   scripts/deploy_render.sh --local     build for this machine and load it into Docker (no push)
#
# Env: PLACEBO_IMAGE (default docker.io/kaushtubh02/placebo), RENDER_SERVICE (Render service id).
set -euo pipefail
ROOT=$(cd "$(dirname "$0")/.." && pwd)
IMAGE=${PLACEBO_IMAGE:-docker.io/kaushtubh02/placebo}
MODE=${1:-deploy}
PY="$ROOT/.venv/bin/python"; [ -x "$PY" ] || PY=python3

SHA=$(git -C "$ROOT" rev-parse --short=12 HEAD)
CTX=$(mktemp -d "${TMPDIR:-/tmp}/placebo-build.XXXXXX")
trap 'rm -rf "$CTX"' EXIT
git -C "$ROOT" archive HEAD | tar -x -C "$CTX"
"$PY" "$ROOT/scripts/make_seed.py" "$CTX/deploy/seed"

if [ "$MODE" = "--local" ]; then
  docker build -t "placebo:local" "$CTX"
  echo "built placebo:local from $SHA"
  exit 0
fi
docker buildx build --platform linux/amd64 -t "$IMAGE:$SHA" -t "$IMAGE:latest" --push "$CTX"
echo "pushed $IMAGE:$SHA"
[ "$MODE" = "--no-deploy" ] && exit 0
: "${RENDER_SERVICE:?set RENDER_SERVICE to the Render service id}"
render deploys create "$RENDER_SERVICE" --image "$IMAGE:$SHA" --wait --confirm --output text
