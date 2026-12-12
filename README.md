# Candle Workbench

Atelier pour apprendre à trader : on rejoue les cours bougie après bougie, sans voir le futur,
et on passe des ordres simulés (achat/vente, stop, objectif) avec suivi du P&L.

## Architecture

```
server/                  Service C# (.NET 10)
  Candle.Core/           Domaine : bougies, moteur de replay, simulateur d'ordres (sans dépendance web)
  Candle.Core.Tests/     Tests xUnit du simulateur et du replay
  Candle.Engine/         Données Binance / Yahoo, sessions de replay et contrat JSON, communs aux deux hôtes
  Candle.Api/            API HTTP sur http://localhost:5120, utilisée par l'application Electron
  Candle.Wasm/           Le même moteur compilé en WebAssembly, appelé depuis la page (version navigateur)
workbench/               Application Theia
  candle-workbench/      Extension Theia : widget « Replay » avec lightweight-charts
  electron-app/          Application Electron qui assemble Theia + l'extension
  browser-only-app/      Version navigateur, sans serveur, publiée sur GitHub Pages
```

Dans l'application Electron, le serveur détient la série complète et n'expose que les bougies déjà
révélées : le front ne peut pas « tricher » en regardant la suite. Dans la version navigateur, toute la
série est en mémoire dans la page.

## Règles de simulation

- Le replay avance **jour par jour**, quelle que soit l'unité affichée : une semaine ou un mois se construit avec
  les jours révélés.
- Un ordre au marché est exécuté à l'**ouverture du jour suivant**, de même pour une clôture manuelle.
- Stop et objectif sont testés sur le plus haut / plus bas de chaque jour. Si la bougie ouvre au-delà
  du niveau (gap), l'exécution se fait au prix d'ouverture.
- Si un même jour touche le stop **et** l'objectif, le stop l'emporte (hypothèse pessimiste).
- Une seule position à la fois. Les frais (0,1 % par défaut) s'appliquent à l'entrée et à la sortie.
- En fin de données, la position est clôturée au dernier cours.

## Lancer

