/**
 * Cloudflare Worker cron - jedini raspored koji zove /api/cron/tick.
 *
 * Zasto ne GitHub Actions: GitHub gasi zakazane workflowe nakon 60 dana bez
 * commita u repozitoriju (`disabled_inactivity`). Tako je u listopadu 2026.
 * stao sync rasporeda i utakmica je ostala na placeholderu od 12:00. Cloudflare
 * cron trigger nema to ogranicenje i besplatan je.
 *
 * Tick ide jednom na sat. Endpoint sam odlucuje sto je na redu; sat je dovoljno
 * gust da uhvati podsjetnik (60 min prije pocetka) i prozor rezultata (105-300
 * min nakon pocetka).
 *
 * Postavljanje (iz mape worker/):
 *   1. npx wrangler login
 *   2. npx wrangler secret put CRON_SECRET   (ista vrijednost kao na Vercelu)
 *   3. npx wrangler deploy
 *
 * Rucno okidanje: GitHub workflow "Cron tick" (workflow_dispatch).
 */
export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(tick(env));
  },

  // Namjerno ne okida tick: URL workera je javan, a odgovor endpointa ne smije
  // zavrsiti kod bilo koga tko ga pogodi.
  async fetch() {
    return new Response('hajpogodi-cron', { status: 200 });
  },
};

async function tick(env) {
  if (!env.APP_URL || !env.CRON_SECRET) {
    console.error('APP_URL ili CRON_SECRET nisu postavljeni');
    return;
  }

  try {
    const response = await fetch(`${env.APP_URL}/api/cron/tick`, {
      method: 'POST',
      headers: { 'x-cron-secret': env.CRON_SECRET },
    });

    // Samo status: detalji su u logu aplikacije na Vercelu.
    console.log(`cron tick: HTTP ${response.status}`);
  } catch (error) {
    console.error('cron tick nije uspio', error);
  }
}
