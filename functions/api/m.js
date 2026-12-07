/* POST /api/m : compteur d'utilisation anonyme (envoyé par navigator.sendBeacon).
   Répond TOUJOURS 204, ne journalise rien. Toute la logique est dans
   functions/_compteur.js (testée par tests/compteur.mjs). */
import { traiterMesure } from "../_compteur.js";

export async function onRequestPost({ request, env }) {
  await traiterMesure(request, env && env.DB);
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
