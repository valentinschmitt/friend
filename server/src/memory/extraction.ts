import { z } from "zod";

/**
 * Ce que l'IA extrait d'une note : le format est imposé au modèle (structured outputs),
 * puis appliqué à la base par `applyExtraction`.
 *
 * Les personnes sont désignées par une référence locale ("p1", "p2"…) pour que les faits,
 * les relations et les engagements puissent pointer vers une personne nouvelle ou connue.
 */

export const FACT_CATEGORIES = [
  "identite", // âge, origine, lieu de vie…
  "travail",
  "famille",
  "couple",
  "sante",
  "gouts", // goûts, passions, loisirs
  "projets",
  "evenement_de_vie", // déménagement, naissance, deuil, rupture…
  "valeurs", // ce qui compte pour la personne, ses sensibilités
  "humeur", // état d'esprit du moment
  "autre",
] as const;

export const CHANNELS = ["en_personne", "appel", "visio", "message", "autre"] as const;
export const TONES = ["tres_negatif", "negatif", "neutre", "positif", "tres_positif"] as const;
export const COMMITMENT_KINDS = ["promesse", "a_suivre", "evenement"] as const;

const dateField = (what: string) =>
  z.string().nullable().describe(`${what}, au format AAAA-MM-JJ, ou null si inconnue`);

export const ExtractionSchema = z.object({
  people: z
    .array(
      z.object({
        ref: z.string().describe("Référence locale unique dans cette extraction : p1, p2…"),
        existing_id: z
          .string()
          .nullable()
          .describe("L'id d'une personne déjà connue si c'est elle, sinon null (nouvelle personne)"),
        name: z.string().describe("Prénom (et nom si connu), tel qu'on l'appelle"),
        aliases: z.array(z.string()).describe("Autres façons de la désigner (surnom, diminutif)"),
        relationship_to_me: z.string().nullable().describe("Son lien avec l'utilisateur, ou null"),
        circle: z
          .number()
          .nullable()
          .describe("Proximité avec l'utilisateur : 1 intime, 2 proche, 3 ami, 4 connaissance, 5 périphérie ; null si pas d'indice clair"),
        birthday: z.string().nullable().describe("Anniversaire MM-JJ ou AAAA-MM-JJ, ou null"),
      }),
    )
    .describe("Toutes les personnes mentionnées, sauf l'utilisateur lui-même"),
  facts: z.array(
    z.object({
      person_ref: z.string(),
      category: z.enum(FACT_CATEGORIES),
      content: z.string().describe("Fait court et autonome, compréhensible sans la note"),
      happened_on: dateField("Date du fait s'il est daté"),
    }),
  ),
  relations: z
    .array(
      z.object({
        person_a_ref: z.string(),
        person_b_ref: z.string(),
        kind: z.string().describe("Nature du lien : en couple, frère/sœur, collègues, amis, parent de…"),
        description: z.string().nullable(),
      }),
    )
    .describe("Liens entre deux personnes mentionnées (pas avec l'utilisateur)"),
  interactions: z
    .array(
      z.object({
        person_refs: z.array(z.string()),
        occurred_on: dateField("Date de l'échange"),
        channel: z.enum(CHANNELS),
        summary: z.string().describe("Ce qui s'est passé ou s'est dit, en une ou deux phrases"),
        tone: z.enum(TONES),
        initiated_by: z.enum(["moi", "eux", "inconnu"]),
      }),
    )
    .describe("Échanges réels entre l'utilisateur et ces personnes, racontés dans la note"),
  commitments: z.array(
    z.object({
      person_ref: z.string(),
      kind: z.enum(COMMITMENT_KINDS),
      owner: z.enum(["moi", "eux"]).describe("Qui doit agir"),
      description: z.string(),
      due_date: dateField("Échéance ou date de l'événement"),
    }),
  ),
  completed_commitment_ids: z
    .array(z.string())
    .describe("Ids des engagements ouverts que la note montre comme accomplis"),
});

export type Extraction = z.infer<typeof ExtractionSchema>;

/** Une extraction vide, utile pour les tests. */
export function emptyExtraction(): Extraction {
  return { people: [], facts: [], relations: [], interactions: [], commitments: [], completed_commitment_ids: [] };
}
