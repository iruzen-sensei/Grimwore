#!/usr/bin/env bash
# Deliver the CI artifacts for a given commit: find its runs, pull their artifacts, copy the
# Windows setup and the Android APK into download/ stamped with the short sha, and verify the
# bundle carries a marker string from this session's changes.
set -e
SHA="$1"
MARKER="$2"   # a string that must be present in the shipped JS bundle
TOKEN=$(cat /home/z/my-project/scripts/.gh-token | tr -d '[:space:]')
DIR=$(mktemp -d)
cd "$DIR"
curl -sS --max-time 30 -H "Authorization: token $TOKEN" "https://api.github.com/repos/iruzen-sensei/Grimwore/actions/runs?per_page=10" -o runs.json
IDS=$(python3 -c "
import json
runs = json.load(open('runs.json')).get('workflow_runs', [])
print(' '.join(str(r['id']) for r in runs if r['head_sha'].startswith('$SHA') and r['status'] == 'completed'))
")
echo "run ids: $IDS"
for id in $IDS; do
  curl -sS --max-time 30 -H "Authorization: token $TOKEN" "https://api.github.com/repos/iruzen-sensei/Grimwore/actions/runs/$id/artifacts" -o "art-$id.json"
  for aid in $(python3 -c "
import json
for a in json.load(open('art-$id.json')).get('artifacts', []): print(a['id'])
"); do
    curl -sS -L --max-time 420 -H "Authorization: token $TOKEN" -H "Accept: application/vnd.github+json" "https://api.github.com/repos/iruzen-sensei/Grimwore/actions/artifacts/$aid/zip" -o "a-$aid.zip"
    mkdir -p "x-$aid" && unzip -o -q "a-$aid.zip" -d "x-$aid"
  done
done
ls x-*/ | head -6
cp x-*/hibiki-windows-setup.exe "/home/z/my-project/download/Grimwore-3.4.0-$SHA-setup.exe"
cp x-*/app-release.apk "/home/z/my-project/download/Grimwore-3.4.0-$SHA.apk"
ls -lh "/home/z/my-project/download/Grimwore-3.4.0-$SHA-setup.exe" "/home/z/my-project/download/Grimwore-3.4.0-$SHA.apk" | awk '{print $5, $9}'
COUNT=$(unzip -p x-*/app-release.apk "assets/public/assets/*.js" 2>/dev/null | grep -c "$MARKER" || true)
echo "marker '$MARKER' in shipped APK bundle: $COUNT"
