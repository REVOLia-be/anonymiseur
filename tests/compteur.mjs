/* Test du compteur d'utilisation anonyme (functions/_compteur.js, api/m.js,
   api/stats.js), sous Node, avec une FAUSSE base D1 (prepare/bind/run/first/all).
   Aucune dépendance, aucun réseau. Code de sortie 1 au moindre échec.

   Usage : node compteur.mjs   (depuis tests/, ou de n'importe où) */
import * as C from "../functions/_compteur.js";
import { onRequestPost } from "../functions/api/m.js";
import { onRequestGet } from "../functions/api/stats.js";

let echecs = 0, total = 0;
function ok(cond, msg) { total++; if (!cond) { echecs++; console.log("  ECHEC : " + msg); } }
function egal(a, b, msg) { ok(JSON.stringify(a) === JSON.stringify(b), msg + "  (obtenu " + JSON.stringify(a) + ")"); }

/* ---------- fausse D1 ---------- */
function fauxD1() {
  const lignes = new Map();                     // clé jour|evenement|format|source → n
  const appels = [];                            // { sql, params } de chaque exécution
  const lire = () => [...lignes.entries()].map(([k, n]) => { const [jour, evenement, format, source] = k.split("|"); return { jour, evenement, format, source, n }; });
  const db = {
    lignes, appels,
    prepare(sql) {
      return {
        bind(...params) {
          const exec = () => { appels.push({ sql, params }); };
          return {
            async run() {
              exec();
              if (/^INSERT INTO compteurs/.test(sql)) {
                const [j, e, f, s] = params, k = [j, e, f, s].join("|");
                lignes.set(k, (lignes.get(k) || 0) + 1);
              }
              return { success: true };
            },
            async first() { return (await this.all()).results[0] ?? null; },
            async all() {
              exec();
              const [d, f] = params;
              const dans = lire().filter((l) => l.jour >= d && l.jour < f);
              if (/GROUP BY evenement, format/.test(sql)) {
                const g = new Map();
                for (const l of dans) { const k = l.evenement + "|" + l.format; g.set(k, (g.get(k) || 0) + l.n); }
                return { results: [...g].map(([k, n]) => { const [evenement, format] = k.split("|"); return { evenement, format, n }; }) };
              }
              if (/GROUP BY source/.test(sql)) {
                const g = new Map();
                for (const l of dans.filter((x) => x.evenement === "visite")) g.set(l.source, (g.get(l.source) || 0) + l.n);
                const r = [...g].map(([source, n]) => ({ source, n })).sort((a, b) => b.n - a.n || a.source.localeCompare(b.source));
                return { results: r.slice(0, 10) };
              }
              return { results: [] };
            },
          };
        },
      };
    },
  };
  return db;
}

const SITE = "https://anonymiseur.revolia.be";
const MAINTENANT = new Date("2026-12-07T10:00:00Z");
function post(corps, entetes = {}, origine = SITE) {
  const h = { "content-type": "text/plain;charset=UTF-8", ...(origine ? { origin: origine } : {}), ...entetes };
  return new Request(SITE + "/api/m", { method: "POST", headers: h, body: corps });
}
async function envoyer(db, corps, entetes, origine) {
  const r = await C.traiterMesure(post(corps, entetes, origine), db, MAINTENANT);
  return r;
}

