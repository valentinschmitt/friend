/**
 * Le graphe social de Hemy, en tables Postgres.
 *
 *   persons ──< facts            ce qu'on sait de chaque personne
 *   persons >─< relations        les liens entre les personnes (le graphe)
 *   persons >─< interactions     les échanges entre toi et elles
 *   persons ──< commitments      promesses, choses à suivre, événements datés
 *   notes                        tout ce que tu as dicté ou écrit, tel quel (la source)
 *   drafts                       les brouillons de messages proposés par Hemy
 *   reviews                      la revue du matin : 2 ou 3 gestes proposés chaque jour
 *   vocabulary                   les mots que la dictée écorche (lieux, surnoms…), pour la guider
 *   persons.reviewed_at          le tour du cercle : qui a déjà été passé en revue avec Hemy
 *   channels ──< channel_messages  les conversations des messageries (via Matrix) et,
 *                                pour celles que tu suis, les messages récents
 *
 * Tu n'es pas dans `persons` : ton lien avec chacun est dans `persons.relationship`.
 */
export const SCHEMA = /* sql */ `
CREATE TABLE IF NOT EXISTS persons (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name          text NOT NULL,
  aliases       text[] NOT NULL DEFAULT '{}',
  relationship  text,              -- ton lien avec elle : "sœur", "collègue chez X"…
  circle        smallint,          -- cercle de Dunbar : 1 intime, 2 proche, 3 ami, 4 connaissance, 5 périphérie
  birthday      text,              -- "MM-JJ" ou "AAAA-MM-JJ"
  handles       jsonb NOT NULL DEFAULT '{}',  -- {phone, whatsapp, telegram, instagram, messenger}
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notes (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source        text NOT NULL,     -- voice, text, chat, ou une messagerie : whatsapp, sms, telegram…
  content       text NOT NULL,
  occurred_at   timestamptz NOT NULL DEFAULT now(),
  status        text NOT NULL DEFAULT 'pending',  -- pending, processed, failed
  error         text,
  extraction    jsonb,             -- ce que l'IA a compris, pour pouvoir vérifier
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS facts (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id     uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  category      text NOT NULL,
  content       text NOT NULL,
  happened_on   date,
  note_id       uuid REFERENCES notes(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS facts_person_idx ON facts(person_id);

CREATE TABLE IF NOT EXISTS relations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_a      uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  person_b      uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  kind          text NOT NULL,     -- "en couple", "frère/sœur", "collègues"…
  description   text,
  note_id       uuid REFERENCES notes(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (person_a, person_b, kind)
);

CREATE TABLE IF NOT EXISTS interactions (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  occurred_at   timestamptz NOT NULL,
  channel       text NOT NULL,     -- en_personne, appel, visio, message, autre
  summary       text NOT NULL,
  tone          smallint,          -- de -2 (très négatif) à 2 (très positif)
  initiated_by  text,              -- moi, eux, inconnu
  note_id       uuid REFERENCES notes(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS interaction_participants (
  interaction_id uuid NOT NULL REFERENCES interactions(id) ON DELETE CASCADE,
  person_id      uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  PRIMARY KEY (interaction_id, person_id)
);

CREATE TABLE IF NOT EXISTS commitments (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id     uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  kind          text NOT NULL,     -- promesse, a_suivre, evenement
  owner         text NOT NULL,     -- moi, eux
  description   text NOT NULL,
  due_date      date,
  status        text NOT NULL DEFAULT 'open',  -- open, done
  note_id       uuid REFERENCES notes(id) ON DELETE SET NULL,
  created_at    timestamptz NOT NULL DEFAULT now(),
  done_at       timestamptz
);

CREATE TABLE IF NOT EXISTS conversations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  role            text NOT NULL,   -- user, assistant
  content         text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS drafts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  person_id       uuid NOT NULL REFERENCES persons(id) ON DELETE CASCADE,
  channel         text NOT NULL,   -- whatsapp, sms, telegram, instagram, messenger
  content         text NOT NULL,
  rationale       text,            -- pourquoi Hemy propose ce message
  status          text NOT NULL DEFAULT 'pending',  -- pending, sending (en cours d'envoi par la passerelle), sent, discarded
  conversation_id uuid REFERENCES conversations(id) ON DELETE SET NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  sent_at         timestamptz
);

CREATE TABLE IF NOT EXISTS reviews (
  day             date PRIMARY KEY,  -- la revue du matin : une par jour
  intro           text NOT NULL,
  items           jsonb NOT NULL,    -- [{person_id, person_name, action, why, draft_id}]
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Messageries, via le serveur Matrix et ses passerelles (dossier bridges/).
CREATE TABLE IF NOT EXISTS messaging_state (
  key             text PRIMARY KEY,  -- next_batch (position de lecture), digest_lock…
  value           text NOT NULL
);

CREATE TABLE IF NOT EXISTS channels (
  room_id         text PRIMARY KEY,  -- le salon Matrix qui reflète la conversation
  network         text NOT NULL,     -- whatsapp, sms, telegram, instagram, messenger
  remote_id       text,              -- l'identifiant de la conversation sur la messagerie
  name            text,
  is_group        boolean NOT NULL DEFAULT false,
  person_id       uuid REFERENCES persons(id) ON DELETE SET NULL,
  follow          boolean NOT NULL DEFAULT false,  -- Hemy ne lit que les conversations suivies
  last_message_at timestamptz,
  last_from_me    boolean,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS channels_person_idx ON channels(person_id);

-- Fenêtre glissante : effacés après HEMY_MESSAGES_RETENTION_DAYS jours ; la mémoire garde les faits.
CREATE TABLE IF NOT EXISTS channel_messages (
  event_id        text PRIMARY KEY,
  room_id         text NOT NULL REFERENCES channels(room_id) ON DELETE CASCADE,
  sender_name     text,
  from_me         boolean NOT NULL,
  body            text NOT NULL,
  sent_at         timestamptz NOT NULL,
  digested        boolean NOT NULL DEFAULT false,  -- déjà lu par Hemy et rangé dans la mémoire
  note_id         uuid REFERENCES notes(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS channel_messages_room_idx ON channel_messages(room_id, sent_at);

CREATE TABLE IF NOT EXISTS vocabulary (
  word            text PRIMARY KEY,  -- ex. « Velotte », que la dictée comprend « belote »
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- Le tour du cercle : la dernière fois que tu as parlé de cette personne avec Hemy, en passant tout le monde en revue.
ALTER TABLE persons ADD COLUMN IF NOT EXISTS reviewed_at timestamptz;
`;
