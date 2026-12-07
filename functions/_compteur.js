/* Compteur d'utilisation anonyme : logique PURE (sans Cloudflare, sans DOM).
   Importée par functions/api/m.js et functions/api/stats.js, et par Node
   (tests/compteur.mjs).

   Le préfixe « _ » et l'absence d'export `onRequest*` font que Pages n'en
   fait pas une route.

   Règle d'or : ce module ne manipule JAMAIS de contenu, de nom de fichier,
   de valeur détectée, d'adresse IP ni d'en-tête. Il ne connaît que quatre
   champs, tous issus de listes blanches : jour, evenement, format, source. */

export const TAILLE_MAX_CORPS = 300;                       // octets
export const SITE = "anonymiseur.revolia.be";
export const EVENEMENTS = ["visite", "document", "resultat"];
export const FORMATS = {
  document: ["pdf", "scan", "docx", "image", "texte"],
  resultat: ["telechargement", "copie"],
};
const RE_PAGES_DEV = /^([a-z0-9-]+\.)*anonymiseur\.pages\.dev$/;
const RE_SRC = /^[a-z0-9][a-z0-9-]{0,31}$/;
const RE_HOTE = /^[a-z0-9.-]{1,64}$/;
const RE_MOIS = /^(\d{4})-(0[1-9]|1[0-2])$/;

/* L'en-tête Origin doit être celui du site (ou de ses prévisualisations). */
export function origineAutorisee(origin) {
  if (typeof origin !== "string") return false;
  if (origin === "https://" + SITE) return true;
  const m = /^https:\/\/([^/:]+)$/.exec(origin);
  return !!m && RE_PAGES_DEV.test(m[1]);
}

function hoteExclu(hote) {
  return hote === SITE || RE_PAGES_DEV.test(hote);
}

/* Provenance d'une visite : paramètre de lien, sinon site d'origine, sinon direct.
   Tout ce qui ne passe pas la liste blanche devient « direct ». */
export function normaliserSource(src, ref) {
  if (typeof src === "string") {
    const s = src.toLowerCase();
    if (RE_SRC.test(s)) return "src:" + s;
  }
  if (typeof ref === "string") {
    let h = ref.toLowerCase();
    if (h.startsWith("www.")) h = h.slice(4);
    if (RE_HOTE.test(h) && !hoteExclu(h)) return "ref:" + h;
  }
  return "direct";
}

export function jourUtc(date) {
  return date.toISOString().slice(0, 10);
}

/* Corps JSON reçu → { jour, evenement, format, source }, ou null (à ignorer).
   Champs lus : e (événement), f (format), src, ref. Tout autre champ est ignoré. */
export function construireEcriture(corps, maintenant) {
  let o;
  try { o = JSON.parse(corps); } catch (_) { return null; }
  if (!o || typeof o !== "object" || Array.isArray(o)) return null;
  const evenement = o.e;
  if (!EVENEMENTS.includes(evenement)) return null;
  let format = "";
  let source = "";
  if (evenement === "visite") {
    source = normaliserSource(o.src, o.ref);
  } else if (!FORMATS[evenement].includes(o.f)) {
    return null;
  } else {
    format = o.f;
  }
  return { jour: jourUtc(maintenant), evenement, format, source };
}

export const SQL_INCREMENT =
  "INSERT INTO compteurs (jour, evenement, format, source, n) VALUES (?1, ?2, ?3, ?4, 1) " +
  "ON CONFLICT (jour, evenement, format, source) DO UPDATE SET n = n + 1";

export async function ecrire(db, e) {
  await db.prepare(SQL_INCREMENT).bind(e.jour, e.evenement, e.format, e.source).run();
}

/* Lit au plus `max` octets : au-delà, on renvoie null sans lire le reste. */
export async function lireCorps(request, max = TAILLE_MAX_CORPS) {
  const declare = request.headers.get("content-length");
  if (declare !== null && Number(declare) > max) return null;
  if (!request.body) return "";
  const lecteur = request.body.getReader();
  const morceaux = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) { try { await lecteur.cancel(); } catch (_) {} return null; }
    morceaux.push(value);
  }
  const tout = new Uint8Array(total);
  let pos = 0;
  for (const m of morceaux) { tout.set(m, pos); pos += m.byteLength; }
  return new TextDecoder().decode(tout);
}

/* Traitement complet d'un POST /api/m. Ne lève jamais, n'écrit que si tout est valide. */
export async function traiterMesure(request, db, maintenant = new Date()) {
  try {
    if (!db) return;
    if (!origineAutorisee(request.headers.get("origin"))) return;
    const corps = await lireCorps(request);
    if (corps === null) return;
    const e = construireEcriture(corps, maintenant);
    if (e) await ecrire(db, e);
  } catch (_) { /* on n'expose rien et on ne journalise rien */ }
}

