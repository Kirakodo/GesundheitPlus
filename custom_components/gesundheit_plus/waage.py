"""Körperwaage (Fitdays, AC-27-Protokoll) direkt per Bluetooth.

Sobald die Waage beim Draufstellen wach wird und sendet, verbindet sich HA über einen
verbindungsfähigen Bluetooth-Adapter, schreibt das Profil (Größe, Alter, Geschlecht) wie die
Fitdays-App, liest Gewicht und Impedanz und berechnet daraus die Körperwerte.
"""
from __future__ import annotations

import asyncio
import contextlib
from datetime import date, timedelta
import logging
import time

from bleak_retry_connector import BleakClientWithServiceCache, establish_connection
from homeassistant.components import bluetooth
from homeassistant.config_entries import ConfigEntry, ConfigEntryState
from homeassistant.const import CONF_ADDRESS, Platform
from homeassistant.core import HomeAssistant, ServiceCall, ServiceResponse, SupportsResponse, callback
from homeassistant.exceptions import ServiceValidationError
from homeassistant.helpers import config_validation as cv, entity_registry as er
from homeassistant.helpers.dispatcher import async_dispatcher_send
from homeassistant.helpers.event import async_track_time_interval
from homeassistant.helpers.storage import Store
from homeassistant.util import dt as dt_util
import voluptuous as vol

from . import waage_protokoll as P
from .const import CONF_HEIGHT, DOMAIN, EVENT_WIEGUNG, SOURCE_WAAGE, STORAGE_VERSION
from .metrics import WEIGHT
from .personen import geladene_personen, waagen

SIGNAL = f"{DOMAIN}_waage_{{}}"

OPT_PERSON = "person"
OPT_GROESSE = "groesse_entity"
OPT_GEBURTSDATUM = "geburtsdatum_entity"
OPT_GESCHLECHT = "geschlecht_entity"
OPT_FETT_KORREKTUR = "fett_korrektur"
# Weicht eine Wiegung um mehr als so viele kg von der letzten eigenen ab, gilt sie als fremd (0 = aus).
OPT_FREMD_AB = "fremd_ab_kg"
FREMD_AB_STANDARD = 6.0

_LOGGER = logging.getLogger(__name__)
PLATTFORMEN = [Platform.SENSOR]

GESAMT_S = 60  # längste Sitzung
NACH_EINRASTEN_S = 25  # so lange nach dem eingerasteten Gewicht auf die Impedanz (D6) warten
NACH_PLATEAU_S = 8  # ruhiges Gewicht ohne Einrasten
STILLE_S = 20  # ohne jeden Frame aufgeben
PAUSE_NACH_MESSUNG_S = 20
WACH_LUECKE_S = 20  # so lange Funkstille, dann gilt ein neues Signal als "Waage aufgewacht"
PRUEF_TAKT = timedelta(seconds=2)
MAX_VERLAUF = 1000
FREMD_JE_TAG_KG = 0.15  # so viel darf sich das Gewicht je Tag seit der letzten eigenen Wiegung zusätzlich ändern


def speicher(hass: HomeAssistant, entry_id: str) -> Store:
    return Store(hass, STORAGE_VERSION, f"{DOMAIN}.{entry_id}.waage", private=True)


def _waagen(hass: HomeAssistant) -> list[Waage]:
    return [e.runtime_data for e in waagen(hass) if e.state is ConfigEntryState.LOADED]


@callback
def async_setup_waage(hass: HomeAssistant) -> None:
    """Dienste: Wiegungen abfragen, zuordnen (eigene/fremde) und einzelne löschen."""

    def finden(wid: str) -> Waage:
        for w in _waagen(hass):
            if any(d.get("id") == wid for d in w.verlauf):
                return w
        raise ServiceValidationError(f"Wiegung {wid} nicht gefunden")

    async def wiegungen(call: ServiceCall) -> ServiceResponse:
        liste = [d for w in _waagen(hass) for d in w.verlauf]
        liste.sort(key=lambda d: d.get("zeit") or "", reverse=True)
        return {"wiegungen": liste[: call.data["anzahl"]]}

    async def loeschen(call: ServiceCall) -> ServiceResponse:
        wid = call.data["id"]
        return await finden(wid).loeschen(wid, call.data.get("gesundheit_entity"))

    async def zuordnen(call: ServiceCall) -> ServiceResponse:
        wid = call.data["id"]
        return await finden(wid).zuordnen(wid, call.data["fremd"], call.data.get("gesundheit_entity"))

    eine = {vol.Required("id"): cv.string, vol.Optional("gesundheit_entity"): cv.entity_id}
    for name, funktion, schema, antwort in (
        ("wiegungen", wiegungen,
         {vol.Optional("anzahl", default=30): vol.All(vol.Coerce(int), vol.Range(min=1, max=MAX_VERLAUF))},
         SupportsResponse.ONLY),
        ("wiegung_loeschen", loeschen, eine, SupportsResponse.OPTIONAL),
        ("wiegung_zuordnen", zuordnen, {**eine, vol.Required("fremd"): cv.boolean}, SupportsResponse.OPTIONAL),
    ):
        hass.services.async_register(DOMAIN, name, funktion, vol.Schema(schema), supports_response=antwort)


