# Déroulé de la démonstration (≈ 12 minutes)

Ce déroulé suit, dans l'ordre, les 6 points demandés dans l'énoncé du mini-projet.
Toutes les commandes sont pour l'environnement local (`local/`, voir [local/README.md](../local/README.md)).
Pour gagner de la place, on note :

```bash
K="docker compose -f local/docker-compose.yml exec k3s kubectl"
```

(sur la VM, remplacer `$K` par `kubectl`).

| Adresse | Quoi |
|---|---|
| http://localhost:30080 | Quiz Live |
| http://localhost:8082 | Jenkins |
| http://localhost:8090 | Nagios (`nagiosadmin` / `quizlive`) |
| http://localhost:30030 | Grafana |

**Avant la démo** : 3 comptes déjà créés (1 animateur, 2 participants), un quiz préparé
(« Créer un quiz »), 2 téléphones (ou 2 navigateurs en navigation privée), un terminal
avec les logs ouverts : `$K logs -l app=quiz-live --prefix -f`.

---

## 1. Pipeline CI/CD et déploiement sur Kubernetes

1. Modifier un texte visible (par ex. le sous-titre de `public/index.html`), puis :
   ```bash
   git commit -am "Démo : nouveau sous-titre" && git push
   ```
2. Jenkins (≤ 2 min, Poll SCM) : **Checkout → Build image → Tests → Push → Deploy Kubernetes → Smoke test**.
   Montrer l'étape *Tests* (11 tests dont le mode quiz) et le *Smoke test* (`Réplicas prêts : 3 / 3`).
3. À dire : si un test échoue, rien n'est déployé ; si le déploiement échoue, Jenkins fait
   `kubectl rollout undo` (bloc `post { failure }`).

## 2. Plusieurs réplicas du serveur WebSocket

```bash
$K get deploy quiz-live          # READY 3/3
$K get pods -l app=quiz-live -o wide
```
À dire : les 3 Pods partagent l'état grâce à **Redis** (données) et à l'**adaptateur
Socket.IO Redis** (un vote reçu par le Pod A est diffusé aux clients du Pod B et C).

## 3. Un client garde sa connexion avec le même Pod (logs)

1. Ouvrir le quiz sur un téléphone : en bas de page, « Connecté au serveur : quiz-live-xxxxx ».
2. Dans les logs :
   ```
   [quiz-live-7d9c-abcde] client Xy12 connecté (sara)
   [quiz-live-7d9c-abcde] client Xy12 a rejoint le quiz 3887
   [quiz-live-7d9c-abcde] quiz 3887 : sara répond 1 à la question 1
   ```
   Toutes les lignes de ce client portent **le même nom de Pod**.
3. À dire : le Service a `sessionAffinity: ClientIP` (k8s/app.yaml), donc les requêtes d'une même
   IP vont toujours au même Pod. Une WebSocket reste de toute façon sur le Pod où elle a été ouverte ;
   l'affinité sert surtout aux reconnexions.
   **Limite à connaître** : derrière un NAT (tous les téléphones sur le même Wi-Fi, ou le
   port-forward de Docker Desktop), tous les clients peuvent avoir la même IP et tomber sur
   le même Pod. La solution plus robuste est l'affinité par **cookie** de l'Ingress Nginx
   (`k8s/ingress.yaml`, annotation `nginx.ingress.kubernetes.io/affinity: cookie`).

## 4. Plusieurs utilisateurs et résultats en temps réel

1. Écran de projection (animateur) : le **QR code** et le code à 4 chiffres.
2. Les participants scannent et attendent. L'animateur clique **Commencer le quiz**.
3. Chaque réponse fait bouger les barres de l'écran en direct (« 2 réponses »…),
   même si les participants sont sur des Pods différents.
4. **Révéler la bonne réponse** : la bonne barre passe en vert, chaque téléphone affiche
   « Bonne réponse ! » ou « Raté », et le **classement** apparaît (1000 points maximum,
   −20 par seconde de réflexion, 500 minimum).
5. **Question suivante**… puis **Terminer** : classement final.
   (Le mode **sondage** reste disponible : « Créer un sondage », votes modifiables, graphique.)

## 5. Mise à jour sans interruption volontaire des connexions

1. Pendant qu'un quiz est ouvert sur les téléphones, pousser une modification (étape 1) ou :
   ```bash
   $K rollout restart deployment/quiz-live
   $K get pods -l app=quiz-live -w
   ```
2. Ce qu'on observe et ce qu'il faut expliquer :
   - `maxUnavailable: 0`, `maxSurge: 1` : un nouveau Pod démarre, devient **prêt**
     (readinessProbe `/health`), et seulement ensuite un ancien Pod est arrêté. On a toujours 3 Pods prêts.
   - Avant l'arrêt d'un ancien Pod : `preStop: sleep 5` laisse le temps au Pod de sortir du Service,
     puis le serveur reçoit **SIGTERM** et ferme proprement ses WebSockets.
   - Les clients de ce Pod voient « Reconnexion… » environ 1 seconde : Socket.IO se reconnecte
     **automatiquement** sur un autre Pod, et comme tout est dans Redis, **aucune réponse ni aucun
     point n'est perdu** (la page recharge l'état du quiz).
   - Une WebSocket est une connexion longue liée à un Pod : on ne peut pas la « déplacer ».
     Le but est donc : aucune coupure de service, pas de perte de données, reconnexion transparente.

## 6. Nagios détecte la baisse des réplicas prêts et alerte

1. Ouvrir Nagios → *Services* : `Quiz Live - replicas prets` est **OK** (`3/3 réplicas prêts`).
2. Dans un terminal, suivre le fichier des alertes :
   ```bash
   docker compose -f local/docker-compose.yml exec nagios tail -f /opt/nagios/var/alertes-quiz.log
   ```
3. **Baisse partielle → WARNING** :
   ```bash
   $K scale deployment quiz-live --replicas=2
   ```
   En 1 à 2 minutes (2 vérifications de suite = état **HARD**) : `Quiz Live - replicas prets` passe en
   **WARNING** (`seulement 2/3 réplicas prêts`) et une ligne
   `[PROBLEM] k3s / Quiz Live - replicas prets = WARNING` s'ajoute dans `alertes-quiz.log`.
   (La sonde attend **au moins 3** réplicas prêts : paramètre `!3` dans `quiz-live.cfg`.)
4. **Plus aucun réplica prêt → CRITICAL** :
   ```bash
   $K scale deployment redis --replicas=0
   ```
   `/health` répond 500 (Redis absent) → la readinessProbe échoue → **0/2 prêts** → **CRITICAL**,
   `Redis - replicas prets` aussi.
5. Réparer :
   ```bash
   $K scale deployment redis --replicas=1
   $K scale deployment quiz-live --replicas=3
   ```
   Nagios repasse **OK** et écrit `[RECOVERY]` dans le fichier.
6. À dire : la sonde (`local/nagios/plugins/check_replicas.sh`) lit dans Prometheus
   `kube_deployment_status_replicas_ready` (Pods dont la readinessProbe réussit) et le compare au
   nombre attendu : tous prêts = **OK (0)**, une partie = **WARNING (1)**, aucun = **CRITICAL (2)**,
   Prometheus muet = **UNKNOWN (3)**. Le contact `equipe-quiz` reçoit l'alerte (fichier ici ; e-mail
   possible avec `notify-service-by-email`).
