"""Waage, Schmerz-Tagebuch, App-Schalter, Karten und spurloses Entfernen."""

from __future__ import annotations

from datetime import timedelta
import json
from pathlib import Path
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers.service_info.bluetooth import BluetoothServiceInfo
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import (
    MockConfigEntry,
    async_fire_time_changed,
    async_mock_service,
)

from custom_components.gesundheit_plus import karten, waage as waage_modul, waage_protokoll as P
from custom_components.gesundheit_plus.const import DOMAIN
from custom_components.gesundheit_plus.notifier import expand_service
from custom_components.gesundheit_plus.waage import Sitzung

from .body.conftest import metric_subentry
from .conftest import MED_ID, local, make_entry, setup

ADRESSE = "AA:BB:CC:DD:EE:FF"
WERBUNG = BluetoothServiceInfo(
    name="Scale",
    address=ADRESSE,
    rssi=-60,
    manufacturer_data={P.FIRMEN_ID: bytes.fromhex("AABBCCDDEEFF")[::-1] + b"\x00"},
    service_data={},
    service_uuids=[],
    source="local",
)


def _person(**optionen) -> MockConfigEntry:
    e = make_entry(optionen)
    return MockConfigEntry(
        domain=DOMAIN,
        title="Anna",
        unique_id="anna",
        data=dict(e.data),
        options=optionen,
        subentries_data=[
            *[s.as_dict() for s in e.subentries.values()],
            metric_subentry("sub_weight", "weight", [0, 1, 2, 3, 4, 5, 6]),
        ],
    )


async def _waage(hass: HomeAssistant, person: MockConfigEntry | None = None) -> MockConfigEntry:
    e = MockConfigEntry(
        domain=DOMAIN,
        title="Waage",
        unique_id=ADRESSE,
        data={"art": "waage", "address": ADRESSE},
        options={"person": person.entry_id} if person else {},
    )
    await setup(hass, e)
    return e


async def _wiegen(waage: MockConfigEntry, kg: float, profil: P.Profil | None = None) -> None:
    s = Sitzung()
    s.impedanz_roh = 5000 if profil else None
    await waage.runtime_data._speichern(kg, "eingerastet", s, profil)


def _gewichte(person: MockConfigEntry) -> list[float]:
    return [m.value for m in person.runtime_data.body.store.measurements("weight")]


async def _dienst(hass: HomeAssistant, name: str, **daten):
    return await hass.services.async_call(DOMAIN, name, daten, blocking=True, return_response=True)


# ------------------------------------------------------------------ Waage


@pytest.mark.usefixtures("enable_bluetooth")
async def test_waage_erkannt_und_eingerichtet(hass: HomeAssistant, berlin, phone_calls) -> None:
    person = _person()
    await setup(hass, person)
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "bluetooth"}, data=WERBUNG)
    assert (r["type"], r["step_id"]) == (FlowResultType.FORM, "waage_bestaetigen")
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {})
    await hass.async_block_till_done()
    assert r["type"] is FlowResultType.CREATE_ENTRY
    assert r["options"] == {"person": person.entry_id}  # einzige Person
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "bluetooth"}, data=WERBUNG)
    assert r["reason"] == "already_configured"


@pytest.mark.usefixtures("enable_bluetooth")
async def test_wiegung_landet_einmal_bei_der_person(hass: HomeAssistant, berlin, phone_calls) -> None:
    person = _person()
    await setup(hass, person)
    waage = await _waage(hass, person)
    ereignisse = []
    hass.bus.async_listen("gesundheit_plus_wiegung", lambda e: ereignisse.append(e.data))
    await _wiegen(waage, 70.24, P.Profil(175, 40, False))
    await hass.async_block_till_done()
    assert _gewichte(person) == [70.24]
    assert len(ereignisse) == 1
    assert "offen" not in ereignisse[0]
    # Eine bestehende Automation, die dieselbe Wiegung noch einmal einträgt, erzeugt keinen zweiten Wert
    await hass.services.async_call(
        DOMAIN,
        "add_measurement",
        {"config_entry_id": person.entry_id, "metric": "weight", "value": 70.2},
        blocking=True,
    )
    assert _gewichte(person) == [70.24]


@pytest.mark.usefixtures("enable_bluetooth")
async def test_wiegung_wartet_auf_die_person(hass: HomeAssistant, berlin, phone_calls) -> None:
    person = _person()
    await setup(hass, person)
    waage = await _waage(hass, person)
    await hass.config_entries.async_unload(person.entry_id)
    await _wiegen(waage, 70)
    await hass.config_entries.async_setup(person.entry_id)
    berlin.tick(timedelta(minutes=2))
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()
    assert _gewichte(person) == [70]


@pytest.mark.usefixtures("enable_bluetooth")
async def test_fremde_wiegung(hass: HomeAssistant, berlin, phone_calls) -> None:
    person = _person()
    await setup(hass, person)
    waage = await _waage(hass, person)
    await _wiegen(waage, 70)
    berlin.tick(timedelta(minutes=10))
    await _wiegen(waage, 95)
    assert _gewichte(person) == [70]
    liste = (await _dienst(hass, "wiegungen"))["wiegungen"]
    assert [bool(w.get("fremd")) for w in liste] == [True, False]

    await _dienst(hass, "wiegung_zuordnen", id=liste[0]["id"], fremd=False)
    assert sorted(_gewichte(person)) == [70, 95]
    await _dienst(hass, "wiegung_loeschen", id=liste[0]["id"])
    assert _gewichte(person) == [70]
    with pytest.raises(ServiceValidationError):
        await _dienst(hass, "wiegung_loeschen", id=liste[0]["id"])


