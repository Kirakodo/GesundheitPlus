/*
 * Gesundheit+ : Dashboard-Strategie und Karten, ausgeliefert von der Integration gesundheit_plus.
 *
 * Strategie "custom:gesundheit-plus": holt die Seiten der Integration (gesundheit_plus/dashboard), neue
 *   Medikamente erscheinen also von selbst. Mit deutscher Oberfläche kommen Übersicht, Statistik und
 *   Einstellungen dazu, sonst bleiben es die übersetzten Standardkarten.
 *   Option "seiten": url_path eines eigenen Dashboards; dessen Ansichten ersetzen Übersicht und Statistik.
 *   Option "ansichten": feste Ansichten im Strategie-Code.
 *
 * Karten: gesundheit-faellig-card, gesundheit-koerper-card, gesundheit-statistik-card,
 *   gesundheit-statistik-seite, gesundheit-wiegungen-card, gesundheit-blutwerte-card
 * Bausteine, aus denen die Seiten bestehen (einzeln verschiebbar): gesundheit-koerperkarte-card, -koerperdaten-card,
 *   -region-card, -tagebuch-card, -vitalwerte-card, -zeitraum-card, -verlauf-card, -zeit-card, -bereich-card, -bedarf-card
 *
 * Die Strategie liefert nur fertige Karten. Übernimmt man das Dashboard in Home Assistant ("Kontrolle übernehmen"),
 * lässt sich jede Karte im normalen Bearbeiten-Modus verschieben. Was sich ändern kann (neues Medikament, neuer
 * Messwert), steckt deshalb in Karten, die ihren Inhalt selbst holen, und nie fest in der gespeicherten Seite.
 */

// Version und Fingerabdruck stehen in der Adresse; die Zusatzdateien bekommen dieselbe
const GP_ADRESSE = new URL(import.meta.url);
const GP_VERSION = GP_ADRESSE.searchParams.get('v') || '';

// Home Assistant tauscht beim Start das Verzeichnis der Elemente aus. Was vorher angemeldet wird, ist danach
// unbekannt, deshalb erst warten, bis die Oberfläche selbst angemeldet ist.
const gpBereit = new Promise(function (fertig) {
  (function sehen() { if (window.customElements.get('home-assistant')) fertig(); else setTimeout(sehen, 30); })();
});
// Feste Höhe aus dem Bearbeiten-Modus: Was nicht hineinpasst, lässt sich in der Karte scrollen
function gpHoehe(karte, config) {
  const fest = typeof ((config || {}).grid_options || {}).rows === 'number';
  karte.style.height = fest ? '100%' : ''; karte.style.overflow = fest ? 'auto' : '';
}
window.gesundheitPlusHoehe = gpHoehe;
// Karte ohne Inhalt ausblenden; im Bearbeiten-Modus bleibt sie sichtbar, damit man sie verschieben kann
function gpZeigen(karte, da) {
  const weg = !da && !karte._edit;
  if (karte.hidden === weg) return;
  karte.hidden = weg;
  karte.dispatchEvent(new CustomEvent('card-visibility-changed', { bubbles: true, composed: true, detail: { value: !weg } }));
}
function gpDefinieren(name, klasse) {
  const setConfig = klasse.prototype.setConfig;
  if (setConfig && Object.prototype.hasOwnProperty.call(klasse.prototype, 'setConfig')) klasse.prototype.setConfig = function (c) { gpHoehe(this, c); setConfig.call(this, c); };
  gpBereit.then(function () { if (!window.customElements.get(name)) window.customElements.define(name, klasse); });
}
gpBereit.then(function () {
  // Der Dosisverlauf stellt das gemeinsame Formular bereit (window.gesundheitPlus), die anderen bauen darauf auf
  import('./gesundheit-verlauf.js' + GP_ADRESSE.search).then(function () {
    ['einstellungen', 'medikamente', 'plan', 'bedarf'].forEach(function (d) { import('./gesundheit-' + d + '.js' + GP_ADRESSE.search); });
  });
});
// Erster Teil der Adresse: das Dashboard, auf dem die Karte gerade liegt
function gpBasis() { return '/' + location.pathname.split('/')[1]; }
// Dosisverlauf öffnen. Die Karte kann auf jedem Dashboard liegen, die Statistik gibt es nur im Dashboard von Gesundheit+.
const gpEigene = new Set();
window.gesundheitPlusVerlauf = function () { gpGehe('/statistik#medikamente'); };
window.gesundheitPlusPlan = function (id) { gpGehe('/' + gpPlanPfad(id, (gpQuellenStand || []).length)); };
function gpPlanPfad(id, anzahl) { return anzahl > 1 ? 'medikationsplan-' + id.slice(-6).toLowerCase() : 'medikationsplan'; }
function gpGehe(ziel) {
  const p = (gpQuellenStand || []).find(function (x) { return x.dashboard; });
  const basis = gpEigene.has(gpBasis()) ? gpBasis() : '/' + (p ? p.dashboard : 'gesundheit-plus');
  history.pushState(null, '', basis + ziel);
  window.dispatchEvent(new CustomEvent('location-changed'));
};
function gpDienst(hass, service, daten) {
  return hass.callWS({ type: 'call_service', domain: 'gesundheit_plus', service: service, service_data: daten || {}, return_response: true });
}

/* ------------------------------------------------------------------ Quellen */
// Personen und ihre Entitäten kommen von der Integration; keine Karte muss Entitäts-IDs raten.

let gpQuellenStand = null, gpQuellenZeit = 0, gpQuellenLauf = null;
const gpWartend = new Set();
function gpQuellen(hass, karte) {
  if (karte) gpWartend.add(karte);
  if (hass && !gpQuellenLauf && Date.now() - gpQuellenZeit > 60000) {
    gpQuellenZeit = Date.now();
    gpQuellenLauf = hass.callWS({ type: 'gesundheit_plus/quellen' }).then(function (r) {
      const neu = JSON.stringify(r.personen);
      if (gpQuellenStand && JSON.stringify(gpQuellenStand) === neu) return;
      gpQuellenStand = r.personen;
      gpWartend.forEach(function (k) { if (k.isConnected) k.quellenNeu(); else gpWartend.delete(k); });
    }).catch(function () { /* Integration lädt noch: beim nächsten Mal */ }).finally(function () { gpQuellenLauf = null; });
  }
  return gpQuellenStand || [];
}
// Person der Karte: eingestellt, sonst die angemeldete, sonst die erste
function gpPerson(hass, karte, name) {
  const alle = gpQuellen(hass, karte);
  if (name) return alle.find(function (p) { return p.name === name; }) || { name: name, entitaeten: {} };
  return alle.find(function (p) { return hass.user && p.user_id === hass.user.id; }) || alle[0] || { name: '', entitaeten: {} };
}

// Karte mit "messwert" statt Entität, z. B. blut_ketone: gibt es erst nach der ersten Messung
function gpMesswert(hass, karte, c) { return c.entity || (c.messwert && gpPerson(hass, karte, c.person).entitaeten[c.messwert]) || ''; }

// Sensoren der Handy-App (Health Connect) am Ende der Entitäts-ID erkennen; der längste Name gewinnt
const GP_HANDY = ['resting_heart_rate', 'heart_rate_variability', 'heart_rate', 'oxygen_saturation', 'respiratory_rate', 'deep_sleep_duration', 'rem_sleep_duration', 'sleep_duration',
  'daily_steps', 'daily_distance', 'daily_floors', 'total_calories_burned', 'systolic_blood_pressure', 'diastolic_blood_pressure', 'body_fat'].sort(function (a, b) { return b.length - a.length; });
let gpHandyStand = {}, gpHandyEnts = null, gpHandyZeit = 0;
function gpHandy(hass, person, prefix) {
  const ents = hass.entities || {};
  if (gpHandyEnts !== ents || Date.now() - gpHandyZeit > 60000) { gpHandyStand = {}; gpHandyEnts = ents; gpHandyZeit = Date.now(); }
  const merk = (person.user_id || '') + '|' + (prefix || '');
  if (gpHandyStand[merk]) return gpHandyStand[merk];
  const out = {}, rang = {};
  // Handys der Person: die Tracker ihrer HA-Person mit demselben Benutzer
  const geraete = new Set();
  Object.keys(hass.states).forEach(function (e) {
    const a = hass.states[e].attributes;
    if (e.indexOf('person.') !== 0 || !person.user_id || a.user_id !== person.user_id) return;
    (a.device_trackers || []).forEach(function (t) { if (ents[t] && ents[t].device_id) geraete.add(ents[t].device_id); });
  });
  const eine = gpQuellen(hass).length <= 1;
  Object.keys(ents).forEach(function (e) {
    if (e.indexOf('sensor.') !== 0 || !hass.states[e]) return;
    if (prefix ? e.indexOf(prefix) !== 0 : ents[e].platform !== 'mobile_app' || (geraete.size ? !geraete.has(ents[e].device_id) : !eine)) return;
    const k = GP_HANDY.find(function (x) { return e.slice(-x.length - 1) === '_' + x; });
    if (!k) return;
    // Mehrere App-Verbindungen: die mit gültigem, neuestem Wert
    const s = hass.states[e], r = (isNaN(parseFloat(s.state)) ? 0 : 1e15) + new Date(s.last_updated).getTime();
    if (!(k in out) || r > rang[k]) { out[k] = e; rang[k] = r; }
  });
  return (gpHandyStand[merk] = out);
}

function gpZeit(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  const heute = new Date();
  const gestern = new Date(heute.getTime() - 86400000);
  const uhr = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
  if (d.toDateString() === heute.toDateString()) return 'heute ' + uhr;
  if (d.toDateString() === new Date(heute.getTime() + 86400000).toDateString()) return 'morgen ' + uhr;
  if (d.toDateString() === gestern.toDateString()) return 'gestern ' + uhr;
  return d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + ' ' + uhr;
}

