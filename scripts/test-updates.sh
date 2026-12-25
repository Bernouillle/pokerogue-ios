#!/usr/bin/env bash
# Baut zwei Test-Updates auf Grundlage von out/ (nach pack.mjs):
#   out-test/good    neue Version mit einer Markierung in index.html
#   out-test/broken  neuere Version, die nicht startet (der Rueckfall muss greifen)
#   scripts/test-updates.sh <manifest der aktuellen Version> <commit>
set -euo pipefail
manifest=$1 commit=$2
rm -rf out-test && mkdir -p out-test
cp -al "$(readlink -f pokerogue)/dist" out-test/dist
make() { # name, sed-Ausdruck, voriges Verzeichnis
  sed "$2" out-test/dist/index.html > out-test/index.html
  rm out-test/dist/index.html && mv out-test/index.html out-test/dist/index.html
  node scripts/pack.mjs --commit "$commit" --dist out-test/dist --out "out-test/$1" --previous "$3"
  rm "out-test/$1/base.bin" "out-test/$1/base-manifest.json"
}
make good 's/<html /<html data-update-test="ok" /' "$manifest"
make broken 's/script.type = "module";/script.type = "kaputt";/' "$(ls out-test/good/manifest-*.bin)"
cp out-test/good/pack-*.bin out-test/broken/ 
rm -rf out-test/dist
grep -q . out-test/good/latest.json
