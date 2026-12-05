#!/usr/bin/env bash
# Prépare et lance le serveur Matrix de Hemy et ses passerelles.
# À lancer depuis ce dossier, après avoir rempli .env. On peut le relancer sans risque :
# il ne refait que ce qui manque (par exemple après avoir ajouté une messagerie).
set -euo pipefail
cd "$(dirname "$0")"

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }
secret() { head -c 24 /dev/urandom | od -An -tx1 | tr -d ' \n'; }

command -v docker >/dev/null || die "Docker n'est pas installé (voir README.md)."
[[ -f .env ]] || die "Copie .env.example en .env et remplis-le d'abord."

# Les secrets générés sont ajoutés à la fin de .env, une fois pour toutes.
add_secret() {
  grep -q "^$1=" .env || { [[ -n "$(tail -c1 .env)" ]] && echo >> .env; echo "$1=$(secret)" >> .env; }
}
grep -q '^# Généré par setup.sh' .env || printf '\n# Généré par setup.sh : ne pas modifier ni partager.\n' >> .env
add_secret POSTGRES_PASSWORD
add_secret MATRIX_PASSWORD
add_secret DOUBLEPUPPET_AS_TOKEN
add_secret DOUBLEPUPPET_HS_TOKEN

set -a; source .env; set +a
[[ -n "${MATRIX_DOMAIN:-}" ]] || die "MATRIX_DOMAIN est vide dans .env."
[[ "${MATRIX_USER:-}" =~ ^[a-z0-9._=-]+$ ]] || die "MATRIX_USER doit être en minuscules, sans espace (ex. val)."
MXID="@${MATRIX_USER}:${MATRIX_DOMAIN}"
export MXID

BRIDGES=()
for profile in ${COMPOSE_PROFILES//,/ }; do
  case "$profile" in
    whatsapp|gmessages|meta|telegram) BRIDGES+=("$profile") ;;
    ticker) [[ -n "${HEMY_CRON_SECRET:-}" ]] || die "Le profil ticker a besoin de HEMY_CRON_SECRET dans .env." ;;
    *) die "Profil inconnu dans COMPOSE_PROFILES : $profile" ;;
  esac
done
if [[ " ${BRIDGES[*]} " == *" telegram "* ]]; then
  [[ "${TELEGRAM_API_ID:-}" =~ ^[0-9]+$ && -n "${TELEGRAM_API_HASH:-}" ]] ||
    die "Telegram a besoin de TELEGRAM_API_ID et TELEGRAM_API_HASH (https://my.telegram.org/apps)."
fi

# yq modifie les fichiers YAML ; il tourne en root pour écrire dans les dossiers des conteneurs.
yq() { docker run --rm -i --user 0 -e MXID -e MATRIX_DOMAIN -e POSTGRES_PASSWORD -e BRIDGE -e PORT -e REGS \
  -e TELEGRAM_API_ID -e TELEGRAM_API_HASH -v "$PWD/data:/data" mikefarah/yq:4 "$@"; }
# Petites commandes de fichiers sur data/, en root : les conteneurs y écrivent sous leur propre utilisateur.
as_root() { docker run --rm --user 0 -v "$PWD/data:/data" --entrypoint sh mikefarah/yq:4 -c "$1"; }

mkdir -p data/synapse data/appservices data/bridges