Prérequis : .NET SDK 10, Node 22+, Build Tools Visual Studio (modules natifs d'Electron).

```sh
cd workbench
npm install      # premier lancement
npm run build
npm start
```

L'application démarre elle-même le service C# (`dotnet run`, port 5120) et l'arrête en se fermant ;
sa sortie apparaît dans la console préfixée par `[candle-server]`. Si un service écoute déjà sur ce
port (lancé depuis Rider par exemple), il est réutilisé. Pour pointer vers un autre projet :
variable d'environnement `CANDLE_SERVER_PROJECT`.

Pendant le développement de l'extension : `npm run watch` dans `workbench/`, puis relancer le build de
`electron-app` (`npm run build -w electron-app`) et l'application.

Tests : `dotnet test`

### Version navigateur

https://tongbong.github.io/Candle/ : le moteur (`Candle.Wasm`) tourne en WebAssembly dans la page, sans
serveur. Chaque push sur `main` la reconstruit et la publie (`.github/workflows/pages.yml`).

```sh
cd workbench
npm run build:browser   # extension + application, puis le moteur copié dans lib/frontend/_framework
```

Servir ensuite `browser-only-app/lib/frontend` avec n'importe quel serveur statique. Binance répond
directement à la page ; Yahoo n'envoie pas d'en-têtes CORS et passe par un relais, dont l'adresse est
`MARKET_DATA_URLS.yahoo` dans `candle-workbench/src/browser-only/wasm-candle-api.ts`. Sans ce relais,
seule la source Binance fonctionne.

Le relais est un worker Cloudflare (`worker/`), déployé sur https://candle.francois-tanguy.workers.dev/.
Il ne relaie que la recherche et l'historique de Yahoo, ajoute les en-têtes CORS pour les origines de
`ALLOWED_ORIGINS` et pour `http://localhost` ou `http://127.0.0.1` sur n'importe quel port (tests en local), et garde les réponses une heure en cache. Pour le redéployer :

```sh
cd worker
npx wrangler deploy
```

## Utilisation

1. Choisir la source (Yahoo par défaut, pour actions / indices / forex ; Binance pour la crypto), puis le
   symbole : taper le nom de l'entreprise ou de l'actif (« LVMH », « CAC 40 », « Bitcoin ») et choisir
   dans la liste (↑ ↓ Entrée). Choisir l'unité (jour, semaine ou mois, semaine par défaut) et la date de départ ; tout l'historique avant cette date est affiché.
   Le bouton **?** tire une date au hasard pour ne pas savoir ce qui va arriver.
2. **Charger** : l'historique s'affiche jusqu'à la date de départ.
3. Avancer avec **→** (Maj + → : 10 bougies), **Espace** pour lecture/pause, ou les boutons sous le graphique.
4. Saisir stop et objectif, puis **Taille** calcule la quantité qui risque le pourcentage choisi du capital.
   Le panneau affiche le risque, le gain potentiel et le ratio R/R avant de cliquer **Acheter** ou **Vendre**.
5. Le journal liste les trades avec les statistiques (taux de réussite, gain/perte moyens, profit factor).

### Changer d'unité en cours de replay

Les boutons **Jour | Semaine | Mois** sous le graphique (ou la liste « Unité ») changent l'unité en un clic. Le
replay continue à la même date, avec le même compte, la même position et le même journal. La semaine ou le mois en
cours s'affiche tel qu'il est à ce jour : au mercredi, la bougie de la semaine va du lundi au mercredi. **→** termine
alors la bougie en cours, puis avance d'une bougie entière.

Chaque unité a son **template** : les panneaux, les indicateurs et les figures chartistes réglés avec ⚙ et
**+ Panneau…** sont enregistrés pour l'unité affichée, et réappliqués quand on y revient. Une unité jamais réglée
part du réglage commun des versions précédentes, ou du réglage par défaut. Les tracés restent communs à toutes les
unités.

### Indicateurs d'une unité supérieure

Dans ⚙, la liste **Unité** d'un indicateur ou des figures chartistes propose les unités plus longues que celle du
graphique : une MM 30 en mois ou les figures mensuelles sur un graphique en semaines, une MM en semaines sur un
graphique en jours. Chaque bougie prend la valeur de sa semaine ou de son mois, d'où une ligne en escalier. Le mois en
cours est calculé avec les seuls jours révélés : sa marche bouge avec le replay jusqu'à la fin du mois. Une moyenne
d'un indicateur est dans l'unité de cet indicateur (MM 9 d'un RSI mensuel). Les unités plus courtes ne sont pas
proposées : une valeur par jour n'a pas de sens sur une bougie de semaine.

Chaque graphique est un onglet : **Ctrl+T**, le **+** de la barre d'onglets ou *File > New > Nouveau graphique*
en ouvre un autre, avec son propre symbole, son replay et son compte. Les onglets se rouvrent au redémarrage
avec leurs réglages (symbole, unité, date…), à recharger. Les tracés d'un symbole sont partagés par ses onglets.

## Indicateurs

Comme sur ProRealTime, chaque panneau a sa légende en haut à gauche avec un bouton ⚙ :

- **graphique des cours** : ajouter MM, EMA, Bollinger, SAR, Supertrend, les cassures (voir plus bas), des lignes
  horizontales ou une MM / EMA du volume (tracée sur les barres de volume) ;
- **panneau d'indicateur** : régler l'indicateur, ajouter des lignes horizontales et des MM / EMA de ses lignes
  (ex. MM 9 du RSI, EMA du MACD), ou supprimer le panneau.

L'œil devant chaque indicateur de la légende (et devant « Figures ») le masque d'un clic, puis le réaffiche ; il
reste calculé, et masqué dans le template de l'unité jusqu'au clic suivant.

Chaque ligne se règle en couleur, épaisseur et style (plein, tirets, pointillés…). **+ Panneau…** dans la barre
du haut ajoute un RSI, un MACD ou une force relative. La configuration est sauvegardée pour l'unité affichée (voir
« Changer d'unité en cours de replay ») et retrouvée au lancement suivant.

La légende de chaque panneau affiche les valeurs de la bougie sous la souris, et celles de la dernière bougie
sinon. Une infobulle suit le curseur avec la date, l'ouverture, le plus haut, le plus bas, la clôture, la
variation, le volume et les indicateurs du panneau survolé. Les dates sont affichées sans heure, et en mois et
année pour l'unité mensuelle (« janvier 2020 »).

| Indicateur | Affichage | Paramètres par défaut |
|---|---|---|
| MM (moyenne mobile simple) | sur le cours | 30 |
| EMA (moyenne exponentielle) | sur le cours | 20 |
| Bollinger | sur le cours | 20, 2 écarts-types |
| SAR parabolique | sur le cours (points) | pas 0,02, max 0,2 |
| Supertrend | sur le cours (vert en tendance haussière, rouge en baissière) | 10, ×3 |
| RSI | panneau, niveaux 30 / 70 | 14 |
| MACD | panneau (MACD, signal, histogramme) | 12, 26, 9 |
| Force relative (Mansfield) | panneau, niveau 0 | moyenne 52 |
| Cassures (Weinstein) | sur le cours (marques sous les bougies, au premier plan) | résistance 26 affichée, MM30 masquée, SOS affichés |

Les calculs sont faits par le serveur (bibliothèque Skender.Stock.Indicators) **uniquement sur les bougies
déjà révélées** : aucun indicateur ne peut utiliser le futur (vérifié par les tests).

La **force relative** (méthode de Mansfield) mesure l'écart, en %, entre le rapport cours / indice et sa
moyenne mobile (52 bougies par défaut). Elle oscille autour de 0 : au-dessus, l'actif fait mieux que son marché.
L'indice est choisi automatiquement selon la place de cotation (`.PA` → CAC 40, `.DE` → DAX, `.L` → FTSE 100…,
S&P 500 sinon ; BTCUSDT pour la crypto), ou choisi dans les paramètres du panneau (« Comparer à »), éventuellement chez une autre source.

Un indicateur a besoin d'historique avant d'être complet. Par défaut, « Historique » est vide et tout
l'historique disponible avant la date de départ est chargé ; si vous le limitez, gardez-le au moins égal à la
plus longue période utilisée (le panneau le signale).

Les données téléchargées sont mises en cache dans `%LOCALAPPDATA%\candle\cache`.
Les unités disponibles sont le jour, la semaine et le mois.

Les cours Yahoo sont ajustés des divisions d'actions et des dividendes, comme sur ProRealTime (à quelques
dixièmes de % près) : Apple cotait ~109 $ début 2015, soit ~27 $ après la division par 4 de 2020, un peu moins
une fois les dividendes déduits. Les volumes ne sont pas ajustés. Les semaines vont du lundi au vendredi et
portent la date de leur premier jour, de même que les mois (calendaires) ; l'historique s'arrête au dernier jour avant le
départ, la semaine ou le mois du départ s'affichant jusqu'à ce jour.

