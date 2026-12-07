# Déploiement — Anonymiseur REVOLia

Cible : **`anonymiseur.revolia.be`** · hébergement **Cloudflare Pages** · DNS via **one.com**.

---

## Vue d'ensemble

| Élément | Où | Pourquoi |
|---|---|---|
| App (HTML, libs, moteur PDF, OCR, wasm, polices, logo) | **Cloudflare Pages** | site statique, fichiers < 25 Mo |
| Modèle IA (`models/`, ~135 Mo) | **Cloudflare R2** | dépasse la limite 25 Mo/fichier de Pages |
| Compteur d'utilisation anonyme (`functions/`, `wrangler.toml`) | **Cloudflare Pages Functions** + base **D1** | totaux par jour, sans contenu ni identifiant (section 8) |
| Police **iBrand** (licence, hors dépôt public) | injectée au build depuis une **URL privée** | ne pas redistribuer la police dans le dépôt public |

> Les langues de l'OCR (`fra` et `nld`, ~6 Mo et ~10 Mo compressés) sont téléchargées par `fetch-assets.sh` depuis la même source (`tessdata.projectnaptha.com/4.0.0/`) et restent sous la limite de 25 Mo/fichier de Pages. Le néerlandais n'est chargé que si l'utilisateur le choisit ; s'il manque au déploiement, l'outil lit en français et le signale.

> La détection par **règles**, l'**OCR** et tous les **exports** fonctionnent sans le modèle IA. Le modèle (R2) n'est requis que pour la détection contextuelle « IA locale ».

> Le **moteur PDF** (`vendor/mupdf/mupdf-wasm.wasm`, ~10 Mo bruts, **3,5 Mo servis en Brotli**) est téléchargé
> par `fetch-assets.sh` et reste **sous la limite des 25 Mo/fichier de Pages** : pas de détour par R2.
> Il n'est chargé qu'à l'ouverture d'un PDF, dans un Web Worker, et `_headers` le met déjà en cache long via `/vendor/*`.

---

## 1. Pousser le code sur GitHub

Dépôt **public** (compte **REVOLia-be**) : `github.com/REVOLia-be/anonymiseur`.

```bash
git remote add origin git@github.com:REVOLia-be/anonymiseur.git
git push -u origin main
```

## 2. Modèle IA sur Cloudflare R2

1. Crée un bucket R2 (ex. `revolia-anonymiseur-assets`).
2. Récupère le modèle en local puis téléverse le dossier `models/` en conservant l'arborescence :
   ```bash
   bash fetch-assets.sh            # télécharge vendor/models/…
   # puis, avec wrangler :
   npx wrangler r2 object put revolia-anonymiseur-assets/models/Xenova/distilbert-base-multilingual-cased-ner-hrl/onnx/model_quantized.onnx \
     --file vendor/models/Xenova/distilbert-base-multilingual-cased-ner-hrl/onnx/model_quantized.onnx
   # (idem pour config.json, tokenizer.json, tokenizer_config.json, special_tokens_map.json)
   ```
   (ou via le tableau de bord R2, glisser-déposer en respectant les chemins.)
3. Expose le bucket en lecture publique via un **domaine personnalisé** (ex. `assets.revolia.be`) ou l'URL `r2.dev`.
4. **CORS** du bucket : autoriser l'origine `https://anonymiseur.revolia.be` (méthode GET).
5. Dans `index.html`, renseigne l'URL (le `/` final est important) :
   ```js
   window.ANON_MODEL_BASE = "https://assets.revolia.be/models/";
   ```
   puis commit. (Cette URL est publique : le modèle est un fichier ouvert, aucune donnée perso.)

## 3. Police iBrand (sans la mettre dans le dépôt public)

1. Téléverse `ibrand.otf` dans le bucket R2 (ou tout stockage privé) → obtiens une URL.
2. Dans Cloudflare Pages, ajoute une **variable d'environnement** de build :
   `IBRAND_URL` = l'URL du fichier `ibrand.otf`.

Sans cette étape, le mot-symbole « revolia » s'affiche en **Poppins** (repli) — l'app reste fonctionnelle.

## 4. Configurer Cloudflare Pages