function gpEsc(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ------------------------------------------------------------------ Strategie */

let gpAbo = null, gpGezeigt = '', gpConfig = {};
// Die Einstellungsseite liest ihre Werte selbst; der Hinweis zum Neuladen wartet dort bis zum Verlassen.
const gpBeimBearbeiten = function () { return /-(verwalten|manage)$/.test(location.pathname); };

// Nie von selbst neu laden: Das würde offene Fenster schließen und Eingaben verwerfen. Stattdessen ein Hinweis mit Knopf.
let gpSpaeter = false;
function gpHinweisNeuLaden(hass, basis) {
  if (gpBasis() !== basis) return;
  if (!gpBeimBearbeiten()) {
    const de = /^de/.test((hass.locale && hass.locale.language) || hass.language || 'de');
    document.querySelector('home-assistant').dispatchEvent(new CustomEvent('hass-notification', { detail: {
      id: 'gesundheit-plus-neu', message: de ? 'Der Aufbau der Seiten von Gesundheit+ hat sich geändert.' : 'The page layout of Gesundheit+ has changed.',
      action: { text: de ? 'Neu laden' : 'Reload', action: function () { location.reload(); } }, duration: -1, dismissable: true
    } }));
    return;
  }
  if (gpSpaeter) return;
  gpSpaeter = true;
  const weg = function () {
    setTimeout(function () {
      if (gpBeimBearbeiten()) return;
      window.removeEventListener('location-changed', weg); gpSpaeter = false;
      gpHinweisNeuLaden(hass, basis);
    }, 0);
  };
  window.addEventListener('location-changed', weg);
}
function gpAboStarten(hass, seiten) {
  if (gpAbo || !hass || !hass.connection) return;
  const basis = gpBasis();
  let warte = null, gemeldet = '';
  // Nur melden, wenn die Seiten wirklich anders aussehen. Während eine Person nach einer Änderung neu geladen
  // wird, fehlt sie kurz: deshalb ein zweites Mal nachsehen.
  const pruefen = async function (nochmal) {
    if (gpBasis() !== basis) return;
    const cfg = await GesundheitPlusStrategy.generate(gpConfig, hass);
    const stand = JSON.stringify(cfg);
    if (stand === gpGezeigt || stand === gemeldet) return;
    if (nochmal) { warte = setTimeout(function () { pruefen(false); }, 3000); return; }
    gemeldet = stand; // denselben Stand nur einmal melden
    gpHinweisNeuLaden(hass, basis);
  };
  const neu = function () { clearTimeout(warte); warte = setTimeout(function () { pruefen(true); }, 1500); };
  gpAbo = hass.connection.subscribeMessage(neu, { type: 'gesundheit_plus/dashboard/subscribe' }).catch(function () { gpAbo = null; });
  if (seiten) hass.connection.subscribeEvents(function (ev) { if (ev.data && ev.data.url_path === seiten) neu(); }, 'lovelace_updated').catch(function () { /* nur für Administratoren */ });
}

// Übersicht und Statistik, solange kein eigenes Dashboard angegeben ist
function gpStandardSeiten(hass, personen) {
  const einer = personen.length === 1;
  const da = function (e) { return e && hass.states[e]; };
  const seiten = personen.map(function (p) {
    return { title: einer ? 'Übersicht' : 'Übersicht (' + p.name + ')', path: einer ? 'uebersicht' : 'uebersicht-' + p.id.slice(-6).toLowerCase(), type: 'sections', max_columns: 3,
      sections: [{ type: 'grid', column_span: 3, cards: [{ type: 'custom:gesundheit-koerper-card', person: p.name, grid_options: { columns: 'full' } }] }] };
  });
  const koerper = [], herz = [], alltag = [], schmerz = [];
  personen.forEach(function (p) {
    const e = p.entitaeten, h = gpHandy(hass, p, ''), von = einer ? '' : ' (' + p.name + ')';
    const dazu = function (liste, id, titel, extra) { if (da(id)) liste.push(Object.assign({ entity: id, title: titel + von }, extra || {})); };
    dazu(koerper, e.gewicht, 'Gewicht', { zonen: 'gewicht', groesse: e.groesse }); dazu(koerper, e.bmi, 'BMI', { zonen: 'bmi' });
    dazu(koerper, e.bauchumfang, 'Bauchumfang'); dazu(koerper, e.koerperfett, 'Körperfett'); dazu(koerper, e.muskel, 'Muskelmasse'); dazu(koerper, e.wasser, 'Körperwasser');
    dazu(herz, h.resting_heart_rate, 'Ruhepuls', { zonen: 'ruhepuls' }); dazu(herz, h.heart_rate, 'Puls'); dazu(herz, h.oxygen_saturation, 'Sauerstoff (SpO₂)', { zonen: 'spo2' });
    dazu(alltag, h.daily_steps, 'Schritte', { wert: 'max' }); dazu(alltag, h.sleep_duration, 'Schlaf');
    dazu(schmerz, e.schmerz, 'Stärkster Schmerz', { quelle: 'schmerz_tagebuch', person: p.name, wert: 'max', bis: 10 });
  });
  const gruppen = [{ id: 'medikamente', name: 'Medikamente', icon: 'mdi:pill', eigene: [{ type: 'custom:gesundheit-dosis-verlauf' }] },
    { id: 'koerper', name: 'Körper', icon: 'mdi:human', karten: koerper }, { id: 'schmerz', name: 'Schmerz', icon: 'mdi:human-handsdown', karten: schmerz },
    { id: 'herz', name: 'Herz', icon: 'mdi:heart-pulse', karten: herz }, { id: 'alltag', name: 'Alltag', icon: 'mdi:walk', karten: alltag }]
    .filter(function (g) { return g.eigene || g.karten.length; });
  seiten.push({ title: 'Statistik', path: 'statistik', type: 'sections', max_columns: 3,
    sections: [{ type: 'grid', column_span: 3, cards: [{ type: 'custom:gesundheit-statistik-seite', gruppen: gruppen, grid_options: { columns: 'full' } }] }] });
  return seiten;
}

// Alle Diagramme der Integration von ihren Seiten nehmen und auf der Statistik-Seite sammeln.
// Das Gewicht steht dort schon in der eigenen Karte und entfällt.
function gpDiagrammKarte(view, c) {
  const p = (gpQuellenStand || []).find(function (x) { return x.name === view.title || (x.koerper_seite || '').split('/').pop() === view.path; });
  if (!p || !c.title) return c;
  return { type: 'custom:gesundheit-bereich-card', person: p.name, seite: view.icon === 'mdi:pill' ? 'medikamente' : 'koerper', diagramm: c.title };
}
function gpDiagrammeUmziehen(views, ziel, doppelt) {
  const cards = [];
  views.forEach(function (view) {
    if (!Array.isArray(view.sections)) return;
    view.sections = view.sections.filter(function (sec) {
      const weg = (sec.cards || []).filter(function (c) { return c.type === 'statistics-graph' || c.type === 'history-graph'; });
      if (!weg.length) return true;
      weg.forEach(function (c) { const t = JSON.stringify(c.entities); if (!/_(gewicht|bmi)"/.test(t) && !doppelt.some(function (id) { return t.indexOf('"' + id + '"') >= 0; })) cards.push(gpDiagrammKarte(view, c)); });
      sec.cards = sec.cards.filter(function (c) { return weg.indexOf(c) < 0; });
      return sec.cards.some(function (c) { return c.type !== 'heading' && c.type !== 'markdown'; });
    });
  });
  (ziel.sections || []).forEach(function (sec) {
    (sec.cards || []).forEach(function (c) {
      if (c.type !== 'custom:gesundheit-statistik-seite') return;
      const g = (c.gruppen || []).find(function (x) { return x.id === 'medikamente'; });
      const da = (c.gruppen || []).reduce(function (l, x) { return l.concat((x.karten || []).map(function (k) { return k.title || k.name; })); }, []);
      if (g) g.zusatz = (g.zusatz || []).concat(cards.filter(function (k) { return da.indexOf(k.diagramm || k.title) < 0; }));
    });
  });
}

// Blutwerte: Schlüssel, Name, Nachkommastellen
const GP_BLUT = [['blood_glucose', 'Blutzucker', 1], ['ketone', 'Keton', 1], ['uric_acid', 'Harnsäure', 1], ['cholesterol', 'Cholesterin', 0], ['hemoglobin', 'Hämoglobin', 1], ['hematocrit', 'Hämatokrit', 0]];
const GP_MAHLZEIT = { fasting: 'nüchtern', after_meal: 'nach dem Essen' };
// Gespeichert wird in mg/dL; der Sensor kann auf mmol/L umgestellt sein
const GP_MMOL = 18.0156; // mg/dL je mmol/L Glukose, wie in Home Assistant
function gpBlutFaktor(hass, id, key) {
  const st = hass.states[id];
  return key === 'blood_glucose' && st && st.attributes.unit_of_measurement === 'mmol/L' ? 1 / GP_MMOL : 1;
}
// Blutzucker in der jeweils anderen Einheit: 104 mg/dL -> "5,8 mmol/L"
function gpZuckerZweit(wert, einheit) {
  if (wert == null || !isFinite(wert)) return '';
  return einheit === 'mg/dL' ? gpZahl(wert / GP_MMOL, 1) + ' mmol/L' : einheit === 'mmol/L' ? gpZahl(wert * GP_MMOL, 0) + ' mg/dL' : '';
}

// Seite "Blutwerte" und Bereich in der Statistik, sobald jemand ein Messgerät oder Blutwerte hat.
// Gilt auch für eigene Seiten; eine eigene Seite "blutwerte" oder ein eigener Bereich "blut" bleibt unverändert.
function gpBlutErgaenzen(hass, vorn, personen) {
  const einer = personen.length === 1, karten = [], ids = [];
  const mit = personen.filter(function (p) { return p.entitaeten.messgeraet_lesen || GP_BLUT.some(function (b) { return p.entitaeten['blut_' + b[0]]; }); });
  if (!mit.length) return ids;
  mit.forEach(function (p) {
    GP_BLUT.forEach(function (b) {
      const id = p.entitaeten['blut_' + b[0]];
      if (id) ids.push(id);
      // Auch noch nie Gemessenes: Die Karte bleibt unsichtbar, bis es Werte gibt
      karten.push(Object.assign({ messwert: 'blut_' + b[0], title: b[1] + (einer ? '' : ' (' + p.name + ')'), quelle: 'blutwerte', feld: b[0], person: p.name }, b[0] === 'blood_glucose' ? { zonen: 'blutzucker' } : {}));
    });
  });
  let statistik = '';
  vorn.forEach(function (v) {
    (v.sections || []).forEach(function (sec) {
      (sec.cards || []).forEach(function (c) {
        if (v.path !== 'statistik' || c.type !== 'custom:gesundheit-statistik-seite' || !Array.isArray(c.gruppen) || !karten.length) return;
        statistik = '/statistik#blut';
        if (c.gruppen.some(function (g) { return g.id === 'blut'; })) return;
        const nach = c.gruppen.findIndex(function (g) { return g.id === 'koerper'; });
        c.gruppen.splice(nach < 0 ? c.gruppen.length : nach + 1, 0, { id: 'blut', name: 'Blutwerte', icon: 'mdi:water', karten: karten });
      });
    });
  });
  if (vorn.some(function (v) { return v.path === 'blutwerte'; })) return ids;
  const sections = [];
  mit.forEach(function (p) {
    const e = p.entitaeten, von = einer ? '' : ' (' + p.name + ')';
    const link = function (name, icon, ziel) { return { type: 'button', name: name, icon: icon, show_state: false, icon_height: '24px', tap_action: { action: 'navigate', navigation_path: ziel }, grid_options: { columns: 12, rows: 1 } }; };
    const kachel = function (id, name, extra) { return Object.assign({ type: 'tile', entity: id, name: name, grid_options: { columns: 6 } }, extra || {}); };
    const werte = [{ type: 'heading', heading: 'Blutwerte' + von, icon: 'mdi:water' }];
    GP_BLUT.forEach(function (b) {
      const wert = function (messwert, name) { return { type: 'custom:gesundheit-blutzucker-card', person: p.name, messwert: messwert, name: name, grid_options: { columns: 6 } }; };
      werte.push(wert('blut_' + b[0], b[1]));
      if (b[0] === 'blood_glucose') werte.push(wert('blut_schnitt', 'Blutzucker, 7 Tage'));
    });
    if (statistik) werte.push(link('Verlauf ansehen', 'mdi:chart-line', gpBasis() + statistik));
    sections.push({ type: 'grid', cards: werte });
    if (e.messgeraet_lesen) sections.push({ type: 'grid', cards: [{ type: 'heading', heading: 'Messungen' + von, icon: 'mdi:format-list-bulleted' },
      { type: 'custom:gesundheit-blutwerte-card', person: p.name, anzahl: 15, grid_options: { columns: 'full' } }] });
    const geraet = [{ type: 'heading', heading: e.messgeraet_lesen ? 'Messgerät' + von : 'Eintragen' + von, icon: 'mdi:diabetes' }];
    if (e.messgeraet_lesen) geraet.push(kachel(e.messgeraet_lesen, 'Jetzt auslesen', { icon: 'mdi:bluetooth-transfer', hide_state: true, grid_options: { columns: 12 }, tap_action: { action: 'perform-action', perform_action: 'button.press', target: { entity_id: e.messgeraet_lesen } } }));
    if (e.messgeraet_status) geraet.push(kachel(e.messgeraet_status, 'Status'));
    if (e.messgeraet_gelesen) geraet.push(kachel(e.messgeraet_gelesen, 'Zuletzt gelesen'));
    if (p.koerper_seite) geraet.push(link('Messwert von Hand eintragen', 'mdi:pencil-plus', gpBasis() + '/' + p.koerper_seite.split('/').pop()));
    sections.push({ type: 'grid', cards: geraet });
  });
  vorn.push({ title: 'Blutwerte', path: 'blutwerte', icon: 'mdi:water', type: 'sections', max_columns: 3, sections: sections });
  return ids;
}

// Alles in Bausteine zerlegen, damit im Bearbeiten-Modus jede Karte einzeln verschiebbar ist
function gpSeiteZerlegen(view) {
  if (!Array.isArray(view.sections)) return;
  const neu = [];
  view.sections.forEach(function (sec) {
    const cards = sec.cards || [], koerper = cards.find(function (c) { return c.type === 'custom:gesundheit-koerper-card'; }), statistik = cards.find(function (c) { return c.type === 'custom:gesundheit-statistik-seite'; });
    if (koerper) {
      view.max_columns = 3;
      const quelle = {}, aktionen = {};
      Object.keys(koerper).forEach(function (k) { if (GP_REGIONEN[k]) aktionen[k] = koerper[k]; else if (['type', 'title', 'grid_options'].indexOf(k) < 0) quelle[k] = koerper[k]; });
      const teil = function (name, extra) { return Object.assign({ type: 'custom:gesundheit-' + name + '-card' }, quelle, extra || {}); };
      const faellig = { type: 'custom:gesundheit-faellig-card', kompakt: true };
      if (quelle.person) faellig.person = quelle.person;
      // Reihenfolge = Reihenfolge am Handy: zuerst, was heute zu tun ist
      neu.push({ type: 'grid', cards: [faellig, teil('koerperdaten')] },
        { type: 'grid', cards: [teil('koerperkarte', aktionen), teil('region')] },
        { type: 'grid', cards: [teil('vitalwerte'), teil('tagebuch')] });
      // Übrige Karten (z. B. Knöpfe zu den Bereichen) als Fußzeile über die ganze Breite
      const fuss = cards.filter(function (c) { return c !== koerper; });
      if (fuss.length) neu.push({ type: 'grid', column_span: 3, cards: fuss });
    } else if (statistik) {
      const breit = view.max_columns || 3;
      neu.push({ type: 'grid', column_span: breit, cards: [{ type: 'custom:gesundheit-zeitraum-card', gruppen: statistik.gruppen.map(function (g) { return { id: g.id, name: g.name, icon: g.icon }; }), grid_options: { columns: 'full' } }] });
      statistik.gruppen.forEach(function (g) {
        const inhalt = (g.eigene || []).map(function (k) { return { type: 'custom:gesundheit-zeit-card', gruppe: g.id, karte: k, grid_options: { columns: 'full' } }; })
          .concat((g.karten || []).map(function (k) { return Object.assign({ type: 'custom:gesundheit-verlauf-card', gruppe: g.id }, k); }), g.zusatz || []);
        if (inhalt.length) neu.push({ type: 'grid', column_span: breit, cards: [{ type: 'heading', heading: g.name, icon: g.icon }].concat(inhalt) });
      });
      const rest = cards.filter(function (c) { return c !== statistik; });
      if (rest.length) neu.push(Object.assign({}, sec, { cards: rest }));
    } else neu.push(sec);
  });
  view.sections = neu;
}
// Seiten "Medikamente" und "Körper" der Integration: je Bereich eine Karte, die ihren Inhalt selbst holt
function gpUeberschrift(sec) { const h = (sec.cards || []).find(function (c) { return c.type === 'heading'; }); return h ? h.heading : ''; }
function gpMedizinZerlegen(view, personen) {
  const seite = view.icon === 'mdi:pill' ? 'medikamente' : view.icon === 'mdi:heart-pulse' ? 'koerper' : '';
  if (!seite || !Array.isArray(view.sections)) return;
  const person = personen.find(function (p) { return seite === 'medikamente' ? p.name === view.title : (p.koerper_seite || '').split('/').pop() === view.path; });
  if (!person) return;
  const namen = [];
  view.sections = view.sections.map(function (sec) {
    const name = gpUeberschrift(sec), typ = function (t) { return sec.cards.some(function (c) { return c.type === t; }); };
    if (!name || typ('calendar')) return sec;
    if (sec.cards[0].icon === 'mdi:pill-multiple') return { type: 'grid', cards: [{ type: 'custom:gesundheit-bedarf-card', person: person.name }] };
    namen.push(name);
    const karte = { type: 'custom:gesundheit-bereich-card', person: person.name, seite: seite, bereich: name };
    if (sec.column_span > 1) karte.grid_options = { columns: 'full' };
    return Object.assign({ type: 'grid' }, sec.column_span ? { column_span: sec.column_span } : {}, { cards: [karte] });
  });
  // Kommt später ein Messwert dazu, erscheint er hier
  if (seite === 'koerper') view.sections.push({ type: 'grid', cards: [{ type: 'custom:gesundheit-bereich-card', person: person.name, seite: seite, ohne: namen }] });
}

class GesundheitPlusStrategy {
  static async generate(config, hass) {
    const cfg = await this._seiten(config || {}, hass);
    if (!gpGezeigt) { gpGezeigt = JSON.stringify(cfg); gpConfig = config || {}; }
    return cfg;
  }
  static async _seiten(config, hass) {
    gpEigene.add(gpBasis());
    let cfg, personen;
    try {
      const r = await Promise.all([hass.callWS({ type: 'gesundheit_plus/dashboard' }), hass.callWS({ type: 'gesundheit_plus/quellen' })]);
      cfg = r[0]; personen = gpQuellenStand = r[1].personen;
    } catch (e) {
      return { views: [{ title: 'Gesundheit+', cards: [{ type: 'markdown', content: 'Gesundheit+: ' + (e.message || e.code || e) }] }] };
    }
    gpAboStarten(hass, config.seiten);
    const views = cfg.views || [];
    if (!/^de/.test((hass.locale && hass.locale.language) || hass.language || '')) {
      if (Array.isArray(config.ansichten)) cfg.views = config.ansichten.concat(views);
      return cfg;
    }
    let nr = 0;
    views.forEach(function (view) {
      if (!Array.isArray(view.sections)) return;
      if (/-(verwalten|manage)$/.test(view.path || '')) {
        view.title = view.title.replace('Verwalten', 'Einstellungen');
        view.sections = [{ type: 'grid', column_span: 3, cards: [{ type: 'custom:gesundheit-einstellungen', person: personen.length > nr ? personen[nr++].name : '', grid_options: { columns: 'full' } }] }];
        return;
      }
      // Der Abschnitt "Jetzt einnehmen" hängt an der Entität "Medikament fällig" der Person
      let idx = -1, person = null;
      view.sections.forEach(function (sec, i) {
        (sec.visibility || []).forEach(function (cond) {
          const st = cond && typeof cond.entity === 'string' ? hass.states[cond.entity] : null;
          const ent = st && hass.entities ? hass.entities[cond.entity] : null;
          if (idx < 0 && ent && ent.translation_key === 'any_due') { idx = i; person = st.attributes.person; }
        });
      });
      // Darauf folgt "Heute" mit vier Kacheln je Medikament: stattdessen eine Zeile je Medikament
      if (idx >= 0) {
        view.sections.splice(idx, 2, { type: 'grid', cards: [{ type: 'custom:gesundheit-faellig-card', person: person || view.title, kompakt: true, grid_options: { columns: 'full' } }] },
          { type: 'grid', cards: [{ type: 'custom:gesundheit-medikamente-card', person: person || view.title, grid_options: { columns: 'full' } }] });
      }
    });
    let vorn;
    if (config.seiten) {
      try {
        vorn = (await hass.callWS({ type: 'lovelace/config', url_path: config.seiten })).views || [];
      } catch (e) {
        vorn = [{ title: 'Fehler', path: 'fehler', cards: [{ type: 'markdown', content: 'Eigene Seiten (' + config.seiten + ') nicht lesbar: ' + (e.message || e) }] }];
      }
    } else vorn = personen.length ? gpStandardSeiten(hass, personen) : [];
    vorn = JSON.parse(JSON.stringify(vorn));
    const blut = gpBlutErgaenzen(hass, vorn, personen);
    const statistik = vorn.find(function (v) { return v.path === 'statistik'; });
    if (statistik) gpDiagrammeUmziehen(views, statistik, blut);
    personen.forEach(function (p) {
      views.push({ title: personen.length > 1 ? 'Medikationsplan (' + p.name + ')' : 'Medikationsplan', path: gpPlanPfad(p.id, personen.length), icon: 'mdi:file-document-outline', type: 'sections', max_columns: 3,
        sections: [{ type: 'grid', column_span: 3, cards: [{ type: 'custom:gesundheit-plan-card', person: p.id, grid_options: { columns: 'full' } }] }] });
    });
    views.forEach(function (v) { gpMedizinZerlegen(v, personen); });
    vorn.forEach(gpSeiteZerlegen);
    cfg.views = vorn.concat(Array.isArray(config.ansichten) ? config.ansichten : [], views);
    // Leiste oben mit Namen statt nur Symbolen
    cfg.views.forEach(function (v) { if (v.icon && v.title && v.show_icon_and_title === undefined) v.show_icon_and_title = true; });
    return cfg;
  }
}
gpDefinieren('ll-strategy-dashboard-gesundheit-plus', GesundheitPlusStrategy);
window.customStrategies = window.customStrategies || [];
if (!window.customStrategies.some(function (s) { return s.type === 'gesundheit-plus'; })) {
  window.customStrategies.push({ type: 'gesundheit-plus', strategyType: 'dashboard', name: 'Gesundheit+', description: 'Medikamente, Körperwerte, Schmerz-Tagebuch und Statistik' });
}

/* ------------------------------------------------------------------ Karte */

class GesundheitFaelligCard extends HTMLElement {
  setConfig(config) {
    this._config = config || {};
    this._offen = {};      // id -> 'verschieben' | 'pausieren'
    this._verpasst = [];
    this._histZeit = 0;
    this._sig = '';
  }

  static getConfigForm() {
    return { schema: [{ name: 'person', selector: { text: {} } }, { name: 'kompakt', selector: { boolean: {} } }],
      computeLabel: function (s) { return { person: 'Person (leer = angemeldete)', kompakt: 'Nur Fälliges und Verpasstes zeigen' }[s.name]; } };
  }
  getCardSize() { return 4; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  connectedCallback() { this._neu = () => this._historie(); window.addEventListener('gesundheit-dosis', this._neu); }
  disconnectedCallback() { window.removeEventListener('gesundheit-dosis', this._neu); }

  set hass(hass) {
    this._hass = hass;
    const meds = this._meds();
    const sig = meds.map(function (m) { return m.status + '|' + m.snooze + '|' + m.pausiert; }).join(';');
    const jetzt = Date.now();
    if (sig !== this._sig || jetzt - this._histZeit > 300000) {
      const histNoetig = this._sig !== '' && sig !== this._sig;
      this._sig = sig;
      if (histNoetig || jetzt - this._histZeit > 300000) this._historie();
      this._render();
    }
  }

  _person() { return this._config.person || gpPerson(this._hass, this).name; }
  quellenNeu() { this._histZeit = 0; if (this._hass) this.hass = this._hass; }
  _meds() {
    const hass = this._hass;
    const out = [];
    if (!hass) return out;
    const person = this._person();
    Object.keys(hass.states).forEach(function (eid) {
      // Nicht am Namen festmachen: bei gleichnamigen Medikamenten hängt HA _2, _3 … an.
      if (eid.indexOf('sensor.') !== 0) return;
      const st = hass.states[eid];
      const a = st.attributes || {};
      if (!a.medication || !Array.isArray(a.options) || a.options.indexOf('snoozed') < 0) return;
      if (person && a.person !== person) return;
      const ent = hass.entities ? hass.entities[eid] : null;
      if (ent && ent.platform && ent.platform !== 'gesundheit_plus') return;
      let schalter = null;
      if (ent && ent.device_id && hass.entities) {
        Object.keys(hass.entities).forEach(function (e2) {
          const r = hass.entities[e2];
          if (r.device_id === ent.device_id && e2.indexOf('switch.') === 0) schalter = e2;
        });
      }
      const geraet = ent && hass.devices ? hass.devices[ent.device_id] : null;
      out.push({
        id: eid,
        med_id: geraet && geraet.identifiers && geraet.identifiers[0] ? geraet.identifiers[0][1] : null,
        name: a.medication,
        dosis: a.dosage || '',
        zeiten: a.times || [],
        status: st.state,
        geplant: a.scheduled,
        snooze: a.snoozed_until,
        schalter: schalter,
        pausiert: st.state === 'paused' || (schalter && hass.states[schalter] && hass.states[schalter].state === 'off')
      });
    });
    out.sort(function (x, y) { return x.name.localeCompare(y.name, 'de'); });
    return out;
  }

  async _historie() {
    this._histZeit = Date.now();
    if (!this._hass) return;
    const start = new Date(Date.now() - 48 * 3600000).toISOString();
    try {
      const r = await this._hass.callWS({
        type: 'call_service', domain: 'gesundheit_plus', service: 'get_history',
        service_data: { start: start, status: 'missed' }, return_response: true
      });
      const person = this._person();
      const liste = [];
      ((r && r.response && r.response.people) || []).forEach(function (p) {
        if (person && p.person !== person) return;
        (p.doses || []).forEach(function (d) { if (d.status === 'missed') liste.push(d); });
      });
      liste.sort(function (x, y) { return x.scheduled < y.scheduled ? 1 : -1; });
      this._verpasst = liste;
      const v = await this._hass.callWS({ type: 'call_service', domain: 'gesundheit_plus', service: 'dosis_verlauf', service_data: {}, return_response: true });
      const e = await gpDienst(this._hass, 'einstellungen'), n = e.response.personen.filter(function (p) { return !person || p.name === person; }).reduce(function (l, p) { return l.concat(p.medikamente); }, [])
        .filter(function (m) { return m.aktiv && m.naechste; }).sort(function (a, b) { return a.naechste.localeCompare(b.naechste); });
      this._naechste = n.length ? { zeit: n[0].naechste, namen: n.filter(function (m) { return m.naechste === n[0].naechste; }).map(function (m) { return m.name; }) } : null;
      this._phasen = {}; this._medis = {};
      v.response.medis.forEach((m) => { this._medis[m.name] = m; this._phasen[m.name] = m.phasen.find(function (p) { return p.id === m.gilt; }); });
    } catch (e) {
      this._verpasst = [];
      this._fehlerHist = (e && e.message) || String(e);
    }
    this._render();
  }

  _melden(text) {
    this.dispatchEvent(new CustomEvent('hass-notification', { detail: { message: text }, bubbles: true, composed: true }));
  }

  // zurueck: Entität, deren Bestätigung sich aus der Meldung heraus zurücknehmen lässt
  async _dienst(domain, service, data, ok, zurueck) {
    try {
      await this._hass.callService(domain, service, data);
      if (ok && zurueck && window.gesundheitPlus) window.gesundheitPlus.melden(ok, { text: 'Rückgängig', action: () => this._dienst('gesundheit_plus', 'undo', { entity_id: zurueck }, 'Zurückgenommen') });
      else if (ok) this._melden(ok);
    } catch (e) {
      this._melden('Fehler: ' + ((e && e.message) || e));
    }
    this._offen = {};
    this._historie();
  }

  // Mehrere Aufrufe nacheinander; eine Sammelmeldung statt vieler einzelner.
  async _alle(aufrufe, okText) {
    this._offen = {};
    this._busy = true;
    this._render();
    let ok = 0;
    const fehler = [];
    for (let i = 0; i < aufrufe.length; i++) {
      try {
        await this._hass.callService('gesundheit_plus', 'mark_taken', aufrufe[i].data);
        ok++;
      } catch (e) {
        fehler.push(aufrufe[i].name + ': ' + ((e && e.message) || e));
      }
    }
    this._busy = false;
    this._melden(ok + ' ' + okText + (fehler.length ? ' · ' + fehler.length + ' Fehler: ' + fehler.join('; ') : ''));
    this._historie();
  }

  _medZuDosis(d) {
    const meds = this._meds();
    for (let i = 0; i < meds.length; i++) if (meds[i].med_id === d.medication_id) return meds[i];
    return null;
  }

  _klick(ev) {
    const b = ev.target.closest('button');
    if (!b || (window.gesundheitPlus && window.gesundheitPlus.klick(this._hass, b))) return;
    const akt = b.dataset.a;
    const id = b.dataset.id;
    const m = this._meds().filter(function (x) { return x.id === id; })[0];
    if (akt === 'nehmen' && m) {
      this._dienst('gesundheit_plus', 'mark_taken', { entity_id: id }, m.name + ': eingenommen', id);
    } else if (akt === 'verschieben') {
      this._offen = {}; this._offen[id] = 'verschieben'; this._render();
    } else if (akt === 'min' && m) {
      const min = parseInt(b.dataset.min, 10);
      this._dienst('gesundheit_plus', 'snooze', { entity_id: id, minutes: min }, m.name + ': um ' + min + ' Min. verschoben');
    } else if (akt === 'pausieren') {
      this._offen = {}; this._offen[id] = 'pausieren'; this._render();
    } else if (akt === 'pause_ja' && m && m.schalter) {
      this._dienst('switch', 'turn_off', { entity_id: m.schalter }, m.name + ': pausiert');
    } else if (akt === 'fortsetzen' && m && m.schalter) {
      this._dienst('switch', 'turn_on', { entity_id: m.schalter }, m.name + ': fortgesetzt');
    } else if (akt === 'auslassen' && m) {
      this._dienst('gesundheit_plus', 'skip', { entity_id: id }, m.name + ': ausgelassen', id);
    } else if (akt === 'verlauf') {
      window.gesundheitPlusVerlauf();
    } else if (akt === 'alle_nehmen' || akt === 'alle_nachtragen') {
      this._offen = {}; this._offen['*'] = akt; this._render();
    } else if (akt === 'alle_nehmen_ja') {
      const faellig = this._meds().filter(function (x) { return x.status === 'due' || x.status === 'snoozed'; });
      this._alle(faellig.map(function (x) { return { name: x.name, data: { entity_id: x.id } }; }), 'eingenommen');
    } else if (akt === 'alle_nachtragen_ja') {
      const self = this;
      const liste = [];
      (this._verpasst || []).forEach(function (d) {
        const med = self._medZuDosis(d);
        if (med) liste.push({ name: d.medication_name + ' ' + gpZeit(d.scheduled), data: { entity_id: med.id, taken_at: d.scheduled } });
      });
      this._alle(liste, 'nachträglich eingetragen');
    } else if (akt === 'abbrechen') {
      this._offen = {}; this._render();
    } else if (akt === 'nachtraeglich') {
      const d = this._verpasst.filter(function (x) { return x.id === id; })[0];
      const med = d ? this._medZuDosis(d) : null;
      if (!d || !med) { this._melden('Medikament nicht gefunden'); return; }
      this._dienst('gesundheit_plus', 'mark_taken', { entity_id: med.id, taken_at: d.scheduled },
        d.medication_name + ' (' + gpZeit(d.scheduled) + '): nachträglich eingenommen');
    }
  }

  _render() {
    if (!this._hass) return;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.addEventListener('click', this._klick.bind(this));
      this.shadowRoot.addEventListener('toggle', (ev) => { this._altAuf = ev.target.open; }, true);
    }
    const meds = this._meds();
    const faellig = meds.filter(function (m) { return m.status === 'due' || m.status === 'snoozed'; });
    const phasen = this._phasen || {};
    // Pausierte Einträge, die abgesetzt sind oder durch eine neue Dosis ersetzt wurden
    const verlaufe = this._medis || {};
    const istAlt = function (m) {
      if (phasen[m.name] && phasen[m.name].art === 'abgesetzt') return true;
      const gleiche = meds.filter(function (x) { return x.name === m.name; }).map(function (x) { return { id: x.id, aktiv: !x.pausiert, dosierung: x.dosis, zeiten: x.zeiten }; });
      return window.gesundheitPlus ? !window.gesundheitPlus.aktuelle(verlaufe[m.name], gleiche).some(function (x) { return x.id === m.id; }) : gleiche.some(function (x) { return x.aktiv; });
    };
    const alleP = meds.filter(function (m) { return m.pausiert; });
    const frueher = alleP.filter(istAlt), pausiert = alleP.filter(function (m) { return !istAlt(m); });
    const offen = this._offen || {};
    // Kompakt: Pausiertes, Abgesetztes und der Dosisverlauf stehen in der Medikamentenliste direkt darunter
    const kompakt = !!this._config.kompakt, G = window.gesundheitPlus;
    const stoff = (name) => (G && G.stoff && this._medis ? G.stoff(this._medis[name]) : '');
    let h = '';
    if (G && this._medis) h += Object.keys(this._medis).filter(function (n) { return meds.some(function (m) { return m.name === G.name(n); }); }).map((n) => G.fragen(this._medis[n])).join('');

    h += '<div class="kopf"><ha-icon icon="mdi:pill"></ha-icon><span>Jetzt fällig</span></div>';
    if (this._busy) h += '<div class="leer">Wird eingetragen …</div>';
    if (!faellig.length) {
      h += '<div class="leer">Gerade ist nichts fällig.</div>';
      const n = this._naechste;
      if (n && new Date(n.zeit) > new Date()) h += '<div class="naechste"><b>' + gpEsc(gpZeit(n.zeit)) + '</b> ' + gpEsc(n.namen.join(', ')) + '</div>';
    } else {
      if (faellig.length > 1) {
        if (offen['*'] === 'alle_nehmen') {
          h += '<div class="knoepfe alle"><span class="frage">Alle ' + faellig.length + ' fälligen jetzt als eingenommen eintragen?</span>'
            + '<button class="gruen" data-a="alle_nehmen_ja">Ja, alle eingenommen</button>'
            + '<button class="grau" data-a="abbrechen">Abbrechen</button></div>';
        } else {
          h += '<div class="knoepfe alle"><button class="gruen" data-a="alle_nehmen"><ha-icon icon="mdi:check-all"></ha-icon>Alle ' + faellig.length + ' eingenommen</button></div>';
        }
      }
      faellig.forEach(function (m) {
        let info = m.geplant ? 'fällig seit ' + gpZeit(m.geplant) : 'fällig';
        if (m.status === 'snoozed' && m.snooze) info = 'verschoben bis ' + gpZeit(m.snooze);
        h += '<div class="med"><div class="titel"><b>' + gpEsc(m.name) + '</b> <span class="dosis">' + gpEsc(m.dosis) + '</span>' + stoff(m.name)
          + '<div class="info">' + gpEsc(info) + '</div></div>';
        if (offen[m.id] === 'verschieben') {
          h += '<div class="knoepfe"><span class="frage">Verschieben um</span>';
          [15, 30, 60, 120].forEach(function (n) {
            h += '<button data-a="min" data-min="' + n + '" data-id="' + m.id + '">' + n + ' Min.</button>';
          });
          h += '<button class="grau" data-a="abbrechen">Abbrechen</button></div>';
        } else if (offen[m.id] === 'pausieren') {
          h += '<div class="knoepfe"><span class="frage">Erinnerungen pausieren, bis du fortsetzt?</span>'
            + '<button class="rot" data-a="pause_ja" data-id="' + m.id + '">Ja, pausieren</button>'
            + '<button class="grau" data-a="abbrechen">Abbrechen</button></div>';
        } else {
          h += '<div class="knoepfe">'
            + '<button class="gruen" data-a="nehmen" data-id="' + m.id + '"><ha-icon icon="mdi:check"></ha-icon>Einnehmen</button>'
            + '<button data-a="verschieben" data-id="' + m.id + '"><ha-icon icon="mdi:clock-outline"></ha-icon>Verschieben</button>'
            + '<button data-a="auslassen" data-id="' + m.id + '"><ha-icon icon="mdi:skip-next"></ha-icon>Auslassen</button>'
            + (m.schalter && !kompakt ? '<button data-a="pausieren" data-id="' + m.id + '"><ha-icon icon="mdi:pause"></ha-icon>Pausieren</button>' : '')
            + '</div>';
        }
        h += '</div>';
      });
    }

    const verpasst = this._verpasst || [];
    if (verpasst.length) {
      h += '<div class="kopf"><ha-icon icon="mdi:history"></ha-icon><span>Verpasst (48 Std.) – nachträglich eintragen</span></div>';
      if (verpasst.length > 1) {
        if (offen['*'] === 'alle_nachtragen') {
          h += '<div class="knoepfe alle"><span class="frage">Alle ' + verpasst.length + ' verpassten Dosen als eingenommen eintragen (jeweils zur geplanten Zeit)?</span>'
            + '<button class="gruen" data-a="alle_nachtragen_ja">Ja, alle doch genommen</button>'
            + '<button class="grau" data-a="abbrechen">Abbrechen</button></div>';
        } else {
          h += '<div class="knoepfe alle"><button class="gruen" data-a="alle_nachtragen"><ha-icon icon="mdi:check-all"></ha-icon>Alle ' + verpasst.length + ' doch genommen</button></div>';
        }
      }
      const karte = this;
      verpasst.forEach(function (d) {
        const med = karte._medZuDosis(d);
        h += '<div class="med"><div class="titel"><b>' + gpEsc(d.medication_name) + '</b> <span class="dosis">' + gpEsc(med ? med.dosis : '') + '</span>' + stoff(d.medication_name)
          + '<div class="info">geplant ' + gpEsc(gpZeit(d.scheduled)) + ' · verpasst</div></div>'
          + '<div class="knoepfe"><button class="gruen" data-a="nachtraeglich" data-id="' + gpEsc(d.id) + '">'
          + '<ha-icon icon="mdi:check"></ha-icon>Doch eingenommen</button></div></div>';
      });
    }

    if (pausiert.length && !kompakt) {
      h += '<div class="kopf"><ha-icon icon="mdi:pause-circle-outline"></ha-icon><span>Pausiert</span></div>';
      pausiert.forEach(function (m) {
        h += '<div class="med"><div class="titel"><b>' + gpEsc(m.name) + '</b> <span class="dosis">' + gpEsc(m.dosis) + '</span>' + stoff(m.name)
          + '<div class="info">keine Erinnerungen</div></div>'
          + '<div class="knoepfe"><button data-a="fortsetzen" data-id="' + m.id + '"><ha-icon icon="mdi:play"></ha-icon>Fortsetzen</button>'
          + (G ? '<button data-gv="abgesetzt" data-n="' + gpEsc(m.name) + '"><ha-icon icon="mdi:close-octagon-outline"></ha-icon>Absetzen</button>' : '') + '</div></div>';
      });
    }
    if (frueher.length && !kompakt) {
      h += '<details' + (this._altAuf ? ' open' : '') + '><summary>Abgesetzt oder frühere Dosis (' + frueher.length + ')</summary>';
      frueher.forEach(function (m) {
        const p = phasen[m.name], ab = p && p.art === 'abgesetzt';
        h += '<div class="med"><div class="titel"><b>' + gpEsc(m.name) + '</b> <span class="dosis">' + gpEsc(m.dosis) + '</span>' + stoff(m.name) + '<div class="info">'
          + (ab ? 'abgesetzt seit ' + gpTag(p.ab) : !meds.some(function (x) { return x.name === m.name && !x.pausiert; }) ? 'frühere Dosis' : 'ersetzt durch ' + gpEsc(meds.filter(function (x) { return x.name === m.name && !x.pausiert; }).map(function (x) { return x.dosis; }).join(', '))) + '</div></div></div>';
      });
      h += '</details>';
    }
    if (!kompakt) h += '<div class="knoepfe"><button data-a="verlauf"><ha-icon icon="mdi:chart-timeline"></ha-icon>Dosisverlauf ansehen</button></div>';

    this.shadowRoot.innerHTML = '<style>'
      + 'ha-card{padding:12px 16px 16px}.grau2{color:var(--secondary-text-color);font-size:13px}'
      + '.frage{display:flex;flex-wrap:wrap;gap:8px 12px;align-items:center;padding:12px;border-radius:12px;border:1px solid var(--warning-color,#ffa600);font-size:14px;margin:4px 0 16px;box-sizing:border-box}.frage>span{flex:1 1 calc(100% - 40px);min-width:0}.frage>ha-icon{color:var(--warning-color,#ffa600)}'
      + '.kopf{display:flex;align-items:center;gap:8px;font-size:1.1em;font-weight:500;margin:8px 0 4px}'
      + '.kopf ha-icon{color:var(--primary-color)}'
      + '.leer{color:var(--secondary-text-color);padding:4px 0 8px}'
      + '.naechste{border-top:1px solid var(--divider-color);padding-top:10px}'
      + '.med{border-top:1px solid var(--divider-color);padding:10px 0}'
      + '.dosis{color:var(--secondary-text-color)}'
      + '.stoff{color:var(--secondary-text-color);font-size:.9em}.info{color:var(--secondary-text-color);font-size:.9em;margin-top:2px}'
      + '.knoepfe{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;align-items:center}'
      + 'span.frage{display:block;width:100%;padding:0;margin:0;border:0;font-size:.95em}'
      + 'details{border-top:1px solid var(--divider-color);margin-top:8px}summary{cursor:pointer;padding:12px 0;color:var(--secondary-text-color)}'
      + '.alle{margin:4px 0 10px}'
      + 'button{display:inline-flex;align-items:center;gap:6px;border:none;border-radius:18px;padding:8px 14px;font:inherit;font-size:.95em;cursor:pointer;'
      + 'background:var(--secondary-background-color);color:var(--primary-text-color)}'
      + 'button ha-icon{--mdc-icon-size:18px}'
      + 'button.gruen{background:var(--success-color,#2e7d32);color:#fff}'
      + 'button.rot{background:var(--error-color,#c62828);color:#fff}'
      + 'button.grau{background:transparent;color:var(--secondary-text-color)}'
      + '</style><ha-card>' + h + '</ha-card>';
  }
}
gpDefinieren('gesundheit-faellig-card', GesundheitFaelligCard);

/* ------------------------------------------------------------------ Gesundheits-Dashboard (Körperkarte) */
// Aufbau Körperkarte links, rechts Körperdaten,
// Medikation, ausgewählte Region, 7-Tage-Verlauf, Vitalwerte. Hell/dunkel über die HA-Theme-Farben.
// Schmerzwerte 0-10 je Region stehen kompakt in einem input_text ("knie-r:5,kopf:2").

const GP_MITTE = {
  kopf: 'ellipse', hals: [[108, 76], [132, 76], [134, 92], [106, 92]],
  brust: [[88, 96], [152, 96], [150, 158], [90, 158]],
  bauch: [[90, 162], [150, 162], [148, 214], [92, 214]],
  becken: [[90, 218], [150, 218], [156, 254], [84, 254]]
};
const GP_SEITE = {
  schulter: [[54, 102], [84, 96], [88, 130], [58, 128]],
  oberarm: [[58, 134], [88, 136], [80, 194], [54, 190]],
  unterarm: [[54, 198], [80, 202], [70, 264], [46, 258]],
  hand: [[45, 268], [70, 274], [66, 306], [40, 300]],
  oberschenkel: [[86, 258], [119, 258], [116, 352], [88, 352]],
  knie: [[88, 356], [116, 356], [116, 388], [90, 388]],
  unterschenkel: [[90, 392], [116, 392], [112, 482], [94, 482]],
  fuss: [[92, 486], [116, 486], [118, 510], [82, 510]]
};
const GP_NAMEN = { kopf: 'Kopf', hals: 'Hals', brust: 'Brust', bauch: 'Bauch', becken: 'Becken', schulter: 'Schulter', oberarm: 'Oberarm', unterarm: 'Unterarm', hand: 'Hand', oberschenkel: 'Oberschenkel', knie: 'Knie', unterschenkel: 'Unterschenkel', fuss: 'Fuß' };
const GP_STUFE = ['Unauffällig', 'Beobachten', 'Beschwerden'];
const GP_ZEICHEN = ['✓', '!', '▲'];

// Abgerundetes Vieleck als SVG-Pfad
function gpRund(pts, r) {
  const n = pts.length; let d = '';
  for (let i = 0; i < n; i++) {
    const p0 = pts[(i - 1 + n) % n], p1 = pts[i], p2 = pts[(i + 1) % n];
    const v1 = [p0[0] - p1[0], p0[1] - p1[1]], v2 = [p2[0] - p1[0], p2[1] - p1[1]];
    const l1 = Math.hypot(v1[0], v1[1]), l2 = Math.hypot(v2[0], v2[1]);
    const k1 = Math.min(r, l1 / 2) / l1, k2 = Math.min(r, l2 / 2) / l2;
    const a = [p1[0] + v1[0] * k1, p1[1] + v1[1] * k1], b = [p1[0] + v2[0] * k2, p1[1] + v2[1] * k2];
    d += (i ? 'L' : 'M') + a[0].toFixed(1) + ' ' + a[1].toFixed(1) + 'Q' + p1[0] + ' ' + p1[1] + ' ' + b[0].toFixed(1) + ' ' + b[1].toFixed(1);
  }
  return d + 'Z';
}
// id -> { name, pfad, teil }  (Ansicht von vorn: linke Bildhälfte = rechte Körperseite)
const GP_REGIONEN = {};
Object.keys(GP_MITTE).forEach(function (k) {
  GP_REGIONEN[k] = { name: GP_NAMEN[k], teil: k, pfad: GP_MITTE[k] === 'ellipse' ? 'M94 42a26 32 0 1 0 52 0a26 32 0 1 0 -52 0Z' : gpRund(GP_MITTE[k], 8) };
});
Object.keys(GP_SEITE).forEach(function (k) {
  GP_REGIONEN[k + '-r'] = { name: GP_NAMEN[k] + ' rechts', teil: k, pfad: gpRund(GP_SEITE[k], 9) };
  GP_REGIONEN[k + '-l'] = { name: GP_NAMEN[k] + ' links', teil: k, pfad: gpRund(GP_SEITE[k].map(function (p) { return [240 - p[0], p[1]]; }), 9) };
});

// Messwerte je Körperteil; stufe: [Grenze Beschwerden, Grenze Beobachten], unter = kleiner ist schlechter
const GP_MESS = {
  kopf: [{ e: 'sleep_duration', n: 'Schlaf letzte Nacht', unter: [5, 6] }, { e: 'deep_sleep_duration', n: 'Tiefschlaf' }, { e: 'rem_sleep_duration', n: 'REM-Schlaf' }],
  brust: [{ e: 'heart_rate', n: 'Puls' }, { e: 'resting_heart_rate', n: 'Ruhepuls', ueber: [100, 90] }, { e: 'oxygen_saturation', n: 'SpO₂', unter: [92, 95] }, { e: 'respiratory_rate', n: 'Atemfrequenz' }, { e: 'heart_rate_variability', n: 'HRV' }],
  bauch: [{ k: 'gewicht', n: 'Gewicht' }, { k: 'bmi', n: 'BMI', ueber: [30, 25] }, { k: 'koerperfett', alt: 'body_fat', n: 'Körperfett' },
    { k: 'wasser', n: 'Körperwasser' }, { k: 'muskel', n: 'Muskelmasse' }, { k: 'viszeral', n: 'Viszeralfett', ueber: [15, 10] }],
  oberschenkel: [{ e: 'daily_steps', n: 'Schritte heute' }, { e: 'daily_distance', n: 'Strecke heute' }],
  unterschenkel: [{ e: 'daily_steps', n: 'Schritte heute' }, { e: 'daily_floors', n: 'Stockwerke' }],
  knie: [{ e: 'daily_floors', n: 'Stockwerke heute' }],
  fuss: [{ e: 'daily_steps', n: 'Schritte heute' }, { e: 'daily_distance', n: 'Strecke heute' }]
};
function gpTag(iso) { return new Date(iso + 'T12:00:00').toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }); }
function gpStufeVon(p) { return p >= 4 ? 2 : p >= 1 ? 1 : 0; }

function gpZahl(n, st) { return Number(n).toLocaleString('de-DE', { maximumFractionDigits: st == null ? 1 : st }); }
function gpUhr(iso) { const d = new Date(iso); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); }
function gpSchritt(roh) { const p = Math.pow(10, Math.floor(Math.log10(roh || 1))), f = roh / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }

// Werte der Körperwaage. Ohne Eintrag in der Kartenkonfiguration gelten die Entitäten der Person;
// fehlen sie, gilt beim Körperfett der Handy-Wert (Health Connect).
const GP_WAAGE = ['koerperfett', 'wasser', 'muskel', 'knochen', 'viszeral', 'grundumsatz', 'waage_zeit'];
const GP_FORM_LABEL = { title: 'Überschrift', person: 'Person (leer = angemeldete)', handy: 'Anfang der Handy-Sensoren (leer = automatisch), z. B. sensor.mein_handy_', beschwerden: 'Helfer für Schmerzwerte (input_text)', gewicht: 'Gewicht', groesse: 'Körpergröße', bmi: 'BMI',
  koerperfett: 'Körperfett (Waage)', wasser: 'Körperwasser (Waage)', muskel: 'Muskelmasse (Waage)', knochen: 'Knochenmasse (Waage)', viszeral: 'Viszeralfett (Waage)', grundumsatz: 'Grundumsatz (Waage)', waage_zeit: 'Letzte Wiegung (Waage)', tap_action: 'Aktion beim Tippen (leer = Region anzeigen)', hold_action: 'Aktion beim Gedrückthalten' };

// Auswahl (Region, Tag) und Tagebuch je Person: Körperkarte, Region und Tagebuch sind eigene Karten und gehören zusammen
const gpWahl = {}, gpKoerper = new Set();
function gpWahlVon(p) {
  const k = p.id || p.name || '';
  return gpWahl[k] || (gpWahl[k] = { sel: 'brust', tag: null, alle: false, tb: null, tbStand: '', tbLaedt: false });
}

class GesundheitKoerperCard extends HTMLElement {
  static getConfigForm() {
    const schema = [
      { name: 'title', selector: { text: {} } },
      { name: 'quellen', type: 'expandable', flatten: true, title: 'Quellen', icon: 'mdi:database', schema: [
        { name: 'person', selector: { text: {} } },
        { name: 'handy', selector: { text: {} } },
        { name: 'beschwerden', selector: { entity: { domain: 'input_text' } } },
        { name: 'gewicht', selector: { entity: { domain: 'sensor' } } },
        { name: 'groesse', selector: { entity: {} } },
        { name: 'bmi', selector: { entity: { domain: 'sensor' } } }
      ].concat(GP_WAAGE.map(function (k) { return { name: k, selector: { entity: { domain: 'sensor' } } }; })) }
    ];
    Object.keys(GP_REGIONEN).forEach(function (id) {
      schema.push({ name: id, type: 'expandable', title: 'Region: ' + GP_REGIONEN[id].name, icon: 'mdi:human',
        schema: [{ name: 'tap_action', selector: { ui_action: {} } }, { name: 'hold_action', selector: { ui_action: {} } }] });
    });
    return { schema: schema, computeLabel: function (s) { return GP_FORM_LABEL[s.name]; } };
  }
  static getStubConfig() { return { title: 'Gesundheit' }; }
  setConfig(config) {
    this._config = config || {};
    this._sig = '';
    this._html = '';
    // Fällig-Karte als einzige Instanz; wird nach jedem Neuzeichnen wieder eingehängt
    if (!this.constructor.TEIL) this._faellig = this._faellig || document.createElement('gesundheit-faellig-card');
    if (this._hass) this.hass = this._hass;
  }
  set hass(hass) {
    this._hass = hass;
    this._p = gpPerson(hass, this, this._config.person);
    this._w = gpWahlVon(this._p);
    if (this._faellig) {
      if (this._faelligFuer !== this._p.name) {
        this._faelligFuer = this._p.name;
        this._faellig.setConfig({ type: 'custom:gesundheit-faellig-card', person: this._p.name });
      }
      this._faellig.hass = hass;
    }
    this._tbLaden();
    this._render();
  }
  getCardSize() { return this.constructor.TEIL ? 6 : 20; }
  getGridOptions() { return this.constructor.TEIL ? { columns: 12, min_columns: 6 } : { columns: 'full' }; }
  connectedCallback() { gpKoerper.add(this); if (this._hass) this._render(); }
  disconnectedCallback() { gpKoerper.delete(this); }
  // Auswahl geändert: alle Karten derselben Person zeichnen
  _alleNeu() { const w = this._w; gpKoerper.forEach(function (k) { if (k._w === w) { k._sig = ''; k._render(); } }); }

  quellenNeu() { if (this._hass) this.hass = this._hass; }
  _quelle(k) { return this._config[k] || this._p.entitaeten[k] || ''; }
  _handy(e) { return gpHandy(this._hass, this._p, this._config.handy)[e] || ''; }
  _id(m) {
    if (m.id) return m.id;
    if (!m.k) return this._handy(m.e);
    const q = this._quelle(m.k);
    return !this._hass.states[q] && m.alt ? this._handy(m.alt) : q;
  }
  _zahl(id) {
    const s = this._hass.states[id];
    const n = s ? parseFloat(s.state) : NaN;
    return isNaN(n) ? null : n;
  }
  _text(id) {
    const s = this._hass.states[id];
    if (!s || s.state === 'unknown' || s.state === 'unavailable') return '–';
    const t = this._hass.formatEntityState ? this._hass.formatEntityState(s) : s.state + ' ' + (s.attributes.unit_of_measurement || '');
    return t.replace(/\s(steps|floors)$/, '');
  }
  _tbAktiv() { return !!(this._hass && this._hass.states[this._p.entitaeten.schmerz]); }
  _tbAttr() { const s = this._hass.states[this._p.entitaeten.schmerz]; return (s && s.attributes) || {}; }
  _tbEintrag(tag) { return (this._tb || []).find(function (e) { return e.datum === tag; }) || null; }
  async _tbLaden() {
    const s = this._hass.states[this._p.entitaeten.schmerz];
    if (!s || this._tbLaedt) return;
    const stand = s.last_updated + '|' + (s.attributes.geaendert || '');
    if (stand === this._tbStand) return;
    this._tbLaedt = true;
    try {
      const r = await gpDienst(this._hass, 'schmerz_eintraege', { person: this._p.id });
      this._tb = (r.response && r.response.eintraege) || [];
      this._tbStand = stand; this._tbLaedt = false; this._alleNeu();
    } catch (e) { this._tbStand = stand; }
    finally { this._tbLaedt = false; }
  }
  _schmerz() {
    if (this._tbAktiv()) {
      if (this._tag) { const e = this._tbEintrag(this._tag); return Object.assign({}, e ? e.werte : {}); }
      return Object.assign({}, this._tbAttr().werte || {});
    }
    const s = this._hass.states[this._quelle('beschwerden')];
    const out = {};
    if (s && s.state && s.state !== 'unknown') s.state.split(',').forEach(function (p) {
      const t = p.split(':'); const n = parseInt(t[1], 10);
      if (t[0] && !isNaN(n)) out[t[0].trim()] = n;
    });
    return out;
  }
  // Stufe aus Messwerten (nur wo Grenzen hinterlegt sind)
  _auto(id) {
    const self = this;
    let st = 0;
    const gruende = [];
    (GP_MESS[GP_REGIONEN[id].teil] || []).forEach(function (m) {
      const v = self._zahl(self._id(m));
      if (v === null) return;
      let s = 0;
      if (m.unter) s = v < m.unter[0] ? 2 : v < m.unter[1] ? 1 : 0;
      if (m.ueber) s = v >= m.ueber[0] ? 2 : v >= m.ueber[1] ? 1 : 0;
      if (s) gruende.push(m.n + ' ' + self._text(self._id(m)));
      st = Math.max(st, s);
    });
    return { stufe: st, gruende: gruende };
  }
  _stufe(id, schmerz) {
    const p = schmerz[id] || 0;
    return Math.max(p >= 4 ? 2 : p >= 1 ? 1 : 0, this._auto(id).stufe);
  }

  _kpi(lab, val, einheit, d, meter) {
    return '<div class="kpi"><div class="lab">' + gpEsc(lab) + '</div><div class="val">' + gpEsc(val) + (einheit ? '<small>' + gpEsc(einheit) + '</small>' : '') + '</div>'
      + (d ? '<div class="d">' + gpEsc(d) + '</div>' : '')
      + (meter != null ? '<div class="meter" role="img" aria-label="' + Math.round(meter * 100) + ' %"><i style="width:' + Math.min(100, meter * 100).toFixed(0) + '%"></i></div>' : '') + '</div>';
  }
  _wertTeil(id) {
    // "69,8 kg" -> ["69,8", "kg"]
    const t = this._text(id); const i = t.lastIndexOf(' ');
    return i > 0 && /\d/.test(t.slice(0, i)) ? [t.slice(0, i), t.slice(i + 1)] : [t, ''];
  }

  _render() {
    if (!this._hass || !this._config || !this._w) return;
    // Nicht in eine angefangene Notiz hinein neu zeichnen
    const aktiv = this.shadowRoot && this.shadowRoot.activeElement;
    if (aktiv && aktiv.tagName === 'TEXTAREA' && aktiv.value !== aktiv.defaultValue) { this._sig = ''; return; }
    const hass = this._hass, self = this, teil = this.constructor.TEIL;
    const schmerz = this._schmerz();
    const sig = JSON.stringify([this._config, this._sel, schmerz, this._tag, this._alle, this._tb, this._tbAttr(),
      ['gewicht', 'gewicht_7_tage', 'groesse', 'bmi', 'bmi_kategorie'].concat(GP_WAAGE, 'blut_schnitt', GP_BLUT.reduce(function (l, b) { return l.concat('blut_' + b[0], 'blut_' + b[0] + '_zeit'); }, [])).map(function (k) { return self._text(self._quelle(k)); }),
      ['heart_rate', 'resting_heart_rate', 'oxygen_saturation', 'sleep_duration', 'daily_steps', 'total_calories_burned', 'systolic_blood_pressure', 'diastolic_blood_pressure', 'deep_sleep_duration', 'rem_sleep_duration', 'respiratory_rate', 'heart_rate_variability', 'body_fat', 'daily_distance', 'daily_floors'].map(function (e) { return self._text(self._handy(e)); })]);
    if (sig === this._sig) return;
    this._sig = sig;
    if (!this.shadowRoot) { this.attachShadow({ mode: 'open' }); this._events(); }

    // Körperkarte
    let koerper = '';
    Object.keys(GP_REGIONEN).forEach(function (id) {
      if (id === self._sel) return;
      koerper += self._region(id, schmerz);
    });
    koerper += this._region(this._sel, schmerz); // ausgewählte zuletzt, damit der Rahmen oben liegt

    // Körperdaten
    const g = this._wertTeil(this._quelle('gewicht'));
    const aend = this._zahl(this._quelle('gewicht_7_tage'));
    const gr = this._zahl(this._quelle('groesse'));
    const bmi = this._zahl(this._quelle('bmi'));
    const katS = hass.states[this._quelle('bmi_kategorie')];
    const kat = { underweight: 'Untergewicht', normal: 'Normalgewicht', overweight: 'Übergewicht', obese_1: 'Adipositas I', obese_2: 'Adipositas II', obese_3: 'Adipositas III' }[katS ? katS.state : ''] || '';
    let koerperdaten = this._kpi('Gewicht', g[0], g[1], aend === null ? '' : (aend > 0 ? '▲ ' : aend < 0 ? '▼ ' : '') + gpZahl(Math.abs(aend)) + ' kg in 7 Tagen')
      + this._kpi('Größe', gr === null ? '–' : gpZahl(gr, 0), 'cm')
      + this._kpi('Aktueller BMI', bmi === null ? '–' : gpZahl(bmi), 'kg/m²', kat);
    const wz = hass.states[this._quelle('waage_zeit')];
    if (wz && wz.state && wz.state !== 'unknown' && wz.state !== 'unavailable') {
      const wann = 'Waage ' + new Date(wz.state).toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' });
      const wk = function (lab, k, d) { const w = self._wertTeil(self._quelle(k)); return self._kpi(lab, w[0], w[1], d); };
      koerperdaten += wk('Körperfett', 'koerperfett', wann) + wk('Muskelmasse', 'muskel') + wk('Körperwasser', 'wasser')
        + wk('Knochenmasse', 'knochen') + wk('Viszeralfett', 'viszeral', 'Normal bis 9') + wk('Grundumsatz', 'grundumsatz');
    }
    GP_BLUT.forEach(function (b) {
      if (self._zahl(self._quelle('blut_' + b[0])) === null) return;
      const w = self._wertTeil(self._quelle('blut_' + b[0])), zs = hass.states[self._quelle('blut_' + b[0] + '_zeit')], t = zs ? new Date(zs.state) : null;
      const schnitt = b[0] === 'blood_glucose' ? self._zahl(self._quelle('blut_schnitt')) : null;
      const wann = t && !isNaN(t) ? t.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '';
      const einheit = (hass.states[self._quelle('blut_' + b[0])] || { attributes: {} }).attributes.unit_of_measurement;
      const zweit = b[0] === 'blood_glucose' ? gpZuckerZweit(self._zahl(self._quelle('blut_' + b[0])), einheit) : '';
      koerperdaten += self._kpi(b[1], w[0], w[1], [zweit, wann, schnitt === null ? '' : 'Ø 7 Tage ' + gpZahl(schnitt, einheit === 'mmol/L' ? 1 : 0)].filter(Boolean).join(' · '));
    });

    // Ausgewählte Region
    const reg = GP_REGIONEN[this._sel], st = this._stufe(this._sel, schmerz), au = this._auto(this._sel);
    const p = schmerz[this._sel] || 0;
    const helfer = hass.states[this._quelle('beschwerden')];
    const werte = '<div><b>' + p + ' / 10</b><span>Schmerz (selbst eingetragen)</span></div>'
      + (GP_MESS[reg.teil] || []).map(function (m) { return '<div><b>' + gpEsc(self._text(self._id(m))) + '</b><span>' + gpEsc(m.n) + '</span></div>'; }).join('');
    const notiz = au.gruende.length ? 'Auffällig: ' + au.gruende.join(', ') + '.' : (p ? 'Schmerz ' + p + '/10 eingetragen.' : 'Keine Auffälligkeiten.');
    const regler = (helfer || this._tbAktiv())
      ? '<label class="regler">Schmerz eintragen <input type="range" min="0" max="10" step="1" value="' + p + '" data-schmerz="' + this._sel + '" aria-label="Schmerz ' + gpEsc(reg.name) + ' 0 bis 10"><output>' + p + '</output></label>'
      : '<p class="note">Zum Eintragen das Schmerz-Tagebuch einschalten: Einstellungen → Geräte & Dienste → Gesundheit+ → Person → Konfigurieren.</p>';

    // Schmerz-Tagebuch: Status, Notiz, Region-Verlauf, Tagesliste
    let tbStatus = '', tbBox = '';
    if (this._tbAktiv()) {
      const at = this._tbAttr();
      const heute = new Date(); const heuteIso = heute.getFullYear() + '-' + String(heute.getMonth() + 1).padStart(2, '0') + '-' + String(heute.getDate()).padStart(2, '0');
      let notizText = '';
      if (this._tag) {
        const e = this._tbEintrag(this._tag); notizText = e ? e.notiz : '';
        tbStatus = '<div class="tbstat alt">📅 Ansicht vom <b>' + gpTag(this._tag) + '</b> – Änderungen gelten für diesen Tag.'
          + '<div class="tbkn"><button data-tb="heute">Zurück zu heute</button></div></div>';
      } else if (at.heute_eingetragen) {
        notizText = at.notiz || '';
        tbStatus = '<div class="tbstat ok">✓ Heute eingetragen' + (at.geaendert ? ' um ' + gpUhr(at.geaendert) : '') + '. Du kannst jederzeit nachbessern.</div>';
      } else {
        tbStatus = '<div class="tbstat warn">Heute noch nicht eingetragen' + (at.datum ? ' – angezeigt wird dein Stand vom <b>' + gpTag(at.datum) + '</b>' : '')
          + '<div class="tbkn">' + (at.datum ? '<button data-tb="wie">Wie zuletzt übernehmen</button>' : '') + '<button data-tb="frei">Heute schmerzfrei</button></div></div>';
      }
      tbStatus += '<label class="tbnotiz">Notiz ' + (this._tag ? 'zu diesem Tag' : 'für heute') + '<textarea rows="2" data-notiz="1" placeholder="z. B. nach dem Laufen schlimmer, Tablette genommen …">' + gpEsc(notizText) + '</textarea></label>';

      // Verlauf der ausgewählten Region (30 Tage)
      const tage = []; for (let i = 29; i >= 0; i--) { const d = new Date(heute); d.setDate(d.getDate() - i); tage.push(d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0')); }
      const sel = this._sel;
      const balken = tage.map(function (t, i) {
        const e = self._tbEintrag(t); const x = i * 10 + 1;
        if (!e) return '<rect x="' + x + '" y="52" width="8" height="2" rx="1" class="leer"><title>' + gpTag(t) + ': kein Eintrag</title></rect>';
        const v = e.werte[sel] || 0; const h = Math.max(2, v * 5);
        return '<rect x="' + x + '" y="' + (54 - h) + '" width="8" height="' + h + '" rx="2" class="b l' + gpStufeVon(v) + (t === self._tag ? ' an' : '') + '" data-tag="' + t + '"><title>' + gpTag(t) + ': ' + v + '/10</title></rect>';
      }).join('');
      const kurz = teil ? 7 : 14;
      const liste = (this._tb || []).slice(0, this._alle ? 100000 : kurz).map(function (e) {
        const chips = Object.keys(e.werte).sort(function (a, b) { return e.werte[b] - e.werte[a]; }).map(function (k) {
          return '<span class="chip l' + gpStufeVon(e.werte[k]) + '">' + gpEsc((GP_REGIONEN[k] || { name: k }).name) + ' <b>' + e.werte[k] + '</b></span>';
        }).join('') || '<span class="chip l0">schmerzfrei</span>';
        return '<button class="tbtag' + (e.datum === self._tag ? ' an' : '') + '" data-tag="' + e.datum + '"><span class="tbd">' + gpTag(e.datum) + (e.datum === heuteIso ? ' · heute' : '') + '</span>'
          + '<span class="tbc">' + chips + '</span>' + (e.notiz ? '<span class="tbn">' + gpEsc(e.notiz) + '</span>' : '') + '</button>';
      }).join('');
      const mehr = (this._tb || []).length > kurz ? '<button class="tbmehr" data-tb="alle">' + (this._alle ? 'Weniger anzeigen' : 'Alle ' + this._tb.length + ' Tage anzeigen') + '</button>' : '';
      tbBox = '<ha-card class="box"><h2>SCHMERZ-TAGEBUCH</h2>'
        + '<div class="tbreg">' + gpEsc(GP_REGIONEN[sel].name) + ' · letzte 30 Tage</div>'
        + '<svg class="tbchart" viewBox="0 0 300 56" preserveAspectRatio="none" role="img" aria-label="Schmerzverlauf ' + gpEsc(GP_REGIONEN[sel].name) + '">' + balken + '</svg>'
        + '<div class="tbachse"><span>' + gpTag(tage[0]) + '</span><span>heute</span></div>'
        + '<div class="tbliste">' + (liste || '<p class="note">Noch keine Einträge. Tippe auf der Körperkarte eine Körperstelle an und stelle die Stärke ein.</p>') + '</div>' + mehr
        + '<p class="note" style="margin-top:8px">Tippe einen Tag an, um ihn auf der Körperkarte zu sehen oder nachträglich zu ändern.</p></ha-card>';
    }

    // Vitalwerte
    const vt = function (lab, e, d, meter) { const w = self._wertTeil(self._handy(e)); return self._kpi(lab, w[0], w[1], d, meter); };
    const sys = this._zahl(this._handy('systolic_blood_pressure')), dia = this._zahl(this._handy('diastolic_blood_pressure'));
    const schritte = this._zahl(this._handy('daily_steps'));
    const vital = vt('Ruhepuls', 'resting_heart_rate') + vt('Puls', 'heart_rate')
      + this._kpi('Blutdruck', sys === null ? '–' : gpZahl(sys, 0) + '/' + gpZahl(dia, 0), sys === null ? '' : 'mmHg')
      + vt('Sauerstoff (SpO₂)', 'oxygen_saturation') + vt('Schlaf', 'sleep_duration')
      + vt('Schritte', 'daily_steps', 'Ziel 10.000', schritte === null ? null : schritte / 10000) + vt('Kalorien', 'total_calories_burned');

    const kasten = function (name, inhalt, extra) { return '<ha-card class="box"' + (extra || '') + '><h2>' + name + '</h2>' + inhalt + '</ha-card>'; };
    const teile = {
      karte: kasten('KÖRPERKARTE', '<div class="bodywrap">'
        + (this._tag ? '<div class="tbbanner">📅 ' + gpTag(this._tag) + ' <button data-tb="heute">Heute</button></div>' : '')
        + '<svg class="body" viewBox="0 0 240 516" role="group" aria-label="Menschlicher Körper, Vorderansicht">' + koerper + '</svg>'
        + '<div class="legend"><span><b style="color:var(--ok)">✓</b> Unauffällig</span><span><b style="color:var(--warn)">!</b> Beobachten</span><span><b style="color:var(--bad)">▲</b> Beschwerden</span></div>'
        + '<div class="hint">Ansicht von vorn · „rechts“ = rechte Körperseite</div></div>'),
      daten: kasten('KÖRPERDATEN', '<div class="kpis">' + koerperdaten + '</div>'),
      region: kasten('AUSGEWÄHLTE REGION', '<div class="rhead"><h3>' + gpEsc(reg.name) + '</h3><span class="badge l' + st + '"><span>' + GP_ZEICHEN[st] + '</span>' + GP_STUFE[st] + '</span></div>'
        + '<div class="vals">' + werte + '</div>' + regler + tbStatus + '<p class="note">' + gpEsc(notiz) + '</p>', ' aria-live="polite"'),
      tagebuch: tbBox,
      vital: kasten(teil ? 'VITALWERTE' : 'WEITERE VITALWERTE', '<div class="kpis">' + vital + '</div>')
    };
    const titel = this._config.title ? '<h1>' + gpEsc(this._config.title) + '</h1>' : '';
    if (teil) {
      const html = teile[teil] || kasten('SCHMERZ-TAGEBUCH', '<p class="note">Das Schmerz-Tagebuch ist ausgeschaltet.</p>');
      gpZeigen(this, !!teile[teil]);
      if (titel + html !== this._html) { this._html = titel + html; this.shadowRoot.innerHTML = '<style>' + GP_DASH_CSS + GP_TEIL_CSS + '</style>' + titel + html; }
      return;
    }
    this.shadowRoot.innerHTML = '<style>' + GP_DASH_CSS + '</style>' + titel + '<div class="grid">' + teile.karte
      + '<div class="right">' + teile.daten + '<div class="med"></div>' + teile.region + teile.tagebuch + teile.vital + '</div></div>';
    this.shadowRoot.querySelector('.med').replaceWith(this._faellig);
  }

  _region(id, schmerz) {
    const r = GP_REGIONEN[id], l = this._stufe(id, schmerz);
    return '<path class="reg l' + l + (id === this._sel ? ' sel' : '') + '" data-region="' + id + '" d="' + r.pfad + '" tabindex="0" role="button" aria-label="' + r.name + ': ' + GP_STUFE[l] + '"><title>' + r.name + ' · ' + GP_STUFE[l] + '</title></path>';
  }

  _heuteIso() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
  _aktion(id, art) {
    const c = this._config[id] || {};
    const a = c[art + '_action'];
    if (art === 'tap' && (!a || a.action === 'none')) { this._sel = id; this._alleNeu(); return; }
    if (!a || a.action === 'none') return;
    this._sel = id; this._alleNeu();
    this.dispatchEvent(new CustomEvent('hass-action', { bubbles: true, composed: true,
      detail: { config: { tap_action: c.tap_action, hold_action: c.hold_action }, action: art } }));
  }
  async _tbSpeichern(werte, notiz) {
    const daten = { werte: werte };
    if (notiz !== undefined) daten.notiz = notiz;
    if (this._tag) daten.datum = this._tag;
    try {
      daten.person = this._p.id;
      await this._hass.callService('gesundheit_plus', 'schmerz_eintragen', daten);
      this._tbStand = ''; // Liste neu laden
      // Altes Feld weiter mitschreiben (falls andere Stellen es lesen) – nur für heute
      const helfer = this._hass.states[this._quelle('beschwerden')];
      if (helfer && !this._tag) {
        const text = Object.keys(werte).map(function (k) { return k + ':' + werte[k]; }).join(',');
        if (text.length <= 255) this._hass.callService('input_text', 'set_value', { entity_id: this._quelle('beschwerden'), value: text });
      }
    } catch (e) { GesundheitFaelligCard.prototype._melden.call(this, 'Fehler: ' + ((e && e.message) || e)); this._sig = ''; this._render(); }
  }
  async _schmerzSetzen(id, wert) {
    if (this._tbAktiv()) {
      const w = this._schmerz();
      if (wert > 0) w[id] = wert; else delete w[id];
      return this._tbSpeichern(w);
    }
    const m = this._schmerz();
    if (wert > 0) m[id] = wert; else delete m[id];
    const text = Object.keys(m).map(function (k) { return k + ':' + m[k]; }).join(',');
    if (text.length > 255) { GesundheitFaelligCard.prototype._melden.call(this, 'Zu viele Einträge für den Helfer (max. 255 Zeichen)'); return; }
    try {
      await this._hass.callService('input_text', 'set_value', { entity_id: this._quelle('beschwerden'), value: text });
    } catch (e) { GesundheitFaelligCard.prototype._melden.call(this, 'Fehler: ' + ((e && e.message) || e)); }
  }
  async _dienst(domain, service, data, ok) {
    try { await this._hass.callService(domain, service, data); GesundheitFaelligCard.prototype._melden.call(this, ok); }
    catch (e) { GesundheitFaelligCard.prototype._melden.call(this, 'Fehler: ' + ((e && e.message) || e)); this._sig = ''; this._render(); }
  }
  _events() {
    const self = this, root = this.shadowRoot;
    let timer = null, gehalten = false;
    const region = function (ev) { const el = ev.composedPath().find(function (n) { return n.dataset && n.dataset.region; }); return el ? el.dataset.region : null; };
    root.addEventListener('pointerdown', function (ev) {
      const id = region(ev); if (!id) return;
      gehalten = false;
      timer = setTimeout(function () { gehalten = true; self._aktion(id, 'hold'); }, 500);
    });
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (t) { root.addEventListener(t, function () { clearTimeout(timer); }, true); });
    root.addEventListener('click', function (ev) {
      const id = region(ev);
      if (id) { if (!gehalten) self._aktion(id, 'tap'); return; }
      const tagEl = ev.composedPath().find(function (n) { return n.dataset && n.dataset.tag; });
      if (tagEl) { self._tag = tagEl.dataset.tag === self._heuteIso() ? null : tagEl.dataset.tag; self._alleNeu(); return; }
      const b = ev.target.closest('button'); if (!b || b.disabled) return;
      if (b.dataset.tb === 'heute') { self._tag = null; self._alleNeu(); }
      if (b.dataset.tb === 'alle') { self._alle = !self._alle; self._alleNeu(); }
      if (b.dataset.tb === 'wie') self._tbSpeichern(Object.assign({}, self._tbAttr().werte || {}));
      if (b.dataset.tb === 'frei') self._tbSpeichern({});
    });
    root.addEventListener('keydown', function (ev) {
      const id = region(ev); if (!id || (ev.key !== 'Enter' && ev.key !== ' ')) return;
      ev.preventDefault(); self._aktion(id, 'tap');
    });
    root.addEventListener('input', function (ev) {
      if (ev.target.dataset && ev.target.dataset.schmerz) ev.target.nextElementSibling.textContent = ev.target.value;
    });
    root.addEventListener('change', function (ev) {
      const t = ev.target;
      if (t.dataset.schmerz) self._schmerzSetzen(t.dataset.schmerz, parseInt(t.value, 10));
      if (t.dataset.notiz) self._tbSpeichern(self._schmerz(), t.value);
    });
  }
}
Object.keys({ sel: 1, tag: 1, alle: 1, tb: 1, tbStand: 1, tbLaedt: 1 }).forEach(function (n) {
  Object.defineProperty(GesundheitKoerperCard.prototype, '_' + n, { get: function () { return this._w[n]; }, set: function (v) { this._w[n] = v; } });
});
gpDefinieren('gesundheit-koerper-card', GesundheitKoerperCard);
// Dieselben Bereiche einzeln, zum freien Anordnen
[['koerperkarte', 'karte'], ['koerperdaten', 'daten'], ['region', 'region'], ['tagebuch', 'tagebuch'], ['vitalwerte', 'vital']].forEach(function (t) {
  const klasse = class extends GesundheitKoerperCard {
    static getConfigForm() {
      const f = GesundheitKoerperCard.getConfigForm();
      if (t[1] !== 'karte') f.schema = f.schema.filter(function (x) { return !GP_REGIONEN[x.name]; });
      return f;
    }
    static getStubConfig() { return {}; }
    set preview(v) { this._edit = !!v; if (this._hass) this._render(); }
  };
  klasse.TEIL = t[1];
  klasse.prototype.connectedWhileHidden = true;
  gpDefinieren('gesundheit-' + t[0] + '-card', klasse);
});
// Schmale Spalten: kleinere Kacheln, die Körperkarte füllt am Handy nicht den ganzen Bildschirm
const GP_TEIL_CSS = 'ha-card.box{height:100%;box-sizing:border-box}.kpis{grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px}.kpi{padding:9px 10px}.kpi .val{font-size:20px;white-space:nowrap}.kpi .lab{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}'
  + 'svg.body{max-height:440px}.vals{grid-template-columns:repeat(auto-fill,minmax(112px,1fr));gap:8px}';

const GP_DASH_CSS = ''
  + ':host{display:block;container-type:inline-size;--ok:var(--success-color,#43a047);--warn:var(--warning-color,#ffa600);--bad:var(--error-color,#db4437);'
  + '--t1:var(--primary-text-color);--t2:var(--secondary-text-color);--line:var(--divider-color);--s1:var(--primary-color);'
  + '--flaeche:var(--card-background-color,var(--ha-card-background,#fff));'
  + '--body:color-mix(in srgb,var(--primary-text-color) 13%,var(--flaeche));--body-hover:color-mix(in srgb,var(--primary-text-color) 22%,var(--flaeche))}'
  + 'h1{font-size:20px;font-weight:600;margin:0 0 12px;color:var(--t1)}'
  + '.grid{display:grid;grid-template-columns:minmax(260px,380px) minmax(0,1fr);gap:16px;align-items:start}'
  + '@container (max-width:760px){.grid{grid-template-columns:minmax(0,1fr)}}'
  + '.box{padding:16px}.right{display:grid;gap:16px;min-width:0}'
  + 'h2{font-size:13px;font-weight:600;color:var(--t2);margin:0 0 12px;letter-spacing:.02em}'
  + '.bodywrap{display:flex;flex-direction:column;align-items:center}'
  + 'svg.body{width:100%;max-width:300px;height:auto;display:block}'
  + '.reg{fill:var(--body);stroke:var(--flaeche);stroke-width:2;stroke-linejoin:round;cursor:pointer;transition:fill .12s;-webkit-tap-highlight-color:transparent}'
  + '.reg:hover{fill:var(--body-hover)}'
  + '.reg.l1{fill:color-mix(in srgb,var(--warn) 45%,var(--body))}.reg.l2{fill:color-mix(in srgb,var(--bad) 55%,var(--body))}'
  + '.reg.l1:hover,.reg.l2:hover{filter:brightness(.93)}.reg:focus{outline:none}'
  + '.reg:focus-visible,.reg.sel{stroke:var(--t1);stroke-width:2.5}'
  + '.legend{display:flex;gap:14px;flex-wrap:wrap;justify-content:center;font-size:12px;color:var(--t2);margin-top:10px}'
  + '.legend span{display:inline-flex;gap:5px;align-items:center}'
  + '.hint{font-size:12px;color:var(--t2);opacity:.8;margin-top:6px;text-align:center}'
  + '.badge{display:inline-flex;align-items:center;gap:5px;font-size:12px;font-weight:600;padding:2px 9px;border-radius:99px;border:1px solid currentColor;white-space:nowrap}'
  + '.badge.l0{color:var(--ok)}.badge.l1{color:var(--warn)}.badge.l2{color:var(--bad)}'
  + '.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:10px}'
  + '.kpi{border:1px solid var(--line);border-radius:12px;padding:12px;min-width:0}'
  + '.kpi .lab{font-size:12px;color:var(--t2)}'
  + '.kpi .val{font-size:24px;font-weight:650;letter-spacing:-.01em;margin-top:2px;color:var(--t1)}'
  + '.kpi .val small{font-size:13px;font-weight:500;color:var(--t2);margin-left:3px}'
  + '.kpi .d{font-size:12px;color:var(--t2);margin-top:2px}'
  + '.meter{height:6px;border-radius:3px;background:var(--line);margin-top:8px;overflow:hidden}.meter i{display:block;height:100%;background:var(--s1);border-radius:3px}'
  + '.rhead{display:flex;justify-content:space-between;align-items:center;gap:10px;margin-bottom:10px}.rhead h3{margin:0;font-size:18px;color:var(--t1)}'
  + '.vals{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:10px;margin-bottom:10px}'
  + '.vals div{border:1px solid var(--line);border-radius:10px;padding:8px 10px}.vals b{display:block;font-size:16px;font-weight:600;color:var(--t1)}.vals span{font-size:12px;color:var(--t2)}'
  + '.note{color:var(--t2);font-size:14px;margin:0}'
  + '.regler{display:flex;align-items:center;gap:10px;font-size:13px;color:var(--t2);margin:0 0 10px}'
  + '.regler input{flex:1;accent-color:var(--s1);min-height:28px}.regler output{font-weight:600;color:var(--t1);min-width:2ch;text-align:right}'
  + '.tabs{display:flex;gap:6px;margin-bottom:10px;flex-wrap:wrap}'
  + '.tabs button{font:inherit;font-size:13px;border:1px solid var(--line);background:transparent;color:var(--t2);border-radius:99px;padding:6px 14px;cursor:pointer}'
  + '.tabs button[aria-pressed="true"]{background:var(--t1);color:var(--flaeche);border-color:var(--t1)}'
  + '.tbstat{font-size:13px;color:var(--t2);border:1px solid var(--line);border-radius:10px;padding:8px 10px;margin:0 0 10px}'
  + '.tbstat.ok{border-color:color-mix(in srgb,var(--ok) 55%,transparent)}.tbstat.warn{border-color:color-mix(in srgb,var(--warn) 60%,transparent)}.tbstat.alt{border-color:var(--s1)}'
  + '.tbkn{display:flex;gap:8px;flex-wrap:wrap;margin-top:8px}'
  + '.tbkn button,.tbbanner button,.tbmehr{font:inherit;font-size:13px;border:1px solid var(--s1);background:color-mix(in srgb,var(--s1) 14%,transparent);color:var(--t1);border-radius:99px;padding:6px 14px;cursor:pointer}'
  + '.tbnotiz{display:block;font-size:13px;color:var(--t2);margin:0 0 10px}'
  + '.tbnotiz textarea{display:block;width:100%;box-sizing:border-box;margin-top:4px;font:inherit;font-size:14px;color:var(--t1);background:transparent;border:1px solid var(--line);border-radius:10px;padding:8px 10px;resize:vertical}'
  + '.tbbanner{display:flex;gap:10px;align-items:center;justify-content:center;font-size:13px;color:var(--t1);margin-bottom:8px}'
  + '.tbreg{font-size:13px;color:var(--t2);margin-bottom:6px}'
  + 'svg.tbchart{width:100%;height:70px;display:block}.tbchart .b{fill:var(--s1);cursor:pointer}.tbchart .b.l1{fill:var(--warn)}.tbchart .b.l2{fill:var(--bad)}.tbchart .b.an{stroke:var(--t1);stroke-width:1.5}.tbchart .leer{fill:var(--line)}'
  + '.tbachse{display:flex;justify-content:space-between;font-size:11px;color:var(--t2);margin:2px 0 12px}'
  + '.tbliste{display:grid;gap:6px}'
  + '.tbtag{display:grid;grid-template-columns:96px 1fr;gap:4px 10px;align-items:center;text-align:left;font:inherit;color:var(--t1);background:transparent;border:1px solid var(--line);border-radius:10px;padding:8px 10px;cursor:pointer}'
  + '.tbtag.an{border-color:var(--s1);background:color-mix(in srgb,var(--s1) 12%,transparent)}'
  + '.tbd{font-size:13px;font-weight:600}.tbc{display:flex;flex-wrap:wrap;gap:4px}.tbn{grid-column:2;font-size:12px;color:var(--t2)}'
  + '.chip{font-size:12px;border-radius:99px;padding:2px 8px;border:1px solid currentColor;white-space:nowrap}.chip b{font-weight:700}'
  + '.chip.l0{color:var(--ok)}.chip.l1{color:var(--warn)}.chip.l2{color:var(--bad)}'
  + '.tbmehr{margin-top:8px}'

/* ------------------------------------------------------------------ Statistik-Karte */
// Langzeitstatistik im Stil der HA-Karte statistics-graph: Band Minimum bis Maximum, geglätteter Mittelwert,
// Legende zum Ein-/Ausblenden, optional farbige Zonen. Zähler (state_class total/total_increasing) als Tagesbalken.

// [von, bis, Name, Farbe]; null = offen
const GP_ZONEN = {
  bmi: [[null, 18.5, 'Untergewicht', '#4a90e2'], [18.5, 25, 'Normal', '#43a047'], [25, 30, 'Übergewicht', '#ffa600'], [30, null, 'Adipositas', '#db4437']],
  spo2: [[null, 90, 'Kritisch', '#db4437'], [90, 95, 'Niedrig', '#ffa600'], [95, null, 'Normal', '#43a047']],
  // Zielbereich für Menschen mit Diabetes nach internationalem Konsens (Zeit im Zielbereich), in mg/dL
  blutzucker: [[null, 70, 'Niedrig', '#db4437'], [70, 180, 'Zielbereich bei Diabetes', '#43a047'], [180, null, 'Hoch', '#ffa600']],
  ruhepuls: [[null, 50, 'Niedrig', '#4a90e2'], [50, 90, 'Normal', '#43a047'], [90, 100, 'Erhöht', '#ffa600'], [100, null, 'Hoch', '#db4437']]
};
const GP_ZONEN_NAMEN = { '': 'Keine', bmi: 'BMI (Untergewicht … Adipositas)', gewicht: 'Gewicht nach BMI-Zonen (braucht Körpergröße)', spo2: 'Sauerstoff (SpO₂)', ruhepuls: 'Ruhepuls', blutzucker: 'Blutzucker (Zielbereich bei Diabetes)' };

// Monotone kubische Kurve durch Punkte [[x, y], ...]; schießt nicht über die Werte hinaus (Fritsch-Carlson)
function gpKurve(p, anfang) {
  const n = p.length;
  if (!n) return '';
  let d = anfang + p[0][0].toFixed(1) + ' ' + p[0][1].toFixed(1);
  if (n === 1) return d;
  const s = [], m = [];
  for (let i = 0; i < n - 1; i++) s.push((p[i + 1][1] - p[i][1]) / (p[i + 1][0] - p[i][0]));
  m.push(s[0]);
  for (let i = 1; i < n - 1; i++) m.push(s[i - 1] * s[i] <= 0 ? 0 : (s[i - 1] + s[i]) / 2);
  m.push(s[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (s[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / s[i], b = m[i + 1] / s[i], h = a * a + b * b;
    if (h > 9) { const t = 3 / Math.sqrt(h); m[i] = t * a * s[i]; m[i + 1] = t * b * s[i]; }
  }
  for (let i = 0; i < n - 1; i++) {
    const dx = (p[i + 1][0] - p[i][0]) / 3;
    d += 'C' + (p[i][0] + dx).toFixed(1) + ' ' + (p[i][1] + m[i] * dx).toFixed(1) + ' ' + (p[i + 1][0] - dx).toFixed(1) + ' ' + (p[i + 1][1] - m[i + 1] * dx).toFixed(1)
      + ' ' + p[i + 1][0].toFixed(1) + ' ' + p[i + 1][1].toFixed(1);
  }
  return d;
}

function gpDatum(t, o) { return new Date(t).toLocaleDateString('de-DE', o); }
const GP_TAG_MS = 86400000;

// Datumsmarken auf runden Terminen: Tage (rückwärts ab dem letzten Tag) oder Monatsanfänge
function gpMarken(t0, t1, max) {
  const tage = Math.round((t1 - t0) / GP_TAG_MS), out = [];
  if (tage <= 100) {
    const k = [1, 2, 3, 5, 7, 14, 21, 28].find(function (s) { return tage / s + 1 <= max; }) || 28;
    for (let i = 0; i <= tage; i += k) { const d = new Date(t1); d.setDate(d.getDate() - i); if (d.getTime() >= t0 - 3600000) out.unshift([d.getTime(), gpDatum(d, { day: 'numeric', month: 'short' })]); }
    return out;
  }
  const monate = tage / 30.4, k = [1, 2, 3, 6, 12, 24].find(function (s) { return monate / s + 1 <= max; }) || 24;
  const d = new Date(t0); d.setHours(0, 0, 0, 0); d.setDate(1); d.setMonth(d.getMonth() + 1);
  while (d.getMonth() % Math.min(k, 12) !== 0) d.setMonth(d.getMonth() + 1);
  for (; d.getTime() <= t1; d.setMonth(d.getMonth() + k)) out.push([d.getTime(), gpDatum(d, tage > 330 || d.getFullYear() !== new Date().getFullYear() ? { month: 'short', year: '2-digit' } : { month: 'short' })]);
  return out;
}

// Viele Tage zu Wochen zusammenfassen, damit lange Zeiträume ruhig bleiben
function gpWochen(daten) {
  const m = new Map();
  daten.forEach(function (d) {
    const w = new Date(d.t); w.setHours(0, 0, 0, 0); w.setDate(w.getDate() - (w.getDay() + 6) % 7);
    if (!m.has(w.getTime())) m.set(w.getTime(), []);
    m.get(w.getTime()).push(d);
  });
  const mitte = function (l, k) { const v = l.map(function (d) { return d[k]; }).filter(function (x) { return x != null; }); return v.length ? v.reduce(function (a, b) { return a + b; }, 0) / v.length : null; };
  const rand = function (l, k, f) { const v = l.map(function (d) { return d[k]; }).filter(function (x) { return x != null; }); return v.length ? f.apply(null, v) : null; };
  return Array.from(m.entries()).map(function (e) {
    return { t: new Date(e[0]), woche: true, mean: mitte(e[1], 'mean'), change: mitte(e[1], 'change'), min: rand(e[1], 'min', Math.min), max: rand(e[1], 'max', Math.max) };
  });
}

class GesundheitStatistikCard extends HTMLElement {
  static getConfigForm() {
    const label = { entity: 'Entität', name: 'Name', title: 'Überschrift', days: 'Tage (0 = alles)', zonen: 'Farbige Zonen', groesse: 'Körpergröße (nur für Gewicht-Zonen)' };
    return {
      schema: [
        { name: 'entity', required: true, selector: { entity: { domain: ['sensor', 'number', 'input_number'] } } },
        { name: 'title', selector: { text: {} } },
        { name: 'name', selector: { text: {} } },
        { name: 'days', selector: { number: { min: 0, max: 3650, mode: 'box' } } },
        { name: 'zonen', selector: { select: { mode: 'dropdown', options: Object.keys(GP_ZONEN_NAMEN).map(function (k) { return { value: k, label: GP_ZONEN_NAMEN[k] }; }) } } },
        { name: 'groesse', selector: { entity: {} } }
      ],
      computeLabel: function (s) { return label[s.name]; }
    };
  }
  static getStubConfig(hass) {
    return { entity: Object.keys(hass.states).find(function (e) { return e.indexOf('sensor.') === 0 && hass.states[e].attributes.state_class === 'measurement'; }) || '' };
  }
  // Weitere Optionen: zeitraeume [30, 365, 0], luecke (Tage), punkte (true/false), eingebettet,
  // wert: 'max' (Balken mit dem Höchstwert je Tag, z. B. Schmerz), bis (fester oberer Achsenwert)
  setConfig(config) {
    if (!config || !config.entity) throw new Error('Bitte eine Entität wählen');
    const neu = !this._config || this._config.entity !== config.entity || this._config.days !== config.days;
    this._config = config;
    try { this._an = JSON.parse(localStorage.getItem('gp-stat2-' + config.entity) || 'null'); } catch (e) { this._an = null; }
    this._an = Object.assign({ spanne: true, zonen: true, tabelle: false }, this._an);
    // Zeitraum: Auswahl-Knöpfe (zeitraeume: [30, 365, 0]) merken sich die Wahl je Statistik; 0 = alles
    let t = null;
    if (Array.isArray(config.zeitraeume)) { try { t = JSON.parse(localStorage.getItem('gp-zeitraum-' + config.entity) || 'null'); } catch (e) { t = null; } }
    this._tage = t != null && config.zeitraeume.indexOf(t) >= 0 ? t : (config.days != null ? config.days : 30);
    if (neu) { this._daten = null; this._ladeZeit = 0; }
    if (this._hass) { if (neu && !this._extern) this._laden(); else this._zeichnen(); }
  }
  set hass(hass) {
    const erst = !this._hass;
    this._hass = hass;
    if (this._extern) return;
    if (erst || Date.now() - this._ladeZeit > 600000) this._laden();
  }
  // Daten kommen von der Statistik-Seite (ein gemeinsamer Abruf für alle Diagramme)
  vorgeben(hass, meta, zeilen, tage) {
    this._extern = true; this._hass = hass; this._meta = meta || null; this._tage = tage; this._fehler = null;
    this._uebernehmen(zeilen || []);
    this._zeichnen();
  }
  _uebernehmen(zeilen) {
    const st = this._hass.states[this._config.entity];
    this._daten = zeilen.map(function (x) { return { t: new Date(x.start), min: x.min, mean: x.mean, max: x.max, change: x.change }; });
    // Statistiken ohne Entität (z. B. training:beinpresse): Einheit und Name aus den Metadaten
    const e = (st && st.attributes.unit_of_measurement) || (this._meta && (this._meta.display_unit_of_measurement || this._meta.statistics_unit_of_measurement)) || '';
    this._einheit = this._config.einheit != null ? this._config.einheit : ({ steps: 'Schritte', floors: 'Etagen', doses: 'Einnahmen', d: 'Tage', 'kcal/day': 'kcal' }[e] || e);
  }
  getCardSize() { return 5; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  connectedCallback() { if (this._ro && this._plot) this._ro.observe(this._plot); }
  disconnectedCallback() { if (this._ro) this._ro.disconnect(); }

  async _laden() {
    this._ladeZeit = Date.now();
    const id = this._config.entity;
    const start = this._tage ? new Date() : new Date(2000, 0, 1);
    if (this._tage) { start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - this._tage + 1); }
    try {
      const meta = (await this._hass.callWS({ type: 'recorder/get_statistics_metadata', statistic_ids: [id] }))[0];
      this._meta = meta || null;
      const r = meta ? await this._hass.callWS({ type: 'recorder/statistics_during_period', start_time: start.toISOString(), period: 'day',
        statistic_ids: [id], types: meta.has_sum ? ['change'] : ['min', 'mean', 'max'] }) : {};
      this._uebernehmen(r[id] || []);
      this._fehler = null;
    } catch (e) { this._fehler = (e && e.message) || String(e); }
    this._zeichnen();
  }

  quellenNeu() { if (this.shadowRoot) this._zeichnen(); }
  _zonen() {
    const z = this._config.zonen;
    if (Array.isArray(z)) return z.map(function (x) { return [x.von == null ? null : x.von, x.bis == null ? null : x.bis, x.name || '', x.farbe || '#888']; });
    if (z === 'gewicht') {
      const g = this._hass.states[this._config.groesse || gpPerson(this._hass, this, this._config.person).entitaeten.groesse];
      const cm = g ? parseFloat(g.state) : NaN;
      if (!(cm > 50)) return [];
      const f = Math.pow(cm / 100, 2);
      return GP_ZONEN.bmi.map(function (x) { return [x[0] == null ? null : x[0] * f, x[1] == null ? null : x[1] * f, x[2], x[3]]; });
    }
    if (z === 'blutzucker') {
      const f = gpBlutFaktor(this._hass, this._config.entity, 'blood_glucose');
      return GP_ZONEN.blutzucker.map(function (x) { return [x[0] == null ? null : x[0] * f, x[1] == null ? null : x[1] * f, x[2], x[3]]; });
    }
    return GP_ZONEN[z] || [];
  }

  _geruest() {
    this.attachShadow({ mode: 'open' });
    const c = this._config, self = this;
    const zeit = Array.isArray(c.zeitraeume) ? '<div class="zeit">' + c.zeitraeume.map(function (t) {
      return '<button data-t="' + t + '" aria-pressed="' + (t === self._tage) + '">' + gpZeitraum(t) + '</button>';
    }).join('') + '</div>' : '';
    this.shadowRoot.innerHTML = '<style>' + GP_STAT_CSS + '</style>' + (c.eingebettet ? '<div class="rahmen">' : '<ha-card class="rahmen">') + '<div class="kopf"></div>' + zeit
      + '<div class="feld"><div class="plot" tabindex="0"></div><div class="tip" hidden></div></div><div class="legende"></div><div class="tabelle" hidden></div>' + (c.eingebettet ? '</div>' : '</ha-card>');
    this._plot = this.shadowRoot.querySelector('.plot');
    if (zeit) this.shadowRoot.querySelector('.zeit').addEventListener('click', function (ev) {
      const b = ev.target.closest('button[data-t]'); if (!b) return;
      self._tage = Number(b.dataset.t);
      try { localStorage.setItem('gp-zeitraum-' + c.entity, JSON.stringify(self._tage)); } catch (e) { /* privates Fenster */ }
      self.shadowRoot.querySelectorAll('.zeit button').forEach(function (x) { x.setAttribute('aria-pressed', String(x === b)); });
      self._laden();
    });
    this._ro = new ResizeObserver(function () { if (self._breite !== self._plot.clientWidth) self._zeichnen(); });
    this._ro.observe(this._plot);
    this.shadowRoot.querySelector('.legende').addEventListener('click', function (ev) {
      const b = ev.target.closest('button[data-s]'); if (!b) return;
      self._an[b.dataset.s] = !self._an[b.dataset.s];
      try { localStorage.setItem('gp-stat2-' + self._config.entity, JSON.stringify(self._an)); } catch (e) { /* privates Fenster */ }
      self._zeichnen();
    });
    this._plot.addEventListener('pointermove', function (ev) { self._tipp(ev); });
    this._plot.addEventListener('pointerdown', function (ev) { self._tipp(ev); });
    this._plot.addEventListener('pointerleave', function () { self._tippAus(); });
    this._plot.addEventListener('blur', function () { self._tippAus(); });
    this._plot.addEventListener('keydown', function (ev) {
      if (!self._geo || (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight')) return;
      ev.preventDefault();
      const n = self._geo.daten.length;
      self._pos = self._pos == null ? n - 1 : Math.max(0, Math.min(n - 1, self._pos + (ev.key === 'ArrowLeft' ? -1 : 1)));
      self._zeigen(self._pos);
    });
  }

  _name(titelZuerst) {
    const c = this._config, st = this._hass.states[c.entity];
    return (titelZuerst ? c.title || c.name : c.name || c.title) || (st && st.attributes.friendly_name) || (this._meta && this._meta.name) || c.entity;
  }
  _fmt(v, dez, ohne) {
    if (v == null) return '–';
    if (this._einheit === 'h' && !ohne) { const m = Math.round(v * 60); return Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0') + ' min'; }
    return gpZahl(v, dez == null ? (Math.abs(v) >= 200 ? 0 : 1) : dez) + (ohne || !this._einheit ? '' : (this._einheit === '/10' ? '' : ' ') + this._einheit);
  }

  _zweit(v) { return this._config.feld === 'blood_glucose' || this._config.zonen === 'blutzucker' ? gpZuckerZweit(v, this._einheit) : ''; }

  _kopf(daten, k, summe) {
    const kopf = this.shadowRoot.querySelector('.kopf'), c = this._config, self = this;
    const titel = c.eingebettet ? '' : '<div class="titel">' + gpEsc(this._name(true)) + '</div>';
    if (!daten || !daten.length) { kopf.innerHTML = titel; return; }
    const v = daten.filter(function (d) { return d[k] != null; }), werte = v.map(function (d) { return d[k]; });
    if (!werte.length) { kopf.innerHTML = titel; return; }
    const mittel = werte.reduce(function (a, b) { return a + b; }, 0) / werte.length;
    let gross, unten;
    if (summe) {
      const hoch = v.reduce(function (a, b) { return b[k] > a[k] ? b : a; });
      gross = '<small>Ø</small> ' + gpEsc(self._fmt(mittel));
      unten = 'Höchster: ' + gpEsc(self._fmt(hoch[k])) + ' (' + (hoch.woche ? 'Woche ab ' : '') + gpDatum(hoch.t, this._jahr ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }) + ')';
    } else {
      const st = this._hass.states[c.entity], live = st ? parseFloat(st.state) : NaN, letzt = isFinite(live) ? live : werte[werte.length - 1];
      gross = gpEsc(self._fmt(letzt)) + (self._zweit(letzt) ? ' <small>' + gpEsc(self._zweit(letzt)) + '</small>' : '');
      const diff = letzt - werte[0], rund = Math.abs(diff) >= 0.05;
      unten = werte.length > 1 ? (rund ? (diff > 0 ? '▲ ' : '▼ ') + gpEsc(self._fmt(Math.abs(diff))) + (self._einheit === '%' ? '-Punkte' : '') : 'unverändert') + ' seit ' + gpDatum(v[0].t, this._jahr ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' }) + ' · Ø ' + gpEsc(self._fmt(mittel)) : 'einziger Wert';
      const ende = v[v.length - 1].t;
      if (!isFinite(live) && Date.now() - ende.getTime() > 14 * GP_TAG_MS) unten = 'zuletzt am ' + gpDatum(ende, { day: 'numeric', month: 'short', year: 'numeric' }) + (werte.length > 1 ? ' · Ø ' + gpEsc(self._fmt(mittel)) : '');
      const z = this._zonen().find(function (x) { return (x[0] == null || letzt >= x[0]) && (x[1] == null || letzt < x[1]); });
      if (z) unten = '<span class="zone"><i style="background:' + gpEsc(z[3]) + '"></i>' + gpEsc(z[2]) + '</span> ' + unten;
    }
    kopf.innerHTML = titel + '<div class="wert">' + gross + '</div><div class="unter">' + unten + '</div>';
  }

  _zeichnen() {
    if (!this._hass || !this._config) return;
    if (!this.shadowRoot) this._geruest();
    const c = this._config, plot = this._plot, legende = this.shadowRoot.querySelector('.legende'), tab = this.shadowRoot.querySelector('.tabelle'), self = this;
    this._breite = plot.clientWidth;
    const W = Math.max(240, plot.clientWidth || 320), H = c.eingebettet ? 200 : 210;
    this._geo = null; this._pos = null; this._tippAus();
    const leer = function (text) { self._kopf(null); plot.innerHTML = '<p class="note">' + gpEsc(text) + '</p>'; legende.innerHTML = ''; tab.hidden = true; };
    if (this._fehler) return leer('Statistik nicht lesbar: ' + this._fehler);
    if (!this._daten) return leer('Lade Statistik …');
    if (!this._meta) return leer(c.entity.indexOf(':') > 0 ? 'Noch keine Werte. Sie kommen mit dem nächsten gespeicherten Training.' : 'Noch keine Langzeitstatistik. Sie entsteht stündlich, sobald der Sensor neue Werte liefert.');
    const k = this._meta.has_sum ? 'change' : c.wert === 'max' ? 'max' : 'mean', summe = k !== 'mean', an = this._an;
    let daten = this._daten.filter(function (d) { return d[k] != null; });
    if (!daten.length) return leer(this._tage ? 'Keine Werte in den letzten ' + this._tage + ' Tagen.' + (c.zeitraeume ? ' Anderen Zeitraum wählen.' : '') : 'Noch keine Werte.');
    if (daten.length > 200) daten = gpWochen(daten);
    const woche = !!daten[0].woche, schritt = woche ? 7 * GP_TAG_MS : GP_TAG_MS;
    const t0 = daten[0].t.getTime(), t1 = daten[daten.length - 1].t.getTime();
    this._spanne = t1 - t0;
    const lang = this._jahr = this._spanne > 330 * GP_TAG_MS || daten[0].t.getFullYear() !== new Date().getFullYear();
    this._kopf(daten, k, summe);
    const zonen = this._zonen(), spanneDa = !summe && daten.some(function (d) { return d.max - d.min > 1e-6; }), band = spanneDa && an.spanne;
    // Wertachse
    const werte = [];
    daten.forEach(function (d) { werte.push(d[k]); if (band) { if (d.min != null) werte.push(d.min); if (d.max != null) werte.push(d.max); } });
    let lo = summe ? 0 : Math.min.apply(null, werte), hi = Math.max.apply(null, werte);
    if (c.bis != null) hi = Math.max(hi, c.bis);
    if (hi - lo < 1e-9) { if (!summe) lo -= 1; hi += 1; }
    const step = gpSchritt((hi - lo) / 4);
    lo = summe ? 0 : Math.floor(lo / step + 1e-9) * step; hi = Math.ceil(hi / step - 1e-9) * step;
    const dez = step >= 1 ? 0 : step >= 0.1 ? 1 : 2, n = Math.round((hi - lo) / step);
    let zeichen = 1;
    for (let i = 0; i <= n; i++) zeichen = Math.max(zeichen, gpZahl(lo + i * step, dez).length);
    const L = 12 + zeichen * 6.5, R = 12, T = 10, B = 24, iw = W - L - R, ih = H - T - B;
    const spanne = summe ? t1 - t0 + schritt : Math.max(GP_TAG_MS, t1 - t0);
    const xt = function (t) { return !summe && t1 === t0 ? L + iw / 2 : L + (t - t0 + (summe ? schritt / 2 : 0)) / spanne * iw; };
    const x = function (d) { return xt(d.t.getTime()); };
    const y = function (v) { return T + ih - (v - lo) / (hi - lo) * ih; };
    const f = function (v) { return v.toFixed(1); };
    let g = '';
    // Zonen: zarte Fläche, kräftiger Farbstreifen am rechten Rand; die Namen stehen in der Legende
    const sichtbar = zonen.filter(function (z) { return (z[0] == null || z[0] < hi) && (z[1] == null || z[1] > lo); });
    if (an.zonen) sichtbar.forEach(function (z) {
      const oben = y(Math.min(hi, z[1] == null ? hi : z[1])), unten = y(Math.max(lo, z[0] == null ? lo : z[0]));
      if (sichtbar.length > 1) g += '<rect x="' + f(L) + '" y="' + f(oben) + '" width="' + f(iw) + '" height="' + f(unten - oben) + '" fill="' + gpEsc(z[3]) + '" fill-opacity="0.07"/>';
      g += '<rect x="' + f(W - 5) + '" y="' + f(oben + 1) + '" width="3" height="' + f(Math.max(1, unten - oben - 2)) + '" rx="1.5" fill="' + gpEsc(z[3]) + '"/>';
    });
    for (let i = 0; i <= n; i++) {
      const v = lo + i * step;
      g += '<line x1="' + f(L) + '" x2="' + f(L + iw) + '" y1="' + f(y(v)) + '" y2="' + f(y(v)) + '" class="gl"/><text x="' + f(L - 7) + '" y="' + f(y(v) + 4) + '" text-anchor="end" class="ax">' + gpZahl(v, dez) + '</text>';
    }
    gpMarken(t0, t1, Math.max(2, Math.floor(iw / 62))).forEach(function (m) {
      const px = xt(m[0]), a = px < L + 18 ? 'start' : px > L + iw - 18 ? 'end' : 'middle';
      g += '<text x="' + f(a === 'start' ? Math.max(L, px - 6) : a === 'end' ? Math.min(W, px + 10) : px) + '" y="' + (H - 6) + '" text-anchor="' + a + '" class="ax">' + m[1] + '</text>';
    });
    if (summe) {
      const bw = Math.max(1.5, Math.min(24, iw * schritt / spanne * 0.68)), heute = new Date().toDateString();
      daten.forEach(function (d, i) {
        const hoehe = y(0) - y(Math.max(0, d[k])); if (hoehe <= 0) return;
        const x0 = x(d) - bw / 2, r = Math.min(4, bw / 2, hoehe), top = y(0) - hoehe;
        g += '<path data-i="' + i + '" d="M' + f(x0) + ' ' + f(y(0)) + 'V' + f(top + r) + 'Q' + f(x0) + ' ' + f(top) + ' ' + f(x0 + r) + ' ' + f(top) + 'H' + f(x0 + bw - r) + 'Q' + f(x0 + bw) + ' ' + f(top) + ' ' + f(x0 + bw) + ' ' + f(top + r) + 'V' + f(y(0)) + 'Z" class="balken'
          + (!woche && k === 'change' && d.t.toDateString() === heute ? ' offen' : '') + '"/>';
      });
      const mittel = daten.reduce(function (s, d) { return s + d[k]; }, 0) / daten.length;
      if (daten.length > 2) g += '<line x1="' + f(L) + '" x2="' + f(L + iw) + '" y1="' + f(y(mittel)) + '" y2="' + f(y(mittel)) + '" class="schnitt"/>';
    } else {
      // Bei Pausen länger als `luecke` Tage (Standard 45) nur eine gepunktete Verbindung zeigen
      const stuecke = [[]], luecke = (c.luecke || 45) * GP_TAG_MS;
      daten.forEach(function (d, i) { if (i && d.t - daten[i - 1].t > luecke) stuecke.push([]); stuecke[stuecke.length - 1].push(d); });
      const pkt = function (st, key) { return st.filter(function (d) { return d[key] != null; }).map(function (d) { return [x(d), y(d[key])]; }); };
      stuecke.forEach(function (st, i) {
        if (i) { const a = stuecke[i - 1][stuecke[i - 1].length - 1]; g += '<line x1="' + f(x(a)) + '" y1="' + f(y(a.mean)) + '" x2="' + f(x(st[0])) + '" y2="' + f(y(st[0].mean)) + '" class="pause"/>'; }
        const oben = pkt(st, 'max'), unten = pkt(st, 'min').reverse(), m = pkt(st, 'mean');
        if (band && oben.length > 1 && unten.length > 1) g += '<path d="' + gpKurve(oben, 'M') + gpKurve(unten, 'L') + 'Z" class="band"/>';
        g += '<path d="' + gpKurve(m, 'M') + '" class="mittel"/>';
        const alle = c.punkte != null ? c.punkte : daten.length <= 10;
        m.forEach(function (p) { if (alle || m.length === 1) g += '<circle cx="' + f(p[0]) + '" cy="' + f(p[1]) + '" r="4" class="punkt"/>'; });
      });
      const e = daten[daten.length - 1];
      g += '<circle cx="' + f(x(e)) + '" cy="' + f(y(e.mean)) + '" r="4.5" class="punkt"/>';
    }
    g += '<line class="cursor" x1="0" x2="0" y1="' + T + '" y2="' + (T + ih) + '" visibility="hidden"/><circle class="punkt zeiger" r="5" visibility="hidden"/>';
    plot.innerHTML = '<svg width="' + W + '" height="' + H + '" viewBox="0 0 ' + W + ' ' + H + '" role="img" aria-label="' + gpEsc(this._name(false)) + (this._tage ? ', letzte ' + this._tage + ' Tage' : ', gesamter Zeitraum') + '">' + g + '</svg>';
    this._geo = { x: x, y: y, daten: daten, summe: summe, k: k, dez: dez, jahr: lang, band: band, W: W };
    // Legende
    const je = woche ? 'je Woche' : 'pro Tag';
    let leg = summe ? '<span class="chip fest"><i class="dot"></i>' + (k === 'max' ? 'Höchstwert ' : woche ? 'Tagesschnitt ' : '') + je + '</span>' + (daten.length > 2 ? '<span class="chip fest"><i class="strich"></i>Durchschnitt</span>' : '')
      : '<span class="chip fest"><i class="dot linie"></i>' + (woche ? 'Wochenmittel' : 'Tagesmittel') + '</span>';
    if (spanneDa) leg += '<button class="chip" data-s="spanne" title="Tiefster bis höchster Wert" aria-pressed="' + !!an.spanne + '"><i class="dot flaeche"></i>Spanne</button>';
    if (zonen.length) leg += '<button class="chip" data-s="zonen" aria-pressed="' + !!an.zonen + '">' + (sichtbar.length ? sichtbar.map(function (z) { return '<i class="dot" style="background:' + gpEsc(z[3]) + '"></i>' + gpEsc(z[2]); }).join(' ') : 'Zonen') + '</button>';
    leg += '<button class="chip tab" data-s="tabelle" aria-pressed="' + !!an.tabelle + '">Tabelle</button>';
    legende.innerHTML = leg;
    tab.hidden = !an.tabelle;
    tab.innerHTML = !an.tabelle ? '' : '<table><thead><tr><th>' + (woche ? 'Woche ab' : 'Tag') + '</th>' + (summe ? '<th>Wert</th>' : '<th>Mittel</th><th>Tiefster</th><th>Höchster</th>') + '</tr></thead><tbody>'
      + daten.slice().reverse().map(function (d) {
        return '<tr><td>' + gpDatum(d.t, { day: '2-digit', month: '2-digit', year: '2-digit' }) + '</td>' + (summe ? [k] : ['mean', 'min', 'max']).map(function (q) { return '<td>' + gpEsc(self._fmt(d[q])) + '</td>'; }).join('') + '</tr>';
      }).join('') + '</tbody></table>';
  }

  _tipp(ev) {
    const geo = this._geo; if (!geo) return;
    const px = ev.clientX - this._plot.getBoundingClientRect().left;
    let best = -1, abst = 1e9;
    geo.daten.forEach(function (d, i) { const a = Math.abs(geo.x(d) - px); if (a < abst) { abst = a; best = i; } });
    this._pos = best;
    if (best >= 0) this._zeigen(best);
  }
  _zeigen(i) {
    const geo = this._geo, d = geo.daten[i], self = this, tip = this.shadowRoot.querySelector('.tip'), dz = Math.max(1, geo.dez);
    const z = function (v) { return gpEsc(self._fmt(v, Math.abs(v) >= 200 ? 0 : dz)); };
    tip.innerHTML = '<b>' + z(d[geo.k]) + '</b>' + (this._zweit(d[geo.k]) ? '<span>' + gpEsc(this._zweit(d[geo.k])) + '</span>' : '') + (geo.band && d.min != null ? '<span>' + gpZahl(d.min, dz) + ' bis ' + gpZahl(d.max, dz) + '</span>' : '')
      + '<span>' + (d.woche ? 'Woche ab ' : '') + gpDatum(d.t, geo.jahr ? { day: 'numeric', month: 'short', year: 'numeric' } : { weekday: 'short', day: 'numeric', month: 'short' }) + '</span>';
    tip.hidden = false;
    const lx = geo.x(d), halb = tip.offsetWidth / 2;
    tip.style.left = Math.min(Math.max(lx, halb), geo.W - halb) + 'px';
    const cur = this._plot.querySelector('.cursor'), punkt = this._plot.querySelector('.zeiger');
    this._plot.querySelectorAll('.balken').forEach(function (b) { b.classList.toggle('aktiv', Number(b.dataset.i) === i); });
    if (geo.summe) return;
    cur.setAttribute('x1', lx); cur.setAttribute('x2', lx); cur.setAttribute('visibility', 'visible');
    punkt.setAttribute('cx', lx); punkt.setAttribute('cy', geo.y(d.mean)); punkt.setAttribute('visibility', 'visible');
  }
  _tippAus() {
    this.shadowRoot.querySelector('.tip').hidden = true;
    if (!this._plot) return;
    this._plot.querySelectorAll('.cursor,.zeiger').forEach(function (e) { e.setAttribute('visibility', 'hidden'); });
    this._plot.querySelectorAll('.balken.aktiv').forEach(function (e) { e.classList.remove('aktiv'); });
  }
}
gpDefinieren('gesundheit-statistik-card', GesundheitStatistikCard);

function gpZeitraum(t) { return t === 0 ? 'Alles' : t % 365 === 0 ? (t / 365) + (t === 365 ? ' Jahr' : ' Jahre') : t + ' Tage'; }

const GP_KNOPF_CSS = '.zeit{display:flex;gap:6px;flex-wrap:wrap}'
  + '.zeit button{font:inherit;font-size:13px;border:1px solid var(--divider-color);background:transparent;color:var(--secondary-text-color);border-radius:99px;padding:6px 14px;min-height:36px;cursor:pointer;display:inline-flex;align-items:center;gap:6px;--mdc-icon-size:18px}'
  + '.zeit button:hover{color:var(--primary-text-color)}button:focus-visible,.plot:focus-visible,select:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px}'
  + '.zeit button[aria-pressed="true"]{background:var(--primary-text-color);color:var(--card-background-color,#fff);border-color:var(--primary-text-color)}'
  + '.note{color:var(--secondary-text-color);font-size:14px;margin:8px 0}';
const GP_STAT_CSS = GP_KNOPF_CSS
  + ':host{display:block}.rahmen{position:relative;display:block}ha-card.rahmen{padding:16px;height:100%;box-sizing:border-box}'
  + '.kopf{color:var(--primary-text-color)}.titel{font-size:14px;color:var(--secondary-text-color)}'
  + '.wert{font-size:26px;font-weight:600;line-height:1.25}.wert small{font-size:16px;font-weight:400;color:var(--secondary-text-color)}'
  + '.unter{font-size:13px;color:var(--secondary-text-color);margin-bottom:8px}.zone{color:var(--primary-text-color);margin-right:6px;white-space:nowrap}.zone i{display:inline-block;width:9px;height:9px;border-radius:50%;margin-right:5px}'
  + '.zeit{margin:4px 0 8px}.feld{position:relative}'
  + '.plot{width:100%;touch-action:pan-y;border-radius:6px}.plot svg{display:block}'
  + '.gl{stroke:var(--divider-color);stroke-width:1;opacity:.6}.ax{font-size:11px;fill:var(--secondary-text-color);font-variant-numeric:tabular-nums}'
  + '.band{fill:var(--primary-color);fill-opacity:.16;stroke:none}'
  + '.mittel{fill:none;stroke:var(--primary-color);stroke-width:2;stroke-linejoin:round;stroke-linecap:round}'
  + '.pause{stroke:var(--secondary-text-color);stroke-width:1.5;stroke-dasharray:1 6;stroke-linecap:round;opacity:.7}'
  + '.punkt{fill:var(--primary-color);stroke:var(--card-background-color,#fff);stroke-width:2}'
  + '.balken{fill:var(--primary-color)}.balken.offen{opacity:.5}.balken.aktiv{filter:brightness(1.3)}'
  + '.schnitt{stroke:var(--secondary-text-color);stroke-width:1.5;stroke-dasharray:6 4}'
  + '.cursor{stroke:var(--secondary-text-color);stroke-width:1}'
  + '.tip{position:absolute;top:-6px;transform:translateX(-50%);pointer-events:none;background:var(--card-background-color,#fff);color:var(--secondary-text-color);'
  + 'border:1px solid var(--divider-color);border-radius:8px;padding:6px 10px;font-size:12px;box-shadow:0 2px 8px rgba(0,0,0,.35);display:flex;flex-direction:column;gap:1px;white-space:nowrap;z-index:1}'
  + '.tip b{font-size:15px;color:var(--primary-text-color)}.tip[hidden]{display:none}'
  + '.legende{display:flex;flex-wrap:wrap;gap:0 14px;margin-top:6px}'
  + '.chip{display:inline-flex;align-items:center;gap:6px;font:inherit;font-size:12px;color:var(--secondary-text-color);background:none;border:none;padding:0;min-height:32px;cursor:pointer;text-align:left}'
  + '.chip[aria-pressed="false"]:not(.tab){text-decoration:line-through;opacity:.7}.chip.tab{margin-left:auto;text-decoration:underline;text-underline-offset:3px}'
  + '.chip.fest{cursor:default}button.chip:hover{color:var(--primary-text-color)}'
  + '.dot{width:10px;height:10px;border-radius:3px;flex:none;background:var(--primary-color)}.dot.linie{height:2px;width:14px;border-radius:1px}.dot.flaeche{opacity:.35}'
  + '.strich{width:14px;border-top:2px dashed var(--secondary-text-color)}'
  + '.tabelle{max-height:220px;overflow:auto;margin-top:6px}table{width:100%;border-collapse:collapse;font-size:13px;font-variant-numeric:tabular-nums}'
  + 'th,td{text-align:right;padding:5px 4px;border-bottom:1px solid var(--divider-color)}th:first-child,td:first-child{text-align:left}th{font-weight:500;color:var(--secondary-text-color)}';

/* ------------------------------------------------------------------ Statistik-Seite */
// Alle Verläufe an einer Stelle: ein Zeitraum für alle Diagramme, Bereiche als Filter, ein gemeinsamer Abruf.
// gruppen: [{ id, name, icon, karten: [Konfiguration der Statistik-Karte …], zusatz: [HA-Karten] }]; Karte { uebungen: true } = Übungsauswahl,
// Karte { quelle: 'schmerz_tagebuch' } = stärkster Schmerz je Tag aus dem Tagebuch,
// Karte { quelle: 'blutwerte', feld } = Messungen der Person nach Messzeit (nachgeladene Werte stehen am richtigen Tag)
function gpUebung(m) { return String(m.name || m.statistic_id.slice(9)).replace(/^Training:?\s+/, '').replace(/\s+Gewicht$/, ''); }

// Einzelne Messungen je Kalendertag zusammenfassen
function gpTageswerte(werte, feld, faktor) {
  const tage = {};
  werte.forEach(function (m) {
    if (m.metric !== feld) return;
    const d = new Date(m.measured_at); d.setHours(0, 0, 0, 0);
    (tage[d.getTime()] = tage[d.getTime()] || []).push(Number(m.value) * faktor);
  });
  return Object.keys(tage).map(Number).sort(function (a, b) { return a - b; }).map(function (t) {
    const l = tage[t];
    return { start: t, min: Math.min.apply(null, l), max: Math.max.apply(null, l), mean: l.reduce(function (a, b) { return a + b; }, 0) / l.length };
  });
}

class GesundheitStatistikSeite extends HTMLElement {
  static getStubConfig() { return { gruppen: [] }; }
  setConfig(config) {
    if (!config || !Array.isArray(config.gruppen)) throw new Error('gruppen fehlt');
    this._config = config;
    this._zeiten = config.zeitraeume || [7, 30, 90, 365, 0];
    const lies = function (k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
    const t = lies('gp-seite-zeit'), g = location.hash.slice(1) || lies('gp-seite-gruppe');
    this._tage = this._zeiten.indexOf(t) >= 0 ? t : 30;
    this._gruppe = config.gruppen.some(function (x) { return x.id === g; }) ? g : 'alle';
    this._uebung = lies('gp-seite-uebung');
    this._gebaut = false; this._zeit = 0;
    if (this._hass) this._laden();
  }
  set hass(hass) {
    const erst = !this._hass;
    this._hass = hass;
    (this._zusatz || []).concat(this._eigene || []).forEach(function (z) { z.hass = hass; });
    if (this._config && (erst || Date.now() - this._zeit > 600000)) this._laden();
  }
  connectedCallback() {
    // Direktlink auf einen Bereich, z. B. /gesundheit-plus/statistik#herz (die Seite bleibt beim Wechsel im Speicher)
    const g = location.hash.slice(1);
    if (this._gebaut && this._hass && Date.now() - this._zeit > 30000) this._laden();
    if (!this._gebaut || (g !== 'alle' && !this._config.gruppen.some(function (x) { return x.id === g; }))) return;
    this._gruppe = g; this._knoepfe(); this._filtern();
  }
  getCardSize() { return 30; }
  getGridOptions() { return { columns: 'full' }; }
  _merken(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* privates Fenster */ } }

  _bauen() {
    const self = this, c = this._config;
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    this._eigene = [];
    this.shadowRoot.innerHTML = '<style>' + GP_KNOPF_CSS + ':host{display:block;container-type:inline-size}.leiste{display:flex;flex-direction:column;gap:10px;margin-bottom:8px}'
      + 'h2{font-size:18px;font-weight:500;margin:20px 0 10px;display:flex;align-items:center;gap:8px;color:var(--primary-text-color)}'
      + '.raster{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,350px),1fr));gap:12px;transition:opacity .15s}.laedt .raster{opacity:.5}'
      + '.eigene:not(:empty){display:grid;gap:12px;margin-bottom:12px}.zusatz{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;margin-top:12px}[hidden]{display:none!important}.link{font:inherit;background:none;border:0;padding:0;color:var(--primary-text-color);text-decoration:underline;cursor:pointer;min-height:32px}'
      + 'select{font:inherit;font-size:14px;color:var(--primary-text-color);background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:10px;padding:8px 10px;margin-bottom:8px;width:100%}'
      + '@container (max-width:600px){.gruppen{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}.gruppen button{flex:none}.zeiten button{padding:6px 11px}}'
      + '</style><div class="leiste"><div class="zeit zeiten" role="group" aria-label="Zeitraum">' + this._zeiten.map(function (t) { return '<button data-t="' + t + '">' + gpZeitraum(t) + '</button>'; }).join('') + '</div>'
      + '<div class="zeit gruppen" role="group" aria-label="Bereich"><button data-g="alle">Alle</button>' + c.gruppen.map(function (g) { return '<button data-g="' + gpEsc(g.id) + '"><ha-icon icon="' + gpEsc(g.icon) + '"></ha-icon>' + gpEsc(g.name) + '</button>'; }).join('') + '</div></div>'
      + '<p class="note meldung" hidden></p><div class="inhalt"></div>';
    const inhalt = this.shadowRoot.querySelector('.inhalt');
    this._abschnitte = c.gruppen.map(function (g) {
      const s = document.createElement('section');
      s.innerHTML = '<h2><ha-icon icon="' + gpEsc(g.icon) + '"></ha-icon>' + gpEsc(g.name) + '</h2><div class="eigene"></div><div class="raster"></div><p class="note" hidden></p>';
      const raster = s.querySelector('.raster');
      // Eigene Karten (gesundheit-verlauf.js) bekommen den Zeitraum der Seite über zeitraum()
      (g.eigene || []).forEach(function (cfg) {
        const name = cfg.type.replace('custom:', '');
        customElements.whenDefined(name).then(function () {
          const k = document.createElement(name);
          k.setConfig(cfg); k.zeitraum(self._tage); k.hass = self._hass;
          self._eigene.push(k); s.querySelector('.eigene').appendChild(k);
        });
      });
      const karten = (g.karten || []).filter(function (k) { return !k.messwert || gpMesswert(self._hass, self, k); }).map(function (k) {
        if (k.messwert) k = Object.assign({}, k, { entity: gpMesswert(self._hass, self, k) });
        const huelle = document.createElement('div'), karte = document.createElement('gesundheit-statistik-card');
        const e = { cfg: Object.assign({}, k), huelle: huelle, karte: karte, id: k.entity };
        if (k.uebungen) {
          const sel = document.createElement('select'); sel.setAttribute('aria-label', 'Übung');
          self._namen.forEach(function (n) { const o = document.createElement('option'); o.value = n[0]; o.textContent = n[1]; sel.appendChild(o); });
          e.id = self._namen.some(function (n) { return n[0] === self._uebung; }) ? self._uebung : (self._namen[0] || [''])[0];
          sel.value = e.id;
          sel.addEventListener('change', function () { self._uebung = e.id = sel.value; self._merken('gp-seite-uebung', e.id); self._laden(); });
          if (self._namen.length) huelle.appendChild(sel);
        }
        huelle.appendChild(karte); raster.appendChild(huelle);
        return e;
      });
      inhalt.appendChild(s);
      return { g: g, el: s, karten: karten };
    });
    this.shadowRoot.querySelector('.leiste').addEventListener('click', function (ev) {
      const b = ev.target.closest('button'); if (!b) return;
      if (b.dataset.t != null) { self._tage = Number(b.dataset.t); self._merken('gp-seite-zeit', self._tage); self._knoepfe(); self._laden(); }
      else { self._gruppe = b.dataset.g; self._merken('gp-seite-gruppe', self._gruppe); self._knoepfe(); self._filtern(); }
    });
    inhalt.addEventListener('click', function (ev) {
      if (!ev.target.closest('.link')) return;
      self._tage = 0; self._merken('gp-seite-zeit', 0); self._knoepfe(); self._laden();
    });
    this._knoepfe(); this._filtern();
    this._gebaut = true;
    this._zusatzBauen();
  }
  // Fertige HA-Karten (z. B. die Diagramme der Integration je Medikament) unter die eigenen Diagramme setzen
  async _zusatzBauen() {
    this._zusatz = [];
    if (!window.loadCardHelpers || !this._config.gruppen.some(function (g) { return g.zusatz && g.zusatz.length; })) return;
    const helfer = await window.loadCardHelpers(), self = this;
    this._abschnitte.forEach(function (a) {
      if (!a.g.zusatz || !a.g.zusatz.length) return;
      const box = document.createElement('div'); box.className = 'zusatz';
      a.g.zusatz.forEach(function (c) { const k = helfer.createCardElement(c); k.hass = self._hass; self._zusatz.push(k); box.appendChild(k); });
      a.el.appendChild(box);
    });
  }
  _knoepfe() {
    const self = this;
    this.shadowRoot.querySelectorAll('.leiste button').forEach(function (b) { b.setAttribute('aria-pressed', String(b.dataset.t != null ? Number(b.dataset.t) === self._tage : b.dataset.g === self._gruppe)); });
  }
  _filtern() { const self = this; this._abschnitte.forEach(function (a) { a.el.hidden = self._gruppe !== 'alle' && self._gruppe !== a.g.id; }); }

  async _laden() {
    this._zeit = Date.now();
    (this._eigene || []).forEach((k) => k.zeitraum(this._tage));
    const lauf = this._lauf = (this._lauf || 0) + 1, tage = this._tage;
    const wurzel = function (s) { return s.shadowRoot && s.shadowRoot.querySelector('.inhalt'); };
    try {
      const alle = await this._hass.callWS({ type: 'recorder/list_statistic_ids' });
      if (lauf !== this._lauf) return;
      const meta = {}; alle.forEach(function (m) { meta[m.statistic_id] = m; });
      if (!this._gebaut) {
        const hat = this._config.gruppen.reduce(function (l, g) { return l.concat((g.karten || []).map(function (k) { return k.entity; })); }, []);
        this._namen = alle.filter(function (m) { return /^training:/.test(m.statistic_id) && !/_volumen$/.test(m.statistic_id) && hat.indexOf(m.statistic_id) < 0; })
          .map(function (m) { return [m.statistic_id, gpUebung(m)]; }).sort(function (a, b) { return a[1].localeCompare(b[1], 'de'); });
        this._bauen();
      }
      wurzel(this).classList.add('laedt');
      const ids = this._abschnitte.reduce(function (l, a) { return l.concat(a.karten.map(function (k) { return k.id; })); }, []).filter(function (i) { return meta[i]; });
      const start = tage ? new Date() : new Date(2000, 0, 1);
      if (tage) { start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - tage + 1); }
      const r = ids.length ? await this._hass.callWS({ type: 'recorder/statistics_during_period', start_time: start.toISOString(), period: 'day', statistic_ids: ids, types: ['min', 'mean', 'max', 'change'] }) : {};
      const tbs = this._abschnitte.reduce(function (l, a) { return l.concat(a.karten); }, []).filter(function (k) { return k.cfg.quelle === 'schmerz_tagebuch'; });
      for (const tb of tbs) {
        try {
          const s = await gpDienst(this._hass, 'schmerz_eintraege', { person: gpPerson(this._hass, null, tb.cfg.person).id });
          r[tb.id] = ((s.response && s.response.eintraege) || []).map(function (e) { return { start: new Date(e.datum + 'T00:00:00').getTime(), max: Math.max.apply(null, [0].concat(Object.values(e.werte || {}).map(Number))) }; })
            .filter(function (z) { return z.start >= start.getTime(); }).sort(function (a, b) { return a.start - b.start; });
        } catch (e) { /* Tagebuch nicht erreichbar: Langzeitstatistik zeigen */ }
      }
      const blut = this._abschnitte.reduce(function (l, a) { return l.concat(a.karten); }, []).filter(function (k) { return k.cfg.quelle === 'blutwerte'; });
      for (const name of new Set(blut.map(function (k) { return k.cfg.person; }))) {
        try {
          const s = await gpDienst(this._hass, 'get_measurements', { config_entry_id: gpPerson(this._hass, null, name).id, start: start.toISOString() });
          const werte = ((s.response && s.response.people) || []).reduce(function (l, p) { return l.concat(p.measurements || []); }, []);
          blut.filter(function (k) { return k.cfg.person === name; }).forEach(function (k) { r[k.id] = gpTageswerte(werte, k.cfg.feld, gpBlutFaktor(this._hass, k.id, k.cfg.feld)); }, this);
        } catch (e) { /* Messwerte nicht erreichbar: Langzeitstatistik zeigen */ }
      }
      if (lauf !== this._lauf) return;
      const hass = this._hass;
      this._abschnitte.forEach(function (a) {
        const nie = [], jetzt = [], null_ = [];
        a.karten.forEach(function (k) {
          const zeilen = r[k.id] || [], blutwert = k.cfg.quelle === 'blutwerte', da = (!!meta[k.id] || blutwert) && zeilen.length > 0, name = k.cfg.title || (meta[k.id] && meta[k.id].name) || k.id;
          k.huelle.hidden = !da;
          if (!da) { ((blutwert ? !isNaN(parseFloat((hass.states[k.id] || {}).state)) : meta[k.id]) && tage ? jetzt : nie).push(name || 'Übung'); return; }
          if (!blutwert && meta[k.id].has_sum && !zeilen.some(function (z) { return z.change > 0; })) { k.huelle.hidden = true; null_.push(name); return; }
          k.karte.setConfig(Object.assign({}, k.cfg, { entity: k.id, days: tage, title: k.cfg.uebungen ? gpUebung(meta[k.id]) : k.cfg.title }));
          k.karte.vorgeben(hass, meta[k.id], zeilen, tage);
        });
        const p = a.el.querySelector('p.note');
        p.hidden = !nie.length && !jetzt.length && !null_.length;
        p.innerHTML = (jetzt.length ? 'In diesem Zeitraum keine Werte: ' + jetzt.map(gpEsc).join(', ') + '. ' + '<button class="link">Alles zeigen</button> ' : '') + (null_.length ? 'Durchgehend 0: ' + null_.map(gpEsc).join(', ') + '. ' : '') + (nie.length ? 'Noch nie gemessen: ' + nie.map(gpEsc).join(', ') + '.' : '');
      });
      this.shadowRoot.querySelector('.meldung').hidden = true;
    } catch (e) {
      this._zeit = Date.now() - 540000; // in einer Minute erneut versuchen
      if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
      const m = this.shadowRoot.querySelector('.meldung'), text = 'Statistik nicht lesbar: ' + ((e && e.message) || e);
      if (m) { m.textContent = text; m.hidden = false; } else this.shadowRoot.textContent = text;
    }
    const w = wurzel(this); if (w && lauf === this._lauf) w.classList.remove('laedt');
  }
}
gpDefinieren('gesundheit-statistik-seite', GesundheitStatistikSeite);

/* ------------------------------------------------------------------ Verläufe als einzelne Karten */
// Alle Karten einer Seite folgen demselben Zeitraum (gesundheit-zeitraum-card) und laden mit einem gemeinsamen Abruf.
const gpLies = function (k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } };
const gpMerke = function (k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* privates Fenster */ } };
const GP_ZEITEN = [7, 30, 90, 365, 0];
const gpZeit_ = { tage: GP_ZEITEN.indexOf(gpLies('gp-seite-zeit')) >= 0 ? gpLies('gp-seite-zeit') : 30, karten: new Set(), leisten: new Set() };
function gpZeitSetzen(t) {
  gpZeit_.tage = t; gpMerke('gp-seite-zeit', t);
  gpZeit_.karten.forEach(function (k) { k.zeitraum(t); });
  gpLeistenNeu();
}
let gpLeistenWarte = null;
function gpLeistenNeu() { clearTimeout(gpLeistenWarte); gpLeistenWarte = setTimeout(function () { gpZeit_.leisten.forEach(function (l) { l.zeichnen(); }); }, 80); }

let gpStapel = null;
// Liefert { meta, zeilen, alle }; Aufrufe derselben Zehntelsekunde werden zusammengefasst
function gpStatistik(hass, id, tage, cfg) {
  if (!gpStapel || gpStapel.tage !== tage) {
    const st = gpStapel = { tage: tage, ids: new Set(), merk: {} };
    const start = tage ? new Date() : new Date(2000, 0, 1);
    if (tage) { start.setHours(0, 0, 0, 0); start.setDate(start.getDate() - tage + 1); }
    st.start = start;
    st.fertig = new Promise(function (r) { setTimeout(r, 100); }).then(async function () {
      if (gpStapel === st) gpStapel = null;
      const alle = await hass.callWS({ type: 'recorder/list_statistic_ids' }), meta = {};
      alle.forEach(function (m) { meta[m.statistic_id] = m; });
      const ids = Array.from(st.ids).filter(function (i) { return meta[i]; });
      const r = ids.length ? await hass.callWS({ type: 'recorder/statistics_during_period', start_time: start.toISOString(), period: 'day', statistic_ids: ids, types: ['min', 'mean', 'max', 'change'] }) : {};
      return { alle: alle, meta: meta, r: r };
    });
  }
  const st = gpStapel, einmal = function (k, f) { return st.merk[k] || (st.merk[k] = f()); };
  if (id) st.ids.add(id);
  const person = cfg.quelle ? gpPerson(hass, null, cfg.person).id : '';
  return st.fertig.then(async function (d) {
    let zeilen = d.r[id] || [];
    try {
      if (cfg.quelle === 'schmerz_tagebuch') {
        const s = await einmal('schmerz' + person, function () { return gpDienst(hass, 'schmerz_eintraege', { person: person }); });
        zeilen = ((s.response && s.response.eintraege) || []).map(function (e) { return { start: new Date(e.datum + 'T00:00:00').getTime(), max: Math.max.apply(null, [0].concat(Object.values(e.werte || {}).map(Number))) }; })
          .filter(function (z) { return z.start >= st.start.getTime(); }).sort(function (a, b) { return a.start - b.start; });
      } else if (cfg.quelle === 'blutwerte') {
        const s = await einmal('blut' + person, function () { return gpDienst(hass, 'get_measurements', { config_entry_id: person, start: st.start.toISOString() }); });
        zeilen = gpTageswerte(((s.response && s.response.people) || []).reduce(function (l, p) { return l.concat(p.measurements || []); }, []), cfg.feld, gpBlutFaktor(hass, id, cfg.feld));
      }
    } catch (e) { /* Quelle nicht erreichbar: Langzeitstatistik zeigen */ }
    return { meta: d.meta[id] || null, zeilen: zeilen, alle: d.alle };
  });
}

// Ein Diagramm im Zeitraum der Seite. Ohne Werte ist es unsichtbar, die Zeitraum-Karte nennt es dann.
class GesundheitVerlaufCard extends GesundheitStatistikCard {
  static getConfigForm() {
    const f = GesundheitStatistikCard.getConfigForm();
    f.schema = f.schema.filter(function (x) { return x.name !== 'days'; }).map(function (x) { return x.name === 'entity' ? { name: 'entity', selector: x.selector } : x; });
    return f;
  }
  get connectedWhileHidden() { return true; }
  set preview(v) { this._edit = !!v; if (this.stand) gpZeigen(this, this.stand === 'da'); }
  get gruppe() { return this._roh && this._roh.gruppe; }
  get titel() { return this._titel || (this._roh && (this._roh.title || this._roh.name)) || this._id || ''; }
  setConfig(c) {
    if (!c || !(c.entity || c.messwert || c.uebungen)) throw new Error('Bitte eine Entität wählen');
    this._roh = c; this._extern = true; this._holZeit = 0;
    if (this._hass) this._holen();
  }
  set hass(hass) {
    this._hass = hass;
    if (!this._roh.uebungen && this._id !== gpMesswert(hass, this, this._roh)) this._holZeit = 0;
    if (Date.now() - this._holZeit > 600000) this._holen();
  }
  quellenNeu() { if (this._hass) this.hass = this._hass; if (this.stand === 'da') this._zeichnen(); }
  connectedCallback() { super.connectedCallback(); gpZeit_.karten.add(this); gpLeistenNeu(); if (this._hass && this._geladen !== gpZeit_.tage) this._holen(); }
  disconnectedCallback() { super.disconnectedCallback(); gpZeit_.karten.delete(this); gpLeistenNeu(); }
  zeitraum() { if (this._hass) this._holen(); }
  async _holen() {
    this._holZeit = Date.now();
    const c = this._roh, tage = this._geladen = gpZeit_.tage, lauf = this._lauf = (this._lauf || 0) + 1;
    let id = this._id = c.uebungen ? this._uebung || gpLies('gp-seite-uebung') || '' : gpMesswert(this._hass, this, c), d;
    try {
      if (c.uebungen) {
        const alle = (await gpStatistik(this._hass, '', tage, {})).alle.filter(function (m) { return /^training:/.test(m.statistic_id) && !/_volumen$/.test(m.statistic_id); });
        this._namen = alle.map(function (m) { return [m.statistic_id, gpUebung(m)]; }).sort(function (a, b) { return a[1].localeCompare(b[1], 'de'); });
        if (!this._namen.some(function (n) { return n[0] === id; })) id = (this._namen[0] || [''])[0];
        this._id = id;
      }
      d = id ? await gpStatistik(this._hass, id, tage, c) : { meta: null, zeilen: [] };
      this._fehler = null;
    } catch (e) { d = { meta: null, zeilen: [] }; this._fehler = (e && e.message) || String(e); this._holZeit = Date.now() - 540000; }
    if (lauf !== this._lauf) return;
    const blut = c.quelle === 'blutwerte', gibt = d.meta || (blut && !isNaN(parseFloat((this._hass.states[id] || {}).state)));
    this._titel = c.uebungen ? (d.meta ? gpUebung(d.meta) : 'Übung') : c.title || c.name || (d.meta && d.meta.name);
    this.stand = this._fehler ? 'da' : !gibt ? 'nie' : !d.zeilen.length ? (tage ? 'leer' : 'nie') : !blut && d.meta && d.meta.has_sum && !d.zeilen.some(function (z) { return z.change > 0; }) ? 'null' : 'da';
    const fehler = this._fehler;
    GesundheitStatistikCard.prototype.setConfig.call(this, Object.assign({}, c, { entity: id || c.messwert || 'training:', title: this._titel, days: tage }));
    this.vorgeben(this._hass, d.meta || (blut && gibt ? {} : null), d.zeilen, tage);
    if (fehler) { this._fehler = fehler; this._zeichnen(); }
    if (c.uebungen) this._auswahl();
    gpZeigen(this, this.stand === 'da'); gpLeistenNeu();
  }
  _auswahl() {
    const self = this;
    let sel = this.shadowRoot.querySelector('select.uebung');
    if (!sel) {
      sel = document.createElement('select'); sel.className = 'uebung'; sel.setAttribute('aria-label', 'Übung');
      sel.style.cssText = 'font:inherit;font-size:14px;color:var(--primary-text-color);background:var(--card-background-color);border:1px solid var(--divider-color);border-radius:10px;padding:8px 10px;margin-bottom:8px;width:100%';
      sel.addEventListener('change', function () { self._uebung = sel.value; gpMerke('gp-seite-uebung', sel.value); self._holen(); });
      this.shadowRoot.querySelector('.kopf').before(sel);
    }
    sel.innerHTML = this._namen.map(function (n) { return '<option value="' + gpEsc(n[0]) + '"' + (n[0] === self._id ? ' selected' : '') + '>' + gpEsc(n[1]) + '</option>'; }).join('');
  }
}
gpDefinieren('gesundheit-verlauf-card', GesundheitVerlaufCard);

// Hülle für Karten mit eigener Darstellung (Dosisverlauf, Training), die den Zeitraum über zeitraum() bekommen
class GesundheitZeitCard extends HTMLElement {
  setConfig(c) {
    if (!c || !c.karte || !c.karte.type) throw new Error('karte fehlt');
    this._config = c; this._k = null; this.replaceChildren();
    const self = this, name = c.karte.type.replace('custom:', '');
    customElements.whenDefined(name).then(function () {
      if (self._config !== c) return;
      const k = document.createElement(name);
      k.setConfig(c.karte); if (k.zeitraum) k.zeitraum(gpZeit_.tage); if (self._hass) k.hass = self._hass;
      self._k = k; self.style.display = 'block'; self.replaceChildren(k); gpLeistenNeu();
    });
  }
  set hass(h) { this._hass = h; if (this._k) this._k.hass = h; }
  get gruppe() { return this._config && this._config.gruppe; }
  zeitraum(t) { if (this._k && this._k.zeitraum) this._k.zeitraum(t); }
  connectedCallback() { gpZeit_.karten.add(this); this.zeitraum(gpZeit_.tage); gpLeistenNeu(); }
  disconnectedCallback() { gpZeit_.karten.delete(this); }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 'full' }; }
}
gpDefinieren('gesundheit-zeit-card', GesundheitZeitCard);

// Zeitraum für alle Verläufe der Seite und Sprungmarken zu den Bereichen
class GesundheitZeitraumCard extends HTMLElement {
  static getStubConfig() { return { gruppen: [] }; }
  static getConfigForm() { return { schema: [], computeLabel: function () { return ''; } }; }
  setConfig(c) { this._config = c || {}; if (this.shadowRoot) this.zeichnen(); }
  set hass(h) { this._hass = h; if (!this.shadowRoot) this.zeichnen(); }
  getCardSize() { return 2; }
  getGridOptions() { return { columns: 'full' }; }
  connectedCallback() { gpZeit_.leisten.add(this); this._ziel = location.hash.slice(1); this._seit = Date.now(); gpLeistenNeu(); }
  disconnectedCallback() { gpZeit_.leisten.delete(this); }
  _erste(g) {
    return Array.from(gpZeit_.karten).filter(function (k) { return k.gruppe === g && !k.hidden && k.isConnected; })
      .sort(function (a, b) { return a.getBoundingClientRect().top - b.getBoundingClientRect().top; })[0];
  }
  _springe(g, sanft) {
    const k = this._erste(g); if (!k) return;
    k.style.scrollMarginTop = '120px'; // Platz für Kopfleiste und Überschrift
    k.scrollIntoView({ block: 'start', behavior: sanft && !matchMedia('(prefers-reduced-motion:reduce)').matches ? 'smooth' : 'auto' });
  }
  zeichnen() {
    const self = this;
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      this.shadowRoot.addEventListener('click', function (ev) {
        const b = ev.target.closest('button'); if (!b) return;
        if (b.dataset.g) self._springe(b.dataset.g, true); else gpZeitSetzen(Number(b.dataset.t));
      });
    }
    const karten = Array.from(gpZeit_.karten), namen = function (s) { return Array.from(new Set(karten.filter(function (k) { return k.stand === s; }).map(function (k) { return k.titel; }))).map(gpEsc).join(', '); };
    const leer = namen('leer'), nie = namen('nie'), null_ = namen('null');
    const html = '<style>' + GP_KNOPF_CSS + ':host{display:block;container-type:inline-size}.leiste{display:flex;flex-direction:column;gap:10px}.link{font:inherit;background:none;border:0;padding:0;color:var(--primary-text-color);text-decoration:underline;cursor:pointer;min-height:32px}.note{margin:10px 0 0;font-size:13px;color:var(--secondary-text-color)}'
      + '@container (max-width:600px){.gruppen{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:none}.gruppen button{flex:none}.zeiten button{padding:6px 11px}}</style>'
      + '<div class="leiste"><div class="zeit zeiten" role="group" aria-label="Zeitraum">' + GP_ZEITEN.map(function (t) { return '<button data-t="' + t + '" aria-pressed="' + (t === gpZeit_.tage) + '">' + gpZeitraum(t) + '</button>'; }).join('') + '</div>'
      + '<div class="zeit gruppen" role="group" aria-label="Zum Bereich springen">' + (this._config.gruppen || []).filter(function (g) { return self._erste(g.id); }).map(function (g) { return '<button data-g="' + gpEsc(g.id) + '"><ha-icon icon="' + gpEsc(g.icon) + '"></ha-icon>' + gpEsc(g.name) + '</button>'; }).join('') + '</div></div>'
      + (leer || nie || null_ ? '<p class="note">' + (leer ? 'In diesem Zeitraum keine Werte: ' + leer + '. <button class="link" data-t="0">Alles zeigen</button> ' : '') + (null_ ? 'Durchgehend 0: ' + null_ + '. ' : '') + (nie ? 'Noch nie gemessen: ' + nie + '.' : '') + '</p>' : '');
    if (html !== this._html) { this._html = html; this.shadowRoot.innerHTML = html; }
    // Direktlink auf einen Bereich, z. B. /gesundheit-plus/statistik#herz: springen, bis die Diagramme davor geladen sind
    if (this._ziel && this._ziel !== 'alle' && this.isConnected && Date.now() - this._seit < 6000) this._springe(this._ziel);
  }
}
gpDefinieren('gesundheit-zeitraum-card', GesundheitZeitraumCard);

/* ------------------------------------------------------------------ Bereich */
// Ein Bereich der Seiten "Medikamente" und "Körper", wie ihn die Integration gerade liefert. Die gespeicherte Seite
// kennt nur den Namen, deshalb erscheinen neue Medikamente und Messwerte von selbst.
// bereich: Überschrift eines Abschnitts; diagramm: Titel eines Diagramms; ohne: [Überschriften] = alles andere
const gpBereiche = new Set();
let gpSeiten = null, gpSeitenAbo = null;
function gpSeitenLesen(hass) {
  if (!gpSeitenAbo) {
    let warte = null;
    const neu = function () { clearTimeout(warte); warte = setTimeout(function () { gpSeiten = null; gpQuellenZeit = 0; gpBereiche.forEach(function (k) { k.laden(); }); }, 1500); };
    gpSeitenAbo = hass.connection.subscribeMessage(neu, { type: 'gesundheit_plus/dashboard/subscribe' }).catch(function () { gpSeitenAbo = null; });
  }
  if (!gpSeiten) gpSeiten = Promise.all([hass.callWS({ type: 'gesundheit_plus/dashboard' }), hass.callWS({ type: 'gesundheit_plus/quellen' })]).catch(function (e) { gpSeiten = null; throw e; });
  return gpSeiten;
}
class GesundheitBereichCard extends HTMLElement {
  static getConfigForm() {
    return { schema: [{ name: 'bereich', selector: { text: {} } }, { name: 'diagramm', selector: { text: {} } }, { name: 'person', selector: { text: {} } },
      { name: 'seite', selector: { select: { mode: 'dropdown', options: [{ value: 'medikamente', label: 'Medikamente' }, { value: 'koerper', label: 'Körper' }] } } }],
    computeLabel: function (s) { return { bereich: 'Bereich (Überschrift, z. B. Bilanz)', diagramm: 'oder Diagramm (Titel)', person: 'Person (leer = angemeldete)', seite: 'Seite' }[s.name]; } };
  }
  static getStubConfig() { return { seite: 'medikamente', bereich: 'Bilanz' }; }
  get connectedWhileHidden() { return true; }
  set preview(v) { this._edit = !!v; if (this._geladen) this._anwenden(); }
  setConfig(c) { this._config = c || {}; this._sig = null; if (this._hass) this.laden(); }
  set hass(h) { const erst = !this._hass; this._hass = h; if (this._k) this._k.hass = h; if (erst) this.laden(); }
  connectedCallback() { this.style.display = 'block'; gpBereiche.add(this); if (this._hass && this._geladen) this.laden(); }
  disconnectedCallback() { gpBereiche.delete(this); }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 12, min_columns: 6 }; }
  async laden() {
    const c = this._config, lauf = this._lauf = (this._lauf || 0) + 1;
    let karten = [];
    try {
      const r = await gpSeitenLesen(this._hass), personen = r[1].personen, benutzer = (this._hass.user || {}).id;
      const p = personen.find(function (x) { return c.person ? x.name === c.person : x.user_id === benutzer; }) || (personen.length === 1 ? personen[0] : null);
      const view = p && r[0].views.find(function (v) { return c.seite === 'koerper' ? v.path === (p.koerper_seite || '').split('/').pop() : v.icon === 'mdi:pill' && v.title === p.name; });
      const secs = view ? view.sections || [] : [];
      const graph = function (x) { return x.type === 'statistics-graph' || x.type === 'history-graph'; };
      if (c.ohne) secs.filter(function (s) { return c.ohne.indexOf(gpUeberschrift(s)) < 0; }).forEach(function (s) { karten = karten.concat(s.cards.filter(function (x) { return !graph(x); })); });
      else {
        const s = c.diagramm ? null : secs.find(function (x) { return gpUeberschrift(x) === c.bereich; });
        karten = s ? s.cards.filter(function (x) { return !graph(x); }) : c.diagramm ? secs.reduce(function (l, x) { return l.concat(x.cards); }, []).filter(function (x) { return graph(x) && x.title === c.diagramm; }) : [];
      }
      // Diagramm ohne einen einzigen Messwert weglassen
      const st = this._hass.states, wert = function (e) { const z = st[e.entity || e]; return z && z.state !== 'unknown' && z.state !== 'unavailable'; };
      if (c.diagramm) karten = karten.filter(function (x) { return !x.entities || x.entities.some(wert); });
      if (!karten.some(function (x) { return x.type !== 'heading' && x.type !== 'markdown'; })) karten = [];
      this._fehler = '';
    } catch (e) { this._fehler = 'Gesundheit+ antwortet gerade nicht: ' + ((e && e.message) || e); }
    if (lauf !== this._lauf) return;
    this._karten = karten; this._geladen = true;
    await this._anwenden();
  }
  async _anwenden() {
    const da = this._karten.length > 0, c = this._config;
    const zeigen = da ? this._karten : [{ type: 'markdown', content: this._fehler || (c.ohne ? 'Kommt später ein Messwert dazu, erscheint er hier.' : '„' + (c.diagramm || c.bereich) + '“ hat gerade keinen Inhalt.') }];
    gpZeigen(this, da || !!this._fehler);
    const sig = JSON.stringify(zeigen);
    if (sig === this._sig) return;
    this._sig = sig;
    // Halbe Kacheln nebeneinander, alles andere untereinander
    const stapel = [];
    zeigen.forEach(function (x) {
      const halb = x.grid_options && x.grid_options.columns === 6, letzte = stapel[stapel.length - 1];
      if (!halb) stapel.push(x);
      else if (letzte && letzte.type === 'grid') letzte.cards.push(x);
      else stapel.push({ type: 'grid', columns: 2, square: false, cards: [x] });
    });
    const helfer = await window.loadCardHelpers();
    if (sig !== this._sig) return;
    const k = helfer.createCardElement({ type: 'vertical-stack', cards: stapel });
    k.hass = this._hass; this._k = k; this.replaceChildren(k);
  }
}
gpDefinieren('gesundheit-bereich-card', GesundheitBereichCard);

