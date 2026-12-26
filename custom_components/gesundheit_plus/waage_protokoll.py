"""AC-27-Protokoll der Fitdays-Waagen (RUNSTAR, ALPHA, Active Era BS-06, Femmto).

Portiert aus ble-scale-sync (src/scales/active-era.ts, wla07.ts, body-comp-helpers.ts,
GPL-3.0, https://github.com/KristianP26/ble-scale-sync), das die WLA07-Formel aus
openScale (ActiveEraBF06Handler.kt, GPL-3.0) übernommen hat.

Dienst 0xFFB0, Notify 0xFFB2, Write 0xFFB1. Jeder Frame hat 20 Bytes:
``AC 27 <Daten [2..17]> <Typ [18]> <Prüfsumme [19]>``

* D5 Live-Gewicht, 18 Bit Gramm in [3..5], [2] Bit 0x80 = eingerastet
* D6 Ergebnis, [2] = 01, Impedanz u16 in [4..5], evtl. Gewicht in [8..10] wenn [7] & 0x80
* D0 Gleichgewicht, D7 Puls, D8 gespeicherter Datensatz
"""
from __future__ import annotations

from dataclasses import dataclass
import math

DIENST = "0000ffb0-0000-1000-8000-00805f9b34fb"
CHAR_SCHREIBEN = "0000ffb1-0000-1000-8000-00805f9b34fb"
CHAR_NOTIFY = "0000ffb2-0000-1000-8000-00805f9b34fb"
FIRMEN_ID = 0x27AC

FRAME_LEN = 20
TYP_GEWICHT = 0xD5
TYP_ERGEBNIS = 0xD6
TYP_BALANCE = 0xD0
TYP_PULS = 0xD7
TYP_GESPEICHERT = 0xD8
EINGERASTET = 0x80

IMPEDANZ_MIN = 150
IMPEDANZ_MAX = 1200

DF01 = bytes.fromhex("ac2701" + "00" * 15 + "dfe0")
ACK_D6 = bytes.fromhex("ac2704d6" + "00" * 14 + "dfb9")


def ist_frame(d: bytes) -> bool:
    """20 Bytes, Kopf AC 27, Prüfsumme sum([2..18]) & 0x1F in den unteren 5 Bit von [19]."""
    if len(d) != FRAME_LEN or d[0] != 0xAC or d[1] != 0x27:
        return False
    return (sum(d[2:19]) & 0x1F) == (d[19] & 0x1F)


def gramm(d: bytes, off: int) -> int:
    """18-Bit-Gewicht in Gramm (obere 6 Bit sind Flags)."""
    return ((d[off] << 16) | (d[off + 1] << 8) | d[off + 2]) & 0x3FFFF


def profil_frame(unix_sek: int, groesse_cm: float, alter: int, maennlich: bool) -> bytes:
    """D0-Profil, das Fitdays nach dem Abonnieren schreibt (Einheit kg)."""
    f = bytearray(FRAME_LEN)
    f[0], f[1] = 0xAC, 0x27
    f[2:6] = (unix_sek & 0xFFFFFFFF).to_bytes(4, "big")
    f[6] = 0x08
    f[7] = 0x00  # kg
    f[8] = 0x00  # Benutzerplatz
    f[9] = max(0, min(0xFF, round(groesse_cm)))
    f[12] = max(0, min(0xFF, int(alter)))
    f[13] = 0x01 if maennlich else 0x02
    f[16] = 0x03
    f[18] = TYP_BALANCE
    f[19] = sum(f[2:19]) & 0xFF
    return bytes(f)


def impedanz_ohm(roh: int, kg: float) -> float:
    """Unter 1500 schon Ohm, darüber Rohwert: (roh - 1000 - 4*kg) / 6."""
    if roh < 1500:
        return float(roh)
    return max(0.0, (roh - 1000 + kg * 10 * -0.4) / 0.6 / 10)


def impedanz_plausibel(z: float | None) -> bool:
    return z is not None and math.isfinite(z) and IMPEDANZ_MIN <= z <= IMPEDANZ_MAX


# ---------------------------------------------------------------- WLA07 (Hersteller-Formel)
_ZEILEN = {
    #        Größe   Gewicht   Alter   Impedanz   Konstante     (weiblich, männlich)
    "fett": ((-3332, 7509, 196, 72, 227193), (-3315, 6216, 183, 85, 225540)),
    "muskel": ((31860, 19340, -2060, -1320, -1645560), (28670, 38940, -4080, -1235, -1576650)),
    "wasser": ((87700, 297300, 12800, -6030, 517500), (93900, 375800, -3200, -6925, 97000)),
}


