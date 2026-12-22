# Monitoring de Quiz Live : Nagios, Prometheus, Grafana, Loki

Tout est **automatique** : `local/start.ps1` (ou `start.sh`) démarre et configure l'ensemble,
et chaque build Jenkins réapplique la configuration du monitoring présente dans le dépôt.
Aucun clic de configuration dans les interfaces.

```
                    ┌──────────────── cluster k3s ────────────────────────────────┐
 navigateur ──────► │ quiz-live x3  ──GET /metrics──►  Prometheus ──► Grafana      │
                    │   │ logs                          ▲   règles       ▲        │
                    │   ▼                               │   d'alerte     │        │
                    │ Alloy ──────────────────────► Loki ───────────────┘        │
                    │ kube-state-metrics (réplicas, redémarrages) ──► Prometheus   │
                    └──────────────────────────────────────────────────────────────┘
 Nagios (conteneur) ── sondes HTTP / TCP + interroge Prometheus ──► états OK / WARNING / CRITICAL
 Jenkins ── étape Deploy : kubectl apply -f k8s/monitoring/  (GitOps "léger")
```

| Outil | Rôle | Adresse | Identifiants |
|---|---|---|---|
| **Grafana** | Tableau de bord « Quiz Live » : métriques + logs | http://localhost:30030 | lecture sans compte ; `admin` / `quizlive` pour modifier |
| **Prometheus** | Collecte des métriques, règles d'alerte | http://localhost:30090 (onglet *Alerts*) | — |
| **Nagios** | Supervision : l'application répond-elle ? réplicas prêts ? | http://localhost:8090 | `nagiosadmin` / `quizlive` |
| **Loki + Alloy** | Logs de tous les Pods (consultés dans Grafana) | via Grafana → *Explore* → Loki | — |

---

## 1. Démarrer (étape par étape)

1. **Docker Desktop** → Settings → Resources : **6 Go de RAM** minimum (k3s + Jenkins + monitoring).
2. Récupérer le code :
   ```bash
   git checkout ci/jenkins-pipeline
   git pull
   ```
3. `jenkins-home.tar.gz` dans le dossier `local/` (inchangé : le monitoring n'a pas besoin d'un nouveau Jenkins).
4. Lancer :
   ```bash
   powershell -ExecutionPolicy Bypass -File local/start.ps1     # Windows (Git Bash ou PowerShell)
   bash local/start.sh                                           # Mac / Linux
   ```
5. Attendre 2 à 3 minutes (premier téléchargement des images de monitoring), puis ouvrir :
   - http://localhost:30030 → le tableau de bord **Quiz Live** s'affiche directement ;
   - http://localhost:8090 → *Services* : 9 services, tous **OK** au bout d'une minute ;
   - http://localhost:30090/targets → 4 jobs **UP** (prometheus, quiz-live x3, kube-state-metrics, cadvisor).

> Stack déjà lancée avant cette version ? `docker compose -f local/docker-compose.yml up -d`
> suffit : il ajoute Nagios et publie les nouveaux ports. Le monitoring dans le cluster est
> installé au prochain build Jenkins (ou tout de suite avec `docker compose -f local/docker-compose.yml up deploy`).

---

## 2. Ce qui est surveillé

### Métriques de l'application (`GET /metrics`, fichier `metrics.js`)
| Métrique | Signification |
|---|---|
| `quiz_websocket_connections` | clients connectés **par Pod** → montre l'affinité de session |
| `quiz_votes_total{type="nouveau"\|"modifie"}` | votes enregistrés |
| `quiz_sondages_crees_total`, `quiz_comptes_crees_total` | activité |
| `quiz_connexions_total{resultat="succes"\|"echec"}` | connexions (attaques par mot de passe visibles) |
| `quiz_http_requests_total{route,status}`, `quiz_http_request_duration_seconds` | trafic, erreurs, latence |
| `quiz_erreurs_total{source}` | erreurs Redis / HTTP / WebSocket |
| `process_*`, `nodejs_*` | CPU, mémoire, event loop de Node.js |

### Tableau de bord Grafana « Quiz Live »
Pods prêts · clients WebSocket · votes et sondages (1 h) · requêtes/s · alertes actives ·
WebSocket **par Pod** · requêtes par code HTTP · latence p95 par route · votes/min ·
CPU et mémoire par Pod · réplicas demandés/disponibles (rolling update Jenkins) ·
redémarrages · **logs de tous les Pods** (Loki).

### Alertes Prometheus (`k8s/monitoring/prometheus.yaml`)
| Alerte | Déclenchement |
|---|---|
| `QuizLiveRepliquesManquantes` | moins de réplicas disponibles que demandés pendant 2 min |
| `QuizLiveIndisponible` | aucun Pod ne répond pendant 1 min |
| `RedisIndisponible` | Redis arrêté pendant 1 min |
| `QuizLiveErreurs5xx` | plus de 0,1 erreur 5xx/s pendant 5 min |
| `QuizLiveRedemarrages` | un Pod redémarre plus de 2 fois en 15 min |

