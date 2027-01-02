/*
 * Gesundheit+ Einstellungen: Karte custom:gesundheit-einstellungen (geladen von gesundheit-plus.js)
 * Ersetzt die Ansicht "Verwalten" der Integration. Reiter: Medikamente, Bei Bedarf, Messwerte, Erinnerungen.
 * Liest und speichert über die Dienste gesundheit_plus.einstellungen / *_speichern / medikament_loeschen
 * (custom_components/gesundheit_plus/einstellungen.py). Option index: Nummer der Person (0 = erste).
 */
const GE_REITER = [['medikamente', 'Medikamente', 'mdi:pill'], ['bedarf', 'Bei Bedarf', 'mdi:hand-back-right-outline'], ['messwerte', 'Messwerte', 'mdi:scale-bathroom'], ['erinnerungen', 'Erinnerungen', 'mdi:bell-outline']];
const GE_WOCHE = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
const GE_PLAN = [['wirkstoff', 'Wirkstoff', 'leer = Name'], ['handelsname', 'Handelsname', 'wie auf der Packung'], ['staerke', 'Stärke einer Tablette', 'z. B. 50 mg'], ['form', 'Form', 'z. B. Tablette'], ['einheit', 'Einheit', 'z. B. Stück'], ['hinweis', 'Hinweis', 'z. B. nüchtern'], ['grund', 'Grund', 'z. B. Blutdruck']];
const GE_ZUSATZ_CSS = '.zusatz{padding:0 0 10px;--mdc-icon-size:18px}.plan{display:flex;gap:6px;align-items:center}.dosisblock{display:flex;flex-wrap:wrap;gap:8px 16px;align-items:center;justify-content:space-between}.dosisblock .wert{font-size:15px;color:var(--primary-text-color)}'
  + '.frage{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:12px;border-radius:12px;border:1px solid var(--warning-color,#ffa600);font-size:14px;margin-top:6px}.frage>span{flex:1 1 calc(100% - 40px);min-width:0}.frage ha-icon{color:var(--warning-color,#ffa600)}.frage b{font-weight:500}'
  + '.zurueck{display:flex;flex-wrap:wrap;gap:4px 12px;align-items:center;font-size:13px;color:var(--secondary-text-color);margin-top:6px}.zurueck button{min-height:34px;padding:4px 12px;font-size:13px}';
