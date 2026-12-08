/* Zuruf Gespräch: wandelt das Mikrofon in 16 kHz, 16 bit, mono um und schickt es in 40-ms-Paketen an die Seite.
   Läuft als AudioWorklet (eigener Audio-Thread). sampleRate ist die Rate des AudioContext (meist 48000). */
class ZurufMikro extends AudioWorkletProcessor {
  constructor(options) {
    super();
    var ziel = (options && options.processorOptions && options.processorOptions.zielRate) || 16000;
    this.verhaeltnis = sampleRate / ziel;     // z. B. 3 bei 48 kHz
    this.phase = 0; this.summe = 0; this.anzahl = 0;
    this.paket = new Int16Array(Math.round(ziel * 0.04));   // 40 ms
    this.pos = 0;
    this.aktiv = true;
    var self = this;
    this.port.onmessage = function (e) { if (e.data === 'stopp') { self.aktiv = false; } };
  }
  process(inputs) {
    var kanal = inputs[0] && inputs[0][0];
    if (!kanal) { return this.aktiv; }
    for (var i = 0; i < kanal.length; i++) {
      // Mittelwert über das Fenster als einfacher Tiefpass, dann ein Wert pro Zielabtastung
      this.summe += kanal[i]; this.anzahl++; this.phase += 1;
      if (this.phase >= this.verhaeltnis) {
        this.phase -= this.verhaeltnis;
        var x = this.summe / this.anzahl;
        this.summe = 0; this.anzahl = 0;
        x = x < -1 ? -1 : x > 1 ? 1 : x;
        this.paket[this.pos++] = x < 0 ? x * 0x8000 : x * 0x7fff;
        if (this.pos === this.paket.length) {
          var raus = this.paket.slice(0);
          this.port.postMessage(raus.buffer, [raus.buffer]);
          this.pos = 0;
        }
      }
    }
    return this.aktiv;
  }
}
registerProcessor('zuruf-mikro', ZurufMikro);
