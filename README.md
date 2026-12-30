<p align="center"><img src="https://raw.githubusercontent.com/Kirakodo/GesundheitPlus/main/docs/bilder/banner.png" alt="Gesundheit+ für Home Assistant" width="100%"></p>

[![Release](https://img.shields.io/github/v/release/Kirakodo/GesundheitPlus)](https://github.com/Kirakodo/GesundheitPlus/releases)
[![Prüfen](https://github.com/Kirakodo/GesundheitPlus/actions/workflows/pruefen.yml/badge.svg)](https://github.com/Kirakodo/GesundheitPlus/actions/workflows/pruefen.yml)
[![GPL-3.0](https://img.shields.io/badge/Lizenz-GPL--3.0-blue.svg)](LICENSE)

**🇩🇪 Deutsch** · [🇬🇧 English](#-english) · [Changelog](CHANGELOG.md)

## 🇩🇪 Deutsch

Medikamente, Körperwerte, Körperwaage und Schmerz-Tagebuch in einer Integration für Home Assistant. Alle Daten bleiben bei dir zu Hause.

![Übersicht mit Körperkarte und Körperdaten](https://raw.githubusercontent.com/Kirakodo/GesundheitPlus/main/docs/bilder/uebersicht.png)

> [!IMPORTANT]
> Gesundheit+ ist kein Medizinprodukt und ersetzt keine ärztliche Beratung. Erinnerungen können ausbleiben, zum Beispiel ohne Internet oder bei leerem Akku. Verlasse dich bei lebenswichtigen Medikamenten nicht allein darauf.

### Funktionen

- **Medikamente** mit festen Zeiten, je Wochentag. Die Erinnerung kommt aufs Handy und lässt sich dort bestätigen, verschieben oder auslassen.
- **Bei Bedarf**: Einnahmen erfassen und vor einer Grenze pro Tag oder Monat gewarnt werden.
- **Weitergeben**: Reagiert niemand, bekommt eine andere Person Bescheid.
- **Dosis ändern und absetzen**: überall mit demselben Formular, auch im Voraus und mit „Rückgängig“. Vor einem geplanten Absetzen fragt Gesundheit+ immer nach.
- **Medikationsplan**: füllt sich aus deinen Erinnerungen, zum Drucken und als PDF.
- **Dosisverlauf**: wann sich eine Dosis geändert hat, Pausen und Absetzen.
- **Körperwerte**: Gewicht, Bauchumfang, Blutdruck und BMI mit Erinnerung und Trend.
- **Körperwaage** (Fitdays) direkt über Bluetooth: Gewicht, Körperfett, Wasser, Muskeln, Knochen. Ohne Cloud, ohne Hersteller-App.
- **Blutmessgerät** (FORA 6 Connect) direkt über Bluetooth: Blutzucker, Keton, Harnsäure, Cholesterin, Hämoglobin, Hämatokrit.
- **Schmerz-Tagebuch**: Schmerzstärke je Körperregion auf der Körperkarte eintragen.
- **Mehrere Personen**: Jede Person sieht nur ihre eigenen Seiten, Administratoren sehen alle.

### Installation

[![In HACS öffnen](https://my.home-assistant.io/badges/hacs_repository.svg)](https://my.home-assistant.io/redirect/hacs_repository/?owner=Kirakodo&repository=GesundheitPlus&category=integration)

1. HACS öffnen und nach **Gesundheit+** suchen. Nicht zu finden? Dann ⋮ → **Benutzerdefinierte Repositories** → `https://github.com/Kirakodo/GesundheitPlus`, Typ **Integration**.
2. **Gesundheit+** herunterladen.
3. Home Assistant neu starten.

Ohne HACS: Ordner `custom_components/gesundheit_plus` nach `/config/custom_components/` kopieren und neu starten.

### Einrichten

1. **Einstellungen → Geräte & Dienste → Integration hinzufügen → Gesundheit+ → Person**. Name, Benutzer und Handy auswählen.
2. Beim Eintrag der Person **Medikament hinzufügen**, **Bedarfsmedikament hinzufügen** oder **Messwert hinzufügen** wählen.
3. Schmerz-Tagebuch, Wiederholungen und Weitergeben: beim Eintrag der Person auf **Konfigurieren**.

**Handy mit mehreren Verbindungen:** Legt die Handy-App nach einer Neuinstallation einen zweiten Dienst an, trage den Namen mit `*` am Ende ein, zum Beispiel `mobile_app_mein_handy*`.

### Dashboard

1. **Einstellungen → Dashboards → Dashboard hinzufügen**.
2. Unter **Community-Dashboards** auf **Gesundheit+** tippen und als Adresse `gesundheit-plus` eintragen.

#### Karten verschieben, ändern oder ausblenden

Das Dashboard baut sich von selbst auf. Willst du es selbst anordnen:

1. Dashboard öffnen, oben rechts auf den Stift tippen.
2. Auf **⋮ → Kontrolle übernehmen** tippen und bestätigen. Das ist nur einmal nötig.
3. Danach öffnet der Stift den normalen Bearbeiten-Modus von Home Assistant: Karten ziehen, unter **Layout** die Größe ändern, unter **Sichtbarkeit** ausblenden oder löschen.

Neue Medikamente und Messwerte erscheinen weiterhin von selbst in ihren Karten. Neue Karten aus späteren Versionen fügst du über **Karte hinzufügen** selbst ein, sie heißen „Gesundheit: …“. Zurück zum automatischen Aufbau: im Bearbeiten-Modus **⋮ → Raw-Konfigurationseditor**, alles durch `strategy: {type: custom:gesundheit-plus}` ersetzen.

Hat das Dashboard eine andere Adresse, trage sie beim Eintrag der Person unter **Konfigurieren → Dashboard-Adresse** ein. Dann öffnet auch die Mess-Erinnerung die richtige Seite.

| | |
| --- | --- |
| ![Medikamente](https://raw.githubusercontent.com/Kirakodo/GesundheitPlus/main/docs/bilder/medikamente.png) | ![Statistik](https://raw.githubusercontent.com/Kirakodo/GesundheitPlus/main/docs/bilder/statistik.png) |

<p align="center"><img src="https://raw.githubusercontent.com/Kirakodo/GesundheitPlus/main/docs/bilder/handy.png" alt="Gesundheit+ am Handy" width="80%"></p>

Puls, Schlaf, Schritte und andere Werte holt die Seite automatisch aus der Handy-App, wenn dort die Sensoren eingeschaltet sind.

### Körperwaage

Unterstützt werden Waagen mit der App Fitdays, die über Bluetooth das Protokoll AC-27 sprechen (Bluetooth-Dienst `FFB0`), zum Beispiel von RUNSTAR, ALPHA, Active Era und Femmto. Nötig ist ein Bluetooth-Empfänger in Home Assistant, der Verbindungen aufbauen kann (eingebaut, USB oder ESPHome-Proxy).

1. Die App **Fitdays** auf dem Handy schließen, sonst belegt sie die Waage.
2. Kurz auf die Waage stellen. Home Assistant meldet eine neue Körperwaage.
3. Hinzufügen und unter **Konfigurieren** die Person, das Geburtsdatum und das Geschlecht auswählen.

Weicht eine Wiegung stark ab, gilt sie als fremd und zählt nicht.

### Blutmessgerät

Unterstützt wird das **FORA 6 Connect** (GD82). Nötig ist derselbe Bluetooth-Empfänger wie bei der Waage.

1. Die App **iFORA HM** auf dem Handy schließen, sonst belegt sie das Gerät.
2. Das Gerät in der Nähe des Bluetooth-Empfängers einschalten und wieder ausschalten, das Bluetooth-Licht blinkt. Home Assistant meldet ein neues Blutmessgerät.
3. Hinzufügen und unter **Konfigurieren** die Person auswählen.
4. Noch einmal ein- und ausschalten, erst danach messen. Dabei stellt Home Assistant Datum und Uhrzeit am Gerät. Das passiert auch später von selbst, zum Beispiel nach einem Batteriewechsel.

Danach reicht das Messen: Sobald sich das Gerät abschaltet und das Bluetooth-Licht blinkt, holt Home Assistant die neuen Werte. Klappt das nicht, das Gerät einschalten und **Jetzt auslesen** drücken. Kontrollmessungen (QC) zählen nicht. Die Seite **Blutwerte** im Dashboard zeigt alle Werte und die Liste der Messungen, dort löscht 🗑 einzelne. Den Verlauf zeigt **Statistik → Blutwerte**. Die farbigen Zonen beim Blutzucker (70 bis 180 mg/dL) sind der übliche Zielbereich für Menschen mit Diabetes, keine Diagnose.

> [!WARNING]
> Mit einem echten Gerät geprüft ist bisher nur der Blutzucker in mg/dL. Vergleiche bei den anderen Messarten die ersten Werte mit der Anzeige. Entscheide über Insulin oder andere Medikamente nur nach der Anzeige des Geräts.

Blutzucker wird in mg/dL gespeichert, das Dashboard zeigt mmol/L daneben. Zeigt dein Gerät mmol/L, stelle die Einheit beim Sensor um, dann steht mmol/L vorne.

### Update

HACS meldet neue Versionen mit Versionsnummer. Nach dem Herunterladen Home Assistant neu starten, dann den Browser neu laden und die Handy-App einmal ganz schließen. Deine Daten bleiben erhalten.

### Entfernen

1. Wenn du die Daten behalten willst: vorher die Aktionen **Historie exportieren** und **Messwerte exportieren** ausführen.
2. **Einstellungen → Geräte & Dienste → Gesundheit+ → ⋮ → Löschen**, für jeden Eintrag. Damit werden auch die gespeicherten Daten dieser Person gelöscht.
3. Das Dashboard unter **Einstellungen → Dashboards** löschen.
4. **Gesundheit+** in HACS entfernen und Home Assistant neu starten.

Gesundheit+ ändert nur eigene Daten. Andere Dashboards, die Seitenleiste und andere Integrationen bleiben unberührt.

### Fragen und Fehler

Bitte als [Issue](https://github.com/Kirakodo/GesundheitPlus/issues) melden. Die Diagnose der Integration enthält keine Namen von Medikamenten und keine Messwerte. Bitte trotzdem kurz ansehen, bevor du sie hochlädst.

---

## 🇬🇧 English

Medications, body measurements, body scale and pain diary in one integration for Home Assistant. All data stays in your home.

> [!IMPORTANT]
> Gesundheit+ is not a medical device and does not replace medical advice. Reminders can fail, for example without internet or with an empty battery. Do not rely on it alone for vital medication.

### Features

- **Medications** with fixed times per weekday. Reminders arrive on your phone, where you can confirm, snooze or skip them.
- **On demand**: log intakes and get a warning before a daily or monthly limit.
- **Escalation**: if nobody reacts, another person is notified.
- **Change dose and stop**: the same form everywhere, also in advance and with undo. Before a planned stop Gesundheit+ always asks.
- **Medication plan**: fills itself from your reminders, for printing and as PDF.
- **Dose timeline**: dose changes, breaks and stops.
- **Measurements**: weight, waist, blood pressure and BMI with reminders and trends.
- **Body scale** (Fitdays) directly via Bluetooth: weight, body fat, water, muscles, bones. No cloud, no vendor app.
- **Blood meter** (FORA 6 Connect) directly via Bluetooth: glucose, ketone, uric acid, cholesterol, hemoglobin, hematocrit.
- **Pain diary**: pain level per body region and day.
- **Several people**: everyone only sees their own pages, administrators see all.

Setup, entities, actions, reminders and the medication pages are available in English and German. The additional cards (overview with body map, statistics, settings page) are currently only in German and appear only if Home Assistant runs in German.

### Installation

1. Open HACS and search for **Gesundheit+**. Not listed? Then ⋮ → **Custom repositories** → `https://github.com/Kirakodo/GesundheitPlus`, type **Integration**.
2. Download **Gesundheit+**.
3. Restart Home Assistant.

Without HACS: copy the folder `custom_components/gesundheit_plus` to `/config/custom_components/` and restart.

### Setup

1. **Settings → Devices & services → Add integration → Gesundheit+ → Person**. Choose name, user and phone.
2. On the entry of the person choose **Add medication**, **Add on-demand medication** or **Add measurement**.
3. Pain diary, repetitions and escalation: **Configure** on the entry of the person.
4. Dashboard: **Settings → Dashboards → Add dashboard → Gesundheit+** (under community dashboards), URL `gesundheit-plus`. To arrange the cards yourself: pencil, then **⋮ → Take control** (once). After that the normal edit mode of Home Assistant moves, resizes and hides every card. To go back, replace everything in the raw configuration editor with `strategy: {type: custom:gesundheit-plus}`.

If the phone app created a second service after a reinstall, enter its name with a trailing `*`, for example `mobile_app_my_phone*`.

### Body scale

Supported are scales for the Fitdays app that speak the AC-27 protocol via Bluetooth (service `FFB0`), for example by RUNSTAR, ALPHA, Active Era and Femmto. You need a Bluetooth adapter or ESPHome proxy that can open connections. Close the Fitdays app, step on the scale and add the discovered device. Then choose person, date of birth and sex under **Configure**.

### Blood meter

Supported is the **FORA 6 Connect** (GD82). Close the iFORA HM app, switch the meter on and off again near the Bluetooth receiver and add the discovered device, then choose the person under **Configure**. Switch it on and off once more before the first measurement: Home Assistant then sets date and time on the meter, and keeps them correct later on. After a measurement the meter switches off and transmits; Home Assistant then reads the new values. If that fails, switch the meter on and press **Read now**. Control tests (QC) do not count.

> [!WARNING]
> So far only blood glucose in mg/dL has been checked with a real meter. Compare the first values of the other kinds with the display. Base decisions about insulin or other medication only on the display of the meter.

### Update

HACS shows new versions with their version number. Download, restart Home Assistant, reload the browser and fully close the phone app once. Your data is kept.

### Removal

1. To keep your data, run the actions **Export history** and **Export measurements** first.
2. **Settings → Devices & services → Gesundheit+ → ⋮ → Delete** for every entry. This also deletes the stored data of that person.
3. Delete the dashboard under **Settings → Dashboards**.
4. Remove **Gesundheit+** in HACS and restart Home Assistant.

Gesundheit+ only changes its own data. Other dashboards, the sidebar and other integrations are not touched.

---

## Lizenz / License

[GPL-3.0](LICENSE). Herkunft der übernommenen Teile / credits: [NOTICE.md](NOTICE.md).