@pytest.mark.usefixtures("enable_bluetooth")
async def test_keine_koerperwerte_im_protokoll(hass: HomeAssistant, berlin, phone_calls) -> None:
    person = _person()
    await setup(hass, person)
    waage = await _waage(hass, person)
    with patch.object(waage_modul, "_LOGGER") as log:
        await _wiegen(waage, 71.37)
    log.info.assert_called_once_with("Neue Wiegung gespeichert")
    assert "71" not in str(log.mock_calls)


# ------------------------------------------------------------------ Schmerz-Tagebuch


async def test_schmerz_tagebuch(hass: HomeAssistant, berlin, phone_calls) -> None:
    person = _person(schmerz_tagebuch=True)
    await setup(hass, person)
    await _dienst(hass, "schmerz_eintragen", werte={"knie-r": 5, "kopf": 0}, notiz="nach dem Laufen")
    await _dienst(hass, "schmerz_eintragen", werte={"kopf": 3}, datum="2026-10-30")
    r = await _dienst(hass, "schmerz_eintraege")
    assert [(e["datum"], e["werte"], e["max"]) for e in r["eintraege"]] == [
        ("2026-11-02", {"knie-r": 5}, 5),
        ("2026-10-30", {"kopf": 3}, 3),
    ]
    await hass.async_block_till_done()
    (sensor,) = [s for s in hass.states.async_all("sensor") if s.attributes.get("heute_eingetragen") is not None]
    assert sensor.state == "5"
    for falsch in ({"knie-r": 11}, {"kein ort!": 1}, {"kopf": "x"}):
        with pytest.raises(ServiceValidationError):
            await _dienst(hass, "schmerz_eintragen", werte=falsch)
    assert (await _dienst(hass, "schmerz_loeschen", datum="2026-10-30"))["geloescht"]


async def test_ohne_tagebuch_klare_meldung(hass: HomeAssistant, berlin, phone_calls) -> None:
    await setup(hass, _person())
    with pytest.raises(ServiceValidationError):
        await _dienst(hass, "schmerz_eintraege")


# ------------------------------------------------------------------ App-Schalter


async def test_app_schalter(hass: HomeAssistant, berlin, phone_calls, care_calls) -> None:
    """Aus: keine Medikamenten-Erinnerung ans eigene Handy, Vertrauensperson und Aufräumen bleiben."""
    person = _person(
        escalation_enabled=True, escalation_services=["mobile_app_care"], escalate_after=1, repeat_interval=10
    )
    await setup(hass, person)
    schalter = next(s.entity_id for s in hass.states.async_all("switch") if "app" in s.entity_id)
    await hass.services.async_call("switch", "turn_off", {"entity_id": schalter}, blocking=True)
    await hass.async_block_till_done()
    assert hass.states.get(schalter).state == "off"
    for zeit in (local(8, 0, 1), local(8, 10, 2)):
        berlin.move_to(zeit)
        async_fire_time_changed(hass, zeit)
        await hass.async_block_till_done()
    assert not [c for c in phone_calls if "Ramipril" in c.data["title"]]
    assert care_calls
    await hass.services.async_call(
        DOMAIN, "mark_taken", {"entity_id": "sensor.ramipril_status"}, blocking=True
    )
    await hass.async_block_till_done()
    assert phone_calls[-1].data["message"] == "clear_notification"
    await hass.config_entries.async_reload(person.entry_id)
    assert hass.states.get(schalter).state == "off"
    assert person.runtime_data.medications[MED_ID]


async def test_alle_verbindungen_eines_handys(hass: HomeAssistant) -> None:
    for name in ("mobile_app_phone", "mobile_app_phone_2", "mobile_app_tablet"):
        async_mock_service(hass, "notify", name)
    assert expand_service(hass, "mobile_app_phone*") == ["mobile_app_phone", "mobile_app_phone_2"]
    assert expand_service(hass, "mobile_app_phone") == ["mobile_app_phone"]
    assert expand_service(hass, "*") == expand_service(hass, "mobile_app_weg") == []


# ------------------------------------------------------------------ Karten, Entfernen


async def test_karten_nur_ueber_oeffentliche_schnittstelle(hass: HomeAssistant) -> None:
    hass.config.components.add("frontend")
    with (
        patch.object(karten, "add_extra_js_url") as url,
        patch.object(hass, "http", create=True) as http,
    ):
        http.async_register_static_paths = _nichts
        await karten.async_setup_karten(hass)
    version = json.loads((Path(karten.__file__).parent / "manifest.json").read_text())["version"]
    assert url.call_args.args[1].startswith(f"/gesundheit_plus_karten/gesundheit-plus.js?v={version}-")


async def _nichts(*_args) -> None:
    return None


@pytest.mark.usefixtures("enable_bluetooth")
async def test_entfernen_loescht_nur_eigene_daten(
    hass: HomeAssistant, hass_storage, berlin, phone_calls
) -> None:
    fremd = {"version": 1, "key": "lovelace_resources", "data": {"items": [{"id": "x", "url": "/local/a.js"}]}}
    hass_storage["lovelace_resources"] = fremd
    person = _person(schmerz_tagebuch=True)
    await setup(hass, person)
    waage = await _waage(hass, person)
    await _wiegen(waage, 70)
    await _dienst(hass, "schmerz_eintragen", werte={"kopf": 3})
    await _dienst(hass, "dosis_verlauf")
    assert [k for k in hass_storage if k.startswith(DOMAIN)]
    await hass.config_entries.async_remove(waage.entry_id)
    await hass.config_entries.async_remove(person.entry_id)
    await hass.async_block_till_done()
    assert not [k for k in hass_storage if k.startswith(DOMAIN)]
    assert hass_storage["lovelace_resources"] == fremd