/* ---------- 1. liste blanche ---------- */
console.log("Liste blanche");
{
  const db = fauxD1();
  for (const f of ["pdf", "scan", "docx", "image", "texte"]) await envoyer(db, JSON.stringify({ e: "document", f }));
  for (const f of ["telechargement", "copie"]) await envoyer(db, JSON.stringify({ e: "resultat", f }));
  await envoyer(db, JSON.stringify({ e: "visite" }));
  ok(db.lignes.size === 8, "les 8 combinaisons valides s'écrivent : " + db.lignes.size);

  const refuses = [
    { e: "autre" }, { e: "document" }, { e: "document", f: "xlsx" }, { e: "document", f: "telechargement" },
    { e: "resultat", f: "pdf" }, { e: "resultat" }, { e: "document", f: "PDF" }, { e: 1 }, {}, [], "visite", null,
    { e: "__proto__" }, { e: "toString" },
  ];
  const db2 = fauxD1();
  for (const c of refuses) await envoyer(db2, JSON.stringify(c));
  await envoyer(db2, "pas du json");
  await envoyer(db2, "");
  ok(db2.lignes.size === 0 && db2.appels.length === 0, "les combinaisons hors liste blanche n'écrivent rien : " + db2.appels.length);

  // Un format glissé dans une visite, ou une source dans un document, est ignoré.
  const db3 = fauxD1();
  await envoyer(db3, JSON.stringify({ e: "visite", f: "pdf", src: "x" }));
  await envoyer(db3, JSON.stringify({ e: "document", f: "pdf", src: "x", ref: "exemple.be", nom: "dupont.pdf", n: 12 }));
  egal([...db3.lignes.keys()].sort(), ["2026-12-07|document|pdf|", "2026-12-07|visite||src:x"], "format ignoré pour une visite, source ignorée pour un document");
}

/* ---------- 2. origines ---------- */
console.log("Origines");
{
  const bons = [SITE, "https://abc123.anonymiseur.pages.dev", "https://une-branche.anonymiseur.pages.dev", "https://anonymiseur.pages.dev"];
  const mauvais = [
    null, "", "null", "http://anonymiseur.revolia.be", "https://revolia.be", "https://exemple.org",
    "https://anonymiseur.revolia.be.exemple.org", "https://xanonymiseur.revolia.be", "https://exemple.org/anonymiseur.revolia.be",
    "https://anonymiseur.pages.dev.exemple.org", "https://evil-anonymiseur.pages.dev", "https://anonymiseur.revolia.be:8443",
    "https://anonymiseur.revolia.be/", "https://a.b.anonymiseur.pages.devx",
  ];
  for (const o of bons) { const db = fauxD1(); await envoyer(db, JSON.stringify({ e: "visite" }), {}, o); ok(db.lignes.size === 1, "origine acceptée : " + o); }
  for (const o of mauvais) { const db = fauxD1(); await envoyer(db, JSON.stringify({ e: "visite" }), {}, o); ok(db.lignes.size === 0, "origine refusée : " + o); }
}

