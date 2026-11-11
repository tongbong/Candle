# Candle Workbench

Atelier pour apprendre à trader : on rejoue les cours bougie après bougie, sans voir le futur,
et on passe des ordres simulés (achat/vente, stop, objectif) avec suivi du P&L.

## Architecture

```
server/                  Service C# (.NET 10)
  Candle.Core/           Domaine : bougies, moteur de replay, simulateur d'ordres (sans dépendance web)
  Candle.Core.Tests/     Tests xUnit du simulateur et du replay
  Candle.Api/            API HTTP sur http://localhost:5120 : données Binance / Yahoo, sessions de replay
workbench/               Application Theia (Electron)
  candle-workbench/      Extension Theia : widget « Replay » avec lightweight-charts
  electron-app/          Application Electron qui assemble Theia + l'extension
```

Le serveur détient la série complète et n'expose que les bougies déjà révélées : le front ne peut pas
« tricher » en regardant la suite.

## Règles de simulation

- Un ordre au marché est exécuté à l'**ouverture de la bougie suivante**, de même pour une clôture manuelle.
- Stop et objectif sont testés sur le plus haut / plus bas de chaque bougie. Si la bougie ouvre au-delà
  du niveau (gap), l'exécution se fait au prix d'ouverture.
- Si une même bougie touche le stop **et** l'objectif, le stop l'emporte (hypothèse pessimiste).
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

## Utilisation

1. Choisir la source (Yahoo par défaut, pour actions / indices / forex ; Binance pour la crypto), puis le
   symbole : taper le nom de l'entreprise ou de l'actif (« LVMH », « CAC 40 », « Bitcoin ») et choisir
   dans la liste (↑ ↓ Entrée). Choisir l'unité (jour ou semaine, semaine par défaut) et la date de départ ; tout l'historique avant cette date est affiché.
   Le bouton **?** tire une date au hasard pour ne pas savoir ce qui va arriver.
2. **Charger** : l'historique s'affiche jusqu'à la date de départ.
3. Avancer avec **→** (Maj + → : 10 bougies), **Espace** pour lecture/pause, ou les boutons sous le graphique.
4. Saisir stop et objectif, puis **Taille** calcule la quantité qui risque le pourcentage choisi du capital.
   Le panneau affiche le risque, le gain potentiel et le ratio R/R avant de cliquer **Acheter** ou **Vendre**.
5. Le journal liste les trades avec les statistiques (taux de réussite, gain/perte moyens, profit factor).

## Indicateurs

Comme sur ProRealTime, chaque panneau a sa légende en haut à gauche avec un bouton ⚙ :

- **graphique des cours** : ajouter MM, EMA, Bollinger, SAR, Supertrend, des lignes horizontales ou une MM / EMA
  du volume (tracée sur les barres de volume) ;
- **panneau d'indicateur** : régler l'indicateur, ajouter des lignes horizontales et des MM / EMA de ses lignes
  (ex. MM 9 du RSI, EMA du MACD), ou supprimer le panneau.

Chaque ligne se règle en couleur, épaisseur et style (plein, tirets, pointillés…). **+ Panneau…** dans la barre
du haut ajoute un RSI, un MACD ou une force relative. La configuration est sauvegardée et retrouvée au lancement
suivant.

La légende de chaque panneau affiche les valeurs de la bougie sous la souris, et celles de la dernière bougie
sinon. Une infobulle suit le curseur avec la date, l'ouverture, le plus haut, le plus bas, la clôture, la
variation, le volume et les indicateurs du panneau survolé. En journalier et en hebdo, les dates sont affichées
sans heure.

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
Les unités disponibles sont le jour et la semaine.

Les cours Yahoo sont ajustés des divisions d'actions : Apple cotait ~109 $ début 2015, soit ~27 $ après la
division par 4 de 2020.

## Tracés

Sous le graphique, « Horizontale » trace un support ou une résistance au niveau cliqué, et « Oblique » une
ligne de tendance entre deux clics (ou un glisser), prolongée vers la droite pour voir le cours la croiser
pendant le replay. Les deux marchent dans tous les panneaux. Cliquer une ligne la sélectionne, la glisser la
déplace (ou déplace l'extrémité saisie) ; clic droit ou Suppr l'efface, Échap annule l'outil.
Les tracés sont enregistrés par symbole, quelles que soient l'unité et la date de départ.

« Règle » mesure un mouvement : glissez entre deux points (ou Maj + glisser à tout moment) pour voir l'écart
en prix et en %, le nombre de bougies et de jours. La mesure reste affichée jusqu'au clic suivant ou Échap.

## API

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/providers` | Sources et unités de temps disponibles |
| GET | `/api/providers/{name}/symbols?q=` | Recherche de symboles par nom ou ticker |
| POST | `/api/sessions` | Crée une session (`provider`, `symbol`, `interval`, `start`, `warmup` (facultatif : tout l'historique par défaut), `count`, `initialBalance`, `feeRate`) |
| POST | `/api/sessions/{id}/step?count=n` | Révèle n bougies, renvoie les exécutions, les nouvelles valeurs d'indicateurs et l'état du compte |
| PUT | `/api/sessions/{id}/indicators` | Remplace les indicateurs (`id`, `type`, `parameters`, `benchmark`, `benchmarkProvider`, `sourceId`, `sourceLine` pour une moyenne d'un autre indicateur placé avant, ou `sourceLine: "volume"` pour une moyenne du volume) et renvoie leurs valeurs |
| POST | `/api/sessions/{id}/orders` | Ordre au marché (`side`, `quantity`, `stopLoss`, `takeProfit`) |
| PUT | `/api/sessions/{id}/stops` | Modifie stop / objectif |
| POST | `/api/sessions/{id}/close` | Clôture la position à l'ouverture suivante |
| DELETE | `/api/sessions/{id}/orders/pending` | Annule l'ordre en attente |
