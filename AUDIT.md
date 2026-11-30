# Audit et refonte

Audit complet du jeu (code, rendu, gameplay, réseau), puis refonte. Chaque constat est suivi de ce qui a été fait.

## 1. Graphismes

| Constat | Correction |
| --- | --- |
| Image délavée : brume claire et dense, tout dans les mêmes tons pastel, aucune profondeur. | Nouvelle direction « ciné-arcade » : une heure du jour franche par quartier, ombres colorées, ciels à trois tons, rendu ACES, brume teintée et moins dense. |
| **La fusée était noire.** Le profil du fuselage était tracé à l'envers : normales vers l'intérieur, donc la coque « contour » recouvrait tout. | Profils retracés dans le bon sens. Cinq fusées modélisées (Fusée, Dard, Comète, Raie, Frelon), flammes animées, traînées lumineuses par réacteur. |
| Les murs d'obstacles montaient à 78 m et bouchaient tout l'écran. | Ils s'arrêtent juste au-dessus du plafond de vol : on voit la suite du parcours et le ciel. |
| Obstacles = aplats sombres à liseré fin, peu lisibles sur fond clair. | Graphite + arêtes d'énergie émissives qui pulsent. L'orange vif est réservé au danger ; l'or et le cyan aux bonus. |
| Toutes les façades se ressemblaient, la nuit n'existait pas. | Quatre familles de façades, fenêtres allumées selon l'heure, vitrines, enseignes en drapeau, passerelles entre tours, toits-jardins, cheminées, arbres et cactus. |
| 5 quartiers, dont un « Centre-ville néon » qui n'avait plus rien de néon. | 7 quartiers : Centre-ville (heure dorée), La Fonderie, Canyon de verre, Tunnel express (sombre, rampes lumineuses), Les Docks, **Nuit électrique** et **Canyon rouge** (parois de roche stratifiée, sable). |
| Peu de sensation de vitesse. | Flou radial sur les bords, lignes de vitesse, horizon qui s'incline en virage, champ de vision qui s'ouvre au boost. Un réglage « confort visuel » les réduit. |

## 2. Gameplay et contenu

| Constat | Correction |
| --- | --- |
| On mourait en quelques secondes, sans repère pour apprendre. | Bouclier de départ en solo. Des **éclats** balisent la trajectoire sûre dans chaque séquence d'obstacles. |
| Des gabarits d'obstacles (grue, portique, champ de cubes) étaient codés mais jamais utilisés. | 17 séquences contre 11 : slalom de demi-murs, tranchée, champ de cubes, grues à charge mobile, portiques, presses. L'équité reste vérifiée sur 1000 graines. |
| Trois bonus, posés au hasard. | Cinq bonus (bouclier, ralenti, aimant, turbo, score ×2) avec une icône chacun, vagues d'éclats et rangées d'anneaux dans les respirations. |
| Aucune progression. | Hangar : les éclats et les exploits débloquent quatre fusées. Statistiques du pilote conservées. |
| Menus pilotables seulement au téléphone ou par raccourcis. | Vrai menu : souris, clavier, manette. Le téléphone devient une télécommande de l'écran affiché. |
| Aucun réglage. | Volumes, qualité graphique, confort visuel, pseudo. |

## 3. Multijoueur

| Constat | Correction |
| --- | --- |
| **Un crash = éliminé.** Les manches duraient quelques secondes. | Deux modes. **Course** : réapparitions illimitées, on perd du temps, pas la partie. **Survie** : trois vies. Points par manche, 1, 3 ou 5 manches. |
| En écran partagé, toutes les fusées étaient identiques dans toutes les vues : impossible de savoir laquelle était la sienne. | Dans chaque vue, sa fusée est pleine, celles des autres sont des silhouettes translucides. Cadre de vue à la couleur du joueur. |
| Il fallait un téléphone par joueur. | Chaque place accepte un téléphone, une manette ou une moitié de clavier. |
| **Aucun jeu à distance.** | **Mode en ligne** : salon à code de 4 lettres ou lien d'invitation, jusqu'à 8 joueurs, chacun sur son écran. |

### Comment fonctionne le mode en ligne

- Chaque joueur simule sa propre fusée chez lui : aucune latence sur ses commandes.
- Le serveur tient le salon, tire la graine de la ville et donne un départ synchronisé (horloge calée sur l'aller-retour réseau le plus court).
- Chacun envoie sa position 15 fois par seconde ; le serveur la relaie ; les autres apparaissent en silhouettes avec leur pseudo.
- Le serveur classe la manche (arrivés par temps, puis les autres par distance) et attribue les points. 30 s après le premier arrivé, la manche se termine.
- Une coupure réseau ? La place est gardée 20 s et le client la reprend tout seul.
- Limite assumée : les positions sont déclarées par les clients. C'est fait pour jouer entre amis, pas pour un classement officiel. Le serveur ne vérifie que la cohérence du temps et de la distance d'arrivée.

## 4. Technique

| Constat | Correction |
| --- | --- |
| `main.ts` : 900 lignes mêlant états, réseau, HUD et HTML. | Découpage : `app.ts` (états et boucle), `screens.ts` (écrans), `online.ts`, `profile.ts`, `localInput.ts`. |
| Le serveur stockait un champ `hello` jamais lu. | Supprimé. |
| Une capture d'écran obsolète de 640 Ko traînait à la racine. | Supprimée. |
| Tests : 26 unitaires, 2 de bout en bout. | 41 unitaires (règles de manche, bonus, salons en ligne, protocole), 6 de bout en bout (solo au téléphone, écran partagé en course et en survie, partie en ligne à deux écrans). |

## 5. Ce qui n'a pas pu être vérifié ici

- **Fluidité sur une vraie carte graphique.** L'environnement de développement n'a pas de GPU. Mesuré en rendu logiciel, la nouvelle version coûte à peu près autant que l'ancienne (2,0 contre 2,3 images/s dans les mêmes conditions). La qualité adaptative est conservée.
- **Le gyroscope et le tactile sur un vrai téléphone.** Le code de pilotage par gravité n'a pas changé ; les commandes tactiles pour jouer directement sur mobile sont nouvelles et n'ont été testées qu'en émulation.
- **Le son.** Les nouveaux effets sont synthétisés comme les anciens, mais personne ne les a écoutés.