/* ---------- 3. normalisation de la source ---------- */
console.log("Source");
{
  const n = C.normaliserSource;
  egal(n("linkedin", undefined), "src:linkedin", "src simple");
  egal(n("Linkedin", undefined), "src:linkedin", "src en majuscules : mis en minuscules");
  egal(n("a", undefined), "src:a", "src d'un caractère");
  egal(n("0-a-1", undefined), "src:0-a-1", "src avec tirets");
  egal(n("a".repeat(32), undefined), "src:" + "a".repeat(32), "src de 32 caractères");
  egal(n("a".repeat(33), undefined), "direct", "src de 33 caractères refusée");
  egal(n("-abc", undefined), "direct", "src qui commence par un tiret");
  egal(n("a_b", undefined), "direct", "src avec tiret bas");
  egal(n("a b", undefined), "direct", "src avec espace");
  egal(n("a@b.be", undefined), "direct", "src avec adresse e-mail");
  egal(n("é", undefined), "direct", "src accentuée");
  egal(n("", undefined), "direct", "src vide");
  egal(n(42, undefined), "direct", "src non texte");
  egal(n("<script>", "exemple.be"), "ref:exemple.be", "src invalide : repli sur le référent");
  egal(n("x", "exemple.be"), "src:x", "src valide prioritaire sur le référent");
  egal(n(undefined, "exemple.be"), "ref:exemple.be", "référent simple");
  egal(n(undefined, "www.exemple.be"), "ref:exemple.be", "« www. » retiré");
  egal(n(undefined, "WWW.Exemple.BE"), "ref:exemple.be", "référent en minuscules");
  egal(n(undefined, "fr.exemple.be"), "ref:fr.exemple.be", "sous-domaine conservé");
  egal(n(undefined, "anonymiseur.revolia.be"), "direct", "le site lui-même est exclu");
  egal(n(undefined, "www.anonymiseur.revolia.be"), "direct", "le site lui-même (www) est exclu");
  egal(n(undefined, "abc.anonymiseur.pages.dev"), "direct", "prévisualisation exclue");
  egal(n(undefined, "anonymiseur.pages.dev"), "direct", "pages.dev exclu");
  egal(n(undefined, "revolia.be"), "ref:revolia.be", "un autre site REVOLia reste un référent");
  egal(n(undefined, "exemple.be/chemin?q=dupont"), "direct", "un chemin ou une requête ne passent pas");
  egal(n(undefined, "https://exemple.be"), "direct", "une adresse complète ne passe pas");
  egal(n(undefined, "exemple.be:8080"), "direct", "un port ne passe pas");
  egal(n(undefined, "a".repeat(65)), "direct", "hôte de plus de 64 caractères");
  egal(n(undefined, "a".repeat(64)), "ref:" + "a".repeat(64), "hôte de 64 caractères");
  egal(n(undefined, ""), "direct", "référent vide");
  egal(n(undefined, undefined), "direct", "rien du tout");
  egal(n(undefined, ["exemple.be"]), "direct", "référent non texte");
}

/* ---------- 4. corps trop long ---------- */
console.log("Taille du corps");
{
  const valide = JSON.stringify({ e: "visite", src: "x" });
  const db = fauxD1();
  const long = JSON.stringify({ e: "visite", src: "x", bourrage: "a".repeat(400) });
  ok(long.length > 300, "corps de test trop long");
  await envoyer(db, long);
  ok(db.lignes.size === 0, "corps de plus de 300 octets ignoré");
  // Sans Content-Length (flux) et avec un faux Content-Length trop court.
  const flux = new Request(SITE + "/api/m", { method: "POST", headers: { origin: SITE }, body: new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(long)); c.close(); } }), duplex: "half" });
  await C.traiterMesure(flux, db, MAINTENANT);
  ok(db.lignes.size === 0, "corps en flux de plus de 300 octets ignoré");
  // Limite exacte : 300 octets passent, 301 non (octets, pas caractères).
  const base = '{"e":"visite","src":"x","z":"'; const fin = '"}';
  const exact = base + "a".repeat(300 - base.length - fin.length) + fin;
  ok(new TextEncoder().encode(exact).length === 300, "corps exact de 300 octets");
  await envoyer(db, exact);
  ok(db.lignes.size === 1, "corps de 300 octets accepté");
  const db2 = fauxD1();
  const accentue = base + "é".repeat(150) + fin;
  await envoyer(db2, accentue);
  ok(db2.lignes.size === 0, "la limite compte des octets, pas des caractères");
  await envoyer(db2, valide);
  ok(db2.lignes.size === 1, "corps normal accepté");
}