/* ---------- statistiques ---------- */

export function moisPrecedent(mois) {
  const [a, m] = mois.split("-").map(Number);
  const d = new Date(Date.UTC(a, m - 2, 1));
  return d.toISOString().slice(0, 7);
}

/* Mois par défaut : le mois précédent, en UTC. */
export function moisParDefaut(maintenant = new Date()) {
  return moisPrecedent(maintenant.toISOString().slice(0, 7));
}

export function moisValide(mois) {
  return typeof mois === "string" && RE_MOIS.test(mois);
}

/* Bornes [debut, fin[ sur la colonne `jour` (texte AAAA-MM-JJ). */
export function bornesMois(mois) {
  const [a, m] = mois.split("-").map(Number);
  const fin = new Date(Date.UTC(a, m, 1)).toISOString().slice(0, 10);
  return [mois + "-01", fin];
}

export const SQL_TOTAUX =
  "SELECT evenement, format, SUM(n) AS n FROM compteurs WHERE jour >= ?1 AND jour < ?2 GROUP BY evenement, format";
export const SQL_SOURCES =
  "SELECT source, SUM(n) AS n FROM compteurs WHERE evenement = 'visite' AND jour >= ?1 AND jour < ?2 " +
  "GROUP BY source ORDER BY n DESC, source ASC LIMIT 10";

function resumer(lignes) {
  const r = {
    visites: 0,
    documents: { pdf: 0, scan: 0, docx: 0, image: 0, texte: 0, total: 0 },
    resultats: { telechargement: 0, copie: 0 },
  };
  for (const l of lignes || []) {
    const n = Number(l.n) || 0;
    if (l.evenement === "visite") r.visites += n;
    else if (l.evenement === "document" && FORMATS.document.includes(l.format)) {
      r.documents[l.format] += n; r.documents.total += n;
    } else if (l.evenement === "resultat" && FORMATS.resultat.includes(l.format)) r.resultats[l.format] += n;
  }
  return r;
}

/* Lignes de la base → JSON de /api/stats. */
export function construireStats(mois, lignes, sources, lignesPrecedent) {
  const c = resumer(lignes);
  const p = resumer(lignesPrecedent);
  return {
    mois,
    visites: c.visites,
    documents: c.documents,
    resultats: c.resultats,
    sources: (sources || []).slice(0, 10).map((s) => ({ source: s.source, n: Number(s.n) || 0 })),
    mois_precedent: { visites: p.visites, documents: p.documents.total },
  };
}

export async function lireStats(db, mois) {
  const [d, f] = bornesMois(mois);
  const [pd, pf] = bornesMois(moisPrecedent(mois));
  const [a, s, p] = await Promise.all([
    db.prepare(SQL_TOTAUX).bind(d, f).all(),
    db.prepare(SQL_SOURCES).bind(d, f).all(),
    db.prepare(SQL_TOTAUX).bind(pd, pf).all(),
  ]);
  return construireStats(mois, a.results, s.results, p.results);
}

/* Comparaison en temps constant : on compare les empreintes SHA-256, de
   longueur fixe, donc ni le contenu ni la longueur de la clé ne se devinent. */
export async function clesEgales(fournie, attendue) {
  const enc = new TextEncoder();
  const [a, b] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(String(fournie))),
    crypto.subtle.digest("SHA-256", enc.encode(String(attendue))),
  ]);
  const x = new Uint8Array(a), y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

const ENTETES_JSON = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };

/* Traitement complet d'un GET /api/stats. */
export async function traiterStats(request, env, maintenant = new Date()) {
  const rep = (corps, status) => new Response(JSON.stringify(corps), { status, headers: ENTETES_JSON });
  const cle = env && env.STATS_CLE;
  if (!cle) return rep({ erreur: "statistiques non configurées" }, 503);
  const m = /^Bearer (.+)$/i.exec(request.headers.get("authorization") || "");
  if (!m || !(await clesEgales(m[1], cle))) return rep({ erreur: "non autorisé" }, 401);
  const demande = new URL(request.url).searchParams.get("mois");
  if (demande !== null && !moisValide(demande)) return rep({ erreur: "paramètre mois invalide (AAAA-MM)" }, 400);
  if (!env.DB) return rep({ erreur: "base indisponible" }, 503);
  try {
    return rep(await lireStats(env.DB, demande || moisParDefaut(maintenant)), 200);
  } catch (_) {
    return rep({ erreur: "erreur interne" }, 500);
  }
}
