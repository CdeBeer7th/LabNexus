#!/usr/bin/env bash
# ---------------------------------------------------------------------------
# LabNexus auto-deployer: redeploys the app tier when master moves.
#
# Runs ON the server, from a systemd timer (labnexus-deploy.timer). It pulls
# rather than being pushed to, so the server needs no open SSH port, no
# self-hosted runner on this public repository, and GitHub holds no secret
# that can reach the server.
#
# One run:
#   1. git fetch; stop if the checkout is already at origin/master.
#   2. Ask GitHub whether the "CI" workflow run for that commit (push to
#      master) has succeeded. Still running -> try again next tick. Failed or
#      cancelled -> skip that commit for good (a newer push is picked up).
#   3. Fast-forward the checkout and its submodule to that commit.
#   4. docker compose build (nothing is stopped yet, so a failed build leaves
#      the running site alone), then `up -d` the app tier (compose.yml only:
#      Traefik and mail are never touched).
#   5. Wait for the api to answer /health. If it doesn't, roll the code and
#      images back to the previous commit, unless the new commit added a
#      database migration (startup already applied it, and the old code cannot
#      start on a newer schema) -- then it stops and logs for a human.
#
# Everything is logged to the journal: `journalctl -u labnexus-deploy`.
# Configuration: /etc/labnexus-deploy.env (see labnexus-deploy.env.example)
# and deploy/autodeploy/README.md for setup.
#
#   labnexus-deploy.sh            normal run (what the timer does)
#   labnexus-deploy.sh --dry-run  report what it would do, change nothing
#   labnexus-deploy.sh --force    deploy origin/master even if CI is not green
# ---------------------------------------------------------------------------
set -Eeuo pipefail

DEPLOY_DIR="${LABNEXUS_DEPLOY_DIR:-/opt/labnexus}"
BRANCH="${LABNEXUS_DEPLOY_BRANCH:-master}"
REMOTE="${LABNEXUS_DEPLOY_REMOTE:-origin}"
GITHUB_REPO="${LABNEXUS_DEPLOY_GITHUB_REPO:-CdeBeer7th/LabNexus}"
CI_WORKFLOW_NAME="${LABNEXUS_DEPLOY_CI_WORKFLOW:-CI}"
# Space-separated compose files for the app tier. Only these services are
# built and (re)started; never add compose-proxy.yml or compose-mail.yml.
COMPOSE_FILES="${LABNEXUS_DEPLOY_COMPOSE_FILES:-compose.yml}"
HEALTH_TIMEOUT="${LABNEXUS_DEPLOY_HEALTH_TIMEOUT:-180}"
# systemd sets STATE_DIRECTORY from StateDirectory= in the unit.
STATE_DIR="${LABNEXUS_DEPLOY_STATE_DIR:-${STATE_DIRECTORY:-/var/lib/labnexus-deploy}}"
# Optional: a fine-grained, read-only token raises GitHub's API limit from 60
# to 5000 requests an hour. Not needed at the default timer interval.
GITHUB_TOKEN="${LABNEXUS_DEPLOY_GITHUB_TOKEN:-}"

DRY_RUN=0
FORCE=0
for arg in "$@"; do
  case "$arg" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    *) echo "unknown argument: $arg" >&2; exit 2 ;;
  esac
done

