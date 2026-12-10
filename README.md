# Weihnachtsquiz der VV-ST Winterolympiade 2026

Live-Quiz für den 15.12.: Die Spielleitung läuft auf dem Laptop am Beamer, alle anderen spielen im Browser auf dem Handy mit. Auch die Spielleitung kann mitspielen, weil die Fragen erst auf der Leinwand erscheinen.

- **Spielleitung:** https://jeromertzff.github.io/winterolympiade-quiz/host.html
- **Mitspielen:** QR-Code auf der Leinwand scannen, oder https://jeromertzff.github.io/winterolympiade-quiz/ öffnen und den Code eingeben

## Ablauf am 15.12.

1. Am Laptop am Beamer die Seite für die Spielleitung öffnen und „Quiz vorbereiten“ klicken. Es erscheinen QR-Code und Spiel-Code.
2. Alle scannen den Code und geben ihren Namen ein, am besten so wie in der Teilnehmerliste der Excel. Wer leitet, spielt am eigenen Handy mit.
3. „Quiz starten“: 12 Fragen mit je 20 Sekunden. Aufgelöst wird automatisch, sobald alle geantwortet haben oder die Zeit um ist. Weiter geht es mit dem Knopf unten rechts oder der Leertaste.
4. Zum Schluss kommt die Schätzfrage, danach der Endstand mit Siegertreppchen.
5. Ergebnis in die Excel übertragen: Im Blatt „Quiz 15.12.“ je Person die Zahl der Richtigen und die Schätzung eintragen, dazu die Lösung der Schätzfrage. Der Endstand zeigt alle Werte; „Tabelle kopieren“ und „CSV herunterladen“ helfen dabei.
6. „Spieldaten löschen“ klicken. Damit sind Namen und Antworten aus der Datenbank entfernt.

Wertung wie in der Excel: zuerst die Zahl der richtigen Antworten, bei Gleichstand gewinnt, wer bei der Schätzfrage näher dran ist.

## Vorher einmal testen

Auf der Startseite der Spielleitung gibt es den „Testlauf ohne echte Fragen“: zwei Testfragen und eine Test-Schätzfrage. Am besten mit zwei Handys ausprobieren und danach die Spieldaten löschen.

## Gut zu wissen

- Den Tab mit der Spielleitung im Vordergrund lassen, sonst bremst der Browser den Countdown.
- Stürzt der Laptop ab oder lädt die Seite neu: Seite wieder öffnen und „Spiel … fortsetzen“ klicken.
- Mitspielende können die Seite jederzeit neu laden, ihre Antworten bleiben erhalten. Wer zu spät kommt, steigt bei der laufenden Frage ein.
- Die Fragen liegen verschlüsselt in `js/quiz-data.js`, damit niemand sie vorher liest. Bitte nicht entschlüsseln.

## Technik und Datenschutz

Statische Seite auf GitHub Pages, die Live-Daten liegen in einer Firebase Realtime Database in Belgien (europe-west1). Gespeichert werden nur die eingegebenen Namen und die Antworten. Die Datenbankregeln erlauben nur Zugriff auf einzelne Spiele und sperren ab dem 1.1.2027 alles:

```json
{
  "rules": {
    ".read": false,
    ".write": false,
    "games": {
      "$game": {
        ".read": "now < 1798761600000",
        ".write": "now < 1798761600000"
      }
    }
  }
}
```

Die Datenbank-Adresse steht in `js/config.js`. Der QR-Code nutzt [qrcode-generator](https://github.com/kazuhikoarase/qrcode-generator) von Kazuhiko Arase (MIT-Lizenz).
