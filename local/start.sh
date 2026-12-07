
#!/usr/bin/env bash
set -e

# Toujours travailler depuis le dossier du script
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"

# Chemin Windows compatible avec Docker Desktop
SCRIPT_DIR_WIN="$(cygpath -m "$SCRIPT_DIR")"

# Éviter la conversion automatique des chemins par Git Bash
export MSYS_NO_PATHCONV=1

# Même nom que le volume déclaré dans docker-compose.yml
VOL="quiz-live-jenkins-data"

echo "==> Vérification de Docker"
docker info >/dev/null 2>&1 || {
  echo "ERREUR : Docker Desktop n'est pas démarré."
  exit 1
}

echo "==> Vérification de l'archive Jenkins"
if [ ! -f "$SCRIPT_DIR/jenkins-home.tar.gz" ]; then
  echo "ERREUR : jenkins-home.tar.gz introuvable dans $SCRIPT_DIR"
  exit 1
fi

echo "==> Création du volume Jenkins"
docker volume create "$VOL" >/dev/null

echo "==> Vérification des données Jenkins"
if docker run --rm \
  --mount "type=volume,source=$VOL,target=/data" \
  alpine:3.20 \
  sh -c 'test -f /data/config.xml'
then
  echo "==> Données Jenkins déjà présentes : restauration ignorée."
else
  echo "==> Restauration de la sauvegarde Jenkins"

  docker run --rm \
    --mount "type=volume,source=$VOL,target=/data" \
    --mount "type=bind,source=$SCRIPT_DIR_WIN,target=/backup" \
    alpine:3.20 \
    sh -c 'tar xzf /backup/jenkins-home.tar.gz -C /data'

  echo "==> Restauration terminée."
fi

echo "==> Construction et démarrage des services"
cd "$SCRIPT_DIR"

docker compose up -d --build

echo ""
echo "======================================"
echo " Jenkins et les services sont lancés !"
echo " Jenkins : http://localhost:8082"
echo " Application : http://localhost:30080"
echo " Grafana     : http://localhost:30030  (admin / quizlive)"
echo " Prometheus  : http://localhost:30090"
echo " Nagios      : http://localhost:8090   (nagiosadmin / quizlive)"
echo "======================================"