log() { printf '%s %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*"; }
die() { log "ERROR: $*"; exit 1; }

mkdir -p "$STATE_DIR"
# One deploy at a time, even if a run overlaps the next timer tick.
exec 9>"$STATE_DIR/lock"
flock -n 9 || { log "another deploy is running; skipping this tick"; exit 0; }

cd "$DEPLOY_DIR" || die "deploy dir $DEPLOY_DIR not found"
[ -d .git ] || die "$DEPLOY_DIR is not a git checkout"

compose() {
  local args=()
  for f in $COMPOSE_FILES; do args+=(-f "$f"); done
  docker compose "${args[@]}" "$@"
}

# ---------------------------------------------------------------------------
# GitHub: state of the CI workflow run for a commit.
# Prints one of: success | pending | failed | missing
# ---------------------------------------------------------------------------
ci_state() {
  local sha="$1" url body
  url="https://api.github.com/repos/${GITHUB_REPO}/actions/runs?head_sha=${sha}&branch=${BRANCH}&event=push&per_page=20"
  local curl_args=(-fsSL --max-time 30 -H "Accept: application/vnd.github+json" -H "X-GitHub-Api-Version: 2022-11-28")
  [ -n "$GITHUB_TOKEN" ] && curl_args+=(-H "Authorization: Bearer ${GITHUB_TOKEN}")
  body="$(curl "${curl_args[@]}" "$url")" || { echo "pending"; return; }
  CI_WORKFLOW_NAME="$CI_WORKFLOW_NAME" python3 -c '
import json, os, sys
runs = [r for r in json.load(sys.stdin).get("workflow_runs", [])
        if r.get("name") == os.environ["CI_WORKFLOW_NAME"]]
if not runs:
    print("missing")
else:
    # Newest attempt wins (a re-run replaces an earlier failure).
    r = max(runs, key=lambda r: (r.get("run_attempt", 1), r.get("created_at", "")))
    if r.get("status") != "completed":
        print("pending")
    elif r.get("conclusion") == "success":
        print("success")
    else:
        print("failed")
' <<<"$body"
}

api_healthy() {
  # Inside the container, so it works whatever ports/Traefik rules are set.
  compose exec -T api python -c \
    "import os, urllib.request; urllib.request.urlopen('http://127.0.0.1:%s/health' % os.environ.get('LABNEXUS_SERVER_PORT', '8000'), timeout=5)" \
    >/dev/null 2>&1
}

wait_healthy() {
  local deadline=$((SECONDS + HEALTH_TIMEOUT))
  while [ "$SECONDS" -lt "$deadline" ]; do
    api_healthy && return 0
    sleep 5
  done
  return 1
}

# Tag images by commit, so the previous deploy's images stay on disk for a
# fast rollback. An exported variable beats the value in .env.
# (Each command carries its own `|| return`: bash ignores `set -e` inside a
# function that is called as an `if` condition.)
build_images() {
  export LABNEXUS_SERVER_VERSION="$1"
  log "building images for ${1:0:12}"
  compose build || return 1
}

start_app() {
  export LABNEXUS_SERVER_VERSION="$1"
  log "starting app tier at ${1:0:12}"
  # No --remove-orphans: the proxy and mail tiers share the project name.
  compose up -d || return 1
}

checkout() {
  # Keep the server on a branch (not a detached HEAD) at the deployed commit.
  git -c advice.detachedHead=false checkout -q -B "$BRANCH" "$1" || return 1
  git submodule update --init --recursive -q || return 1
}

# Remove commit-tagged images except the ones for the given commits, so disk
# use stays at about two releases.
prune_images() {
  local keep=" $* " repo tag
  for repo in labnexus_server labnexus_opentrons; do
    docker image ls "$repo" --format '{{.Tag}}' | while read -r tag; do
      [[ "$tag" =~ ^[0-9a-f]{40}$ ]] || continue
      [[ "$keep" == *" $tag "* ]] && continue
      docker image rm "${repo}:${tag}" >/dev/null 2>&1 || true
    done
  done
  docker image prune -f >/dev/null 2>&1 || true
}

# ---------------------------------------------------------------------------
# The whole run lives in main() so bash has parsed all of it before the
# checkout below replaces this very file on disk.
main() {
  git fetch -q "$REMOTE" "$BRANCH"
  current="$(git rev-parse HEAD)"
  target="$(git rev-parse "${REMOTE}/${BRANCH}")"
  short="${target:0:12}"

  if [ "$current" = "$target" ]; then
    # Silent on the timer (this is almost every tick); a dry run says so.
    [ "$DRY_RUN" -eq 1 ] && log "dry run: already at ${REMOTE}/${BRANCH} (${short}); nothing to deploy"
    exit 0
  fi

  # Tracked local edits on the server would be silently overwritten (or block
  # the checkout). Ignored files -- .env, letsencrypt/, mmdbs -- are fine.
  if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
    die "uncommitted changes to tracked files in $DEPLOY_DIR; not deploying. See: git -C $DEPLOY_DIR status"
  fi

  if ! git merge-base --is-ancestor "$current" "$target"; then
    log "warning: ${target:0:12} is not a fast-forward of ${current:0:12} (history rewritten on ${BRANCH}?); deploying ${BRANCH} as it is now"
  fi

  if [ -f "$STATE_DIR/skipped" ] && grep -qx "$target" "$STATE_DIR/skipped" && [ "$FORCE" -eq 0 ]; then
    exit 0
  fi

  if [ "$FORCE" -eq 0 ]; then
    state="$(ci_state "$target")"
    case "$state" in
      success) log "CI passed for ${short}; deploying" ;;
      pending|missing) log "CI not finished for ${short} (${state}); will check again"; exit 0 ;;
      failed)
        log "CI failed for ${short}; skipping this commit until ${BRANCH} moves again"
        echo "$target" >>"$STATE_DIR/skipped"
        exit 0 ;;
    esac
  else
    log "--force: deploying ${short} without checking CI"
  fi

  if [ "$DRY_RUN" -eq 1 ]; then
    log "dry run: would deploy ${current:0:12} -> ${short}"
    exit 0
  fi

  new_migrations="$(git diff --name-only --diff-filter=A "$current" "$target" -- labnexus_server/db/migrations/versions/ || true)"

  checkout "$target" || die "could not check out ${short}"

  if ! build_images "$target"; then
    # Nothing was stopped: the running containers are still the old version.
    log "image build failed for ${short}; the running site was not touched"
    echo "$target" >>"$STATE_DIR/skipped"
    checkout "$current" || true
    die "deploy of ${short} failed at the build step"
  fi

  if ! start_app "$target"; then
    log "starting ${short} failed; restoring ${current:0:12}"
    echo "$target" >>"$STATE_DIR/skipped"
    # shellcheck disable=SC2015  # "die" when any step of the restore fails
    checkout "$current" && build_images "$current" && start_app "$current" \
      || die "could not restart the previous version ${current:0:12}; the site may be down"
    die "deploy of ${short} failed to start; previous version ${current:0:12} restored"
  fi

  if wait_healthy; then
    echo "$target" >"$STATE_DIR/deployed"
    log "deployed ${short}; api healthy"
    prune_images "$target" "$current"
    exit 0
  fi

  log "api did not become healthy within ${HEALTH_TIMEOUT}s after deploying ${short}"
  compose logs --tail=80 api || true
  echo "$target" >>"$STATE_DIR/skipped"

  if [ -n "$new_migrations" ]; then
    die "not rolling back: ${short} added database migrations (${new_migrations//$'\n'/, }), which startup may already have applied; the previous code cannot start on the newer schema. Fix forward on ${BRANCH}."
  fi

  log "rolling back to ${current:0:12}"
  # shellcheck disable=SC2015  # "die" when any step of the rollback fails
  checkout "$current" && build_images "$current" && start_app "$current" \
    || die "rollback to ${current:0:12} failed; the site may be down"
  wait_healthy || die "rolled back to ${current:0:12} but the api is still unhealthy"
  die "deploy of ${short} failed its health check; rolled back to ${current:0:12}"
}

main