say "1. Base de données"
docker compose up -d --wait postgres
for db in synapse "${BRIDGES[@]}"; do
  exists=$(docker compose exec -T postgres psql -U matrix -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$db'")
  [[ "$exists" == 1 ]] || docker compose exec -T postgres psql -U matrix -d postgres -qc "CREATE DATABASE $db" && echo "  base $db prête"
done

say "2. Serveur Matrix (Synapse)"
if [[ ! -f data/synapse/homeserver.yaml ]]; then
  docker run --rm -v "$PWD/data/synapse:/data" -e SYNAPSE_SERVER_NAME="$MATRIX_DOMAIN" -e SYNAPSE_REPORT_STATS=no \
    matrixdotorg/synapse:latest generate
  yq -i '
    .public_baseurl = "https://" + strenv(MATRIX_DOMAIN) + "/" |
    .listeners = [{"port": 8008, "type": "http", "tls": false, "x_forwarded": true,
                   "bind_addresses": ["0.0.0.0"], "resources": [{"names": ["client"], "compress": false}]}] |
    .database = {"name": "psycopg2", "args": {"user": "matrix", "password": strenv(POSTGRES_PASSWORD),
                 "database": "synapse", "host": "postgres", "cp_min": 2, "cp_max": 10}} |
    .enable_registration = false |
    .federation_domain_whitelist = [] |
    .trusted_key_servers = [] |
    .suppress_key_server_warning = true |
    .presence.enabled = false |
    .max_upload_size = "100M" |
    .app_service_config_files = []
  ' /data/synapse/homeserver.yaml
fi

# Double puppeting : les messages que tu envoies depuis ton téléphone apparaissent comme
# venant de toi (et pas d'un « fantôme »), ce qui permet à Hemy de savoir qui a écrit.
DOMAIN_RE=${MATRIX_DOMAIN//./\\.}
cat > data/appservices/doublepuppet.yaml <<EOF
id: doublepuppet
url: null
as_token: ${DOUBLEPUPPET_AS_TOKEN}
hs_token: ${DOUBLEPUPPET_HS_TOKEN}
sender_localpart: doublepuppet-$(echo "$DOUBLEPUPPET_HS_TOKEN" | cut -c1-8)
rate_limited: false
namespaces:
  users:
    - regex: '@.*:${DOMAIN_RE}'
      exclusive: false
EOF

say "3. Passerelles : ${BRIDGES[*]:-aucune}"
declare -A PORTS=([whatsapp]=29318 [gmessages]=29336 [meta]=29319 [telegram]=29317)
for BRIDGE in "${BRIDGES[@]}"; do
  export BRIDGE PORT="${PORTS[$BRIDGE]}"
  dir="data/bridges/$BRIDGE"
  if [[ ! -f "$dir/config.yaml" ]]; then
    mkdir -p "$dir"
    docker compose run --rm --no-deps "$BRIDGE" >/dev/null  # écrit la config par défaut
    yq -i '
      .homeserver.address = "http://synapse:8008" |
      .homeserver.domain = strenv(MATRIX_DOMAIN) |
      .appservice.address = "http://" + strenv(BRIDGE) + ":" + strenv(PORT) |
      .appservice.hostname = "0.0.0.0" |
      .appservice.port = (strenv(PORT) | tonumber) |
      .database.type = "postgres" |
      .database.uri = "postgres://matrix:" + strenv(POSTGRES_PASSWORD) + "@postgres/" + strenv(BRIDGE) + "?sslmode=disable" |
      .bridge.permissions = {strenv(MXID): "admin"} |
      .matrix.federate_rooms = false |
      .double_puppet.servers = {} |
      .backfill.enabled = true |
      .backfill.max_initial_messages = 100 |
      .encryption.allow = false |
      .logging.min_level = "info" |
      del(.logging.writers[] | select(.type == "file"))
    ' "/data/bridges/$BRIDGE/config.yaml"
    if [[ "$BRIDGE" == telegram ]]; then
      yq -i '.network.api_id = (strenv(TELEGRAM_API_ID) | tonumber) | .network.api_hash = strenv(TELEGRAM_API_HASH)' \
        /data/bridges/telegram/config.yaml
    fi
    echo "  $BRIDGE configurée"
  fi
  # Toujours à jour, même si on change de jeton.
  yq -i '.double_puppet.secrets = {strenv(MATRIX_DOMAIN): "as_token:'"$DOUBLEPUPPET_AS_TOKEN"'"}' \
    "/data/bridges/$BRIDGE/config.yaml"
  if [[ ! -f "$dir/registration.yaml" ]]; then
    docker compose run --rm --no-deps "$BRIDGE" >/dev/null  # écrit l'inscription auprès de Synapse
  fi
  as_root "cp /data/bridges/$BRIDGE/registration.yaml /data/appservices/$BRIDGE.yaml && chmod 644 /data/appservices/$BRIDGE.yaml"
done

# Synapse charge la liste des passerelles présentes.
REGS=$(cd data/appservices && ls *.yaml | sed 's|^|/appservices/|' | paste -sd, -)
export REGS
yq -i '.app_service_config_files = (strenv(REGS) | split(","))' /data/synapse/homeserver.yaml
# Les fichiers de Synapse appartiennent à son utilisateur (991).
as_root "chown -R 991:991 /data/synapse"

say "4. Démarrage"
docker compose up -d --wait postgres synapse
docker compose restart synapse >/dev/null  # relit la liste des passerelles
docker compose up -d --wait synapse
docker compose up -d

say "5. Ton compte Matrix"
if docker compose exec -T synapse register_new_matrix_user -c /data/homeserver.yaml -u "$MATRIX_USER" \
     -p "$MATRIX_PASSWORD" -a http://localhost:8008 >/dev/null 2>&1; then
  echo "  compte $MXID créé"
else
  echo "  compte $MXID déjà là"
fi

# Un appareil « Hemy » pour le serveur de Hemy, créé une seule fois.
if [[ ! -f data/hemy-token ]]; then
  login=$(docker compose exec -T synapse curl -fsS -X POST http://localhost:8008/_matrix/client/v3/login \
    -H 'Content-Type: application/json' \
    -d "{\"type\":\"m.login.password\",\"identifier\":{\"type\":\"m.id.user\",\"user\":\"$MATRIX_USER\"},\"password\":\"$MATRIX_PASSWORD\",\"device_id\":\"HEMY\",\"initial_device_display_name\":\"Hemy\"}")
  echo "$login" | sed -n 's/.*"access_token":"\([^"]*\)".*/\1/p' > data/hemy-token
  chmod 600 data/hemy-token
fi
[[ -s data/hemy-token ]] || { rm -f data/hemy-token; die "Impossible d'obtenir le jeton de Hemy : relance ./setup.sh."; }

say "C'est prêt."
cat <<EOF

À mettre dans les réglages Vercel de Hemy (Settings → Environment Variables), puis redéployer :

  MATRIX_HOMESERVER_URL=https://${MATRIX_DOMAIN}
  MATRIX_ACCESS_TOKEN=$(cat data/hemy-token)

Pour connecter tes messageries, ouvre https://app.element.io, choisis « Modifier » le serveur
d'accueil et mets https://${MATRIX_DOMAIN}, puis connecte-toi :

  identifiant : ${MATRIX_USER}
  mot de passe : ${MATRIX_PASSWORD}

La marche à suivre pour chaque messagerie est dans README.md.
EOF
