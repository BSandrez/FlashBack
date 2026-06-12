#!/bin/bash
# Post-traitement du .dmg produit par Tauri :
#  - renomme le volume (sinon il s'appelle « FlashBack », comme l'app → confusion)
#  - retire l'icône de volume personnalisée (= icône de l'app) pour revenir à
#    l'icône de disque générique macOS, bien distincte de l'app.
# Tauri n'expose aucun réglage pour ça, d'où ce remastering.
set -euo pipefail

VOLNAME="Installer FlashBack"
SRC="${1:-src-tauri/target/universal-apple-darwin/release/bundle/dmg/FlashBack_1.1.0_universal.dmg}"

if [ ! -f "$SRC" ]; then
  echo "✗ DMG introuvable : $SRC" >&2
  exit 1
fi

echo "→ Remastering du volume DMG : « $VOLNAME » + icône générique"
TMP="$(mktemp -d)"
RW="$TMP/rw.dmg"
MNT="$TMP/mnt"
mkdir -p "$MNT"

# Copie modifiable
hdiutil convert "$SRC" -format UDRW -o "$RW" >/dev/null

# Montage et récupération du device (pour un détach fiable après renommage)
DEV="$(hdiutil attach "$RW" -mountpoint "$MNT" -nobrowse -noverify -owners off | grep -Eo '^/dev/disk[0-9]+' | head -1)"

# Renomme le volume
diskutil rename "$MNT" "$VOLNAME" >/dev/null

# Retire l'icône personnalisée → icône de disque générique
rm -f "$MNT/.VolumeIcon.icns"
if command -v SetFile >/dev/null 2>&1; then
  SetFile -a c "$MNT" 2>/dev/null || true   # 'c' minuscule = retire l'attribut « icône custom »
fi

sync
hdiutil detach "${DEV:-$MNT}" >/dev/null

# Recompression en lecture seule, on remplace le DMG d'origine
hdiutil convert "$RW" -format UDZO -o "$TMP/final.dmg" >/dev/null
mv -f "$TMP/final.dmg" "$SRC"
rm -rf "$TMP"

echo "✓ Volume renommé en « $VOLNAME », icône générique appliquée → $SRC"
