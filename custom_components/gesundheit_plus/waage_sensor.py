"""Sensoren der Körperwaage."""
from __future__ import annotations

from homeassistant.components.sensor import (
    SensorDeviceClass,
    SensorEntity,
    SensorEntityDescription,
    SensorStateClass,
)
from homeassistant.const import PERCENTAGE, EntityCategory, UnitOfMass
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.device_registry import CONNECTION_BLUETOOTH, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity_platform import AddEntitiesCallback
from homeassistant.util import dt as dt_util

from .const import DOMAIN
from .waage import SIGNAL

M = SensorStateClass.MEASUREMENT
KG = dict(native_unit_of_measurement=UnitOfMass.KILOGRAMS, device_class=SensorDeviceClass.WEIGHT, state_class=M)

def _wert(key: str, stellen: int, icon: str, **mehr) -> SensorEntityDescription:
    return SensorEntityDescription(
        key=key, translation_key=f"waage_{key}", suggested_display_precision=stellen, icon=icon, **mehr
    )


PROZENT = dict(native_unit_of_measurement=PERCENTAGE, state_class=M)
BESCHREIBUNGEN = (
    _wert("gewicht", 2, "mdi:weight-kilogram", **KG),
    _wert("bmi", 1, "mdi:human", native_unit_of_measurement="kg/m²", state_class=M),
    _wert("korperfett", 1, "mdi:water-percent", **PROZENT),
    _wert("fettmasse", 1, "mdi:weight-kilogram", **KG),
    _wert("fettfreie_masse", 1, "mdi:weight-kilogram", **KG),
    _wert("korperwasser", 1, "mdi:water", **PROZENT),
    _wert("muskelmasse", 1, "mdi:arm-flex", **KG),
    _wert("knochenmasse", 1, "mdi:bone", **KG),
    _wert("viszeralfett", 0, "mdi:stomach", state_class=M),
    _wert("grundumsatz", 0, "mdi:fire", native_unit_of_measurement="kcal", state_class=M),
    _wert(
        "impedanz",
        0,
        "mdi:omega",
        native_unit_of_measurement="Ω",
        state_class=M,
        entity_category=EntityCategory.DIAGNOSTIC,
    ),
    SensorEntityDescription(
        key="zeit",
        translation_key="waage_zeit",
        device_class=SensorDeviceClass.TIMESTAMP,
        icon="mdi:scale-bathroom",
    ),
    SensorEntityDescription(
        key="status",
        translation_key="waage_status",
        icon="mdi:bluetooth",
        entity_category=EntityCategory.DIAGNOSTIC,
    ),
)


async def async_setup_entry(hass: HomeAssistant, entry, async_add_entities: AddEntitiesCallback) -> None:
    waage = entry.runtime_data
    async_add_entities(WaagenSensor(waage, b) for b in BESCHREIBUNGEN)


class WaagenSensor(SensorEntity):
    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, waage, beschreibung: SensorEntityDescription) -> None:
        self.waage = waage
        self.entity_description = beschreibung
        self._attr_unique_id = f"{waage.adresse}_{beschreibung.key}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, waage.adresse)},
            connections={(CONNECTION_BLUETOOTH, waage.adresse)},
            translation_key="waage",
            manufacturer="RUNSTAR / Fitdays",
            model="AC-27-Körperfettwaage",
        )

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(async_dispatcher_connect(
            self.hass, SIGNAL.format(self.waage.entry.entry_id), self._neu))

    @callback
    def _neu(self) -> None:
        self.async_write_ha_state()

    @property
    def native_value(self):
        k = self.entity_description.key
        if k == "status":
            return self.waage.status
        v = self.waage.daten.get(k)
        if k == "zeit" and v:
            return dt_util.parse_datetime(v)
        return v

    @property
    def extra_state_attributes(self):
        k = self.entity_description.key
        d = self.waage.daten
        if k == "zeit":
            return {x: d.get(x) for x in ("gewicht_quelle", "berechnung", "algorithmus", "impedanz_roh",
                                          "korperfett_formel", "fett_korrektur",
                                          "groesse_cm", "alter", "geschlecht")}
        if k == "status":
            return {"adresse": self.waage.adresse, "aufgewacht": self.waage.aufgewacht,
                    "letzte_frames": self.waage.letzte_frames[-40:]}
        return None
