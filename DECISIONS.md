# Décisions

## Projet

- **Auteur des commits** : commits au nom du propriétaire du dépôt, sans mention de co-auteur (demande explicite).
- **Tout procédural** : aucune image, aucun modèle 3D, aucun son importé. Les icônes des bonus sont dessinées au canvas.
- **Docker** : `python3 make g++` sont installés dans les étapes de build, au cas où le binaire précompilé de `better-sqlite3` ne serait pas téléchargeable.

## Pilotage

- **Téléphone** : la direction et le tangage viennent de la gravité vue dans le repère de l'écran (méthode des jeux de course mobiles), relative à la position de calibrage. Ni alpha ni boussole, donc ni dérive ni saut ; ça marche que le téléphone soit tenu droit, à 45° ou à plat. Le « haut » de l'écran est déduit de la gravité au calibrage (`screen.orientation.angle` est faux sur certains iPhone).
- **Calibrage** : le gyroscope est recentré au début du décompte, puis au « GO ».
- **Le téléphone est aussi une télécommande** : l'écran de jeu lui envoie les boutons du moment (« Solo infini », « Rejouer », « Lancer la partie »…). Le téléphone ne connaît aucun écran : il affiche ce qu'on lui dit.
- **Un pilote, tous les périphériques** : en solo et en ligne, clavier, manettes, tactile et téléphones connectés s'additionnent. On passe de l'un à l'autre sans réglage.
- **Écran partagé** : chaque place est liée à un périphérique précis (téléphone, manette, ou une moitié de clavier). Plus besoin d'un téléphone par joueur.

## Règles

- **Équité** : le tube libre (largeur `minGap`, de 15 m à 6,5 m selon la difficulté) est centré sur un chemin dont la pente est bornée. Tous les obstacles, y compris l'enveloppe complète des obstacles mobiles, sont découpés hors de ce tube. Le test le vérifie point par point sur 1000 graines.
- **Solo : une vie, mais un bouclier au départ.** Le premier choc est pardonné, ce qui laisse le temps de comprendre le jeu sans casser le « un crash et c'est fini » des classements.
- **Multijoueur : on ne sort plus au premier crash.** C'était le défaut principal : les manches duraient quelques secondes.
  - *Course* : vies illimitées. Un crash coûte 1,3 s d'attente, 25 m de recul et la vitesse acquise. On repart invulnérable 2,6 s ; l'invulnérabilité ne s'éteint jamais au milieu d'un obstacle.
  - *Survie* : trois vies. La manche s'arrête dès que le dernier pilote en vol a dépassé tous les autres.
- **Fin de course** : 30 s après le premier arrivé, les autres sont classés à la distance. Sans ça, un joueur bloqué retiendrait tout le monde.
- **Bonus en multijoueur** : ni « ralenti » ni « score ×2 » (se ralentir soi-même en course serait une punition).
- **Éclats** : ils balisent le tracé sûr dans les séquences d'obstacles (toujours en début de partie, deux fois sur trois ensuite). Ils entretiennent le combo sans le faire monter, et servent de monnaie au hangar.
- **Rase-mottes** : voler à moins de 3,5 m du sol compte comme un frôlement toutes les 0,5 s (clin d'œil au nom du jeu).
- **Score** : distance (×2 en boost) + bonus. Frôlement : 50 × combo, anneau : 100 × combo, anneau parfait : 250 × combo, éclat : 20 × combo.
- **Ralenti (bonus)** : il ralentit le temps du monde (×0,6) ; il n’existe qu’en solo.
- **Fantôme** : stocké dans le `localStorage` de l'écran (c'est « mon » meilleur essai sur cette machine), à 20 Hz.
- **Hangar** : quatre fusées à débloquer par des objectifs simples (éclats cumulés, distance, combo). En multijoueur, la forme vient du choix du joueur, la couleur de sa place.

## Mode en ligne