class Sitzung:
    """Zustand einer Wiegung (Frames → Gewicht, Impedanz)."""

    def __init__(self) -> None:
        self.start = time.monotonic()
        self.letzter_frame = self.start
        self.neu = asyncio.Event()
        self.frames: list[str] = []
        self.lock_kg = 0.0
        self.lock_zeit: float | None = None
        self.lauf = (-1, 0, 0.0)  # Gramm, Anzahl, erstes Mal
        self.plateau_kg = 0.0
        self.plateau_zeit: float | None = None
        self.balance = False
        self.ergebnis_kg = 0.0
        self.impedanz_roh: int | None = None
        self.algorithmus: int | None = None
        self.d6 = False
        self.gespeichert_kg = 0.0

    def empfang(self, _char, daten: bytearray) -> None:
        d = bytes(daten)
        jetzt = time.monotonic()
        self.letzter_frame = jetzt
        self.frames.append(d.hex())
        del self.frames[:-80]
        if not P.ist_frame(d):
            _LOGGER.debug("Kein AC-27-Frame (%s Bytes)", len(d))
            return
        typ = d[18]
        if typ == P.TYP_GEWICHT:
            g = P.gramm(d, 3)
            if g <= 0:
                self.lauf = (-1, 0, 0.0)
            elif d[2] & P.EINGERASTET:
                self.lock_kg = g / 1000
                self.lock_zeit = self.lock_zeit or jetzt
            else:
                gr, n, erst = self.lauf
                self.lauf = (g, n + 1, erst) if g == gr else (g, 1, jetzt)
                gr, n, erst = self.lauf
                if not self.lock_kg and n >= 5 and jetzt - erst >= 1 and g / 1000 > self.plateau_kg:
                    self.plateau_kg = g / 1000
                    self.plateau_zeit = jetzt
        elif typ == P.TYP_ERGEBNIS and d[2] == 0x01:
            eigen = P.gramm(d, 8) / 1000 if d[7] & P.EINGERASTET else 0.0
            self.ergebnis_kg = eigen
            self.impedanz_roh = int.from_bytes(d[4:6], "big")
            self.algorithmus = d[17]
            self.d6 = True
        elif typ == P.TYP_BALANCE:
            self.balance = True
        elif typ == P.TYP_GESPEICHERT:
            # Messung, die die Waage selbst gespeichert hat (lief ohne Verbindung durch).
            uhr = int.from_bytes(d[3:7], "big")
            if abs(time.time() - uhr) < 600:
                self.gespeichert_kg = P.gramm(d, 8) / 1000
        self.neu.set()

    def frist(self) -> float:
        f = self.start + GESAMT_S
        f = min(f, self.letzter_frame + STILLE_S)
        if self.lock_zeit:
            f = min(f, self.lock_zeit + NACH_EINRASTEN_S)
        elif self.plateau_zeit and not self.balance:
            f = min(f, self.plateau_zeit + NACH_PLATEAU_S)
        return f

    async def warten(self) -> None:
        while not self.d6:
            rest = self.frist() - time.monotonic()
            if rest <= 0:
                return
            self.neu.clear()
            with contextlib.suppress(TimeoutError):
                await asyncio.wait_for(self.neu.wait(), rest)

    def gewicht(self) -> tuple[float, str]:
        for kg, quelle in (
            (self.ergebnis_kg, "ergebnis"),
            (self.lock_kg, "eingerastet"),
            (self.plateau_kg, "ruhig"),
            (self.gespeichert_kg, "gespeichert"),
        ):
            if kg > 0:
                return kg, quelle
        return 0.0, ""


