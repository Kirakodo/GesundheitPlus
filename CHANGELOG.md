# Changelog

## 3.4.0

- Absetzen geht jetzt auch für einzelne Einnahmen: im Formular „Absetzen“ zum Beispiel nur „Abends 20:00“ wählen. Die übrigen laufen unverändert weiter.
- Behoben: Gab es zu einem Medikament noch einen Eintrag mit der früheren Dosis, konnte der Schalter „Erinnerungen“ nach dem Ausschalten diese frühere Dosis wieder einschalten. Der Schalter gehört jetzt immer zur zuletzt geltenden Dosis, frühere Dosen haben keinen Schalter mehr.
- Wird eine laufende Dosis über „Eintrag ändern“ abgesetzt oder pausiert, bleibt ihr Eintrag im Dosisverlauf stehen

---

- You can now stop a single intake: choose for example only "20:00" in the "Absetzen" form. The other intakes continue unchanged.
- Fixed: if an entry with the previous dose still existed, the reminder switch could turn that previous dose back on after switching reminders off. The switch now always belongs to the dose that applied last, and previous doses no longer have a switch.
- Stopping or pausing a running dose through "Eintrag ändern" keeps its entry in the dose history

## 3.3.1

- Das Dashboard lädt sich nicht mehr von selbst neu. Ändert sich der Aufbau der Seiten, zum Beispiel durch eine neue Person oder einen neuen Messwert, erscheint ein Hinweis mit dem Knopf „Neu laden“. Offene Fenster und Eingaben bleiben erhalten.

---

- The dashboard no longer reloads on its own. If the page layout changes, for example after adding a person or a measurement, a notice with a "Reload" button appears. Open dialogs and input are kept.

## 3.3.0

- Neue Startseite: Fälliges und die nächste Einnahme stehen oben, dazu Körperdaten, Körperkarte, Vitalwerte und Schmerz-Tagebuch in drei Spalten. Am Handy kommt das Wichtigste zuerst.
- Alle Seiten bestehen jetzt aus einzelnen Karten. Mit **Stift → ⋮ → Kontrolle übernehmen** lassen sie sich im normalen Bearbeiten-Modus von Home Assistant verschieben, in der Größe ändern und ausblenden.
- Die Leiste oben zeigt zu jedem Symbol den Namen der Seite
- Neue Medikamente und Messwerte erscheinen auch danach von selbst
- Bedarfsmedikamente stehen in einer kompakten Karte: letzte Einnahme, Tage im Monat und ein Knopf zum Eintragen, mit Rückfrage und „Rückgängig“
- In der Statistik ist jedes Diagramm eine eigene Karte, der Zeitraum oben gilt weiter für alle

---

- New start page: due doses and the next intake come first, followed by body data, body map, vital signs and pain diary in three columns. On the phone the most important things come first.
- All pages now consist of single cards. With **pencil → ⋮ → Take control** you can move, resize and hide them in the normal edit mode of Home Assistant.
- The bar at the top shows the name of every page next to its icon
- New medications and measurements still appear on their own afterwards
- On-demand medications are shown in one compact card: last intake, days this month and a button to log an intake, with confirmation and undo
- Every chart of the statistics is a card of its own, the period at the top still applies to all

## 3.2.2

- Blutzucker steht im Dashboard in mg/dL und mmol/L nebeneinander: Übersicht, Seite Blutwerte, Liste der Messungen und Statistik
- Home Assistant prüft bei jeder Verbindung die Uhr des Blutmessgeräts und stellt Datum und Uhrzeit, wenn sie falsch gehen
- Das Blutmessgerät wird auch erkannt, wenn der Bluetooth-Empfänger seinen Namen nicht mitbekommt
- Wer einen Messwert auf eine andere Einheit umstellt, kann ihn auch mit Nachkommastelle eintragen

---

- The dashboard shows blood glucose in mg/dL and mmol/L side by side: overview, blood page, list of measurements and statistics
- Home Assistant checks the clock of the blood meter on every connection and sets date and time if they are wrong
- The blood meter is also discovered when the Bluetooth receiver does not see its name
- If you switch a measurement to another unit, you can enter it with a decimal

## 3.2.0

