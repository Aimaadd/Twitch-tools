# Twitch Overlay (`twitch-tools`)

Overlay Twitch modulable en Electron, toujours au premier plan par-dessus les jeux : affichage du chat en lecture seule (sans OAuth) et lecteur de vidéos envoyées depuis le chat (YouTube, TikTok, Instagram, X).

## Fonctionnalités

- **Chat Twitch anonyme** : lecture en temps réel via IRC sans mot de passe ni token OAuth, badges, emotes tierces, filtrage des bots et des commandes.
- **Lecteur vidéo du chat** : YouTube/Shorts, TikTok, Instagram Reels, X — déclenchable via chat libre, **Points de chaîne Twitch** (détection en 1 clic) ou **crédits Sub / Gift Sub**, avec gestion auto de `yt-dlp`.
- **Lecteur YouTube personnel** : permet de regarder ses propres vidéos YouTube (classiques, Shorts, Lives) directement sur l'overlay, sans limite de durée ni interférence du chat, avec barre de progression interactive (seek), `-10 s / +10 s`, volume/muet, vitesse (`0.5×`–`2×`), boucle, opacité réglable, file personnelle et historique récent.
- **Images IA (Subs, Gift Subs & Points de chaîne)** : génération d'image affichée **25 secondes** via `!img <prompt>` (crédits Sub / Gift Sub / don manuel `!imggive`) ou directement via **Points de chaîne** (Pollinations, OpenAI, Google Gemini/Imagen, Custom).
- **Spotify (Mini-Player + File d'attente)** : affiche en direct la musique Spotify en cours et permet d'ajouter des chansons via chat (`!sr`), **Points de chaîne** ou **crédits Sub / Gift Sub** (OAuth PKCE, compte Spotify Premium requis).
- **Overlay modulable** : déplacement et redimensionnement visuel des modules en mode édition, positions sauvegardées en fractions d'écran (adaptatif au DPI / multi-écrans), masquage possible de la capture (OBS/Discord).
- **Installeur Windows & mises à jour automatiques** : lanceur local `installer.bat` (mise à jour Git + compilation `.exe`), installeur Windows NSIS (`Twitch Overlay Setup.exe`) et auto-updater via GitHub Releases (`electron-updater`).

## Prérequis

- [Node.js](https://nodejs.org/) (v18+ recommandé)
- Windows (ciblé pour `yt-dlp.exe` et la gestion overlay par-dessus les jeux)

## Installation et lancement

```bash
npm install
npm start
```

## Installeur, mises à jour & génération des `.exe`

Double-cliquez sur **`installer.bat`** à la racine du projet pour ouvrir le menu guidé (mettre à jour depuis Git, installer les dépendances, lancer les tests, créer le `.exe` portable et l'installeur Windows `Setup`, ou créer un raccourci Bureau).

Commandes npm équivalentes :
- `npm run build` : génère le `.exe` portable autonome (`dist/Twitch Overlay.exe`)
- `npm run build:installer` : génère l'installeur Windows NSIS (`dist/Twitch Overlay Setup <version>.exe`)
- `npm run build:all` : génère les deux (`portable` + `nsis`)
- `npm run build:dir` : build rapide non compressé dans `dist/win-unpacked/`
- `npm run icon` : régénère `assets/icon.ico` depuis `scripts/generate-icon.js`
- `npm test` : lance les tests unitaires Node

## Raccourcis clavier par défaut

| Action | Raccourci |
| --- | --- |
| Lecture / pause Lecteur YouTube | `Ctrl + Shift + F6` |
| Passer la musique Spotify | `Ctrl + Shift + F7` |
| Passer l'image IA en cours | `Ctrl + Shift + F8` |
| Activer / quitter le mode édition | `Ctrl + Shift + F9` |
| Afficher / masquer l'overlay | `Ctrl + Shift + F10` |
| Passer la vidéo en cours | `Ctrl + Shift + F11` |
| Pause / lecture vidéo | `Ctrl + Shift + F12` |

Tous les raccourcis et options sont personnalisables depuis la fenêtre **Réglages**.

## Architecture

```text
src/
├── main/
│   ├── main.js          # Cycle de vie Electron, fenêtres, tray, raccourcis globaux, IPC
│   ├── config.js        # Persistance de la configuration (userData/config.json)
│   ├── image-gen.js     # Génération d'images IA multi-fournisseurs (Pollinations, OpenAI, Gemini, Custom)
│   ├── media.js         # Gestion et mise à jour de yt-dlp + résolution des médias
│   ├── server.js        # Serveur HTTP local (127.0.0.1) pour le renderer et les médias
│   ├── spotify.js       # OAuth PKCE Spotify, polling de lecture en cours, recherche & ajout à la file
│   └── updater.js       # Mises à jour automatiques via GitHub Releases (electron-updater)
├── preload/
│   └── preload.js       # Passerelle IPC sécurisée (contextBridge)
└── renderer/
    ├── overlay/         # Fenêtre overlay transparente, éditeur de layout et modules (chat, video, youtube, subImage, spotify)
    └── settings/        # Fenêtre de configuration
```

### Ajouter un nouveau module

1. Créer `src/renderer/overlay/modules/<nom>.js` exportant `{ id, label, create(root, ctx) }`.
2. L'enregistrer dans `REGISTRY` dans `src/renderer/overlay/overlay.js`.
3. Ajouter sa configuration par défaut (`enabled` + `rect`) dans `src/main/config.js`.

## Développement & Git

- Branche principale stable : `main`
- Développer les nouvelles fonctionnalités / correctifs dans des branches dédiées (`feat/<nom>`, `fix/<nom>`)
- Suivre la convention [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `refactor:`, `chore:`, `docs:`)

## Licence

Ce projet est distribué sous licence MIT — voir le fichier [LICENSE](LICENSE) pour plus de détails.
