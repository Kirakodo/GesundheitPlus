"""Karten und Dashboard-Strategie ausliefern. Fremde Ressourcen und Dashboards bleiben unberührt."""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from homeassistant.components.frontend import add_extra_js_url
from homeassistant.components.http import StaticPathConfig
from homeassistant.core import HomeAssistant

PFAD = "/gesundheit_plus_karten"
DATEI = "gesundheit-plus.js"
ORDNER = Path(__file__).parent


def _kennung() -> str:
    """Version und Fingerabdruck aller Kartendateien: nach jedem Update lädt der Browser neu."""
    version = json.loads((ORDNER / "manifest.json").read_text(encoding="utf-8"))["version"]
    summe = hashlib.sha256()
    for datei in sorted((ORDNER / "www").glob("*.js")):
        summe.update(datei.read_bytes())
    return f"{version}-{summe.hexdigest()[:8]}"


async def async_setup_karten(hass: HomeAssistant) -> None:
    if "frontend" not in hass.config.components:
        return
    kennung = await hass.async_add_executor_job(_kennung)
    await hass.http.async_register_static_paths([StaticPathConfig(PFAD, str(ORDNER / "www"), False)])
    add_extra_js_url(hass, f"{PFAD}/{DATEI}?v={kennung}")