// Protokoll der Wiegungen der Körperwaage mit Löschen einzelner Wiegungen,
// z. B. wenn sich jemand anderes gewogen hat. Der Gewichtseintrag in gesundheit_plus wird mitgelöscht.
class GesundheitWiegungenCard extends HTMLElement {
  static getConfigForm() {
    return { schema: [
      { name: 'title', selector: { text: {} } },
      { name: 'anzahl', selector: { number: { min: 1, max: 100, mode: 'box' } } },
      { name: 'gesundheit', selector: { entity: { integration: 'gesundheit_plus' } } }
    ], computeLabel: function (s) { return { title: 'Überschrift', anzahl: 'Anzahl', gesundheit: 'Gewicht in Gesundheit+ mitlöschen' }[s.name]; } };
  }
  static getStubConfig() { return { title: 'Wiegungen', anzahl: 15 }; }
  setConfig(c) { this._config = c || {}; this._stand = null; if (this._hass) this._laden(); }
  set hass(hass) {
    this._hass = hass;
    const ents = hass.entities || {};
    const z = Object.keys(ents).find(function (e) { return ents[e].platform === 'gesundheit_plus' && ents[e].translation_key === 'waage_zeit'; });
    const stand = z && hass.states[z] ? hass.states[z].state + '|' + hass.states[z].last_updated : 'x';
    if (stand !== this._stand) { this._stand = stand; this._laden(); }
  }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 'full' }; }
  quellenNeu() { /* nur Ziel beim Löschen */ }
  _ziel() { return this._config.gesundheit || gpPerson(this._hass, this, this._config.person).entitaeten.gewicht || null; }
  async _laden() {
    try {
      const r = await gpDienst(this._hass, 'wiegungen', { anzahl: Number(this._config.anzahl) || 15 });
      this._liste = (r.response && r.response.wiegungen) || [];
      this._fehler = '';
    } catch (e) { this._liste = []; this._fehler = 'Wiegungen nicht lesbar (' + (e.message || e.code || e) + ')'; }
    this._zeichnen();
  }
  async _loeschen(w) {
    const wann = new Date(w.zeit).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
    if (!window.confirm('Wiegung vom ' + wann + ' (' + gpZahl(w.gewicht, 2) + ' kg) löschen?\nAuch der Gewichtseintrag in Gesundheit+ wird entfernt.')) return;
    const daten = { id: w.id };
    const ziel = this._ziel();
    if (ziel) daten.gesundheit_entity = ziel;
    try {
      const r = await gpDienst(this._hass, 'wiegung_loeschen', daten);
      this._meldung = 'Gelöscht' + (r.response && r.response.gesundheit ? ' – ' + r.response.gesundheit : '') + '.';
    } catch (e) { this._meldung = 'Fehler: ' + (e.message || e.code || e); }
    this._laden();
  }
  async _zuordnen(w) {
    const daten = { id: w.id, fremd: !w.fremd };
    const ziel = this._ziel();
    if (ziel) daten.gesundheit_entity = ziel;
    try {
      await gpDienst(this._hass, 'wiegung_zuordnen', daten);
      this._meldung = gpZahl(w.gewicht, 2) + ' kg ' + (daten.fremd ? 'zählen nicht mehr.' : 'zählen jetzt mit.');
    } catch (e) { this._meldung = 'Fehler: ' + (e.message || e.code || e); }
    this._laden();
  }
  _zeichnen() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    const self = this;
    const z = function (v, st, e) { return v == null ? '–' : gpZahl(v, st) + (e ? ' ' + e : ''); };
    const zeilen = (this._liste || []).map(function (w, i) {
      const d = new Date(w.zeit);
      const wer = w.fremd ? 'Doch zählen' : 'Zählt nicht';
      return '<tr' + (w.fremd ? ' class="fremd"' : '') + '><td>' + d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + ' ' + gpUhr(w.zeit) + (w.fremd ? '<br><small>zählt nicht</small>' : '') + '</td>'
        + '<td class="r"><b>' + z(w.gewicht, 2) + '</b></td><td class="r">' + z(w.korperfett, 1, '%') + '</td><td class="r">' + z(w.muskelmasse, 1) + '</td><td class="r">' + z(w.korperwasser, 1, '%') + '</td>'
        + '<td class="r"><button class="wer" data-w="' + i + '">' + wer + '</button></td>'
        + '<td class="r"><button data-i="' + i + '" title="Wiegung löschen" aria-label="Wiegung löschen"><ha-icon icon="mdi:delete-outline"></ha-icon></button></td></tr>';
    }).join('');
    this.shadowRoot.innerHTML = '<style>'
      + 'table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:6px 4px;border-bottom:1px solid var(--divider-color);text-align:left}'
      + 'th{font-weight:500;color:var(--secondary-text-color);font-size:12px}.r{text-align:right}'
      + 'button{background:none;border:0;cursor:pointer;color:var(--secondary-text-color);padding:4px;border-radius:50%;min-width:36px;min-height:36px}button:hover{color:var(--error-color);background:var(--secondary-background-color)}'
      + 'button.wer{font:inherit;font-size:12px;border:1px solid var(--divider-color);border-radius:18px;padding:4px 10px}button.wer:hover{color:var(--primary-color)}.fremd td{color:var(--secondary-text-color)}.fremd b{font-weight:400;text-decoration:line-through}'
      + '.note{color:var(--secondary-text-color);font-size:13px;margin:8px 0 0}.box{padding:12px 16px}.box.t{overflow-x:auto}h2{margin:0 0 8px;font-size:18px;font-weight:400}'
      + '</style><ha-card><div class="box t">' + (this._config.title ? '<h2>' + gpEsc(this._config.title) + '</h2>' : '')
      + (this._fehler ? '<p class="note">' + gpEsc(this._fehler) + '</p>'
        : zeilen ? '<table><thead><tr><th>Wann</th><th class="r">kg</th><th class="r">Fett</th><th class="r">Muskel kg</th><th class="r">Wasser</th><th></th><th></th></tr></thead><tbody>' + zeilen + '</tbody></table>'
          : '<p class="note">Noch keine Wiegung. Einfach auf die Waage stellen.</p>')
      + (this._meldung ? '<p class="note">' + gpEsc(this._meldung) + '</p>' : '')
      + '<p class="note">Stimmt eine Wiegung nicht (Besuch, alter Wert), tippe auf „Zählt nicht“. „Doch zählen“ holt sie zurück. Große Sprünge erkennt HA selbst. 🗑 löscht endgültig.</p></div></ha-card>';
    this.shadowRoot.querySelectorAll('button[data-w]').forEach(function (b) {
      b.addEventListener('click', function () { b.disabled = true; self._zuordnen(self._liste[Number(b.dataset.w)]); });
    });
    this.shadowRoot.querySelectorAll('button[data-i]').forEach(function (b) {
      b.addEventListener('click', function () { self._loeschen(self._liste[Number(b.dataset.i)]); });
    });
  }
}
gpDefinieren('gesundheit-wiegungen-card', GesundheitWiegungenCard);

