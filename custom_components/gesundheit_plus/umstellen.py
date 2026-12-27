"""Erinnerungen eines Medikaments auf eine Phase des Dosisverlaufs umstellen, in einem Schritt und umkehrbar.

Jede Dosis braucht einen eigenen Eintrag. Gelten morgens und abends verschiedene Dosen, werden vorhandene Einträge
mit demselben Namen genommen und nur bei Bedarf neue angelegt; übrige werden pausiert, nie gelöscht.
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass, field
from datetime import timedelta
from types import MappingProxyType

from homeassistant.config_entries import ConfigEntry, ConfigSubentry
from homeassistant.core import HomeAssistant
from homeassistant.exceptions import ServiceValidationError
from homeassistant.util import dt as dt_util

from . import const as c
from .einstellungen import _fertig, _pruefe
from .personen import geladene_personen
from .validation import mit_beginn, validate_medication, validate_on_demand

BEDARF = " (bei Bedarf)"
SPAETESTENS = 4  # Uhr: länger wartet das Umstellen nicht auf eine offene Einnahme vom Vortag


@dataclass
class Umstellung:
    """Geprüfter Plan; geändert wird erst mit ausfuehren()."""

    hass: HomeAssistant
    entry: ConfigEntry
    daten: dict[str, dict] = field(default_factory=dict)  # Eintrag -> neue Einstellungen
    neu: list[dict] = field(default_factory=list)
    an: set[str] = field(default_factory=set)
    aus: set[str] = field(default_factory=set)

    def warten(self) -> bool:
        """Kurz nach Mitternacht: ist vom Abend noch eine Einnahme offen, erst die abwarten."""
        m, jetzt = self.entry.runtime_data, dt_util.now()
        if jetzt.hour >= SPAETESTENS or not any(m.history.open_doses(i) for i in {*self.an, *self.aus, *self.daten}):
            return False
        zeiten = [t for d in [*self.daten.values(), *self.neu] for t in d.get(c.CONF_TIMES, [])]
        return not zeiten or (jetzt + timedelta(minutes=45)).strftime("%H:%M") < min(zeiten)

    async def ausfuehren(self) -> list[str]:
        entry, m = self.entry, self.entry.runtime_data
        for i in self.aus:
            if not m.is_paused(i):
                await m.async_set_paused(i, True)
        for i in self.an:
            if m.is_paused(i):
                await m.async_set_paused(i, False)
        for i, data in self.daten.items():
            sub = entry.subentries[i]
            if dict(sub.data) != data:
                self.hass.config_entries.async_update_subentry(entry, sub, title=data[c.CONF_NAME], data=data)
        angelegt = []
        for data in self.neu:
            sub = ConfigSubentry(data=MappingProxyType(data), subentry_type=c.SUBENTRY_MEDICATION,
                                 title=data[c.CONF_NAME], unique_id=None)
            self.hass.config_entries.async_add_subentry(entry, sub)
            angelegt.append(sub.subentry_id)
        await _fertig(entry)
        return angelegt


def planen(hass: HomeAssistant, name: str, phase: dict) -> Umstellung:
    """Was ist zu tun, damit die Erinnerungen zur Phase passen? Fehler, wenn es nicht eindeutig geht."""
    bedarf = name.endswith(BEDARF)
    treffer = []
    for e in geladene_personen(hass):
        m = e.runtime_data
        medis = m.on_demand.medications if bedarf else m.medications
        if eigene := [x for x in medis.values() if x.name + (BEDARF if bedarf else "") == name]:
            treffer.append((e, eigene))
    if not treffer:
        raise ServiceValidationError("Dieses Medikament steht nicht mehr in der Medikamentenliste.")
    if len(treffer) > 1:
        raise ServiceValidationError("Mehrere Personen nehmen dieses Medikament. Bitte Erinnerungen einzeln anpassen.")
    entry, medis = treffer[0]
    m, u = entry.runtime_data, Umstellung(hass, entry)
    if phase["art"] != "dosis":
        if not bedarf:
            u.aus = {x.id for x in medis}
        return u
    if bedarf:
        if len(medis) > 1 or len(phase["gaben"]) != 1:
            raise ServiceValidationError("Bitte die Dosis bei Bedarf in den Einstellungen anpassen.")
        data, errors = validate_on_demand(
            {**entry.subentries[medis[0].id].data, c.CONF_DOSAGE: phase["gaben"][0]["dosis"]})
        _pruefe(errors)
        u.daten[medis[0].id] = data
        return u
    if "/" in (tage := phase.get("tage") or "täglich"):
        raise ServiceValidationError("Verschiedene Wochentage bitte in den Einstellungen anpassen.")
    dosen: dict[str, list[str]] = defaultdict(list)
    for g in phase["gaben"]:
        dosen[g["dosis"]].append(g["zeit"])
    # Laufende Einträge zuerst, bei gleicher Dosis immer der passende
    frei = sorted(medis, key=lambda x: m.is_paused(x.id))
    wahl = {}
    for dosis in dosen:
        if x := next((x for x in frei if x.dosage == dosis), None):
            wahl[dosis] = x
            frei.remove(x)
    for dosis, zeiten in dosen.items():
        x = wahl.get(dosis)
        # Pausierte Einträge mit anderer Dosis bleiben als frühere Dosis stehen, außer es gibt nur diesen einen
        if x is None and frei and (not m.is_paused(frei[0].id) or len(medis) == 1):
            x = frei.pop(0)
        alt = dict(entry.subentries[(x or medis[0]).id].data)
        data, errors = validate_medication(
            {**alt, c.CONF_DOSAGE: dosis, c.CONF_TIMES: zeiten, c.CONF_WEEKDAYS: tage})
        _pruefe(errors)
        if x:
            u.daten[x.id] = mit_beginn(data, alt)
            u.an.add(x.id)
        else:
            u.neu.append(mit_beginn(data, None))
    u.aus = {x.id for x in medis} - u.an
    return u


async def zurueckstellen(hass: HomeAssistant, eintraege: list[dict], neue: list[str]) -> None:
    """Einträge wieder so einstellen, wie sie vor der Änderung waren; dabei angelegte werden pausiert oder entfernt."""
    for e in geladene_personen(hass):
        u = Umstellung(hass, e)
        m = e.runtime_data
        for x in eintraege:
            if x["person"] == e.entry_id and x["id"] in e.subentries:
                alt = dict(e.subentries[x["id"]].data)
                u.daten[x["id"]] = x["data"] if c.CONF_TIMES not in x["data"] else mit_beginn(
                    {k: v for k, v in x["data"].items() if k != c.CONF_CREATED_AT},
                    {**alt, c.CONF_CREATED_AT: x["data"].get(c.CONF_CREATED_AT)})
                if x["id"] in m.medications:
                    (u.aus if x["pausiert"] else u.an).add(x["id"])
        unbenutzt = [i for i in neue if i in m.medications and not m.history.records(medication_id=i)]
        u.aus |= {i for i in neue if i in m.medications}
        if u.daten or u.aus:
            await u.ausfuehren()
            for i in unbenutzt:
                e.runtime_data.async_delete_medication(i)
            if unbenutzt:
                await _fertig(e)
