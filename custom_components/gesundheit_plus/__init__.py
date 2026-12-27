"""Gesundheit+: Medikamente, Erinnerungen, Dosisverlauf und Körperwerte.

Eigene Fassung auf Grundlage von "Health Tracker" (pill_reminder 1.1.0, github.com/grexha/pill-reminder).
Zusätzlich: Dosisverlauf (verlauf.py), Körperwaage (waage.py), Blutmessgerät (messgeraet.py),
Schmerz-Tagebuch (schmerz.py), Schalter für Handy-Nachrichten (app_schalter.py) und eigene Karten (karten.py).
"""

from __future__ import annotations

from typing import Any

from homeassistant.config_entries import ConfigEntry
from homeassistant.const import Platform
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers import (
    config_validation as cv,
    device_registry as dr,
    entity_registry as er,
)
from homeassistant.helpers.typing import ConfigType

from .const import CONF_APP_AN, CONF_HEIGHT, CONF_METRIC, CONF_PERSON_NAME, DOMAIN, SUBENTRY_MEASUREMENT
from .dashboard import async_setup_dashboard, async_update_dashboard
from .einstellungen import async_setup_einstellungen
from .history import DoseHistory
from .intakes import IntakeStore
from .karten import async_setup_karten
from .measurements import MeasurementStore
from .messgeraet import (
    PLATTFORMEN as MESSGERAET_PLATTFORMEN,
    Messgeraet,
    async_setup_messgeraet,
    speicher as messgeraet_speicher,
)
from .personen import ist_messgeraet, ist_waage, personen
from .plan import angaben_loeschen, async_setup_plan
from .scheduler import ReminderManager
from .schmerz import async_setup_schmerz, speicher as schmerz_speicher
from .services import async_setup_services
from .verlauf import async_setup_verlauf, async_verlauf_loeschen
from .waage import PLATTFORMEN as WAAGE_PLATTFORMEN, Waage, async_setup_waage, speicher as waage_speicher

PLATFORMS: list[Platform] = [
    Platform.BINARY_SENSOR,
    Platform.BUTTON,
    Platform.CALENDAR,
    Platform.NUMBER,
    Platform.SELECT,
    Platform.SENSOR,
    Platform.SWITCH,
    Platform.TEXT,
    Platform.TIME,
]

# Person entities that only exist while the person tracks a measurement
BODY_PERSON_ENTITIES = ("height", "bmi", "bmi_category", "whtr", "whtr_category")

CONFIG_SCHEMA = cv.config_entry_only_config_schema(DOMAIN)

type GesundheitPlusConfigEntry = ConfigEntry[ReminderManager]


def config_signature(entry: ConfigEntry) -> tuple[Any, ...]:
    """Everything that needs a reload when changed.

    The height, the app switch and the reminder settings of a measurement are applied without
    a reload, so editing them in the dashboard is instant.
    """
    subentries = []
    for sub_id, sub in entry.subentries.items():
        if sub.subentry_type == SUBENTRY_MEASUREMENT:
            subentries.append((sub_id, sub.subentry_type, sub.data.get(CONF_METRIC)))
        else:
            subentries.append(
                (sub_id, sub.subentry_type, sub.title, repr(sorted(sub.data.items())))
            )
    return (
        repr(sorted((k, v) for k, v in entry.data.items() if k != CONF_HEIGHT)),
        repr(sorted((k, v) for k, v in entry.options.items() if k != CONF_APP_AN)),
        frozenset(subentries),
    )


async def async_setup(hass: HomeAssistant, config: ConfigType) -> bool:
    """Register the integration's services."""
    async_setup_services(hass)
    await async_setup_verlauf(hass)
    async_setup_einstellungen(hass)
    async_setup_plan(hass)
    async_setup_schmerz(hass)
    async_setup_waage(hass)
    async_setup_messgeraet(hass)
    async_setup_dashboard(hass)
    await async_setup_karten(hass)
    return True