def _rund1(v: float) -> float:
    """Rundung des Herstellers auf eine Nachkommastelle."""
    zehntel = math.fmod(v, 1) * 10
    zehntel = math.ceil(zehntel) if math.fmod(zehntel, 1) > 0.5 else math.floor(zehntel)
    return math.trunc(v) + zehntel / 10


def _klemm(v: float, lo: float, hi: float) -> float:
    return min(max(v, lo), hi)


def wla07(kg: float, groesse_cm: float, z: float, alter: int, maennlich: bool) -> dict:
    h = math.trunc(groesse_cm)

    def reg(name: str) -> float:
        c = _ZEILEN[name][1 if maennlich else 0]
        return (h * c[0] + kg * c[1] + alter * c[2] + z * c[3] + c[4]) / 10000

    fett = _klemm(reg("fett") / kg * 100, 5, 45)
    muskel_reg = reg("muskel") / 10
    rest = kg * (1 - fett / 100) - muskel_reg
    if rest >= 4:
        muskel_kg = muskel_reg + rest - 4
    elif rest > 1:
        muskel_kg = muskel_reg
    else:
        muskel_kg = muskel_reg + rest - 1
    muskel_pct = muskel_kg / kg * 100
    knochen = _rund1(_klemm(kg - fett * kg / 100 - muskel_kg, 1, 4))
    wasser_reg = reg("wasser") / kg
    diff = muskel_pct - wasser_reg
    if diff >= 32:
        wasser = muskel_pct - 32
    elif diff > 5:
        wasser = wasser_reg
    else:
        wasser = muskel_pct - 5
    return {
        "fett": _rund1(fett),
        "muskel_pct": _rund1(muskel_pct),
        "knochen": knochen,
        "wasser": _rund1(_klemm(wasser, 20, 85)),
    }


@dataclass
class Profil:
    groesse_cm: float
    alter: int
    maennlich: bool


def koerperwerte(kg: float, z: float | None, p: Profil, fett_korrektur: float = 0.0) -> dict:
    """Alle Körperwerte aus Gewicht, Impedanz und Profil."""
    m = p.groesse_cm / 100
    bmi = kg / (m * m)
    quelle = "wla07"
    if impedanz_plausibel(z):
        w = wla07(kg, p.groesse_cm, z, p.alter, p.maennlich)
        fett, wasser, knochen = w["fett"], w["wasser"], w["knochen"]
        muskel = w["muskel_pct"] / 100 * kg
    else:
        # Deurenberg-Schätzung aus dem BMI, wenn keine brauchbare Impedanz kam
        quelle = "bmi_schaetzung"
        fett = _klemm(1.2 * bmi + 0.23 * p.alter - 10.8 * (1 if p.maennlich else 0) - 5.4, 3, 60)
        ffm = kg * (1 - fett / 100)
        wasser = ffm * 0.73 / kg * 100
        knochen = ffm * 0.042
        muskel = ffm - knochen
    fett_roh = fett
    if fett_korrektur:
        # persönlicher Abgleich mit dem Display der Waage; Wasser und Muskeln wachsen mit der fettfreien Masse
        ffm_alt = kg * (1 - fett / 100)
        fett = _klemm(fett + fett_korrektur, 3, 60)
        f = kg * (1 - fett / 100) / ffm_alt
        wasser, muskel = wasser * f, (kg * (1 - fett / 100)) - knochen
    ffm = kg * (1 - fett / 100)
    viszeral = max(1, min(math.trunc(fett * 0.55 - 4 + p.alter * 0.08), 59)) if fett > 10 else 1
    sex = 5 if p.maennlich else -161
    bmr = 10 * kg + 6.25 * p.groesse_cm - 5 * p.alter + sex
    return {
        "bmi": round(bmi, 1),
        "korperfett": round(fett, 1),
        "korperfett_formel": round(fett_roh, 1),
        "fettmasse": round(kg - ffm, 2),
        "fettfreie_masse": round(ffm, 2),
        "korperwasser": round(wasser, 1),
        "muskelmasse": round(muskel, 2),
        "knochenmasse": round(knochen, 2),
        "viszeralfett": viszeral,
        "grundumsatz": math.trunc(bmr),
        "berechnung": quelle,
    }