- **Chacun simule sa fusée.** La ville est déterministe à partir de la graine : le serveur n'envoie que la graine et l'heure du départ. Aucune latence sur ses propres commandes ; les autres sont des silhouettes, sans collision entre joueurs.
- **Le serveur arbitre le salon, pas la physique** : joueurs, réglages, départ, résultats, points. Les positions sont déclarées par les clients (15 Hz) et relayées telles quelles. C'est un jeu entre amis : pas de classement en ligne, donc pas d'anti-triche lourd. Le serveur vérifie quand même que le temps annoncé colle à son horloge (±3 s) et qu'un « arrivé » est bien à la ligne.
- **Départ synchronisé** : le client estime l'heure du serveur à partir de l'aller-retour le plus court, puis décompte jusqu'à l'instant annoncé.
- **Temps de course = horloge murale** depuis le départ, pas le temps de simulation : une machine qui rame ne gagne pas de temps.
- **Coupures** : place gardée 20 s, reprise automatique avec un jeton. Si l'hôte part, le salon passe au joueur suivant.
- **Éliminé en survie** : la caméra suit le meilleur pilote encore en vol.
- **WebRTC** : non fait. Les positions passent par le WebSocket du serveur ; pour des silhouettes sans collision, quelques dizaines de millisecondes ne se voient pas.

## Direction artistique

- **« Ciné-arcade »** (remplace le pastel, trop délavé) : une heure du jour franche par quartier, ombres colorées, ciels à trois tons, rendu ACES.
- **Trois familles de couleurs qui ne se mélangent jamais** : le danger (orange vif, émissif, qui pulse), les bonus (or pour les anneaux, cyan pour les éclats, une couleur et une icône par bonus), le décor (tout le reste).
- **Obstacles** : graphite à arêtes d'énergie. Les murs s'arrêtent juste au-dessus du plafond de vol au lieu de monter à 78 m : on voit la suite.
- **Quartiers** : Centre-ville (heure dorée), La Fonderie (smog ambré), Canyon de verre (midi), Tunnel express (sombre, rampes lumineuses), Les Docks (aube, eau), Nuit électrique (néons, bitume mouillé), Canyon rouge (roche stratifiée, sable).
- **Lisibilité de la fusée** : contour sombre, ombre douce au sol pour juger la hauteur, réticule qui montre où elle sera dans ~0,45 s.
- **Écran partagé** : dans chaque vue, sa propre fusée est pleine, celles des autres sont des silhouettes translucides. Départ en grille, chacun sa file.
- **Caméra** : posée sur l'axe de la rue, elle suit la fusée de façon amortie (~60 %). L'horizon s'incline légèrement en virage.
- **Vitesse** : flou radial sur les bords seulement, lignes de vitesse, champ de vision qui s'ouvre. Le réglage « confort visuel » les réduit, avec les secousses et les flashs.
- **Interface** : verre sombre, lisible aussi bien sur le quartier de nuit que sur le canyon en plein soleil. Un seul accent (corail), l'or pour les rangs.
- **Couleurs des joueurs** : corail, azur, soleil, menthe, violet, rose, lagon, ivoire.

## Level design

- Les obstacles viennent par séquences thématiques séparées par des respirations (anneaux, vagues d'éclats, bonus). Le tracé ondule exprès pour rendre le slalom lisible, et l'écart entre éléments est calé sur le temps (~0,85 s → 0,5 s).
- Séquences : portes, fentes, dessus/dessous, colonnes, barres tournantes, mur de blocs, lasers, trains, portes coulissantes, conteneurs, drones, slalom, tranchée, champ de cubes, grues, portiques, presses.
- Tout est fait de boîtes alignées : collision exacte = rendu exact. Seules les barres tournantes sont testées dans leur repère local.
- **Ville** : pâtés de maisons alignés des deux côtés, rues transversales, hauteurs cohérentes par îlot. Des passerelles entre tours, au-dessus du plafond de vol, servent de repères de vitesse.