async def async_setup_entry(hass: HomeAssistant, entry: GesundheitPlusConfigEntry) -> bool:
    """Set up one person, one scale or one blood meter."""
    if ist_waage(entry):
        return await _geraet_starten(hass, entry, Waage(hass, entry), WAAGE_PLATTFORMEN)
    if ist_messgeraet(entry):
        return await _geraet_starten(hass, entry, Messgeraet(hass, entry), MESSGERAET_PLATTFORMEN)
    manager = ReminderManager(hass, entry)
    if manager.schmerz:
        await manager.schmerz.laden()
    await manager.async_start()
    entry.runtime_data = manager
    manager.signature = config_signature(entry)

    person_device = dr.async_get(hass).async_get_or_create(
        config_entry_id=entry.entry_id,
        identifiers={(DOMAIN, entry.entry_id)},
        name=entry.data[CONF_PERSON_NAME],
        manufacturer="Gesundheit+",
        model="Person",
        entry_type=dr.DeviceEntryType.SERVICE,
    )
    manager.person_device_id = person_device.id
    manager.body.person_device_id = person_device.id
    if not manager.body.enabled:
        _remove_body_person_entities(hass, entry)

    await hass.config_entries.async_forward_entry_setups(entry, PLATFORMS)
    entry.async_on_unload(entry.add_update_listener(_async_update_listener))
    async_update_dashboard(hass)
    return True


async def _geraet_starten(
    hass: HomeAssistant, entry: ConfigEntry, geraet: Waage | Messgeraet, plattformen: list[Platform]
) -> bool:
    await geraet.laden()
    entry.runtime_data = geraet
    await hass.config_entries.async_forward_entry_setups(entry, plattformen)
    geraet.starten()
    entry.async_on_unload(entry.add_update_listener(_geraet_neu_laden))
    return True


async def _geraet_neu_laden(hass: HomeAssistant, entry: ConfigEntry) -> None:
    await hass.config_entries.async_reload(entry.entry_id)


@callback
def _remove_body_person_entities(hass: HomeAssistant, entry: ConfigEntry) -> None:
    """Height, BMI, ... are left over after the last measurement was removed."""
    registry = er.async_get(hass)
    for key in BODY_PERSON_ENTITIES:
        for domain in ("number", "sensor"):
            if entity_id := registry.async_get_entity_id(domain, DOMAIN, f"{entry.entry_id}_{key}"):
                registry.async_remove(entity_id)


async def _async_update_listener(hass: HomeAssistant, entry: GesundheitPlusConfigEntry) -> None:
    """Reload for medications, options and structure; apply body settings in place."""
    manager = entry.runtime_data
    if config_signature(entry) != manager.signature:
        await hass.config_entries.async_reload(entry.entry_id)
    else:
        manager.body.async_apply_settings()


async def async_unload_entry(hass: HomeAssistant, entry: GesundheitPlusConfigEntry) -> bool:
    """Unload a person or a scale."""
    if ist_waage(entry):
        entry.runtime_data.stoppen()
        return await hass.config_entries.async_unload_platforms(entry, WAAGE_PLATTFORMEN)
    if ist_messgeraet(entry):
        entry.runtime_data.stoppen()
        return await hass.config_entries.async_unload_platforms(entry, MESSGERAET_PLATTFORMEN)
    unloaded = await hass.config_entries.async_unload_platforms(entry, PLATFORMS)
    if unloaded:
        await entry.runtime_data.async_stop()
        # Refresh open dashboards (the person's view disappears while unloaded).
        async_update_dashboard(hass)
    return unloaded


async def async_remove_entry(hass: HomeAssistant, entry: GesundheitPlusConfigEntry) -> None:
    """Delete stored doses, measurements and intakes when a person is removed."""
    if ist_waage(entry):
        await waage_speicher(hass, entry.entry_id).async_remove()
        return
    if ist_messgeraet(entry):
        await messgeraet_speicher(hass, entry.entry_id).async_remove()
        return
    await schmerz_speicher(hass, entry.entry_id).async_remove()
    await DoseHistory(hass, entry.entry_id).async_remove()
    await MeasurementStore(hass, entry.entry_id).async_remove()
    await IntakeStore(hass, entry.entry_id).async_remove()
    await angaben_loeschen(hass, entry.entry_id)
    if not [e for e in personen(hass) if e.entry_id != entry.entry_id]:
        await async_verlauf_loeschen(hass)  # gilt für alle Personen gemeinsam
    async_update_dashboard(hass)
