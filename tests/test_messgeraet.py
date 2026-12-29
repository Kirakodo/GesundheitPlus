"""Blutmessgerät FORA 6 Connect: Protokoll, Auslesen, Eintragen bei der Person."""

from __future__ import annotations

from datetime import datetime, timedelta
from unittest.mock import patch

from homeassistant.core import HomeAssistant
from homeassistant.data_entry_flow import FlowResultType
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import entity_registry as er
from homeassistant.helpers.service_info.bluetooth import BluetoothServiceInfo
from homeassistant.util import dt as dt_util
import pytest
from pytest_homeassistant_custom_component.common import MockConfigEntry, async_fire_time_changed

from custom_components.gesundheit_plus import messgeraet as modul, messgeraet_protokoll as P
from custom_components.gesundheit_plus.const import DOMAIN
from custom_components.gesundheit_plus.diagnostics import async_get_config_entry_diagnostics

from .conftest import make_entry, setup

ADRESSE = "AA:BB:CC:11:22:33"
WERBUNG = BluetoothServiceInfo(
    name="FORA 6 CONNECT\x00\x00\x00\x00\x00",
    address=ADRESSE,
    rssi=-60,
    manufacturer_data={},
    service_data={},
    service_uuids=["00001808-0000-1000-8000-00805f9b34fb"],
    source="local",
)
GLUKOSE, HAEMATOKRIT, KETON, HARNSAEURE = 0, 6, 7, 8
JETZT = datetime(2026, 11, 2, 7, 45)  # "berlin" steht auf 07:50


def _antwort(befehl: int, daten: bytes) -> bytes:
    kopf = bytes((0x51, befehl)) + daten + b"\xa5"
    return kopf + bytes((sum(kopf) & 0xFF,))


def _zeit(t: datetime) -> bytes:
    tag = ((t.year - 2000) << 9) | (t.month << 5) | t.day
    return tag.to_bytes(2, "little") + bytes((t.minute, t.hour))


class Geraet:
    """Nachgebautes Messgerät. Einträge: (Zeit, Typ, Kategorie, Rohwert), neueste zuerst."""

    def __init__(self, *eintraege) -> None:
        self.eintraege = list(eintraege)
        self.anfragen: list[bytes] = []
        self.anmeldung_scheitert = 0
        self.abriss_nach: int | None = None
        self.gekoppelt = False
        self.getrennt = 0
        self.uhr = dt_util.now().replace(tzinfo=None)
        self.uhr_fest = False

    async def start_notify(self, char: str, empfang) -> None:
        assert char == P.CHAR
        if self.anmeldung_scheitert:
            self.anmeldung_scheitert -= 1
            raise RuntimeError("Notify nicht erlaubt")
        self.empfang = empfang

    async def pair(self) -> None:
        self.gekoppelt = True

    async def disconnect(self) -> None:
        self.getrennt += 1

    async def write_gatt_char(self, _char: str, d: bytes, response: bool) -> None:
        assert response
        assert len(d) == 8 and d[6] == 0xA3 and sum(d[:7]) & 0xFF == d[7]
        self.anfragen.append(d)
        if self.abriss_nach is not None and len(self.anfragen) > self.abriss_nach:
            raise RuntimeError("Verbindung weg")
        befehl, index = d[1], int.from_bytes(d[2:4], "little")
        if befehl == P.WECKEN:
            a = bytes(4)
        elif befehl == P.MODELL:
            a = bytes((0x83, 0x41, 0, 0))
        elif befehl == P.UHR:
            a = _zeit(self.uhr) if self.uhr else bytes(4)
        elif befehl == P.UHR_STELLEN:
            if not self.uhr_fest:
                self.uhr = P.zeitpunkt(d)
            a = d[2:6]
        elif befehl == P.ANZAHL:
            assert d[2] == 1
            a = len(self.eintraege).to_bytes(2, "little") + bytes(2)
        else:
            assert d[5] == 1
            zeit, typ, kategorie, roh = self.eintraege[index]
            a = _zeit(zeit) if befehl == P.ZEIT else roh.to_bytes(2, "little") + bytes((25, kategorie << 6 | typ << 2))
        self.empfang(None, bytearray(b"\x00\x01"))  # Fremdes wird überlesen
        self.empfang(None, bytearray(_antwort(befehl, a)))

    @property
    def gelesen(self) -> list[int]:
        return [int.from_bytes(d[2:4], "little") for d in self.anfragen if d[1] == P.WERT]


