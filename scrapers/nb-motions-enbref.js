// Robot — « En bref » : une phrase claire par motion (français + anglais), pour le Journal de l'accueil et le flux
// RSS (Martin, 28 déc. 2026, comme DossierAlberta). Les premières ont été écrites et relues à la main ; ce robot ne
// fait que les suivantes. Même modèle que nb-enbref.js.
//
// Lit data/motions.json, écrit data/motions-enbref.json : { "61-3-opposition-32": { empreinte, en, fr } }.
// L'empreinte est celle du texte officiel dans les deux langues : s'il change, la phrase est refaite.
// « adopte » (texte amendé, pris dans le Journal) s'ajoute à la main : le Feuilleton ne donne que le texte d'avant.
// Une motion adoptée avec amendement n'est donc jamais résumée ici : on résumerait ce qui n'a pas été voté.
//
// Nécessite ANTHROPIC_API_KEY (api.env ou l'environnement, jamais écrite dans le code).
// Usage : node scrapers/nb-motions-enbref.js [--dry-run] [--limit 5] [--essai opposition-12]
//   --essai : refait ces motions et montre le résultat, sans rien écrire.
//
// Dans scripts/refresh.js, en mode doux, après motions.js. Sans nouvelle motion, aucun appel.

import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { apostropheFr, montantFr, sansVirguleAvantEt } from './nb-texte.js';

const MODEL = 'claude-sonnet-5';   // comme nb-enbref.js
const args = process.argv.slice(2);
const opt = (k) => (args.includes(k) ? args[args.indexOf(k) + 1] : null);
const ESSAI = opt('--essai')?.split(',') || null;
const LIMIT = Number(opt('--limit')) || 25;   // plafond par passage : une source cassée ne coûte pas cher
const SEC = args.includes('--dry-run');
const FICHIER = 'data/motions-enbref.json';
const MAX = 215, MAX_EN = 200;

const CONSIGNE = `Tu écris en français du Québec la phrase qui résume une motion de l'Assemblée législative du Nouveau-Brunswick, pour un site citoyen indépendant et non partisan. Elle s'affiche ainsi : « Motion 12 (opposition), à débattre : <ta phrase> ». Le texte officiel existe en français et en anglais.

Règles :
- UNE phrase, ${MAX - 45} caractères au maximum : garde l'essentiel, laisse tomber le secondaire. Elle commence par un verbe à l'infinitif : Demander, Affirmer, Limiter, Recommander… Elle doit rester vraie que la motion soit adoptée, rejetée ou à débattre. Ne dis jamais si elle est adoptée.
- Des mots de tous les jours, comme pour l'expliquer à un voisin. Pas de jargon. Garde le chiffre ou la date clé s'il y en a un.
- Seulement ce que dit le texte. N'ajoute aucun fait, aucun contexte, aucun jugement.
- « Qu'une adresse soit présentée à la lieutenante-gouverneure la priant de faire déposer… » est la formule pour obtenir des documents : écris « Demander le dépôt des documents… », en anglais « Ask for documents… to be tabled ». Garde la date de départ.
- Si un article du Règlement est modifié sans que le texte dise à quoi il sert, dis seulement ce qui change. Ne devine pas.
- « envisager » et « étudier la possibilité de » ne veulent pas dire « faire ». Garde cette nuance.
- Une opinion contenue dans la motion n'est pas un fait. Écris « Affirmer que… », jamais « Reconnaître que… », même si le texte dit « recognize » ou « acknowledge ».
- « exhorter le gouvernement à » = demander au gouvernement de.
- Langage neutre, apostrophe et guillemets français. Jamais de tiret cadratin, jamais de point-virgule, jamais de virgule avant « et ». Termine par un point.

Exemples :
- Demander au gouvernement de créer un poste de dentiste en chef au Bureau du médecin-hygiéniste en chef.
- Demander le dépôt des plans d'aménagement forestier 2027-2031 des entreprises qui ont un permis de coupe sur les terres de la Couronne.

Puis la même phrase en anglais simple, même sens, ${MAX_EN - 40} caractères au maximum, qui commence par un verbe : « Urge the government to… », « Limit… », « Change… ». Jamais de virgule avant « and », jamais de tiret cadratin ni de point-virgule.

Réponds en JSON seulement : {"fr": "...", "en": "..."}.`;

const empreinte = (m) => createHash('sha1').update((m.dispositifFr || '') + (m.dispositifEn || '')).digest('hex').slice(0, 12);

