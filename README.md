# FLV Converter — Tauri

Convertisseur vidéo vers FLV (Sorenson Spark + MP3) pour macOS et Windows.
Drag & drop, conversion par lot, FFmpeg bundlé — zéro installation pour l'utilisateur final.

---

## 1. Prérequis (machine de développement uniquement)

- **Node.js** ≥ 18 ([nodejs.org](https://nodejs.org))
- **Rust** ([rustup.rs](https://rustup.rs)) — `curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh`
- **macOS** : Xcode Command Line Tools (`xcode-select --install`)
- **Windows** : Visual Studio Build Tools + WebView2 (généralement déjà présent sur Win 10/11)

L'utilisateur final n'a besoin de RIEN : l'app et FFmpeg sont packagés ensemble.

---

## 2. Le point clé : FFmpeg en « sidecar »

Tauri attend les binaires externes nommés avec le **triplet de la plateforme cible**, dans `src-tauri/binaries/`.

### Récupérer FFmpeg

**macOS Apple Silicon (M1/M2/M3/M4)** — depuis [evermeet.cx/ffmpeg](https://evermeet.cx/ffmpeg/) ou [osxexperts.net](https://www.osxexperts.net/) :
```bash
# Place le binaire ffmpeg décompressé, puis renomme-le :
cp ffmpeg src-tauri/binaries/ffmpeg-aarch64-apple-darwin
```

**macOS Intel** :
```bash
cp ffmpeg src-tauri/binaries/ffmpeg-x86_64-apple-darwin
```

**Windows 64-bit** — depuis [gyan.dev](https://www.gyan.dev/ffmpeg/builds/) (build "essentials") :
```bash
copy ffmpeg.exe src-tauri\binaries\ffmpeg-x86_64-pc-windows-msvc.exe
```

> Trouver ton triplet exact : `rustc -Vv | grep host` (macOS/Linux) ou `rustc -Vv` (Windows).

Tauri sélectionne automatiquement le bon binaire au build selon la cible. Pour un `.dmg`
universel (Intel + ARM), fournis les deux binaires macOS.

### Vérifier les licences
Les builds FFmpeg « essentials »/evermeet incluent du code GPL. Pour une distribution
publique, garde une copie de la licence GPL et mentionne FFmpeg dans les crédits de l'app.
Pour un usage interne LuxModernis, aucune contrainte pratique.

---

## 3. Installer les dépendances

```bash
cd flv-converter
npm install
```

---

## 3 bis. Générer les icônes

L'icône source `app-icon.png` (1024×1024) est à la racine du projet. Tauri génère
tous les formats requis (`.icns` macOS, `.ico` Windows, PNG multiples) en une commande :

```bash
npm run tauri icon app-icon.png
```

Cela remplit `src-tauri/icons/` automatiquement. À refaire si tu changes le visuel.

---

## 4. Développement (hot reload)

```bash
npm run dev
```

---

## 5. Build des installeurs

```bash
npm run build
```

Les fichiers sortent dans `src-tauri/target/release/bundle/` :

- **macOS** : `dmg/FLV Converter_1.0.0_aarch64.dmg` (ou `x64`) + `macos/FLV Converter.app`
- **Windows** : `nsis/FLV Converter_1.0.0_x64-setup.exe` + `msi/FLV Converter_1.0.0_x64_en-US.msi`

### Build macOS universel (Intel + ARM dans un seul .dmg)
```bash
npm run tauri build -- --target universal-apple-darwin
```
(nécessite les deux binaires FFmpeg macOS et les deux cibles Rust :
`rustup target add aarch64-apple-darwin x86_64-apple-darwin`)

---

## 6. Distribution

### macOS
- **Usage interne** : le `.dmg` fonctionne tel quel. Au premier lancement, clic droit →
  « Ouvrir » pour contourner Gatekeeper (app non signée).
- **Distribution large** : signer + notariser avec un compte Apple Developer (99 $/an).
  Voir la doc Tauri « Code Signing → macOS ».

### Windows
- Le `-setup.exe` (NSIS) ou le `.msi` s'installe en double-clic, mode utilisateur courant
  (pas de droits admin requis).
- Pour éviter l'avertissement SmartScreen : signature de code Windows (certificat EV/OV).

---

## 7. Version Windows « dans un second temps »

Tout est déjà prêt. Le même code source produit la version Windows : il suffit de
1. déposer `ffmpeg-x86_64-pc-windows-msvc.exe` dans `binaries/`,
2. lancer `npm run build` sur une machine Windows (ou en CI GitHub Actions).

Le front, le backend Rust et la config ne changent pas d'une ligne.

---

## Architecture

```
flv-converter/
├── package.json              # dépendances JS + scripts
├── src/                      # front-end (réutilise l'UI de la maquette)
│   ├── index.html
│   ├── styles.css            # thème macOS-like, dark mode auto
│   └── main.js               # file d'attente, drag&drop, invoke Tauri
└── src-tauri/
    ├── Cargo.toml            # dépendances Rust
    ├── tauri.conf.json       # config + sidecar + cibles de bundle
    ├── build.rs
    ├── binaries/             # ← déposer ffmpeg ici (voir §2)
    ├── capabilities/
    │   └── default.json      # permissions (shell execute sidecar)
    └── src/
        ├── main.rs
        └── lib.rs            # commande convert_video + parsing progression
```

## Comment fonctionne le suivi de progression

`lib.rs` lance FFmpeg en sidecar et lit sa sortie ligne par ligne. Il extrait d'abord la
`Duration:` totale, puis chaque `time=` au fil de l'encodage pour calculer un pourcentage,
émis vers le front via l'événement `convert-progress`. À la fin, `convert-done` signale le
succès ou l'échec. Le front met à jour les barres de progression en temps réel.