/* ---------- 5. incrément ---------- */
console.log("Incrément");
{
  const db = fauxD1();
  for (let i = 0; i < 3; i++) await envoyer(db, JSON.stringify({ e: "document", f: "pdf" }));
  await envoyer(db, JSON.stringify({ e: "visite", src: "linkedin" }));
  await envoyer(db, JSON.stringify({ e: "visite", src: "linkedin" }));
  await envoyer(db, JSON.stringify({ e: "visite", ref: "exemple.be" }));
  egal(db.lignes.get("2026-12-07|document|pdf|"), 3, "3 documents pdf comptés");
  egal(db.lignes.get("2026-12-07|visite||src:linkedin"), 2, "2 visites src:linkedin");
  egal(db.lignes.get("2026-12-07|visite||ref:exemple.be"), 1, "1 visite ref:exemple.be");
  ok(db.appels.every((a) => /ON CONFLICT \(jour, evenement, format, source\) DO UPDATE SET n = n \+ 1/.test(a.sql)), "requête en INSERT … ON CONFLICT DO UPDATE SET n = n + 1");
  // Le jour est la date UTC, pas la date locale.
  const db2 = fauxD1();
  await C.traiterMesure(post(JSON.stringify({ e: "visite" })), db2, new Date("2026-12-31T23:59:59Z"));
  await C.traiterMesure(post(JSON.stringify({ e: "visite" })), db2, new Date("2027-01-01T00:00:00Z"));
  egal([...db2.lignes.keys()].sort(), ["2026-12-31|visite||direct", "2027-01-01|visite||direct"], "jour = date UTC");
}

/* ---------- 6. toujours 204, jamais d'exception ---------- */
console.log("Réponse de /api/m");
{
  const casseDB = { prepare() { throw new Error("base cassée"); } };
  const cas = [
    ["valide", post(JSON.stringify({ e: "visite" })), fauxD1()],
    ["origine refusée", post(JSON.stringify({ e: "visite" }), {}, "https://exemple.org"), fauxD1()],
    ["corps invalide", post("{"), fauxD1()],
    ["base en panne", post(JSON.stringify({ e: "visite" })), casseDB],
    ["sans base", post(JSON.stringify({ e: "visite" })), undefined],
  ];
  for (const [nom, req, db] of cas) {
    const r = await onRequestPost({ request: req, env: { DB: db } });
    ok(r.status === 204, nom + " : 204, obtenu " + r.status);
    ok((await r.text()) === "", nom + " : corps vide");
  }
  const r = await onRequestPost({ request: post("x"), env: undefined });
  ok(r.status === 204, "sans env : 204");
  // Aucune journalisation, même en cas d'erreur.
  const traces = []; const orig = { log: console.log, error: console.error, warn: console.warn, info: console.info, debug: console.debug };
  for (const k of Object.keys(orig)) console[k] = (...a) => traces.push(a);
  await onRequestPost({ request: post(JSON.stringify({ e: "visite" })), env: { DB: casseDB } });
  await onRequestPost({ request: post("{", { "x-forwarded-for": "203.0.113.9" }), env: { DB: fauxD1() } });
  Object.assign(console, orig);
  ok(traces.length === 0, "rien n'est journalisé");
}

/* ---------- 7. ni IP, ni en-tête dans les écritures ---------- */
console.log("Aucune IP, aucun en-tête");
{
  const db = fauxD1();
  const intrus = {
    "cf-connecting-ip": "203.0.113.77", "x-forwarded-for": "198.51.100.5", "x-real-ip": "192.0.2.44",
    "user-agent": "AgentSecret/9.9", cookie: "session=jeton-secret", authorization: "Bearer jeton-secret",
    referer: "https://exemple.org/page-secrete?nom=dupont", "accept-language": "fr-BE", "cf-ipcountry": "BE",
  };
  await envoyer(db, JSON.stringify({ e: "visite", src: "linkedin", ip: "203.0.113.77", ua: "AgentSecret/9.9" }), intrus);
  await envoyer(db, JSON.stringify({ e: "document", f: "docx", nom: "Devis Dupont.docx" }), intrus);
  await envoyer(db, JSON.stringify({ e: "resultat", f: "copie", texte: "Jean Dupont" }), intrus);
  ok(db.appels.length === 3, "trois écritures");
  const tout = JSON.stringify(db.appels);
  for (const motif of ["203.0.113", "198.51.100", "192.0.2.", "AgentSecret", "jeton-secret", "page-secrete", "fr-BE", "Dupont", "dupont", ".docx"]) {
    ok(!tout.includes(motif), "« " + motif + " » absent des écritures");
  }
  ok(db.appels.every((a) => a.params.length === 4), "exactement quatre paramètres par écriture (jour, événement, format, source)");
  ok(db.appels.every((a) => /^\d{4}-\d{2}-\d{2}$/.test(a.params[0])), "le premier paramètre est un jour");
  // Le module ne lit aucun en-tête autre que Origin et Content-Length.
  const lus = [];
  const req = post(JSON.stringify({ e: "visite" }), intrus);
  const get = req.headers.get.bind(req.headers);
  Object.defineProperty(req, "headers", { value: { get: (k) => { lus.push(k.toLowerCase()); return get(k); } } });
  await C.traiterMesure(req, fauxD1(), MAINTENANT);
  egal([...new Set(lus)].sort(), ["content-length", "origin"], "seuls Origin et Content-Length sont lus");
}

