/*
 * Gesundheit+ Medikationsplan (custom:gesundheit-plan-card): zeigt denselben Plan wie das PDF (plan.py).
 * Dosis und Zeiten kommen aus den Erinnerungen, hier lassen sich nur die fehlenden Angaben ergänzen.
 */
const GL = window.gesundheitPlus;
const GL_FELDER = [['wirkstoff', 'Wirkstoff', 'leer = Name des Medikaments'], ['handelsname', 'Handelsname', 'wie auf der Packung'], ['staerke', 'Stärke einer Tablette', 'z. B. 50 mg, dann zeigt der Plan Stückzahlen'], ['form', 'Form', 'z. B. Tablette'], ['einheit', 'Einheit', 'z. B. Stück'], ['hinweis', 'Hinweis', 'z. B. nüchtern'], ['grund', 'Grund', 'z. B. Blutdruck']];
const GL_ZEITEN = ['morgens', 'mittags', 'abends', 'zur Nacht'];

const GL_CSS = GL.css + `
.kopf{display:flex;flex-wrap:wrap;gap:8px;align-items:center;margin-bottom:4px}.kopf h2{font-size:20px;font-weight:500;margin:0;margin-right:auto}
.stand{margin:0 0 16px;font-size:14px}.stand button{min-height:28px;padding:2px 10px}
table{width:100%;border-collapse:collapse;font-size:14px}
th,td{border:1px solid var(--divider-color);padding:8px;text-align:left;vertical-align:top;overflow-wrap:break-word}
th{font-weight:500;background:var(--secondary-background-color);font-size:13px}
.m{text-align:center;font-variant-numeric:tabular-nums}th.m{width:62px;overflow-wrap:normal}td.s{padding:2px;width:40px;text-align:center}
.wirk{font-weight:500}.null{color:var(--secondary-text-color)}
.klein{display:none}.fuss{margin-top:12px}
@container (max-width:760px){table{display:none}.klein{display:block}
.med{border-top:1px solid var(--divider-color);padding:12px 0}.med .titel{display:flex;gap:8px;align-items:flex-start}.med .titel>div{flex:1;min-width:0}
.wann{display:grid;grid-template-columns:repeat(4,1fr);margin-top:8px;border:1px solid var(--divider-color);border-radius:10px;text-align:center;font-size:12px;color:var(--secondary-text-color)}
.wann span{padding:6px 2px}.wann span+span{border-left:1px solid var(--divider-color)}.wann b{display:block;font-size:16px;font-weight:500;color:var(--primary-text-color)}.wann .null b{color:var(--secondary-text-color);font-weight:400}
.text{margin-top:8px;font-size:14px}.kopf button{flex:1 1 auto;justify-content:center;min-height:44px}.kopf h2{flex:1 1 100%}}
`;

