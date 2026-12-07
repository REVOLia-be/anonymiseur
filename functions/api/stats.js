/* GET /api/stats?mois=AAAA-MM : totaux du compteur, protégés par la clé secrète
   STATS_CLE (Authorization: Bearer …). Voir DEPLOY.md. */
import { traiterStats } from "../_compteur.js";

export function onRequestGet({ request, env }) {
  return traiterStats(request, env);
}
