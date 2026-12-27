"""Dosis ändern, Absetzen, Frage am Stichtag, Rückgängig, Medikationsplan."""

from __future__ import annotations

import base64
from datetime import timedelta
import re

from homeassistant.core import Context, HomeAssistant
from homeassistant.exceptions import ServiceValidationError, Unauthorized
import pytest
from pytest_homeassistant_custom_component.common import MockUser, async_capture_events, async_fire_time_changed

from custom_components.gesundheit_plus.const import DOMAIN
from custom_components.gesundheit_plus.plan import _geplant, anzahl, dosis_text
from custom_components.gesundheit_plus.verlauf import SPEICHER

from .conftest import MED_ID, local, make_entry, setup

NAME = "Ramipril"


async def _dienst(hass: HomeAssistant, dienst: str, context: Context | None = None, /, **daten):
    return await hass.services.async_call(DOMAIN, dienst, daten, blocking=True, return_response=True, context=context)


async def _stand(hass: HomeAssistant, name: str = NAME) -> dict:
    return next(m for m in (await _dienst(hass, "dosis_verlauf"))["medis"] if m["name"] == name)


async def _uhr(hass: HomeAssistant, freezer, stunde: int, minute: int = 0, tag: int = 2) -> None:
    """In Schritten vorstellen, damit jede Minute zählt wie im Betrieb."""
    freezer.move_to(local(stunde, minute, 1, day=tag))
    async_fire_time_changed(hass, local(stunde, minute, 1, day=tag))
    await hass.async_block_till_done(wait_background_tasks=True)


def _gaben(*paare) -> list[dict]:
    return [{"zeit": z, "dosis": d} for z, d in paare]


def _laeuft(entry) -> list[tuple[str, list[str]]]:
    m = entry.runtime_data
    return sorted((x.dosage, [t.strftime("%H:%M") for t in x.times]) for x in m.medications.values()
                  if not m.is_paused(x.id))


NEU = _gaben(("08:00", "2,5 mg"), ("20:00", "2,5 mg"))


