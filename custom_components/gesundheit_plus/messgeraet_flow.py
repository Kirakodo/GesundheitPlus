"""Einrichtung und Optionen des Blutmessgeräts."""

from __future__ import annotations

from typing import Any

from homeassistant.components.bluetooth import BluetoothServiceInfoBleak, async_discovered_service_info
from homeassistant.config_entries import ConfigFlow, ConfigFlowResult, OptionsFlow
from homeassistant.const import CONF_ADDRESS
from homeassistant.helpers import selector as s
import voluptuous as vol

from .const import ART_MESSGERAET, CONF_ART
from .messgeraet import OPT_PERSON
from .messgeraet_protokoll import BLUTZUCKER_DIENST, HERSTELLER, NAME_ANFANG
from .personen import personen

TITEL = "FORA 6 Connect"


def erkannt(info: BluetoothServiceInfoBleak) -> bool:
    if (info.name or "").upper().startswith(NAME_ANFANG):
        return True
    # Beim passiven Empfang fehlt der Name, er steht nur in der Antwort auf eine Nachfrage
    return info.address.upper().startswith(HERSTELLER) and BLUTZUCKER_DIENST in info.service_uuids


class MessgeraetSchritte(ConfigFlow):
    """Schritte des Einrichtungsdialogs, die nur das Blutmessgerät betreffen."""

    _messgeraet: str | None = None

    def _messgeraet_anlegen(self, adresse: str) -> ConfigFlowResult:
        alle = personen(self.hass)
        return self.async_create_entry(
            title=TITEL,
            data={CONF_ART: ART_MESSGERAET, CONF_ADDRESS: adresse},
            options={OPT_PERSON: alle[0].entry_id} if len(alle) == 1 else {},
        )

    async def _messgeraet_gefunden(self, info: BluetoothServiceInfoBleak) -> ConfigFlowResult:
        await self.async_set_unique_id(info.address)
        self._abort_if_unique_id_configured()
        self._messgeraet = info.address
        self.context["title_placeholders"] = {"name": f"{TITEL} {info.address}"}
        return await self.async_step_messgeraet_bestaetigen()

    async def async_step_messgeraet_bestaetigen(
        self, user_input: dict[str, Any] | None = None
    ) -> ConfigFlowResult:
        assert self._messgeraet is not None
        if user_input is not None:
            return self._messgeraet_anlegen(self._messgeraet)
        self._set_confirm_only()
        return self.async_show_form(
            step_id="messgeraet_bestaetigen", description_placeholders={"adresse": self._messgeraet}
        )

    async def async_step_messgeraet(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            adresse = user_input[CONF_ADDRESS].strip().upper()
            await self.async_set_unique_id(adresse, raise_on_progress=False)
            self._abort_if_unique_id_configured()
            return self._messgeraet_anlegen(adresse)
        vorhanden = self._async_current_ids()
        gefunden = {
            i.address: f"{i.address} ({i.rssi} dBm)"
            for i in async_discovered_service_info(self.hass, connectable=False)
            if i.address not in vorhanden and erkannt(i)
        }
        return self.async_show_form(
            step_id="messgeraet",
            data_schema=vol.Schema({vol.Required(CONF_ADDRESS): vol.In(gefunden) if gefunden else str}),
        )


class MessgeraetOptionen(OptionsFlow):
    async def async_step_init(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        return await self.async_step_messgeraet(user_input)

    async def async_step_messgeraet(self, user_input: dict[str, Any] | None = None) -> ConfigFlowResult:
        if user_input is not None:
            return self.async_create_entry(data=user_input)
        wahl = [s.SelectOptionDict(value=e.entry_id, label=e.title) for e in personen(self.hass)]
        schema = vol.Schema(
            {
                vol.Optional(OPT_PERSON): s.SelectSelector(
                    s.SelectSelectorConfig(options=wahl, mode=s.SelectSelectorMode.DROPDOWN)
                )
            }
        )
        return self.async_show_form(
            step_id="messgeraet",
            data_schema=self.add_suggested_values_to_schema(schema, self.config_entry.options),
        )
