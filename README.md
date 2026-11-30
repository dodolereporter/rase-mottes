# Rase-Mottes

Jeu d'arcade web : pilote une fusée au ras d'une ville procédurale. **Frôle tout, ne touche rien.**

- **Solo infini** et **Défi du jour** (même ville pour tous, fantôme de ton meilleur essai), avec classement.
- **Écran partagé** : 2 à 4 joueurs sur le même écran, en **Course** ou en **Survie**.
- **En ligne** : jusqu'à 8 joueurs, **chacun sur son écran**, avec un code de salon ou un lien d'invitation.
- 7 quartiers, 17 séquences d'obstacles, 5 bonus, 5 fusées à débloquer.
- On pilote au clavier, à la manette, au doigt sur mobile, ou avec **son téléphone comme manette gyroscopique** (QR code).

Le détail de l'audit et de la refonte est dans [AUDIT.md](AUDIT.md), les choix de conception dans [DECISIONS.md](DECISIONS.md).

## Jouer en local

```bash
npm install
```

```bash
npm run dev
```

`npm run dev` lance le serveur (port 3000) et Vite en **HTTPS sur le réseau local** (port 5173), puis affiche l'URL à ouvrir sur le PC (`https://<ip-locale>:5173`). Accepte le certificat auto-signé sur le PC **et** sur le téléphone (le gyroscope exige HTTPS).

Si iOS refuse le certificat auto-signé, passe par un tunnel :

```bash
cloudflared tunnel --url https://localhost:5173 --no-tls-verify
```

```bash
PUBLIC_URL=https://xxxx.trycloudflare.com npm run dev
```

Le QR code pointera alors vers le tunnel.

## Commandes

| | Piloter | Boost | Aérofrein |
| --- | --- | --- | --- |
| Clavier (solo, en ligne) | ZQSD / WASD ou flèches | Espace | Maj |
| Écran partagé, clavier 1 | ZQSD / WASD | Espace | Maj gauche |
| Écran partagé, clavier 2 | flèches | Entrée | Retour arrière |
| Manette | stick gauche ou croix | A ou gâchette droite | B ou gâchette gauche |
| Téléphone en manette | incliner le téléphone | pouce gauche | pouce droit |
| Écran tactile | stick sous le pouce gauche | bouton BOOST | bouton FREIN |

`P` ou `Échap` : pause. `M` : muet. Les menus se pilotent à la souris, au clavier, à la manette, ou depuis le téléphone connecté.

- `/pad?sim=1&room=XXXX` : manette tactile (sans gyroscope), pratique pour tester ;
- `/?salon=XXXX` : lien d'invitation vers un salon en ligne ;
- `/?debug=1` : images par seconde, ping, paquets perdus, boîtes de collision.

## Modes multijoueur

- **Course** : premier sur la ligne d'arrivée (3, 6 ou 10 km). Après un crash on repart aussitôt, un peu en arrière et brièvement invulnérable. Trente secondes après le premier arrivé, la manche s'arrête.
- **Survie** : trois vies. Le dernier en vol, ou celui qui est allé le plus loin, gagne la manche.
- 1, 3 ou 5 manches ; points selon le rang (10, 7, 5, 4, 3, 2, 1, 1).

## Tests

```bash
npm test
```

Vitest : protocole, PRNG, équité de la ville sur 1000 graines, collisions, règles de manche, salons en ligne.

```bash
npm run build && npm run e2e
```

Playwright : solo piloté au téléphone, écran partagé à deux claviers (course et survie), partie en ligne à deux écrans.

## Déployer (Dokploy)

Service de type **Compose**, dépôt GitHub, branche `main`, chemin `./docker-compose.yml`. Chaque push sur `main` redéploie.

- Variables : `NODE_ENV=production`, `PORT=3000`, `PUBLIC_URL=https://rasemottes.cyber-dodo.fr`, `SCORE_SECRET=<openssl rand -hex 32>` (voir `.env.example`).
- Domaine : `rasemottes.cyber-dodo.fr`, service **`app`**, port **3000**, HTTPS Let's Encrypt.
- Le classement SQLite vit dans le volume nommé `rase-mottes-data` monté sur `/data` : il survit aux redéploiements.
- Le mode en ligne n'a besoin de rien de plus : il passe par le même WebSocket `/ws`. Les salons vivent en mémoire, donc un redéploiement interrompt les parties en cours.

## Architecture

1. `shared/` : protocole (paquets binaires), PRNG `mulberry32`, génération de ville, collisions, simulation et règles de manche. Du TypeScript pur, testé.
2. `server/` : un seul process Node (Fastify + `ws`) qui sert le build statique, le WebSocket `/ws`, l'API `/api` et `/healthz`.
3. `server/src/rooms.ts` : salons de manettes. Le serveur relaie les entrées des téléphones vers l'écran de jeu, sans rien simuler.
4. `server/src/races.ts` : salons en ligne. Le serveur tient la liste des joueurs et les réglages, tire la graine, donne le départ, relaie les positions et classe les manches.
5. `client/src/host/` : l'écran de jeu. `app.ts` (états et boucle), `screens.ts` (menus et HUD), `online.ts`, `net.ts` (téléphones), `profile.ts` (hangar, réglages), `localInput.ts` (clavier, manettes, tactile).
6. `client/src/host/game/` : le rendu Three.js. Ville en `InstancedMesh` recyclés, matériaux procéduraux en GLSL, post-traitement maison, qualité adaptative.
7. `client/src/pad/` : la manette du téléphone (gyroscope par gravité, ou tactile).
8. Chaque écran simule à 120 Hz à pas fixe et interpole le rendu. En ligne, chacun simule sa propre fusée ; les autres sont des silhouettes pilotées par le réseau.
9. La ville est générée par tronçons de 200 m à partir d'une graine. Un chemin navigable est tracé d'abord, puis les obstacles sont découpés pour toujours laisser un passage.
10. Tout est procédural : aucune image, aucun modèle, aucun son importé. Le son est synthétisé en WebAudio.
11. Les scores solo passent par un jeton de manche signé (HMAC), une vérification de cohérence distance/durée et une limite par IP.
