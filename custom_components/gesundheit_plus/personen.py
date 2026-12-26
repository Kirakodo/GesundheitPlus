"""Personen und Körperwaagen auseinanderhalten: beide sind Einträge derselben Integration."""

from __future__ import annotations

from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.core import HomeAssistant, callback

from .const import ART_WAAGE, CONF_ART, DOMAIN


def ist_waage(entry: ConfigEntry) -> bool:
    return entry.data.get(CONF_ART) == ART_WAAGE


@callback
def personen(hass: HomeAssistant) -> list[ConfigEntry]:
    return [e for e in hass.config_entries.async_entries(DOMAIN) if not ist_waage(e)]


@callback
def geladene_personen(hass: HomeAssistant) -> list[ConfigEntry]:
    return [e for e in personen(hass) if e.state is ConfigEntryState.LOADED]


@callback
def waagen(hass: HomeAssistant) -> list[ConfigEntry]:
    return [e for e in hass.config_entries.async_entries(DOMAIN) if ist_waage(e)]
