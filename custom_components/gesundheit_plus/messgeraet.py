"""Blutmessgerät FORA 6 Connect direkt per Bluetooth.

Nach einer Messung schaltet sich das Gerät ab und sendet noch eine Weile. Dann verbindet sich HA,
liest die neuen Einträge aus dem Speicher und trägt sie bei der Person ein. Gespeichert wird der
Rohwert: Stimmt eine Umrechnung nicht, berichtigt ein Update auch die schon eingetragenen Werte.
"""

from __future__ import annotations

import asyncio
import contextlib
from datetime import datetime, timedelta
import logging
import time
from typing import Any

from bleak_retry_connector import BleakClientWithServiceCache, establish_connection
from homeassistant.components import bluetooth
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import CONF_ADDRESS, Platform
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
import voluptuous as vol

from . import messgeraet_protokoll as P
from .const import DOMAIN, EVENT_BLUTWERT, SOURCE_MESSGERAET, STORAGE_VERSION
from .metrics import FIELDS
from .personen import geladene_personen, messgeraete

SIGNAL = f"{DOMAIN}_messgeraet_{{}}"
OPT_PERSON = "person"

_LOGGER = logging.getLogger(__name__)
PLATTFORMEN = [Platform.BUTTON, Platform.SENSOR]

VERBINDEN_S = 40
ANTWORT_S = 6
VERSUCHE = 4  # je Sitzung: direkt nach der Messung nimmt das Gerät die Anmeldung nicht immer an
VERSUCH_PAUSE_S = 3
SITZUNGEN_JE_AUFWACHEN = 3
PAUSE_S = 20
WACH_LUECKE_S = 20  # so lange Funkstille, dann gilt ein neues Signal als "Gerät aufgewacht"
PRUEF_TAKT = timedelta(seconds=2)
UHR_TOLERANZ = timedelta(minutes=2)  # die Uhr des Geräts kennt keine Sekunden
MAX_EINTRAEGE = 2000  # im Gerät: 1000 Messungen, teils mit Begleitwert
SPEICHER_FAST_VOLL = 900  # ab hier kann das Gerät alte Einträge überschreiben: immer alles lesen
BEKANNT_GENUG = 6
MAX_VERLAUF = 5000


def speicher(hass: HomeAssistant, entry_id: str) -> Store:
    return Store(hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}.messgeraet", private=True)


def wert(d: dict[str, Any]) -> float | None:
    """Messwert in der Einheit aus metrics.py, None bei unbekannter Art oder außerhalb des Bereichs."""
    art = P.ARTEN.get(d["typ"])
    if art is None:
        return None
    v = d["roh"] / art.teiler
    feld = FIELDS[art.key]
    return v if feld.min_value <= v <= feld.max_value else None


@callback
def async_setup_messgeraet(hass: HomeAssistant) -> None:
    """Dienste: gespeicherte Blutwerte abfragen und einzelne löschen."""

    def geladen() -> list[Messgeraet]:
        return [e.runtime_data for e in messgeraete(hass) if e.state is ConfigEntryState.LOADED]

    async def blutwerte(call: ServiceCall) -> ServiceResponse:
        person = call.data.get(OPT_PERSON)
        liste = [
            g.lesbar(d) for g in geladen()
            if person is None or g.entry.options.get(OPT_PERSON) == person
            for d in g.verlauf if not d.get("geloescht")
        ]
        liste.sort(key=lambda d: d["zeit"], reverse=True)
        return {"blutwerte": liste[: call.data["anzahl"]]}

    async def loeschen(call: ServiceCall) -> ServiceResponse:
        for g in geladen():
            for d in g.verlauf:
                if d["id"] == call.data["id"] and not d.get("geloescht"):
                    return {"geloescht": await g.loeschen(d)}
        raise ServiceValidationError(f"Blutwert {call.data['id']} nicht gefunden")

    hass.services.async_register(
        DOMAIN, "blutwerte", blutwerte,
        vol.Schema({
            vol.Optional("anzahl", default=30): vol.All(vol.Coerce(int), vol.Range(min=1, max=MAX_VERLAUF)),
            vol.Optional(OPT_PERSON): cv.string,
        }),
        supports_response=SupportsResponse.ONLY,
    )
    hass.services.async_register(
        DOMAIN, "blutwert_loeschen", loeschen, vol.Schema({vol.Required("id"): cv.string}),
        supports_response=SupportsResponse.OPTIONAL,
    )


