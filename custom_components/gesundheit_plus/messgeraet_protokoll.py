"""Protokoll der FORA/TaiDoc-Blutmessgeräte (FORA 6 Connect, GD82 / TD-4183), ohne HA und Bluetooth.

Acht Byte je Nachricht: 51, Befehl, vier Datenbytes, A3 (Anfrage) oder A5 (Antwort), Summe.
Bis auf das Stellen der Uhr werden nur lesende Befehle gebaut. Quellen: siehe NOTICE.md.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime

DIENST = "00001523-1212-efde-1523-785feabcd123"
CHAR = "00001524-1212-efde-1523-785feabcd123"
NAME_ANFANG = "FORA 6"
HERSTELLER = "C0:26:DA"  # TaiDoc, Anfang der Bluetooth-Adresse
BLUTZUCKER_DIENST = "00001808-0000-1000-8000-00805f9b34fb"

WECKEN = 0x22
UHR = 0x23
UHR_STELLEN = 0x33
MODELL = 0x24
ANZAHL = 0x2B
ZEIT = 0x25
WERT = 0x26
# Auf das Wecken antworten manche Geräte mit einem anderen Befehl
WECK_ANTWORTEN = frozenset({0x22, 0x24, 0x54})
MODELL_FORA6 = 0x4183
BENUTZER = 1
UNGUELTIG = 0xFFFF

NUECHTERN = 1
NACH_DEM_ESSEN = 2
KONTROLLE = 3
MAHLZEIT = {NUECHTERN: "fasting", NACH_DEM_ESSEN: "after_meal"}


@dataclass(frozen=True, slots=True)
class Art:
    """Eine Messart: Schlüssel des Messwerts und Teiler vom Rohwert zur Einheit in metrics.py."""

    key: str
    teiler: int
    # Teiler durch andere Projekte oder die Bibliothek des Herstellers belegt. Sonst aus Messbereich
    # und Nachkommastellen der Anzeige abgeleitet und noch mit einem echten Gerät zu vergleichen.
    belegt: bool


ARTEN: dict[int, Art] = {
    0: Art("blood_glucose", 1, True),
    6: Art("hematocrit", 1, False),
    7: Art("ketone", 10, False),
    8: Art("uric_acid", 10, True),
    9: Art("cholesterol", 1, False),
    11: Art("hemoglobin", 10, False),
}
# Werden zusammen mit einem anderen Wert gemessen. Das Gerät kennzeichnet sie dabei wie eine
# Kontrollmessung, ob es wirklich eine war, zeigt nur der Hauptwert.
BEGLEITWERTE = frozenset({6, 11})


class ProtokollFehler(ValueError):
    """Eine Nachricht passt nicht zum Protokoll."""


def anfrage(befehl: int, d0: int = 0, d1: int = 0, d2: int = 0, d3: int = 0) -> bytes:
    kopf = bytes((0x51, befehl, d0, d1, d2, d3, 0xA3))
    return kopf + bytes((sum(kopf) & 0xFF,))


def anfrage_anzahl() -> bytes:
    return anfrage(ANZAHL, BENUTZER)


def anfrage_eintrag(befehl: int, index: int) -> bytes:
    return anfrage(befehl, index & 0xFF, index >> 8, 0, BENUTZER)


def anfrage_uhr_stellen(t: datetime) -> bytes:
    tag = (t.year - 2000) << 9 | t.month << 5 | t.day
    return anfrage(UHR_STELLEN, tag & 0xFF, tag >> 8, t.minute, t.hour)


def ist_antwort(d: bytes) -> bool:
    return len(d) == 8 and d[0] == 0x51 and d[6] == 0xA5 and sum(d[:7]) & 0xFF == d[7]


def zahl(d: bytes) -> int:
    """Modellnummer, Anzahl der Einträge oder Rohwert."""
    return int.from_bytes(d[2:4], "little")


@dataclass(frozen=True, slots=True)
class Eintrag:
    """Ein gespeicherter Messwert, Zeit nach der Uhr des Geräts."""

    zeit: datetime
    typ: int
    kategorie: int
    roh: int

    @property
    def id(self) -> str:
        return f"{self.zeit:%Y%m%d%H%M}-{self.typ}-{self.kategorie}-{self.roh}"


def zeitpunkt(d: bytes) -> datetime:
    tag = zahl(d)
    try:
        return datetime(2000 + (tag >> 9), (tag >> 5) & 0x0F, tag & 0x1F, d[5] & 0x1F, d[4] & 0x3F)
    except ValueError as err:
        raise ProtokollFehler("Ungültige Zeit") from err


def eintrag(zeit: bytes, wert: bytes) -> Eintrag:
    return Eintrag(zeitpunkt(zeit), (wert[5] >> 2) & 0x0F, wert[5] >> 6, zahl(wert))
