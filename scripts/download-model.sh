#!/usr/bin/env bash
#
# scripts/download-model.sh
# TV-side helper: download a Vosk offline model from GitHub Releases (models-v1)
# and unpack it into a writable directory for com.vincedql.voxa to consume.
#
# Usage: ./scripts/download-model.sh [lang] [tier]
#   lang: en-us | fr-fr | de-de | es-es | it-it   (default: en-us)
#   tier: small | medium                          (default: small)
#
# Prerequisites on the rooted TV:
#   - Entware installed with aria2c  (preferred)
#   - or filemanager2 (fallback)
#   - unzip
#
# Honest notes:
#   * The model zip (~50-68 MB small, ~900-1500 MB medium) is NOT bundled in
#     the .ipk (keep the package under 5 MB). It is downloaded once at setup.
#   * webOS 25 / 26 tightened filesystem access; prefer /opt/voxa/models
#     (Entware) over /mnt/USB/... which may require a mounted USB stick.
set -euo pipefail

LANG="${1:-en-us}"
TIER="${2:-small}"

BASE="https://github.com/VinceDQL/voxa/releases/download/models-v1"
STORAGE_ROOT="${VOXA_STORAGE_ROOT:-/opt/voxa/models}"

declare -A MODEL_FILE=(
  ["en-us:small"]="vosk-model-small-en-us-0.15.zip"
  ["en-us:medium"]="vosk-model-en-us-0.42-gigaspeech.zip"
  ["fr-fr:small"]="vosk-model-small-fr-0.22.zip"
  ["fr-fr:medium"]="vosk-model-fr-0.22.zip"
  ["de-de:small"]="vosk-model-small-de-0.15.zip"
  ["de-de:medium"]="vosk-model-de-0.15.zip"
  ["es-es:small"]="vosk-model-small-es-0.42.zip"
  ["es-es:medium"]="vosk-model-es-0.42.zip"
  ["it-it:small"]="vosk-model-small-it-0.22.zip"
  ["it-it:medium"]="vosk-model-it-0.22.zip"
)

declare -A MODEL_DIR=(
  ["en-us:small"]="vosk-model-small-en-us-0.15"
  ["en-us:medium"]="vosk-model-en-us-0.42-gigaspeech"
  ["fr-fr:small"]="vosk-model-small-fr-0.22"
  ["fr-fr:medium"]="vosk-model-fr-0.22"
  ["de-de:small"]="vosk-model-small-de-0.15"
  ["de-de:medium"]="vosk-model-de-0.15"
  ["es-es:small"]="vosk-model-small-es-0.42"
  ["es-es:medium"]="vosk-model-es-0.42"
  ["it-it:small"]="vosk-model-small-it-0.22"
  ["it-it:medium"]="vosk-model-it-0.22"
)

KEY="${LANG}:${TIER}"
FILE="${MODEL_FILE[$KEY]:-}"
DIR="${MODEL_DIR[$KEY]:-}"

# Cross-app config: localStorage is per-app on webOS, so com.vincedql.voxa
# cannot read the Setup app's keys — it fetches this file over file://.
write_config() {
  printf '{"lang":"%s","tier":"%s","modelPath":"%s"}\n' \
    "$LANG" "$TIER" "$OUTDIR" > "$STORAGE_ROOT/voxa.json"
  echo "[config] wrote $STORAGE_ROOT/voxa.json"
}

if [[ -z "$FILE" || -z "$DIR" ]]; then
  echo "Unknown lang/tier: $LANG / $TIER" >&2
  echo "Supported: en-us|fr-fr|de-de|es-es|it-it  x  small|medium" >&2
  exit 2
fi

URL="${BASE}/${FILE}"
ZIP="${STORAGE_ROOT}/${FILE}"
OUTDIR="${STORAGE_ROOT}/${DIR}"

echo "== Voxa model downloader =="
echo "lang=$LANG  tier=$TIER  file=$FILE"
echo "storage root: $STORAGE_ROOT"

mkdir -p "$STORAGE_ROOT"

# Preferred path: Entware aria2c (resumable, multi-connection).
if command -v aria2c >/dev/null 2>&1; then
  echo "[aria2c] downloading $URL -> $ZIP"
  aria2c -c -x 4 -s 4 -o "$FILE" -d "$STORAGE_ROOT" "$URL"
  echo "[aria2c] unzipping into $OUTDIR"
  unzip -o "$ZIP" -d "$STORAGE_ROOT"
  rm -f "$ZIP"
  write_config
  echo "[aria2c] done: $OUTDIR"
  exit 0
fi

# Fallback: filemanager2 (GUI) — cannot be driven headlessly, so point the user at it.
echo "[filemanager2] aria2c not found. Download manually:"
echo "  1. Open filemanager2 on the TV."
echo "  2. Navigate to: $URL"
echo "  3. Save to: $STORAGE_ROOT"
echo "  4. Unzip into: $STORAGE_ROOT  (target dir: $OUTDIR)"
echo "  5. Write the config so com.vincedql.voxa finds the model:"
echo "     printf '%s' '{\"lang\":\"$LANG\",\"tier\":\"$TIER\",\"modelPath\":\"$OUTDIR\"}' > $STORAGE_ROOT/voxa.json"
exit 1
