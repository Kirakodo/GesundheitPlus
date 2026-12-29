/*
 * Gesundheit+ Bei Bedarf (custom:gesundheit-bedarf-card): eine Zeile je Bedarfsmedikament mit letzter Einnahme,
 * Tagen im Monat und Grenze. Eintragen fragt einmal nach und lässt sich über die Meldung zurücknehmen.
 */
const GB = window.gesundheitPlus;
const GB_CSS = GB.css + `
.karte{padding:4px 0}
.oben{padding:12px 16px 8px}
.zeile{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:10px 16px;border-top:1px solid var(--divider-color)}
.text{flex:1 1 180px;min-width:0}
.name{font-size:15px;font-weight:500;overflow-wrap:anywhere}
.voller{color:var(--error-color,#e53935);font-size:13px}
.ja{flex-basis:100%;display:flex;flex-wrap:wrap;gap:8px;align-items:center;font-size:14px}
`;

class GesundheitBedarf extends HTMLElement {
  static getConfigForm() { return { schema: [{ name: 'person', selector: { text: {} } }], computeLabel: () => 'Person (leer = angemeldete)' }; }
  static getStubConfig() { return {}; }
  setConfig(c) { window.gesundheitPlusHoehe(this, c); this._config = c || {}; if (this._hass) this._laden(); }
  getCardSize() { return 4; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  connectedCallback() { this._neu = () => this._laden(); window.addEventListener('gesundheit-dosis', this._neu); if (this._p) this._laden(); }
  disconnectedCallback() { window.removeEventListener('gesundheit-dosis', this._neu); }
  set hass(h) {
    this._hass = h;
    let sig = '';
    for (const id in h.states) { const a = h.states[id].attributes; if (a.on_demand && a.medication && id.startsWith('sensor.')) sig += id + h.states[id].state + ';'; }
    if (sig !== this._sig) { this._sig = sig; clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), this._p ? 500 : 0); }
  }
  async _laden() {
    try {
      const e = await GB.dienst(this._hass, 'einstellungen'), wer = this._config.person, ich = (this._hass.user || {}).id;
      let p = e.personen.find((x) => x.name === wer);
      if (!wer) {
        const q = (await this._hass.callWS({ type: 'gesundheit_plus/quellen' })).personen.find((x) => x.user_id === ich);
        p = e.personen.find((x) => q && x.id === q.id) || e.personen[0];
      }
      if (!p && this._p) { clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), 1500); return; } // lädt gerade neu
      this._p = p; this._fehler = p ? '' : 'Nur für die Person selbst und Administratoren sichtbar.';
    } catch (x) { this._fehler = 'Medikamente nicht lesbar: ' + GB.fehler(x); }
    this._zeichnen();
  }
  _wann(iso) {
    const d = new Date(iso), t = new Date(), tage = Math.round((new Date(t.getFullYear(), t.getMonth(), t.getDate()) - new Date(d.getFullYear(), d.getMonth(), d.getDate())) / 86400000);
    return (tage === 0 ? 'heute' : tage === 1 ? 'gestern' : GB.datum(d)) + ', ' + d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  }
  // Irgendeine Entität des Medikaments: daran erkennt die Aktion, welches gemeint ist
  _entitaet(id) {
    const h = this._hass;
    return Object.keys(h.entities).find((e) => {
      const g = e.startsWith('sensor.') && h.entities[e].platform === 'gesundheit_plus' && h.devices[h.entities[e].device_id];
      return g && (g.identifiers || []).some((i) => i[1] === id);
    });
  }
  _zeichnen() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).addEventListener('click', (ev) => this._klick(ev));
    const e = GB.esc, L = (this._p && this._p.bedarf) || [], s = this._laeuft ? ' disabled' : '';
    this.shadowRoot.innerHTML = '<style>' + GB_CSS + '</style><div class="karte"><div class="oben"><h3>Bei Bedarf</h3></div>'
      + (this._fehler ? '<div class="fehler" style="padding:0 16px 12px">' + e(this._fehler) + '</div>' : '')
      + (L.length ? L.map((m) => {
        const voll = m.max_tage && m.tage_monat >= m.max_tage;
        return '<div class="zeile"><div class="text"><span class="name">' + e(m.name) + '</span> <span class="grau">' + e(GB.dosisText(m.dosierung)) + '</span>' + GB.stoff(m)
          + '<div class="grau">' + (m.letzte ? 'Zuletzt ' + e(this._wann(m.letzte)) : 'Noch nie eingetragen') + (m.monat ? ' · ' + m.monat + '-mal diesen Monat' : '') + (m.max_tage ? ' · ' + m.tage_monat + ' von ' + m.max_tage + ' Tagen' : '') + '</div>'
          + (voll ? '<div class="voller">Grenze erreicht. Bitte ärztlich abklären.</div>' : '') + '</div>'
          + (this._frage === m.id ? '<div class="ja"><span>Einnahme jetzt eintragen?</span><button class="voll" data-a="ja" data-id="' + m.id + '"' + s + '>Ja, eingenommen</button><button data-a="nein"' + s + '>Abbrechen</button></div>'
            : '<button data-a="frage" data-id="' + m.id + '"' + s + ' aria-label="' + e(m.name) + ' eintragen"><ha-icon icon="mdi:plus"></ha-icon>Eintragen</button>') + '</div>';
      }).join('') : this._fehler ? '' : '<div class="grau" style="padding:0 16px 14px">' + (this._p ? 'Noch keine Bedarfsmedikamente angelegt.' : 'Wird geladen …') + '</div>') + '</div>';
  }
  async _klick(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled) return;
    if (b.dataset.a === 'frage') { this._frage = b.dataset.id; this._zeichnen(); return; }
    if (b.dataset.a === 'nein') { this._frage = null; this._zeichnen(); return; }
    const m = this._p.bedarf.find((x) => x.id === b.dataset.id), id = this._entitaet(m.id);
    this._laeuft = true; this._zeichnen();
    try {
      if (!id) throw new Error('Medikament nicht gefunden');
      const r = await GB.dienst(this._hass, 'log_intake', { entity_id: id });
      GB.melden(m.name + ': eingetragen', { text: 'Rückgängig', action: async () => {
        try { await GB.dienst(this._hass, 'delete_intake', { entity_id: id, intake_id: r.intake.id }); GB.melden(m.name + ': zurückgenommen'); } catch (e) { GB.melden(GB.fehler(e)); }
        this._laden();
      } });
    } catch (e) { GB.melden(GB.fehler(e)); }
    this._laeuft = false; this._frage = null; await this._laden();
  }
}
if (!customElements.get('gesundheit-bedarf-card')) customElements.define('gesundheit-bedarf-card', GesundheitBedarf);