class Waage:
    def __init__(self, hass: HomeAssistant, entry: ConfigEntry) -> None:
        self.hass = hass
        self.entry = entry
        self.adresse: str = entry.data[CONF_ADDRESS]
        self.daten: dict = {}
        self.verlauf: list[dict] = []
        self.status = "bereit"
        self.letzte_frames: list[str] = []
        self._store = speicher(hass, entry.entry_id)
        self._abmelden = None
        self._aufgabe: asyncio.Task | None = None
        self._pause_bis = 0.0
        self._letzte_werbung = 0.0
        self._abmelden_takt = None
        self._abmelden_nachtrag = None
        self.aufgewacht: list[str] = []

    async def laden(self) -> None:
        roh = await self._store.async_load() or {}
        if "verlauf" in roh:
            self.verlauf = roh["verlauf"]
        elif "gewicht" in roh:  # alte Speicherform: nur die letzte Wiegung
            self.verlauf = [{"id": roh.get("zeit"), **roh}]
        self.daten = self._letzte_eigene()

    @callback
    def _person(self) -> ConfigEntry | None:
        ziel = self.entry.options.get(OPT_PERSON)
        return next((e for e in geladene_personen(self.hass) if e.entry_id == ziel), None)

    @callback
    def _melden(self, art: str, d: dict) -> None:
        daten = {"entry_id": self.entry.entry_id, **{k: v for k, v in d.items() if k != "offen"}}
        self.hass.bus.async_fire(f"{EVENT_WIEGUNG}{art}", daten)

    async def uebertragen(self) -> None:
        """Offene Wiegungen als Gewicht bei der Person eintragen (sie kann gerade neu laden)."""
        offen = [d for d in self.verlauf if d.get("offen")]
        person = self._person()
        if not offen or person is None:
            return
        for d in offen:
            d.pop("offen")
            try:
                await person.runtime_data.body.async_add_values(
                    WEIGHT.key, {WEIGHT.key: d["gewicht"]}, source=SOURCE_WAAGE,
                    measured_at=dt_util.parse_datetime(d["zeit"]),
                )
            except ServiceValidationError as err:
                _LOGGER.warning("Wiegung nicht als Gewicht übernommen: %s", err)
        await self._store.async_save({"verlauf": self.verlauf})

    def _letzte_eigene(self) -> dict:
        return next((d for d in reversed(self.verlauf) if not d.get("fremd")), {})

    def _ist_fremd(self, kg: float) -> bool:
        """Passt das Gewicht nicht zur letzten eigenen Wiegung, stand jemand anderes auf der Waage."""
        grenze = float(self.entry.options.get(OPT_FREMD_AB, FREMD_AB_STANDARD) or 0)
        letzte = self._letzte_eigene()
        if grenze <= 0 or not letzte.get("gewicht"):
            return False
        zeit = dt_util.parse_datetime(letzte.get("zeit") or "")
        tage = max(0.0, (dt_util.utcnow() - zeit).total_seconds() / 86400) if zeit else 0.0
        return abs(kg - float(letzte["gewicht"])) > grenze + FREMD_JE_TAG_KG * tage

    async def _nachtragen(self, _jetzt=None) -> None:
        await self.uebertragen()

    def starten(self) -> None:
        self._abmelden_nachtrag = async_track_time_interval(self.hass, self._nachtragen, timedelta(minutes=1))
        self._abmelden = bluetooth.async_register_callback(
            self.hass,
            self._werbung,
            bluetooth.BluetoothCallbackMatcher(address=self.adresse, connectable=True),
            bluetooth.BluetoothScanningMode.ACTIVE,
        )
        # HA meldet gleichbleibende Werbedaten nur einmal. Die Waage sendet bei jedem Aufwachen
        # dasselbe, deshalb zusätzlich nachsehen, wann sie zuletzt gesendet hat.
        self._abmelden_takt = async_track_time_interval(self.hass, self._pruefen, PRUEF_TAKT)

    @callback
    def _pruefen(self, _jetzt=None) -> None:
        info = bluetooth.async_last_service_info(self.hass, self.adresse, connectable=True)
        if info is None or info.time <= self._letzte_werbung:
            return
        luecke = info.time - self._letzte_werbung
        self._letzte_werbung = info.time
        if luecke >= WACH_LUECKE_S and time.monotonic() - info.time < 10:
            self.aufgewacht.append(dt_util.now().strftime("%d.%m. %H:%M:%S"))
            del self.aufgewacht[:-10]
            self._wach()

    def stoppen(self) -> None:
        if self._abmelden:
            self._abmelden()
        if self._abmelden_takt:
            self._abmelden_takt()
        if self._abmelden_nachtrag:
            self._abmelden_nachtrag()
        if self._aufgabe and not self._aufgabe.done():
            self._aufgabe.cancel()

    @callback
    def _werbung(self, info: bluetooth.BluetoothServiceInfoBleak, _change) -> None:
        self._letzte_werbung = max(self._letzte_werbung, info.time)
        if time.monotonic() - info.time < 10:  # beim Start meldet HA auch alte, gespeicherte Signale
            self._wach()

    @callback
    def _wach(self) -> None:
        if self._aufgabe and not self._aufgabe.done():
            return
        if time.monotonic() < self._pause_bis:
            return
        self._aufgabe = self.entry.async_create_background_task(
            self.hass, self._sitzung(), f"{DOMAIN}_waage_sitzung"
        )

    # ------------------------------------------------------------------ Profil aus Helfern
    def _zustand(self, opt: str):
        eid = self.entry.options.get(opt)
        st = self.hass.states.get(eid) if eid else None
        if st is None or st.state in ("unknown", "unavailable", ""):
            return None, None
        return st.state, st

    def profil(self) -> P.Profil | None:
        g, st = self._zustand(OPT_GROESSE)
        geb, _ = self._zustand(OPT_GEBURTSDATUM)
        sex, _ = self._zustand(OPT_GESCHLECHT)
        person = self._person()
        if g is None and person:
            g = person.data.get(CONF_HEIGHT)
        try:
            groesse = float(g)
            if st and st.attributes.get("unit_of_measurement") == "m":
                groesse *= 100
        except (TypeError, ValueError):
            return None
        alter = None
        if geb:
            try:
                alter = int(float(geb))  # Helfer mit Alter in Jahren
            except ValueError:
                try:
                    d = date.fromisoformat(str(geb)[:10])
                    h = dt_util.now().date()
                    alter = h.year - d.year - ((h.month, h.day) < (d.month, d.day))
                except ValueError:
                    alter = None
        s = (sex or "").strip().lower()
        maennlich = True if s in ("männlich", "maennlich", "mann", "male", "m") else (
            False if s in ("weiblich", "frau", "female", "w", "f") else None)
        if not (100 <= groesse <= 250) or alter is None or not (5 <= alter <= 110) or maennlich is None:
            return None
        return P.Profil(groesse, alter, maennlich)

    # ------------------------------------------------------------------ Wiegung
    async def _sitzung(self) -> None:
        geraet = bluetooth.async_ble_device_from_address(self.hass, self.adresse, connectable=True)
        if geraet is None:
            self._pause_bis = time.monotonic() + 5
            return
        self._status("verbinde")
        s = Sitzung()
        profil = self.profil()
        try:
            client = await establish_connection(
                BleakClientWithServiceCache, geraet, "Körperwaage", max_attempts=2
            )
        except Exception as err:
            _LOGGER.debug("Verbindung zur Waage fehlgeschlagen: %s", err)
            self._pause_bis = time.monotonic() + 8
            self._status("bereit")
            return
        try:
            self._status("misst")
            await client.start_notify(P.CHAR_NOTIFY, s.empfang)
            if profil:
                d0 = P.profil_frame(int(time.time()), profil.groesse_cm, profil.alter, profil.maennlich)
                try:
                    for f in (d0, P.DF01, d0):
                        await client.write_gatt_char(P.CHAR_SCHREIBEN, f, response=True)
                except Exception as err:
                    _LOGGER.warning("Waage hat das Profil nicht angenommen: %s", err)
            else:
                _LOGGER.warning(
                    "Profil unvollständig (Größe/Geburtsdatum/Geschlecht in den Optionen der "
                    "Integration prüfen) – es gibt nur das Gewicht"
                )
            await s.warten()
            if s.d6:
                with contextlib.suppress(Exception):
                    await client.write_gatt_char(P.CHAR_SCHREIBEN, P.ACK_D6, response=True)
        except Exception as err:
            _LOGGER.warning("Fehler während der Wiegung: %s", err)
        finally:
            with contextlib.suppress(Exception):
                await client.disconnect()
        self.letzte_frames = s.frames
        kg, quelle = s.gewicht()
        _LOGGER.debug("Wiegung beendet (%s), %s Frames", quelle or "ohne Gewicht", len(s.frames))
        if kg < 10:
            self._pause_bis = time.monotonic() + 10
            self._status("bereit")
            return
        self._pause_bis = time.monotonic() + PAUSE_NACH_MESSUNG_S
        await self._speichern(kg, quelle, s, profil)

    async def _speichern(self, kg: float, quelle: str, s: Sitzung, profil: P.Profil | None) -> None:
        z = P.impedanz_ohm(s.impedanz_roh, kg) if s.impedanz_roh else None
        zeit = dt_util.utcnow().isoformat()
        daten = {
            "id": zeit,
            "gewicht": round(kg, 2),
            "impedanz": round(z, 1) if z else None,
            "impedanz_roh": s.impedanz_roh,
            "algorithmus": s.algorithmus,
            "gewicht_quelle": quelle,
            "zeit": zeit,
        }
        if profil:
            korr = float(self.entry.options.get(OPT_FETT_KORREKTUR) or 0)
            daten.update(P.koerperwerte(kg, z, profil, korr), fett_korrektur=korr)
            daten.update(groesse_cm=profil.groesse_cm, alter=profil.alter,
                         geschlecht="männlich" if profil.maennlich else "weiblich")
        fremd = self._ist_fremd(kg)
        if fremd:
            daten["fremd"] = True
        else:
            self.daten = daten
            if self.entry.options.get(OPT_PERSON):
                daten["offen"] = True
        self.verlauf.append(daten)
        del self.verlauf[:-MAX_VERLAUF]
        await self._store.async_save({"verlauf": self.verlauf})
        self._status("bereit")
        # Im Protokoll stehen keine Werte: das sind Gesundheitsdaten
        if fremd:  # nicht in Sensoren und beim Gewicht der Person, nur im Verlauf (dort zuordenbar)
            self._melden("_fremd", daten)
            _LOGGER.info("Fremde Wiegung, nicht übernommen")
            return
        await self.uebertragen()  # vor dem Ereignis: eine alte Automation trägt dann nichts doppelt ein
        self._melden("", daten)
        _LOGGER.info("Neue Wiegung gespeichert")

    async def zuordnen(self, wid: str, fremd: bool, gesundheit_entity: str | None) -> dict:
        """Eine Wiegung als fremd kennzeichnen oder wieder als eigene übernehmen."""
        d = next(x for x in self.verlauf if x.get("id") == wid)
        ergebnis = {"wiegung": d, "gesundheit": None}
        if bool(d.get("fremd")) == fremd:
            return ergebnis
        if fremd:
            d["fremd"] = True
            d.pop("offen", None)
        else:
            d.pop("fremd", None)
            if self.entry.options.get(OPT_PERSON):
                d["offen"] = True
        self.daten = self._letzte_eigene()
        await self._store.async_save({"verlauf": self.verlauf})
        self._status(self.status)
        if not fremd:  # wie eine neue Wiegung, mit ihrer Originalzeit
            await self.uebertragen()
            self._melden("", d)
        else:
            ergebnis["gesundheit"] = self._gewicht_entfernen(d, gesundheit_entity)
        return ergebnis

    async def loeschen(self, wid: str, gesundheit_entity: str | None) -> dict:
        """Eine Wiegung entfernen (z. B. wenn sich jemand anderes gewogen hat)."""
        weg = next(d for d in self.verlauf if d.get("id") == wid)
        self.verlauf.remove(weg)
        self.daten = self._letzte_eigene()
        await self._store.async_save({"verlauf": self.verlauf})
        self._status(self.status)
        ergebnis = {"geloescht": weg, "gesundheit": self._gewicht_entfernen(weg, gesundheit_entity)}
        self._melden("_geloescht", weg)
        return ergebnis

    @callback
    def _gewicht_entfernen(self, weg: dict, entity_id: str | None) -> str | None:
        """Den passenden Gewichtswert der Person entfernen; alle anderen Werte des Tages bleiben."""
        person = self._person()
        if person is None and entity_id and (e := er.async_get(self.hass).async_get(entity_id)):
            person = next((p for p in geladene_personen(self.hass) if p.entry_id == e.config_entry_id), None)
        if person is None:
            return None
        body = person.runtime_data.body
        m = body.store.nahe(WEIGHT.key, float(weg["gewicht"]), dt_util.parse_datetime(weg["zeit"]))
        if m is None:
            return "kein passender Eintrag in Gesundheit+"
        body.store.remove({m.id})
        body.async_notify_entities()
        return "aus Gesundheit+ entfernt"

    def _status(self, s: str) -> None:
        self.status = s
        async_dispatcher_send(self.hass, SIGNAL.format(self.entry.entry_id))