class Leitung:
    """Eine Anfrage, eine Antwort über die offene Bluetooth-Verbindung."""

    def __init__(self, client) -> None:
        self.client = client
        self.frames: list[str] = []
        self._antworten: asyncio.Queue[bytes] = asyncio.Queue()

    def empfang(self, _char, daten: bytearray) -> None:
        d = bytes(daten)
        self._merken("<", d)
        if P.ist_antwort(d):
            self._antworten.put_nowait(d)

    def _merken(self, richtung: str, d: bytes) -> None:
        self.frames.append(richtung + d.hex())
        del self.frames[:-80]

    async def fragen(self, d: bytes, erlaubt: frozenset[int] | None = None) -> bytes:
        # Antworten nennen nur den Befehl, nicht den Eintrag. Bleibt eine aus, wird deshalb nicht
        # noch einmal gefragt, sondern neu verbunden: eine späte Antwort gehörte sonst zum falschen Wert.
        erlaubt = erlaubt or frozenset({d[1]})
        while not self._antworten.empty():
            self._antworten.get_nowait()
        self._merken(">", d)
        async with asyncio.timeout(ANTWORT_S):
            await self.client.write_gatt_char(P.CHAR, d, response=True)
            while True:
                a = await self._antworten.get()
                if a[1] in erlaubt:
                    return a

    async def eintrag(self, index: int) -> P.Eintrag | None:
        zeit = await self.fragen(P.anfrage_eintrag(P.ZEIT, index))
        roh = await self.fragen(P.anfrage_eintrag(P.WERT, index))
        try:
            e = P.eintrag(zeit, roh)
        except P.ProtokollFehler:
            return None
        return None if e.roh == P.UNGUELTIG else e


