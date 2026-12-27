"""Medikationsplan: füllt sich aus Medikamenten und Dosisverlauf, zum Ansehen, Drucken und als PDF.

Dosis, Zeiten und Tage kommen immer aus den laufenden Erinnerungen, geplante Änderungen aus dem Dosisverlauf.
Nur was dort fehlt (Handelsname, Stärke, Form, Hinweis, Grund …), wird als Angabe dazu gespeichert, gemeinsam mit dem
Dosisverlauf in .storage/gesundheit_plus.dosisverlauf.
Dienste: medikationsplan (lesen, auf Wunsch mit PDF), plan_angaben (Angaben eines Medikaments oder Geburtsdatum)
"""
from __future__ import annotations

import base64
from datetime import date, timedelta
import re

from aiohttp import web
from homeassistant.auth.models import User
from homeassistant.components.http import KEY_HASS, KEY_HASS_USER, HomeAssistantView
from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .const import CONF_USER_ID, DOMAIN
from .dashboard import async_update_dashboard
from .einstellungen import _person, _personen
from .pdf import HOCH, Pdf, breite, umbrechen
from .personen import geladene_personen
from .verlauf import BEDARF, VERLAUF, WOCHE, offen

FELDER = ("wirkstoff", "handelsname", "staerke", "form", "einheit", "hinweis", "grund")
VOLL = ["montags", "dienstags", "mittwochs", "donnerstags", "freitags", "samstags", "sonntags"]
FUSS = "Bitte vor der Weitergabe prüfen. Es gelten die Anweisungen der Arztpraxis."
HINWEIS = "Selbst erstellt mit Gesundheit+. Kein ärztliches Dokument."


def menge(text: str) -> tuple[float, str] | None:
    """'150mg' -> (150, 'mg'), '20.000 IE' -> (20000, 'IE'), '1,5 ml' -> (1.5, 'ml')."""
    if not (m := re.match(r"^\s*(\d[\d.,]*)\s*(.*?)\s*$", text or "")):
        return None
    z = m[1].rstrip(".,")
    if re.fullmatch(r"\d{1,3}(\.\d{3})+", z):
        z = z.replace(".", "")
    elif "," in z:
        z = z.replace(".", "").replace(",", ".")
    try:
        return float(z), m[2]
    except ValueError:
        return None


def zahl(n: float) -> str:
    if (viertel := {0.25: "¼", 0.5: "½", 0.75: "¾"}.get(n % 1)) and n < 100:
        return f"{int(n) or ''}{viertel}"
    ganz, _, rest = f"{n:.3f}".rstrip("0").rstrip(".").partition(".")
    return f"{int(ganz):,}".replace(",", ".") + (f",{rest}" if rest else "")


def dosis_text(text: str) -> str:
    m = menge(text)
    if not m:
        return text
    return f"{zahl(m[0]) if m[0] % 1 not in (0.25, 0.5, 0.75) else f'{m[0]:g}'.replace('.', ',')} {m[1]}".strip()


def _einheit(e: str) -> str:
    e = e.lower().replace("μ", "µ").replace(".", "").replace(" ", "")
    return {"ug": "µg", "mcg": "µg", "iu": "ie"}.get(e, e)


MASSE = {"mg", "g", "µg", "ie", "ml", "%", "einheiten"}


def anzahl(dosis: str, staerke: str) -> tuple[str, str]:
    """(Eintrag für die Spalte, Einheit): mit bekannter Stärke die Stückzahl, sonst die Dosis selbst."""
    m = menge(dosis)
    if not m:
        return dosis, ""
    if m[1] and _einheit(m[1]) not in MASSE:
        return zahl(m[0]), m[1]  # "2 Kapseln"
    s = menge(staerke)
    if s and s[0] and _einheit(s[1]) == _einheit(m[1]):
        n = m[0] / s[0]
        if n >= 0.25 and abs(n * 4 - round(n * 4)) < 0.001:
            return zahl(round(n * 4) / 4), ""
    return dosis_text(dosis), ""


def _spalte(zeit: str) -> int:
    """Morgens, mittags, abends, zur Nacht: dieselben Grenzen wie im Dosisverlauf, nachmittags zählt zum Abend."""
    h = int(zeit[:2]) + int(zeit[3:5]) / 60
    return 0 if 4 <= h < 10.5 else 1 if 10.5 <= h < 15 else 2 if 15 <= h < 21.5 else 3


def _tag(iso: str | date) -> str:
    return (date.fromisoformat(iso) if isinstance(iso, str) else iso).strftime("%d.%m.%y")


