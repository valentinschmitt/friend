import { betaZodTool } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { createDraft, DRAFT_CHANNELS, type Draft } from "../memory/drafts.js";
import { describeSummary } from "../memory/ingest.js";
import { ingestNote, type Extractor } from "../memory/notes.js";
import { getPerson, getUpcoming, listPeople, searchMemory, searchPeople } from "../memory/queries.js";
import { TOUR_DAYS, tourNext } from "../memory/tour.js";
import { recentMessages } from "../messaging/service.js";
import { NETWORK_LABELS } from "../messaging/sync.js";

export interface ToolDeps {
  db: Db;
  extract: Extractor;
  /** Date locale du jour, "AAAA-MM-JJ". */
  today: () => string;
}

/** Ce qu'un tour de conversation produit en plus de la réponse texte. */
export interface TurnState {
  conversationId: string;
  drafts: Draft[];
}

const json = (value: unknown) => JSON.stringify(value);

/**
 * Les outils de Hemy : c'est par eux qu'il lit et enrichit le graphe social.
 * Ils sont recréés à chaque tour pour connaître la conversation en cours.
 */
export function buildHemyTools(deps: ToolDeps, turn: TurnState) {
  const { db } = deps;

  return [
    betaZodTool({
      name: "search_people",
      description:
        "Cherche des personnes par prénom, surnom, lien (« sœur », « collègue ») ou par ce qu'on sait d'elles (« travaille chez Airbus »). Renvoie leur id, leur cercle et le nombre de jours depuis le dernier contact.",
      inputSchema: z.object({ query: z.string().describe("Nom, surnom ou mot-clé") }),
      run: async ({ query }) => json(await searchPeople(db, query)),
    }),

    betaZodTool({
      name: "get_person",
      description:
        "Fiche complète d'une personne : faits connus, liens avec d'autres personnes, derniers échanges, engagements (promesses, choses à suivre, événements). À consulter avant de parler de quelqu'un ou de rédiger un message.",
      inputSchema: z.object({ person_id: z.string() }),
      run: async ({ person_id }) => {
        const person = await getPerson(db, person_id).catch(() => null);
        return person ? json(person) : "Personne introuvable : vérifie l'id avec search_people.";
      },
    }),

    betaZodTool({
      name: "list_people",
      description:
        "Vue d'ensemble du cercle social. Trié par dernier contact (les plus anciens d'abord), c'est l'outil pour repérer qui tu risques de perdre de vue. Cercles : 1 intime, 2 proche, 3 ami, 4 connaissance, 5 périphérie.",
      inputSchema: z.object({
        sort: z.enum(["last_contact", "circle", "name"]).describe("last_contact : les contacts les plus anciens d'abord"),
        max_circle: z.number().nullable().describe("Ne garder que les cercles 1 à N (ex. 3), ou null pour tout le monde"),
      }),
      run: async ({ sort, max_circle }) => json(await listPeople(db, { sort, maxCircle: max_circle })),
    }),

    betaZodTool({
      name: "search_memory",
      description:
        "Recherche par mots-clés dans toute la mémoire : faits, échanges et notes brutes. Utile pour « c'est qui déjà qui m'avait parlé de… » ou pour retrouver un détail.",
      inputSchema: z.object({ query: z.string().describe("Quelques mots-clés") }),
      run: async ({ query }) => json(await searchMemory(db, query)),
    }),

    betaZodTool({
      name: "get_upcoming",
      description:
        "Ce qui arrive bientôt : choses à suivre, promesses, événements datés et anniversaires dans les N prochains jours, plus ce qui est en retard.",
      inputSchema: z.object({ days: z.number().describe("Nombre de jours à couvrir, par exemple 14") }),
      run: async ({ days }) => json(await getUpcoming(db, deps.today(), Math.min(Math.max(Math.round(days), 1), 365))),
    }),

    betaZodTool({
      name: "remember",
      description:
        "Enregistre dans la mémoire une information nouvelle que l'utilisateur vient de te donner (une nouvelle sur quelqu'un, un échange, une promesse). Reformule-la en phrases claires et autonomes : qui, quoi, quand.",
      inputSchema: z.object({ text: z.string().describe("L'information à retenir, reformulée") }),
      run: async ({ text }) => {
        const { summary } = await ingestNote(db, deps.extract, { content: text, source: "chat" });
        return describeSummary(summary);
      },
    }),

    betaZodTool({
      name: "create_draft",
      description:
        "Propose un brouillon de message à envoyer à une personne. Il s'affiche sous ta réponse avec un bouton Envoyer ; l'utilisateur peut le modifier. Tu n'envoies jamais rien toi-même.",
      inputSchema: z.object({
        person_id: z.string(),
        channel: z.enum(DRAFT_CHANNELS),
        content: z.string().describe("Le message, écrit comme l'utilisateur l'écrirait"),
        rationale: z.string().describe("En une phrase, pourquoi ce message maintenant"),
      }),
      run: async ({ person_id, channel, content, rationale }) => {
        const person = await getPerson(db, person_id).catch(() => null);
        if (!person) return "Personne introuvable : vérifie l'id avec search_people.";
        const draft = await createDraft(db, {
          personId: person_id,
          channel,
          content,
          rationale,
          conversationId: turn.conversationId,
        });
        turn.drafts.push(draft);
        return `Brouillon créé pour ${person.name}. Il s'affiche sous ta réponse avec un bouton Envoyer.`;
      },
    }),

    betaZodTool({
      name: "recent_messages",
      description:
        "Les derniers messages échangés avec une personne sur ses messageries (WhatsApp, SMS…), quand l'utilisateur a choisi de suivre cette conversation. Utile avant de rédiger une réponse, pour reprendre le fil et le ton sans redemander ce qui a déjà été dit.",
      inputSchema: z.object({ person_id: z.string() }),
      run: async ({ person_id }) => {
        const messages = await recentMessages(db, person_id).catch(() => []);
        if (messages.length === 0) return "Aucune conversation suivie avec cette personne, ou aucun message récent.";
        return messages
          .map((m) => `[${new Date(m.sent_at).toISOString().slice(0, 16).replace("T", " ")} UTC, ${NETWORK_LABELS[m.network] ?? m.network}] ${m.from_me ? "Moi" : (m.sender_name ?? "Elle/lui")} : ${m.body}`)
          .join("\n");
      },
    }),

    betaZodTool({
      name: "tour_next",
      description:
        "Le tour du cercle : donne la prochaine personne à passer en revue avec l'utilisateur, avec sa fiche complète, et où en est le tour (personnes faites sur le total). Passe en done_person_id la personne dont vous venez de finir de parler (ou qu'il a voulu passer) : elle est marquée comme faite. Le tour reprend là où il s'était arrêté d'une conversation à l'autre.",
      inputSchema: z.object({
        done_person_id: z.string().nullable().describe("La personne dont vous venez de parler, ou null pour commencer"),
        max_circle: z.number().nullable().describe("Ne passer en revue que les cercles 1 à N (ex. 3 : jusqu'aux amis), ou null pour tout le monde"),
      }),
      run: async ({ done_person_id, max_circle }) => {
        const step = await tourNext(db, { doneId: done_person_id, maxCircle: max_circle });
        if (!step.next) {
          return step.total === 0
            ? "Personne dans la mémoire pour l'instant : le tour est vide."
            : `Tour terminé : les ${step.total} personnes ont été passées en revue ces ${TOUR_DAYS} derniers jours.`;
        }
        return json({ progress: `${step.done} sur ${step.total} déjà passées en revue`, person: step.next });
      },
    }),

    betaZodTool({
      name: "complete_commitment",
      description: "Marque un engagement (promesse, chose à suivre, événement) comme fait, quand l'utilisateur te le dit.",
      inputSchema: z.object({ commitment_id: z.string() }),
      run: async ({ commitment_id }) => {
        const rows = await db
          .query(`UPDATE commitments SET status = 'done', done_at = now() WHERE id = $1 AND status = 'open' RETURNING id`, [
            commitment_id,
          ])
          .catch(() => []);
        return rows.length ? "C'est noté comme fait." : "Engagement introuvable ou déjà clos.";
      },
    }),
  ];
}

export type HemyTools = ReturnType<typeof buildHemyTools>;
