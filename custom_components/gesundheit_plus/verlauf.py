"""Dosisverlauf: merkt sich je Medikament, ab wann welche Dosis galt, wann pausiert oder abgesetzt wurde.

Jede Änderung an Dosis, Zeiten oder Erinnerung wird mit Datum als Phase in .storage/gesundheit_plus.dosisverlauf
geschrieben. Gleichnamige Einträge (alte und neue Dosis als zwei Medikamente) werden zusammengefasst.

Phase: {id, ab, art: dosis|pause|abgesetzt, gaben: [{zeit, dosis}], tage, notiz, quelle: auto|manuell}
Geplante Phasen tragen zusätzlich eines der beiden Kennzeichen, bis sie wirklich gelten:
  umstellen: am Stichtag stellt Gesundheit+ die Erinnerung selbst um (nur neue Dosis, auf Wunsch)
  fragen:    am Stichtag fragt Gesundheit+ nach und erinnert bis zur Antwort weiter. Absetzen und Pausieren
             passieren nie von selbst.
Dienste: dosis_verlauf (lesen), dosis_eintragen (neu oder mit id ändern), dosis_loeschen (id),
  dosis_antworten (Frage am Stichtag), dosis_rueckgaengig (letzte Änderung eines Medikaments)
"""
from __future__ import annotations

import asyncio
from copy import deepcopy
from datetime import date, datetime, timedelta
import logging
import re
from typing import Any

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState, Event, HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import HomeAssistantError, ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.ulid import ulid_now
import voluptuous as vol

from .const import ACTION_SEPARATOR, CONF_USER_ID, DOMAIN, MOBILE_APP_ACTION_EVENT
from .personen import geladene_personen, personen
from .stoff import BEDARF, VERLAUF, stoff
from .umstellen import Umstellung, planen, zurueckstellen

_LOGGER = logging.getLogger(__name__)

SPEICHER = f"{DOMAIN}.dosisverlauf"
ARTEN = ("dosis", "pause", "abgesetzt")
WOCHE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]
RUECKGAENGIG_TAGE = 7
AKTION_JA, AKTION_NEIN = "PR_DOSIS_JA", "PR_DOSIS_NEIN"
FRAGE_FRUEHESTENS = 7  # Uhr


def _heute() -> str:
    return dt_util.now().date().isoformat()


def _datum(wert) -> str:
    try:
        return date.fromisoformat(str(wert)[:10]).isoformat()
    except ValueError as err:
        raise ServiceValidationError(f"Ungültiges Datum: {wert}") from err


def _gaben(roh) -> list[dict]:
    if not isinstance(roh, list) or not roh:
        raise ServiceValidationError("Mindestens eine Einnahme mit Dosis angeben")
    out = {}
    for g in roh:
        zeit = str((g or {}).get("zeit", "")).strip() if isinstance(g, dict) else ""
        dosis = str((g or {}).get("dosis", "")).strip()[:60] if isinstance(g, dict) else ""
        if zeit != "Bedarf" and not re.match(r"^([01]\d|2[0-3]):[0-5]\d$", zeit):
            raise ServiceValidationError(f"Ungültige Uhrzeit: {zeit}")
        if not dosis:
            raise ServiceValidationError(f"Dosis fehlt für {zeit}")
        out[zeit] = dosis
    return [{"zeit": z, "dosis": out[z]} for z in sorted(out)]


def offen(p: dict) -> bool:
    """Geplant und noch nicht in Kraft, auch wenn der Stichtag schon da ist."""
    return bool(p.get("umstellen") or p.get("fragen"))


def _gleich(a: dict | None, b: dict) -> bool:
    if a is None or a["art"] != b["art"]:
        return False
    return a["art"] != "dosis" or (a["gaben"] == b["gaben"] and a.get("tage", "") == b.get("tage", ""))