const geEsc = (s) => String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const geTage = (t) => (t.length === 7 ? 'täglich' : t.length === 5 && t.every((x, i) => x === i) ? 'Mo–Fr' : t.map((x) => GE_WOCHE[x]).join(', '));
const geDatum = (iso) => { const d = iso.length > 10 ? new Date(iso) : new Date(iso + 'T12:00:00'); return d.toLocaleDateString('de-DE', d.getFullYear() === new Date().getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' }); };
const geDosis = (t) => { const m = /^([\d.,]+)\s*(\D.*)$/.exec(t || ''); return m ? m[1].replace(/^(\d+)\.(\d{1,2})$/, '$1,$2') + ' ' + m[2] : t || ''; };

const GE_CSS = `
:host{display:block;container-type:inline-size;color:var(--primary-text-color)}
[hidden]{display:none!important}
button,select,input{font:inherit;color:var(--primary-text-color)}
button{cursor:pointer;background:none;border:1px solid var(--divider-color);border-radius:99px;min-height:40px;padding:6px 16px;font-size:14px;display:inline-flex;align-items:center;justify-content:center;gap:6px;--mdc-icon-size:18px}
button:hover{border-color:var(--primary-color)}
button:focus-visible,select:focus-visible,input:focus-visible,summary:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px}
button:disabled{opacity:.5;cursor:default}
button[aria-pressed="true"]{background:var(--primary-text-color);color:var(--card-background-color,#fff);border-color:var(--primary-text-color)}
button.voll{background:var(--primary-color);border-color:var(--primary-color);color:var(--text-primary-color,#fff)}
button.rot{color:var(--error-color,#e53935)}button.rot.sicher{background:var(--error-color,#e53935);border-color:var(--error-color,#e53935);color:#fff}
button.icon{border:0;padding:0;width:40px;color:var(--secondary-text-color)}
.reiter{display:flex;gap:8px;flex-wrap:wrap;margin-bottom:16px}.reiter ha-icon{flex:none;width:18px;height:18px}
.oben{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;margin-bottom:12px}
h2{font-size:18px;font-weight:500;margin:0}h3{font-size:16px;font-weight:500;margin:0 0 4px}
.schub{margin-left:auto}.grau{color:var(--secondary-text-color);font-size:13px}
.karte{background:var(--ha-card-background,var(--card-background-color));border:1px solid var(--ha-card-border-color,var(--divider-color));border-radius:var(--ha-card-border-radius,12px);padding:4px 16px;margin-bottom:12px}
.karte.luft{padding:16px}
.zeile{display:grid;grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,1.2fr) auto auto;gap:2px 16px;align-items:center;padding:8px 0;min-height:44px}
.zeile.b{grid-template-columns:minmax(0,1.3fr) minmax(0,1fr) minmax(0,1.2fr) auto}
.eintrag+.eintrag{border-top:1px solid var(--divider-color)}
.name{font-weight:500;overflow-wrap:anywhere}.stoff{color:var(--secondary-text-color);font-size:13px;font-weight:400}.werte{font-size:14px}
.schalter{appearance:none;-webkit-appearance:none;flex:none;width:44px;height:26px;border-radius:99px;border:1px solid var(--divider-color);background:var(--secondary-background-color);position:relative;cursor:pointer;margin:0;transition:background .15s}
.schalter::after{content:"";position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:var(--secondary-text-color);transition:transform .15s}
.schalter:checked{background:var(--primary-color);border-color:var(--primary-color)}.schalter:checked::after{transform:translateX(18px);background:#fff}
.schalter:disabled{opacity:.5}
form{display:grid;gap:16px;padding:12px 0 16px}
.felder{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,220px),1fr));gap:12px}
label.feld,.gruppe{display:grid;gap:6px;font-size:13px;color:var(--secondary-text-color);align-content:start}
input:not([type=checkbox]),select{background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:10px;padding:8px 12px;font-size:15px;min-height:42px;box-sizing:border-box;width:100%;min-width:0;color-scheme:light dark}
.zeiten,.tage,.knoepfe{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
.zeit{display:flex;align-items:center}.zeit input{width:112px!important}.tage button{min-width:44px;padding:6px 8px}
.ein{display:inline-flex;align-items:center;gap:8px}.ein input{width:92px!important}
.opt{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:2px 16px;align-items:center;padding:10px 0;font-size:15px}
.opt+.opt{border-top:1px solid var(--divider-color)}.opt .grau{display:block}
.fehler{color:var(--error-color,#e53935);font-size:14px}
summary{cursor:pointer;padding:12px 0;font-size:14px;color:var(--secondary-text-color)}form summary{padding:4px 0 10px}
.nachtrag{border-top:1px solid var(--divider-color);padding-top:12px}
.raster{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,400px),1fr));gap:12px;align-items:start}.raster .karte{margin:0}
.leiste{position:sticky;bottom:12px;display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;background:var(--card-background-color);border:1px solid var(--primary-color);border-radius:16px;padding:10px 16px;margin-top:12px;z-index:1}
@container (max-width:640px){
.reiter{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}.reiter button{flex:none}
.zeile{grid-template-columns:minmax(0,1fr) auto auto;gap:0 8px}.zeile .name{grid-area:1/1}.zeile .dosis{grid-area:2/1}.zeile .wann{grid-area:3/1}.zeile>input{grid-row:1/4;grid-column:2}.zeile>button{grid-row:1/4;grid-column:3}
.zeile .ohne{display:none}.zeile.b{grid-template-columns:minmax(0,1fr) auto}.zeile.b>button{grid-column:2}}
@media (prefers-reduced-motion:reduce){.schalter,.schalter::after{transition:none}}
`;

// Home Assistant tauscht die Karte aus, sobald ein Medikament dazukommt oder wegfällt.
// Offene Eingaben und geladene Werte liegen deshalb hier und nicht in der Karte.
const GE_STAND = {};

class GesundheitEinstellungen extends HTMLElement {
  setConfig(c) {
    this._config = c || {};
    window.gesundheitPlusHoehe(this, c);
    const i = this._config.person || this._config.index || 0;
    this._s = GE_STAND[i] = GE_STAND[i] || { _reiter: this._ausHash() || 'medikamente' };
  }
  getCardSize() { return 12; }
  getGridOptions() { return { columns: 'full' }; }
  set hass(h) {
    this._hass = h;
    // Neu lesen, wenn sich eine Einstellung ändert (auch von einem anderen Gerät aus)
    if (this._reg !== h.entities) {
      this._reg = h.entities;
      this._ids = Object.values(h.entities).filter((e) => e.platform === 'gesundheit_plus' && /^(text|switch|time|number|select)\./.test(e.entity_id) && !/^(new_|input)/.test(e.translation_key || '')).map((e) => e.entity_id);
    }
    const sig = this._ids.map((i) => (h.states[i] ? h.states[i].state : '')).join('|');
    if (sig !== this._sig) { this._sig = sig; clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), this._p ? 1200 : 0); }
  }
  _ausHash() { const h = location.hash.slice(1); return GE_REITER.some((r) => r[0] === h) ? h : null; }
  connectedCallback() {
    const s = this._s, getauscht = (s.karte && s.karte !== this && s.karte.isConnected) || Date.now() - (s.weg || 0) < 5000;
    s.karte = this;
    if (!this._neu) this._neu = () => { if (this._s.karte === this) this._laden(); };
    window.addEventListener('gesundheit-dosis', this._neu);
    if (!getauscht && !s._laeuft) { s._form = s._opt = null; s._reiter = this._ausHash() || 'medikamente'; }
    if (s._p) { this._zeichnen(); if (this._hass) this._laden(); }
  }
  disconnectedCallback() { window.removeEventListener('gesundheit-dosis', this._neu); if (this._s.karte === this) this._s.weg = Date.now(); }

  _dienst(service, data, antwort) { return this._hass.callWS({ type: 'call_service', domain: 'gesundheit_plus', service, service_data: data || {}, return_response: antwort !== false }); }
  _melden(text) { this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message: text }, bubbles: true, composed: true })); }
  _text(e) { return ((e && e.message) || String(e)).replace(/^Validation error: /, ''); }

  async _laden() {
    if (!this._hass || this._laeuft) return;
    try {
      const [a, b] = await Promise.all([this._dienst('einstellungen'), this._dienst('dosis_verlauf')]);
      const wer = this._config.person, neu = wer ? a.response.personen.find((p) => p.name === wer) : a.response.personen[this._config.index || 0];
      if (neu) this._plan = (await this._dienst('medikationsplan', { person: neu.id })).response;
      // Während die Integration neu lädt, fehlt die Person kurz: dann bleibt die Anzeige stehen
      if (!neu && this._p) { clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), 1500); return; }
      this._p = neu || null; this._verlauf = {}; this._heute = b.response.heute;
      b.response.medis.forEach((m) => { this._verlauf[m.name] = m; });
      this._fehler = neu ? null : 'Diese Einstellungen sind nur für die Person selbst und Administratoren sichtbar.';
    } catch (e) { this._fehler = 'Einstellungen nicht lesbar: ' + this._text(e); }
    // Nicht in eine laufende Eingabe hinein neu zeichnen
    if (!this._form && !this._opt) this._zeichnen();
    else if (this._form) this._dosisZeile();
  }
  _phase(name) { const m = (this._verlauf || {})[name]; return m && window.gesundheitPlus.gilt(m); }
  _schluessel(m, bedarf) { return m.name + (bedarf ? window.gesundheitPlus.bedarf : ''); }
  // Dosis und Zeiten stehen im Formular nur zum Lesen: geändert werden sie überall über dasselbe Formular mit Datum
  _dosisBlock(m, bedarf) {
    const G = window.gesundheitPlus, v = this._verlauf[this._schluessel(m, bedarf)];
    if (!v) return '';
    const plan = G.plan(v).filter((p) => p.ab > this._heute).map((p) => '<div class="grau">' + geEsc(G.planText(p)) + '</div>').join('');
    return '<div class="gruppe">' + (bedarf ? 'Dosis' : 'Dosis und Zeiten') + '<div class="dosisblock"><span class="wert">' + geEsc(bedarf ? geDosis(m.dosierung) : geDosis(m.dosierung) + ' · ' + m.zeiten.join(', ') + ' · ' + geTage(m.wochentage)) + plan + '</span><span class="knoepfe">' + G.knoepfe(v, this._laeuft) + '</span></div></div>';
  }
  _dosisZeile() {
    const f = this._form, alt = this.shadowRoot && this.shadowRoot.querySelector('.dosisblock'); if (!alt || !f.id) return;
    const m = (f.bedarf ? this._p.bedarf : this._p.medikamente).find((x) => x.id === f.id); if (!m) return;
    alt.parentElement.outerHTML = this._dosisBlock(m, f.bedarf);
  }

  // Speichern mit gemeinsamer Behandlung von Fehler, Sperre und Neuladen
  async _tun(aktion, ok, fehlerZiel) {
    if (this._laeuft) return false;
    this._laeuft = true; if (fehlerZiel) fehlerZiel.fehler = null; this._zeichnen();
    let gut = true;
    try { await aktion(); if (ok) this._melden(ok); } catch (e) { gut = false; if (fehlerZiel) fehlerZiel.fehler = this._text(e); else this._melden(this._text(e)); }
    this._laeuft = false;
    if (gut && fehlerZiel) { if (fehlerZiel === this._form) this._form = null; else this._opt = null; }
    if (!gut) this._zeichnen();
    await this._laden();
    if (gut) this._zeichnen();
    return gut;
  }

  /* ---------------------------------------------------------------- Zeichnen */
  _knopfTage(t, ziel) { return '<div class="tage" role="group" aria-label="Wochentage">' + GE_WOCHE.map((w, i) => '<button type="button" data-a="tag" data-z="' + ziel + '" data-i="' + i + '" aria-pressed="' + (t.indexOf(i) >= 0) + '">' + w + '</button>').join('') + '</div>'; }
  _schalter(attr, an, name) { return '<input type="checkbox" role="switch" class="schalter" ' + attr + (an ? ' checked' : '') + (this._laeuft ? ' disabled' : '') + ' aria-label="' + geEsc(name) + '">'; }

  _formular() {
    const f = this._form, m = f.id && this._p.medikamente.concat(this._p.bedarf).find((x) => x.id === f.id), sperre = this._laeuft ? ' disabled' : '';
    const feld = (x) => '<label class="feld">' + x[1] + '<input type="text" data-p="' + x[0] + '" maxlength="200" value="' + geEsc(f.plan[x[0]] || '') + '" placeholder="' + x[2] + '"></label>';
    let h = '<form><div class="felder"><label class="feld">Name<input type="text" data-f="name" maxlength="60" value="' + geEsc(f.name) + '"></label>'
      + (m ? '' : '<label class="feld">Dosis' + (f.bedarf ? '' : ' je Einnahme') + '<input type="text" data-f="dosierung" maxlength="60" value="' + geEsc(f.dosierung) + '" placeholder="z. B. 50 mg"></label>') + GE_PLAN.slice(0, 2).map(feld).join('') + '</div>'
      + (m ? this._dosisBlock(m, f.bedarf) : '');
    if (f.bedarf) {
      h += '<div class="felder"><label class="feld">Höchstens Tage im Monat (0 = keine Grenze)<input type="number" min="0" max="31" data-f="max_tage" value="' + geEsc(f.max_tage) + '"></label>'
        + '<label class="feld">Höchstens Einnahmen am Tag (0 = keine Grenze)<input type="number" min="0" max="24" data-f="max_tag" value="' + geEsc(f.max_tag) + '"></label></div>';
    } else {
      if (!m) h += '<div class="gruppe">Einnahmezeiten<div class="zeiten">' + f.zeiten.map((z, i) => '<span class="zeit"><input type="time" data-z="' + i + '" value="' + geEsc(z) + '" aria-label="' + (i + 1) + '. Einnahmezeit">' + (f.zeiten.length > 1 ? '<button type="button" class="icon" data-a="zeit_weg" data-i="' + i + '" aria-label="Zeit ' + geEsc(z) + ' entfernen"><ha-icon icon="mdi:close"></ha-icon></button>' : '') + '</span>').join('')
        + '<button type="button" data-a="zeit_neu"><ha-icon icon="mdi:plus"></ha-icon>Zeit</button></div></div>'
        + '<div class="gruppe">Wochentage' + this._knopfTage(f.wochentage, 'form') + '</div>';
      h += '<details' + (f.mehr ? ' open' : '') + '><summary>Zeitfenster</summary><div class="felder"><label class="feld">Früher bestätigen (Minuten vorher)<input type="number" min="0" max="720" data-f="frueher" value="' + geEsc(f.frueher) + '"></label>'
        + '<label class="feld">Gilt als verpasst nach (Minuten)<input type="number" min="5" max="1440" data-f="verpasst_nach" value="' + geEsc(f.verpasst_nach) + '"></label></div></details>';
    }
    h += '<details data-d="plan"' + (f.planAuf ? ' open' : '') + '><summary>Weitere Angaben für den Medikationsplan</summary><div class="felder">'
      + GE_PLAN.slice(2).map(feld).join('') + '</div></details>';
    if (f.fehler) h += '<div class="fehler" role="alert">' + geEsc(f.fehler) + '</div>';
    h += '<div class="knoepfe"><button type="submit" class="voll"' + sperre + '>' + (this._laeuft ? 'Speichert …' : f.id ? 'Speichern' : 'Hinzufügen') + '</button><button type="button" data-a="abbrechen"' + sperre + '>Abbrechen</button>';
    if (m) {
      h += '<button type="button" class="rot' + (f.frage === 'loeschen' ? ' sicher' : '') + ' schub" data-a="loeschen"' + sperre + '><ha-icon icon="mdi:delete-outline"></ha-icon>' + (f.frage === 'loeschen' ? 'Endgültig löschen?' : 'Löschen') + '</button>';
    }
    h += '</div>';
    if (m && !f.bedarf && m.verpasst.length) {
      h += '<div class="gruppe nachtrag">Verpasste Einnahme nachtragen (letzte 30 Tage)<div class="zeiten"><select data-f="verpasst" aria-label="Verpasste Einnahme" style="width:auto;max-width:100%">' + m.verpasst.map((v) => '<option value="' + geEsc(v) + '"' + (v === f.verpasst ? ' selected' : '') + '>' + geEsc(new Date(v).toLocaleString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })) + '</option>').join('')
        + '</select><button type="button" data-a="nachtragen"' + sperre + '><ha-icon icon="mdi:check"></ha-icon>Doch eingenommen</button></div></div>';
    }
    return h + '</form>';
  }
  _offen(id) { return this._form && this._form.id === id ? this._formular() : ''; }
  _stift(m) { return '<button class="icon" data-a="bearbeiten" data-id="' + m.id + '" aria-expanded="' + !!(this._form && this._form.id === m.id) + '" aria-label="' + geEsc(m.name + ' ' + m.dosierung) + ' bearbeiten"><ha-icon icon="mdi:pencil"></ha-icon></button>'; }
  _kopf(titel, neu, bedarf) { return '<div class="oben"><h2>' + titel + '</h2><button class="voll schub" data-a="neu" data-b="' + (bedarf ? 1 : '') + '"><ha-icon icon="mdi:plus"></ha-icon>' + neu + '</button></div>' + (this._form && !this._form.id && this._form.bedarf === !!bedarf ? '<div class="karte luft"><h3>' + neu + '</h3>' + this._formular() + '</div>' : ''); }

  _medikamente() {
    const L = this._p.medikamente;
    const alt = (m) => !m.aktiv && (window.gesundheitPlus.aktuelle(this._verlauf[m.name], L.filter((x) => x.name === m.name)).indexOf(m) < 0 || (this._phase(m.name) || {}).art === 'abgesetzt');
    const G = window.gesundheitPlus, gezeigt = new Set();
    // Fragen, Planung und Rückgängig einmal je Medikament, auch wenn alte und neue Dosis zwei Einträge sind
    const zusatz = (m) => {
      const v = this._verlauf[m.name];
      if (!v || gezeigt.has(m.name)) return '';
      gezeigt.add(m.name);
      const plan = G.plan(v).filter((p) => p.ab > this._heute).map((p) => '<div class="grau plan"><ha-icon icon="mdi:calendar-clock"></ha-icon>' + geEsc(G.planText(p)) + '</div>').join('');
      const t = plan + G.fragen(v, this._laeuft) + G.zurueck(v);
      return t ? '<div class="zusatz">' + t + '</div>' : '';
    };
    const zeile = (m) => {
      const p = this._phase(m.name);
      const wann = m.aktiv ? m.zeiten.join(', ') + ' · ' + geTage(m.wochentage) : alt(m) ? (p && p.art === 'abgesetzt' ? 'abgesetzt seit ' + geDatum(p.ab) : 'frühere Dosis') : 'Erinnerungen aus' + (p && p.art === 'pause' ? ' seit ' + geDatum(p.ab) : '');
      return '<div class="eintrag"><div class="zeile"><span class="name">' + geEsc(m.name) + window.gesundheitPlus.stoff(m) + '</span><span class="werte dosis">' + geEsc(geDosis(m.dosierung)) + '</span><span class="grau wann">' + geEsc(wann) + '</span>'
        // Eine frühere Dosis hat keinen Schalter: neu beginnen geht über das Formular mit Dosis und Datum
        + (alt(m) ? '<span class="ohne"></span>' : this._schalter('data-s="aktiv" data-id="' + m.id + '"', m.aktiv, 'Erinnerungen für ' + m.name + ' ' + m.dosierung)) + this._stift(m) + '</div>' + zusatz(m) + this._offen(m.id) + '</div>';
    };
    const jetzt = L.filter((m) => !alt(m)), frueher = L.filter(alt);
    return this._kopf('Medikamente', 'Neues Medikament', false)
      + (jetzt.length ? '<div class="karte">' + jetzt.map(zeile).join('') + '</div>' : '<p class="grau">Noch kein Medikament eingetragen.</p>')
      + (frueher.length ? '<details class="karte" data-d="alt"' + (this._altAuf || (this._form && frueher.some((m) => m.id === this._form.id)) ? ' open' : '') + '><summary>Abgesetzt oder frühere Dosis (' + frueher.length + ')</summary>' + frueher.map(zeile).join('') + '</details>' : '')
      + '<p class="grau">Der Schalter stellt die Erinnerungen an oder aus. Dosis ändern und Absetzen: auf den Stift tippen. Jede Änderung steht danach im <button class="link" data-a="verlauf">Dosisverlauf</button>.</p>';
  }
  _bedarf() {
    const L = this._p.bedarf;
    return this._kopf('Bei Bedarf', 'Neues Bedarfsmedikament', true)
      + (L.length ? '<div class="karte">' + L.map((m) => {
        const v = this._verlauf[this._schluessel(m, true)], p = v && v.phasen[0], g = v && window.gesundheitPlus.gilt(v);
        const zahl = m.tage_monat || m.max_tage ? 'diesen Monat an ' + m.tage_monat + (m.max_tage ? ' von höchstens ' + m.max_tage : '') + (m.tage_monat === 1 && !m.max_tage ? ' Tag' : ' Tagen') : 'diesen Monat nicht genommen';
        return '<div class="eintrag"><div class="zeile b"><span class="name">' + geEsc(m.name) + window.gesundheitPlus.stoff(m) + '</span><span class="werte dosis">' + geEsc(geDosis(m.dosierung)) + (m.max_tag ? '<span class="grau"> · höchstens ' + m.max_tag + '× am Tag</span>' : '') + '</span><span class="grau wann">' + (g && g.art === 'abgesetzt' ? 'abgesetzt seit ' + geDatum(g.ab) : zahl + (p ? ' · seit ' + geDatum(p.ab) : '')) + '</span>' + this._stift(m) + '</div>' + (v && (v.zurueck || (v.fragen || []).length) ? '<div class="zusatz">' + window.gesundheitPlus.fragen(v, this._laeuft) + window.gesundheitPlus.zurueck(v) + '</div>' : '') + this._offen(m.id) + '</div>';
      }).join('') + '</div>' : '<p class="grau">Noch kein Bedarfsmedikament eingetragen.</p>')
      + '<p class="grau">Richtwert (ICHD-3): Triptane und Kombinationspräparate an 10 oder mehr, einfache Schmerzmittel an 15 oder mehr Tagen im Monat über mehr als 3 Monate gelten als Risiko für Kopfschmerz durch Medikamentenübergebrauch. Keine Diagnose.</p>';
  }

  // Reiter Messwerte und Erinnerungen: Eingaben sammeln, unten erscheint die Speichern-Leiste
  _wert(pfad, sonst) { return this._opt && pfad in this._opt.w ? this._opt.w[pfad] : sonst; }
  _zahl(pfad, wert, min, max, einheit, name) { return '<span class="ein"><input type="number" data-o="' + pfad + '" min="' + min + '" max="' + max + '" value="' + geEsc(this._wert(pfad, wert)) + '" aria-label="' + geEsc(name) + '"><span class="grau">' + einheit + '</span></span>'; }
  _speicherleiste() { return this._opt ? '<div class="leiste" role="status">' + (this._opt.fehler ? '<span class="fehler" role="alert">' + geEsc(this._opt.fehler) + '</span>' : '<span>Nicht gespeicherte Änderungen</span>') + '<button class="voll schub" data-a="opt_speichern"' + (this._laeuft ? ' disabled' : '') + '>' + (this._laeuft ? 'Speichert …' : 'Speichern') + '</button><button data-a="opt_weg"' + (this._laeuft ? ' disabled' : '') + '>Verwerfen</button></div>' : ''; }
  _opt_(titel, hinweis, feld) { return '<div class="opt"><span>' + titel + (hinweis ? '<span class="grau">' + hinweis + '</span>' : '') + '</span>' + feld + '</div>'; }

  _messwerte() {
    const P = this._p, o = P.optionen;
    return '<div class="oben"><h2>Messwerte</h2></div><div class="raster">' + P.messwerte.map((m) => {
      const k = 'm.' + m.key + '.', an = this._wert(k + 'erfassen', m.erfassen), er = this._wert(k + 'erinnerung', m.erinnerung);
      return '<div class="karte">' + this._opt_('<b>' + geEsc(m.name) + '</b>', an ? '' : 'Ausgeschaltet. Bisherige Werte bleiben gespeichert.', this._schalter('data-o="' + k + 'erfassen"', an, m.name + ' erfassen'))
        + (an ? this._opt_('Erinnerung', '', this._schalter('data-o="' + k + 'erinnerung"', er, m.name + ': Erinnerung')) + (er ? this._opt_('Uhrzeit', '', '<input type="time" style="width:112px" data-o="' + k + 'zeit" value="' + geEsc(this._wert(k + 'zeit', m.zeit || '07:00')) + '" aria-label="' + geEsc(m.name) + ': Uhrzeit">') + '<div style="padding:4px 0 14px">' + this._knopfTage(this._wert(k + 'wochentage', m.wochentage.length ? m.wochentage : [0, 1, 2, 3, 4, 5, 6]), k + 'wochentage') + '</div>' : '') : '') + '</div>';
    }).join('') + '<div class="karte">' + this._opt_('Körpergröße', 'für BMI und Taille/Größe', this._zahl('groesse', P.groesse || '', 50, 250, 'cm', 'Körpergröße'))
      + this._opt_('Noch einmal erinnern nach', 'wenn nichts eingetragen wurde, 0 = nie', this._zahl('o.measurement_repeat_interval', o.measurement_repeat_interval, 0, 720, 'Min.', 'Noch einmal erinnern nach')) + '</div></div>' + this._speicherleiste();
  }
  _erinnerungen() {
    const P = this._p, o = P.optionen, w = (k) => this._wert('o.' + k, o[k]);
    const name = (d) => {
      const s = d.replace(/^mobile_app_/, ''), g = Object.values(this._hass.devices).find((x) => (x.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') === s);
      return { medikamente_app: 'Medikamente-App', whatsapp: 'WhatsApp', pushbullet: 'Pushbullet', notify: 'Alle Geräte (notify)' }[d] || (g && (g.name_by_user || g.name)) || s.replace(/_/g, ' ');
    };
    const liste = (pfad, gewaehlt) => { const l = this._wert(pfad, gewaehlt); return P.dienste.map((d) => this._opt_(geEsc(name(d.id)), d.da ? '' : 'zurzeit nicht erreichbar', this._schalter('data-o="' + pfad + '" data-w="' + geEsc(d.id) + '"', l.indexOf(d.id) >= 0, name(d.id)))).join(''); };
    const an = (k, titel, hinweis) => this._opt_(titel, hinweis, this._schalter('data-o="o.' + k + '"', w(k), titel));
    return '<div class="oben"><h2>Erinnerungen</h2></div><div class="raster"><div class="karte luft"><h3>Ablauf</h3>'
      + this._opt_('Wiederholen alle', '', this._zahl('o.repeat_interval', o.repeat_interval, 1, 240, 'Min.', 'Wiederholen alle'))
      + this._opt_('Höchstens erinnern', '', this._zahl('o.max_reminders', o.max_reminders, 1, 50, 'Mal', 'Höchstens erinnern'))
      + this._opt_('„Später“ verschiebt um', '', this._zahl('o.snooze_minutes', o.snooze_minutes, 1, 240, 'Min.', 'Später verschiebt um'))
      + an('notify_missed', 'Nachricht bei verpasster Einnahme', '') + an('time_sensitive', 'Dringend zustellen', 'auch bei Fokus oder Stromsparen') + an('persistent_notification', 'Auch in Home Assistant anzeigen', 'sehen dort alle Benutzer') + '</div>'
      + '<div class="karte luft"><h3>Empfänger</h3><span class="grau">Hierhin gehen die Erinnerungen.</span>' + liste('geraete', P.geraete) + '</div>'
      + '<div class="karte luft"><h3>Weitergeben</h3>' + an('escalation_enabled', 'Andere benachrichtigen', 'wenn du nicht reagierst')
      + (w('escalation_enabled') ? this._opt_('Nach so vielen Erinnerungen', '', this._zahl('o.escalate_after', o.escalate_after, 1, 50, 'Mal', 'Weitergeben nach')) + liste('weitergeben_an', P.weitergeben_an) : '') + '</div></div>' + this._speicherleiste();
  }

  _zeichnen() {
    const jetzt = this._s.karte;
    if (jetzt && jetzt !== this) { jetzt._zeichnen(); return; }
    if (!this.shadowRoot) {
      const s = this.attachShadow({ mode: 'open' });
      s.addEventListener('click', (ev) => this._klick(ev));
      s.addEventListener('input', (ev) => this._eingabe(ev));
      s.addEventListener('change', (ev) => this._geaendert(ev));
      s.addEventListener('submit', (ev) => { ev.preventDefault(); this._speichern(); });
      s.addEventListener('toggle', (ev) => { if (ev.target.dataset.d === 'alt') this._altAuf = ev.target.open; else if (ev.target.dataset.d === 'plan') { if (this._form) this._form.planAuf = ev.target.open; } else if (this._form) this._form.mehr = ev.target.open; }, true);
    }
    const css = '<style>' + GE_CSS + '.link{min-height:0;border:0;padding:0;border-radius:4px;font-size:inherit;text-decoration:underline;display:inline}' + GE_ZUSATZ_CSS + '</style>';
    if (!window.gesundheitPlus) { setTimeout(() => this._zeichnen(), 50); return; }
    if (!this._p) { this.shadowRoot.innerHTML = css + '<div class="karte luft">' + geEsc(this._fehler || 'Wird geladen …') + '</div>'; return; }
    const inhalt = { medikamente: '_medikamente', bedarf: '_bedarf', messwerte: '_messwerte', erinnerungen: '_erinnerungen' }[this._reiter];
    // Eingabefeld mit dem Fokus nach dem Neuzeichnen wieder auswählen
    const akt = this.shadowRoot.activeElement, merk = akt && akt.dataset.o ? akt.dataset : null, rolle = this.shadowRoot.querySelector('.reiter'), links = rolle ? rolle.scrollLeft : 0;
    this.shadowRoot.innerHTML = css + '<div class="reiter" role="group" aria-label="Bereich">' + GE_REITER.map((r) => '<button data-a="reiter" data-r="' + r[0] + '" aria-pressed="' + (r[0] === this._reiter) + '"><ha-icon icon="' + r[2] + '"></ha-icon>' + r[1] + '</button>').join('') + '</div>'
      + (this._fehler ? '<div class="karte luft fehler">' + geEsc(this._fehler) + '</div>' : '') + this[inhalt]();
    // Am Handy passen nicht alle Reiter nebeneinander: den gewählten ins Bild holen
    const leiste = this.shadowRoot.querySelector('.reiter'), gew = leiste.querySelector('[aria-pressed="true"]');
    leiste.scrollLeft = links;
    const a = gew.getBoundingClientRect(), b = leiste.getBoundingClientRect();
    if (a.right > b.right) leiste.scrollLeft += a.right - b.right; else if (a.left < b.left) leiste.scrollLeft -= b.left - a.left;
    if (merk) { const n = [...this.shadowRoot.querySelectorAll('[data-o]')].find((e) => e.dataset.o === merk.o && e.dataset.w === merk.w); if (n) n.focus(); }
  }

  /* ---------------------------------------------------------------- Eingaben */
  _oeffnen(m, bedarf) {
    this._form = m ? { id: m.id, bedarf, name: m.name, dosierung: m.dosierung } : { id: null, bedarf, name: '', dosierung: '' };
    const z = m && ((this._plan && this._plan.zeilen) || []).find((x) => x.name === this._schluessel(m, bedarf));
    this._form.plan = z ? Object.assign({}, z.angaben) : {}; this._form.planAlt = JSON.stringify(this._form.plan);
    if (bedarf) Object.assign(this._form, { max_tage: m ? m.max_tage : 0, max_tag: m ? m.max_tag : 0 });
    else Object.assign(this._form, m ? { zeiten: m.zeiten.slice(), wochentage: m.wochentage.slice(), frueher: m.frueher, verpasst_nach: m.verpasst_nach, verpasst: m.verpasst[0] } : { zeiten: ['08:00'], wochentage: [0, 1, 2, 3, 4, 5, 6], frueher: 30, verpasst_nach: 120 });
    this._zeichnen();
    const f = this.shadowRoot.querySelector('form'); if (f) f.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
  _eingabe(ev) {
    const t = ev.target, f = this._form;
    if (f && t.closest('form')) { if (t.dataset.z != null) f.zeiten[+t.dataset.z] = t.value; else if (t.dataset.p) f.plan[t.dataset.p] = t.value; else if (t.dataset.f) f[t.dataset.f] = t.value; }
  }
  _setze(pfad, wert) { if (!this._opt) this._opt = { w: {} }; this._opt.w[pfad] = wert; this._opt.fehler = null; this._zeichnen(); }
  _geaendert(ev) {
    const t = ev.target, d = t.dataset;
    if (d.s === 'aktiv') {
      const m = this._p.medikamente.find((x) => x.id === d.id), an = t.checked;
      this._tun(() => this._dienst('medikament_speichern', { id: m.id, aktiv: an }), m.name + ': Erinnerungen ' + (an ? 'an' : 'aus'));
    } else if (d.o && d.w) {
      const l = this._wert(d.o, this._p[d.o]).filter((x) => x !== d.w); this._setze(d.o, t.checked ? l.concat(d.w) : l);
    } else if (d.o) this._setze(d.o, t.type === 'checkbox' ? t.checked : t.value);
  }
  async _speichern() {
    const f = this._form; if (!f || this._laeuft) return;
    const d = { name: f.name.trim() };
    if (!f.id) d.dosierung = f.dosierung.trim();
    const felder = f.bedarf ? ['max_tage', 'max_tag'] : ['frueher', 'verpasst_nach'];
    if (felder.some((k) => f[k] === '' || !Number.isInteger(Number(f[k])) || Number(f[k]) < 0)) { f.fehler = 'Bitte ganze Zahlen eintragen.'; this._zeichnen(); return; }
    felder.forEach((k) => { d[k] = Number(f[k]); });
    if (!f.bedarf && !f.id) { d.zeiten = f.zeiten.filter(Boolean); d.wochentage = f.wochentage; }
    if (f.id) d.id = f.id; else { d.person = this._p.id; d.bedarf = f.bedarf; }
    await this._tun(async () => {
      await this._dienst('medikament_speichern', d);
      if (JSON.stringify(f.plan) === f.planAlt) return;
      await this._dienst('dosis_verlauf'); // nimmt einen neuen Namen auch in die Angaben mit
      await this._dienst('plan_angaben', Object.assign({ person: this._p.id, name: this._schluessel(d, f.bedarf) }, f.plan));
    }, d.name + ': gespeichert', f);
  }
  async _optSpeichern() {
    const o = this._opt; if (!o) return;
    const person = { person: this._p.id }, werte = {};
    for (const [k, v] of Object.entries(o.w)) {
      const alt = typeof v === 'string' && !/\.zeit$/.test(k);
      if (alt && (v === '' || isNaN(Number(v)))) { o.fehler = 'Bitte in jedes Feld eine Zahl eintragen.'; this._zeichnen(); return; }
      const wert = alt ? Number(v) : v;
      if (k.startsWith('o.')) (person.optionen = person.optionen || {})[k.slice(2)] = wert;
      else if (k.startsWith('m.')) { const t = k.split('.'); (werte[t[1]] = werte[t[1]] || { person: this._p.id, key: t[1] })[t[2]] = wert; } else person[k] = wert;
    }
    await this._tun(async () => {
      if (Object.keys(person).length > 1) await this._dienst('person_speichern', person);
      for (const m of Object.values(werte)) { if (m.erfassen === false) { delete m.erinnerung; delete m.zeit; delete m.wochentage; } await this._dienst('messwert_speichern', m); }
    }, 'Einstellungen gespeichert', o);
  }

  _klick(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled || window.gesundheitPlus.klick(this._hass, b)) return;
    const a = b.dataset.a, f = this._form, alle = this._p ? this._p.medikamente.concat(this._p.bedarf) : [];
    if (a === 'reiter') {
      if (this._opt && b.dataset.r !== this._reiter) { this._melden('Bitte erst speichern oder verwerfen'); return; }
      this._reiter = b.dataset.r; this._form = null; history.replaceState(history.state, '', location.pathname + '#' + this._reiter); this._zeichnen();
    } else if (a === 'neu') this._oeffnen(null, b.dataset.b === '1');
    else if (a === 'bearbeiten') { if (f && f.id === b.dataset.id) { this._form = null; this._zeichnen(); } else this._oeffnen(alle.find((x) => x.id === b.dataset.id), this._reiter === 'bedarf'); }
    else if (a === 'abbrechen') { this._form = null; this._zeichnen(); }
    else if (a === 'zeit_neu') { const z = ['08:00', '12:00', '20:00', '16:00', '22:00'].find((x) => f.zeiten.indexOf(x) < 0) || ''; f.zeiten.push(z); f.zeiten.sort(); this._zeichnen(); }
    else if (a === 'zeit_weg') { f.zeiten.splice(+b.dataset.i, 1); this._zeichnen(); }
    else if (a === 'tag') {
      const i = +b.dataset.i, um = (l) => (l.indexOf(i) >= 0 ? l.filter((x) => x !== i) : l.concat(i).sort());
      if (b.dataset.z === 'form') { f.wochentage = um(f.wochentage); this._zeichnen(); } else { const m = this._p.messwerte.find((x) => x.key === b.dataset.z.split('.')[1]); this._setze(b.dataset.z, um(this._wert(b.dataset.z, m.wochentage.length ? m.wochentage : [0, 1, 2, 3, 4, 5, 6]))); }
    } else if (a === 'loeschen' && f.frage !== a) { f.frage = a; this._zeichnen(); }
    else if (a === 'loeschen') { const m = alle.find((x) => x.id === f.id); this._tun(() => this._dienst('medikament_loeschen', { id: f.id }), m.name + ': gelöscht', f); }
    else if (a === 'nachtragen') { const m = alle.find((x) => x.id === f.id); this._tun(() => this._dienst('mark_taken', { entity_id: m.status, scheduled: f.verpasst }, false), m.name + ': nachgetragen', f); }
    else if (a === 'opt_speichern') this._optSpeichern();
    else if (a === 'opt_weg') { this._opt = null; this._zeichnen(); }
    else if (a === 'verlauf') window.gesundheitPlusVerlauf();
  }
}
['_p', '_verlauf', '_plan', '_heute', '_fehler', '_form', '_opt', '_laeuft', '_reiter', '_altAuf'].forEach((k) => Object.defineProperty(GesundheitEinstellungen.prototype, k, { get() { return this._s[k]; }, set(v) { this._s[k] = v; } }));
if (!customElements.get('gesundheit-einstellungen')) customElements.define('gesundheit-einstellungen', GesundheitEinstellungen);
