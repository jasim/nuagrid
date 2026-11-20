#!/usr/bin/env bash
# Import the history of the grid package from the Sapporta repository.
#
# The grid lived at three places in the Sapporta history:
#
#   packages/ui/src/{grid,column-preset,lookup}/  until the UI split (083a40d2)
#   packages/grid/                                until the rename (33bae6b2)
#   packages/nuagrid/                             afterwards
#
# This script clones Sapporta into a temporary directory, keeps only those
# paths with git-filter-repo, renames all of them into packages/grid/, and
# fetches the result into this repository as the branch named by
# IMPORT_BRANCH. Commit messages, authors and dates are kept as they were.
#
# The output is deterministic: running the script again against the same
# Sapporta commits produces the same commit hashes, so a later run only adds
# the commits made in Sapporta since the previous import, and the branch can be
# merged again.
#
# Usage:
#   scripts/import-from-sapporta.sh [sapporta-repo] [sapporta-branch]
#
# Environment:
#   IMPORT_BRANCH  branch to write in this repository (default: import/sapporta-grid)
#   TMP_ROOT       parent directory for the temporary clone
#                  (default: $TMPDIR, or /tmp)
#
# Afterwards, merge the branch (the first import needed
# --allow-unrelated-histories):
#   git merge --allow-unrelated-histories import/sapporta-grid
#
# Requires git-filter-repo (brew install git-filter-repo).

set -euo pipefail

SAPPORTA_REPO="${1:-$HOME/m/a/code/sapporta}"
SAPPORTA_BRANCH="${2:-nuagrid}"
IMPORT_BRANCH="${IMPORT_BRANCH:-import/sapporta-grid}"
TMP_ROOT="${TMP_ROOT:-${TMPDIR:-/tmp}}"

if ! command -v git-filter-repo >/dev/null 2>&1; then
  echo "git-filter-repo is not installed (brew install git-filter-repo)" >&2
  exit 1
fi

REPO_ROOT="$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
WORK_DIR="$(mktemp -d "${TMP_ROOT%/}/nuagrid-import.XXXXXX")"
trap 'rm -rf "$WORK_DIR"' EXIT

echo "Cloning $SAPPORTA_REPO ($SAPPORTA_BRANCH) into $WORK_DIR"
# --no-local copies objects instead of hard-linking them, so the filter never
# touches the Sapporta object store.
git clone --quiet --no-local --single-branch --branch "$SAPPORTA_BRANCH" \
  "$SAPPORTA_REPO" "$WORK_DIR/sapporta"

cd "$WORK_DIR/sapporta"
SOURCE_HEAD="$(git rev-parse HEAD)"

git filter-repo --force \
  --path packages/nuagrid/ \
  --path packages/grid/ \
  --path packages/ui/src/grid/ \
  --path packages/ui/src/column-preset/ \
  --path packages/ui/src/lookup/ \
  --path-rename packages/nuagrid/:packages/grid/ \
  --path-rename packages/ui/src/grid/:packages/grid/src/grid/ \
  --path-rename packages/ui/src/column-preset/:packages/grid/src/column-preset/ \
  --path-rename packages/ui/src/lookup/:packages/grid/src/lookup/

COMMITS="$(git rev-list --count HEAD)"

cd "$REPO_ROOT"
git fetch --quiet --no-tags "$WORK_DIR/sapporta" "+HEAD:refs/heads/$IMPORT_BRANCH"

echo
echo "Imported $COMMITS commits from Sapporta $SAPPORTA_BRANCH ($SOURCE_HEAD)"
echo "into branch $IMPORT_BRANCH ($(git rev-parse --short "$IMPORT_BRANCH"))."
echo "Merge it with:"
echo "  git merge --allow-unrelated-histories $IMPORT_BRANCH"