@pytest.fixture(autouse=True)
def schnell():
    with patch.object(modul, "VERSUCH_PAUSE_S", 0):
        yield


async def _messgeraet(hass: HomeAssistant, person: MockConfigEntry | None) -> MockConfigEntry:
    e = MockConfigEntry(
        domain=DOMAIN,
        title="FORA 6 Connect",
        unique_id=ADRESSE,
        data={"art": "messgeraet", "address": ADRESSE},
        options={"person": person.entry_id} if person else {},
    )
    await setup(hass, e)
    return e


async def _lesen(hass: HomeAssistant, entry: MockConfigEntry, geraet: Geraet) -> None:
    async def verbinden(*_a, **_k):
        return geraet

    with (
        patch.object(modul, "establish_connection", verbinden),
        patch.object(modul.bluetooth, "async_ble_device_from_address", return_value=object()),
    ):
        await entry.runtime_data._sitzung()
        await hass.async_block_till_done()


def _werte(person: MockConfigEntry, key: str) -> list[float]:
    return [m.value for m in person.runtime_data.body.store.measurements(key)]


async def _dienst(hass: HomeAssistant, name: str, **daten):
    return await hass.services.async_call(DOMAIN, name, daten, blocking=True, return_response=True)


@pytest.fixture
async def person(hass: HomeAssistant, enable_bluetooth, berlin, phone_calls) -> MockConfigEntry:
    e = make_entry()
    await setup(hass, e)
    return e


def test_protokoll() -> None:
    assert P.anfrage(P.WECKEN).hex() == "512200000000a316"
    assert P.anfrage_eintrag(P.WERT, 300).hex() == "51262c010001a348"
    assert P.anfrage_uhr_stellen(datetime(2026, 12, 29, 18, 30)).hex()[:14] == "51339d351e12a3"
    # Beispiel aus einer Quelle mit echtem Gerät: 107 mg/dL
    zeit, roh = bytes([81, 37, 68, 34, 36, 12, 165, 177]), bytes([81, 38, 107, 0, 0, 0, 165, 135])
    assert P.ist_antwort(zeit) and P.ist_antwort(roh)
    e = P.eintrag(zeit, roh)
    assert (e.zeit, e.typ, e.kategorie, e.roh) == (datetime(2017, 2, 4, 12, 36), GLUKOSE, 0, 107)
    assert not P.ist_antwort(roh[:-1] + b"\x00")
    with pytest.raises(P.ProtokollFehler):
        P.eintrag(_antwort(P.ZEIT, bytes(4)), roh)


async def test_erkannt_und_eingerichtet(hass: HomeAssistant, person) -> None:
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "bluetooth"}, data=WERBUNG)
    assert (r["type"], r["step_id"]) == (FlowResultType.FORM, "messgeraet_bestaetigen")
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {})
    await hass.async_block_till_done()
    assert r["type"] is FlowResultType.CREATE_ENTRY
    assert r["options"] == {"person": person.entry_id}
    r = await hass.config_entries.options.async_init(r["result"].entry_id)
    assert r["step_id"] == "messgeraet"


@pytest.mark.parametrize(
    ("anfang", "dienste", "ergebnis"),
    [
        ("C0:26:DA", WERBUNG.service_uuids, FlowResultType.FORM),
        ("C0:26:DA", [], FlowResultType.ABORT),
        ("AA:BB:CC", WERBUNG.service_uuids, FlowResultType.ABORT),  # Messgerät eines anderen Herstellers
    ],
)
async def test_erkannt_ohne_namen(hass: HomeAssistant, person, anfang, dienste, ergebnis) -> None:
    """Beim passiven Empfang steht statt des Namens die Adresse da."""
    adresse = f"{anfang}:11:22:33"
    info = BluetoothServiceInfo(adresse, adresse, -82, {}, {}, dienste, "local")
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "bluetooth"}, data=info)
    assert r["type"] is ergebnis