class Messgeraet:
    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self.hass = hass
        self.entry = entry
        self.adresse: str = entry.data[CONF_ADDRESS]
        self.verlauf: list[dict[str, Any]] = []
        self.status = "bereit"
        self.fehler: str | None = None
        self.modell: str | None = None
        self.anzahl: int | None = None
        self.gelesen: str | None = None
        self.uhr_falsch = False
        self.uhr_gestellt: str | None = None
        self.letzte_frames: list[str] = []
        self.aufgewacht: list[str] = []
        # Der Speicher des Geräts wurde einmal ganz gelesen: danach reichen die neuen Einträge
        self.komplett = False
        self._store = speicher(hass, entry.entry_id)
        self._abmelden: list = []
        self._aufgabe: asyncio.Task | None = None
        self._eintragen = asyncio.Lock()
        self._pause_bis = 0.0
        self._letzte_werbung = 0.0
        self._fehlschlaege = 0

    async def laden(self) -> None:
        roh = await self._store.async_load() or {}
        self.verlauf = roh.get("verlauf", [])
        self.komplett = roh.get("komplett", False)
        self.gelesen = roh.get("gelesen")

    async def _sichern(self) -> None:
        await self._store.async_save(
            {"verlauf": self.verlauf, "komplett": self.komplett, "gelesen": self.gelesen}
        )

    # ------------------------------------------------------------------ Werte
    def letzter(self, key: str) -> dict[str, Any] | None:
        """Neuester gültiger Eintrag einer Messart."""
        passend = (
            d for d in self.verlauf
            if (art := P.ARTEN.get(d["typ"])) and art.key == key and self._zaehlt(d) and wert(d) is not None
        )
        return max(passend, key=lambda d: d["zeit"], default=None)

    @staticmethod
    def _zaehlt(d: dict[str, Any]) -> bool:
        return not (d.get("geloescht") or d.get("kontrolle") or d.get("uhr_falsch"))

    @staticmethod
    def lesbar(d: dict[str, Any]) -> dict[str, Any]:
        art = P.ARTEN.get(d["typ"])
        return {
            "id": d["id"],
            "zeit": d["zeit"],
            "art": art.key if art else f"unbekannt_{d['typ']}",
            "wert": wert(d),
            "einheit": FIELDS[art.key].unit if art else None,
            "rohwert": d["roh"],
            "mahlzeit": P.MAHLZEIT.get(d["kategorie"]),
            "kontrolle": bool(d.get("kontrolle")),
            "uhr_falsch": bool(d.get("uhr_falsch")),
            "umrechnung_belegt": bool(art and art.belegt),
        }

    async def aufnehmen(self, neu: list[P.Eintrag]) -> int:
        """Einträge aus dem Gerät speichern, bekannte und gelöschte nicht noch einmal."""
        bekannt = {d["id"] for d in self.verlauf}
        jetzt = dt_util.utcnow()
        kontrollen = {
            e.zeit for e in neu if e.kategorie == P.KONTROLLE and e.typ not in P.BEGLEITWERTE
        }
        dazu = []
        for e in neu:
            if e.id in bekannt:
                continue
            bekannt.add(e.id)
            zeit = dt_util.as_utc(e.zeit.replace(tzinfo=dt_util.get_default_time_zone()))
            d: dict[str, Any] = {
                "id": e.id, "zeit": zeit.isoformat(), "typ": e.typ, "kategorie": e.kategorie, "roh": e.roh,
            }
            if e.zeit in kontrollen:
                d["kontrolle"] = True
            if zeit.year < 2020 or zeit > jetzt + timedelta(minutes=5):
                d["uhr_falsch"] = True
            dazu.append(d)
        self.verlauf.extend(dazu)
        self.verlauf.sort(key=lambda d: d["zeit"])
        del self.verlauf[:-MAX_VERLAUF]
        await self._sichern()
        await self.uebertragen()
        for d in dazu:
            if self._zaehlt(d) and jetzt - datetime.fromisoformat(d["zeit"]) < timedelta(days=1):
                self.hass.bus.async_fire(EVENT_BLUTWERT, {"entry_id": self.entry.entry_id, **self.lesbar(d)})
        return len(dazu)

    @callback
    def _person(self) -> ConfigEntry | None:
        ziel = self.entry.options.get(OPT_PERSON)
        return next((e for e in geladene_personen(self.hass) if e.entry_id == ziel), None)

    async def uebertragen(self) -> None:
        """Werte bei der Person eintragen. Ändert sich eine Umrechnung, den alten Wert ersetzen."""
        async with self._eintragen:
            offen = [d for d in self.verlauf if self._zaehlt(d) and wert(d) != d.get("eingetragen")]
            person = self._person()
            if not offen or person is None:
                return
            body = person.runtime_data.body
            neu_erfassen = []
            for d in offen:
                key = P.ARTEN[d["typ"]].key
                v = wert(d)
                zeit = datetime.fromisoformat(d["zeit"])
                if not body.store.measurements(key) and key not in neu_erfassen:
                    neu_erfassen.append(key)
                if d.get("eingetragen") is not None:
                    self._austragen(person, d)
                if v is not None and body.store.nahe(key, v, zeit) is None:
                    await body.async_add_values(
                        key, {key: v}, source=SOURCE_MESSGERAET, measured_at=zeit,
                        context=P.MAHLZEIT.get(d["kategorie"]),
                    )
                d["eingetragen"] = v
            await self._sichern()
            # Erst zum Schluss: damit lädt die Person neu. Wer eine Messart wieder ausschaltet,
            # behält das, denn dann sind schon Werte gespeichert.
            for key in neu_erfassen:
                body.async_set_tracked(key, True)

    @callback
    def _austragen(self, person: ConfigEntry, d: dict[str, Any]) -> None:
        body = person.runtime_data.body
        key = P.ARTEN[d["typ"]].key
        m = body.store.nahe(key, d["eingetragen"], datetime.fromisoformat(d["zeit"]))
        if m is not None and m.source == SOURCE_MESSGERAET:
            body.store.remove({m.id})
            body.async_notify_entities()

    async def loeschen(self, d: dict[str, Any]) -> dict[str, Any]:
        """Bleibt als gelöscht vermerkt, sonst käme der Wert beim nächsten Lesen zurück."""
        async with self._eintragen:
            if d.get("eingetragen") is not None:
                person = self._person()
                if person is None:
                    raise ServiceValidationError("Die Person ist gerade nicht geladen. Bitte gleich noch einmal.")
                self._austragen(person, d)
                d["eingetragen"] = None
            d["geloescht"] = True
            await self._sichern()
        self._melden()
        return self.lesbar(d)

    # ------------------------------------------------------------------ Aufwachen
    def starten(self) -> None:
        self._abmelden = [
            async_track_time_interval(self.hass, self._nachtragen, timedelta(minutes=1)),
            bluetooth.async_register_callback(
                self.hass,
                self._werbung,
                bluetooth.BluetoothCallbackMatcher(address=self.adresse, connectable=True),
                bluetooth.BluetoothScanningMode.ACTIVE,
            ),
            # HA meldet gleichbleibende Werbedaten nur einmal (siehe waage.py)
            async_track_time_interval(self.hass, self._pruefen, PRUEF_TAKT),
        ]

    def stoppen(self) -> None:
        for ab in self._abmelden:
            ab()
        self._abmelden = []
        if self._aufgabe and not self._aufgabe.done():
            self._aufgabe.cancel()

    async def _nachtragen(self, _jetzt=None) -> None:
        await self.uebertragen()

    @callback
    def _pruefen(self, _jetzt=None) -> None:
        info = bluetooth.async_last_service_info(self.hass, self.adresse, connectable=True)
        if info is None or info.time <= self._letzte_werbung:
            return
        luecke = info.time - self._letzte_werbung
        self._letzte_werbung = info.time
        if time.monotonic() - info.time >= 10:
            return
        if luecke >= WACH_LUECKE_S:
            self._aufgewacht()
        elif 0 < self._fehlschlaege < SITZUNGEN_JE_AUFWACHEN:
            self._wach()

    @callback
    def _werbung(self, info: bluetooth.BluetoothServiceInfoBleak, _change) -> None:
        if info.time <= self._letzte_werbung:
            return
        luecke = info.time - self._letzte_werbung
        self._letzte_werbung = info.time
        # Beim Start meldet HA auch alte, gespeicherte Signale
        if luecke >= WACH_LUECKE_S and time.monotonic() - info.time < 10:
            self._aufgewacht()

    @callback
    def _aufgewacht(self) -> None:
        self.aufgewacht.append(dt_util.now().strftime("%d.%m. %H:%M:%S"))
        del self.aufgewacht[:-10]
        self._fehlschlaege = 0
        self._wach()

    @callback
    def _wach(self) -> None:
        if time.monotonic() >= self._pause_bis:
            self._sitzung_starten()

    @callback
    def _sitzung_starten(self) -> None:
        if self._aufgabe and not self._aufgabe.done():
            return
        self._aufgabe = self.entry.async_create_background_task(
            self.hass, self._sitzung(), f"{DOMAIN}_messgeraet_sitzung"
        )

    @callback
    def jetzt_lesen(self) -> None:
        """Knopf: ohne auf ein Aufwachen zu warten."""
        if bluetooth.async_ble_device_from_address(self.hass, self.adresse, connectable=True) is None:
            raise ServiceValidationError(translation_domain=DOMAIN, translation_key="messgeraet_nicht_da")
        self._fehlschlaege = 0
        self._sitzung_starten()

    # ------------------------------------------------------------------ Lesen
    async def _sitzung(self) -> None:
        fehler = "nicht in Reichweite"
        for versuch in range(VERSUCHE):
            if versuch:
                await asyncio.sleep(VERSUCH_PAUSE_S)
            geraet = bluetooth.async_ble_device_from_address(self.hass, self.adresse, connectable=True)
            if geraet is None:
                continue
            self._melden("verbinde")
            try:
                # Lehnt das Gerät die Anmeldung ab, beim nächsten Mal vorher koppeln
                await self._verbinden_und_lesen(geraet, koppeln=versuch % 2 == 1)
            except Exception as err:
                fehler = f"{type(err).__name__}: {err}".strip(": ")
                _LOGGER.debug("Messgerät, Versuch %s: %s", versuch + 1, fehler)
                continue
            self.fehler = None
            self._fehlschlaege = 0
            self._pause_bis = time.monotonic() + PAUSE_S
            self._melden("bereit")
            return
        self.fehler = fehler
        self._fehlschlaege += 1
        self._pause_bis = time.monotonic() + PAUSE_S
        _LOGGER.warning("Blutmessgerät konnte nicht gelesen werden: %s", fehler)
        self._melden("fehler")

    async def _verbinden_und_lesen(self, geraet, *, koppeln: bool) -> None:
        async with asyncio.timeout(VERBINDEN_S):
            client = await establish_connection(
                BleakClientWithServiceCache, geraet, "Blutmessgerät", max_attempts=2
            )
        leitung = Leitung(client)
        try:
            if koppeln:
                with contextlib.suppress(Exception):
                    async with asyncio.timeout(10):
                        await client.pair()
            async with asyncio.timeout(10):
                await client.start_notify(P.CHAR, leitung.empfang)
            self._melden("liest")
            await self._auslesen(leitung)
            try:
                await self._uhr_pruefen(leitung)
            except Exception as err:  # die Werte sind schon da, die Uhr kommt beim nächsten Mal dran
                _LOGGER.warning("Uhr des Blutmessgeräts nicht gestellt: %s", err or type(err).__name__)
        finally:
            self.letzte_frames = leitung.frames
            with contextlib.suppress(Exception):
                async with asyncio.timeout(10):
                    await client.disconnect()

    async def _auslesen(self, leitung: Leitung) -> None:
        with contextlib.suppress(TimeoutError):  # ein waches Gerät muss nicht antworten
            await leitung.fragen(P.anfrage(P.WECKEN), P.WECK_ANTWORTEN)
        modell = P.zahl(await leitung.fragen(P.anfrage(P.MODELL)))
        self.modell = f"TD-{modell:04X}"
        if modell != P.MODELL_FORA6:
            _LOGGER.warning("Unbekanntes Modell %s, die Werte bitte mit der Anzeige vergleichen", self.modell)
        anzahl = P.zahl(await leitung.fragen(P.anfrage_anzahl()))
        self.anzahl = 0 if anzahl == P.UNGUELTIG else min(anzahl, MAX_EINTRAEGE)

        abkuerzen = self.komplett and self.anzahl < SPEICHER_FAST_VOLL
        bekannt = {d["id"] for d in self.verlauf}
        gelesen: list[P.Eintrag] = []
        fertig = False
        try:
            if self.anzahl:
                await self._eintraege(leitung, self.anzahl, bekannt if abkuerzen else set(), gelesen)
            fertig = True
        finally:
            # Auch bei einem Abbruch behalten, was da ist. Die Lücke füllt das nächste Lesen.
            self.komplett = fertig
            if fertig:
                self.gelesen = dt_util.utcnow().isoformat()
            await self.aufnehmen(gelesen)
            if gelesen:
                self.uhr_falsch = any(d["id"] == gelesen[0].id and d.get("uhr_falsch") for d in self.verlauf)

    async def _uhr_pruefen(self, leitung: Leitung) -> None:
        """Die Zeit jeder Messung kommt vom Gerät. Geht seine Uhr falsch, stellt HA sie."""

        def falsch(d: bytes) -> bool:
            try:
                return abs(P.zeitpunkt(d) - dt_util.now().replace(tzinfo=None)) >= UHR_TOLERANZ
            except P.ProtokollFehler:
                return True  # nach einem Batteriewechsel kann die Uhr leer sein

        if falsch(await leitung.fragen(P.anfrage(P.UHR))):
            await leitung.fragen(P.anfrage_uhr_stellen(dt_util.now()))
            if falsch(await leitung.fragen(P.anfrage(P.UHR))):
                raise P.ProtokollFehler("Das Gerät hat die Uhrzeit nicht übernommen")
            self.uhr_gestellt = dt_util.utcnow().isoformat()
        self.uhr_falsch = False

    @staticmethod
    async def _eintraege(leitung: Leitung, anzahl: int, bekannt: set[str], gelesen: list[P.Eintrag]) -> None:
        """Vom neuesten zum ältesten Eintrag, bis nur noch bekannte kommen."""
        enden = {0: await leitung.eintrag(0)}
        if anzahl > 1:
            enden[anzahl - 1] = await leitung.eintrag(anzahl - 1)
        # Beobachtet wurde: Eintrag 0 ist der neueste. Zur Sicherheit an der Uhrzeit prüfen.
        erster, letzter = enden[0], enden.get(anzahl - 1)
        rueckwaerts = bool(erster and letzter and letzter.zeit > erster.zeit)
        in_folge = 0
        for i in reversed(range(anzahl)) if rueckwaerts else range(anzahl):
            e = enden[i] if i in enden else await leitung.eintrag(i)
            if e is None:
                continue
            gelesen.append(e)
            in_folge = in_folge + 1 if e.id in bekannt else 0
            if in_folge >= BEKANNT_GENUG:
                return

    @callback
    def _melden(self, status: str | None = None) -> None:
        self.status = status or self.status
        async_dispatcher_send(self.hass, SIGNAL.format(self.entry.entry_id))
