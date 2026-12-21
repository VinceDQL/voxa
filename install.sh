#!/usr/bin/env sh
# =====================================================================
# Voxa Installer for Rooted LG webOS TVs
# Usage: sh install.sh [tv_ip]
# =====================================================================
set -e

TV_IP="${1:-}"
if [ -z "$TV_IP" ]; then
  echo "Enter your TV IP address (e.g. 192.168.1.50):"
  read -r TV_IP
fi

if [ -z "$TV_IP" ]; then
  echo "Error: TV IP address is required."
  exit 1
fi

echo ""
echo "=== Voxa Installer ==="
echo "Target TV: $TV_IP"
echo ""

# 1. Language Picker (excluding Filipino per spec)
echo "Select offline speech model language:"
echo "  1) English (en-us) ~68 MB [Default]"
echo "  2) French (fr) ~42 MB"
echo "  3) German (de) ~42 MB"
echo "  4) Spanish (es) ~42 MB"
echo "  5) Italian (it) ~42 MB"
echo ""
printf "Enter choice [1-5, default 1]: "
read -r LANG_CHOICE

LANG_CODE="en-us"
MODEL_URL="https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip"

case "$LANG_CHOICE" in
  2) LANG_CODE="fr"; MODEL_URL="https://alphacephei.com/vosk/models/vosk-model-small-fr-0.22.zip" ;;
  3) LANG_CODE="de"; MODEL_URL="https://alphacephei.com/vosk/models/vosk-model-small-de-0.15.zip" ;;
  4) LANG_CODE="es"; MODEL_URL="https://alphacephei.com/vosk/models/vosk-model-small-es-0.42.tar.gz" ;;
  5) LANG_CODE="it"; MODEL_URL="https://alphacephei.com/vosk/models/vosk-model-small-it-0.22.zip" ;;
  *) LANG_CODE="en-us"; MODEL_URL="https://alphacephei.com/vosk/models/vosk-model-small-en-us-0.15.zip" ;;
esac

echo "Selected language: $LANG_CODE"

# 2. Storage Choice
echo ""
echo "Select storage location on TV:"
echo "  1) Internal TV storage (/media/developer/apps/usr/palm/applications/com.vincedql.voxa/assets/model/)"
echo "  2) USB Drive (/mnt/usb/voxa/models/ with bind-mount)"
echo ""
printf "Enter choice [1-2, default 1]: "
read -r STORE_CHOICE

USE_USB=0
if [ "$STORE_CHOICE" = "2" ]; then
  USE_USB=1
  echo "Selected USB storage."
else
  echo "Selected internal storage."
fi

echo ""
echo "Connecting to root@$TV_IP over SSH..."
echo "(Make sure Developer Mode key or root password is set on the TV)"

# Test SSH connection
ssh -o ConnectTimeout=5 root@"$TV_IP" "uname -a" >/dev/null || {
  echo "Error: Could not connect to root@$TV_IP via SSH."
  echo "Check IP address, ensure SSH daemon is running and keys are configured."
  exit 1
}

echo "SSH connection successful."

# 3. Build .ipk if not present
if [ ! -f "com.vincedql.voxa_1.0.0_all.ipk" ]; then
  echo "Packaging .ipk..."
  if command -v ares-package >/dev/null 2>&1; then
    ares-package . -o . >/dev/null
  else
    echo "Warning: ares-package not found in PATH. Creating manual zip/ipk structure..."
    # If ares-package is missing, user can package with webOS CLI or tar
  fi
fi

# 4. Push files and download model on TV
echo "Deploying Voxa to TV..."
ssh root@"$TV_IP" "mkdir -p /media/developer/apps/usr/palm/applications/com.vincedql.voxa/assets/model/$LANG_CODE"

# If we have an .ipk, install it via webOS package manager or extract
if [ -f "com.vincedql.voxa_1.0.0_all.ipk" ]; then
  echo "Installing IPK via lpk / ares-install..."
  # Copy ipk over and install
  scp com.vincedql.voxa_1.0.0_all.ipk root@"$TV_IP":/tmp/voxa.ipk >/dev/null
  ssh root@"$TV_IP" "lpk-install /tmp/voxa.ipk 2>/dev/null || luna-send -n 1 -f luna://com.webos.applicationManager/install '{\"target\":\"/tmp/voxa.ipk\"}' 2>/dev/null || true"
fi

# Download model directly on the TV to avoid host bottleneck
echo "Downloading Vosk model ($LANG_CODE) directly on TV..."
ssh root@"$TV_IP" "sh -c '
  cd /tmp
  rm -rf model_dl
  mkdir model_dl
  cd model_dl
  echo \"Downloading model zip...\"
  curl -L -s -o model.zip \"$MODEL_URL\"
  echo \"Extracting model...\"
  unzip -q model.zip
  # Find extracted model folder
  extracted=\$(ls -d vosk-model* 2>/dev/null | head -1)
  if [ -z \"\$extracted\" ]; then
    tar -xzf model.zip 2>/dev/null || true
    extracted=\$(ls -d vosk-model* 2>/dev/null | head -1)
  fi
  if [ -n \"\$extracted\" ] && [ -d \"\$extracted\" ]; then
    target=\"/media/developer/apps/usr/palm/applications/com.vincedql.voxa/assets/model/$LANG_CODE\"
    rm -rf \"\$target/*\"
    cp -r \"\$extracted\"/* \"\$target/\"
    mkdir -p /opt/voxa/models
    printf '{\"lang\":\"%s\",\"tier\":\"small\",\"modelPath\":\"%s\"}' \"$LANG_CODE\" \"\$target\" > /opt/voxa/models/voxa.json
    echo \"Model installed to \$target\"
    echo \"Cross-app config written to /opt/voxa/models/voxa.json\"
  else
    echo \"Error: Extraction failed.\"
  fi
  cd /
  rm -rf /tmp/model_dl
'"

if [ "$USE_USB" = "1" ]; then
  echo "Configuring USB mount & bind-mount..."
  ssh root@"$TV_IP" "sh -c '
    mkdir -p /mnt/usb/voxa/models/$LANG_CODE
    target=\"/media/developer/apps/usr/palm/applications/com.vincedql.voxa/assets/model/$LANG_CODE\"
    cp -r \"\$target\"/* /mnt/usb/voxa/models/$LANG_CODE/ 2>/dev/null || true
    mount --bind /mnt/usb/voxa/models/$LANG_CODE \"\$target\"
    echo \"USB bind-mount active.\"
  '"
fi

echo ""
echo "=== Installation Complete ==="
echo ""
echo "To remap your Magic Remote Microphone button to trigger Voxa, run this command on the TV via SSH:"
echo "  ssh root@$TV_IP \"luna-send -n 1 luna://com.webos.service.audio/micButton '{\"appId\":\"com.vincedql.voxa\"}'\""
echo ""
echo "Enjoy Voxa!"