/* ---------- 8. stats : authentification ---------- */
console.log("Authentification de /api/stats");
const stat = (entetes, env, query = "") => onRequestGet({ request: new Request(SITE + "/api/stats" + query, { headers: entetes }), env });
{
  const db = fauxD1();
  let r = await stat({}, { DB: db });
  ok(r.status === 503, "STATS_CLE absente : 503, obtenu " + r.status);
  r = await stat({ authorization: "Bearer x" }, { DB: db, STATS_CLE: "" });
  ok(r.status === 503, "STATS_CLE vide : 503");
  r = await stat({}, { DB: db, STATS_CLE: "secret-de-test" });
  ok(r.status === 401, "sans en-tête : 401, obtenu " + r.status);
  for (const h of ["Bearer faux", "Bearer secret-de-tes", "Bearer secret-de-testt", "Bearer ", "secret-de-test", "Basic secret-de-test", "Bearer SECRET-DE-TEST"]) {
    r = await stat({ authorization: h }, { DB: db, STATS_CLE: "secret-de-test" });
    ok(r.status === 401, "clé fausse (" + h + ") : 401, obtenu " + r.status);
  }
  r = await stat({ authorization: "Bearer secret-de-test" }, { DB: db, STATS_CLE: "secret-de-test" });
  ok(r.status === 200, "bonne clé : 200, obtenu " + r.status);
  ok(r.headers.get("cache-control") === "no-store", "Cache-Control: no-store");
  ok(/application\/json/.test(r.headers.get("content-type")), "type JSON");
  r = await stat({}, { DB: db, STATS_CLE: "secret-de-test" });
  ok(r.headers.get("cache-control") === "no-store", "no-store aussi sur les erreurs");
  ok(!(await r.text()).includes("secret-de-test"), "la clé n'est jamais renvoyée");
  ok(await C.clesEgales("a", "a") && !(await C.clesEgales("a", "b")) && !(await C.clesEgales("", "a")), "clesEgales");
}

