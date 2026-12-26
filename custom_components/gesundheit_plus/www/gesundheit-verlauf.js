/*
 * Gesundheit+ Dosisverlauf (custom:gesundheit-dosis-verlauf): Dosis je Medikament über die Zeit,
 * abgesetzt, pausiert, geplant (Dienst gesundheit_plus.dosis_verlauf).
 * Den Zeitraum gibt die Statistik-Seite über zeitraum(tage) vor, 0 = alles.
 */
const GV_TAG = 86400000;

const gvEsc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const gvZahl = (n, k) => Number(n).toLocaleString('de-DE', { maximumFractionDigits: k == null ? 1 : k });
const gvTag = (iso) => { const p = iso.split('-'); return new Date(+p[0], +p[1] - 1, +p[2]); };
const gvIso = (d) => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
const gvDatum = (iso, lang) => {
  const d = typeof iso === 'string' ? gvTag(iso) : iso;
  return d.toLocaleDateString('de-DE', lang || d.getFullYear() !== new Date().getFullYear() ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
};
const gvTageZw = (a, b) => Math.round((b - a) / GV_TAG);

const GV_CSS = `
:host{display:block;container-type:inline-size}
[hidden]{display:none!important}
.karte{background:var(--ha-card-background,var(--card-background-color));border:1px solid var(--ha-card-border-color,var(--divider-color));border-radius:var(--ha-card-border-radius,12px);padding:16px;box-sizing:border-box;color:var(--primary-text-color)}
h3{font-size:16px;font-weight:500;margin:0}
.grau{color:var(--secondary-text-color);font-size:13px}
button,select,input{font:inherit;color:var(--primary-text-color)}
button{cursor:pointer;background:none;border:1px solid var(--divider-color);border-radius:99px;min-height:36px;padding:6px 14px;font-size:13px;display:inline-flex;align-items:center;gap:6px;--mdc-icon-size:18px}
button:hover{border-color:var(--primary-color)}
button:focus-visible,select:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px}
button[aria-pressed="true"]{background:var(--primary-text-color);color:var(--card-background-color,#fff);border-color:var(--primary-text-color)}
button.voll{background:var(--primary-color);border-color:var(--primary-color);color:var(--text-primary-color,#fff)}
button.icon{border:0;padding:0;width:36px;justify-content:center;color:var(--secondary-text-color)}
button:disabled{opacity:.5;cursor:default}
.reihe{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.schub{margin-left:auto}
.fehler{color:var(--error-color,#e53935);font-size:14px}
select,input{background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:10px;padding:8px 10px;font-size:14px;min-height:38px;box-sizing:border-box}
summary{cursor:pointer}
`;

/* ------------------------------------------------------------------ Dosisverlauf */

function gvMenge(text) {
  // '150mg' -> {n:150, e:'mg'}; '20.000 IE' -> 20000; '1.3mg' -> 1.3; '1,5 ml' -> 1.5
  const m = /^\s*([\d.,]+)\s*(.*?)\s*$/.exec(text || '');
  if (!m) return null;
  let z = m[1];
  if (/^\d{1,3}(\.\d{3})+$/.test(z)) z = z.replace(/\./g, ''); else z = z.replace(/\.(?=.*,)/g, '').replace(',', '.');
  const n = parseFloat(z);
  return isNaN(n) ? null : { n, e: m[2] };
}
const GV_SLOTS = [['Morgens', 0, 10.5, '08:00'], ['Mittags', 10.5, 15, '12:00'], ['Nachmittags', 15, 17.5, '16:00'], ['Abends', 17.5, 21.5, '20:00'], ['Nachts', 21.5, 24, '22:00']];
function gvSlot(zeit) {
  if (zeit === 'Bedarf') return 'Bei Bedarf';
  const p = zeit.split(':'), h = +p[0] + p[1] / 60;
  return GV_SLOTS.find((s) => h >= s[1] && h < s[2])[0];
}
function gvSumme(gaben) {
  let n = 0, e = null;
  for (const g of gaben) { const m = gvMenge(g.dosis); if (!m || g.zeit === 'Bedarf' || (e !== null && e !== m.e)) return null; n += m.n; e = m.e; }
  return e === null ? null : { n, e };
}
const gvMengeText = (m) => gvZahl(m.n, 2) + (m.e ? ' ' + m.e : '');
const gvDosisText = (t) => { const m = gvMenge(t); return m ? gvMengeText(m) : t; };
function gvKurz(p) {
  if (p.art === 'abgesetzt') return 'Abgesetzt';
  if (p.art === 'pause') return 'Pausiert';
  if (p.gaben[0].zeit === 'Bedarf') return p.gaben[0].dosis.split(' / ').map(gvDosisText).join(' / ') + ' bei Bedarf';
  const d = [...new Set(p.gaben.map((g) => g.dosis))];
  const wann = p.tage || 'täglich';
  return d.length === 1 ? gvDosisText(d[0]) + ' · ' + p.gaben.length + '× ' + wann : p.gaben.map((g) => gvDosisText(g.dosis)).join(' – ') + ' · ' + wann;
}
const gvGabenKey = (g, tage) => g.map((x) => x.zeit + '=' + x.dosis).join('|') + '#' + (tage || '');

// Was hat sich gegenüber der letzten Dosis geändert? -> Liste kurzer Sätze
function gvAenderung(alt, neu, davor) {
  if (neu.art === 'abgesetzt') return ['Abgesetzt' + (alt ? ' (zuletzt ' + gvKurz(alt) + ')' : '')];
  if (neu.art === 'pause') return ['Erinnerungen ausgeschaltet, Einnahmen in dieser Zeit nicht erfasst'];
  if (!alt) return ['Beginn der Aufzeichnung: ' + gvKurz(neu) + ' (' + neu.gaben.map((g) => g.zeit).join(', ') + ')'];
  const out = [], A = {}, N = {};
  if (davor && davor.art === 'abgesetzt') out.push('Wieder begonnen');
  alt.gaben.forEach((g) => { (A[gvSlot(g.zeit)] = A[gvSlot(g.zeit)] || []).push(g); });
  neu.gaben.forEach((g) => { (N[gvSlot(g.zeit)] = N[gvSlot(g.zeit)] || []).push(g); });
  const ad = [...new Set(alt.gaben.map((g) => g.dosis))], nd = [...new Set(neu.gaben.map((g) => g.dosis))];
  const pfeil = (a, b) => { const x = gvMenge(a), y = gvMenge(b); return x && y && x.e === y.e && x.n !== y.n ? (y.n < x.n ? 'Dosis reduziert: ' : 'Dosis erhöht: ') : 'Dosis geändert: '; };
  const einheitlich = ad.length === 1 && nd.length === 1;
  if (einheitlich && ad[0] !== nd[0]) out.push(pfeil(ad[0], nd[0]) + gvDosisText(ad[0]) + ' → ' + gvDosisText(nd[0]) + ' je Einnahme');
  for (const s of [...GV_SLOTS.map((x) => x[0]), 'Bei Bedarf']) {
    const a = A[s] || [], n = N[s] || [];
    if (a.length && !n.length) out.push(s + ' entfällt (' + a.map((g) => g.zeit).join(', ') + ')');
    else if (!a.length && n.length) out.push(s + ' neu (' + n.map((g) => g.zeit).join(', ') + ')');
    else if (a.length && n.length) {
      const az = a.map((g) => g.zeit).join(', '), nz = n.map((g) => g.zeit).join(', ');
      if (!einheitlich && a[0].dosis !== n[0].dosis) out.push(s + ': ' + gvDosisText(a[0].dosis) + ' → ' + gvDosisText(n[0].dosis));
      if (az !== nz) out.push(s + ': ' + az + ' → ' + nz + ' Uhr');
    }
  }
  if ((alt.tage || '') !== (neu.tage || '')) out.push('Tage: ' + (alt.tage || 'täglich') + ' → ' + (neu.tage || 'täglich'));
  const sa = gvSumme(alt.gaben), sn = gvSumme(neu.gaben);
  if (sa && sn && sa.e === sn.e && sa.n !== sn.n && !alt.tage && !neu.tage) out.push('Pro Tag: ' + gvMengeText(sa) + ' → ' + gvMengeText(sn));
  return out.length ? out : ['Unverändert: ' + gvKurz(neu)];
}

const GV_DOSIS_CSS = GV_CSS + `
.liste{display:grid;gap:12px}
.oben{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center}
.stand{display:inline-flex;align-items:center;gap:6px;font-size:14px;--mdc-icon-size:18px}
.stand.ab ha-icon{color:var(--error-color,#e53935)}.stand.an ha-icon{color:var(--success-color,#43a047)}.stand.pa ha-icon{color:var(--warning-color,#ffa600)}
.zeitachse{position:relative;height:74px;margin-top:12px;border-bottom:1px solid var(--divider-color)}
.ph{position:absolute;bottom:0;box-sizing:border-box;border-radius:4px 4px 0 0;overflow:hidden;padding:4px 8px;font-size:12px;line-height:1.3;border:0;border-right:2px solid var(--card-background-color,#000);display:flex;flex-direction:column;justify-content:flex-start;white-space:nowrap}
.ph.dosis{background:color-mix(in srgb,var(--primary-color) 38%,transparent);border-top:3px solid var(--primary-color)}
.ph.pause,.ph.abgesetzt{color:var(--secondary-text-color);height:26px;border-radius:0;justify-content:center}
.ph.pause{background:repeating-linear-gradient(135deg,color-mix(in srgb,var(--secondary-text-color) 26%,transparent) 0 4px,transparent 4px 9px)}
.ph.abgesetzt{border-left:3px solid var(--error-color,#e53935)}
.ph.geplant{opacity:.65;border-top-style:dashed}
.heute{position:absolute;top:0;bottom:0;border-left:1px dashed var(--primary-text-color)}
.heute span{position:absolute;top:-4px;right:4px;font-size:11px;color:var(--secondary-text-color)}
.achse{display:flex;justify-content:space-between;font-size:11px;color:var(--secondary-text-color);margin-top:4px}
ul{list-style:none;margin:10px 0 0;padding:0}
li{display:grid;grid-template-columns:92px 1fr auto;gap:4px 10px;padding:8px 0;border-top:1px solid var(--divider-color);font-size:14px;align-items:start}
li .d{color:var(--secondary-text-color);font-variant-numeric:tabular-nums}li .d b{display:block;font-weight:500;font-size:12px;color:var(--primary-text-color)}
li .t div:first-child{font-weight:500}
.warn{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-top:10px;padding:10px 12px;border-radius:10px;border:1px solid var(--warning-color,#ffa600);font-size:14px;--mdc-icon-size:20px}
.warn ha-icon{color:var(--warning-color,#ffa600)}
.gleich{display:grid;grid-template-columns:minmax(0,1fr) auto auto;gap:2px 12px;align-items:center;border-top:1px solid var(--divider-color);padding:6px 0;font-size:14px}
.aend{padding:10px 0;border-top:1px solid var(--divider-color)}.aend .kopf{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;font-size:14px}.aend .wer{flex:1 1 220px;min-width:0}.aend .wer b{font-weight:500}.aend .kn{display:flex;flex-wrap:wrap;gap:8px}
.spalten{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,380px),1fr));gap:0 28px}
form{margin-top:12px;padding:12px;border:1px solid var(--primary-color);border-radius:12px;display:grid;gap:12px}
.slots{display:grid;gap:8px}.slot{display:grid;grid-template-columns:96px 104px minmax(0,1fr);gap:8px;align-items:center;font-size:14px}
label.haken{display:flex;gap:8px;align-items:center;font-size:14px}label.haken input{min-height:0;width:20px;height:20px}
label.feld{display:grid;gap:4px;font-size:13px;color:var(--secondary-text-color)}
@container (max-width:520px){li{grid-template-columns:1fr auto}li .d{grid-column:1/2}li .d b{display:inline}li .t{grid-column:1/2}li>button{grid-row:1/3;grid-column:2}.slot{grid-template-columns:84px 100px minmax(0,1fr)}}
`;

class GesundheitDosisVerlauf extends HTMLElement {
  setConfig(c) { this._config = c || {}; this._tage = this._tage == null ? 30 : this._tage; }
  getCardSize() { return 8; }
  getGridOptions() { return { columns: 'full' }; }
  zeitraum(t) { this._tage = t; if (this._daten && !this._form) this._zeichnen(); }
  set hass(h) {
    this._hass = h;
    // Nur neu laden, wenn sich an den Medikamenten etwas geändert hat
    let sig = '';
    for (const id in h.states) {
      const s = h.states[id];
      if (id.startsWith('sensor.') && s.attributes.medication && s.attributes.times) sig += id + s.attributes.dosage + s.attributes.times + (s.state === 'paused' ? 'p' : s.state === 'unavailable' ? 'u' : '') + ';';
    }
    if (sig !== this._sig) { this._sig = sig; clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), this._daten ? 1500 : 0); }
  }
  connectedCallback() { if (this._daten && this._hass) this._laden(); }

  _dienst(service, data, antwort) {
    return this._hass.callWS({ type: 'call_service', domain: 'gesundheit_plus', service: 'dosis_' + service, service_data: data || {}, return_response: antwort !== false });
  }
  async _laden() {
    try {
      const r = (await this._dienst('verlauf')).response;
      this._daten = r; this._fehler = null;
    } catch (e) { this._fehler = 'Dosisverlauf nicht lesbar: ' + ((e && e.message) || e); }
    if (!this._form) this._zeichnen();
  }
  _melden(text) { this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message: text }, bubbles: true, composed: true })); }

  _sicht(m) {
    const heute = this._daten.heute, P = m.phasen;
    const gilt = P.filter((p) => p.ab <= heute).pop() || null, plan = P.filter((p) => p.ab > heute);
    const j = m.jetzt, live = j ? j.gaben : [];
    let abweichung = null;
    if (gilt && j) {
      if (gilt.art === 'dosis' && gvGabenKey(gilt.gaben, gilt.tage) !== gvGabenKey(live, j.tage)) abweichung = live.length ? 'Die Erinnerung steht noch auf ' + gvKurz({ art: 'dosis', gaben: live, tage: j.tage }) + ' (' + live.map((g) => g.zeit).join(', ') + ').' : 'Die Erinnerung ist ausgeschaltet.';
      else if (gilt.art === 'abgesetzt' && live.length && live[0].zeit !== 'Bedarf') abweichung = 'Abgesetzt, aber die Erinnerung ist noch an.';
    }
    return { gilt, plan, abweichung };
  }

  _ziel(m, gilt) {
    // Welcher Eintrag in gesundheit_plus gehört zur geltenden Dosis? null = nicht eindeutig
    const l = (m.jetzt && m.jetzt.eintraege) || [], an = l.filter((x) => x.aktiv);
    if (gilt.art !== 'dosis') return an;
    if ([...new Set(gilt.gaben.map((g) => g.dosis))].length !== 1) return null;
    const z = an.length ? an : l.filter((x) => x.dosis === gilt.gaben[0].dosis).concat(l.length === 1 ? l : []).slice(0, 1);
    return z.length === 1 && gilt.gaben[0].zeit !== 'Bedarf' ? z : null;
  }
  async _anpassen(m) {
    const { gilt } = this._sicht(m), ziel = this._ziel(m, gilt);
    if (!ziel || !ziel.length) throw new Error('Bitte unter Einstellungen von Hand anpassen');
    for (const z of ziel) {
      const d = { id: z.id, aktiv: gilt.art === 'dosis' };
      if (gilt.art === 'dosis') {
        d.dosierung = gilt.gaben[0].dosis; d.zeiten = gilt.gaben.map((g) => g.zeit);
        if ((gilt.tage || '').indexOf('/') < 0) d.wochentage = gilt.tage || 'täglich';
      }
      await this._hass.callWS({ type: 'call_service', domain: 'gesundheit_plus', service: 'medikament_speichern', service_data: d, return_response: true });
    }
  }

  _achse(medis) {
    const heute = gvTag(this._daten.heute);
    const erst = Math.min(...medis.flatMap((m) => m.phasen.map((p) => gvTag(p.ab).getTime())), heute.getTime());
    let a = this._tage ? Math.max(erst, heute.getTime() - (this._tage - 1) * GV_TAG) : erst;
    if (heute.getTime() - a < 6 * GV_TAG) a = heute.getTime() - 6 * GV_TAG;
    const letzte = Math.max(...medis.flatMap((m) => m.phasen.map((p) => gvTag(p.ab).getTime())));
    const b = letzte > heute.getTime() ? letzte + 7 * GV_TAG : heute.getTime() + GV_TAG;
    return { a, b, heute: heute.getTime() };
  }
  _balken(m, x) {
    const P = m.phasen, breit = x.b - x.a, tag = (p) => { const s = gvSumme(p.gaben); return s ? s.n : 1; };
    const hoch = Math.max(...P.filter((p) => p.art === 'dosis').map(tag), 0.0001);
    let h = '';
    P.forEach((p, i) => {
      const s = Math.max(gvTag(p.ab).getTime(), x.a), e = Math.min(i + 1 < P.length ? gvTag(P[i + 1].ab).getTime() : x.b, x.b);
      if (e <= s) return;
      const kurz = gvKurz(p).split(' · '), hoehe = p.art === 'dosis' ? 'height:' + (28 + 46 * tag(p) / hoch) + 'px;' : '';
      const text = p.art === 'dosis' ? '<b>' + gvEsc(kurz[0]) + '</b><span class="grau">' + gvEsc(kurz[1] || '') + '</span>' : gvEsc(p.art === 'pause' ? 'Erinnerungen aus' : 'Abgesetzt');
      h += '<div class="ph ' + p.art + (gvTag(p.ab).getTime() > x.heute ? ' geplant' : '') + '" style="left:' + ((s - x.a) / breit * 100).toFixed(2) + '%;width:' + ((e - s) / breit * 100).toFixed(2) + '%;' + hoehe + '" title="' + gvEsc('ab ' + gvDatum(p.ab) + ': ' + gvKurz(p)) + '">' + text + '</div>';
    });
    if (x.b > x.heute + GV_TAG) h += '<div class="heute" style="left:' + ((x.heute + GV_TAG / 2 - x.a) / breit * 100).toFixed(2) + '%"><span>heute</span></div>';
    const n = 4, marken = [];
    for (let i = 0; i <= n; i++) marken.push(gvDatum(new Date(x.a + (breit - GV_TAG) * i / n)));
    return '<div class="zeitachse" role="img" aria-label="' + gvEsc('Dosisverlauf ' + m.name + ': ' + P.map((p) => 'ab ' + gvDatum(p.ab) + ' ' + gvKurz(p)).join('; ')) + '">' + h + '</div><div class="achse" aria-hidden="true">' + [...new Set(marken)].map((t) => '<span>' + t + '</span>').join('') + '</div>';
  }

  _formular(m) {
    const f = this._form;
    const slots = f.slots.map((s, i) => '<div class="slot"><span>' + s.name + '</span><input type="time" data-i="' + i + '" data-f="zeit" value="' + gvEsc(s.zeit) + '" aria-label="' + s.name + ' Uhrzeit"><input type="text" data-i="' + i + '" data-f="dosis" value="' + gvEsc(s.dosis) + '" placeholder="entfällt" aria-label="' + s.name + ' Dosis"></div>').join('');
    const arten = [['dosis', 'Dosis'], ['abgesetzt', 'Abgesetzt'], ['pause', 'Pause']];
    return '<form><div class="reihe"><b>' + (f.id ? 'Eintrag ändern' : 'Änderung eintragen') + '</b></div>'
      + '<div class="reihe" role="group" aria-label="Art">' + arten.map((a) => '<button type="button" data-a="art" data-v="' + a[0] + '" aria-pressed="' + (f.art === a[0]) + '">' + a[1] + '</button>').join('') + '</div>'
      + '<label class="feld">Gilt ab<input type="date" data-f="ab" value="' + f.ab + '"></label>'
      + (f.art !== 'dosis' ? '' : f.bedarf ? '<label class="feld">Dosis bei Bedarf<input type="text" data-i="0" data-f="dosis" value="' + gvEsc(f.slots[0].dosis) + '"></label>' : '<div class="slots">' + slots + '<div class="grau">Leere Dosis = Einnahme entfällt.</div></div>')
      + '<label class="feld">Notiz<input type="text" data-f="notiz" maxlength="500" value="' + gvEsc(f.notiz) + '" placeholder="z. B. vom Arzt angeordnet"></label>'
      + (f.bedarf || f.art === 'pause' ? '' : '<label class="haken"><input type="checkbox" data-f="mit"' + (f.mit ? ' checked' : '') + '>Erinnerung gleich mit umstellen (nur wenn die Änderung schon gilt)</label>')
      + (f.fehler ? '<div class="fehler" role="alert">' + gvEsc(f.fehler) + '</div>' : '')
      + '<div class="reihe"><button type="button" class="voll" data-a="speichern"' + (f.laeuft ? ' disabled' : '') + '>' + (f.laeuft ? 'Speichert …' : 'Speichern') + '</button><button type="button" data-a="abbrechen">Abbrechen</button>'
      + (f.id && m.phasen.length > 1 ? '<button type="button" class="schub" data-a="loeschen">' + (f.sicher ? 'Wirklich löschen?' : 'Löschen') + '</button>' : '') + '</div></form>';
  }

  _zeichnen() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.addEventListener('click', (ev) => this._klick(ev));
      this.shadowRoot.addEventListener('input', (ev) => this._eingabe(ev));
      this.shadowRoot.addEventListener('submit', (ev) => { ev.preventDefault(); this._speichern(); });
    }
    if (!this._daten) { this.shadowRoot.innerHTML = '<style>' + GV_DOSIS_CSS + '</style><div class="karte ' + (this._fehler ? 'fehler' : 'grau') + '">' + gvEsc(this._fehler || 'Wird geladen …') + '</div>'; return; }
    const D = this._daten.medis, heute = this._daten.heute;
    const mit = D.filter((m) => m.phasen.length > 1 || m.phasen[0].art !== 'dosis' || (this._form && this._form.name === m.name) || this._sicht(m).abweichung), ohne = D.filter((m) => mit.indexOf(m) < 0 && !m.name.endsWith('(bei Bedarf)')); // unveränderte Bedarfsmedikamente stehen unter Einstellungen
    if (this._config.ansicht === 'einstellungen') { this._einstellungen(D); return; }
    const letzte = (m) => m.phasen[m.phasen.length - 1].ab;
    mit.sort((a, b) => (letzte(a) < letzte(b) ? 1 : letzte(a) > letzte(b) ? -1 : a.name.localeCompare(b.name, 'de')));
    let h = '<style>' + GV_DOSIS_CSS + '</style><div class="liste">';
    if (this._fehler) h += '<div class="karte fehler">' + gvEsc(this._fehler) + '</div>';
    const x = mit.length ? this._achse(mit) : null;
    mit.forEach((m) => {
      const s = this._sicht(m), g = s.gilt, su = g && g.art === 'dosis' && !g.tage ? gvSumme(g.gaben) : null;
      const ic = !g ? ['', 'mdi:calendar-clock'] : g.art === 'dosis' ? ['an', 'mdi:pill'] : g.art === 'pause' ? ['pa', 'mdi:pause-circle'] : ['ab', 'mdi:close-octagon'];
      h += '<div class="karte" data-n="' + gvEsc(m.name) + '"><div class="oben"><h3>' + gvEsc(m.name) + '</h3><span class="stand ' + ic[0] + '"><ha-icon icon="' + ic[1] + '"></ha-icon>'
        + gvEsc(!g ? 'Geplant' : g.art === 'abgesetzt' ? 'Abgesetzt seit ' + gvDatum(g.ab) : g.art === 'pause' ? 'Erinnerungen aus seit ' + gvDatum(g.ab) : gvKurz(g) + ' seit ' + gvDatum(g.ab)) + '</span>'
        + (su ? '<span class="grau">' + gvEsc(gvMengeText(su)) + ' pro Tag</span>' : '')
        + '<button class="schub" data-a="neu"><ha-icon icon="mdi:plus"></ha-icon>Änderung</button></div>';
      h += this._balken(m, x);
      if (s.abweichung) {
        const geht = (this._ziel(m, g) || []).length;
        h += '<div class="warn"><ha-icon icon="mdi:bell-alert"></ha-icon><span>' + gvEsc(s.abweichung) + '</span>' + (geht ? '<button data-a="anpassen"' + (this._laeuft ? ' disabled' : '') + '>Erinnerung anpassen</button>' : '<span class="grau">Bitte unter „Einstellungen“ von Hand anpassen.</span>') + '</div>';
      }
      if (this._form && this._form.name === m.name) h += this._formular(m);
      let dosis = null; const zeilen = [];
      m.phasen.forEach((p, i) => { zeilen.push([p, gvAenderung(dosis, p, m.phasen[i - 1])]); if (p.art === 'dosis') dosis = p; });
      h += '<ul>' + zeilen.reverse().map(([p, t]) => '<li><span class="d">' + gvDatum(p.ab) + (p.ab > heute ? ' <b>geplant</b>' : '') + '</span><span class="t">' + t.map((y) => '<div>' + gvEsc(y) + '</div>').join('') + (p.notiz ? '<div class="grau">' + gvEsc(p.notiz) + '</div>' : '') + '</span>'
        + '<button class="icon" data-a="aendern" data-id="' + p.id + '" aria-label="Eintrag vom ' + gvDatum(p.ab) + ' ändern"><ha-icon icon="mdi:pencil"></ha-icon></button></li>').join('') + '</ul></div>';
    });
    if (ohne.length) {
      h += '<div class="karte"><h3 style="margin-bottom:8px">Bisher ohne Änderung</h3><div class="spalten">' + ohne.map((m) => { const p = m.phasen[0]; return '<div class="gleich" data-n="' + gvEsc(m.name) + '"><span>' + gvEsc(m.name.replace(' (bei Bedarf)', '')) + '<br><span class="grau">' + gvEsc(gvKurz(p)) + '</span></span><span class="grau">seit ' + gvDatum(p.ab) + '</span><button class="icon" data-a="neu" aria-label="Änderung für ' + gvEsc(m.name) + ' eintragen"><ha-icon icon="mdi:plus"></ha-icon></button></div>'; }).join('') + '</div></div>';
    }
    this.shadowRoot.innerHTML = h + '</div>';
  }

  // Kurzfassung für die Einstellungsseite: jedes feste Medikament mit "Dosis geändert" und "Abgesetzt"
  _einstellungen(D) {
    const da = D.filter((m) => {
      if (m.name.endsWith('(bei Bedarf)') || !m.jetzt) return false;
      const s = this._sicht(m);
      return !s.gilt || s.gilt.art !== 'abgesetzt' || s.plan.length || s.abweichung || (this._form && this._form.name === m.name);
    });
    const zeile = (m) => {
      const s = this._sicht(m), g = s.gilt, n = gvEsc(m.name), sperre = this._laeuft ? ' disabled' : '';
      const plan = s.plan.map((p) => '<br><span class="grau">geplant ab ' + gvDatum(p.ab) + ': ' + gvEsc(gvKurz(p)) + '</span>').join('');
      let h = '<div class="aend" data-n="' + n + '"><div class="kopf"><span class="wer"><b>' + n + '</b><br><span class="grau">' + (g ? gvEsc(gvKurz(g)) + ' seit ' + gvDatum(g.ab) : 'noch nicht begonnen') + '</span>' + plan + '</span><span class="kn">'
        + '<button data-a="neu" data-v="dosis"' + sperre + ' aria-label="' + n + ': Dosis geändert"><ha-icon icon="mdi:swap-vertical"></ha-icon>Dosis geändert</button>'
        + (g && g.art === 'abgesetzt' ? '' : '<button data-a="neu" data-v="abgesetzt"' + sperre + ' aria-label="' + n + ': Abgesetzt"><ha-icon icon="mdi:close-octagon-outline"></ha-icon>Abgesetzt</button>') + '</span></div>';
      if (s.abweichung) h += '<div class="warn"><ha-icon icon="mdi:bell-alert"></ha-icon><span>' + gvEsc(s.abweichung) + '</span>' + ((this._ziel(m, g) || []).length ? '<button data-a="anpassen"' + sperre + '>Erinnerung anpassen</button>' : '<span class="grau">Bitte oben mit dem Stift anpassen.</span>') + '</div>';
      return h + (this._form && this._form.name === m.name ? this._formular(m) : '') + '</div>';
    };
    const neu = da.filter((m) => m.phasen.length === 1), schon = da.filter((m) => m.phasen.length > 1);
    const karte = (titel, l) => (l.length ? '<div class="karte"><h3 style="margin-bottom:8px">' + titel + '</h3>' + l.map(zeile).join('') + '</div>' : '');
    this.shadowRoot.innerHTML = '<style>' + GV_DOSIS_CSS + '</style><div class="liste">' + (this._fehler ? '<div class="karte fehler">' + gvEsc(this._fehler) + '</div>' : '') + karte('Bisher ohne Änderung', neu) + karte('Schon einmal geändert', schon) + '</div>';
  }

  _oeffnen(m, p, art) {
    const basis = p && p.art === 'dosis' ? p : m.phasen.filter((q) => q.art === 'dosis' && (!p || q.ab <= p.ab)).pop();
    const gaben = basis ? basis.gaben : [], bedarf = m.name.endsWith('(bei Bedarf)');
    let slots;
    if (bedarf) slots = [{ name: 'Bei Bedarf', zeit: 'Bedarf', dosis: gaben[0] ? gaben[0].dosis : '' }];
    else {
      slots = gaben.map((g) => ({ name: gvSlot(g.zeit), zeit: g.zeit, dosis: g.dosis }));
      GV_SLOTS.forEach((s) => { if (s[0] !== 'Nachmittags' && !slots.some((y) => y.name === s[0])) slots.push({ name: s[0], zeit: s[3], dosis: '' }); });
      slots.sort((a, b) => (a.zeit < b.zeit ? -1 : 1));
    }
    this._form = { name: m.name, id: p ? p.id : null, art: p ? p.art : art || 'dosis', ab: p ? p.ab : this._daten.heute, slots, tage: basis ? basis.tage : '', notiz: p ? p.notiz || '' : '', bedarf, mit: !p };
    this._zeichnen();
    const f = this.shadowRoot.querySelector('form'); if (f) f.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  _eingabe(ev) {
    const t = ev.target, f = this._form; if (!f || !t.dataset.f) return;
    if (t.dataset.i != null) f.slots[+t.dataset.i][t.dataset.f] = t.value; else f[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value;
  }
  async _speichern() {
    const f = this._form; if (!f || f.laeuft) return;
    const gaben = f.slots.filter((s) => s.dosis.trim()).map((s) => ({ zeit: s.zeit, dosis: s.dosis.trim() }));
    f.fehler = !f.ab ? 'Bitte ein Datum wählen.' : f.art === 'dosis' && !gaben.length ? 'Keine Dosis eingetragen. Zum Beenden „Abgesetzt“ wählen.' : f.art === 'dosis' && new Set(gaben.map((g) => g.zeit)).size !== gaben.length ? 'Zwei Einnahmen haben dieselbe Uhrzeit.' : null;
    if (f.fehler) { this._zeichnen(); return; }
    f.laeuft = true; this._zeichnen();
    try {
      const d = { name: f.name, ab: f.ab, art: f.art, notiz: f.notiz };
      if (f.art === 'dosis') { d.gaben = gaben; d.tage = f.tage || ''; }
      if (f.id) d.id = f.id;
      await this._dienst('eintragen', d);
      this._form = null;
      await this._laden();
      const m = this._daten.medis.find((y) => y.name === f.name);
      if (f.mit && m && this._sicht(m).abweichung) await this._umstellen(m); else this._melden(f.name + ': gespeichert');
      this.dispatchEvent(new CustomEvent('dosis-gespeichert'));
    } catch (e) { f.laeuft = false; f.fehler = (e && e.message) || String(e); this._form = f; this._zeichnen(); }
  }
  async _umstellen(m) {
    this._laeuft = true; this._zeichnen();
    try { await this._anpassen(m); this._melden(m.name + ': Erinnerung angepasst'); } catch (e) { this._melden(m.name + ': ' + ((e && e.message) || e)); }
    this._laeuft = false; await this._laden();
  }
  async _klick(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled) return;
    const a = b.dataset.a, halter = b.closest('[data-n]'), m = halter && this._daten.medis.find((y) => y.name === halter.dataset.n);
    if (a === 'neu') this._oeffnen(m, null, b.dataset.v);
    else if (a === 'aendern') this._oeffnen(m, m.phasen.find((p) => p.id === b.dataset.id));
    else if (a === 'art') { this._form.art = b.dataset.v; this._form.fehler = null; this._zeichnen(); }
    else if (a === 'abbrechen') { this._form = null; this._zeichnen(); }
    else if (a === 'speichern') this._speichern();
    else if (a === 'anpassen') this._umstellen(m);
    else if (a === 'loeschen') {
      if (!this._form.sicher) { this._form.sicher = true; this._zeichnen(); return; }
      try { await this._dienst('loeschen', { id: this._form.id }); this._form = null; await this._laden(); } catch (e) { this._form.fehler = (e && e.message) || String(e); this._zeichnen(); }
    }
  }
}
if (!customElements.get('gesundheit-dosis-verlauf')) customElements.define('gesundheit-dosis-verlauf', GesundheitDosisVerlauf);

window.customCards = window.customCards || [];
window.customCards.push({ type: 'gesundheit-dosis-verlauf', name: 'Gesundheit+ Dosisverlauf', description: 'Dosis je Medikament über die Zeit, abgesetzt und geplant' });
