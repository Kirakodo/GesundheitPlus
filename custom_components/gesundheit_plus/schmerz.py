"""Schmerz-Tagebuch einer Person: je Tag ein Eintrag mit Schmerzstärke 0-10 je Körperregion.

Dienste: schmerz_eintragen (ersetzt den Eintrag des Tages), schmerz_eintraege (Liste, neueste zuerst), schmerz_loeschen
"""

from __future__ import annotations

from datetime import date
import re

from homeassistant.core import (
    HomeAssistant,
    ServiceCall,
    ServiceResponse,
    SupportsResponse,
    callback,
)
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
import voluptuous as vol

from .const import DOMAIN, STORAGE_VERSION, signal_update
from .personen import geladene_personen

REGION = re.compile(r"^[a-z]{2,20}(-[lr])?$")


def _datum(wert) -> str:
    if not wert:
        return dt_util.now().date().isoformat()
    try:
        return date.fromisoformat(str(wert)[:10]).isoformat()
    except ValueError as err:
        raise ServiceValidationError(f"Ungültiges Datum: {wert}") from err


def _werte(roh: dict) -> dict[str, int]:
    out: dict[str, int] = {}
    for k, v in roh.items():
        k = str(k).strip().lower()
        if not REGION.match(k):
            raise ServiceValidationError(f"Unbekannte Region: {k}")
        try:
            n = round(float(v))
        except (TypeError, ValueError, OverflowError) as err:
            raise ServiceValidationError(f"Ungültiger Wert für {k}: {v}") from err
        if not 0 <= n <= 10:
            raise ServiceValidationError(f"Wert für {k} muss 0 bis 10 sein")
        if n:
            out[k] = n
    return dict(sorted(out.items()))


def speicher(hass: HomeAssistant, entry_id: str) -> Store:
    return Store(hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}.schmerz", private=True)


class Tagebuch:
    def __init__(self, hass: HomeAssistant, entry_id: str) -> None:
        self.hass = hass
        self.entry_id = entry_id
        self._store = speicher(hass, entry_id)
        self.tage: dict[str, dict] = {}

    async def laden(self) -> None:
        self.tage = (await self._store.async_load() or {}).get("tage", {})

    def eintrag(self, tag: str) -> dict:
        e = self.tage[tag]
        werte = e.get("werte", {})
        return {
            "datum": tag,
            "werte": werte,
            "notiz": e.get("notiz", ""),
            "geaendert": e.get("geaendert"),
            "max": max(werte.values(), default=0),
        }

    def letzter(self) -> dict | None:
        return self.eintrag(max(self.tage)) if self.tage else None

    async def _speichern(self) -> None:
        await self._store.async_save({"tage": self.tage})
        async_dispatcher_send(self.hass, signal_update(self.entry_id))

    async def eintragen(self, werte: dict, notiz: str | None, tag: str) -> dict:
        alt = self.tage.get(tag, {})
        self.tage[tag] = {
            "werte": werte,
            "notiz": alt.get("notiz", "") if notiz is None else str(notiz).strip()[:1000],
            "geaendert": dt_util.now().isoformat(timespec="seconds"),
        }
        await self._speichern()
        return self.eintrag(tag)

    async def loeschen(self, tag: str) -> bool:
        weg = self.tage.pop(tag, None) is not None
        if weg:
            await self._speichern()
        return weg


@callback
def _tagebuch(hass: HomeAssistant, call: ServiceCall) -> Tagebuch:
    mit = [e for e in geladene_personen(hass) if e.runtime_data.schmerz is not None]
    if person := call.data.get("person"):
        mit = [e for e in mit if person in (e.entry_id, e.runtime_data.person)]
    elif len(mit) > 1 and call.context.user_id:
        # Mehrere Tagebücher: das eigene der angemeldeten Person
        mit = [e for e in mit if e.runtime_data.user_id == call.context.user_id] or mit
    if len(mit) == 1:
        return mit[0].runtime_data.schmerz
    raise ServiceValidationError(
        "Bitte die Person angeben." if mit else "Für diese Person ist kein Schmerz-Tagebuch eingeschaltet."
    )


@callback
def async_setup_schmerz(hass: HomeAssistant) -> None:
    async def eintragen(call: ServiceCall) -> ServiceResponse:
        d = call.data
        return await _tagebuch(hass, call).eintragen(_werte(d["werte"]), d.get("notiz"), _datum(d.get("datum")))

    async def eintraege(call: ServiceCall) -> ServiceResponse:
        tb, tage, heute = _tagebuch(hass, call), call.data["tage"], dt_util.now().date()
        keys = sorted(tb.tage, reverse=True)
        if tage:
            keys = [k for k in keys if date.fromisoformat(k).toordinal() > heute.toordinal() - tage]
        return {"eintraege": [tb.eintrag(k) for k in keys], "heute": heute.isoformat()}

    async def loeschen(call: ServiceCall) -> ServiceResponse:
        tag = _datum(call.data["datum"])
        return {"geloescht": await _tagebuch(hass, call).loeschen(tag), "datum": tag}

    person = {vol.Optional("person"): cv.string}
    dienste = {
        "eintragen": (
            eintragen,
            {
                vol.Required("werte"): dict,
                vol.Optional("notiz"): vol.Any(None, cv.string),
                vol.Optional("datum"): vol.Any(None, cv.string, cv.date),
            },
            SupportsResponse.OPTIONAL,
        ),
        "eintraege": (
            eintraege,
            {vol.Optional("tage", default=0): vol.All(vol.Coerce(int), vol.Range(min=0))},
            SupportsResponse.ONLY,
        ),
        "loeschen": (loeschen, {vol.Required("datum"): vol.Any(cv.string, cv.date)}, SupportsResponse.OPTIONAL),
    }
    for name, (funktion, schema, antwort) in dienste.items():
        hass.services.async_register(
            DOMAIN, f"schmerz_{name}", funktion, vol.Schema({**schema, **person}), supports_response=antwort
        )
