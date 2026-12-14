# Twitch Overlay (`twitch-tools`)

Overlay Twitch modulable en Electron, toujours au premier plan par-dessus les jeux : affichage du chat en lecture seule (sans OAuth) et lecteur de vidéos envoyées depuis le chat (YouTube, TikTok, Instagram, X).

## Fonctionnalités

- **Chat Twitch anonyme** : lecture en temps réel via IRC sans mot de passe ni token OAuth, badges, emotes tierces, filtrage des bots et des commandes.
- **Lecteur vidéo du chat** : détection automatique de liens (ou via commande `!video`), file d'attente, limites par utilisateur, cooldown, contrôle du volume et téléchargement local temporaire via `yt-dlp` (installé automatiquement dans `userData`).
- **Images IA (Subs & Subgifts)** : lorsqu'un viewer s'abonne ou offre un sub, il reçoit un crédit pour générer une image via `!img <prompt>` (Pollinations, OpenAI, Google Gemini/Imagen ou endpoint personnalisé) affichée 25 secondes sur l'overlay avec barre de compte à rebours et modération.
- **Spotify (Mini-Player + File d'attente chat)** : affiche en direct la musique Spotify en cours (pochette, titre, artiste, barre de progression, pseudo du viewer) et permet au chat d'ajouter des chansons à la file via `!sr <titre ou lien Spotify>` (OAuth PKCE, compte Spotify Premium requis).
- **Overlay modulable** : déplacement et redimensionnement visuel des modules en mode édition, positions sauvegardées en fractions d'écran (adaptatif au DPI / multi-écrans), masquage possible de la capture (OBS/Discord).
- **Icône dans la zone de notification (Tray)** et fenêtre de réglages dédiée.

## Prérequis

- [Node.js](https://nodejs.org/) (v18+ recommandé)
- Windows (ciblé pour `yt-dlp.exe` et la gestion overlay par-dessus les jeux)

## Installation et lancement

```bash
npm install
npm start
```

## Générer l'exécutable Windows (`.exe`)

```bash
npm run build
```

Génère un exécutable portable autonome dans `dist/Twitch Overlay.exe` (lancement en un clic, sans installation) ainsi que la version décompressée dans `dist/win-unpacked/Twitch Overlay.exe`.

- `npm run build:dir` : build rapide non compressé dans `dist/win-unpacked/`
- `npm run icon` : régénère `assets/icon.ico` depuis `scripts/generate-icon.js`
- `npm test` : lance les tests unitaires Node

## Raccourcis clavier par défaut

| Action | Raccourci |
| --- | --- |
| Passer la musique Spotify | `Ctrl + Shift + F7` |
| Passer l'image IA en cours | `Ctrl + Shift + F8` |
| Activer / quitter le mode édition | `Ctrl + Shift + F9` |
| Afficher / masquer l'overlay | `Ctrl + Shift + F10` |
| Passer la vidéo en cours | `Ctrl + Shift + F11` |
| Pause / lecture vidéo | `Ctrl + Shift + F12` |

Tous les raccourcis et options sont personnalisables depuis la fenêtre **Réglages** (clic sur l'icône dans la barre des tâches).

## Architecture

```text
src/
├── main/
│   ├── main.js          # Cycle de vie Electron, fenêtres, tray, raccourcis globaux, IPC
│   ├── config.js        # Persistance de la configuration (userData/config.json)
│   ├── image-gen.js     # Génération d'images IA multi-fournisseurs (Pollinations, OpenAI, Gemini, Custom)
│   ├── media.js         # Gestion et mise à jour de yt-dlp + résolution des médias
│   ├── server.js        # Serveur HTTP local (127.0.0.1) pour le renderer et les médias
│   └── spotify.js       # OAuth PKCE Spotify, polling de lecture en cours, recherche & ajout à la file
├── preload/
│   └── preload.js       # Passerelle IPC sécurisée (contextBridge)
└── renderer/
    ├── overlay/         # Fenêtre overlay transparente, éditeur de layout et modules (chat, video, subImage, spotify)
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