function defaut(fr, en) {
  if (!fr || !en) return 'Il manque une des deux phrases.';
  if (en.length > MAX_EN) return `Anglais trop long : ${en.length} caractères, le maximum est ${MAX_EN}.`;
  if (fr.length > MAX) return `Trop long : ${fr.length} caractères, le maximum est ${MAX}.`;
  if (/[—;]/.test(fr + en)) return 'Pas de tiret cadratin ni de point-virgule.';
  if (!/^\p{Lu}\p{L}*(?:er|ir|re|oir)\b/u.test(fr) && !/^Ne pas /.test(fr)) return "La phrase doit commencer par un verbe à l'infinitif.";
  return '';
}

async function main() {
  const j = JSON.parse(readFileSync('data/motions.json', 'utf8'));
  const phrases = existsSync(FICHIER) ? JSON.parse(readFileSync(FICHIER, 'utf8')) : {};
  const cle = (m) => `${j.legislature}-${j.session}-${m.type}-${m.num}`;
  const aFaire = j.motions
    .filter((m) => m.dispositifFr && m.statut !== 'adopteeAmendee' && (ESSAI ? ESSAI.includes(`${m.type}-${m.num}`) : phrases[cle(m)]?.empreinte !== empreinte(m)))
    .slice(0, LIMIT);

  console.log(`« En bref » des motions : ${j.motions.length} motions, ${aFaire.length} phrase(s) à écrire${SEC ? ' (essai à sec, rien ne sera dépensé)' : ''}`);
  if (SEC || !aFaire.length) { aFaire.forEach((m) => console.log(`  ${cle(m)}`)); return; }

  const cleApi = process.env.ANTHROPIC_API_KEY || cleDepuisFichier();
  if (!cleApi) throw new Error("ANTHROPIC_API_KEY manque : ni dans l'environnement, ni dans api.env.");
  const client = new Anthropic({ apiKey: cleApi });
  let faits = 0, rates = 0, entree = 0, sortie = 0;
  for (const m of aFaire) {
    try {
      const messages = [{ role: 'user', content: `Motion ${m.num}\n\nFRANÇAIS\n${m.dispositifFr}\n\nANGLAIS\n${m.dispositifEn || '(absent)'}` }];
      let fr = '', en = '', probleme = '';
      for (let essai = 0; essai < 3; essai++) {
        const r = await client.messages.create({
          model: MODEL, max_tokens: 700, thinking: { type: 'disabled' }, system: CONSIGNE,
          output_config: { effort: 'low', format: { type: 'json_schema', schema: {
            type: 'object', additionalProperties: false, required: ['fr', 'en'], properties: { fr: { type: 'string' }, en: { type: 'string' } },
          } } },
          messages,
        });
        entree += r.usage.input_tokens; sortie += r.usage.output_tokens;
        const brut = r.content.find((x) => x.type === 'text')?.text || '{}';
        try { const r2 = JSON.parse(brut); fr = r2.fr || ''; en = r2.en || ''; } catch { fr = ''; en = ''; }
        fr = sansVirguleAvantEt(montantFr(apostropheFr(fr.trim())));
        en = sansVirguleAvantEt(en.trim());
        probleme = defaut(fr, en);
        if (!probleme) break;
        messages.push({ role: 'assistant', content: brut }, { role: 'user', content: `${probleme} Réécris la phrase, même sens.` });
      }
      if (probleme) throw new Error(`aucune phrase valable après 3 essais (${probleme})`);
      if (!ESSAI) phrases[cle(m)] = { empreinte: empreinte(m), en, fr };
      faits++;
      console.log(`  ${cle(m)} : ${fr}\n    ${en}`);
    } catch (e) { rates++; console.warn(`  ${cle(m)} : sautée (${String(e.message).slice(0, 200)})`); }
  }
  if (!ESSAI && faits) writeFileSync(FICHIER, JSON.stringify(phrases, null, 1));
  console.log(`${faits} phrase(s)${ESSAI ? ' (essai, rien écrit)' : ' écrites'}${rates ? `, ${rates} sautée(s)` : ''}, ${((entree * 3 + sortie * 15) / 1e6).toFixed(3)} $ US dépensés.`);
}

function cleDepuisFichier() {
  if (!existsSync('api.env')) return null;
  const m = readFileSync('api.env', 'utf8').match(/^ANTHROPIC_API_KEY\s*=\s*(.+)$/m);
  return m ? m[1].trim().replace(/^["']|["']$/g, '') : null;
}

main().catch((e) => { console.error(e); process.exit(1); });