// Protokoll des Blutmessgeräts mit Löschen einzelner Messungen. Der Wert bei der Person wird mitgelöscht.
class GesundheitBlutwerteCard extends HTMLElement {
  static getConfigForm() {
    return { schema: [
      { name: 'title', selector: { text: {} } }, { name: 'person', selector: { text: {} } },
      { name: 'anzahl', selector: { number: { min: 1, max: 100, mode: 'box' } } }
    ], computeLabel: function (s) { return { title: 'Überschrift', person: 'Person (leer = angemeldete)', anzahl: 'Anzahl' }[s.name]; } };
  }
  static getStubConfig() { return { title: 'Messungen', anzahl: 15 }; }
  setConfig(c) { this._config = c || {}; this._stand = null; if (this._hass) this.hass = this._hass; }
  set hass(hass) {
    this._hass = hass;
    const p = gpPerson(hass, this, this._config.person), g = p.entitaeten.messgeraet_gelesen;
    const stand = [p.id, g].concat(GP_BLUT.map(function (b) { return p.entitaeten['blut_' + b[0]]; })).map(function (e) { return e && hass.states[e] ? hass.states[e].last_updated : e; }).join('|');
    if (stand !== this._stand) { this._stand = stand; this._laden(); }
  }
  getCardSize() { return 6; }
  getGridOptions() { return { columns: 'full' }; }
  quellenNeu() { if (this._hass) this.hass = this._hass; }
  async _laden() {
    const p = gpPerson(this._hass, this, this._config.person);
    if (!p.id) { this._liste = []; this._zeichnen(); return; }
    const lauf = this._lauf = (this._lauf || 0) + 1;
    let liste = [], fehler = '';
    try {
      const r = await gpDienst(this._hass, 'blutwerte', { anzahl: Number(this._config.anzahl) || 15, person: p.id });
      liste = (r.response && r.response.blutwerte) || [];
    } catch (e) { fehler = 'Messungen nicht lesbar (' + (e.message || e.code || e) + ')'; }
    if (lauf !== this._lauf) return;
    this._liste = liste; this._fehler = fehler;
    this._zeichnen();
  }
  _wert(w) {
    const b = GP_BLUT.find(function (x) { return x[0] === w.art; });
    if (!b || w.wert == null) return 'Rohwert ' + w.rohwert;
    const f = gpBlutFaktor(this._hass, gpPerson(this._hass, this, this._config.person).entitaeten['blut_' + w.art], w.art);
    return gpZahl(w.wert * f, f === 1 && w.art === 'blood_glucose' ? 0 : b[2]) + ' ' + (f === 1 ? w.einheit : 'mmol/L');
  }
  _zweit(w) {
    if (w.art !== 'blood_glucose' || w.wert == null) return '';
    return this._wert(w).endsWith('mmol/L') ? gpZahl(w.wert, 0) + ' mg/dL' : gpZuckerZweit(w.wert, 'mg/dL');
  }
  _name(w) { const b = GP_BLUT.find(function (x) { return x[0] === w.art; }); return b ? b[1] : 'Unbekannte Messart'; }
  async _loeschen(w) {
    const wann = new Date(w.zeit).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
    if (!window.confirm(this._name(w) + ' vom ' + wann + ' (' + this._wert(w) + ') löschen?\nAuch der Eintrag bei der Person wird entfernt.')) return;
    try { await gpDienst(this._hass, 'blutwert_loeschen', { id: w.id }); this._meldung = 'Gelöscht.'; }
    catch (e) { this._meldung = 'Fehler: ' + (e.message || e.code || e); }
    this._laden();
  }
  _zeichnen() {
    if (!this.shadowRoot) this.attachShadow({ mode: 'open' });
    const self = this;
    const zeilen = (this._liste || []).map(function (w, i) {
      const d = new Date(w.zeit), aus = w.kontrolle ? 'Kontrolle, zählt nicht' : w.uhr_falsch ? 'Uhr am Gerät falsch, zählt nicht' : w.wert == null ? 'zählt nicht' : '';
      const klein = [GP_MAHLZEIT[w.mahlzeit], aus].filter(Boolean).join(', ');
      return '<tr' + (aus ? ' class="aus"' : '') + '><td>' + d.toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' }) + ' ' + gpUhr(w.zeit) + '</td>'
        + '<td>' + gpEsc(this._name(w)) + (klein ? '<br><small>' + gpEsc(klein) + '</small>' : '') + '</td><td class="r"><b>' + gpEsc(this._wert(w)) + '</b>' + (this._zweit(w) ? '<br><small>' + gpEsc(this._zweit(w)) + '</small>' : '') + '</td>'
        + '<td class="r"><button data-i="' + i + '" title="Messung löschen" aria-label="Messung löschen"><ha-icon icon="mdi:delete-outline"></ha-icon></button></td></tr>';
    }, this).join('');
    this.shadowRoot.innerHTML = '<style>'
      + 'table{width:100%;border-collapse:collapse;font-size:14px}th,td{padding:6px 4px;border-bottom:1px solid var(--divider-color);text-align:left}'
      + 'th{font-weight:500;color:var(--secondary-text-color);font-size:12px}.r{text-align:right}td b{white-space:nowrap}small{color:var(--secondary-text-color)}'
      + 'button{background:none;border:0;cursor:pointer;color:var(--secondary-text-color);padding:4px;border-radius:50%;min-width:36px;min-height:36px}button:hover{color:var(--error-color);background:var(--secondary-background-color)}'
      + '.aus td{color:var(--secondary-text-color)}.aus b{font-weight:400;text-decoration:line-through}'
      + '.note{color:var(--secondary-text-color);font-size:13px;margin:8px 0 0}.box{padding:12px 16px;overflow-x:auto}h2{margin:0 0 8px;font-size:18px;font-weight:400}'
      + '</style><ha-card><div class="box">' + (this._config.title ? '<h2>' + gpEsc(this._config.title) + '</h2>' : '')
      + (this._fehler ? '<p class="note">' + gpEsc(this._fehler) + '</p>'
        : zeilen ? '<table><thead><tr><th>Wann</th><th>Messung</th><th class="r">Wert</th><th></th></tr></thead><tbody>' + zeilen + '</tbody></table>'
          : '<p class="note">Noch keine Messung vom Gerät.</p>')
      + (this._meldung ? '<p class="note">' + gpEsc(this._meldung) + '</p>' : '')
      + '<p class="note">Von Hand eingetragene Werte stehen nur im Verlauf. 🗑 löscht endgültig, auch bei der Person.</p></div></ha-card>';
    this.shadowRoot.querySelectorAll('button[data-i]').forEach(function (b) {
      b.addEventListener('click', function () { self._loeschen(self._liste[Number(b.dataset.i)]); });
    });
  }
}
gpDefinieren('gesundheit-blutwerte-card', GesundheitBlutwerteCard);