- „Dosis ändern“ und „Absetzen“ funktionieren jetzt überall gleich: auf der Seite der Person, in der Statistik, in den Einstellungen und als Aktion. Vor dem Speichern steht da, was passiert, danach geht „Rückgängig“.
- Eine Dosis lässt sich im Voraus ändern. Am Stichtag stellt sich die Erinnerung von selbst um.
- Geplantes Absetzen passiert nie von selbst: Am Stichtag fragt Gesundheit+ nach und erinnert weiter, bis du antwortest
- Jede Tageszeit kann eine eigene Dosis haben
- Medikamente stehen kompakt in einer Karte, eine Zeile je Medikament. Antippen öffnet alles Weitere.
- Neu: Medikationsplan zum Drucken und als PDF. Er füllt sich aus deinen Erinnerungen, Handelsname, Stärke, Form, Hinweis und Grund kannst du ergänzen.
- Wirkstoff und Handelsname lassen sich je Medikament eintragen und stehen überall dabei: Liste, Fälliges, Erinnerungen aufs Handy, Formular, Verlauf, Einstellungen und Kalender. Die Ereignisse der Integration enthalten sie als `active_ingredient` und `brand_name`.
- Einnahmen und ausgelassene Dosen lassen sich 30 Minuten lang zurücknehmen
- Neue Uhrzeiten erzeugen für den laufenden Tag keine falschen verpassten Dosen mehr

---

- "Change dose" and "Stop" now work the same everywhere: on the page of the person, in the statistics, in the settings and as an action. The form shows what will happen before you save, and you can undo it afterwards.
- A dose can be changed in advance. The reminder switches on that day.
- A planned stop never happens on its own: Gesundheit+ asks on that day and keeps reminding until you answer
- Every time of day can have its own dose
- Medications are shown in one compact card, one row each. Tap a row for more.
- New: medication plan for printing and as PDF. It fills itself from your reminders, brand name, strength, form, note and reason can be added.
- Active ingredient and brand name can be entered per medication and are shown everywhere: list, due doses, phone reminders, form, history, settings and calendar. The events of the integration contain them as `active_ingredient` and `brand_name`.
- Intakes and skipped doses can be undone for 30 minutes
- New times no longer create false missed doses for the current day

## 3.1.0

- Neu: Blutmessgerät FORA 6 Connect direkt über Bluetooth, ohne Cloud und ohne Hersteller-App. Blutzucker, Keton, Harnsäure, Cholesterin, Hämoglobin und Hämatokrit landen nach dem Messen von selbst bei der Person.
- Die sechs Blutwerte lassen sich auch von Hand eintragen, mit Verlauf, Trend und Erinnerung
- Neue Seite „Blutwerte“ mit Liste der Messungen und Löschen, Blutwerte auf der Übersicht und ein eigener Bereich in der Statistik
- Noch ohne echtes Gerät getestet: Bitte vergleiche die ersten Werte mit der Anzeige

---

- New: FORA 6 Connect blood meter directly via Bluetooth, no cloud and no vendor app. Glucose, ketone, uric acid, cholesterol, hemoglobin and hematocrit are stored for the person after measuring.
- The six blood values can also be entered by hand, with history, trend and reminder
- New page "Blutwerte" with the list of readings and delete, blood values on the overview and a separate group in the statistics (German interface)
- Not yet tested with a real meter: please compare the first values with the display

## 3.0.1

- „Dosisverlauf ansehen“ führt auch von anderen Dashboards aus zur Statistik von Gesundheit+

---

- "Show dose history" now also opens the Gesundheit+ statistics from other dashboards

## 3.0.0

Erste öffentliche Version. / First public version.

- Medikamente mit festen Zeiten und bei Bedarf, Erinnerungen aufs Handy, Einnahme direkt in der Nachricht bestätigen
- Gewicht, Bauchumfang, Blutdruck und BMI mit Erinnerung und Verlauf
- Fitdays-Körperwaage direkt über Bluetooth, ohne Cloud und ohne Zusatz-App
- Schmerz-Tagebuch mit Körperkarte
- Schalter „App-Nachrichten“ je Person
- Eigenes Dashboard mit Übersicht, Statistik und einer Seite je Person
- Deutsch und Englisch

---

- Scheduled and on-demand medications, reminders on your phone, confirm right in the notification
- Weight, waist, blood pressure and BMI with reminders and history
- Fitdays body scale directly via Bluetooth, no cloud and no extra app
- Pain diary with a body map
- "App notifications" switch per person
- Its own dashboard with overview, statistics and pages per person
- German and English
