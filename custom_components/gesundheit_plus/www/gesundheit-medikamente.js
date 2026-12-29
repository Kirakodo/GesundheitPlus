/*
 * Gesundheit+ Medikamente (custom:gesundheit-medikamente-card): eine Zeile je Medikament mit Dosis, nächster
 * Einnahme und Zustand. Antippen zeigt alles Weitere: vorab bestätigen, auslassen, zurücknehmen, Dosis ändern,
 * absetzen, Erinnerungen. Was gerade fällig ist, steht in der Karte "Jetzt fällig" darüber.
 */
const GM = window.gesundheitPlus;
const GM_ZUSTAND = { due: ['mdi:bell-ring', 'jetzt fällig', 'warn'], snoozed: ['mdi:clock-outline', 'verschoben', 'warn'], taken: ['mdi:check-circle', 'genommen', 'gut'], missed: ['mdi:alert-circle', 'verpasst', 'rot'], skipped: ['mdi:skip-next-circle', 'ausgelassen', ''], scheduled: ['mdi:pill', '', ''], paused: ['mdi:pause-circle', 'Erinnerungen aus', ''] };

const GM_CSS = GM.css + `
.karte{padding:4px 0}
.oben{display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px 16px 8px}.oben h3{margin-right:auto}
.zeile{all:unset;box-sizing:border-box;width:100%;display:grid;grid-template-columns:24px minmax(0,1fr) auto 20px;gap:0 12px;align-items:center;padding:10px 16px;cursor:pointer;min-height:56px;--mdc-icon-size:24px}
.zeile:hover{background:color-mix(in srgb,var(--primary-text-color) 5%,transparent)}
.zeile:focus-visible{outline:2px solid var(--primary-color);outline-offset:-2px}
.eintrag{border-top:1px solid var(--divider-color)}
.zeile ha-icon{color:var(--secondary-text-color)}.gut>ha-icon:first-child{color:var(--success-color,#43a047)}.warn>ha-icon:first-child{color:var(--warning-color,#ffa600)}.rot>ha-icon:first-child{color:var(--error-color,#e53935)}
.name{font-size:15px;font-weight:500;overflow-wrap:anywhere}.unter{font-size:13px;color:var(--secondary-text-color)}
.wann{text-align:right;font-size:14px;font-variant-numeric:tabular-nums}.wann .grau{display:block;font-size:12px}
.pfeil{--mdc-icon-size:20px;transition:transform .15s}[aria-expanded=true] .pfeil{transform:rotate(180deg)}
.mehr{padding:4px 16px 16px 52px;display:grid;gap:12px}
.mehr .opt{display:flex;align-items:center;justify-content:space-between;gap:12px;font-size:14px}
.zusatz{padding:0 16px 12px 52px}
.planung{display:flex;gap:6px;align-items:center;font-size:13px;color:var(--secondary-text-color);--mdc-icon-size:16px}
summary{padding:14px 16px;border-top:1px solid var(--divider-color);font-size:14px;color:var(--secondary-text-color)}
@container (max-width:480px){.mehr,.zusatz{padding-left:16px}}
@media (prefers-reduced-motion:reduce){.pfeil,.schalter,.schalter::after{transition:none}}
`;

