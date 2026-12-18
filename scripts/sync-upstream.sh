#!/usr/bin/env sh
# Syncs Flywheel with a new upstream T3 Code ref via 3-way diff apply.
# Usage: ./scripts/sync-upstream.sh [upstream-ref]
# Never commits, never pushes, and never deletes files outside git.
set -eu

repo_root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
cd "$repo_root"

if [ -n "$(git status --porcelain)" ]; then
  echo "Error: working tree is not clean. Commit or clean changes before syncing." >&2
  exit 1
fi

upstream_file="UPSTREAM.md"
if [ ! -f "$upstream_file" ]; then
  echo "Error: $upstream_file not found in $repo_root." >&2
  exit 1
fi

last_sha=$(awk '/^Last synced:[[:space:]]*[0-9a-fA-F]+/ { print $3; exit }' "$upstream_file")
if [ -z "$last_sha" ]; then
  echo "Error: could not read 'Last synced: <sha>' from $upstream_file." >&2
  exit 1
fi

if ! git config --get remote.upstream.url >/dev/null 2>&1; then
  echo "Error: git remote 'upstream' is not configured (expected https://github.com/pingdotgg/t3code.git)." >&2
  exit 1
fi

echo "Fetching upstream --tags..."
git fetch upstream --tags

target_ref="${1:-}"
if [ -z "$target_ref" ]; then
  target_ref=$(git -c versionsort.suffix=- tag -l 'v[0-9]*' --sort=-version:refname |
    awk '/^v[0-9]+\.[0-9]+\.[0-9]+$/ { print; exit }')
  if [ -z "$target_ref" ]; then
    target_ref=$(git -c versionsort.suffix=- tag -l 'v[0-9]*' --sort=-version:refname |
      awk 'NR == 1 { print; exit }')
  fi
fi
if [ -z "$target_ref" ]; then
  echo "Error: no upstream tag found. Pass a ref explicitly." >&2
  exit 1
fi

last_commit=$(git rev-parse --verify "${last_sha}^{commit}")
target_commit=$(git rev-parse --verify "${target_ref}^{commit}")

if [ "$last_commit" = "$target_commit" ]; then
  echo "Already synced to $target_ref ($target_commit)."
  exit 0
fi

echo "Applying upstream diff: $last_commit -> $target_ref ($target_commit)"
set +e
git diff --binary "$last_commit" "$target_commit" -- . ':!.repos' | git apply -3 --allow-empty
apply_status=$?
set -e

conflicts=$(git diff --name-only --diff-filter=U || true)
if [ "$apply_status" -ne 0 ] || [ -n "$conflicts" ]; then
  if [ -n "$conflicts" ]; then
    echo "Conflicted files:" >&2
    printf '%s\n' "$conflicts" >&2
  fi
  echo "Sync stopped with conflicts or patch errors. Resolve them, set 'Last synced: $target_commit' in $upstream_file, and commit manually." >&2
  exit 1
fi

node scripts/rebrand-flywheel.mjs

updated=$(awk -v sha="$target_commit" '
  /^Last synced:/ { print "Last synced: " sha; next }
  { print }
' "$upstream_file")
printf '%s\n' "$updated" > "$upstream_file"
echo "Synced cleanly to $target_ref ($target_commit). Updated $upstream_file. Review changes and commit manually."
