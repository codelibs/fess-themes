#!/usr/bin/env bash
#
# prune-maven.sh — keep only the latest published version of each theme on a Fess line.
#
# Usage:
#   BASE_URL=<repository tree URL> ./scripts/prune-maven.sh <major>.<minor> [<theme> ...]
#
# Without theme names, every theme in the published theme-index.txt is covered.
#
# Output:
#   dist/prune/org/codelibs/fess/themes/<name>/maven-metadata.xml
#   dist/prune/org/codelibs/fess/themes/<name>/maven-metadata.xml.sha1
#   dist/prune/delete.txt   version directories to remove, relative to BASE_URL
#
# This only reads the repository. Applying the output is a manual step: see
# "Pruning before a release" in CLAUDE.md.
set -euo pipefail

# BASE_URL, the published-metadata readers and the metadata writer.
# shellcheck source=stage-maven.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/stage-maven.sh"

PRUNE_ROOT="$DIST_DIR/prune"
UPLOAD_DIR="$PRUNE_ROOT/$GROUP_PATH" # where write_metadata writes
DELETE_LIST="$PRUNE_ROOT/delete.txt"

prune_one() {
  local name="$1" line_re="$2"
  local published old latest kept v
  published="$(remote_versions "$name")"
  old="$(printf '%s\n' "$published" | { grep -E "$line_re" || true; } | sort_versions)"
  [ -n "$old" ] || { log "nothing on this line: $name"; return 0; }
  latest="$(printf '%s\n' "$old" | tail -1)"
  old="$(printf '%s\n' "$old" | sed '$d')"
  [ -n "$old" ] || { log "only $latest on this line: $name"; return 0; }

  kept="$(printf '%s\n' "$published" | grep -vxF -e "$old")"
  write_metadata "$name" "$kept"
  for v in $old; do echo "$GROUP_PATH/$name/$v" >>"$DELETE_LIST"; done
  log "$name: keep $latest, remove $(printf '%s\n' "$old" | wc -l | tr -d ' ') version(s)"
}

prune_main() {
  [ "$#" -ge 1 ] || die "usage: prune-maven.sh <major>.<minor> [<theme> ...]"
  local line="$1"
  shift
  [[ "$line" =~ ^[0-9]+\.[0-9]+$ ]] || die "not a <major>.<minor> line: $line"
  local line_re="^${line//./\\.}\\.[0-9]+$"
  command -v curl >/dev/null 2>&1 || die "the 'curl' command is required"

  rm -rf "$PRUNE_ROOT"
  mkdir -p "$PRUNE_ROOT"
  : >"$DELETE_LIST"

  local names
  if [ "$#" -ge 1 ]; then
    names="$(printf '%s\n' "$@")"
  else
    names="$(remote_index)"
    [ -n "$names" ] || die "no theme index under $BASE_URL"
  fi
  local name
  for name in $names; do prune_one "$name" "$line_re"; done

  log "$(wc -l <"$DELETE_LIST" | tr -d ' ') version(s) listed in dist/prune/delete.txt"
}

prune_main "$@"
