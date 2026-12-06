# Hemy — vision

## L'idée

Hemy est un compagnon qui t'aide à entretenir et à faire grandir tes relations. Il se souvient de ce qui se dit, il connaît les gens qui comptent pour toi et les liens entre eux. Il s'appuie sur la psychologie et les sciences sociales pour te suggérer le bon geste au bon moment : prendre des nouvelles, tenir une promesse, réagir à une bonne nouvelle, renouer avant qu'un lien ne s'éteigne.

Ce n'est pas un carnet de contacts. C'est un **agent IA avec une mémoire** : le graphe social lui sert à se repérer et à raisonner, ce n'est pas un écran à contempler.

## Principes

1. **Hemy suggère, tu décides.** Il rédige des brouillons, mais n'envoie jamais rien lui-même. Le bouton « Envoyer » ouvre l'appli de messagerie avec le texte prêt, et c'est toi qui appuies.
2. **Authenticité.** L'objectif est d'être plus attentif et plus sincère, pas de manipuler. Hemy le dit avec tact si une demande va dans l'autre sens.
3. **Respect des absents.** Les personnes dont on parle ne sont pas là pour donner leur version : pas de diagnostic, et les faits restent distincts des hypothèses.
4. **Le moins de saisie possible.** Une note dictée de 30 secondes doit suffire. La saisie manuelle est ce qui a tué la plupart des « CRM personnels ».
5. **Tes données t'appartiennent.** Elles sont sur ton serveur, avec la possibilité de tout effacer pour une personne (« Oublier »).

## Architecture

```
 Téléphone (Expo / React Native)             Serveur (Node + TypeScript)
 ┌──────────────────────────┐   HTTPS +    ┌─────────────────────────────────────┐
 │ Hemy  : discussion       │   jeton      │ API (Hono)                          │
 │ Noter : dictée / texte   │ ───────────▶ │  ├─ Extraction : note → mémoire     │──▶ API Claude
 │ Proches : graphe, fiches │              │  ├─ Hemy : agent + outils           │
 │ Brouillons → Envoyer     │              │  └─ Postgres : le graphe social     │
 └──────────────────────────┘              └─────────────────────────────────────┘
        │ dictée transcrite sur le téléphone                     │ HTTPS + jeton
                                                  ┌────────────────────────────────────┐
                                                  │ Serveur Matrix (Synapse) + mautrix │──▶ WhatsApp, SMS, Insta…
                                                  └────────────────────────────────────┘
```

- **Capture.** La note est dictée et transcrite sur le téléphone : l'audio ne quitte pas l'appareil. Ensuite, Claude en extrait un format strict : personnes, faits, liens, échanges, engagements, et engagements tenus.
- **Mémoire.** Postgres porte le graphe : `persons`, `facts`, `relations`, `interactions`, `commitments`. Chaque élément garde la note d'où il vient. En local, rien à installer grâce à PGlite (Postgres embarqué).
- **Hemy.** Un agent Claude avec des outils pour lire et enrichir le graphe : chercher, ouvrir une fiche, voir qui on perd de vue, ce qui arrive bientôt, retenir une info, proposer un brouillon. Ses repères (Dunbar, Gottman, Reis, Stafford & Canary…) sont dans `server/src/llm/prompts.ts`, en français, modifiables comme du texte.
- **Hébergement.** Pour les premières versions, le serveur est sur Vercel (fonctions Node, région Francfort) et la base sur Neon (Postgres managé, Francfort). En local, une base embarquée suffit.
- **Pourquoi Expo.** Un seul code pour Android aujourd'hui et iOS demain, et du TypeScript partout (appli et serveur).

## Feuille de route

### Étape 1 — la mémoire ✅ (cette version)
- Notes dictées ou écrites, analysées en fiches et en graphe.
- Discussion avec Hemy, qui consulte la mémoire et apprend en cours de conversation.
- Brouillons de messages, avec un bouton Envoyer vers WhatsApp, SMS, Telegram, Instagram ou Messenger.
- Vue « À venir » (choses à suivre, promesses, anniversaires) et « À recontacter ».