class Verlauf:
    def __init__(self, hass: HomeAssistant, store: Store, daten: dict) -> None:
        self.hass = hass
        self.store = store
        self.medis: dict[str, list[dict]] = daten.get("medis", {})
        self.stand: dict[str, dict] = daten.get("stand", {})  # zuletzt gesehener Zustand je Name
        self.namen: dict[str, str] = daten.get("namen", {})  # Medikament-ID -> Name, um Umbenennen zu erkennen
        self.zurueck: dict[str, dict] = daten.get("zurueck", {})  # Name -> Stand vor der letzten Änderung von Hand
        self.angaben: dict[str, dict] = daten.get("angaben", {})  # Person -> Angaben für den Medikationsplan
        self.sperre = asyncio.Lock()
        # Vor 3.2.0 geplante Änderungen haben kein Kennzeichen: am Stichtag nachfragen statt still umstellen
        for liste in self.medis.values():
            for p in liste:
                if p["ab"] > _heute() and p["quelle"] == "manuell" and not offen(p):
                    p["fragen"] = True

    async def speichern(self) -> None:
        await self.store.async_save({"medis": self.medis, "stand": self.stand, "namen": self.namen,
                                     "zurueck": self.zurueck, "angaben": self.angaben})

    def lesen(self) -> dict[str, dict] | None:
        """Aktueller Zustand je Name; None, solange nicht alle Personen geladen sind."""
        eintraege = [e for e in personen(self.hass) if not e.disabled_by]
        if not eintraege or any(e.state is not ConfigEntryState.LOADED for e in eintraege):
            return None
        out: dict[str, dict] = {}
        for e in eintraege:
            m = e.runtime_data
            for med in m.medications.values():
                aktiv = not m.is_paused(med.id)
                o = out.setdefault(med.name, {"gaben": {}, "tage": [], "eintraege": []})
                zeiten = [t.strftime("%H:%M") for t in med.times]
                o["eintraege"].append({"id": med.id, "dosis": med.dosage, "zeiten": zeiten, "aktiv": aktiv})
                if aktiv:
                    for z in zeiten:
                        o["gaben"][z] = f"{o['gaben'][z]} + {med.dosage}" if z in o["gaben"] else med.dosage
                    tage = sorted(set(med.weekdays))
                    tage = "" if len(tage) == 7 else ", ".join(WOCHE[d] for d in tage)
                    if tage and tage not in o["tage"]:
                        o["tage"].append(tage)
            for med in m.on_demand.medications.values():
                o = out.setdefault(med.name + BEDARF, {"gaben": {}, "tage": [], "eintraege": []})
                bisher = o["gaben"].get("Bedarf")
                o["gaben"]["Bedarf"] = med.dosage if bisher is None else f"{bisher} / {med.dosage}"
                o["eintraege"].append({"id": med.id, "dosis": med.dosage, "zeiten": [], "aktiv": True})
        for o in out.values():
            o["gaben"] = [{"zeit": z, "dosis": o["gaben"][z]} for z in sorted(o["gaben"])]
            o["tage"] = " / ".join(o["tage"])
        return out

    def gilt(self, name: str, tag: str) -> dict | None:
        p = [x for x in self.medis.get(name, []) if x["ab"] <= tag and not offen(x)]
        return p[-1] if p else None

    def aufraeumen(self, name: str) -> None:
        """Nach Datum sortieren; automatische Phasen ohne Änderung gegenüber der vorigen entfallen."""
        out: list[dict] = []
        for p in sorted(self.medis.get(name, []), key=lambda x: x["ab"]):
            vor = next((x for x in reversed(out) if not offen(x)), None)
            nach_ende = p["art"] == "pause" and vor and vor["art"] == "abgesetzt"
            if p["quelle"] == "auto" and not p.get("notiz") and (nach_ende or _gleich(vor, p)):
                continue
            out.append(p)
        if out:
            self.medis[name] = out
        else:
            self.medis.pop(name, None)

    def setzen(self, name: str, neu: dict) -> None:
        """Je Tag und Medikament gibt es höchstens eine Phase."""
        liste = self.medis.setdefault(name, [])
        auto = neu["quelle"] == "auto"
        # Von selbst erkannte Änderungen lassen eine noch offene Planung für denselben Tag stehen
        for alt in [p for p in liste if p["ab"] == neu["ab"] and not (auto and offen(p))]:
            if auto:
                neu["notiz"] = alt.get("notiz", "")
            liste.remove(alt)
        liste.append(neu)
        self.aufraeumen(name)

    async def pruefen(self) -> None:
        jetzt = self.lesen()
        if jetzt is None:
            return
        heute, geaendert = _heute(), False
        ids = {e["id"]: n for n, o in jetzt.items() for e in o["eintraege"]}
        for i, n in ids.items():
            alt = self.namen.get(i)
            if alt and alt != n and alt not in jetzt and n not in self.medis and alt in self.medis:
                self.medis[n] = self.medis.pop(alt)
                self.stand[n] = self.stand.pop(alt, {})
                self.zurueck.pop(alt, None)
                for person in self.angaben.values():
                    if alt in person.get("medis", {}):
                        person["medis"][n] = person["medis"].pop(alt)
        if ids != self.namen:
            self.namen, geaendert = ids, True

        for name, o in jetzt.items():
            sicht = {"gaben": o["gaben"], "tage": o["tage"]}
            if self.stand.get(name) == sicht and name in self.medis:
                continue
            self.stand[name], geaendert = sicht, True
            neu = {"id": ulid_now(), "ab": heute, "art": "dosis" if o["gaben"] else "pause", "gaben": o["gaben"],
                   "tage": o["tage"], "notiz": "", "quelle": "auto"}
            jetzige = self.gilt(name, heute)
            # Wer die Erinnerung selbst so umstellt, wie es geplant war, hat die Planung damit bestätigt
            if plan := next((p for p in self.medis.get(name, []) if offen(p) and p["ab"] <= heute and _gleich(p, neu)),
                            None):
                self.in_kraft(name, plan)
                continue
            if _gleich(jetzige, neu) or (neu["art"] == "pause" and jetzige and jetzige["art"] == "abgesetzt"):
                continue
            self.setzen(name, neu)
        for name in [n for n in self.stand if n not in jetzt]:
            del self.stand[name]
            geaendert = True
            jetzige = self.gilt(name, heute)
            if jetzige and jetzige["art"] != "abgesetzt":
                self.setzen(name, {"id": ulid_now(), "ab": heute, "art": "abgesetzt", "gaben": [], "tage": "",
                                   "notiz": "Aus der Medikamentenliste gelöscht", "quelle": "auto"})
        if geaendert:
            await self.speichern()

    def suchen(self, pid: str) -> tuple[str, dict]:
        for n, liste in self.medis.items():
            for p in liste:
                if p["id"] == pid:
                    return n, p
        raise ServiceValidationError("Eintrag nicht gefunden")

    # ------------------------------------------------------- geplante Änderungen

    def in_kraft(self, name: str, p: dict) -> None:
        """Eine geplante Phase gilt ab jetzt; ältere offene Planungen sind damit erledigt."""
        for k in ("umstellen", "fragen", "gefragt"):
            p.pop(k, None)
        self.medis[name] = [x for x in self.medis[name] if x is p or not (offen(x) and x["ab"] <= p["ab"])]
        self.aufraeumen(name)

    def stand_merken(self, name: str) -> None:
        """Nach dem Umstellen: der neue Zustand ist bekannt und keine weitere Änderung."""
        if o := (self.lesen() or {}).get(name):
            self.stand[name] = {"gaben": o["gaben"], "tage": o["tage"]}

    def faellig(self) -> list[tuple[str, dict]]:
        """Geplante Phasen, deren Stichtag erreicht ist."""
        heute = _heute()
        return [(n, p) for n, liste in self.medis.items() for p in liste if offen(p) and p["ab"] <= heute]

    async def stichtag(self) -> None:
        """Am Stichtag die Erinnerung umstellen oder nachfragen."""
        if self.lesen() is None:
            return
        for name, p in self.faellig():
            if p.get("umstellen"):
                try:
                    u = planen(self.hass, name, p)
                except ServiceValidationError:
                    p.pop("umstellen")  # geht nicht eindeutig: nachfragen
                    p["fragen"] = True
                    await self.speichern()
                else:
                    if u.warten():
                        continue
                    self.in_kraft(name, p)
                    await self.speichern()
                    await self._umstellen(name, u)
                    continue
            if p.get("gefragt") != _heute() and self._fragezeit(name) <= dt_util.now():
                p["gefragt"] = _heute()
                await self.speichern()
                await self._frage(name, p)

    async def _umstellen(self, name: str, u: Umstellung) -> list[str]:
        neue = await u.ausfuehren()
        self.stand_merken(name)
        await self.speichern()
        return neue

    def _fragezeit(self, name: str) -> datetime:
        """Eine halbe Stunde vor der ersten Einnahme des Tages, frühestens um 7 Uhr."""
        heute = dt_util.now()
        frueh = heute.replace(hour=FRAGE_FRUEHESTENS, minute=0, second=0, microsecond=0)
        slots = [dt_util.as_local(s) for e in geladene_personen(self.hass)
                 for m in e.runtime_data.medications.values()
                 if m.name == name and not e.runtime_data.is_paused(m.id) for s in m.slots_on(heute.date())]
        return max(frueh, min(slots) - timedelta(minutes=30)) if slots else frueh

    async def _frage(self, name: str, p: dict) -> None:
        for m in self._manager(name):
            await m.notifier.async_send_dose_question(
                m.notify_services, name, p, actions=(f"{AKTION_JA}{ACTION_SEPARATOR}{p['id']}",
                                                     f"{AKTION_NEIN}{ACTION_SEPARATOR}{p['id']}"))

    async def _frage_weg(self, name: str, pid: str) -> None:
        for m in self._manager(name):
            await m.notifier.async_clear_dose_question(m.notify_services, pid)

    def _manager(self, name: str) -> list:
        return [e.runtime_data for e in geladene_personen(self.hass)
                if any(m.name == name for m in e.runtime_data.medications.values())
                or any(m.name + BEDARF == name for m in e.runtime_data.on_demand.medications.values())]

    async def antworten(self, pid: str, ja: bool) -> str:
        name, p = self.suchen(pid)
        if not offen(p):
            raise ServiceValidationError("Diese Änderung gilt schon.")
        if ja and p["ab"] > _heute():
            raise ServiceValidationError("Der Stichtag ist noch nicht erreicht.")
        vorher = self._vorher(name)
        u, neue = None, []
        if ja:
            u = planen(self.hass, name, p)
            self._tag_nach_letzter_einnahme(name, p)
            for x in [x for x in self.medis[name] if x is not p and x["ab"] == p["ab"]]:
                self.medis[name].remove(x)
            self.in_kraft(name, p)
        else:
            self.medis[name].remove(p)
            self.aufraeumen(name)
        await self.speichern()
        if u:
            neue = await self._umstellen(name, u)
        text = {"dosis": "neue Dosis", "pause": "Pause", "abgesetzt": "Absetzen"}[p["art"]]
        await self._merken(name, vorher, text if ja else f"{text} verworfen", neue)
        if p.get("gefragt") or not ja or p["ab"] <= _heute():
            await self._frage_weg(name, pid)
        return name

    def _tag_nach_letzter_einnahme(self, name: str, p: dict) -> None:
        """Kam die Antwort später, lief die alte Dosis bis zur letzten Einnahme weiter."""
        letzte = [r.resolved_at or r.scheduled for m in self._manager(name) for med in m.medications.values()
                  if med.name == name and (r := m.history.last_taken(med.id))]
        if letzte:
            tag = (dt_util.as_local(max(letzte)).date() + timedelta(days=1)).isoformat()
            p["ab"] = max(p["ab"], min(tag, _heute()))

    # -------------------------------------------------------------- Rückgängig

    def _entwurf(self, name: str) -> list[dict]:
        """Einstellungen aller Einträge dieses Medikaments."""
        out = []
        for e in geladene_personen(self.hass):
            m = e.runtime_data
            for i, med in {**m.medications, **m.on_demand.medications}.items():
                if med.name == name or (i in m.on_demand.medications and med.name + BEDARF == name):
                    out.append({"person": e.entry_id, "id": i, "data": dict(e.subentries[i].data),
                                "pausiert": m.is_paused(i)})
        return sorted(out, key=lambda x: x["id"])

    def _vorher(self, name: str) -> dict:
        return {"phasen": deepcopy(self.medis.get(name, [])), "eintraege": deepcopy(self._entwurf(name))}

    async def _merken(self, name: str, vorher: dict, text: str, neue: list[str]) -> None:
        self.zurueck[name] = {**vorher, "text": text, "zeit": dt_util.utcnow().isoformat(), "neue": neue,
                              "nachher": deepcopy(self._vergleich(name))}
        await self.speichern()

    def _vergleich(self, name: str) -> dict[str, Any]:
        phasen = [{k: v for k, v in p.items() if k != "gefragt"} for p in self.medis.get(name, [])]
        return {"phasen": phasen, "eintraege": self._entwurf(name)}

    def zurueck_info(self, name: str) -> dict | None:
        """Lässt sich die letzte Änderung noch zurücknehmen? Nur, solange sich seitdem nichts geändert hat."""
        z = self.zurueck.get(name)
        if not z or dt_util.utcnow() - dt_util.parse_datetime(z["zeit"]) > timedelta(days=RUECKGAENGIG_TAGE):
            return None
        return {"text": z["text"], "zeit": z["zeit"]} if z["nachher"] == self._vergleich(name) else None

    async def rueckgaengig(self, name: str) -> None:
        if not self.zurueck_info(name):
            raise ServiceValidationError("Hier lässt sich nichts mehr zurücknehmen.")
        z = self.zurueck.pop(name)
        self.medis[name] = z["phasen"]
        await self.speichern()
        await zurueckstellen(self.hass, z["eintraege"], z["neue"])
        self.stand_merken(name)
        await self.speichern()


