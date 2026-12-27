# PokeRogue iOS

[PokeRogue](https://github.com/pagefaultgames/pokerogue) als App für iPhone und iPad, offline spielbar. Neue Spielversionen
lädt die App beim Öffnen selbst nach. Schwester-Projekt von
[pokerogue-desktop](https://github.com/Bernouillle/pokerogue-desktop). Inoffizielles, nicht kommerzielles Fanprojekt.

## Web-App (ohne Hilfsmittel, empfohlen)

1. Auf dem iPhone in Safari **https://bernouillle.github.io/pokerogue-ios/** öffnen.
2. *Teilen > Zum Home-Bildschirm > Hinzufügen*, dann PokeRogue vom Home-Bildschirm starten.

Sie läuft im Vollbild, ist bei jedem Öffnen aktuell und enthält den Autopiloten (Schalter **Auto** oben, bleibt über Neustarts hinweg an). Beim ersten Start lädt
sie ein Paket von rund 7 MB, danach im Hintergrund rund 23 MB Kampfdaten. Was schon einmal geladen wurde, geht auch ohne Internet.
Spielstände liegen auf dem iPhone und lassen sich mit der Desktop-App austauschen (*••• > Spielstand …*).

Bleibt das Spiel hängen: *••• > Fehlerbericht teilen*, danach *••• > Neu laden*. Der Lauf geht mit „Weiter“ am Anfang der Welle weiter.

Einmalig nötig, damit GitHub die Seite ausliefert: Repo öffentlich stellen, dann *Settings > Pages > Source: GitHub Actions*.

## Native App installieren (Windows-PC, kostenlose Apple-ID)

Im App Store kann die App nicht stehen, deshalb wird sie über [AltStore](https://altstore.io) installiert. Voraussetzung: iOS 16.4.

1. AltServer für Windows nach der [Anleitung von AltStore](https://faq.altstore.io) einrichten und damit AltStore aufs iPhone bringen.
2. Auf dem iPhone den Entwicklermodus einschalten: *Einstellungen > Datenschutz & Sicherheit > Entwicklermodus*.
3. In AltStore unter *Sources* diese Quelle hinzufügen und PokeRogue installieren:
   `https://raw.githubusercontent.com/Bernouillle/pokerogue-ios/HEAD/apps.json`

Alternativ `PokeRogue.ipa` aus dem neuesten [Release](https://github.com/Bernouillle/pokerogue-ios/releases) laden und in AltStore
unter *My Apps > +* öffnen.

**Alle 7 Tage erneuern:** Mit einer kostenlosen Apple-ID läuft die Signatur nach 7 Tagen ab. AltStore erneuert sie, wenn das iPhone im
selben WLAN ist wie der PC mit laufendem AltServer. Der Spielstand bleibt dabei erhalten. Mit einem bezahlten Apple-Entwicklerkonto
hält die Signatur ein Jahr.

## Updates

| Was | Wie |
| --- | --- |
| Neue PokeRogue-Version | lädt die App beim Öffnen selbst, nur die geänderten Dateien |
| Neuer Autopilot | lädt die App beim Öffnen aus `pokerogue-desktop` |
| Neue App-Version (selten) | AltStore zeigt sie unter *My Apps* an |

Startet eine neue Spielversion nicht, kehrt die App von selbst zur vorigen zurück. Damit die App Updates laden kann, muss dieses Repo
öffentlich sein.

## Bedienung

- **Offline**: eingebautes Spiel, Spielstand auf dem Gerät. **Online**: pokerogue.net mit deinem Konto.
- Der kleine Knopf **…** oben in der Mitte öffnet das App-Menü: Autopilot, Spielstand, neu laden, Modus wechseln, Version.
- **Spielstand vom PC übernehmen**: in der Desktop-App *Spielstand > Spielstand exportieren*, Datei aufs iPhone schicken, hier
  *… > Spielstand > Aus Datei laden*. Umgekehrt geht es genauso.
- Sicherungen (alle 10 Minuten und beim Verlassen, die letzten 30) und Lerndaten des Autopiloten liegen in der Dateien-App unter
  *Auf meinem iPhone > PokeRogue*.
- Der **Autopilot** spielt nur, solange die App offen im Vordergrund ist. iOS hält Apps im Hintergrund an.

## Wie es funktioniert

- `App/` ist eine kleine Swift-App mit einer `WKWebView`. Das Spiel steckt in einer Datei (`base.bin`) und wird über
  `pokerogue://game/` ausgeliefert.
- [`release.yml`](.github/workflows/release.yml) prüft täglich PokeRogue `main`, baut das Spiel, testet die App im iPhone-Simulator
  (Start, Update, Rückfall bei defektem Update, Spielstand) und veröffentlicht erst danach.
- [`scripts/pack.mjs`](scripts/pack.mjs) vergleicht mit der letzten Version und packt nur neue Dateien in `pack-N.bin`. Die Pakete liegen im
  Release `spieldaten`, `latest.json` zeigt auf die neueste Version. Die App prüft jede Datei per SHA-256.

- `web/` ist die Web-App: [`scripts/build-web.mjs`](scripts/build-web.mjs) baut sie nach `site/`, `web/sw.js` speichert Dateien nach
  Prüfsumme und lädt den Start in einem Paket, [`scripts/web-test.mjs`](scripts/web-test.mjs) testet sie in WebKit.

Selbst bauen (Mac mit Xcode 26, Node 24, XcodeGen):

```sh
node scripts/build-game.mjs <PokeRogue-Commit>
node scripts/pack.mjs --commit <PokeRogue-Commit>
cp out/base.bin out/base-manifest.json App/Resources/
curl -o App/Resources/autopilot.js https://raw.githubusercontent.com/Bernouillle/pokerogue-desktop/main/autopilot/autopilot.js
xcodegen generate && open PokeRogue.xcodeproj
```

## Lizenz

Code unter [AGPL-3.0](LICENSE), wie PokeRogue. Spielgrafiken und Musik gehören ihren Rechteinhabern (siehe PokeRogue-Repo). Pokémon ist
eine Marke von Nintendo, Game Freak und The Pokémon Company.