### Étape 2 — le coach
- ✅ Revue du matin : chaque matin, Hemy passe ton cercle en revue et te propose 2 ou 3 gestes, avec une notification à l'heure choisie (6h30 par défaut).
- Préparation avant de voir quelqu'un, branchée sur le calendrier.
- Portrait de chaque personne, résumé et tenu à jour par Hemy.
- Rythme idéal par cercle (Dunbar), réglable, et alertes de dérive.
- Fusion des doublons (« Marc » et « Marc (collègue) »).
- ✅ Conversation à voix haute et tour du cercle : Hemy passe tes relations en revue une par une, de vive voix, et reprend là où il s'était arrêté. La voix est celle du téléphone ; une voix plus naturelle (ElevenLabs, par exemple) pourra venir ensuite, au prix d'un service payant qui reçoit le texte des réponses.

### Étape 3 — les messageries (en cours)
- ✅ Serveur Matrix et passerelles prêts à installer sur un petit serveur (`bridges/`, un script).
- ✅ Hemy liste les conversations, ne lit que celles que tu suis, en retient l'essentiel (une note par conversation, quand elle se calme) et efface les messages après 30 jours.
- ✅ Liaison automatique conversation → fiche (numéro WhatsApp ou nom), modifiable dans l'appli.
- ✅ Envoi d'un brouillon par la passerelle, après confirmation ; Hemy peut relire les derniers messages avant de rédiger.
- À faire : connecter une messagerie depuis l'appli plutôt que depuis Element ; rythme de réponse et réciprocité tirés des messages ; mise à jour des fiches depuis les profils des contacts.

Aucune des messageries visées n'offre d'accès officiel à un compte personnel, sauf Telegram. La voie réaliste pour tout réunir est **Matrix + les passerelles open source mautrix**, la technologie de Beeper, hébergées sur le même serveur que Hemy :

| Messagerie | Passerelle | Remarques |
|---|---|---|
| WhatsApp | mautrix-whatsapp | Se lie comme « appareil connecté ». Non officiel : léger risque pour le compte. |
| SMS / RCS | mautrix-gmessages | Passe par Google Messages sur le téléphone Android. |
| Telegram | mautrix-telegram | API officielle : la plus fiable. |
| Instagram, Messenger | mautrix-meta | La plus fragile : Meta peut demander des vérifications. |

Les passerelles sont des programmes qui tournent en continu, ce que Vercel ne permet pas. Elles vivent donc sur un petit serveur dédié (4 Go, quelques euros par mois), avec Synapse et Caddy pour le HTTPS. Le serveur de Hemy reste sur Vercel et lit le serveur Matrix par son API client ; le serveur des passerelles le prévient toutes les 15 minutes. Cette approche est côté serveur, donc elle marchera aussi sur iPhone.

Ce qu'on garde : les faits extraits, plus une fenêtre glissante de 30 jours de messages, et seulement pour les conversations que tu suis. Le texte des conversations lues est effacé au même rythme. Côté Matrix, les passerelles ne chiffrent pas (le serveur est le tien) : les messages y sont stockés en clair, comme dans la messagerie d'origine.

### Étape 4 — le raisonnement sur le graphe
- Santé de chaque relation : fréquence, réciprocité (qui initie), tonalité.
- Groupes et ponts entre groupes : idées de mises en relation, d'événements à organiser, de personnes à inviter ensemble.
- Recherche sémantique (vecteurs) quand la mémoire deviendra grande.

## Vie privée

- Les notes et les messages de tes proches passent par l'API de Claude pour être analysés. Pour un usage personnel, c'est défendable, mais il faut le garder en tête.
- En France, enregistrer une conversation à l'insu des participants est interdit : Hemy part de **tes** notes et de **tes** messages, pas d'enregistrements.
- Serveur en HTTPS dès qu'il quitte ton réseau local. Le jeton d'API est rangé dans le coffre-fort chiffré du téléphone.
