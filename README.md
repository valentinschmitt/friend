# Hemy

Le compagnon qui t'aide à entretenir tes relations : il se souvient de ce qui se dit, connaît ton cercle social et te suggère le bon geste au bon moment. La vision complète et la feuille de route sont dans [docs/VISION.md](docs/VISION.md).

```
server/   API + mémoire (Node, TypeScript, Postgres) + Hemy (Claude)
app/      appli mobile Android, portable sur iOS (Expo / React Native)
bridges/  messageries : serveur Matrix + passerelles mautrix, sur un petit serveur à toi
docs/     vision et feuille de route
```

## Démarrer

Il te faut Node 22 ou plus récent, un téléphone Android et un compte sur la [console Anthropic](https://console.anthropic.com).

### 1. Le serveur

```bash
cd server
npm install
cp .env.example .env
```

Remplis `.env` :
- `HEMY_API_TOKEN` : une longue chaîne aléatoire. Le fichier donne la commande pour en générer une.
- `ANTHROPIC_API_KEY` : ta clé API. Autre option : connecte-toi avec `ant auth login` et laisse ce champ vide.
- `HEMY_USER_NAME` : ton prénom.

Puis lance le serveur :

```bash
npm run dev
```

Les données sont stockées dans `server/data/`, dans un Postgres embarqué : rien d'autre à installer. Pour un vrai Postgres, renseigne `DATABASE_URL`.

### 2. L'appli

```bash
cd app
npm install
npx expo start
```

Deux façons de l'ouvrir sur le téléphone :

- **Expo Go** (le plus rapide) : installe Expo Go depuis le Play Store et scanne le QR code. Tout marche, sauf le gros bouton de dictée. Utilise le micro du clavier à la place.
- **Development build** (dictée intégrée) : branche le téléphone en USB et lance `npx expo run:android`. Il faut Android Studio. Sans Android Studio, `npx eas-cli@latest build --profile development --platform android` fait la compilation dans le cloud.

- **APK autonome** (une vraie appli, sans ordinateur) : `npx eas-cli@latest build --profile preview --platform android`. La compilation se fait dans le cloud d'Expo, avec un compte gratuit. L'APK pointe d'office sur le serveur Vercel ; voir `eas.json` pour changer l'adresse.

Au premier lancement, ouvre **Réglages** (la roue dentée) :
- l'adresse du serveur est devinée si ton téléphone et ton ordinateur sont sur le même Wi-Fi ;
- colle le jeton `HEMY_API_TOKEN`, puis touche « Enregistrer et tester ».

### 3. Les tests

```bash
cd server
npm test
```

Les tests utilisent une base en mémoire et un faux Claude : ils sont gratuits et ne passent pas par l'API. Pour les lancer contre un vrai Postgres, définis `TEST_DATABASE_URL` : chaque test y crée son propre schéma.

## Héberger le serveur sur Vercel

Le serveur se déploie tel quel sur Vercel, dans la région de Francfort. L'avantage : du HTTPS, un accès depuis n'importe où, et plus besoin de laisser ton ordinateur allumé.

1. Crée un projet Vercel à partir de ce repo, avec **Root Directory : `server`**. Vercel reconnaît l'appli Hono tout seul.
2. Dans l'onglet **Storage** du projet, ajoute une base **Neon** (Postgres) en région Frankfurt et connecte-la au projet. La variable `DATABASE_URL` est ajoutée automatiquement.
3. Dans **Settings → Environment Variables**, ajoute `HEMY_API_TOKEN`, `ANTHROPIC_API_KEY` et `HEMY_USER_NAME`. Ajoute aussi `HEMY_TIMEZONE` si tu n'es pas en France, et `CRON_SECRET` (une longue chaîne aléatoire) pour protéger la tâche de nuit. Pour les messageries, ajoute plus tard `MATRIX_HOMESERVER_URL` et `MATRIX_ACCESS_TOKEN` (voir [bridges/README.md](bridges/README.md)).
4. Redéploie. Dans l'appli, va dans **Réglages** et mets l'adresse `https://<ton-projet>.vercel.app`.

Les tables sont créées automatiquement au premier appel. Une tâche planifiée (`vercel.json`) prépare la revue du matin chaque nuit, vers 4 ou 5 heures, heure de Paris. L'appli doit pointer sur l'adresse de **production** : les déploiements « preview » sont protégés par la connexion Vercel, et l'appli ne peut pas s'y connecter.

## Comment ça marche

1. **Noter** : tu dictes ou tu écris une note (« Café avec Léa, elle commence chez Doctolib en janvier… »). Claude en extrait les personnes, les faits, les liens, les échanges et ce qu'il faut suivre.
2. **Proches** : ton cercle par proximité ou par ancienneté du dernier contact, plus ce qui arrive bientôt. Chaque fiche regroupe tout ce que tu sais d'une personne.
3. **Aujourd'hui** : chaque matin, Hemy passe ton cercle en revue et te propose 2 ou 3 gestes (un anniversaire, des nouvelles à prendre, un lien qui s'éteint), avec un brouillon quand il s'agit d'un message. Une notification t'attend au réveil, à 6h30 par défaut ; l'heure se règle dans **Réglages**. Le téléphone programme lui-même les notifications des 14 prochains jours : elles tombent à l'heure, sans service de notifications à configurer. Elles sont reprogrammées à chaque ouverture de l'appli.
4. **Hemy** : tu lui parles comme à un ami avisé. Il consulte la mémoire, te conseille et retient ce que tu lui racontes. Il peut aussi te proposer un brouillon : **Envoyer** ouvre WhatsApp, SMS ou Telegram avec le message prêt, et c'est toi qui l'envoies. Pour Instagram et Messenger, le message est copié et il ne reste qu'à le coller.

   **À voix haute** : le casque en haut de la discussion ouvre une conversation sans les mains. Tu parles, Hemy répond de vive voix, puis le micro se rouvre tout seul ; toucher le bouton pendant qu'il parle lui coupe la parole. « Faire le tour de mes relations » lance le **tour du cercle** : Hemy passe tes proches en revue un par un, des plus proches aux plus lointains, te demande des nouvelles, retient ce que tu lui dis et propose un geste quand il s'impose. Tu peux t'arrêter quand tu veux : le tour reprend là où il s'était arrêté, et une personne vue il y a plus de 30 jours repasse dans le tour. La voix est celle du téléphone (synthèse vocale d'Android) : pour une voix plus naturelle, installe une voix française « améliorée » dans les réglages de synthèse vocale d'Android. Il faut l'APK ou un development build.

5. **Messageries** (facultatif) : Hemy lit les conversations WhatsApp, SMS, Telegram, Instagram et Messenger que tu choisis de suivre, en retient l'essentiel et peut envoyer tes brouillons, toujours sur ton appui. Il faut un petit serveur pour les passerelles : tout est expliqué dans [bridges/README.md](bridges/README.md).

Hemy utilise un modèle par tâche, pour ne payer le plus cher que là où il se voit :

| Tâche | Modèle par défaut | Variable |
|---|---|---|
| Discussion, écrite ou à voix haute | `claude-sonnet-5-5` | `HEMY_CHAT_MODEL` |
| Notes et messages rangés dans la mémoire | `claude-sonnet-5-5` | `HEMY_EXTRACT_MODEL` |
| Revue du matin (un appel par jour) | `claude-opus-5-5` | `HEMY_REVIEW_MODEL` |

`HEMY_MODEL` impose un même modèle à toutes les tâches qui n'ont pas leur propre variable. Pour l'extraction, `claude-haiku-5-5` coûte environ 20 fois moins cher que Sonnet : à essayer sur quelques vraies notes avant de l'adopter. La conversation est mise en cache : pendant un long échange, l'historique déjà envoyé est relu depuis le cache plutôt que repayé. Si Claude refuse une requête pour une raison de sécurité, l'API la rejoue automatiquement sur un modèle de secours (`fallbacks: "default"`), sauf avec Haiku, qui n'en a pas.