def _geplant(phasen: list[dict], heute: str) -> list[str]:
    """Noch nicht geltende Änderungen als Hinweis; geplantes Absetzen steht bis zum Stichtag als 'bis'."""
    out = []
    for p in phasen:
        if not offen(p):
            continue
        if p["ab"] <= heute and p.get("fragen"):
            was = {"abgesetzt": "Absetzen", "pause": "Pause"}.get(p["art"], "Neue Dosis")
            out.append(f"{was} ab {_tag(p['ab'])} noch nicht bestätigt")
        elif p["art"] == "abgesetzt":
            out.append(f"bis {_tag(date.fromisoformat(p['ab']) - timedelta(days=1))}")
        elif p["art"] == "pause":
            out.append(f"Pause ab {_tag(p['ab'])}")
        else:
            gaben = ", ".join(f"{g['zeit']} Uhr {dosis_text(g['dosis'])}" if g["zeit"] != "Bedarf"
                              else dosis_text(g["dosis"]) for g in p["gaben"])
            out.append(f"ab {_tag(p['ab'])}: {gaben}" + (f" ({p['tage']})" if p.get("tage") else ""))
    return out


def erstellen(hass: HomeAssistant, entry: ConfigEntry) -> dict:
    """Der Plan als Daten; Ansicht, Portal und PDF zeigen genau dasselbe."""
    v, m = hass.data[VERLAUF], entry.runtime_data
    person = v.angaben.get(entry.entry_id, {})
    heute = dt_util.now().date().isoformat()
    zeilen, pausiert = [], []

    def zeile(key: str, name: str, bedarf: bool) -> dict:
        a = {f: person.get("medis", {}).get(key, {}).get(f, "") for f in FELDER}
        z = {"name": key, "wirkstoff": a["wirkstoff"] or name, "angaben": a, "handelsname": a["handelsname"],
             "staerke": a["staerke"], "form": a["form"], "einheit": a["einheit"], "spalten": None, "text": None,
             "hinweise": [h for h in [a["hinweis"], *_geplant(v.medis.get(key, []), heute)] if h], "grund": a["grund"],
             "bedarf": bedarf}
        zeilen.append(z)
        return z

    namen: dict[str, list] = {}
    for med in m.medications.values():
        namen.setdefault(med.name, []).append(med)
    for name in sorted(namen, key=str.lower):
        aktiv = [x for x in namen[name] if not m.is_paused(x.id)]
        if not aktiv:
            gilt = v.gilt(name, heute)
            if not gilt or gilt["art"] != "abgesetzt":
                pausiert.append(name)
            continue
        z = zeile(name, name, False)
        spalten: list[list[str]] = [[], [], [], []]
        nachmittag, tage = [], sorted({d for x in aktiv for d in x.weekdays})
        for x in aktiv:
            n, e = anzahl(x.dosage, z["staerke"])
            z["einheit"] = z["einheit"] or e
            for t in x.times:
                zeit = t.strftime("%H:%M")
                spalten[_spalte(zeit)].append(n)
                if 15 <= t.hour + t.minute / 60 < 17.5:
                    nachmittag.append(zeit)
        if len(tage) == 1 and sum(map(len, spalten)) == 1:
            stueck = next(s[0] for s in spalten if s)
            einheit = f" {z['einheit']}" if z["einheit"] and stueck[-1:].isdigit() else ""
            z["text"] = f"{stueck}{einheit} pro Woche, {VOLL[tage[0]]}"
        else:
            z["spalten"] = [" + ".join(s) or "0" for s in spalten]
            if len({tuple(x.weekdays) for x in aktiv}) > 1:
                wann = {x.id: "täglich" if len(x.weekdays) == 7 else ", ".join(WOCHE[d] for d in x.weekdays)
                        for x in aktiv}
                z["hinweise"].insert(0, "; ".join(f"{dosis_text(x.dosage)}: {wann[x.id]}" for x in aktiv))
            elif len(tage) < 7:
                z["hinweise"].insert(0, "nur " + " + ".join(WOCHE[d] for d in tage))
        if nachmittag:
            z["hinweise"].insert(0, f"abends = {', '.join(nachmittag)} Uhr")

    for med in sorted(m.on_demand.medications.values(), key=lambda x: x.name.lower()):
        key = med.name + BEDARF
        if (gilt := v.gilt(key, heute)) and gilt["art"] != "dosis":
            continue
        z = zeile(key, med.name, True)
        n, e = anzahl(med.dosage, z["staerke"])
        z["einheit"] = z["einheit"] or e
        z["text"] = f"je {n} {e}".strip() + (f", höchstens {med.max_per_day}× am Tag" if med.max_per_day else "")
        z["hinweise"].insert(0, "bei Bedarf" + (
            f", höchstens {med.max_days_per_month} Tage im Monat" if med.max_days_per_month else ""))
    return {"person_id": entry.entry_id, "person": m.person, "geburtsdatum": person.get("geburtsdatum", ""),
            "stand": dt_util.now().isoformat(timespec="minutes"), "hinweis": HINWEIS, "zeilen": zeilen,
            "pausiert": sorted(pausiert, key=str.lower)}


