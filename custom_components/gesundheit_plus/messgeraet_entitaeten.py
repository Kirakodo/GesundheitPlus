"""Sensoren und Knopf des Blutmessgeräts."""

from __future__ import annotations

from datetime import datetime
from typing import Any

from homeassistant.components.button import ButtonEntity
from homeassistant.components.sensor import SensorDeviceClass, SensorEntity, SensorStateClass
from homeassistant.const import EntityCategory
from homeassistant.core import callback
from homeassistant.helpers.device_registry import CONNECTION_BLUETOOTH, DeviceInfo
from homeassistant.helpers.dispatcher import async_dispatcher_connect
from homeassistant.helpers.entity import Entity

from .const import DOMAIN
from .messgeraet import SIGNAL, Messgeraet, wert
from .messgeraet_protokoll import ARTEN, MAHLZEIT, Art
from .metrics import FIELDS


def sensoren(geraet: Messgeraet) -> list[SensorEntity]:
    return [*(BlutwertSensor(geraet, art) for art in ARTEN.values()), GelesenSensor(geraet), StatusSensor(geraet)]


def knoepfe(geraet: Messgeraet) -> list[ButtonEntity]:
    return [LesenKnopf(geraet)]


class MessgeraetEntity(Entity):
    _attr_has_entity_name = True
    _attr_should_poll = False

    def __init__(self, geraet: Messgeraet, key: str) -> None:
        self.geraet = geraet
        self._attr_unique_id = f"{geraet.adresse}_{key}"
        self._attr_translation_key = f"messgeraet_{key}"
        self._attr_device_info = DeviceInfo(
            identifiers={(DOMAIN, geraet.adresse)},
            connections={(CONNECTION_BLUETOOTH, geraet.adresse)},
            translation_key="messgeraet",
            manufacturer="FORA",
            model="FORA 6 Connect (GD82)",
        )

    async def async_added_to_hass(self) -> None:
        self.async_on_remove(
            async_dispatcher_connect(self.hass, SIGNAL.format(self.geraet.entry.entry_id), self._neu)
        )

    @callback
    def _neu(self) -> None:
        self.async_write_ha_state()


class BlutwertSensor(MessgeraetEntity, SensorEntity):
    _attr_state_class = SensorStateClass.MEASUREMENT

    def __init__(self, geraet: Messgeraet, art: Art) -> None:
        super().__init__(geraet, art.key)
        self.art = art
        feld = FIELDS[art.key]
        self._attr_native_unit_of_measurement = feld.unit
        self._attr_device_class = feld.sensor_device_class
        self._attr_suggested_display_precision = feld.decimals

    @property
    def native_value(self) -> float | None:
        d = self.geraet.letzter(self.art.key)
        return wert(d) if d else None

    @property
    def extra_state_attributes(self) -> dict[str, Any] | None:
        d = self.geraet.letzter(self.art.key)
        if d is None:
            return None
        return {
            "gemessen": d["zeit"],
            "mahlzeit": MAHLZEIT.get(d["kategorie"]),
            "rohwert": d["roh"],
            "umrechnung_belegt": self.art.belegt,
        }


class GelesenSensor(MessgeraetEntity, SensorEntity):
    _attr_device_class = SensorDeviceClass.TIMESTAMP

    def __init__(self, geraet: Messgeraet) -> None:
        super().__init__(geraet, "gelesen")

    @property
    def native_value(self) -> datetime | None:
        return datetime.fromisoformat(self.geraet.gelesen) if self.geraet.gelesen else None


class StatusSensor(MessgeraetEntity, SensorEntity):
    _attr_device_class = SensorDeviceClass.ENUM
    _attr_options = ["bereit", "verbinde", "liest", "fehler", "uhr_falsch"]  # noqa: RUF012
    _attr_entity_category = EntityCategory.DIAGNOSTIC
    _unrecorded_attributes = frozenset({"letzte_frames", "aufgewacht"})

    def __init__(self, geraet: Messgeraet) -> None:
        super().__init__(geraet, "status")

    @property
    def native_value(self) -> str:
        g = self.geraet
        return "uhr_falsch" if g.status == "bereit" and g.uhr_falsch else g.status

    @property
    def extra_state_attributes(self) -> dict[str, Any]:
        g = self.geraet
        return {"adresse": g.adresse, "modell": g.modell, "eintraege_im_geraet": g.anzahl, "fehler": g.fehler,
                "aufgewacht": g.aufgewacht, "uhr_gestellt": g.uhr_gestellt,
                "letzte_frames": g.letzte_frames[-40:]}


class LesenKnopf(MessgeraetEntity, ButtonEntity):
    def __init__(self, geraet: Messgeraet) -> None:
        super().__init__(geraet, "lesen")

    async def async_press(self) -> None:
        self.geraet.jetzt_lesen()
