"""Einrichtung und Optionen der Körperwaage."""

from __future__ import annotations

from typing import Any

from homeassistant.components.bluetooth import (
    BluetoothServiceInfoBleak,
    async_discovered_service_info,
)
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.const import CONF_ADDRESS
from homeassistant.helpers import selector as s
import voluptuous as vol

from . import waage as w, waage_protokoll as P
from .const import ART_WAAGE, CONF_ART
from .personen import personen

TITEL = "Körperwaage"


def erkannt(info: BluetoothServiceInfoBleak) -> bool:
    daten = info.manufacturer_data.get(P.FIRMEN_ID)
    if daten is None:
        return False
    eigen = info.address.replace(":", "").upper()
    if len(daten) >= 6 and bytes(daten[:6])[::-1].hex().upper() == eigen:
        return True
    return P.DIENST in [u.lower() for u in info.service_uuids]


class WaageSchritte(ConfigFlow):
    """Schritte des Einrichtungsdialogs, die nur die Waage betreffen."""

    _info: BluetoothServiceInfoBleak | None = None

    def _optionen(self) -> dict[str, Any]:
        """Bei nur einer Person ist klar, wessen Gewicht es ist."""
        alle = personen(self.hass)
        return {w.OPT_PERSON: alle[0].entry_id} if len(alle) == 1 else {}

    def _anlegen(self, adresse: str) -> ConfigFlowResult:
        return self.async_create_entry(
            title=TITEL, data={CONF_ART: ART_WAAGE, CONF_ADDRESS: adresse}, options=self._optionen()
        )

    async def async_step_bluetooth(self, discovery_info: BluetoothServiceInfoBleak) -> ConfigFlowResult:
        if not erkannt(discovery_info):
            return self.async_abort(reason="not_supported")
        await self.async_set_unique_id(discovery_info.address)
        self._abort_if_unique_id_configured()
        self._info = discovery_info
        self.context["title_placeholders"] = {"name": f"{TITEL} {discovery_info.address}"}
        return await self.async_step_waage_bestaetigen()

    async def async_step_waage_bestaetigen(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        assert self._info is not None
        if user_input is not None:
            return self._anlegen(self._info.address)
        self._set_confirm_only()
        return self.async_show_form(
            step_id="waage_bestaetigen", description_placeholders={"adresse": self._info.address}
        )

    async def async_step_waage(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            adresse = user_input[CONF_ADDRESS].strip().upper()
            await self.async_set_unique_id(adresse, raise_on_progress=False)
            self._abort_if_unique_id_configured()
            return self._anlegen(adresse)
        vorhanden = self._async_current_ids()
        gefunden = {
            i.address: f"{i.address} ({i.rssi} dBm)"
            for i in async_discovered_service_info(self.hass, connectable=False)
            if i.address not in vorhanden and erkannt(i)
        }
        # Schläft die Waage, lässt sich die Adresse von Hand eintragen
        return self.async_show_form(
            step_id="waage",
            data_schema=vol.Schema({vol.Required(CONF_ADDRESS): vol.In(gefunden) if gefunden else str}),
        )


def _entitaet(*domains: str) -> s.EntitySelector:
    return s.EntitySelector(s.EntitySelectorConfig(domain=list(domains)))


def _zahl(lo: float, hi: float, schritt: float, einheit: str) -> s.NumberSelector:
    return s.NumberSelector(
        s.NumberSelectorConfig(
            min=lo, max=hi, step=schritt, unit_of_measurement=einheit, mode=s.NumberSelectorMode.BOX
        )
    )


class WaageOptionen(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return await self.async_step_waage(user_input)

    async def async_step_waage(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        wahl = [s.SelectOptionDict(value=e.entry_id, label=e.title) for e in personen(self.hass)]
        schema = vol.Schema(
            {
                vol.Optional(w.OPT_PERSON): s.SelectSelector(
                    s.SelectSelectorConfig(options=wahl, mode=s.SelectSelectorMode.DROPDOWN)
                ),
                vol.Optional(w.OPT_GROESSE): _entitaet("number", "input_number", "sensor"),
                vol.Optional(w.OPT_GEBURTSDATUM): _entitaet(
                    "input_datetime", "date", "input_number", "sensor", "number"
                ),
                vol.Optional(w.OPT_GESCHLECHT): _entitaet("input_select", "select", "sensor", "input_text"),
                vol.Optional(w.OPT_FETT_KORREKTUR, default=0.0): _zahl(-15, 15, 0.1, "%-Pkt."),
                vol.Optional(w.OPT_FREMD_AB, default=w.FREMD_AB_STANDARD): _zahl(0, 50, 0.5, "kg"),
            }
        )
        return self.async_show_form(
            step_id="waage",
            data_schema=self.add_suggested_values_to_schema(schema, self.config_entry.options),
        )