- **Connecte le dépôt GitHub** `REVOLia-be/anonymiseur`.
- Framework preset : **None**.
- **Build command** :
  ```bash
  SKIP_MODEL=1 bash fetch-assets.sh && { [ -n "$IBRAND_URL" ] && curl -fsSL "$IBRAND_URL" -o vendor/fonts/ibrand.otf || true; }
  ```
  (récupère OCR + wasm < 25 Mo ; **saute** le modèle de 135 Mo ; injecte iBrand si l'URL est fournie.)
- **Build output directory** : `/` (racine).

## 5. Domaine (one.com → Cloudflare Pages)

1. Dans Pages → *Custom domains*, ajoute `anonymiseur.revolia.be`.
2. Cloudflare fournit une cible CNAME (ex. `anonymiseur-revolia.pages.dev`).
3. Chez **one.com** (DNS de `revolia.be`), crée un enregistrement **CNAME** :
   `anonymiseur` → `…​.pages.dev`.
4. Attends la propagation + l'émission du certificat TLS.

## 6. Vérifications post-déploiement

- [ ] La page se charge sur `https://anonymiseur.revolia.be`.
- [ ] Onglet **Réseau** : aucun envoi du **contenu** d'un document ; seules les ressources du site (et le modèle depuis R2) sont chargées.
- [ ] Détection par règles + OCR : OK.
- [ ] « Détection IA locale » : le modèle se charge depuis R2 (1er chargement plus long).
- [ ] Le mot-symbole s'affiche en iBrand (si `IBRAND_URL` configurée).
- [ ] Pages **Confidentialité** et **Mentions légales** accessibles.
- [ ] Compteur : à l'ouverture de la page, l'onglet **Réseau** montre un seul `POST /api/m` (204, corps de quelques dizaines d'octets, sans nom de fichier ni texte). Voir la section 8.

## 7. Renforcement optionnel (après tests)

Une **CSP** est en place dans `_headers` : `connect-src` est limitée à `'self'` et au stockage R2 du modèle d'IA, si bien que le navigateur bloque toute autre sortie réseau. Elle a été éprouvée sur tous les parcours (PDF, scan/OCR, image, Word, texte collé, IA locale). `blob:` et `data:` y sont nécessaires : workers de l'OCR, pages rendues, polices et images incorporées des Word. **Si l'origine du modèle change** (`window.ANON_MODEL_BASE` dans `index.html`), mettre `connect-src` à jour dans `_headers`, sinon l'IA locale ne se chargera plus.

## 8. Compteur d'utilisation anonyme (`/api/m`, `/api/stats`)

C'est la seule exception à « rien ne sort » : le navigateur envoie à **son propre site** un message de quelques dizaines
d'octets (événement `visite`, `document` ou `resultat`, un format de la liste blanche, et pour une visite `?src=` ou le
nom de domaine du site d'origine). Jamais de contenu, de nom de fichier, de valeur, d'adresse IP ni d'identifiant. La CSP
(`connect-src 'self'`) n'a pas besoin de changer. Le code est dans `functions/` ; le test est `tests/compteur.mjs`.

**Bases D1** (déjà créées, table `compteurs`) :

| Usage | Nom | Identifiant |
|---|---|---|
| production | `anonymiseur-utilisation` | `653473b5-a90d-4f9b-b9a9-5b2393e6bde6` |
| prévisualisation | `anonymiseur-utilisation-preview` | `cf7c2394-2e95-449d-ae46-e96ec59b8df8` |

```sql
CREATE TABLE compteurs (jour TEXT NOT NULL, evenement TEXT NOT NULL, format TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '', n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (jour, evenement, format, source)) WITHOUT ROWID
```

**Liaisons** : `wrangler.toml` (racine) déclare la liaison `DB` vers la base de production, et vers la base de
prévisualisation pour les déploiements de prévisualisation (`[[env.preview.d1_databases]]`). Aucune variable ni aucun
secret n'y figure. Dès que ce fichier est déployé, les champs qu'il contient (liaisons, nom, dossier de sortie, date de
compatibilité) ne se modifient plus dans le tableau de bord Pages : on les change dans le fichier.
Conserve **Build output directory** à `/` (le fichier dit `pages_build_output_dir = "."`).

**Secret `STATS_CLE`** (pour lire les totaux) : Pages → le projet → *Settings* → *Variables and Secrets* → environnement
**Production** → *Add* → type **Secret**, nom `STATS_CLE`, valeur générée par exemple avec `openssl rand -hex 32`.
Garde-la dans un gestionnaire de mots de passe, jamais dans le dépôt. Sans elle, `/api/stats` répond 503. Un nouveau
déploiement est nécessaire pour qu'elle soit prise en compte.

**Lire les totaux** (par défaut, le mois précédent en UTC) :

```bash
curl -s -H "Authorization: Bearer $STATS_CLE" "https://anonymiseur.revolia.be/api/stats?mois=2026-11"
```

Réponse : `{ mois, visites, documents: {pdf, scan, docx, image, texte, total}, resultats: {telechargement, copie},
sources: [{source, n}] (10 premières), mois_precedent: {visites, documents} }`. Les sources sont `src:<x>` (lien
`?src=x`), `ref:<hôte>` (site d'origine) ou `direct`. Pour poser un lien suivi : `https://anonymiseur.revolia.be/?src=newsletter`.

**Vérifier après déploiement** : ouvre le site, puis `npx wrangler d1 execute anonymiseur-utilisation --remote --command
"SELECT * FROM compteurs ORDER BY jour DESC LIMIT 10"` (ou la console D1 du tableau de bord) doit montrer une ligne
`visite`. Les journaux de la Function ne doivent rien contenir : le code ne journalise ni en-tête, ni IP, ni corps.
