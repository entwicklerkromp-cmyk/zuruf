/* Zuruf "Gespräch": freies Sprach-Gespräch mit der KI über den Vermittler (Hetzner) zu Deepslate.
   Ton geht als PCM 16 kHz über eine WebSocket-Verbindung. Gespeichert wird nur auf ausdrücklichen
   Sprachbefehl; die Bestätigung kommt erst, wenn Supabase den Eintrag hat.
   Kein Gesprächsinhalt wird auf dem Gerät gespeichert. */
(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var CFG = window.ZURUF_CONFIG || {};
  var ADRESSE = CFG.gespraechUrl;
  var knopf = $('b-gespraech');
  var unterstuetzt = !!(window.WebSocket && window.AudioContext && window.AudioWorkletNode && navigator.mediaDevices && navigator.mediaDevices.getUserMedia);
  if (!ADRESSE || !unterstuetzt || !knopf) { return; }
  knopf.hidden = false;

  var ws = null, ctx = null, mikro = null, quelle = null, werk = null, stumm = null, wach = null;
  var ausgang = null, spieler = null;   // Ton läuft über ein Audio-Element (zuverlässiger am Handy als ctx.destination)
  var laeuft = false, bereit = false, vonMirBeendet = false, ausgangsRate = 16000;
  var spielZeit = 0, spielend = [], kiSpricht = false;

  function zeige(name) { if (window.zurufShow) { window.zurufShow(name); } }
  function status(text) { $('talk-status').textContent = text; }
  function hinweis(text) { $('talk-hint').textContent = text; }
  function orb(art) {   // 'still' | 'hoert' | 'spricht'
    var o = $('talk-orb');
    o.classList.toggle('still', art === 'still');
    o.classList.toggle('speaks', art === 'spricht');
  }

  // ---------- Töne vom Gerät selbst (keine Cloud) ----------
  function ton(art) {
    if (!ctx || ctx.state === 'closed') { return; }
    var folgen = { bereit: [[660, 0.09], [880, 0.12]], ok: [[880, 0.08], [1175, 0.16]], fehler: [[300, 0.25]], weg: [[523, 0.12], [392, 0.12], [262, 0.25]] }[art];
    var t = ctx.currentTime + 0.02;
    (folgen || []).forEach(function (f) {
      var o = ctx.createOscillator(), g = ctx.createGain();
      o.frequency.value = f[0]; o.type = 'sine';
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(0.25, t + 0.015);
      g.gain.exponentialRampToValueAtTime(0.0001, t + f[1]);
      o.connect(g); g.connect(ziel());
      o.start(t); o.stop(t + f[1] + 0.02);
      t += f[1] + 0.04;
    });
  }

  // ---------- Wiedergabe der KI-Stimme ----------
  function spiele(arrayBuffer) {
    if (!ctx || ctx.state === 'closed') { return; }
    var pcm = new Int16Array(arrayBuffer);
    if (!pcm.length) { return; }
    var buf = ctx.createBuffer(1, pcm.length, ausgangsRate);
    var kanal = buf.getChannelData(0);
    for (var i = 0; i < pcm.length; i++) { kanal[i] = pcm[i] / 0x8000; }
    var q = ctx.createBufferSource();
    q.buffer = buf; q.connect(ziel());
    var jetzt = ctx.currentTime;
    if (spielZeit < jetzt + 0.03) { spielZeit = jetzt + 0.08; }   // kleiner Puffer gegen Aussetzer
    q.start(spielZeit);
    spielZeit += buf.duration;
    spielend.push(q);
    q.onended = function () {
      var k = spielend.indexOf(q); if (k > -1) { spielend.splice(k, 1); }
      if (!spielend.length && !kiSpricht && laeuft && bereit) { zuhoeren(); }
    };
  }
  function leeren() {
    spielend.forEach(function (q) { try { q.onended = null; q.stop(); } catch (e) { /* schon zu Ende */ } });
    spielend = []; spielZeit = 0;
  }
  function zuhoeren() { status('Ich höre zu'); orb('hoert'); }
  function ziel() { return ausgang || ctx.destination; }

  // ---------- Ton freischalten und prüfen ----------
  function tonAn() {
    if (ctx && ctx.state === 'suspended') { ctx.resume().then(diagnose, diagnose); }
    if (spieler && spieler.paused) { var p = spieler.play(); if (p && p.then) { p.then(diagnose, diagnose); } }
    diagnose();
  }
  function diagnose() {
    var d = $('talk-diag'); if (!d) { return; }
    if (!ctx) { d.textContent = ''; return; }
    var ok = ctx.state === 'running' && (!spieler || !spieler.paused);
    d.textContent = 'Ton: ' + ctx.state + (spieler ? (spieler.paused ? ' · Wiedergabe angehalten' : ' · Wiedergabe läuft') : '') + ' · ' + ctx.sampleRate + ' Hz';
    if (!ok && laeuft) { hinweis('Der Ton ist blockiert. Tippe einmal auf den Kreis.'); }
  }

  // ---------- Bildschirm an lassen ----------
  function wachHalten() {
    if (!('wakeLock' in navigator) || !laeuft) { return; }
    navigator.wakeLock.request('screen').then(function (w) { wach = w; }, function () { /* nicht erlaubt */ });
  }
  document.addEventListener('visibilitychange', function () { if (document.visibilityState === 'visible' && laeuft && !wach) { wachHalten(); } });

  // ---------- Ausweis erneuern (Supabase erneuert ihn etwa stündlich) ----------
  if (window.zuruf && window.zuruf.sb) {
    window.zuruf.sb.auth.onAuthStateChange(function (ereignis, sitzung) {
      if (ereignis === 'TOKEN_REFRESHED' && laeuft && ws && ws.readyState === 1 && sitzung) {
        ws.send(JSON.stringify({ typ: 'ausweis', token: sitzung.access_token }));
      }
    });
  }

  // ---------- Nachrichten vom Vermittler ----------
  var GRUENDE = {
    stille: 'Beendet nach 10 Minuten Stille.', zeit_um: 'Beendet: Höchstdauer erreicht.', ersetzt: 'Auf einem anderen Gerät neu gestartet.',
    anmeldung_abgelehnt: 'Anmeldung abgelehnt. Bitte neu anmelden.', ki_abgelehnt: 'Die Sprach-KI hat die Verbindung abgelehnt.',
    ki_fehler: 'Die Sprach-KI hat einen Fehler gemeldet.', ki_getrennt: 'Die Sprach-KI hat die Verbindung getrennt.', server_stopp: 'Der Server wurde neu gestartet.'
  };
  function nachricht(m) {
    switch (m.typ) {
      case 'bereit':
        bereit = true; ausgangsRate = m.ausgangsRate || 16000;
        tonAn();
        ton('bereit'); zuhoeren();
        hinweis('Sag zum Beispiel „Speichere diese Idee“ oder „Leg eine Aufgabe an“. Der Bildschirm bleibt an, solange das Gespräch läuft.');
        break;
      case 'spricht': kiSpricht = true; status('Spricht …'); orb('spricht'); break;
      case 'antwort_ende': kiSpricht = false; if (!spielend.length) { zuhoeren(); } break;
      case 'leeren': leeren(); kiSpricht = false; zuhoeren(); break;
      case 'speichert': status('Speichere …'); break;
      case 'gespeichert': {
        ton('ok');
        if (!kiSpricht) { zuhoeren(); }
        var li = document.createElement('li');
        li.innerHTML = '<svg class="i"><use href="#i-check"/></svg>';
        var datum = /^\d{4}-\d{2}-\d{2}$/.test(m.faellig_am || '') ? ' · fällig ' + m.faellig_am.slice(8, 10) + '.' + m.faellig_am.slice(5, 7) + '.' : '';
        li.appendChild(document.createTextNode((m.art === 'aufgabe' ? 'Aufgabe: ' : 'Idee: ') + (m.titel || '') + datum));
        $('talk-saved').appendChild(li);
        if (window.zuruf && window.zuruf.lade) { setTimeout(window.zuruf.lade, 0); }
        break;
      }
      case 'nicht_gespeichert': ton('fehler'); if (!kiSpricht) { zuhoeren(); } hinweis('Speichern hat nicht geklappt. Sag „nochmal speichern“.'); break;
      case 'fehler': hinweis(m.text || 'Fehler.'); break;
      case 'ende':
        if (!vonMirBeendet) { aufraeumen(GRUENDE[m.grund] || 'Gespräch beendet.'); }
        break;
    }
  }

  // ---------- Start und Ende ----------
  function starte() {
    var sitzung = window.zuruf && window.zuruf.session;
    if (!sitzung) { return; }
    if (laeuft) { zeige('talk'); return; }
    laeuft = true; bereit = false; vonMirBeendet = false; kiSpricht = false;
    $('talk-saved').textContent = '';
    $('b-talk-end').textContent = 'Beenden';
    $('b-talk-again').hidden = true;
    status('Verbinde …'); orb('still');
    hinweis('Der Bildschirm bleibt an, solange das Gespräch läuft.');
    zeige('talk');
    wachHalten();

    try { ctx = new AudioContext({ latencyHint: 'interactive' }); } catch (e) { return aufraeumen('Ton lässt sich nicht starten.'); }
    // Wiedergabe über ein Audio-Element; play() muss noch innerhalb des Tipps passieren.
    try {
      ausgang = ctx.createMediaStreamDestination();
      spieler = new Audio(); spieler.autoplay = true; spieler.srcObject = ausgang.stream;
    } catch (e) { ausgang = null; spieler = null; }
    tonAn();
    var version = (document.querySelector('script[src^="gespraech.js"]') || {}).src || '';
    var v = (version.split('?')[1] || '');
    Promise.all([
      ctx.audioWorklet.addModule('gespraech-worklet.js' + (v ? '?' + v : '')),
      navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } })
    ]).then(function (r) {
      if (!laeuft) { r[1].getTracks().forEach(function (t) { t.stop(); }); return; }
      mikro = r[1];
      quelle = ctx.createMediaStreamSource(mikro);
      werk = new AudioWorkletNode(ctx, 'zuruf-mikro', { processorOptions: { zielRate: 16000 } });
      stumm = ctx.createGain(); stumm.gain.value = 0;
      quelle.connect(werk); werk.connect(stumm); stumm.connect(ctx.destination);
      werk.port.onmessage = function (e) { if (bereit && ws && ws.readyState === 1) { ws.send(e.data); } };
      tonAn();
      verbinde(sitzung.access_token);
    }, function (err) {
      aufraeumen(err && err.name === 'NotAllowedError' ? 'Mikrofon nicht erlaubt. Bitte in den Browser-Einstellungen freigeben.' : 'Mikrofon lässt sich nicht öffnen.');
    });
  }

  function verbinde(token) {
    try { ws = new WebSocket(ADRESSE); } catch (e) { return aufraeumen('Server-Adresse ungültig.'); }
    ws.binaryType = 'arraybuffer';
    ws.onopen = function () { ws.send(JSON.stringify({ typ: 'start', token: token })); };
    ws.onmessage = function (e) {
      if (typeof e.data === 'string') { var m; try { m = JSON.parse(e.data); } catch (x) { return; } nachricht(m); }
      else { spiele(e.data); }
    };
    ws.onclose = function () { if (laeuft && !vonMirBeendet) { aufraeumen(bereit ? 'Verbindung weg.' : 'Keine Verbindung zum Gesprächs-Server.'); } };
  }

  /** Alles stoppen. text = Grund für die Anzeige (leer = Peter hat beendet). */
  function aufraeumen(text) {
    var warLaufend = laeuft;
    laeuft = false; bereit = false; kiSpricht = false;
    if (text && warLaufend) { ton('weg'); }
    if (ws) { try { if (ws.readyState === 1) { ws.send(JSON.stringify({ typ: 'ende' })); } ws.close(1000); } catch (e) { /* egal */ } ws = null; }
    if (werk) { try { werk.port.postMessage('stopp'); werk.disconnect(); } catch (e) { /* egal */ } werk = null; }
    if (quelle) { try { quelle.disconnect(); } catch (e) { /* egal */ } quelle = null; }
    if (mikro) { mikro.getTracks().forEach(function (t) { t.stop(); }); mikro = null; }
    leeren();
    var c = ctx; ctx = null;
    if (c) { setTimeout(function () { try { c.close(); } catch (e) { /* egal */ } }, text ? 900 : 0); }   // Ton "weg" noch ausspielen
    if (wach) { try { wach.release(); } catch (e) { /* egal */ } wach = null; }
    var sp = spieler; spieler = null; ausgang = null;
    if (sp) { setTimeout(function () { try { sp.pause(); sp.srcObject = null; } catch (e) { /* egal */ } }, text ? 900 : 0); }
    orb('still');
    if (text) {
      status('Gespräch beendet'); hinweis(text);
      $('b-talk-end').textContent = 'Schließen';
      $('b-talk-again').hidden = false;
    }
  }

  knopf.addEventListener('click', starte);
  $('b-talk-end').addEventListener('click', function () {
    if (laeuft) { vonMirBeendet = true; aufraeumen(''); }
    zeige('home');
  });
  $('b-talk-again').addEventListener('click', function () { starte(); });
  $('talk-orb').addEventListener('click', function () { if (laeuft) { tonAn(); ton('bereit'); } });

  // Ansicht geschlossen (Escape, Zurück): Gespräch sicher beenden, damit das Mikrofon nicht weiterläuft.
  new MutationObserver(function () {
    if (!$('sh-talk').classList.contains('active') && laeuft) { vonMirBeendet = true; aufraeumen(''); }
  }).observe($('sh-talk'), { attributes: true, attributeFilter: ['class'] });
})();
