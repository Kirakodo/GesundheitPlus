/*
 * Gesundheit+ Dosisverlauf (custom:gesundheit-dosis-verlauf): Dosis je Medikament über die Zeit,
 * abgesetzt, pausiert, geplant (Dienst gesundheit_plus.dosis_verlauf).
 * Den Zeitraum gibt die Statistik-Seite über zeitraum(tage) vor, 0 = alles.
 *
 * Dosis ändern, Absetzen, Pausieren und Wieder beginnen laufen überall über dasselbe Formular:
 *   window.gesundheitPlus.dosis(hass, name, { art, id }). Medikamente, Einstellungen, "Jetzt fällig" und der
 *   Dosisverlauf öffnen nur dieses. Nach jeder Änderung meldet window das Ereignis "gesundheit-dosis".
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

const GV_WOCHE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const GV_BEDARF = ' (bei Bedarf)';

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
.stoff{color:var(--secondary-text-color);font-size:13px;font-weight:400;overflow-wrap:anywhere}
.reihe{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.schub{margin-left:auto}
.fehler{color:var(--error-color,#e53935);font-size:14px}
.frage{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:12px;border-radius:12px;border:1px solid var(--warning-color,#ffa600);font-size:14px;margin-top:10px}
.frage>span{flex:1 1 calc(100% - 40px);min-width:0}.frage ha-icon{color:var(--warning-color,#ffa600)}.frage b{font-weight:500}
.zurueck{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;font-size:13px;color:var(--secondary-text-color);margin-top:10px}
.schalter{appearance:none;-webkit-appearance:none;flex:none;width:44px;height:26px;min-height:0;padding:0;border-radius:99px;border:1px solid var(--divider-color);background:var(--secondary-background-color);position:relative;cursor:pointer;margin:0;transition:background .15s}
.schalter::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--secondary-text-color);transition:transform .15s}
.schalter:checked{background:var(--primary-color);border-color:var(--primary-color)}.schalter:checked::after{transform:translateX(18px);background:#fff}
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

/* ------------------------------------------------------------------ Gemeinsames */

const gvDienst = (hass, service, data) => hass.callWS({ type: 'call_service', domain: 'gesundheit_plus', service, service_data: data || {}, return_response: true }).then((r) => r.response);
const gvFehler = (e) => ((e && e.message) || String(e)).replace(/^Validation error: /, '');
function gvMelden(text, knopf) {
  const ziel = document.querySelector('home-assistant') || document.body;
  ziel.dispatchEvent(new CustomEvent('hass-notification', { detail: { message: text, duration: knopf ? 8000 : 4000, action: knopf }, bubbles: true, composed: true }));
}
const gvGeaendert = () => window.dispatchEvent(new CustomEvent('gesundheit-dosis'));
// Wirkstoff und Handelsname als kleine Zeile, m kommt aus dosis_verlauf oder einstellungen
const gvStoff = (m) => (m && m.zusatz ? '<div class="stoff">' + gvEsc(m.zusatz) + '</div>' : '');
const gvName = (n) => n.replace(GV_BEDARF, '');
const gvPlusTage = (iso, n) => { const d = gvTag(iso); d.setDate(d.getDate() + n); return gvIso(d); };
// Geltende Phase und noch offene Planung eines Medikaments aus der Antwort von dosis_verlauf
const gvGilt = (m) => m.phasen.find((p) => p.id === m.gilt) || null;
const gvPlan = (m) => m.phasen.filter((p) => p.umstellen || p.fragen);
// Alte und neue Dosis können zwei Einträge mit demselben Namen sein. Ruhen alle, zählen nur die mit der zuletzt
// geltenden Dosis: sonst schaltet "Erinnerungen an" die frühere Dosis ein
function gvAktuelle(m, eintraege) {
  const an = eintraege.filter((e) => e.aktiv);
  if (an.length || eintraege.length < 2) return an.length ? an : eintraege;
  const p = m && m.phasen.filter((x) => x.art === 'dosis' && !x.umstellen && !x.fragen).pop();
  const passt = p ? eintraege.filter((e) => p.gaben.some((g) => g.dosis.split(' + ').indexOf(e.dosierung) >= 0 && e.zeiten.indexOf(g.zeit) >= 0)) : [];
  return passt.length ? passt : eintraege; // unklar: alle mit ihrer Dosis zeigen statt zu raten
}
const gvPlanText = (p) => (p.art === 'abgesetzt' ? 'Absetzen geplant ab ' + gvDatum(p.ab) : p.art === 'pause' ? 'Pause geplant ab ' + gvDatum(p.ab) : 'Ab ' + gvDatum(p.ab) + ': ' + gvKurz(p));

