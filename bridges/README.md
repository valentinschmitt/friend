# Les messageries de Hemy

Hemy lit tes conversations WhatsApp, SMS, Telegram, Instagram et Messenger grâce à **Matrix** et aux passerelles open source **mautrix**, la technologie de Beeper. Ce dossier installe tout ça sur un petit serveur à toi :

```
 Tes messageries                Ton serveur (ce dossier)                      Hemy (Vercel)
 WhatsApp ─┐                ┌───────────────────────────────┐
 SMS/RCS ──┤  passerelles   │ Synapse (serveur Matrix)       │   HTTPS + jeton   ┌──────────────┐
 Telegram ─┼──── mautrix ──▶│  + Postgres + Caddy (HTTPS)    │ ◀──────────────── │ lit, retient │
 Instagram ┤                │  + « ticker » : prévient Hemy  │ ────────────────▶ │ envoie (sur  │
 Messenger ┘                └───────────────────────────────┘  toutes les 15 min │  ton appui)  │
                                                                                 └──────────────┘
```

Les passerelles tournent en continu, ce que Vercel ne permet pas : il leur faut un serveur. Hemy, lui, reste sur Vercel et vient lire le serveur Matrix.

**Ce que Hemy fait des messages :**
- Il voit la liste de tes conversations, mais **ne lit que celles que tu choisis de suivre** (écran Réglages → Messageries de l'appli).
- Pour une conversation suivie, il récupère les 14 derniers jours, puis les nouveaux messages. Quand la conversation se calme (45 minutes sans message), il en retient l'essentiel dans sa mémoire, comme pour une note.
- Les messages sont effacés de sa base au bout de 30 jours (`HEMY_MESSAGES_RETENTION_DAYS`) ; la mémoire garde les faits.
- Il n'envoie jamais rien seul. Sur un brouillon, « Envoyer » part par la passerelle après ta confirmation ; « Ouvrir WhatsApp » garde l'ancien chemin.

## 1. Le serveur

N'importe quel petit serveur Linux fait l'affaire : **2 Go de mémoire minimum, 4 Go recommandés**. Par exemple un Hetzner CX22 (Allemagne, 4 Go, environ 5 €/mois) ou un OVH VPS. Choisis Ubuntu ou Debian.

Il faut un **nom de domaine** qui pointe vers l'adresse IP du serveur (un enregistrement DNS « A »). Il deviendra ton identité Matrix (`@toi:ce-domaine`) et ne pourra plus changer. Sans domaine, utilise `sslip.io` : pour l'IP `203.0.113.5`, le domaine `203-0-113-5.sslip.io` marche tout seul.

Sur le serveur, installe Docker et récupère ce dossier :

```bash
curl -fsSL https://get.docker.com | sh
git clone https://github.com/valentinschmitt/friend.git && cd friend/bridges
```

Les ports 80 et 443 doivent être ouverts (pare-feu de l'hébergeur).

## 2. L'installation

```bash
cp .env.example .env
nano .env        # MATRIX_DOMAIN, MATRIX_USER, les messageries voulues, HEMY_CRON_SECRET
./setup.sh
```

`setup.sh` prépare la base, le serveur Matrix et chaque passerelle, crée ton compte Matrix et un accès pour Hemy. Il affiche à la fin :

- `MATRIX_HOMESERVER_URL` et `MATRIX_ACCESS_TOKEN`, à ajouter dans **Vercel → Settings → Environment Variables**, puis redéploie Hemy ;
- ton identifiant et ton mot de passe Matrix, pour l'étape suivante.

`HEMY_CRON_SECRET` doit avoir la même valeur que `CRON_SECRET` dans Vercel : c'est ce qui permet au serveur de prévenir Hemy toutes les 15 minutes. Sans lui, Hemy ne lit les messages qu'une fois par nuit (avant la revue du matin) et quand tu touches « Lire maintenant » dans l'appli.

Le script se relance sans risque, par exemple après avoir ajouté une messagerie dans `COMPOSE_PROFILES`.

## 3. Connecter tes messageries

Ouvre [app.element.io](https://app.element.io), touche « Modifier » à côté du serveur d'accueil et mets `https://<ton domaine>`, puis connecte-toi avec l'identifiant et le mot de passe affichés. Pour chaque messagerie, démarre une discussion avec son robot et envoie-lui `login` :

| Messagerie | Robot | Connexion |
|---|---|---|
| WhatsApp | `@whatsappbot:<domaine>` | `login qr`, puis dans WhatsApp : Appareils connectés → Connecter un appareil, et scanne le QR code. |
| SMS / RCS | `@gmessagesbot:<domaine>` | `login qr`, puis dans Google Messages : Associer un appareil → scanne. Le téléphone doit rester allumé et connecté. |
| Instagram, Messenger | `@facebookbot:<domaine>` | `login`, choisis Instagram ou Messenger, puis suis les instructions du robot. |
| Telegram | `@telegrambot:<domaine>` | `login`, puis ton numéro et le code reçu dans Telegram. |

Les conversations apparaissent dans Element et, quelques minutes plus tard, dans l'appli Hemy (Réglages → Messageries). Choisis celles que Hemy peut lire ; relie chaque conversation privée à sa fiche si ce n'est pas fait automatiquement (Hemy relie tout seul quand le numéro ou le nom correspond à une seule fiche).

**Risques à connaître.** WhatsApp, Instagram et Messenger n'autorisent pas officiellement ces connexions : le risque pour le compte est faible avec un usage personnel normal, mais pas nul. Meta peut demander des vérifications de sécurité. Telegram et Google Messages ne posent pas de problème.

## 4. Au quotidien

```bash
docker compose ps                  # tout tourne ?
docker compose logs -f whatsapp    # que fait la passerelle WhatsApp ?
docker compose pull && docker compose up -d   # mettre à jour
```

Pour sauvegarder, copie le dossier `data/` (serveur arrêté : `docker compose stop`). Il contient tes sessions de messagerie : garde-le pour toi.

Les messages sont stockés en clair sur ton serveur, dans la base de Synapse, comme ils l'étaient dans ta messagerie. Le serveur Matrix ne communique avec aucun autre serveur (fédération coupée) et n'accepte pas d'inscriptions.
