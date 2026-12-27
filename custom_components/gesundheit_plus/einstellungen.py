"""Dienste der Einstellungsseite: lesen und je Medikament, Messwert oder Person in einem Schritt speichern.

Jede Änderung an einem Medikament lädt die Person neu. Über die einzelnen Text-Entitäten wären das bis zu
sechs Neuladungen je Speichern; hier ist es eine, und der Dienst antwortet erst, wenn alles wieder geladen ist.
Dienste: einstellungen (lesen), medikament_speichern, medikament_loeschen, messwert_speichern, person_speichern
"""
from __future__ import annotations

import asyncio
from types import MappingProxyType

from homeassistant.config_entries import ConfigEntry, ConfigEntryState, ConfigSubentry
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse
from homeassistant.exceptions import ServiceValidationError, Unauthorized
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.util import dt as dt_util
import voluptuous as vol

from . import const as c
from .metrics import METRICS, metric_title
from .notifier import UNSUPPORTED_NOTIFY_SERVICES, expand_service
from .personen import geladene_personen
from .stoff import stoff
from .validation import (
    MAX_DAYS_PER_MONTH,
    MAX_PER_DAY,
    mit_beginn,
    parse_weekdays,
    validate_medication,
    validate_on_demand,
)

FEHLER = {
    "name_required": "Bitte einen Namen eingeben.",
    "invalid_time": "Ungültige Uhrzeit.",
    "times_required": "Mindestens eine Einnahmezeit angeben.",
    "weekdays_required": "Mindestens einen Wochentag wählen.",
    "invalid_weekdays": "Unbekannter Wochentag.",
    "windows_overlap": "Die Einnahmezeiten liegen zu dicht beieinander. „Früher bestätigen“ oder „Verpasst nach“ "
                       "verkürzen oder die Zeiten weiter auseinanderlegen.",
    "invalid_limit": f"Grenzen: bis {MAX_DAYS_PER_MONTH} Tage im Monat und bis {MAX_PER_DAY} Einnahmen am Tag, "
                     "0 = keine Grenze.",
}
# Option der Person -> (Standard, kleinster, größter Wert); None = Schalter
OPTIONEN = {
    c.CONF_REPEAT_INTERVAL: (c.DEFAULT_REPEAT_INTERVAL, 1, 240),
    c.CONF_MAX_REMINDERS: (c.DEFAULT_MAX_REMINDERS, 1, 50),
    c.CONF_SNOOZE_MINUTES: (c.DEFAULT_SNOOZE_MINUTES, 1, 240),
    c.CONF_ESCALATE_AFTER: (c.DEFAULT_ESCALATE_AFTER, 1, 50),
    c.CONF_MEASUREMENT_REPEAT: (c.DEFAULT_MEASUREMENT_REPEAT, 0, 720),
    c.CONF_TIME_SENSITIVE: (c.DEFAULT_TIME_SENSITIVE, None, None),
    c.CONF_PERSISTENT_NOTIFICATION: (c.DEFAULT_PERSISTENT_NOTIFICATION, None, None),
    c.CONF_NOTIFY_MISSED: (c.DEFAULT_NOTIFY_MISSED, None, None),
    c.CONF_ESCALATION_ENABLED: (c.DEFAULT_ESCALATION_ENABLED, None, None),
}
_ganz = vol.All(vol.Coerce(int), vol.Range(min=0, max=1440))


def _pruefe(errors: dict[str, str]) -> None:
    if errors:
        key = next(iter(errors.values()))
        raise ServiceValidationError(FEHLER.get(key, key))


async def _darf(hass: HomeAssistant, call: ServiceCall, entry: ConfigEntry) -> bool:
    """Wie die Seite selbst: nur Administratoren und die Person; Automationen haben keinen Benutzer."""
    if not call.context.user_id:
        return True
    user = await hass.auth.async_get_user(call.context.user_id)
    return bool(user) and (user.is_admin or user.id == entry.data.get(c.CONF_USER_ID))