// Kachel wie die von Home Assistant, aber mit beiden Einheiten für Blutzucker
class GesundheitBlutzuckerCard extends HTMLElement {
  static getConfigForm() {
    return { schema: [{ name: 'entity', selector: { entity: { domain: 'sensor' } } }, { name: 'name', selector: { text: {} } }],
      computeLabel: function (s) { return { entity: 'Entität', name: 'Name' }[s.name]; } };
  }
  static getStubConfig(hass) {
    return { entity: Object.keys(hass.states).find(function (e) { return e.indexOf('sensor.') === 0 && hass.states[e].attributes.device_class === 'blood_glucose_concentration'; }) || '' };
  }
  setConfig(c) { if (!c || !(c.entity || c.messwert)) throw new Error('Bitte eine Entität wählen'); this._config = c; this._st = undefined; if (this._hass) this.hass = this._hass; }
  set hass(hass) {
    this._hass = hass;
    const id = this._id = gpMesswert(hass, this, this._config), st = hass.states[id] || null;
    if (!this._config.entity) gpZeigen(this, !!st);
    if (st === this._st) return;
    this._st = st;
    const v = st ? parseFloat(st.state) : NaN, einheit = st ? st.attributes.unit_of_measurement : '', zweit = /blood_glucose|blut_schnitt/.test((this._config.messwert || 'blood_glucose')) ? gpZuckerZweit(v, einheit) : '';
    const text = isFinite(v) ? (einheit === 'mg/dL' || einheit === 'mmol/L' || !hass.formatEntityState ? gpZahl(v, einheit === 'mmol/L' ? 1 : 0) + ' ' + einheit : hass.formatEntityState(st)) : st ? 'Noch kein Wert' : 'Nicht verfügbar';
    if (!this.shadowRoot) {
      this.attachShadow({ mode: 'open' });
      const self = this, auf = function () { self.dispatchEvent(new CustomEvent('hass-more-info', { bubbles: true, composed: true, detail: { entityId: self._id } })); };
      this.addEventListener('click', auf);
      this.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); auf(); } });
    }
    this.shadowRoot.innerHTML = '<style>:host{display:block;height:100%}ha-card{height:100%;min-height:56px;box-sizing:border-box;display:flex;align-items:center;gap:10px;padding:8px 10px;cursor:pointer}'
      + 'ha-card:focus-visible{outline:2px solid var(--primary-color);outline-offset:2px}'
      + '.i{flex:none;width:36px;height:36px;border-radius:50%;display:flex;align-items:center;justify-content:center;color:var(--state-icon-color)}'
      + '.t{min-width:0}.n,.w{overflow:hidden;text-overflow:ellipsis;color:var(--primary-text-color)}.n{font-size:14px;font-weight:500;line-height:20px;white-space:nowrap}.w{font-size:12px;line-height:16px}.w span{white-space:nowrap}</style>'
      + '<ha-card tabindex="0" role="button"><div class="i"><ha-state-icon></ha-state-icon></div><div class="t"><div class="n">' + gpEsc(this._config.name || (st && st.attributes.friendly_name) || id)
      + '</div><div class="w"><span>' + gpEsc(text) + (zweit ? ' ·</span> <span>' + gpEsc(zweit) : '') + '</span></div></div></ha-card>';
    Object.assign(this.shadowRoot.querySelector('ha-state-icon'), { hass: hass, stateObj: st || undefined });
  }
  set preview(v) { this._edit = !!v; if (this._hass) { this._st = undefined; this.hass = this._hass; } }
  get connectedWhileHidden() { return true; }
  quellenNeu() { if (this._hass) this.hass = this._hass; }
  getCardSize() { return 1; }
  getGridOptions() { return { columns: 6, min_columns: 6, rows: 'auto' }; }
}
gpDefinieren('gesundheit-blutzucker-card', GesundheitBlutzuckerCard);

