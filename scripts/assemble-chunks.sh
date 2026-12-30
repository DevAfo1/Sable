#!/usr/bin/env bash
# Assembles files uploaded to .chunks/ as numbered .part files, then removes
# the chunk staging area, this helper script and the workflow file.
# Triggered by the assemble-chunks GitHub Actions workflow once .chunks/READY
# is pushed. Safe to re-run: it exits early when there is nothing to assemble.
set -euo pipefail

if [ ! -f .chunks/READY ]; then
  echo "Chunks are not marked READY; nothing to do."
  exit 0
fi

shopt -s nullglob
for dir in .chunks/*/; do
  [ -d "$dir" ] || continue
  target=$(tr -d '\r\n' < "${dir}target.txt")
  enc=""
  if [ -f "${dir}encoding.txt" ]; then enc=$(tr -d '\r\n' < "${dir}encoding.txt"); fi
  parts=( "${dir}"*.part )
  if [ "${#parts[@]}" -eq 0 ]; then
    echo "No parts in ${dir}; skipping"
    continue
  fi
  mkdir -p "$(dirname "$target")"
  if [ "$enc" = "base64" ]; then
    cat "${parts[@]}" | tr -d '\r\n' | base64 -d > "$target"
  else
    cat "${parts[@]}" > "$target"
  fi
  # Optional replace.txt: one literal byte replacement per line as old<TAB>new.
  if [ -f "${dir}replace.txt" ]; then
    python3 - "$target" "${dir}replace.txt" <<'PY'
import sys
path, spec = sys.argv[1], sys.argv[2]
data = open(path, 'rb').read()
for line in open(spec, 'r', encoding='utf-8').read().splitlines():
    if '\t' not in line:
        continue
    old, new = line.split('\t', 1)
    data = data.replace(old.encode('utf-8'), new.encode('utf-8'))
open(path, 'wb').write(data)
PY
  fi
  echo "assembled $target: $(wc -c < "$target") bytes"
done

rm -rf .chunks
rm -f scripts/assemble-chunks.sh
rm -f scripts/assemble-chunks.workflow.yml
rm -f .github/workflows/assemble-chunks.yml

git config user.name "sable-sync"
git config user.email "sable-sync@users.noreply.github.com"
git add -A
if git diff --cached --quiet; then
  echo "Nothing to commit."
else
  git commit -m "Assemble large and binary files from chunks"
  git pull --rebase origin main || true
  git push origin HEAD:main
fi

# Remove the stray probe branch left by an earlier tooling check, if present.
if git ls-remote --exit-code --heads origin no-such-branch-afolayan >/dev/null 2>&1; then
  git push origin --delete no-such-branch-afolayan || true
fi
echo "Done."