# ------------------------------------------------------------------------ PDF

SPALTEN = [("Wirkstoff", 105), ("Handelsname", 125), ("Stärke", 54), ("Form", 54), ("mor-|gens", 37), ("mit-|tags", 37),
           ("abends", 37), ("zur|Nacht", 37), ("Einheit", 52), ("Hinweise", 150), ("Grund", 90)]
RAND, SCHRIFT, ZEILE, INNEN = 31.0, 9.0, 11.0, 4.0


def als_pdf(plan: dict) -> bytes:
    pdf = Pdf(f"Medikationsplan {plan['person']}")
    stand = dt_util.parse_datetime(plan["stand"])
    gesamt = sum(b for _n, b in SPALTEN)
    ab = [RAND]
    for _n, b in SPALTEN:
        ab.append(ab[-1] + b)
    unten = HOCH - RAND - 16

    def kopf() -> float:
        pdf.seite()
        y = RAND
        pdf.rahmen(RAND, y, gesamt, 50)
        pdf.rahmen(RAND, y, ab[2] - RAND, 50)
        pdf.text(RAND + 8, y + 24, "Medikationsplan", 17, fett=True)
        pdf.text(ab[2] + 8, y + 19, f"für: {plan['person']}", 12, fett=True)
        if plan["geburtsdatum"]:
            geb = f"geb. am {date.fromisoformat(plan['geburtsdatum']).strftime('%d.%m.%Y')}"
            pdf.text(ab[-1] - 8 - breite(geb, 11, True), y + 19, geb, 11, fett=True)
        pdf.text(ab[2] + 8, y + 39, plan["hinweis"], 9)
        s = f"Stand: {stand.strftime('%d.%m.%Y, %H:%M')} Uhr"
        pdf.text(ab[-1] - 8 - breite(s, 9), y + 39, s, 9)
        y += 60
        pdf.flaeche(RAND, y, gesamt, 24, 0.85)
        for i, (name, b) in enumerate(SPALTEN):
            pdf.rahmen(ab[i], y, b, 24)
            teile = name.split("|")
            g = 8 if 4 <= i <= 7 else 9.5
            for j, t in enumerate(teile):
                pdf.text(ab[i] + (b - breite(t, g, True)) / 2 if 4 <= i <= 7 else ab[i] + INNEN,
                         y + (15.5 if len(teile) == 1 else 10.5 + 9 * j), t, g, fett=True)
        return y + 24

    y = kopf()
    for z in plan["zeilen"]:
        werte = [z["wirkstoff"], z["handelsname"], z["staerke"], z["form"], *(z["spalten"] or [z["text"], "", "", ""]),
                 z["einheit"], "; ".join(z["hinweise"]), z["grund"]]
        zellen = []
        for i, w in enumerate(werte):
            if z["text"] and 5 <= i <= 7:
                continue
            b = ab[8] - ab[4] if z["text"] and i == 4 else SPALTEN[i][1]
            mitte = 4 <= i <= 7
            zellen.append((ab[i], b, umbrechen(w, b - 2 * INNEN, SCHRIFT, i == 0), i == 0, mitte))
        h = max(len(t) for _x, _b, t, _f, _m in zellen) * ZEILE + 8
        if y + h > unten:
            y = kopf()
        for x, b, text, fett, mitte in zellen:
            pdf.rahmen(x, y, b, h)
            for j, t in enumerate(text):
                pdf.text(x + (b - breite(t, SCHRIFT, fett)) / 2 if mitte else x + INNEN, y + 12 + j * ZEILE, t, SCHRIFT,
                         fett=fett)
        y += h
    if not plan["zeilen"]:
        pdf.text(RAND + INNEN, y + 16, "Keine Medikamente eingetragen.", 10)
        y += 24
    if plan["pausiert"]:
        for t in umbrechen("Zurzeit pausiert: " + ", ".join(plan["pausiert"]), gesamt, SCHRIFT):
            if y + 14 > unten:
                y = kopf()
            y += 14
            pdf.text(RAND, y, t, SCHRIFT)
    n = len(pdf.seiten)
    for i, seite in enumerate(pdf.seiten, 1):
        # Fußzeile auf die jeweilige Seite
        pdf.seiten.append([])
        pdf.text(RAND, HOCH - RAND + 4, FUSS, 8, grau=0.35)
        t = f"Seite {i} von {n}"
        pdf.text(ab[-1] - breite(t, 8), HOCH - RAND + 4, t, 8, grau=0.35)
        seite += pdf.seiten.pop()
    return pdf.fertig()


