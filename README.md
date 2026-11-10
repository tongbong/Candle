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
# 1. Le service (à laisser tourner)
dotnet run --project server/Candle.Api

# 2. L'application (premier lancement : npm install puis build)
cd workbench
npm install
npm run build
npm start
```

Pendant le développement de l'extension : `npm run watch` dans `workbench/`, puis relancer le build de
`electron-app` (`npm run build -w electron-app`) et l'application.

Tests : `dotnet test`

## Utilisation

1. Choisir la source (Binance pour la crypto, Yahoo pour actions / indices / forex : `AAPL`, `^FCHI`, `EURUSD=X`),
   l'unité de temps et la date de départ. Le bouton **?** tire une date au hasard pour ne pas savoir ce qui va arriver.
2. **Charger** : l'historique s'affiche jusqu'à la date de départ.
3. Avancer avec **→** (Maj + → : 10 bougies), **Espace** pour lecture/pause, ou les boutons sous le graphique.
4. Saisir stop et objectif, puis **Taille** calcule la quantité qui risque le pourcentage choisi du capital.
   Le panneau affiche le risque, le gain potentiel et le ratio R/R avant de cliquer **Acheter** ou **Vendre**.
5. Le journal liste les trades avec les statistiques (taux de réussite, gain/perte moyens, profit factor).

Les données téléchargées sont mises en cache dans `%LOCALAPPDATA%\candle\cache`.
Yahoo limite l'historique intraday (1m : ~30 jours, 5m à 30m : 60 jours, 1h : 730 jours).

## API

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/providers` | Sources et unités de temps disponibles |
| POST | `/api/sessions` | Crée une session (`provider`, `symbol`, `interval`, `start`, `warmup`, `count`, `initialBalance`, `feeRate`) |
| POST | `/api/sessions/{id}/step?count=n` | Révèle n bougies, renvoie les exécutions et l'état du compte |
| POST | `/api/sessions/{id}/orders` | Ordre au marché (`side`, `quantity`, `stopLoss`, `takeProfit`) |
| PUT | `/api/sessions/{id}/stops` | Modifie stop / objectif |
| POST | `/api/sessions/{id}/close` | Clôture la position à l'ouverture suivante |
| DELETE | `/api/sessions/{id}/orders/pending` | Annule l'ordre en attente |