window.customCards = window.customCards || [];
window.customCards.push({ type: 'gesundheit-faellig-card', name: 'Gesundheit: Jetzt fällig', description: 'Fällige Medikamente einnehmen, verschieben, pausieren; Verpasstes nachtragen' });
window.customCards.push({ type: 'gesundheit-medikamente-card', name: 'Gesundheit: Medikamente', description: 'Eine Zeile je Medikament mit nächster Einnahme, Dosis ändern und Absetzen' });
window.customCards.push({ type: 'gesundheit-plan-card', name: 'Gesundheit: Medikationsplan', description: 'Plan zum Ansehen, Drucken und als PDF' });
window.customCards.push({ type: 'gesundheit-koerper-card', name: 'Gesundheit: Übersicht (alles in einer Karte)', description: 'Gesundheits-Dashboard mit Körperkarte, Medikation und Vitalwerten; Regionen mit einstellbaren Aktionen' });
window.customCards.push({ type: 'gesundheit-statistik-card', name: 'Gesundheit: Statistik', description: 'Langzeitstatistik mit aktuellem Wert, Veränderung, Spanne, farbigen Zonen und Tabelle' });
window.customCards.push({ type: 'gesundheit-statistik-seite', name: 'Gesundheit: Statistik-Seite', description: 'Alle Verläufe mit gemeinsamem Zeitraum und Bereichsfilter' });
window.customCards.push({ type: 'gesundheit-wiegungen-card', name: 'Gesundheit: Wiegungen', description: 'Protokoll der Körperwaage mit Löschen einzelner Wiegungen' });
window.customCards.push({ type: 'gesundheit-blutwerte-card', name: 'Gesundheit: Blutwerte', description: 'Protokoll des Blutmessgeräts mit Löschen einzelner Messungen' });
window.customCards.push({ type: 'gesundheit-blutzucker-card', name: 'Gesundheit: Blutzucker', description: 'Blutzucker in mg/dL und mmol/L' });
[['koerperkarte', 'Körperkarte', 'Körper zum Antippen, zeigt Schmerzen je Region'], ['koerperdaten', 'Körperdaten', 'Gewicht, BMI, Waage und Blutwerte'], ['region', 'Ausgewählte Region', 'Werte und Schmerz der angetippten Region eintragen'],
  ['tagebuch', 'Schmerz-Tagebuch', 'Verlauf und Tage'], ['vitalwerte', 'Vitalwerte', 'Puls, Blutdruck, Schlaf, Schritte vom Handy'], ['bedarf', 'Bei Bedarf', 'Bedarfsmedikamente mit einem Tippen eintragen'],
  ['zeitraum', 'Zeitraum', 'Zeitraum für alle Verläufe der Seite'], ['verlauf', 'Verlauf', 'Diagramm, das dem Zeitraum der Seite folgt'], ['bereich', 'Bereich', 'Fertiger Bereich der Seiten Medikamente und Körper, immer aktuell']].forEach(function (k) {
  window.customCards.push({ type: 'gesundheit-' + k[0] + '-card', name: 'Gesundheit: ' + k[1], description: k[2] });
});
console.info('Gesundheit+ ' + GP_VERSION + ' geladen');
