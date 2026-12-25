#!/usr/bin/env bash
# Startet die App im iPhone-Simulator und prueft: eingebautes Spiel, Update, defektes Update mit
# Rueckfall, gespeicherte Daten. Bilder und Ergebnisse landen in test-results/.
#   scripts/simulator-test.sh <PokeRogue.app> <out-test>
set -euo pipefail
app=$1 updates=$2
bundle=de.bernouillle.pokerogue
mkdir -p test-results
log=$PWD/test-results/server.log

device=$(xcrun simctl list devices available -j | python3 -c '
import json, sys
runtimes = json.load(sys.stdin)["devices"]
phones = [(r, d) for r in sorted(runtimes, reverse=True) if "iOS" in r for d in runtimes[r] if d["name"].startswith("iPhone")]
print(phones[0][1]["udid"]); print(phones[0][0], phones[0][1]["name"], file=sys.stderr)')
xcrun simctl boot "$device" || true
xcrun simctl bootstatus "$device" -b > /dev/null
xcrun simctl install "$device" "$app"
data=$(xcrun simctl get_app_container "$device" $bundle data)

serve() {
  if [ -n "${server:-}" ]; then kill "$server"; wait "$server" 2>/dev/null || true; fi
  (cd "$1" && exec python3 -m http.server 8123 --bind 127.0.0.1 >> "$log" 2>&1) &
  server=$!
  echo "== Server fuer $1" >> "$log"
  for _ in $(seq 1 60); do curl -s -m 2 -o /dev/null http://127.0.0.1:8123/ && return; sleep 1; done
  echo "::error::Testserver startet nicht"; exit 1
}
trap 'cat "$log"; kill "${server:-}" 2>/dev/null || true' EXIT

launch() { # Name, Boot-Zeitlimit, Querformat (leer = hoch)
  local name=$1 out=$data/Documents/smoke-result.json
  rm -f "$out"
  SIMCTL_CHILD_UPDATE_URL=http://127.0.0.1:8123/ SIMCTL_CHILD_BOOT_TIMEOUT=$2 ${3:+env SIMCTL_CHILD_LANDSCAPE=1} \
    xcrun simctl launch --terminate-running-process "$device" $bundle --smoke-test
  for _ in $(seq 1 300); do [ -f "$out" ] && break; sleep 1; done
  sleep 6
  xcrun simctl io "$device" screenshot "test-results/$name.png" > /dev/null 2>&1 || true
  if [ ! -f "$out" ]; then
    echo "::error::$name: keine Antwort der App"
    xcrun simctl spawn "$device" log show --last 6m --predicate 'process == "PokeRogue"' --style compact 2>/dev/null | grep -v CoreUI | tail -80
    exit 1
  fi
  cp "$out" "test-results/$name.json"
  echo "== $name"; cat "$out"; echo
}

expect() { # Name, Python-Ausdruck ueber r (Ergebnis) und p (Seite)
  python3 - "$1" "$2" <<'PY'
import json, sys
r = json.load(open(f"test-results/{sys.argv[1]}.json")); p = r["page"]
if not isinstance(p, dict) or not eval(sys.argv[2]):
    sys.exit(f"::error::{sys.argv[1]}: nicht erfuellt: {sys.argv[2]}")
PY
}
common='r["ready"] and r["backup"] is True and p["bridge"] and p["badFile"] and p["audio"] > 0 and p["missing"] == 404 and "battle" in p["scenes"] and p["touch"] and r["autopilot"]'

mkdir -p test-results/leer && serve test-results/leer
launch eingebaut 240
expect eingebaut "$common and r['content'] == r['base'] and p['marker'] == '' and 'failed' in r['update']"

serve "$updates/good"
launch update 240 quer
expect update "$common and r['content'] == r['base'] + 1 and p['marker'] == 'ok' and p['runs'] == 1"

serve "$updates/broken"
launch rueckfall 60
expect rueckfall "$common and r['content'] == r['base'] + 1 and p['marker'] == 'ok' and p['runs'] == 2 and 'ready' in r['update']"

# Fehlerhafte Version wird nicht noch einmal geladen
launch danach 240
expect danach "$common and r['content'] == r['base'] + 1 and p['runs'] == 3 and 'upToDate' in r['update']"
rmdir test-results/leer

# Startauswahl, nur als Bild
SIMCTL_CHILD_UPDATE_URL=http://127.0.0.1:8123/ xcrun simctl launch --terminate-running-process "$device" $bundle
sleep 8
xcrun simctl io "$device" screenshot test-results/startauswahl.png > /dev/null 2>&1
echo "Alle Pruefungen bestanden"