def _personen(hass: HomeAssistant) -> list[ConfigEntry]:
    return sorted(geladene_personen(hass), key=lambda e: e.runtime_data.person.lower())


async def _person(
    hass: HomeAssistant, call: ServiceCall, person: str | None = None, med: str | None = None
) -> ConfigEntry:
    for e in _personen(hass):
        if (person and e.entry_id == person) or (med and med in e.subentries):
            if not await _darf(hass, call, e):
                raise Unauthorized(context=call.context)
            return e
    raise ServiceValidationError("Nicht gefunden oder gerade nicht geladen. Bitte die Seite neu laden.")


async def _fertig(entry: ConfigEntry) -> None:
    """Warten, bis die Person mit den neuen Einstellungen geladen ist."""
    from . import config_signature

    for _ in range(200):
        if entry.state is ConfigEntryState.LOADED and config_signature(entry) == entry.runtime_data.signature:
            return
        await asyncio.sleep(0.1)
    raise ServiceValidationError("Gespeichert, aber Gesundheit+ lädt noch. Bitte die Seite gleich neu laden.")


def _lesen(hass: HomeAssistant, entry: ConfigEntry) -> dict:
    m = entry.runtime_data
    reg, jetzt = er.async_get(hass), dt_util.utcnow()
    medis = [{
        "id": x.id, "name": x.name, **stoff(hass, entry.entry_id, x.name), "dosierung": x.dosage,
        "zeiten": [t.strftime("%H:%M") for t in x.times],
        "wochentage": sorted(set(x.weekdays)), "frueher": int(x.early.total_seconds() // 60),
        "verpasst_nach": int(x.late.total_seconds() // 60),
        "aktiv": not m.is_paused(x.id), "status": reg.async_get_entity_id("sensor", c.DOMAIN, f"{x.id}_status"),
        "naechste": n.isoformat() if (n := m.next_dose(x.id, jetzt)) and not m.is_paused(x.id) else None,
        "stand": m.medication_status(x.id, jetzt).value, "zuruecknehmbar": m.undoable(x.id) is not None,
        "bestaetigbar": not m.is_paused(x.id) and m.find_actionable_dose(x.id, jetzt) is not None,
        "verpasst": [r.scheduled.isoformat() for r in m.missed_doses(x.id, jetzt)],
    } for x in m.medications.values()]
    b = m.on_demand
    bedarf = [{
        "id": x.id, "name": x.name, **stoff(hass, entry.entry_id, x.name, True), "dosierung": x.dosage,
        "max_tage": x.max_days_per_month or 0,
        "max_tag": x.max_per_day or 0, "tage_monat": b.days_month(x.id, jetzt), "monat": b.count_month(x.id, jetzt),
        "letzte": letzte.isoformat() if (letzte := b.last_intake(x.id)) else None,
    } for x in b.medications.values()]
    werte = []
    for key in METRICS:
        t = m.body.tracked_by_metric(key)
        werte.append({
            "key": key, "name": metric_title(key, hass.config.language or "de"), "erfassen": t is not None,
            "erinnerung": bool(t and t.reminder_enabled), "zeit": t.reminder_time.strftime("%H:%M") if t else "",
            "wochentage": sorted(set(t.weekdays)) if t else []})
    kontakte = {*entry.data.get(c.CONF_NOTIFY_SERVICES, []), *entry.options.get(c.CONF_ESCALATION_SERVICES, [])}
    dienste = {s for s in hass.services.async_services_for_domain("notify") if s not in UNSUPPORTED_NOTIFY_SERVICES}
    return {
        "id": entry.entry_id, "name": m.person,
        "medikamente": sorted(medis, key=lambda x: (x["name"].lower(), not x["aktiv"])),
        "bedarf": sorted(bedarf, key=lambda x: x["name"].lower()),
        "messwerte": werte, "groesse": entry.data.get(c.CONF_HEIGHT),
        "optionen": {k: entry.options.get(k, v[0]) for k, v in OPTIONEN.items()},
        "geraete": list(entry.data.get(c.CONF_NOTIFY_SERVICES, [])),
        "weitergeben_an": list(entry.options.get(c.CONF_ESCALATION_SERVICES, [])),
        "dienste": [{"id": s, "da": bool(expand_service(hass, s))} for s in sorted(dienste | kontakte)],
    }


def async_setup_einstellungen(hass: HomeAssistant) -> None:
    async def lesen(call: ServiceCall) -> ServiceResponse:
        return {"personen": [_lesen(hass, e) for e in _personen(hass) if await _darf(hass, call, e)]}

    async def speichern(call: ServiceCall) -> ServiceResponse:
        d = call.data
        med_id = d.get("id")
        entry = await _person(hass, call, d.get("person"), med_id)
        m = entry.runtime_data
        sub = entry.subentries.get(med_id) if med_id else None
        art = sub.subentry_type if sub else c.SUBENTRY_ON_DEMAND if d.get("bedarf") else c.SUBENTRY_MEDICATION
        if art not in (c.SUBENTRY_MEDICATION, c.SUBENTRY_ON_DEMAND):
            raise ServiceValidationError("Das ist kein Medikament.")
        neu = dict(sub.data) if sub else {c.CONF_WEEKDAYS: list(c.ALL_WEEKDAYS)}
        for feld, key in (("name", c.CONF_NAME), ("dosierung", c.CONF_DOSAGE), ("zeiten", c.CONF_TIMES),
                          ("wochentage", c.CONF_WEEKDAYS), ("frueher", c.CONF_EARLY_MINUTES),
                          ("verpasst_nach", c.CONF_LATE_MINUTES), ("max_tage", c.CONF_MAX_DAYS_PER_MONTH),
                          ("max_tag", c.CONF_MAX_PER_DAY)):
            if feld in d:
                neu[key] = d[feld]
        plan = art == c.SUBENTRY_MEDICATION
        data, errors = (validate_medication if plan else validate_on_demand)(neu)
        _pruefe(errors)
        if plan:
            mit_beginn(data, sub.data if sub else None)
        # Erst prüfen, dann schalten: bei einem Eingabefehler bleibt alles, wie es war
        if sub and plan and "aktiv" in d and d["aktiv"] == m.is_paused(sub.subentry_id):
            await m.async_set_paused(sub.subentry_id, not d["aktiv"])
        if sub is None:
            sub = ConfigSubentry(
                data=MappingProxyType(data), subentry_type=art, title=data[c.CONF_NAME], unique_id=None
            )
            hass.config_entries.async_add_subentry(entry, sub)
        elif dict(sub.data) != data:
            hass.config_entries.async_update_subentry(entry, sub, title=data[c.CONF_NAME], data=data)
        await _fertig(entry)
        return {"id": sub.subentry_id}

    async def loeschen(call: ServiceCall) -> ServiceResponse:
        med_id = call.data["id"]
        entry = await _person(hass, call, med=med_id)
        m = entry.runtime_data
        if med_id in m.medications:
            m.async_delete_medication(med_id)
        elif med_id in m.on_demand.medications:
            m.on_demand.async_delete_medication(med_id)
        else:
            raise ServiceValidationError("Das ist kein Medikament.")
        await _fertig(entry)
        return {}

    async def messwert(call: ServiceCall) -> ServiceResponse:
        d = call.data
        entry = await _person(hass, call, d["person"])
        body, key = entry.runtime_data.body, d["key"]
        aend = {}
        if "erinnerung" in d:
            aend[c.CONF_REMINDER_ENABLED] = d["erinnerung"]
        if "zeit" in d:
            aend[c.CONF_REMINDER_TIME] = d["zeit"].strftime("%H:%M")
        if "wochentage" in d:
            if not d["wochentage"]:
                _pruefe({"x": "weekdays_required"})
            aend[c.CONF_WEEKDAYS] = d["wochentage"]
        if "erfassen" in d:
            body.async_set_tracked(key, d["erfassen"])
            await _fertig(entry)
            body = entry.runtime_data.body
        if aend:
            t = body.tracked_by_metric(key)
            if t is None:
                raise ServiceValidationError("Dieser Messwert wird nicht erfasst.")
            body.async_update_reminder(t.subentry_id, aend)
        return {}

    async def person(call: ServiceCall) -> ServiceResponse:
        d = call.data
        entry = await _person(hass, call, d["person"])
        optionen, data = dict(entry.options), dict(entry.data)
        optionen.update(d.get("optionen", {}))
        if "weitergeben_an" in d:
            optionen[c.CONF_ESCALATION_SERVICES] = d["weitergeben_an"]
        if optionen.get(c.CONF_ESCALATION_ENABLED) and not optionen.get(c.CONF_ESCALATION_SERVICES):
            raise ServiceValidationError("Zum Weitergeben mindestens einen Empfänger wählen.")
        if "geraete" in d:
            data[c.CONF_NOTIFY_SERVICES] = d["geraete"]
        if "groesse" in d:
            data[c.CONF_HEIGHT] = round(d["groesse"], 1)
        hass.config_entries.async_update_entry(entry, data=data, options=optionen)
        await _fertig(entry)
        return {}

    dienste = [vol.All(cv.string, vol.Match(r"^[a-z0-9_]+\*?$"))]  # * am Ende = alle Verbindungen des Handys
    tage = vol.Any(vol.All(cv.string, parse_weekdays), [vol.All(vol.Coerce(int), vol.Range(min=0, max=6))])
    opt = {vol.Optional(k): cv.boolean if v[1] is None else vol.All(vol.Coerce(int), vol.Range(min=v[1], max=v[2]))
           for k, v in OPTIONEN.items()}

    def anmelden(name: str, funktion, schema: dict, antwort=SupportsResponse.OPTIONAL) -> None:
        hass.services.async_register(c.DOMAIN, name, funktion, vol.Schema(schema), supports_response=antwort)

    anmelden("einstellungen", lesen, {}, SupportsResponse.ONLY)
    anmelden("medikament_speichern", speichern, {
        vol.Exclusive("id", "ziel"): cv.string, vol.Exclusive("person", "ziel"): cv.string,
        vol.Optional("bedarf"): cv.boolean,
        vol.Optional("name"): vol.All(cv.string, vol.Length(max=60)),
        vol.Optional("dosierung"): vol.All(cv.string, vol.Length(max=60)),
        vol.Optional("zeiten"): vol.Any(cv.string, [cv.string]), vol.Optional("wochentage"): tage,
        vol.Optional("frueher"): _ganz,
        vol.Optional("verpasst_nach"): vol.All(vol.Coerce(int), vol.Range(min=5, max=1440)),
        vol.Optional("max_tage"): _ganz, vol.Optional("max_tag"): _ganz, vol.Optional("aktiv"): cv.boolean})
    anmelden("medikament_loeschen", loeschen, {vol.Required("id"): cv.string})
    anmelden("messwert_speichern", messwert, {
        vol.Required("person"): cv.string, vol.Required("key"): vol.In(list(METRICS)),
        vol.Optional("erfassen"): cv.boolean, vol.Optional("erinnerung"): cv.boolean,
        vol.Optional("zeit"): cv.time, vol.Optional("wochentage"): tage})
    anmelden("person_speichern", person, {
        vol.Required("person"): cv.string, vol.Optional("optionen"): vol.Schema(opt),
        vol.Optional("geraete"): dienste, vol.Optional("weitergeben_an"): dienste,
        vol.Optional("groesse"): vol.All(vol.Coerce(float), vol.Range(min=c.MIN_HEIGHT, max=c.MAX_HEIGHT))})
