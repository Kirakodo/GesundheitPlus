"""Wirkstoff und Handelsname eines Medikaments, für Nachrichten, Ereignisse, Kalender und Ansichten.

Gespeichert sind sie nur einmal, bei den Angaben für den Medikationsplan (plan.py, Dienst plan_angaben).
"""
from __future__ import annotations

from typing import TYPE_CHECKING

from homeassistant.core import HomeAssistant
from homeassistant.util.hass_dict import HassKey

from .const import DOMAIN

if TYPE_CHECKING:
    from .verlauf import Verlauf

VERLAUF: HassKey[Verlauf] = HassKey(f"{DOMAIN}_verlauf")
BEDARF = " (bei Bedarf)"


def stoff(hass: HomeAssistant, entry_id: str, name: str, bedarf: bool = False) -> dict[str, str]:
    """'zusatz' ist der Text neben dem Namen: Wirkstoff und Handelsname, ohne den Namen zu wiederholen."""
    v = hass.data.get(VERLAUF)
    a = v.angaben.get(entry_id, {}).get("medis", {}).get(name + BEDARF if bedarf else name, {}) if v else {}
    teile: list[str] = []
    for t in (a.get("wirkstoff", ""), a.get("handelsname", "")):
        if t and t.casefold() not in {name.casefold(), *(x.casefold() for x in teile)}:
            teile.append(t)
    return {"wirkstoff": a.get("wirkstoff", ""), "handelsname": a.get("handelsname", ""), "zusatz": " · ".join(teile)}