async function gvZurueck(hass, name) {
  try { await gvDienst(hass, 'dosis_rueckgaengig', { name }); gvMelden(gvName(name) + ': rückgängig gemacht'); } catch (e) { gvMelden(gvName(name) + ': ' + gvFehler(e)); }
  gvGeaendert();
}
// Fragen am Stichtag und "Rückgängig" sehen überall gleich aus; Klicks verarbeitet gvKlick
function gvFragen(m, sperre) {
  return (m.fragen || []).map((id) => {
    const p = m.phasen.find((x) => x.id === id), n = gvEsc(gvName(m.name));
    const text = p.art === 'abgesetzt' ? 'Wird ' + n + ' jetzt abgesetzt?' : p.art === 'pause' ? 'Wird ' + n + ' jetzt pausiert?' : 'Gilt für ' + n + ' jetzt die neue Dosis (' + gvEsc(gvKurz(p)) + ')?', stoff = m.zusatz ? gvEsc(m.zusatz) + '. ' : '';
    const ja = p.art === 'abgesetzt' ? 'Ja, absetzen' : p.art === 'pause' ? 'Ja, pausieren' : 'Ja, umstellen', d = ' data-n="' + gvEsc(m.name) + '" data-id="' + id + '"' + (sperre ? ' disabled' : '');
    return '<div class="frage" role="group" aria-label="Frage"><ha-icon icon="mdi:help-circle"></ha-icon><span><b>' + text + '</b><br><span class="grau">' + stoff + 'Geplant ab ' + gvDatum(p.ab) + (p.notiz ? ' · ' + gvEsc(p.notiz) : '') + '. Bis zur Antwort bleibt die Erinnerung unverändert.</span></span>'
      + '<button class="voll" data-gv="ja"' + d + '>' + ja + '</button><button data-gv="nein"' + d + '>Nein, wie bisher</button><button data-gv="datum"' + d + '>Anderes Datum</button></div>';
  }).join('');
}
function gvZurueckHtml(m) {
  if (!m.zurueck) return '';
  const t = new Date(m.zurueck.zeit), heute = t.toDateString() === new Date().toDateString();
  return '<div class="zurueck"><span>Zuletzt geändert ' + (heute ? 'um ' + t.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' }) + ' Uhr' : 'am ' + gvDatum(t)) + ': ' + gvEsc(m.zurueck.text) + '</span><button data-gv="zurueck" data-n="' + gvEsc(m.name) + '"><ha-icon icon="mdi:undo"></ha-icon>Rückgängig</button></div>';
}
// true, wenn der Knopf hierher gehörte
function gvKlick(hass, b) {
  const a = b.dataset.gv, name = b.dataset.n;
  if (!a) return false;
  if (a === 'dosis' || a === 'abgesetzt' || a === 'pause') gvOeffnen(hass, name, { art: a });
  else if (a === 'datum') gvOeffnen(hass, name, { id: b.dataset.id });
  else if (a === 'zurueck') { b.disabled = true; gvZurueck(hass, name); }
  else if (a === 'ja' || a === 'nein') {
    b.parentElement.querySelectorAll('button').forEach((x) => { x.disabled = true; });
    gvDienst(hass, 'dosis_antworten', { id: b.dataset.id, antwort: a })
      .then(() => gvMelden(gvName(name) + (a === 'ja' ? ': übernommen' : ': bleibt wie bisher'), { text: 'Rückgängig', action: () => gvZurueck(hass, name) }), (e) => gvMelden(gvName(name) + ': ' + gvFehler(e)))
      .finally(gvGeaendert);
  }
  return true;
}
// Die Knöpfe "Dosis ändern" und "Absetzen" bzw. "Wieder beginnen", überall mit denselben Worten
function gvKnoepfe(m, sperre) {
  const g = gvGilt(m), n = ' data-n="' + gvEsc(m.name) + '"' + (sperre ? ' disabled' : ''), von = ' aria-label="' + gvEsc(gvName(m.name)) + ': ';
  if (g && g.art === 'abgesetzt') return '<button data-gv="dosis"' + n + von + 'Wieder beginnen"><ha-icon icon="mdi:restart"></ha-icon>Wieder beginnen</button>';
  return '<button data-gv="dosis"' + n + von + 'Dosis ändern"><ha-icon icon="mdi:swap-vertical"></ha-icon>Dosis ändern</button><button data-gv="abgesetzt"' + n + von + 'Absetzen"><ha-icon icon="mdi:close-octagon-outline"></ha-icon>Absetzen</button>';
}

/* ------------------------------------------------------------------ Formular */

const GV_DIALOG_CSS = `
dialog{border:0;padding:0;background:var(--ha-card-background,var(--card-background-color,#fff));color:var(--primary-text-color);border-radius:20px;width:min(520px,calc(100vw - 24px));max-height:calc(100dvh - 24px);overflow:auto;overscroll-behavior:contain;box-shadow:0 12px 40px rgba(0,0,0,.35)}
dialog::backdrop{background:rgba(0,0,0,.5)}
form{display:grid;gap:16px;padding:20px}
h2{font-size:19px;font-weight:500;margin:0;overflow-wrap:anywhere}
.slots{display:grid;gap:8px}.slot{display:grid;grid-template-columns:92px 104px minmax(0,1fr);gap:8px;align-items:center;font-size:14px}
.gruppe,label.feld{display:grid;gap:6px;font-size:13px;color:var(--secondary-text-color)}
select,input{color-scheme:light dark;min-width:0}input[type=text],input[type=date]{width:100%;font-size:16px}input[type=time]{font-size:16px}
label.haken{display:flex;gap:12px;align-items:center;justify-content:space-between;font-size:14px}
.tage{display:flex;flex-wrap:wrap;gap:6px}.tage button{min-width:42px;justify-content:center;padding:6px 8px}
.datum{display:grid;grid-template-columns:auto auto minmax(0,1fr);gap:8px}
.folge{border-radius:12px;padding:12px 14px;background:color-mix(in srgb,var(--primary-color) 12%,transparent);font-size:14px;line-height:1.45}.folge b{font-weight:500}.folge ul{list-style:disc;margin:4px 0 0;padding-left:18px}
.ende{display:flex;flex-wrap:wrap;gap:8px;justify-content:flex-end}.ende button{min-height:44px;padding:8px 18px;font-size:14px}.ende .links{margin-right:auto;color:var(--error-color,#e53935)}
.ende .sicher{background:var(--error-color,#e53935);border-color:var(--error-color,#e53935);color:#fff}
@media (max-width:480px){.slot{grid-template-columns:78px 100px minmax(0,1fr)}form{padding:16px}}
`;

class GesundheitDosisDialog extends HTMLElement {
  async oeffnen(hass, name, o) {
    this._hass = hass; this._name = name;
    this.attachShadow({ mode: 'open' }).innerHTML = '<style>' + GV_CSS + GV_DIALOG_CSS + '</style><dialog aria-labelledby="t"><form><h2 id="t">' + gvEsc(gvName(name)) + '</h2><div class="grau">Wird geladen …</div></form></dialog>';
    const d = this._d = this.shadowRoot.querySelector('dialog');
    d.addEventListener('close', () => this.remove());
    d.addEventListener('click', (ev) => this._klick(ev));
    d.addEventListener('input', (ev) => this._eingabe(ev));
    d.addEventListener('submit', (ev) => { ev.preventDefault(); this._speichern(); });
    d.showModal();
    try {
      const r = await gvDienst(hass, 'dosis_verlauf'), m = r.medis.find((x) => x.name === name);
      if (!m) throw new Error('Dieses Medikament ist nicht (mehr) eingetragen.');
      this._heute = r.heute; this._m = m; this._start(o || {});
    } catch (e) {
      this.shadowRoot.querySelector('form').innerHTML = '<h2 id="t">' + gvEsc(gvName(name)) + '</h2><div class="fehler" role="alert">' + gvEsc(gvFehler(e)) + '</div><div class="ende"><button type="button" data-a="abbrechen">Schließen</button></div>';
    }
  }
  _start(o) {
    const m = this._m, p = o.id ? m.phasen.find((x) => x.id === o.id) : null, gilt = gvGilt(m);
    const basis = p && p.art === 'dosis' ? p : gilt && gilt.art === 'dosis' ? gilt : m.phasen.filter((q) => q.art === 'dosis' && !q.umstellen && !q.fragen && (!p || q.ab <= p.ab)).pop() || m.phasen.find((q) => q.art === 'dosis');
    const gaben = basis ? basis.gaben : [], bedarf = m.name.endsWith(GV_BEDARF);
    let slots;
    if (bedarf) slots = [{ name: 'Bei Bedarf', zeit: 'Bedarf', dosis: gaben[0] ? gaben[0].dosis : '' }];
    else {
      slots = gaben.map((g) => ({ name: gvSlot(g.zeit), zeit: g.zeit, dosis: g.dosis }));
      GV_SLOTS.forEach((s) => { if (s[0] !== 'Nachmittags' && !slots.some((y) => y.name === s[0])) slots.push({ name: s[0], zeit: s[3], dosis: '' }); });
      slots.sort((a, b) => (a.zeit < b.zeit ? -1 : 1));
    }
    const text = basis ? basis.tage || '' : '', tage = text ? GV_WOCHE.map((w, i) => (text.split(/[,\s]+/).indexOf(w) >= 0 ? i : -1)).filter((i) => i >= 0) : [0, 1, 2, 3, 4, 5, 6];
    this._f = { weg: [], alt: p, id: p ? p.id : null, art: p ? p.art : o.art || 'dosis', ab: p ? p.ab : this._heute, slots, tage, tageRoh: text.indexOf('/') >= 0 ? text : null, notiz: p ? p.notiz || '' : '', bedarf, um: !p || !p.fragen || p.art !== 'dosis' || p.ab <= this._heute, neu: !p && gilt && gilt.art === 'abgesetzt' };
    this._zeichnen();
  }
  // Beim Absetzen lassen sich einzelne Einnahmen wählen; die übrigen laufen als neue Dosis weiter
  _wahl() { return this._f.bedarf ? [] : this._f.slots.filter((s) => s.dosis.trim() && s.zeit); }
  // Wer eine laufende Dosis später absetzt oder pausiert, beendet sie: ihr Eintrag bleibt, ein neuer kommt dazu
  _id() { const f = this._f; return f.alt && f.alt.art === 'dosis' && f.art !== 'dosis' && f.ab > f.alt.ab ? null : f.id; }
  _teil() { const f = this._f; return f.art === 'abgesetzt' && f.weg.length > 0; }
  _gaben() { return this._f.slots.filter((s) => s.dosis.trim() && !(this._teil() && this._f.weg.indexOf(s) >= 0)).map((s) => ({ zeit: s.zeit, dosis: s.dosis.trim() })).sort((a, b) => (a.zeit < b.zeit ? -1 : 1)); }
  _tageText() { const f = this._f; return f.tageRoh || (f.tage.length === 7 ? '' : f.tage.map((i) => GV_WOCHE[i]).join(', ')); }
  // Was passiert nach dem Speichern? Gleiche Regeln wie verlauf.py
  _folge() {
    const f = this._f, m = this._m, heute = this._heute, out = [];
    if (!f.ab) return ['Bitte ein Datum wählen.'];
    const andere = m.phasen.filter((p) => p.id !== this._id()), fest = andere.filter((p) => !p.umstellen && !p.fragen);
    const tag = f.ab === heute ? 'heute' : f.ab === gvPlusTage(heute, 1) ? 'morgen' : gvDatum(f.ab), spaeter = fest.find((p) => p.ab > f.ab && p.ab <= heute);
    const gaben = this._gaben(), dosis = gaben.map((g) => (g.zeit === 'Bedarf' ? '' : g.zeit + ' Uhr ') + gvDosisText(g.dosis)).join(', ');
    const teil = this._teil(), dosisArt = f.art === 'dosis' || teil, um = teil ? f.ab <= heute : f.um;
    if (teil) out.push(f.weg.map((s) => s.name + ' (' + s.zeit + ' Uhr)').join(' und ') + (f.weg.length > 1 ? ' entfallen.' : ' entfällt.'));
    if (dosisArt) out.push(gaben.length ? 'Ab ' + tag + ': ' + dosis + (this._tageText() ? ' (' + this._tageText() + ')' : '') : 'Noch keine Dosis eingetragen.');
    else if (f.art === 'abgesetzt') out.push(f.ab === heute ? 'Ab jetzt keine Einnahme mehr.' : 'Letzter Tag mit Einnahme: ' + gvDatum(gvPlusTage(f.ab, -1)));
    else out.push('Pause ab ' + tag);
    if (spaeter) out.push('Nur ein Eintrag im Verlauf: Seit ' + gvDatum(spaeter.ab) + ' gilt schon etwas Neueres, die Erinnerung bleibt.');
    else if (f.ab > heute) {
      if (dosisArt && um) out.push('Am Stichtag stellt sich die Erinnerung von selbst um. Bis dahin bleibt alles wie bisher.');
      else out.push('Am Stichtag fragt Gesundheit+ nach und erinnert weiter wie bisher, bis du antwortest.');
    } else if (dosisArt) { if (!f.bedarf || um) out.push(um ? (f.bedarf ? 'Die Dosis wird sofort umgestellt.' : 'Die Erinnerung wird sofort umgestellt.') : 'Die Erinnerung bleibt auf der alten Dosis.'); }
    else if (!f.bedarf) out.push('Die Erinnerungen hören sofort auf.');
    const weg = f.art === 'abgesetzt' && !teil ? andere.filter((p) => (p.umstellen || p.fragen) && p.ab > f.ab) : [];
    weg.forEach((p) => out.push('Entfällt: ' + gvPlanText(p)));
    const gleich = !this._id() && andere.find((p) => p.ab === f.ab);
    if (gleich) out.push('Ersetzt den bisherigen Eintrag für diesen Tag (' + gvKurz(gleich) + ').');
    return out;
  }
  _zeichnen() {
    const f = this._f, n = gvEsc(gvName(this._name)), heute = this._heute, morgen = gvPlusTage(heute, 1), sperre = f.laeuft ? ' disabled' : '';
    const titel = f.id ? 'Eintrag ändern' : f.art === 'abgesetzt' ? 'absetzen' : f.art === 'pause' ? 'pausieren' : f.neu ? 'wieder beginnen' : 'Dosis ändern';
    const wahl = f.art === 'abgesetzt' ? this._wahl() : [];
    const arten = [['dosis', 'Dosis'], ['abgesetzt', 'Abgesetzt'], ['pause', 'Pause']];
    const slots = f.slots.map((s, i) => '<div class="slot"><span>' + s.name + '</span><input type="time" data-i="' + i + '" data-f="zeit" value="' + gvEsc(s.zeit) + '" aria-label="' + s.name + ' Uhrzeit"><input type="text" data-i="' + i + '" data-f="dosis" maxlength="60" value="' + gvEsc(s.dosis) + '" placeholder="entfällt" aria-label="' + s.name + ' Dosis"></div>').join('');
    const h = '<div><h2 id="t">' + n + ': ' + titel + '</h2>' + gvStoff(this._m) + '</div>'
      + (f.id ? '<div class="reihe" role="group" aria-label="Art">' + arten.map((a) => '<button type="button" data-a="art" data-v="' + a[0] + '" aria-pressed="' + (f.art === a[0]) + '">' + a[1] + '</button>').join('') + '</div>' : '')
      + (f.art !== 'dosis' ? '' : f.bedarf ? '<label class="feld">Dosis je Einnahme<input type="text" data-i="0" data-f="dosis" maxlength="60" value="' + gvEsc(f.slots[0].dosis) + '"></label>'
        : '<div class="gruppe">Neue Dosis<div class="slots">' + slots + '</div>Leere Dosis = Einnahme entfällt.</div>'
          + (f.tageRoh ? '<div class="grau">Tage: ' + gvEsc(f.tageRoh) + '</div>' : '<div class="gruppe">Wochentage<div class="tage" role="group" aria-label="Wochentage">' + GV_WOCHE.map((w, i) => '<button type="button" data-a="tag" data-i="' + i + '" aria-pressed="' + (f.tage.indexOf(i) >= 0) + '">' + w + '</button>').join('') + '</div></div>'))
      + (wahl.length > 1 ? '<div class="gruppe">Was absetzen?<div class="reihe" role="group" aria-label="Was absetzen?"><button type="button" data-a="weg" aria-pressed="' + !f.weg.length + '">Alles</button>'
        + wahl.map((s) => '<button type="button" data-a="weg" data-i="' + f.slots.indexOf(s) + '" aria-pressed="' + (f.weg.indexOf(s) >= 0) + '">' + gvEsc(s.name + ' ' + s.zeit) + '</button>').join('') + '</div></div>' : '')
      + '<div class="gruppe">' + (f.art === 'abgesetzt' ? (f.weg.length ? 'Erster Tag ohne diese Einnahme' : 'Erster Tag ohne Einnahme') : 'Gilt ab') + '<div class="datum"><button type="button" data-a="ab" data-v="' + heute + '" aria-pressed="' + (f.ab === heute) + '">Heute</button><button type="button" data-a="ab" data-v="' + morgen + '" aria-pressed="' + (f.ab === morgen) + '">Morgen</button><input type="date" data-f="ab" value="' + gvEsc(f.ab) + '" aria-label="Datum"></div></div>'
      + '<label class="feld">Notiz (freiwillig)<input type="text" data-f="notiz" maxlength="500" value="' + gvEsc(f.notiz) + '" placeholder="z. B. vom Arzt angeordnet"></label>'
      + (f.art === 'dosis' ? '<label class="haken">' + (f.bedarf ? 'Dosis in der Liste mit umstellen' : 'Erinnerung mit umstellen') + '<input type="checkbox" role="switch" class="schalter" data-f="um"' + (f.um ? ' checked' : '') + '></label>' : '')
      + '<div class="folge" aria-live="polite">' + this._folgeHtml() + '</div>'
      + '<div class="fehler" role="alert"' + (f.fehler ? '' : ' hidden') + '>' + gvEsc(f.fehler || '') + '</div>'
      + '<div class="ende">' + (f.id && this._m.phasen.length > 1 ? '<button type="button" class="links' + (f.sicher ? ' sicher' : '') + '" data-a="loeschen"' + sperre + '>' + (f.sicher ? 'Wirklich löschen?' : 'Löschen') + '</button>' : '')
      + '<button type="button" data-a="abbrechen"' + sperre + '>Abbrechen</button><button type="submit" class="voll"' + sperre + '>' + (f.laeuft ? 'Speichert …' : f.id ? 'Speichern' : f.art === 'abgesetzt' ? (f.ab > heute ? 'Absetzen planen' : 'Absetzen') : f.art === 'pause' ? 'Pausieren' : f.neu ? 'Wieder beginnen' : 'Dosis ändern') + '</button></div>';
    this.shadowRoot.querySelector('form').innerHTML = h;
  }
  _folgeHtml() { return '<b>Das passiert</b><ul>' + this._folge().map((t) => '<li style="display:list-item;border:0;padding:0">' + gvEsc(t) + '</li>').join('') + '</ul>'; }
  _eingabe(ev) {
    const t = ev.target, f = this._f; if (!f || !t.dataset.f) return;
    if (t.dataset.i != null) f.slots[+t.dataset.i][t.dataset.f] = t.value; else f[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value;
    if (t.dataset.f === 'ab' && t.value) { this._zeichnen(); const n = this.shadowRoot.querySelector('[data-f="ab"]'); n.focus(); return; }
    this.shadowRoot.querySelector('.folge').innerHTML = this._folgeHtml();
  }
  _klick(ev) {
    if (ev.target === this._d) { if (!this._f || !this._f.laeuft) this._d.close(); return; }
    const b = ev.target.closest('button'), f = this._f; if (!b || b.disabled) return;
    const a = b.dataset.a;
    if (a === 'abbrechen') this._d.close();
    else if (a === 'art') { f.art = b.dataset.v; f.weg = []; if (f.alt && f.alt.art === 'dosis' && f.alt.id === this._m.gilt) f.ab = f.art === 'dosis' ? f.alt.ab : this._heute; f.fehler = null; this._zeichnen(); }
    else if (a === 'weg') {
      const s = f.slots[b.dataset.i], n = this._wahl().length;
      f.weg = !s ? [] : f.weg.indexOf(s) >= 0 ? f.weg.filter((x) => x !== s) : f.weg.concat(s).sort((x, y) => (x.zeit < y.zeit ? -1 : 1));
      if (f.weg.length === n) f.weg = []; // alle einzeln gewählt ist dasselbe wie "Alles"
      this._zeichnen();
    } else if (a === 'ab') { f.ab = b.dataset.v; this._zeichnen(); }
    else if (a === 'tag') { const i = +b.dataset.i; f.tage = f.tage.indexOf(i) >= 0 ? f.tage.filter((x) => x !== i) : f.tage.concat(i).sort(); this._zeichnen(); }
    else if (a === 'loeschen') { if (f.sicher) this._senden('dosis_loeschen', { id: f.id }, 'Eintrag gelöscht'); else { f.sicher = true; this._zeichnen(); } }
  }
  _speichern() {
    const f = this._f; if (!f || f.laeuft) return;
    const gaben = this._gaben(), teil = this._teil(), art = teil ? 'dosis' : f.art;
    f.fehler = !f.ab ? 'Bitte ein Datum wählen.' : art !== 'dosis' ? null : !gaben.length ? 'Bitte eine Dosis eintragen. Zum Beenden gibt es „Absetzen“.' : gaben.some((g) => !g.zeit) ? 'Bitte eine Uhrzeit eintragen.' : new Set(gaben.map((g) => g.zeit)).size !== gaben.length ? 'Zwei Einnahmen haben dieselbe Uhrzeit.' : !f.tage.length && !f.bedarf ? 'Bitte mindestens einen Wochentag wählen.' : null;
    if (f.fehler) { this._zeichnen(); return; }
    const d = { name: this._name, ab: f.ab, art, notiz: f.notiz, umstellen: teil ? f.ab <= this._heute : art === 'dosis' ? f.um : true }; // geplantes Absetzen fragt am Stichtag nach
    if (art === 'dosis') { d.gaben = gaben; d.tage = f.bedarf ? '' : this._tageText(); }
    if (this._id()) d.id = f.id;
    const wann = f.ab > this._heute ? ' ab ' + gvDatum(f.ab) + ' geplant' : '';
    this._senden('dosis_eintragen', d, (teil ? f.weg.map((s) => s.name).join(' und ') + ' ' : '') + { dosis: wann ? 'neue Dosis' + wann : 'Dosis geändert', abgesetzt: wann ? 'Absetzen' + wann : 'abgesetzt', pause: wann ? 'Pause' + wann : 'pausiert' }[f.art]);
  }
  async _senden(dienst, daten, text) {
    const f = this._f, name = this._name, hass = this._hass;
    f.laeuft = true; f.fehler = null; this._zeichnen();
    try {
      await gvDienst(hass, dienst, daten);
      this._d.close(); gvMelden(gvName(name) + ': ' + text, { text: 'Rückgängig', action: () => gvZurueck(hass, name) }); gvGeaendert();
    } catch (e) { f.laeuft = false; f.fehler = gvFehler(e); this._zeichnen(); gvGeaendert(); }
  }
}
if (!customElements.get('gesundheit-dosis-dialog')) customElements.define('gesundheit-dosis-dialog', GesundheitDosisDialog);
function gvOeffnen(hass, name, o) { const d = document.createElement('gesundheit-dosis-dialog'); document.body.append(d); d.oeffnen(hass, name, o); }

window.gesundheitPlus = { dosis: gvOeffnen, dienst: gvDienst, fehler: gvFehler, melden: gvMelden, esc: gvEsc, datum: gvDatum, kurz: gvKurz, dosisText: gvDosisText, name: gvName, stoff: gvStoff, gilt: gvGilt, aktuelle: gvAktuelle, plan: gvPlan, planText: gvPlanText,
  fragen: gvFragen, zurueck: gvZurueckHtml, klick: gvKlick, knoepfe: gvKnoepfe, css: GV_CSS, dialogCss: GV_DIALOG_CSS, bedarf: GV_BEDARF };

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
.spalten{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,380px),1fr));gap:0 28px}
@container (max-width:520px){li{grid-template-columns:1fr auto}li .d{grid-column:1/2}li .d b{display:inline}li .t{grid-column:1/2}li>button{grid-row:1/3;grid-column:2}}
`;

class GesundheitDosisVerlauf extends HTMLElement {
  setConfig(c) { window.gesundheitPlusHoehe(this, c); this._config = c || {}; this._tage = this._tage == null ? 30 : this._tage; }
  getCardSize() { return 8; }
  getGridOptions() { return { columns: 'full' }; }
  zeitraum(t) { this._tage = t; if (this._daten) this._zeichnen(); }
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
  connectedCallback() {
    this._neu = () => this._laden(); window.addEventListener('gesundheit-dosis', this._neu);
    if (this._daten && this._hass) this._laden();
  }
  disconnectedCallback() { window.removeEventListener('gesundheit-dosis', this._neu); }

  async _laden() {
    try { this._daten = await gvDienst(this._hass, 'dosis_verlauf'); this._fehler = null; } catch (e) { this._fehler = 'Dosisverlauf nicht lesbar: ' + gvFehler(e); }
    this._zeichnen();
  }

  _sicht(m) {
    const gilt = gvGilt(m), plan = gvPlan(m);
    const j = m.jetzt, live = j ? j.gaben : [];
    let abweichung = null;
    if (gilt && j) {
      if (gilt.art === 'dosis' && gvGabenKey(gilt.gaben, gilt.tage) !== gvGabenKey(live, j.tage)) abweichung = live.length ? 'Die Erinnerung steht noch auf ' + gvKurz({ art: 'dosis', gaben: live, tage: j.tage }) + ' (' + live.map((g) => g.zeit).join(', ') + ').' : 'Die Erinnerung ist ausgeschaltet.';
      else if (gilt.art === 'abgesetzt' && live.length && live[0].zeit !== 'Bedarf') abweichung = 'Abgesetzt, aber die Erinnerung ist noch an.';
    }
    return { gilt, plan, abweichung };
  }

  // Die geltende Phase noch einmal speichern stellt die Erinnerung passend um
  async _umstellen(m) {
    const p = gvGilt(m); this._laeuft = true; this._zeichnen();
    try {
      await gvDienst(this._hass, 'dosis_eintragen', { name: m.name, id: p.id, ab: p.ab, art: p.art, gaben: p.gaben, tage: p.tage || '', notiz: p.notiz || '', umstellen: true });
      gvMelden(gvName(m.name) + ': Erinnerung angepasst');
    } catch (e) { gvMelden(gvName(m.name) + ': ' + gvFehler(e)); }
    this._laeuft = false; gvGeaendert();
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
    const P = m.phasen.filter((p) => !((p.fragen || p.umstellen) && p.ab <= this._daten.heute)), breit = x.b - x.a, tag = (p) => { const s = gvSumme(p.gaben); return s ? s.n : 1; };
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

  _zeichnen() {
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.addEventListener('click', (ev) => this._klick(ev));
    }
    if (!this._daten) { this.shadowRoot.innerHTML = '<style>' + GV_DOSIS_CSS + '</style><div class="karte ' + (this._fehler ? 'fehler' : 'grau') + '">' + gvEsc(this._fehler || 'Wird geladen …') + '</div>'; return; }
    const D = this._daten.medis, heute = this._daten.heute;
    const mit = D.filter((m) => m.phasen.length > 1 || m.phasen[0].art !== 'dosis' || this._sicht(m).abweichung), ohne = D.filter((m) => mit.indexOf(m) < 0 && !m.name.endsWith('(bei Bedarf)')); // unveränderte Bedarfsmedikamente stehen unter Einstellungen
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
        + '</div>' + gvStoff(m) + gvFragen(m, this._laeuft) + this._balken(m, x);
      if (s.abweichung) {
        h += '<div class="warn"><ha-icon icon="mdi:bell-alert"></ha-icon><span>' + gvEsc(s.abweichung) + '</span>' + '<button data-a="anpassen"' + (this._laeuft ? ' disabled' : '') + '>Erinnerung anpassen</button></div>';
      }
      h += '<div class="reihe" style="margin-top:12px">' + gvKnoepfe(m, this._laeuft) + '</div>' + gvZurueckHtml(m);
      let dosis = null; const zeilen = [];
      m.phasen.forEach((p, i) => { zeilen.push([p, gvAenderung(dosis, p, m.phasen[i - 1])]); if (p.art === 'dosis') dosis = p; });
      h += '<ul>' + zeilen.reverse().map(([p, t]) => '<li><span class="d">' + gvDatum(p.ab) + (p.ab > heute ? ' <b>geplant</b>' : p.fragen || p.umstellen ? ' <b>offen</b>' : '') + '</span><span class="t">' + t.map((y) => '<div>' + gvEsc(y) + '</div>').join('') + (p.notiz ? '<div class="grau">' + gvEsc(p.notiz) + '</div>' : '') + '</span>'
        + '<button class="icon" data-a="aendern" data-id="' + p.id + '" aria-label="Eintrag vom ' + gvDatum(p.ab) + ' ändern"><ha-icon icon="mdi:pencil"></ha-icon></button></li>').join('') + '</ul></div>';
    });
    if (ohne.length) {
      h += '<div class="karte"><h3 style="margin-bottom:8px">Bisher ohne Änderung</h3><div class="spalten">' + ohne.map((m) => { const p = m.phasen[0]; return '<div class="gleich" data-n="' + gvEsc(m.name) + '"><span>' + gvEsc(m.name.replace(' (bei Bedarf)', '')) + (gvStoff(m) || '<br>') + '<span class="grau">' + gvEsc(gvKurz(p)) + '</span></span><span class="grau">seit ' + gvDatum(p.ab) + '</span><button class="icon" data-gv="dosis" data-n="' + gvEsc(m.name) + '" aria-label="' + gvEsc(gvName(m.name)) + ': Dosis ändern oder absetzen"><ha-icon icon="mdi:pencil"></ha-icon></button></div>'; }).join('') + '</div></div>';
    }
    this.shadowRoot.innerHTML = h + '</div>';
  }

  _klick(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled || gvKlick(this._hass, b)) return;
    const m = this._daten.medis.find((y) => y.name === b.closest('[data-n]').dataset.n);
    if (b.dataset.a === 'aendern') gvOeffnen(this._hass, m.name, { id: b.dataset.id });
    else if (b.dataset.a === 'anpassen') this._umstellen(m);
  }
}
if (!customElements.get('gesundheit-dosis-verlauf')) customElements.define('gesundheit-dosis-verlauf', GesundheitDosisVerlauf);

window.customCards = window.customCards || [];
window.customCards.push({ type: 'gesundheit-dosis-verlauf', name: 'Gesundheit+ Dosisverlauf', description: 'Dosis je Medikament über die Zeit, abgesetzt und geplant' });