def dateiname(plan: dict) -> str:
    return f"Medikationsplan_{plan['stand'][:10]}.pdf"


# -------------------------------------------------------------------- Dienste


def _darf_sehen(user: User | None, entry: ConfigEntry) -> bool:
    return bool(user) and (user.is_admin or user.id == entry.data.get(CONF_USER_ID))


class PlanAnsicht(HomeAssistantView):
    """PDF zum Öffnen im Browser und in der App, nur angemeldet oder über einen kurz gültigen signierten Link."""

    url = "/api/gesundheit_plus/medikationsplan/{person}.pdf"
    name = "api:gesundheit_plus:medikationsplan"

    async def get(self, request: web.Request, person: str) -> web.Response:
        hass = request.app[KEY_HASS]
        entry = next((e for e in geladene_personen(hass) if e.entry_id == person), None)
        if entry is None or not _darf_sehen(request.get(KEY_HASS_USER), entry):
            return web.Response(status=404)
        plan = erstellen(hass, entry)
        art = "attachment" if "laden" in request.query else "inline"
        return web.Response(body=als_pdf(plan), content_type="application/pdf", headers={
            "Content-Disposition": f'{art}; filename="{dateiname(plan)}"', "Cache-Control": "no-store"})


async def angaben_loeschen(hass: HomeAssistant, entry_id: str) -> None:
    v = hass.data[VERLAUF]
    if v.angaben.pop(entry_id, None):
        await v.speichern()


def async_setup_plan(hass: HomeAssistant) -> None:
    if hass.http:
        hass.http.register_view(PlanAnsicht())

    async def welche(call: ServiceCall) -> ConfigEntry:
        if person := call.data.get("person"):
            return await _person(hass, call, person)
        alle = _personen(hass)
        eigene = [e for e in alle if call.context.user_id and e.data.get(CONF_USER_ID) == call.context.user_id]
        if not (treffer := eigene or (alle if len(alle) == 1 else [])):
            raise ServiceValidationError("Bitte eine Person angeben.")
        return await _person(hass, call, treffer[0].entry_id)

    async def lesen(call: ServiceCall) -> ServiceResponse:
        plan = erstellen(hass, await welche(call))
        if call.data["pdf"]:
            return {**plan, "dateiname": dateiname(plan), "pdf": base64.b64encode(als_pdf(plan)).decode()}
        return plan

    async def angaben(call: ServiceCall) -> ServiceResponse:
        entry = await welche(call)
        v = hass.data[VERLAUF]
        person = v.angaben.setdefault(entry.entry_id, {})
        if "geburtsdatum" in call.data:
            tag = call.data["geburtsdatum"]
            person["geburtsdatum"] = tag.isoformat() if tag else ""
        werte = {f: call.data[f].strip() for f in FELDER if f in call.data}
        if werte:
            m, name = entry.runtime_data, call.data.get("name", "").strip()
            if name not in {x.name for x in m.medications.values()} | {
                x.name + BEDARF for x in m.on_demand.medications.values()
            }:
                raise ServiceValidationError(f"Unbekanntes Medikament: {name}")
            med = person.setdefault("medis", {}).setdefault(name, {})
            med.update(werte)
            for f in [f for f, w in med.items() if not w]:
                del med[f]
        await v.speichern()
        async_update_dashboard(hass)
        return erstellen(hass, entry)

    hass.services.async_register(DOMAIN, "medikationsplan", lesen, vol.Schema({
        vol.Optional("person"): cv.string, vol.Optional("pdf", default=False): cv.boolean}),
        supports_response=SupportsResponse.ONLY)
    hass.services.async_register(DOMAIN, "plan_angaben", angaben, vol.Schema({
        vol.Optional("person"): cv.string, vol.Optional("name"): cv.string,
        vol.Optional("geburtsdatum"): vol.Any(None, vol.All("", lambda _: None), cv.date),
        **{vol.Optional(f): vol.All(cv.string, vol.Length(max=200)) for f in FELDER}}),
        supports_response=SupportsResponse.OPTIONAL)
