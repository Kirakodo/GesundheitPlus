"""Schalter der Person: Medikamenten-Erinnerungen ans eigene Handy anhalten.

Der Schalter wirkt nur auf die Benachrichtigungsdienste der Person selbst. Erinnerungen ans Messen,
Nachrichten an Vertrauenspersonen und das Entfernen alter Nachrichten gehen immer durch.
"""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry
from homeassistant.core import HomeAssistant, callback
from homeassistant.helpers.dispatcher import async_dispatcher_send

from .const import CONF_APP_AN, CONF_NOTIFY_SERVICES, signal_update


class AppSchalter:
    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self.hass = hass
        self.entry = entry

    @property
    def an(self) -> bool:
        return bool(self.entry.options.get(CONF_APP_AN, True))

    @callback
    def schalten(self, an: bool) -> None:
        self.hass.config_entries.async_update_entry(self.entry, options={**self.entry.options, CONF_APP_AN: an})
        async_dispatcher_send(self.hass, signal_update(self.entry.entry_id))

    def erlaubt(self, dienst: str) -> bool:
        """Darf eine Medikamenten-Nachricht an diesen Dienst?"""
        return self.an or dienst not in self.entry.data.get(CONF_NOTIFY_SERVICES, [])