class GesundheitPlan extends HTMLElement {
  setConfig(c) { window.gesundheitPlusHoehe(this, c); this._config = c || {}; }
  getCardSize() { return 10; }
  getGridOptions() { return { columns: 'full' }; }
  connectedCallback() { this._neu = () => this._laden(); window.addEventListener('gesundheit-dosis', this._neu); if (this._hass) this._laden(); }
  disconnectedCallback() { window.removeEventListener('gesundheit-dosis', this._neu); }
  set hass(h) {
    this._hass = h;
    let sig = '';
    for (const id in h.states) { const a = h.states[id].attributes; if (id.startsWith('sensor.') && a.medication && a.times) sig += id + a.dosage + a.times + (h.states[id].state === 'paused' ? 'p' : '') + ';'; }
    if (sig !== this._sig) { this._sig = sig; clearTimeout(this._warte); this._warte = setTimeout(() => this._laden(), this._plan ? 1500 : 0); }
  }
  async _laden() {
    try { this._plan = await GL.dienst(this._hass, 'medikationsplan', this._config.person ? { person: this._config.person } : {}); this._fehler = null; } catch (e) { this._fehler = 'Medikationsplan nicht lesbar: ' + GL.fehler(e); }
    this._zeichnen();
  }
  _zeichnen() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' }).addEventListener('click', (ev) => this._klick(ev));
    const P = this._plan, e = GL.esc;
    if (!P) { this.shadowRoot.innerHTML = '<style>' + GL_CSS + '</style><div class="karte">' + e(this._fehler || 'Wird geladen …') + '</div>'; return; }
    const stift = (z) => '<button class="icon" data-a="angaben" data-n="' + e(z.name) + '" aria-label="Angaben zu ' + e(GL.name(z.name)) + ' ergänzen"><ha-icon icon="mdi:pencil"></ha-icon></button>';
    const zelle = (t) => '<td class="m' + (t === '0' ? ' null' : '') + '">' + e(t) + '</td>';
    const geb = P.geburtsdatum ? new Date(P.geburtsdatum + 'T12:00:00').toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' }) : '';
    const app = this._app(), L = P.zeilen, sperre = this._laeuft ? ' disabled' : '';
    this.shadowRoot.innerHTML = '<style>' + GL_CSS + '</style><div class="karte"><div class="kopf"><h2>Medikationsplan</h2>'
      + (app ? '' : '<button data-a="drucken"' + sperre + '><ha-icon icon="mdi:printer"></ha-icon>Drucken</button>')
      + (this._teilbar() ? '<button data-a="teilen"' + sperre + '><ha-icon icon="mdi:share-variant"></ha-icon>Senden</button>' : '')
      + '<button class="voll" data-a="pdf"' + sperre + '><ha-icon icon="mdi:file-pdf-box"></ha-icon>' + (this._laeuft ? 'Einen Moment …' : app ? 'PDF öffnen' : 'PDF speichern') + '</button></div>'
      + '<div class="stand">für <b>' + e(P.person) + '</b>' + (geb ? ', geb. am ' + geb : '') + ' <button data-a="geburt">' + (geb ? 'Ändern' : 'Geburtsdatum eintragen') + '</button><br><span class="grau">Stand: ' + new Date(P.stand).toLocaleString('de-DE', { dateStyle: 'medium', timeStyle: 'short' }) + ' Uhr. ' + e(P.hinweis) + '</span></div>'
      + (this._fehler ? '<div class="fehler">' + e(this._fehler) + '</div>' : '')
      + (L.length ? '<table><thead><tr><th>Wirkstoff</th><th>Handelsname</th><th>Stärke</th><th>Form</th>' + GL_ZEITEN.map((t) => '<th class="m">' + t + '</th>').join('') + '<th>Einheit</th><th>Hinweise</th><th>Grund</th><th aria-label="Bearbeiten"></th></tr></thead><tbody>'
        + L.map((z) => '<tr><td class="wirk">' + e(z.wirkstoff) + '</td><td>' + e(z.handelsname) + '</td><td>' + e(z.staerke) + '</td><td>' + e(z.form) + '</td>' + (z.spalten ? z.spalten.map(zelle).join('') : '<td class="m" colspan="4">' + e(z.text) + '</td>') + '<td>' + e(z.einheit) + '</td><td>' + e(z.hinweise.join('; ')) + '</td><td>' + e(z.grund) + '</td><td class="s">' + stift(z) + '</td></tr>').join('') + '</tbody></table>'
        + '<div class="klein">' + L.map((z) => '<div class="med"><div class="titel"><div><span class="wirk">' + e(z.wirkstoff) + '</span>' + (z.staerke || z.form ? ' <span class="grau">' + e([z.staerke, z.form].filter(Boolean).join(', ')) + '</span>' : '') + (z.handelsname ? '<div class="grau">' + e(z.handelsname) + '</div>' : '') + '</div>' + stift(z) + '</div>'
          + (z.spalten ? '<div class="wann">' + z.spalten.map((t, i) => '<span' + (t === '0' ? ' class="null"' : '') + '><b>' + e(t) + '</b>' + GL_ZEITEN[i] + '</span>').join('') + '</div>' : '<div class="text">' + e(z.text) + '</div>')
          + (z.hinweise.length || z.grund ? '<div class="grau" style="margin-top:6px">' + e(z.hinweise.join('; ')) + (z.grund ? (z.hinweise.length ? ' · ' : '') + 'Grund: ' + e(z.grund) : '') + '</div>' : '') + '</div>').join('') + '</div>' : '<p class="grau">Noch keine laufenden Medikamente eingetragen.</p>')
      + (P.pausiert.length ? '<p class="grau">Zurzeit pausiert: ' + e(P.pausiert.join(', ')) + '</p>' : '')
      + '<p class="grau fuss">Dosis und Zeiten kommen aus deinen Erinnerungen. Mit dem Stift ergänzt du nur Handelsname, Stärke, Form, Hinweis und Grund.' + (app ? ' Das PDF öffnet sich in deiner PDF-App, von dort kannst du es drucken oder verschicken.' : '') + '</p></div>';
  }

  /* ---------------------------------------------------------------- PDF */
  _app() { return !!(window.externalApp || window.externalAppV2 || (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.externalBus)); }
  _teilbar() { try { return !!navigator.canShare && navigator.canShare({ files: [new File([''], 'a.pdf', { type: 'application/pdf' })] }); } catch (e) { return false; } }
  // Kurz gültiger Link: die App und der Browser laden das PDF damit ohne eigene Anmeldung
  async _adresse(laden) {
    const r = await this._hass.callWS({ type: 'auth/sign_path', path: '/api/gesundheit_plus/medikationsplan/' + this._plan.person_id + '.pdf' + (laden ? '?laden=1' : ''), expires: 300 });
    return this._hass.hassUrl ? this._hass.hassUrl(r.path) : r.path;
  }
  async _datei() {
    const r = await fetch(await this._adresse(false)); if (!r.ok) throw new Error('Das PDF konnte nicht erstellt werden.');
    return new File([await r.blob()], 'Medikationsplan_' + this._plan.stand.slice(0, 10) + '.pdf', { type: 'application/pdf' });
  }
  async _pdf(art) {
    if (this._laeuft) return;
    this._laeuft = true; this._zeichnen();
    try {
      if (art === 'pdf') {
        const a = document.createElement('a'); a.href = await this._adresse(true); a.download = ''; a.target = '_blank'; a.style.display = 'none';
        document.body.append(a); a.click(); a.remove();
      } else if (art === 'teilen') await navigator.share({ files: [await this._datei()], title: 'Medikationsplan' });
      else {
        const url = URL.createObjectURL(await this._datei()), f = document.createElement('iframe');
        f.style.cssText = 'position:fixed;right:0;bottom:0;width:1px;height:1px;border:0;opacity:0'; f.src = url;
        f.onload = () => { try { f.contentWindow.focus(); f.contentWindow.print(); } catch (e) { window.open(url, '_blank'); } setTimeout(() => { f.remove(); URL.revokeObjectURL(url); }, 120000); };
        document.body.append(f);
      }
    } catch (e) { if (e && e.name !== 'AbortError') GL.melden(GL.fehler(e)); }
    this._laeuft = false; this._zeichnen();
  }

  /* ---------------------------------------------------------------- Angaben */
  _dialog(titel, felder, senden) {
    const w = document.createElement('div'); document.body.append(w);
    w.attachShadow({ mode: 'open' }).innerHTML = '<style>' + GL.css + GL.dialogCss + '</style><dialog aria-labelledby="t"><form><h2 id="t">' + GL.esc(titel) + '</h2>' + felder + '<div class="fehler" role="alert" hidden></div><div class="ende"><button type="button">Abbrechen</button><button type="submit" class="voll">Speichern</button></div></form></dialog>';
    const d = w.shadowRoot.querySelector('dialog'), f = d.querySelector('form');
    d.addEventListener('close', () => w.remove());
    d.addEventListener('click', (ev) => { if (ev.target === d || (ev.target.closest('button') && ev.target.closest('button').type === 'button')) d.close(); });
    f.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const b = f.querySelector('[type=submit]'); b.disabled = true;
      try {
        const daten = {}; f.querySelectorAll('input').forEach((i) => { daten[i.name] = i.value.trim(); });
        this._plan = await GL.dienst(this._hass, 'plan_angaben', Object.assign({ person: this._plan.person_id }, senden, daten));
        d.close(); this._zeichnen();
      } catch (e) { const x = f.querySelector('.fehler'); x.hidden = false; x.textContent = GL.fehler(e); b.disabled = false; }
    });
    d.showModal();
  }
  _klick(ev) {
    const b = ev.target.closest('button'); if (!b || b.disabled) return;
    const a = b.dataset.a;
    if (a === 'pdf' || a === 'teilen' || a === 'drucken') this._pdf(a);
    else if (a === 'geburt') this._dialog('Geburtsdatum', '<label class="feld">Steht nur auf dem Medikationsplan<input type="date" name="geburtsdatum" value="' + GL.esc(this._plan.geburtsdatum) + '"></label>', {});
    else if (a === 'angaben') {
      const z = this._plan.zeilen.find((x) => x.name === b.dataset.n);
      this._dialog(GL.name(z.name) + ': Angaben', GL_FELDER.map((x) => '<label class="feld">' + x[1] + '<input type="text" name="' + x[0] + '" maxlength="200" value="' + GL.esc(z.angaben[x[0]]) + '" placeholder="' + x[2] + '"></label>').join('') + '<div class="grau">Dosis, Zeiten und Erinnerungen ändern sich dadurch nicht.</div>', { name: z.name });
    }
  }
}
if (!customElements.get('gesundheit-plan-card')) customElements.define('gesundheit-plan-card', GesundheitPlan);