function gmWann(iso) {
  const d = new Date(iso), t = new Date(), uhr = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  const tage = Math.round((new Date(d.getFullYear(), d.getMonth(), d.getDate()) - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 86400000);
  return [uhr, tage === 0 ? 'heute' : tage === 1 ? 'morgen' : tage < 7 ? d.toLocaleDateString('de-DE', { weekday: 'long' }) : GM.datum(d)];
}

class GesundheitMedikamente extends HTMLElement {
  setConfig(c) { window.gesundheitPlusHoehe(this, c); this._config = c || {}; }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  connectedCallback() { this._neu = () => this._laden(); window.addEventListener('gesundheit-dosis', this._neu); if (this._hass && this._p) this._laden(); }
  disconnectedCallback() { window.removeEventListener('gesundheit-dosis', this._neu); }
  set hass(h) {
    this._hass = h;
    let sig = '';
    for (const id in h.states) {
      const s = h.states[id], a = s.attributes;
      if (id.startsWith('sensor.') && a.medication && a.times && (!this._config.person || a.person === this._config.person)) sig += id + s.state + a.dosage + a.times + (a.scheduled || '') + ';';
    }
    // Auch ohne neuen Zustand alle paar Minuten: "bestätigen" geht erst kurz vor der Zeit
    if (sig !== this._sig || Date.now() - (this._zeit || 0) > 300000) { this._sig = sig; this._zeit = Date.now(); clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), this._p ? 400 : 0); }
  }
  async _laden() {
    const nr = this._nr = (this._nr || 0) + 1;
    try {
      const [e, v] = await Promise.all([GM.dienst(this._hass, 'einstellungen'), GM.dienst(this._hass, 'dosis_verlauf')]);
      if (nr !== this._nr) return;
      const p = e.personen.find((x) => x.name === this._config.person) || (this._config.person ? null : e.personen[0]);
      if (!p && this._p) { clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), 1500); return; } // lädt gerade neu
      this._p = p; this._heute = v.heute; this._v = {}; v.medis.forEach((m) => { this._v[m.name] = m; });
      this._fehler = p ? null : 'Nur für die Person selbst und Administratoren sichtbar.';
    } catch (x) { this._fehler = 'Medikamente nicht lesbar: ' + GM.fehler(x); }
    this._zeichnen();
  }
  // Alte und neue Dosis können zwei Einträge sein: je Name eine Zeile, nur laufende Einträge zählen
  _liste() {
    const namen = {};
    this._p.medikamente.forEach((m) => { (namen[m.name] = namen[m.name] || []).push(m); });
    return Object.entries(namen).map(([name, alle]) => {
      const an = alle.filter((m) => m.aktiv), v = this._v[name], g = v && GM.gilt(v);
      const dran = an.find((m) => m.stand === 'due' || m.stand === 'snoozed') || an.find((m) => m.bestaetigbar);
      const naechste = an.map((m) => m.naechste).filter(Boolean).sort()[0];
      const stand = an.length ? (an.find((m) => ['due', 'snoozed', 'missed'].indexOf(m.stand) >= 0) || an[0]).stand : 'paused';
      return { name, alle, an, v, stand, dran, naechste, zurueck: alle.find((m) => m.zuruecknehmbar), ab: !an.length && g && g.art === 'abgesetzt' ? g.ab : null };
    }).sort((a, b) => (a.naechste || '9').localeCompare(b.naechste || '9') || a.name.localeCompare(b.name, 'de'));
  }
  _zeile(x, i) {
    const z = GM_ZUSTAND[x.stand] || GM_ZUSTAND.scheduled, auf = this._auf === x.name, zeigen = x.an.length ? x.an : x.alle.slice(0, 1);
    const dosis = zeigen.map((m) => GM.dosisText(m.dosierung) + ' · ' + m.zeiten.join(', ')).join('  |  ');
    const w = x.naechste ? gmWann(x.naechste) : null;
    const plan = x.v ? GM.plan(x.v).filter((p) => p.ab > this._heute).map((p) => '<div class="planung"><ha-icon icon="mdi:calendar-clock"></ha-icon>' + GM.esc(GM.planText(p)) + '</div>').join('') : '';
    let h = '<div class="eintrag"><button class="zeile ' + (x.ab ? '' : z[2]) + '" data-a="auf" data-n="' + GM.esc(x.name) + '" aria-expanded="' + auf + '" aria-controls="m' + i + '"><ha-icon icon="' + (x.ab ? 'mdi:close-octagon-outline' : z[0]) + '"></ha-icon>'
      + '<span><span class="name">' + GM.esc(x.name) + '</span>' + (GM.stoff(x.alle[0]) || '<br>') + '<span class="unter">' + GM.esc(dosis) + (z[1] && !x.ab ? ' · ' + z[1] : '') + '</span></span>'
      + '<span class="wann">' + (x.ab ? '<span class="grau">abgesetzt seit</span>' + GM.datum(x.ab) : w ? '<span class="grau">' + w[1] + '</span>' + w[0] : '') + '</span><ha-icon class="pfeil" icon="mdi:chevron-down"></ha-icon></button>';
    if (plan) h += '<div class="zusatz">' + plan + '</div>';
    if (auf) h += '<div class="mehr" id="m' + i + '">' + this._mehr(x) + '</div>';
    return h + '</div>';
  }
  _mehr(x) {
    const s = this._laeuft ? ' disabled' : '', n = ' data-n="' + GM.esc(x.name) + '"' + s, d = x.dran, offen = d && (d.stand === 'due' || d.stand === 'snoozed');
    let h = '';
    if (d) h += '<div class="reihe"><button class="voll" data-a="nehmen" data-id="' + d.id + '"' + n + '><ha-icon icon="mdi:check"></ha-icon>' + (offen ? 'Einnehmen' : 'Schon genommen') + '</button><button data-a="auslassen" data-id="' + d.id + '"' + n + '><ha-icon icon="mdi:skip-next"></ha-icon>Auslassen</button></div>';
    if (x.zurueck) h += '<div class="zurueck"><span>Gerade ' + (x.zurueck.stand === 'skipped' ? 'ausgelassen' : 'bestätigt') + '.</span><button data-a="undo" data-id="' + x.zurueck.id + '"' + n + '><ha-icon icon="mdi:undo"></ha-icon>Zurücknehmen</button></div>';
    if (x.v) h += '<div class="reihe">' + GM.knoepfe(x.v, this._laeuft) + '</div>' + GM.zurueck(x.v);
    if (!x.ab) (x.an.length ? x.an : x.alle.slice(0, 1)).forEach((m) => { h += '<label class="opt"><span>Erinnerungen' + (x.an.length > 1 ? ' (' + GM.esc(GM.dosisText(m.dosierung)) + ')' : '') + '</span><input type="checkbox" role="switch" class="schalter" data-s="' + m.id + '"' + n + (m.aktiv ? ' checked' : '') + '></label>'; });
    return h + '<div class="reihe"><button data-a="verlauf"><ha-icon icon="mdi:chart-timeline"></ha-icon>Dosisverlauf</button></div>';
  }
  _zeichnen() {
    if (!this.shadowRoot) {
      const s = this.attachShadow({ mode: 'open' });
      s.addEventListener('click', (ev) => this._klick(ev));
      s.addEventListener('change', (ev) => { const t = ev.target; if (t.dataset.s) this._tun('medikament_speichern', { id: t.dataset.s, aktiv: t.checked }, t.dataset.n + ': Erinnerungen ' + (t.checked ? 'an' : 'aus')); });
      s.addEventListener('toggle', (ev) => { this._altAuf = ev.target.open; }, true);
    }
    if (!this._p) { this.shadowRoot.innerHTML = '<style>' + GM_CSS + '</style><div class="karte" style="padding:16px">' + GM.esc(this._fehler || 'Wird geladen …') + '</div>'; return; }
    const akt = this.shadowRoot.activeElement, fokus = akt && akt.dataset.a === 'auf' ? akt.dataset.n : null;
    const L = this._liste(), jetzt = L.filter((x) => !x.ab), alt = L.filter((x) => x.ab);
    this.shadowRoot.innerHTML = '<style>' + GM_CSS + '</style><div class="karte"><div class="oben"><h3>Medikamente</h3><button data-a="plan"><ha-icon icon="mdi:file-document-outline"></ha-icon>Medikationsplan</button></div>'
      + (this._fehler ? '<div class="fehler" style="padding:0 16px 12px">' + GM.esc(this._fehler) + '</div>' : '')
      + (jetzt.length ? jetzt.map((x, i) => this._zeile(x, i)).join('') : '<div class="grau" style="padding:8px 16px 16px">Kein laufendes Medikament.</div>')
      + (alt.length ? '<details' + (this._altAuf ? ' open' : '') + '><summary>Abgesetzt (' + alt.length + ')</summary>' + alt.map((x, i) => this._zeile(x, 'a' + i)).join('') + '</details>' : '') + '</div>';
    if (fokus) { const b = [...this.shadowRoot.querySelectorAll('.zeile')].find((e) => e.dataset.n === fokus); if (b) b.focus(); }
  }
  async _tun(dienst, daten, text, undo) {
    if (this._laeuft) return;
    this._laeuft = true; this._zeichnen();
    try {
      await this._hass.callService('gesundheit_plus', dienst, daten);
      GM.melden(text, undo && { text: 'Rückgängig', action: () => this._tun('undo', { entity_id: daten.entity_id }, 'Zurückgenommen') });
    } catch (e) { GM.melden(GM.fehler(e)); }
    this._laeuft = false; await this._laden();
  }
  _klick(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled || GM.klick(this._hass, b)) return;
    const a = b.dataset.a, n = b.dataset.n, m = this._p && this._p.medikamente.find((x) => x.id === b.dataset.id);
    if (a === 'auf') { this._auf = this._auf === n ? null : n; this._zeichnen(); }
    else if (a === 'plan') window.gesundheitPlusPlan(this._p.id);
    else if (a === 'verlauf') window.gesundheitPlusVerlauf();
    else if (a === 'nehmen') this._tun('mark_taken', { entity_id: m.status }, n + ': eingenommen', true);
    else if (a === 'auslassen') this._tun('skip', { entity_id: m.status }, n + ': ausgelassen', true);
    else if (a === 'undo') this._tun('undo', { entity_id: m.status }, n + ': zurückgenommen');
  }
}
if (!customElements.get('gesundheit-medikamente-card')) customElements.define('gesundheit-medikamente-card', GesundheitMedikamente);