async def async_verlauf_loeschen(hass: HomeAssistant) -> None:
    """Mit der letzten Person verschwindet auch der Verlauf."""
    v = hass.data[VERLAUF]
    v.medis, v.stand, v.namen, v.zurueck, v.angaben = {}, {}, {}, {}, {}
    await v.store.async_remove()


async def async_setup_verlauf(hass: HomeAssistant) -> None:
    store: Store = Store(hass, 1, SPEICHER, private=True)
    v = hass.data[VERLAUF] = Verlauf(hass, store, await store.async_load() or {})

    async def takt(_jetzt=None) -> None:
        async with v.sperre:
            await v.stichtag()
            await v.pruefen()

    @callback
    def starten(_ev=None) -> None:
        hass.async_create_task(takt())
        async_track_time_interval(hass, takt, timedelta(minutes=1), cancel_on_shutdown=True)

    if hass.state is CoreState.running:
        starten()
    else:
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, starten)

    async def benutzer(call: ServiceCall):
        return await hass.auth.async_get_user(call.context.user_id) if call.context.user_id else None

    def fremde_ids(user) -> set[str]:
        """Mehrere Personen: jede sieht und ändert nur die Medikamente, die gerade ihre eigenen sind."""
        if user is None or user.is_admin:
            return set()
        return {i for e in personen(hass) if e.data.get(CONF_USER_ID) != user.id for i in e.subentries}

    async def darf(call: ServiceCall, name: str) -> None:
        if call.context.user_id and (user := await benutzer(call)) is None:
            raise Unauthorized(context=call.context)
        fremde = fremde_ids(user) if call.context.user_id else set()
        if fremde and (not (eigene := ((v.lesen() or {}).get(name) or {}).get("eintraege"))
                       or any(x["id"] in fremde for x in eigene)):
            raise Unauthorized(context=call.context)

    def ansicht(name: str, jetzt: dict, fremde: set[str] | None = None) -> dict:
        heute = _heute()
        gilt = v.gilt(name, heute)
        # Gleicher Name bei zwei Personen: die Angaben nur von einer, deren Medikamente der Aufrufer sehen darf
        wer = next((i for i, a in v.angaben.items() if name in a.get("medis", {}) and (
            not fremde or ((e := hass.config_entries.async_get_entry(i)) and not fremde & set(e.subentries)))), "")
        namen = stoff(hass, wer, name.removesuffix(BEDARF), name.endswith(BEDARF))
        return {"name": name, **namen, "phasen": deepcopy(v.medis.get(name, [])), "jetzt": jetzt.get(name),
                "gilt": gilt and gilt["id"],
                "fragen": [p["id"] for p in v.medis.get(name, []) if p.get("fragen") and p["ab"] <= heute],
                "zurueck": v.zurueck_info(name)}

    async def verlauf(call: ServiceCall) -> ServiceResponse:
        await takt()
        jetzt = v.lesen() or {}
        namen = sorted(v.medis, key=str.lower)
        if fremde := fremde_ids(await benutzer(call)):
            namen = [n for n in namen
                     if any(x["id"] not in fremde for x in (jetzt.get(n) or {}).get("eintraege", []))]
        return {"heute": _heute(), "medis": [ansicht(n, jetzt, fremde) for n in namen]}

    async def eintragen(call: ServiceCall) -> ServiceResponse:
        d = call.data
        name, art = d["name"].strip(), d["art"]
        pid = d.get("id")
        neu = {"id": pid or ulid_now(), "ab": _datum(d["ab"]), "art": art,
               "gaben": _gaben(d.get("gaben")) if art == "dosis" else [],
               "tage": (d.get("tage") or "").strip() if art == "dosis" else "",
               "notiz": (d.get("notiz") or "").strip()[:500], "quelle": "manuell"}
        await takt()  # ein gerade erst angelegtes Medikament ist sonst noch unbekannt
        await darf(call, name)
        async with v.sperre:
            if name not in v.medis:
                raise ServiceValidationError(f"Unbekanntes Medikament: {name}")
            heute, alt = _heute(), None
            if pid:
                alt_name, alt = v.suchen(pid)
                if alt_name != name:
                    raise ServiceValidationError("Der Eintrag gehört zu einem anderen Medikament")
                if any(p is not alt and p["ab"] == neu["ab"] and p["quelle"] == "manuell" for p in v.medis[name]):
                    raise ServiceValidationError("Für diesen Tag gibt es schon einen Eintrag. Bitte diesen ändern.")
            u = None
            if neu["ab"] > heute:
                kann = art == "dosis" and d["umstellen"]
                if kann:
                    planen(hass, name, neu)  # Fehler jetzt melden, nicht erst am Stichtag
                neu["umstellen" if kann else "fragen"] = True
            elif d["umstellen"] and not any(
                p["ab"] > neu["ab"] and p["ab"] <= heute and p is not alt and not offen(p) for p in v.medis[name]
            ):
                u = planen(hass, name, neu)
            vorher = v._vorher(name)
            if alt:
                v.medis[name].remove(alt)
            # Nach dem Absetzen gilt keine früher geplante Änderung mehr, sonst begänne das Medikament von selbst neu
            if art == "abgesetzt" and (alt is None or alt["art"] != art or alt["ab"] != neu["ab"]):
                v.medis[name] = [p for p in v.medis[name] if not (offen(p) and p["ab"] > neu["ab"])]
            v.setzen(name, neu)
            if neu["ab"] <= heute and v.gilt(name, heute) is neu:
                v.in_kraft(name, neu)
            await v.speichern()
            neue = await v._umstellen(name, u) if u else []
            await v._merken(name, vorher, {"dosis": "Dosis", "pause": "Pause", "abgesetzt": "Absetzen"}[art], neue)
            if alt and alt.get("gefragt"):
                await v._frage_weg(name, alt["id"])
            return ansicht(name, v.lesen() or {})

    async def loeschen(call: ServiceCall) -> ServiceResponse:
        name, _p = v.suchen(call.data["id"])
        await darf(call, name)
        async with v.sperre:
            name, p = v.suchen(call.data["id"])
            # Nur wer nicht mehr in der Medikamentenliste steht, darf ganz verschwinden
            if len(v.medis[name]) == 1 and name in (v.lesen() or {name: None}):
                raise ServiceValidationError("Der einzige Eintrag eines Medikaments kann nur geändert werden")
            vorher = v._vorher(name)
            v.medis[name].remove(p)
            v.aufraeumen(name)
            await v._merken(name, vorher, "Löschen", [])
            if p.get("gefragt"):
                await v._frage_weg(name, p["id"])
            return ansicht(name, v.lesen() or {})

    async def antworten(call: ServiceCall) -> ServiceResponse:
        name, _p = v.suchen(call.data["id"])
        await darf(call, name)
        async with v.sperre:
            await v.antworten(call.data["id"], call.data["antwort"] == "ja")
            return ansicht(name, v.lesen() or {})

    async def rueckgaengig(call: ServiceCall) -> ServiceResponse:
        name = call.data["name"].strip()
        await darf(call, name)
        async with v.sperre:
            await v.rueckgaengig(name)
            return ansicht(name, v.lesen() or {})

    async def handy(ev: Event) -> None:
        """Antwort auf die Frage am Stichtag direkt aus der Nachricht."""
        aktion, trenner, pid = str(ev.data.get("action", "")).partition(ACTION_SEPARATOR)
        if not trenner or aktion not in (AKTION_JA, AKTION_NEIN):
            return
        try:
            async with v.sperre:
                await v.antworten(pid, aktion == AKTION_JA)
        except HomeAssistantError as err:
            _LOGGER.warning("Antwort aus der Nachricht nicht übernommen: %s", err)

    hass.bus.async_listen(MOBILE_APP_ACTION_EVENT, handy)

    hass.services.async_register(
        DOMAIN, "dosis_verlauf", verlauf, vol.Schema({}), supports_response=SupportsResponse.ONLY
    )
    hass.services.async_register(DOMAIN, "dosis_eintragen", eintragen, vol.Schema({
        vol.Required("name"): cv.string, vol.Required("ab"): cv.string, vol.Required("art"): vol.In(ARTEN),
        vol.Optional("gaben"): vol.Any(None, list), vol.Optional("tage"): vol.Any(None, cv.string),
        vol.Optional("notiz"): vol.Any(None, cv.string), vol.Optional("id"): vol.Any(None, cv.string),
        vol.Optional("umstellen", default=False): cv.boolean}),
        supports_response=SupportsResponse.OPTIONAL)
    hass.services.async_register(DOMAIN, "dosis_antworten", antworten, vol.Schema({
        vol.Required("id"): cv.string, vol.Required("antwort"): vol.In(("ja", "nein"))}),
        supports_response=SupportsResponse.OPTIONAL)
    hass.services.async_register(DOMAIN, "dosis_rueckgaengig", rueckgaengig,
        vol.Schema({vol.Required("name"): cv.string}), supports_response=SupportsResponse.OPTIONAL)
    hass.services.async_register(DOMAIN, "dosis_loeschen", loeschen, vol.Schema({vol.Required("id"): cv.string}),
        supports_response=SupportsResponse.OPTIONAL)
