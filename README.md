# Hemy

Le compagnon qui t'aide à entretenir tes relations : il se souvient de ce qui se dit, connaît ton cercle social et te suggère le bon geste au bon moment. La vision complète et la feuille de route sont dans [docs/VISION.md](docs/VISION.md).

```
server/   API + mémoire (Node, TypeScript, Postgres) + Hemy (Claude)
app/      appli mobile Android, portable sur iOS (Expo / React Native)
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

Au premier lancement, ouvre **Réglages** (la roue dentée) :
- l'adresse du serveur est devinée si ton téléphone et ton ordinateur sont sur le même Wi-Fi ;
- colle le jeton `HEMY_API_TOKEN`, puis touche « Enregistrer et tester ».

### 3. Les tests

```bash
cd server
npm test
```

Les tests utilisent une base en mémoire et un faux Claude : ils sont gratuits et ne passent pas par l'API.

## Comment ça marche

1. **Noter** : tu dictes ou tu écris une note (« Café avec Léa, elle commence chez Doctolib en janvier… »). Claude en extrait les personnes, les faits, les liens, les échanges et ce qu'il faut suivre.
2. **Proches** : ton cercle par proximité ou par ancienneté du dernier contact, plus ce qui arrive bientôt. Chaque fiche regroupe tout ce que tu sais d'une personne.
3. **Hemy** : tu lui parles comme à un ami avisé. Il consulte la mémoire, te conseille et retient ce que tu lui racontes. Il peut aussi te proposer un brouillon : **Envoyer** ouvre WhatsApp, SMS ou Telegram avec le message prêt, et c'est toi qui l'envoies. Pour Instagram et Messenger, le message est copié et il ne reste qu'à le coller.

Hemy utilise le modèle `claude-opus-5-5`. Si Claude refuse une requête pour une raison de sécurité, l'API la rejoue automatiquement sur un modèle de secours (`fallbacks: "default"`).
