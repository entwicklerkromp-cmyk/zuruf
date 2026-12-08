/* Verbindung zum Supabase-Projekt "zuruf".
   Beides ist öffentlich vorgesehen: Die Zugriffsregeln der Datenbank schützen die Daten, nicht der Schlüssel.
   Niemals hier den "secret"- oder "service_role"-Schlüssel eintragen. */
window.ZURUF_CONFIG = {
  url: 'https://cjnibtpvbpgfkcgdqqwe.supabase.co',
  key: 'sb_publishable_Et4tYWCcjRGqvaxtQndv6Q_YbsVVtZT',
  // Gesprächs-Server (Vermittler zu Deepslate auf dem Hetzner-Server). Am PC (localhost) der lokale Testserver.
  gespraechUrl: /^(localhost|127\.0\.0\.1)$/.test(location.hostname) ? 'ws://localhost:8080/gespraech' : 'wss://gespraech.kromp-ai.com/gespraech'
};
