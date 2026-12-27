"""Diagnostics for the Gesundheit+ integration.

Diagnostics files are often pasted into public issues, so everything that
identifies a person (names, Home Assistant user ids, phones) and all health
data (medication names, dosages, height, measured values) is redacted or left
out. Schedules, states, counts and timestamps stay, as they are what is needed
to debug the integration.
"""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.diagnostics import async_redact_data
from homeassistant.const import CONF_ADDRESS
from homeassistant.core import HomeAssistant
from homeassistant.util import dt as dt_util

from . import GesundheitPlusConfigEntry
from .const import (
    CONF_DOSAGE,
    CONF_ESCALATION_SERVICES,
    CONF_HEIGHT,
    CONF_NAME,
    CONF_NOTIFY_SERVICES,
    CONF_PERSON_NAME,
    CONF_USER_ID,
)
from .personen import ist_messgeraet, ist_waage
from .scheduler import ReminderManager

TO_REDACT = {
    # person
    CONF_PERSON_NAME,
    CONF_USER_ID,
    "title",  # config entry and subentry titles are the person / medication name
    "unique_id",  # the HA user id or the slugified person name
    # phones / escalation contacts
    CONF_NOTIFY_SERVICES,
    CONF_ESCALATION_SERVICES,
    # health data
    CONF_NAME,
    CONF_DOSAGE,
    "medication_name",
    CONF_HEIGHT,
    "value",
    CONF_ADDRESS,
}


async def async_get_config_entry_diagnostics(
    hass: HomeAssistant, entry: GesundheitPlusConfigEntry
) -> dict[str, Any]:
    """Return diagnostics for a config entry."""
    if ist_waage(entry):
        # Keine Adresse, keine Werte, keine Rohdaten der Wiegungen
        w = entry.runtime_data
        return {
            "entry": async_redact_data(entry.as_dict(), TO_REDACT),
            "status": w.status,
            "wiegungen": len(w.verlauf),
            "fremd": sum(bool(d.get("fremd")) for d in w.verlauf),
            "profil_vollstaendig": w.profil() is not None,
            "aufgewacht": len(w.aufgewacht),
        }
    if ist_messgeraet(entry):
        g = entry.runtime_data
        return {
            "entry": async_redact_data(entry.as_dict(), TO_REDACT),
            "status": g.status,
            "fehler": g.fehler,
            "modell": g.modell,
            "eintraege_im_geraet": g.anzahl,
            "eintraege": len(g.verlauf),
            "uhr_falsch": g.uhr_falsch,
            "komplett": g.komplett,
            "aufgewacht": len(g.aufgewacht),
        }
    manager = entry.runtime_data
    now = dt_util.utcnow()
    return {
        "entry": async_redact_data(entry.as_dict(), TO_REDACT),
        # Keyed by the (random) subentry id only; no names or dosages.
        "medications": {
            med.id: {
                "times": [t.isoformat() for t in med.times],
                "weekdays": med.weekdays,
                "paused": manager.is_paused(med.id),
                "status": manager.medication_status(med.id, now).value,
                "next_dose": (n.isoformat() if (n := manager.next_dose(med.id, now)) else None),
            }
            for med in manager.medications.values()
        },
        "open_doses": async_redact_data(
            [r.as_dict() for r in manager.history.open_doses()], TO_REDACT
        ),
        "recent_doses": async_redact_data(
            [r.as_dict() for r in manager.history.records()[-50:]], TO_REDACT
        ),
        "measurements": async_redact_data(_measurements(manager, now), TO_REDACT),
        # Counts and limits only; no names, dosages or intake times.
        "on_demand": {
            med.id: {
                "max_days_per_month": med.max_days_per_month,
                "max_per_day": med.max_per_day,
                "intakes_today": tracker.count_today(med.id, now),
                "intakes_month": tracker.count_month(med.id, now),
                "intake_days_month": tracker.days_month(med.id, now),
                "intakes_stored": len(tracker.store.intakes(med.id)),
            }
            for tracker in (manager.on_demand,)
            for med in tracker.medications.values()
        },
    }


def _measurements(manager: ReminderManager, now: datetime) -> dict[str, Any]:
    """Reminder settings and counts per measurement type; no values, no height."""
    body = manager.body
    result: dict[str, Any] = {
        "height_set": body.height is not None,
        "repeat_interval_minutes": (
            body.repeat_interval.total_seconds() / 60 if body.repeat_interval else 0
        ),
    }
    for sub_id, tracked in body.tracked.items():
        key = tracked.metric.key
        latest = body.latest(tracked.metric.main.key)
        state = body.store.reminders.get(key)
        result[key] = {
            "subentry_id": sub_id,
            "reminder_enabled": tracked.reminder_enabled,
            "reminder_time": tracked.reminder_time.isoformat(),
            "weekdays": list(tracked.weekdays),
            "due": body.is_due(sub_id),
            "next_reminder": (n.isoformat() if (n := tracked.next_slot(now)) else None),
            "count": len(body.store.measurements(tracked.metric.main.key)),
            "last_measured": latest.measured_at.isoformat() if latest else None,
            "last_reminder": state.as_dict() if state else None,
        }
    return result