async def test_heute_geaendert_stellt_sofort_um_und_zurueck(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    vorher = await _stand(hass)
    r = await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-02", gaben=NEU, umstellen=True)
    assert _laeuft(entry) == [("2,5 mg", ["08:00", "20:00"])]
    assert r["zurueck"]["text"] == "Dosis"
    s = await _stand(hass)
    assert [p["gaben"] for p in s["phasen"]] == [NEU]
    await _dienst(hass, "dosis_rueckgaengig", name=NAME)
    assert _laeuft(entry) == [("5 mg", ["08:00", "20:00"])]
    s = await _stand(hass)
    assert s["phasen"] == vorher["phasen"] and s["zurueck"] is None
    with pytest.raises(ServiceValidationError):
        await _dienst(hass, "dosis_rueckgaengig", name=NAME)


async def test_geplante_dosis_gilt_am_stichtag(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    alt = (await _stand(hass))["phasen"]
    await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-03", gaben=NEU, umstellen=True)
    await _uhr(hass, berlin, 20)
    assert _laeuft(entry) == [("5 mg", ["08:00", "20:00"])]
    assert "5 mg" in phone_calls[-1].data["message"]
    await entry.runtime_data.async_take(MED_ID, source="service")
    await _uhr(hass, berlin, 0, 1, tag=3)
    assert _laeuft(entry) == [("2,5 mg", ["08:00", "20:00"])]
    s = await _stand(hass)
    assert s["phasen"][: len(alt)] == alt
    assert [p["ab"] for p in s["phasen"]] == ["2026-11-02", "2026-11-03"]
    assert not s["fragen"] and s["gilt"] == s["phasen"][-1]["id"] and "umstellen" not in s["phasen"][-1]
    await _uhr(hass, berlin, 8, tag=3)
    assert "2,5 mg" in phone_calls[-1].data["message"]


async def test_offene_einnahme_vom_abend_wird_abgewartet(hass, berlin, phone_calls) -> None:
    entry = make_entry(times=["08:00", "23:00"], late_minutes=120)
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-03", gaben=NEU, umstellen=True)
    await _uhr(hass, berlin, 23)
    await _uhr(hass, berlin, 0, 1, tag=3)
    assert _laeuft(entry) == [("5 mg", ["08:00", "23:00"])]
    await entry.runtime_data.async_take(MED_ID, source="service")
    await _uhr(hass, berlin, 0, 2, tag=3)
    assert _laeuft(entry) == [("2,5 mg", ["08:00", "20:00"])]
    # Die neue Zeit 20:00 gab es gestern noch nicht: sie darf nicht als verpasst erscheinen
    assert not [r for r in entry.runtime_data.missed_doses(MED_ID, local(1, 0, day=3)) if r.scheduled > local(19)]


@pytest.mark.parametrize("antwort", ["ja", "nein"])
async def test_absetzen_fragt_am_stichtag(hass, berlin, phone_calls, entry, antwort) -> None:
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="abgesetzt", ab="2026-11-03", umstellen=True)
    def fragen() -> list[dict]:
        return [c.data for c in phone_calls if "Stop" in c.data["title"]]

    await _uhr(hass, berlin, 6, 0, tag=3)
    assert not fragen() and _laeuft(entry)
    await _uhr(hass, berlin, 7, 31, tag=3)
    await _uhr(hass, berlin, 7, 32, tag=3)
    (frage,) = fragen()
    # Ohne Antwort geht die Erinnerung weiter
    await _uhr(hass, berlin, 8, tag=3)
    assert _laeuft(entry) == [("5 mg", ["08:00", "20:00"])]
    s = await _stand(hass)
    assert len(s["fragen"]) == 1 and s["gilt"] == s["phasen"][0]["id"]
    aktion = frage["data"]["actions"][0 if antwort == "ja" else 1]["action"]
    hass.bus.async_fire("mobile_app_notification_action", {"action": aktion})
    await hass.async_block_till_done(wait_background_tasks=True)
    s = await _stand(hass)
    assert not s["fragen"]
    if antwort == "ja":
        assert _laeuft(entry) == [] and s["phasen"][-1]["art"] == "abgesetzt" and s["phasen"][-1]["ab"] == "2026-11-03"
        assert "Frage" not in str(s["phasen"])
    else:
        assert _laeuft(entry) and [p["art"] for p in s["phasen"]] == ["dosis"]


async def test_absetzen_entfernt_spaetere_plaene(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-10", gaben=NEU, umstellen=True)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="abgesetzt", ab="2026-11-02", umstellen=True)
    s = await _stand(hass)
    assert [p["art"] for p in s["phasen"]] == ["abgesetzt"] and _laeuft(entry) == []
    await _dienst(hass, "dosis_rueckgaengig", name=NAME)
    s = await _stand(hass)
    assert [p["ab"] for p in s["phasen"]] == ["2026-11-02", "2026-11-10"] and _laeuft(entry)


async def test_verschiedene_dosen_je_uhrzeit(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-02", umstellen=True,
                  gaben=_gaben(("08:00", "5 mg"), ("20:00", "2,5 mg")))
    assert _laeuft(entry) == [("2,5 mg", ["20:00"]), ("5 mg", ["08:00"])]
    assert len((await _stand(hass))["phasen"]) == 1
    await _dienst(hass, "dosis_rueckgaengig", name=NAME)
    assert _laeuft(entry) == [("5 mg", ["08:00", "20:00"])] and len(entry.runtime_data.medications) == 1


async def test_alte_planung_wird_nie_still_umgestellt(hass, hass_storage, berlin, phone_calls, entry) -> None:
    alt = {"id": "a", "ab": "2026-10-01", "art": "dosis", "gaben": _gaben(("08:00", "5 mg"), ("20:00", "5 mg")),
           "tage": "", "notiz": "alt", "quelle": "manuell"}
    plan = {**alt, "id": "b", "ab": "2026-11-03", "gaben": NEU, "notiz": ""}
    hass_storage[SPEICHER] = {"version": 1, "minor_version": 1, "key": SPEICHER,
                              "data": {"medis": {NAME: [alt, plan]}, "stand": {}, "namen": {MED_ID: NAME}}}
    await setup(hass, entry)
    s = await _stand(hass)
    assert s["phasen"][0] == alt and s["phasen"][1] == {**plan, "fragen": True}
    await _uhr(hass, berlin, 9, tag=3)
    assert _laeuft(entry) == [("5 mg", ["08:00", "20:00"])] and (await _stand(hass))["fragen"] == ["b"]
    await _dienst(hass, "dosis_antworten", id="b", antwort="ja")
    s = await _stand(hass)
    assert _laeuft(entry) == [("2,5 mg", ["08:00", "20:00"])] and s["phasen"] == [alt, plan]


async def test_ohne_umstellen_bleibt_die_erinnerung(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="abgesetzt", ab="2026-11-02")
    assert _laeuft(entry)


async def test_gleicher_tag_und_fremde_personen(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    for ab in ("2026-11-10", "2026-11-12"):
        await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab=ab, gaben=NEU)
    letzte = (await _stand(hass))["phasen"][-1]
    with pytest.raises(ServiceValidationError):
        await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-10", gaben=NEU, id=letzte["id"])
    assert (await _stand(hass))["phasen"][-1] == letzte
    fremd = MockUser(groups=[]).add_to_hass(hass)
    k = Context(user_id=fremd.id)
    for dienst, daten in (
        ("dosis_eintragen", {"name": NAME, "art": "abgesetzt", "ab": "2026-11-02"}),
        ("dosis_loeschen", {"id": letzte["id"]}),
        ("dosis_antworten", {"id": letzte["id"], "antwort": "nein"}),
        ("dosis_rueckgaengig", {"name": NAME}),
        ("medikationsplan", {"person": entry.entry_id}),
        ("plan_angaben", {"person": entry.entry_id, "geburtsdatum": "1960-05-01"}),
    ):
        with pytest.raises(Unauthorized):
            await _dienst(hass, dienst, k, **daten)


async def test_bestaetigung_zuruecknehmen(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    m = entry.runtime_data
    await m.async_take(MED_ID, source="service")  # 07:50, vor der Zeit
    assert m.undoable(MED_ID)
    await m.async_undo(MED_ID)
    assert not m.undoable(MED_ID) and m.next_dose(MED_ID, local(7, 50)) == local(8)
    await _uhr(hass, berlin, 8)
    await m.async_skip(MED_ID, source="service")
    await m.async_undo(MED_ID)
    assert m.medication_status(MED_ID, local(8, 1)) == "due"
    await _uhr(hass, berlin, 9, 1)
    assert m.medication_status(MED_ID, local(9, 1)) == "missed"
    with pytest.raises(ServiceValidationError):
        await m.async_undo(MED_ID)


@pytest.mark.parametrize(("dosis", "staerke", "erwartet"), [
    ("100mg", "50 mg", ("2", "")), ("25 mg", "50mg", ("½", "")), ("75 µg", "", ("75 µg", "")),
    ("20.000 IE", "20000 I.E.", ("1", "")), ("2 Kapseln", "", ("2", "Kapseln")), ("20 mg", "50 mg", ("20 mg", "")),
    ("1,5 ml", "", ("1,5 ml", "")), ("nach Bedarf", "5 mg", ("nach Bedarf", "")), ("1.3mg", "", ("1,3 mg", "")),
])
def test_stueckzahl(dosis, staerke, erwartet) -> None:
    assert anzahl(dosis, staerke) == erwartet


def test_dosis_text() -> None:
    assert [dosis_text(x) for x in ("20.000 IE", "0,5 mg", "1000mg")] == ["20.000 IE", "0,5 mg", "1.000 mg"]


def test_plan_offene_frage() -> None:
    p = {"art": "abgesetzt", "ab": "2027-01-01", "fragen": True}
    assert _geplant([p], "2026-12-31") == ["bis 31.12.26"]
    assert _geplant([p], "2027-01-01") == ["Absetzen ab 01.01.27 noch nicht bestätigt"]


async def test_plan_und_pdf(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="abgesetzt", ab="2027-01-01")
    laeuft = _laeuft(entry)
    await _dienst(hass, "plan_angaben", person=entry.entry_id, name=NAME, handelsname="Beispiel (Größe) 5 mg",
                  staerke="2,5 mg", form="Tablette", grund="Blutdruck", geburtsdatum="1960-05-01")
    plan = await _dienst(hass, "medikationsplan", pdf=True)
    (z,) = plan["zeilen"]
    assert z["spalten"] == ["2", "0", "2", "0"] and z["hinweise"] == ["bis 31.12.26"] and z["grund"] == "Blutdruck"
    assert _laeuft(entry) == laeuft
    pdf = base64.b64decode(plan["pdf"])
    assert pdf.startswith(b"%PDF-1.4") and pdf.rstrip().endswith(b"%%EOF")
    # Jede Adresse in der Querverweistabelle zeigt auf ihr Objekt
    start = int(re.search(rb"startxref\n(\d+)", pdf)[1])
    for i, s in enumerate(re.findall(rb"(\d{10}) 00000 n", pdf[start:]), 1):
        assert pdf[int(s):].startswith(b"%d 0 obj" % i)
    assert "Kein ärztliches Dokument".encode("cp1252") in pdf and rb"\(Gr" in pdf
    with pytest.raises(ServiceValidationError):
        await _dienst(hass, "plan_angaben", name="Unbekannt", form="Tablette")
    await _dienst(hass, "medikament_speichern", id=MED_ID, name="Neuer Name")
    await _dienst(hass, "dosis_verlauf")
    assert (await _dienst(hass, "medikationsplan"))["zeilen"][0]["form"] == "Tablette"


async def test_zurueck_nur_solange_nichts_anderes_geschah(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    await _dienst(hass, "dosis_eintragen", name=NAME, art="dosis", ab="2026-11-02", gaben=NEU, umstellen=True)
    await _dienst(hass, "medikament_speichern", id=MED_ID, zeiten=["09:00"])
    assert (await _stand(hass))["zurueck"] is None
    await _dienst(hass, "dosis_eintragen", name=NAME, art="pause", ab="2026-11-02", umstellen=True)
    assert (await _stand(hass))["zurueck"]
    berlin.tick(timedelta(days=8))
    assert (await _stand(hass))["zurueck"] is None


async def test_wirkstoff_und_handelsname(hass, berlin, phone_calls, entry) -> None:
    await setup(hass, entry)
    ereignisse = async_capture_events(hass, "gesundheit_plus_reminder_sent")
    namen = {"wirkstoff": NAME.upper(), "handelsname": "Beispielmed 5 mg"}
    await _dienst(hass, "plan_angaben", person=entry.entry_id, name=NAME, **namen)
    (m,) = (await _dienst(hass, "einstellungen"))["personen"][0]["medikamente"]
    (v,) = (await _dienst(hass, "dosis_verlauf"))["medis"]
    # Der Wirkstoff gleicht dem Namen und wird deshalb nicht wiederholt
    assert m["zusatz"] == v["zusatz"] == "Beispielmed 5 mg" and v["wirkstoff"] == NAME.upper()
    await _uhr(hass, berlin, 8)
    assert "Beispielmed 5 mg" in phone_calls[-1].data["message"] and phone_calls[-1].data["title"].endswith(NAME)
    assert ereignisse[-1].data["brand_name"] == "Beispielmed 5 mg" and ereignisse[-1].data["medication"] == NAME