async def test_von_hand_eingerichtet(hass: HomeAssistant, person) -> None:
    r = await hass.config_entries.flow.async_init(DOMAIN, context={"source": "user"})
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {"next_step_id": "messgeraet"})
    r = await hass.config_entries.flow.async_configure(r["flow_id"], {"address": ADRESSE.lower()})
    assert r["type"] is FlowResultType.CREATE_ENTRY
    assert r["data"]["address"] == ADRESSE


async def test_alle_werte_landen_bei_der_person(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    h = timedelta(hours=1)
    geraet = Geraet(
        (JETZT, GLUKOSE, P.NUECHTERN, 104),
        (JETZT, HAEMATOKRIT, P.KONTROLLE, 42),  # Begleitwert, trotz der Kennung keine Kontrollmessung
        (JETZT - h, HARNSAEURE, 0, 57),
        (JETZT - h, HAEMATOKRIT, P.KONTROLLE, P.UNGUELTIG),
        (JETZT - 2 * h, KETON, 0, 6),
        (JETZT - 3 * h, 9, 0, 185),
        (JETZT - 4 * h, 11, 0, 142),
        (JETZT - 5 * h, GLUKOSE, P.KONTROLLE, 130),  # Kontrolllösung
        (JETZT - 5 * h, HAEMATOKRIT, P.KONTROLLE, 40),
        (JETZT - 6 * h, 12, 0, 20),  # Laktat: kein Messwert in Gesundheit+
    )
    await _lesen(hass, fora, geraet)
    assert {k: _werte(person, k) for k in ("blood_glucose", "hematocrit", "uric_acid", "ketone", "cholesterol",
                                         "hemoglobin")} == {
        "blood_glucose": [104], "hematocrit": [42], "uric_acid": [5.7], "ketone": [0.6], "cholesterol": [185],
        "hemoglobin": [14.2]}
    (m,) = person.runtime_data.body.store.measurements("blood_glucose")
    assert (m.context, m.source) == ("fasting", "messgeraet")
    assert dt_util.as_local(m.measured_at).replace(tzinfo=None) == JETZT
    assert geraet.getrennt == 1

    # Messarten sind jetzt eingeschaltet, ohne Erinnerung
    zucker = person.runtime_data.body.tracked_by_metric("blood_glucose")
    assert zucker and not zucker.reminder_enabled
    assert hass.states.get("sensor.anna_blood_glucose").state == "104.0"
    s = hass.states.get("sensor.blood_meter_blood_glucose")
    assert (s.state, s.attributes["mahlzeit"], s.attributes["umrechnung_belegt"]) == ("104.0", "fasting", True)
    assert hass.states.get("sensor.blood_meter_ketone").attributes["umrechnung_belegt"] is False
    assert hass.states.get("sensor.blood_meter_status").state == "bereit"

    liste = (await _dienst(hass, "blutwerte"))["blutwerte"]
    assert len(liste) == 9
    assert [x["art"] for x in liste if x["kontrolle"]] == ["blood_glucose", "hematocrit"]
    assert liste[-1]["art"] == "unbekannt_12"


async def test_nur_neue_eintraege_lesen(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    alt = [(JETZT - timedelta(hours=i), GLUKOSE, 0, 100 + i) for i in range(1, 41)]
    geraet = Geraet(*alt)
    await _lesen(hass, fora, geraet)
    assert len(_werte(person, "blood_glucose")) == 40

    geraet = Geraet((JETZT, GLUKOSE, 0, 99), *alt)
    await _lesen(hass, fora, geraet)
    assert len(geraet.gelesen) == 8  # beide Enden, der neue und genug bekannte
    assert _werte(person, "blood_glucose")[-1] == 99

    # Andere Reihenfolge im Gerät
    geraet = Geraet(*reversed(alt), (JETZT, GLUKOSE, 0, 99), (JETZT + timedelta(minutes=2), GLUKOSE, 0, 98))
    await _lesen(hass, fora, geraet)
    assert len(geraet.gelesen) == 8
    assert len(_werte(person, "blood_glucose")) == 42


async def test_abbruch_wird_nachgeholt(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    eintraege = [(JETZT - timedelta(hours=i), GLUKOSE, 0, 100 + i) for i in range(20)]
    geraet = Geraet(*eintraege)
    geraet.abriss_nach = 17
    await _lesen(hass, fora, geraet)
    teil = len(_werte(person, "blood_glucose"))
    assert 0 < teil < 20
    assert fora.runtime_data.status == "fehler"
    assert not fora.runtime_data.komplett
    await _lesen(hass, fora, Geraet(*eintraege))
    assert len(_werte(person, "blood_glucose")) == 20
    assert fora.runtime_data.komplett


async def test_anmeldung_scheitert_zuerst(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    geraet = Geraet((JETZT, GLUKOSE, 0, 101))
    geraet.anmeldung_scheitert = 1
    await _lesen(hass, fora, geraet)
    assert geraet.gekoppelt
    assert _werte(person, "blood_glucose") == [101]


async def test_geloescht_bleibt_geloescht(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    geraet = Geraet((JETZT, GLUKOSE, 0, 101), (JETZT - timedelta(hours=1), GLUKOSE, 0, 250))
    await _lesen(hass, fora, geraet)
    falsch = next(x for x in (await _dienst(hass, "blutwerte"))["blutwerte"] if x["wert"] == 250)
    await _dienst(hass, "blutwert_loeschen", id=falsch["id"])
    await _lesen(hass, fora, geraet)
    assert _werte(person, "blood_glucose") == [101]
    with pytest.raises(ServiceValidationError):
        await _dienst(hass, "blutwert_loeschen", id=falsch["id"])


async def test_neue_umrechnung_berichtigt(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    await _lesen(hass, fora, Geraet((JETZT, KETON, 0, 52)))
    assert _werte(person, "ketone") == [5.2]
    with patch.dict(P.ARTEN, {KETON: P.Art("ketone", 100, True)}):
        await fora.runtime_data.uebertragen()
        assert _werte(person, "ketone") == [0.52]


async def test_wartet_auf_die_person(hass: HomeAssistant, person, berlin) -> None:
    fora = await _messgeraet(hass, person)
    await hass.config_entries.async_unload(person.entry_id)
    await _lesen(hass, fora, Geraet((JETZT, GLUKOSE, 0, 101)))
    await hass.config_entries.async_setup(person.entry_id)
    berlin.tick(timedelta(minutes=2))
    async_fire_time_changed(hass, dt_util.utcnow())
    await hass.async_block_till_done()
    assert _werte(person, "blood_glucose") == [101]


async def test_falsche_uhr(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    geraet = Geraet((JETZT + timedelta(days=2), GLUKOSE, 0, 101))
    geraet.uhr, geraet.uhr_fest = JETZT + timedelta(days=2), True
    await _lesen(hass, fora, geraet)
    assert _werte(person, "blood_glucose") == []
    assert hass.states.get("sensor.blood_meter_status").state == "uhr_falsch"


@pytest.mark.parametrize("uhr", [None, datetime(2018, 1, 1, 0, 3)])
async def test_uhr_wird_gestellt(hass: HomeAssistant, person, uhr) -> None:
    fora = await _messgeraet(hass, person)
    geraet = Geraet()
    geraet.uhr = uhr
    await _lesen(hass, fora, geraet)
    assert geraet.uhr == dt_util.now().replace(tzinfo=None, second=0, microsecond=0)
    status = hass.states.get("sensor.blood_meter_status")
    assert status.state == "bereit" and status.attributes["uhr_gestellt"]


async def test_richtige_uhr_bleibt(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    geraet = Geraet()
    await _lesen(hass, fora, geraet)
    assert P.UHR_STELLEN not in [d[1] for d in geraet.anfragen]


async def test_aufwachen_startet_das_lesen(hass: HomeAssistant, person) -> None:
    fora = await _messgeraet(hass, person)
    g = fora.runtime_data
    gestartet = []
    with (
        patch.object(g, "_sitzung_starten", lambda: gestartet.append(1)),
        patch.object(modul, "time") as uhr,
        patch.object(modul.bluetooth, "async_last_service_info") as info,
    ):
        uhr.monotonic.return_value = 1000.0
        for zeit in (999, 999, 1000, 1001):  # sendet durchgehend: nur einmal lesen
            info.return_value.time = zeit
            g._pruefen()
        assert len(gestartet) == 1
        uhr.monotonic.return_value = 1031.0
        info.return_value.time = 1030  # nach einer Pause wieder da
        g._pruefen()
        assert len(gestartet) == 2


async def test_knopf_ohne_geraet(hass: HomeAssistant, person) -> None:
    await _messgeraet(hass, person)
    with pytest.raises(ServiceValidationError):
        await hass.services.async_call("button", "press", {"entity_id": "button.blood_meter_read_now"}, blocking=True)


async def test_diagnose_ohne_werte_und_entfernen(hass: HomeAssistant, hass_storage, person) -> None:
    fora = await _messgeraet(hass, person)
    await _lesen(hass, fora, Geraet((JETZT, GLUKOSE, 0, 137)))
    diagnose = str(await async_get_config_entry_diagnostics(hass, fora))
    assert "137" not in diagnose
    assert ADRESSE not in diagnose
    await hass.config_entries.async_remove(fora.entry_id)
    await hass.async_block_till_done()
    assert not [k for k in hass_storage if k.endswith(".messgeraet")]


async def test_quellen_und_personenfilter(hass: HomeAssistant, person, hass_ws_client) -> None:
    """Die Karten finden Werte und Gerät der Person, die Liste zeigt keine fremden Messungen."""
    hass.config.language = "de"
    e = await _messgeraet(hass, person)
    await _lesen(hass, e, Geraet((JETZT, GLUKOSE, 1, 104)))
    client = await hass_ws_client(hass)
    await client.send_json_auto_id({"type": "gesundheit_plus/quellen"})
    p = (await client.receive_json())["result"]["personen"][0]
    da = p["entitaeten"]
    assert float(hass.states.get(da["blut_blood_glucose"]).state) == 104
    assert {"blut_schnitt", "blut_blood_glucose_zeit", "messgeraet_lesen", "messgeraet_status",
            "messgeraet_gelesen"} <= da.keys()
    assert "blut_ketone" not in da
    assert p["koerper_seite"].endswith("-koerper")
    assert len((await _dienst(hass, "blutwerte", person=person.entry_id))["blutwerte"]) == 1
    assert (await _dienst(hass, "blutwerte", person="andere"))["blutwerte"] == []


async def test_eintragen_in_anderer_einheit(hass: HomeAssistant, person) -> None:
    """Auf mmol/L umgestellt: eine Nachkommastelle, gespeichert wird weiter in mg/dL."""
    fora = await _messgeraet(hass, person)
    await _lesen(hass, fora, Geraet((JETZT, GLUKOSE, 0, 104)))
    eingabe = "number.anna_blood_glucose_enter"
    assert hass.states.get(eingabe).attributes["step"] == 1
    er.async_get(hass).async_update_entity_options(eingabe, "number", {"unit_of_measurement": "mmol/L"})
    await hass.async_block_till_done()
    assert hass.states.get(eingabe).attributes["step"] == 0.1
    await hass.services.async_call("number", "set_value", {"entity_id": eingabe, "value": 6.5}, blocking=True)
    assert person.runtime_data.body.draft_value("blood_glucose") == pytest.approx(117.1, abs=0.1)
