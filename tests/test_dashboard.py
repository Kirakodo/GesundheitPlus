"""Tests for the generated dashboard."""

from __future__ import annotations

from typing import Any

from homeassistant.core import HomeAssistant
from pytest_homeassistant_custom_component.common import MockConfigEntry

from custom_components.gesundheit_plus.const import (
    CONF_NOTIFY_SERVICES,
    CONF_PERSON_NAME,
    CONF_USER_ID,
    DOMAIN,
)
from custom_components.gesundheit_plus.dashboard import (
    async_build_dashboard,
    body_url,
)

from .conftest import make_entry

ENTITY_DOMAINS = (
    "sensor.",
    "binary_sensor.",
    "button.",
    "switch.",
    "calendar.",
    "text.",
    "number.",
)


def _entity_ids(node: Any) -> set[str]:
    """All entity ids referenced anywhere in a dashboard config."""
    if isinstance(node, dict):
        return set().union(*(_entity_ids(v) for v in node.values())) if node else set()
    if isinstance(node, list):
        return set().union(*(_entity_ids(v) for v in node)) if node else set()
    if isinstance(node, str) and node.startswith(ENTITY_DOMAINS) and node != "button.press":
        return {node}
    return set()


async def _setup_person(hass: HomeAssistant, user_id: str | None):
    entry = make_entry()
    entry.add_to_hass(hass)
    hass.config_entries.async_update_entry(entry, data={**entry.data, CONF_USER_ID: user_id})
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    return entry


async def test_view_per_person(
    hass: HomeAssistant, berlin, phone_calls, hass_admin_user, hass_read_only_user
) -> None:
    """One view per person, visible to the person and administrators only."""
    hass.config.language = "de"
    await _setup_person(hass, hass_read_only_user.id)

    config = await async_build_dashboard(hass)
    assert config["title"] == "Gesundheit"
    view, manage = config["views"]
    assert view["title"] == "Anna"
    assert view["path"] == "anna"
    visible = [v["user"] for v in view["visible"]]
    assert hass_read_only_user.id in visible
    assert hass_admin_user.id in visible

    # Separate tab to manage medication, same visibility
    assert manage["title"] == "Verwalten"
    assert manage["path"] == "anna-verwalten"
    assert manage["visible"] == view["visible"]
    manage_ids = _entity_ids(manage)
    assert "text.ramipril_einnahmezeiten" in manage_ids
    assert "button.anna_medikament_hinzufugen" in manage_ids
    assert not manage_ids & _entity_ids(view["sections"][-1])  # not in the overview

    referenced = _entity_ids(config)
    assert "button.ramipril_eingenommen" in referenced
    assert "calendar.anna_medikamente" in referenced
    missing = sorted(e for e in referenced if hass.states.get(e) is None)
    assert not missing, missing

    # "Take now" section only while something is due, button presses the right entity
    now_section = view["sections"][0]
    assert now_section["visibility"][0]["entity"] == "binary_sensor.anna_medikament_fallig"
    taken_tile = next(c for c in now_section["cards"] if "tap_action" in c)
    assert taken_tile["tap_action"]["target"]["entity_id"] == "button.ramipril_eingenommen"
    assert taken_tile["visibility"][0]["entity"] == "binary_sensor.ramipril_fallig"


async def test_no_persons_message(hass: HomeAssistant) -> None:
    """Without persons the dashboard explains how to start."""
    config = await async_build_dashboard(hass)
    assert "Gesundheit+" in config["views"][0]["cards"][0]["content"]


async def test_websocket_only_own_views(
    hass: HomeAssistant,
    berlin,
    phone_calls,
    hass_ws_client,
    hass_admin_user,
    hass_read_only_user,
    hass_read_only_access_token,
) -> None:
    """The strategy gets the views; users only see their own person, admins all."""
    await _setup_person(hass, hass_admin_user.id)
    admin = await hass_ws_client(hass)
    await admin.send_json_auto_id({"type": "gesundheit_plus/dashboard"})
    assert len((await admin.receive_json())["result"]["views"]) == 2

    other = await hass_ws_client(hass, hass_read_only_access_token)
    await other.send_json_auto_id({"type": "gesundheit_plus/dashboard"})
    assert (await other.receive_json())["result"]["views"] == []


async def test_websocket_update(hass: HomeAssistant, berlin, phone_calls, hass_ws_client) -> None:
    """An open dashboard hears about reloads, e.g. after adding a medication."""
    entry = await _setup_person(hass, None)
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "gesundheit_plus/dashboard/subscribe"})
    assert (await client.receive_json())["success"]
    assert await hass.config_entries.async_reload(entry.entry_id)
    assert (await client.receive_json())["type"] == "event"


async def test_reminder_link(hass: HomeAssistant, berlin, phone_calls, hass_ws_client) -> None:
    """The link in measurement reminders uses the dashboard path from the options."""
    hass.config.language = "de"
    entry = await _setup_person(hass, None)
    assert body_url(hass, entry.entry_id) == "/gesundheit-plus/anna-koerper"
    hass.config_entries.async_update_entry(entry, options={"dashboard": "mein-dash"})
    await hass.async_block_till_done()
    assert body_url(hass, entry.entry_id) == "/mein-dash/anna-koerper"
    # cards on other dashboards use the same path
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "gesundheit_plus/quellen"})
    assert (await client.receive_json())["result"]["personen"][0]["dashboard"] == "mein-dash"


def _cards(config: dict) -> list[dict]:
    """All cards of all views and sections."""
    return [
        card
        for view in config["views"]
        for section in view.get("sections", [])
        for card in section["cards"]
    ]


async def test_person_without_medication(hass: HomeAssistant, berlin, phone_calls) -> None:
    """Without medication (adherence unknown) no card may show an error."""
    entry = MockConfigEntry(
        domain=DOMAIN,
        title="Anna",
        unique_id="anna",
        data={CONF_PERSON_NAME: "Anna", CONF_USER_ID: None, CONF_NOTIFY_SERVICES: []},
    )
    entry.add_to_hass(hass)
    assert await hass.config_entries.async_setup(entry.entry_id)
    await hass.async_block_till_done()
    assert hass.states.get("sensor.anna_adherence_7_days").state == "unknown"

    config = await async_build_dashboard(hass)
    cards = _cards(config)
    # Gauges and the statistics graph only appear once there is a number
    for card in cards:
        if card["type"] in ("gauge", "statistics-graph"):
            assert card["visibility"][0]["condition"] == "numeric_state", card
    # ... the summary is left out without medication, the hint says how to add one
    assert not any(c["type"] == "gauge" for c in cards)
    assert any(c["type"] == "markdown" and "No medication yet" in c["content"] for c in cards)
    # no card refers to an entity that does not exist
    missing = sorted(e for e in _entity_ids(config) if hass.states.get(e) is None)
    assert not missing, missing
