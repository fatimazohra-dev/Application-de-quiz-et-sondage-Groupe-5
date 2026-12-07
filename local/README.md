# Quiz Live en local : même état, zéro configuration

Tout l'environnement tourne dans des conteneurs sur **votre PC**, sans VM :

| Conteneur | Rôle |
|---|---|
| `k3s` | Cluster Kubernetes 1.37 (remplace Minikube) |
| `jenkins` | **Le même Jenkins** que celui d'Anass : job `quiz-live`, historique des builds, comptes, credentials Docker Hub, plugins |
| `deploy` | À chaque démarrage : installe le monitoring dans le cluster ; la première fois, remet aussi l'application (Redis + 3 réplicas), puis s'arrête |
| `nagios` | Supervision : application, réplicas, Jenkins, Prometheus, Grafana |

Dans le cluster : Prometheus, Grafana, Loki et Alloy (voir [docs/MONITORING.md](../docs/MONITORING.md)).

La credential `kubeconfig` de Jenkins est reconfigurée **automatiquement** vers le cluster local
à chaque démarrage (`init.groovy.d/kubeconfig-credential.groovy`).

## Démarrer (3 étapes)

1. Installer **Docker Desktop** et **Git**, démarrer Docker Desktop
   (Paramètres → Resources : au moins **6 Go de RAM**).
2. Cloner le dépôt, puis copier dans le dossier `local/` le fichier **`jenkins-home.tar.gz`**
   reçu d'Anass (partagé en privé : il contient les credentials).
   ```bash
   git clone -b ci/jenkins-pipeline https://github.com/fatimazohra-dev/Application-de-quiz-et-sondage-Groupe-5
   ```
3. Lancer :
   - Windows (PowerShell) :
     ```bash
     powershell -ExecutionPolicy Bypass -File local\start.ps1
     ```
   - Windows (Git Bash) : mettre `/` et non `\` (Git Bash supprime les `\`) :
     ```bash
     powershell -ExecutionPolicy Bypass -File local/start.ps1
     ```
   - Mac / Linux :
     ```bash
     bash local/start.sh
     ```

Première fois : 5 à 10 minutes (téléchargement des images). Ensuite :

| Adresse | Quoi |
|---|---|
| http://localhost:8082 | Jenkins (mêmes identifiants que sur le Jenkins d'Anass) |
| http://localhost:30080 | L'application Quiz Live (servie par Kubernetes) |
| http://localhost:30030 | Grafana : tableau de bord Quiz Live (lecture sans compte, `admin` / `quizlive`) |
| http://localhost:30090 | Prometheus (métriques, alertes) |
| http://localhost:8090 | Nagios (`nagiosadmin` / `quizlive`) |

## Au quotidien

```bash
docker compose -f local/docker-compose.yml stop     # arrêter (tout est conservé)
docker compose -f local/docker-compose.yml start    # relancer
docker compose -f local/docker-compose.yml ps       # état des conteneurs
```

Commandes Kubernetes (sans rien installer) :
```bash
docker compose -f local/docker-compose.yml exec k3s kubectl get pods -o wide
docker compose -f local/docker-compose.yml exec k3s kubectl logs -l app=quiz-live --prefix -f
```

Un `git push` déclenche un build dans les 2 minutes (Poll SCM) : build → tests → push Docker Hub
→ déploiement dans **votre** cluster local.

## Repartir de zéro

```bash
docker compose -f local/docker-compose.yml down -v   # conteneurs + volumes k3s (cluster, monitoring)
docker volume rm quiz-live-jenkins-data              # volume Jenkins : "external", jamais supprimé par down -v
```
Puis relancer `start` : l'état Jenkins est restauré depuis `jenkins-home.tar.gz`
(le message `Restauration de l'etat Jenkins` doit apparaître).

Si `docker volume rm` répond `volume is in use`, un ancien conteneur l'utilise encore :
```bash
docker rm -f $(docker ps -aq --filter volume=quiz-live-jenkins-data)
```

## Important

- `jenkins-home.tar.gz` contient le token Docker Hub : **ne jamais le committer**
  (il est dans `.gitignore`) ni le publier.
- Ports utilisés : 8082, 8090, 30030, 30080, 30090, 6443. S'ils sont occupés, arrêtez l'autre programme.