## Cassures

« Ajouter… > Cassures » dans le ⚙ du graphique des cours reprend le script ProRealTime `cassures` (mêmes règles que
l'onglet Cassures de `rs_secteurs.py`), conçu pour l'unité semaine : sur un autre graphique, les durées comptent en
bougies de cette unité. Une cassure est une clôture au-dessus de la MM30, ou de la plus haute clôture des 26 (R26) ou
104 (R104) bougies précédentes, alors que la clôture précédente était en dessous. Sous la bougie, à distance de la mèche :

- flèche bleue « R26 3,4× » : cassure validée par un pic de volume (volume / moyenne des 10 bougies précédentes, au
  moins égal au seuil de l'action : moyenne + 1,2 écart-type de ce rapport sur 104 bougies, plafonné à 2) ;
- flèche violette « soutenu 1,5× » : validée par un volume soutenu (2 bougies plus tard, volume moyen des 3 bougies
  ≥ 1,3 × la moyenne d'avant, et cours toujours au-dessus du niveau cassé). Elle apparaît 2 bougies après coup, avec
  « achat (soutenu) » sous la bougie qui confirme ;
- flèche orange « pic tardif 2,3× » : cassure de résistance sans volume, restée au-dessus du niveau cassé, puis
  validée par un pic de volume dans les 6 bougies suivantes ; « en attente 3/6 » au-dessus de la dernière bougie tant
  qu'elle attend ;
- flèche verte « SOS avant 11 sem. » : cassure de résistance sans pic, précédée d'un signe de force de Wyckoff dans
  les 26 bougies d'avant. Comme dans ProRealTime, le Mansfield > +5 n'est pas vérifié : regardez le panneau de force
  relative ;
- point gris « 1,2× » : cassure sans volume suffisant.

« SOS » au-dessus d'une bougie marque un signe de force (hausse ≥ 2 écarts-types des variations sur 52 bougies et
≥ 4 %, volume ≥ seuil de pic, clôture dans le haut (60 %) de la fourchette des 26 bougies, pente de la MM30 sur 8
bougies ≤ +3 % et cours au-dessus). Les cases du ⚙ affichent la résistance 26 (pointillés), la MM30 et les SOS.
Chaque marque ne dépend que des bougies révélées jusqu'à elle.

## Figures chartistes

Dans le ⚙ du graphique des cours, « Ajouter… > Figures chartistes » recherche les figures du script ProRealTime
`figures_chartisme` : une oblique descendante qui relie au moins 3 sommets, et son support s'il touche au moins
3 creux. La forme vient des pentes des deux droites : rectangle, triangle ascendant, descendant ou symétrique,
canal descendant, biseau descendant, élargissement, ou oblique seule.

Sur le graphique :

- l'oblique des sommets et le support, avec leurs points de contact et la zone entre eux ;
- une figure **en formation** (pas encore cassée) a son oblique prolongée en pointillés jusqu'au bord droit :
  c'est là que le cours la casserait ;
- la cassure (▲ vert, première clôture au-dessus de l'oblique), puis l'oblique prolongée en tirets, sur laquelle
  sont guettés les pullbacks (cercles jaunes, retour vers l'oblique après s'en être éloigné) et l'échec (✕ rouge,
  clôture repassée sous l'oblique).

« Tout l'historique » montre toutes les figures ; décoché, seulement la meilleure en formation ou cassée
récemment. Les réglages sont ceux calibrés pour l'unité (jour, semaine ou mois). Le moteur cherche les figures à chaque
bougie, **sur les seules bougies révélées** : une figure peut apparaître après coup, quand un nouveau sommet
confirme l'oblique, mais jamais grâce au futur. La légende du graphique indique le nombre de figures trouvées.

## Tracés

La croix de la souris se colle toujours au plus proche de l'ouverture, du plus haut, du plus bas ou de la clôture de
la bougie survolée (à la valeur de l'indicateur dans les autres panneaux).

Les outils sous le graphique marchent dans tous les panneaux et restent actifs jusqu'à un clic droit ou Échap :

- « Horizontale » : support ou résistance au niveau cliqué ;
- « Verticale » : repère sur une bougie, avec sa date sur l'axe ;
- « Oblique » : ligne de tendance entre deux clics (ou un glisser), prolongée vers la droite pour voir le cours la
  croiser pendant le replay ;
- « Rectangle » : zone entre deux coins opposés ;
- « Règle » : écart en prix et en %, nombre de bougies et de jours entre deux points ; aussi avec Maj + glisser
  sans outil. La mesure reste affichée jusqu'au clic suivant.

Les pastilles de couleur s'appliquent au tracé sélectionné et aux suivants. Avec l'« Aimant », les points se
collent au plus proche de l'ouverture, du plus haut, du plus bas ou de la clôture de la bougie (à la valeur de
l'indicateur dans les autres panneaux). Sans outil, cliquer un tracé le sélectionne, le glisser le déplace (ou
déplace le point saisi) ; clic droit ou Suppr l'efface. Les tracés sont enregistrés par symbole, quelles que
soient l'unité et la date de départ.

## API

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/providers` | Sources et unités de temps disponibles |
| GET | `/api/providers/{name}/symbols?q=` | Recherche de symboles par nom ou ticker |
| POST | `/api/sessions` | Crée une session (`provider`, `symbol`, `interval`, `start`, `warmup` (facultatif : tout l'historique par défaut), `count`, `initialBalance`, `feeRate`, et facultatifs `indicators`, `patterns`) |
| POST | `/api/sessions/{id}/step?count=n` | Révèle les jours jusqu'à la fin de la n-ième bougie à venir. Renvoie les bougies modifiées (la bougie en cours si elle s'est prolongée, à la même date, puis les nouvelles), les exécutions, les nouvelles valeurs d'indicateurs, l'état du compte et le jour atteint (`currentTime`) |
| PUT | `/api/sessions/{id}/interval` | Affiche la session dans une autre unité au même jour (`interval`, `indicators`, `patterns`) et renvoie la session ; le compte et le replay continuent |
| PUT | `/api/sessions/{id}/indicators` | Remplace les indicateurs (`id`, `type`, `parameters`, `benchmark`, `benchmarkProvider`, `sourceId`, `sourceLine` pour une moyenne d'un autre indicateur placé avant, ou `sourceLine: "volume"` pour une moyenne du volume, `interval` pour calculer dans une autre unité) et renvoie leurs valeurs, à partir de la bougie `start` |
| PUT | `/api/sessions/{id}/patterns` | Affiche ou masque les figures chartistes (`enabled`, `allPatterns`, `interval` pour les chercher dans une autre unité) et renvoie celles des bougies révélées ; les réponses de session et de `step` les contiennent ensuite dans `patterns` (`null` si masquées) |
| POST | `/api/sessions/{id}/orders` | Ordre au marché (`side`, `quantity`, `stopLoss`, `takeProfit`) |
| PUT | `/api/sessions/{id}/stops` | Modifie stop / objectif |
| POST | `/api/sessions/{id}/close` | Clôture la position à l'ouverture suivante |
| DELETE | `/api/sessions/{id}/orders/pending` | Annule l'ordre en attente |