/* ---------- 9. stats : mois par défaut et contenu ---------- */
console.log("Contenu de /api/stats");
{
  egal(C.moisParDefaut(new Date("2026-12-07T10:00:00Z")), "2026-11", "mois par défaut en décembre : novembre");
  egal(C.moisParDefaut(new Date("2027-01-01T00:00:00Z")), "2026-12", "mois par défaut en janvier : décembre précédent");
  egal(C.moisParDefaut(new Date("2026-03-31T23:59:59Z")), "2026-02", "mois par défaut le 31 mars (UTC)");
  egal(C.moisPrecedent("2027-01"), "2026-12", "mois précédent de janvier");
  egal(C.bornesMois("2026-12"), ["2026-12-01", "2027-01-01"], "bornes de décembre");
  egal(C.bornesMois("2026-02"), ["2026-02-01", "2026-03-01"], "bornes de février");
  ok(C.moisValide("2026-11") && !C.moisValide("2026-13") && !C.moisValide("2026-1") && !C.moisValide("26-11") && !C.moisValide("2026-11-01") && !C.moisValide(null), "moisValide");

  const db = fauxD1();
  const poser = (jour, e, f, s, n) => db.lignes.set([jour, e, f, s].join("|"), n);
  poser("2026-11-01", "visite", "", "direct", 40);
  poser("2026-11-15", "visite", "", "src:linkedin", 25);
  poser("2026-11-30", "visite", "", "ref:exemple.be", 7);
  for (let i = 1; i <= 12; i++) poser("2026-11-10", "visite", "", "src:s" + String(i).padStart(2, "0"), i);
  poser("2026-11-02", "document", "pdf", "", 10); poser("2026-11-03", "document", "scan", "", 4);
  poser("2026-11-04", "document", "docx", "", 6); poser("2026-11-05", "document", "image", "", 2);
  poser("2026-11-06", "document", "texte", "", 8);
  poser("2026-11-07", "resultat", "telechargement", "", 20); poser("2026-11-08", "resultat", "copie", "", 9);
  poser("2026-10-31", "visite", "", "direct", 1000);       // hors mois : octobre (précédent)
  poser("2026-10-15", "document", "pdf", "", 3);
  poser("2026-12-01", "visite", "", "direct", 5000);       // hors mois : décembre
  const visitesNov = 40 + 25 + 7 + (12 * 13) / 2;
  const jm = await (await stat({ authorization: "Bearer k" }, { DB: db, STATS_CLE: "k" }, "?mois=2026-11")).json();
  egal(jm.visites, visitesNov, "visites de novembre");
  egal(jm.documents, { pdf: 10, scan: 4, docx: 6, image: 2, texte: 8, total: 30 }, "documents par format et total");
  egal(jm.resultats, { telechargement: 20, copie: 9 }, "résultats");
  ok(jm.sources.length === 10, "10 sources au plus");
  egal(jm.sources[0], { source: "direct", n: 40 }, "première source");
  egal(jm.sources[1], { source: "src:linkedin", n: 25 }, "deuxième source");
  ok(jm.sources.every((s, i, t) => i === 0 || t[i - 1].n >= s.n), "sources triées par n décroissant");
  egal(jm.mois_precedent, { visites: 1000, documents: 3 }, "mois précédent : visites et documents");
  egal(Object.keys(jm).sort(), ["documents", "mois", "mois_precedent", "resultats", "sources", "visites"], "clés du JSON");
  const vide = await C.lireStats(fauxD1(), "2026-11");
  egal(vide, { mois: "2026-11", visites: 0, documents: { pdf: 0, scan: 0, docx: 0, image: 0, texte: 0, total: 0 }, resultats: { telechargement: 0, copie: 0 }, sources: [], mois_precedent: { visites: 0, documents: 0 } }, "base vide : zéros");
  // Mois par défaut au moment de l'appel, avec une horloge injectée.
  const r2 = await C.traiterStats(new Request(SITE + "/api/stats", { headers: { authorization: "Bearer k" } }), { DB: fauxD1(), STATS_CLE: "k" }, new Date("2026-12-07T10:00:00Z"));
  egal((await r2.json()).mois, "2026-11", "mois par défaut le 7 décembre 2026");
  for (const q of ["?mois=2026-13", "?mois=abc", "?mois=2026-11-01", "?mois="]) {
    const e = await stat({ authorization: "Bearer k" }, { DB: fauxD1(), STATS_CLE: "k" }, q);
    ok(e.status === 400, "mois invalide " + q + " : 400, obtenu " + e.status);
  }
  const panne = await stat({ authorization: "Bearer k" }, { DB: { prepare() { throw new Error("x"); } }, STATS_CLE: "k" });
  ok(panne.status === 500, "base en panne : 500 sans détail");
  ok(!(await panne.text()).includes("x\""), "aucun détail d'erreur");
}

console.log("\n" + (total - echecs) + "/" + total + " contrôles réussis" + (echecs ? " — " + echecs + " ÉCHEC(S)" : ""));
process.exit(echecs ? 1 : 0);