### Services Nagios (`local/nagios/conf.d/quiz-live.cfg`), vérifiés chaque minute
`Quiz Live - /health` · `Quiz Live - page accueil` · `Quiz Live - replicas prets` ·
`Redis - replicas prets` · `API Kubernetes` · `Prometheus` · `Prometheus - alertes actives` ·
`Grafana` · `Jenkins - interface web`.

Les sondes « replicas prets » lisent `kube_deployment_status_replicas_ready` (au moins 3 prêts
attendus pour quiz-live, 1 pour Redis). Les alertes vont au contact `equipe-quiz`, qui les écrit
dans `/opt/nagios/var/alertes-quiz.log` du conteneur Nagios. Démonstration pas à pas : [DEMO.md](DEMO.md).

---

## 3. Démonstration (5 minutes)

1. **Affinité de session** : ouvrir l'application dans 2 navigateurs, voter.
   Grafana → *Clients WebSocket par Pod* : chaque client reste sur **un** Pod.
   Panneau *Logs* : les lignes `[quiz-live-xxxxx] vote de ...` montrent quel Pod a traité le vote.
2. **Déploiement sans coupure** : `git push` → Jenkins → Grafana *Réplicas demandés / disponibles*
   ne descend jamais sous 3 pendant le rolling update ; Nagios reste vert.
3. **Panne simulée** :
   ```bash
   docker compose -f local/docker-compose.yml exec k3s kubectl scale deploy redis --replicas=0
   ```
   En 1 à 2 minutes : Nagios passe en **CRITICAL** (`/health`, réplicas), Prometheus déclenche
   `RedisIndisponible` et `QuizLiveIndisponible`, Grafana affiche les alertes en rouge.
   Réparer :
   ```bash
   docker compose -f local/docker-compose.yml exec k3s kubectl scale deploy redis --replicas=1
   ```

---

## 4. Modifier le monitoring (GitOps léger)

Tout est dans le dépôt : modifier, `git push`, et **Jenkins applique** au build suivant.

| Je veux… | Fichier |
|---|---|
| ajouter une alerte | `k8s/monitoring/prometheus.yaml` (section `alertes.yml`) |
| modifier le tableau de bord | Grafana → *Edit* → *Export* → *Export as JSON*, puis coller dans `k8s/monitoring/grafana.yaml` (`quiz-live.json`) |
| ajouter un service Nagios | `local/nagios/conf.d/quiz-live.cfg` puis `docker compose -f local/docker-compose.yml restart nagios` |
| ajouter une métrique applicative | `metrics.js` + l'appel dans `server.js` |

L'étape *Deploy* du `Jenkinsfile` fait `kubectl apply -f k8s/monitoring/` puis redémarre
Prometheus / Grafana / Loki / Alloy **uniquement si** le dossier `k8s/monitoring` a changé
(annotation `quiz-live/config-rev` = dernier commit de ce dossier).

---

## 5. Pourquoi ces choix (et pistes d'amélioration)

**Loki plutôt qu'ELK.** Elasticsearch seul demande 2 à 4 Go de RAM et une JVM ; Loki + Alloy
tournent avec quelques centaines de Mo, s'intègrent dans le même Grafana que les métriques
(un seul outil pour la démo) et suffisent pour filtrer les logs par Pod. ELK se justifie
pour de la recherche plein texte sur de gros volumes, ce qui n'est pas le cas ici.

**Prometheus + Grafana et Nagios sont complémentaires.** Nagios répond à « est-ce que ça
marche maintenant ? » (OK / CRITICAL, vu de l'extérieur, comme un utilisateur) ; Prometheus
et Grafana répondent à « comment ça se comporte dans le temps et pourquoi ? ».

**Améliorations possibles, par ordre d'intérêt :**
1. **GitOps complet avec Argo CD** : Jenkins ne fait plus `kubectl apply` ; il pousse le nouveau
   tag d'image dans `k8s/` et Argo CD synchronise le cluster avec Git (historique, retour
   arrière par `git revert`, état du cluster visible dans une interface). C'est l'étape
   naturelle après le GitOps léger actuel.
2. **Alertmanager** : envoyer les alertes Prometheus par e-mail / Discord / Slack.
3. **Exporter Redis** (`oliver006/redis_exporter`) : mémoire et commandes Redis dans Grafana.
4. **Tracing (OpenTelemetry + Tempo)** : suivre une requête de bout en bout ; utile surtout
   avec plusieurs services, donc moins prioritaire ici.
