"""Dosisverlauf: merkt sich je Medikament, ab wann welche Dosis galt, wann pausiert oder abgesetzt wurde.

Jede Änderung an Dosis, Zeiten oder Erinnerung wird mit Datum als Phase in .storage/gesundheit_plus.dosisverlauf
geschrieben. Gleichnamige Einträge (alte und neue Dosis als zwei Medikamente) werden zusammengefasst.

Phase: {id, ab, art: dosis|pause|abgesetzt, gaben: [{zeit, dosis}], tage, notiz, quelle: auto|manuell}
Dienste: dosis_verlauf (lesen), dosis_eintragen (neu oder mit id ändern), dosis_loeschen (id)
"""
from __future__ import annotations

from datetime import date, timedelta
import re

from homeassistant.config_entries import ConfigEntryState
from homeassistant.const import EVENT_HOMEASSISTANT_STARTED
from homeassistant.core import CoreState, HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
from homeassistant.util.hass_dict import HassKey
from homeassistant.util.ulid import ulid_now
import voluptuous as vol

from .const import CONF_USER_ID, DOMAIN
from .personen import personen

SPEICHER = f"{DOMAIN}.dosisverlauf"
VERLAUF: HassKey[Verlauf] = HassKey(SPEICHER)
ARTEN = ("dosis", "pause", "abgesetzt")
BEDARF = " (bei Bedarf)"
WOCHE = ["Mo", "Di", "Mi", "Do", "Fr", "Sa", "So"]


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

    async def speichern(self) -> None:
        await self.store.async_save({"medis": self.medis, "stand": self.stand, "namen": self.namen})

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
        p = [x for x in self.medis.get(name, []) if x["ab"] <= tag]
        return p[-1] if p else None

    def aufraeumen(self, name: str) -> None:
        """Nach Datum sortieren; automatische Phasen ohne Änderung gegenüber der vorigen entfallen."""
        out: list[dict] = []
        for p in sorted(self.medis.get(name, []), key=lambda x: x["ab"]):
            vor = out[-1] if out else None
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
        alt = next((p for p in liste if p["ab"] == neu["ab"]), None)
        if alt:
            if neu["quelle"] == "auto":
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


async def async_verlauf_loeschen(hass: HomeAssistant) -> None:
    """Mit der letzten Person verschwindet auch der Verlauf."""
    v = hass.data[VERLAUF]
    v.medis, v.stand, v.namen = {}, {}, {}
    await v.store.async_remove()


async def async_setup_verlauf(hass: HomeAssistant) -> None:
    store: Store = Store(hass, 1, SPEICHER, private=True)
    v = hass.data[VERLAUF] = Verlauf(hass, store, await store.async_load() or {})

    async def takt(_jetzt=None) -> None:
        await v.pruefen()

    @callback
    def starten(_ev=None) -> None:
        hass.async_create_task(takt())
        async_track_time_interval(hass, takt, timedelta(minutes=1), cancel_on_shutdown=True)

    if hass.state is CoreState.running:
        starten()
    else:
        hass.bus.async_listen_once(EVENT_HOMEASSISTANT_STARTED, starten)

    async def verlauf(call: ServiceCall) -> ServiceResponse:
        await takt()
        jetzt = v.lesen() or {}
        namen = sorted(v.medis, key=str.lower)
        user = await hass.auth.async_get_user(call.context.user_id) if call.context.user_id else None
        if user and not user.is_admin:
            # Mehrere Personen: jede sieht nur die Medikamente, die gerade ihre eigenen sind
            fremde = {
                sub_id
                for e in personen(hass)
                if e.data.get(CONF_USER_ID) != user.id
                for sub_id in e.subentries
            }
            alle_eigen = not fremde
            namen = [
                n
                for n in namen
                if alle_eigen or any(x["id"] not in fremde for x in (jetzt.get(n) or {}).get("eintraege", []))
            ]
        return {"heute": _heute(), "medis": [{"name": n, "phasen": v.medis[n], "jetzt": jetzt.get(n)} for n in namen]}

    async def eintragen(call: ServiceCall) -> ServiceResponse:
        d = call.data
        name, art = d["name"].strip(), d["art"]
        pid = d.get("id")
        neu = {"id": pid or ulid_now(), "ab": _datum(d["ab"]), "art": art,
               "gaben": _gaben(d.get("gaben")) if art == "dosis" else [],
               "tage": (d.get("tage") or "").strip() if art == "dosis" else "",
               "notiz": (d.get("notiz") or "").strip()[:500], "quelle": "manuell"}
        await takt()  # ein gerade erst angelegtes Medikament ist sonst noch unbekannt
        if name not in v.medis:
            raise ServiceValidationError(f"Unbekanntes Medikament: {name}")
        if pid:
            alt_name, alt = v.suchen(pid)
            if alt_name != name:
                raise ServiceValidationError("Der Eintrag gehört zu einem anderen Medikament")
            v.medis[name].remove(alt)
        v.setzen(name, neu)
        await v.speichern()
        return {"name": name, "phasen": v.medis[name]}

    async def loeschen(call: ServiceCall) -> ServiceResponse:
        name, p = v.suchen(call.data["id"])
        # Nur wer nicht mehr in der Medikamentenliste steht, darf ganz verschwinden
        if len(v.medis[name]) == 1 and name in (v.lesen() or {name: None}):
            raise ServiceValidationError("Der einzige Eintrag eines Medikaments kann nur geändert werden")
        v.medis[name].remove(p)
        v.aufraeumen(name)
        await v.speichern()
        return {"name": name, "phasen": v.medis.get(name, [])}

    hass.services.async_register(
        DOMAIN, "dosis_verlauf", verlauf, vol.Schema({}), supports_response=SupportsResponse.ONLY
    )
    hass.services.async_register(DOMAIN, "dosis_eintragen", eintragen, vol.Schema({
        vol.Required("name"): cv.string, vol.Required("ab"): cv.string, vol.Required("art"): vol.In(ARTEN),
        vol.Optional("gaben"): vol.Any(None, list), vol.Optional("tage"): vol.Any(None, cv.string),
        vol.Optional("notiz"): vol.Any(None, cv.string), vol.Optional("id"): vol.Any(None, cv.string)}),
        supports_response=SupportsResponse.OPTIONAL)
    hass.services.async_register(DOMAIN, "dosis_loeschen", loeschen, vol.Schema({vol.Required("id"): cv.string}),
        supports_response=SupportsResponse.OPTIONAL)
