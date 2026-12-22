# Quiz Live

Application de sondages en temps réel (mini-projet DevOps II).

## Lancer l'application (étape 1)

Prérequis : Docker Desktop installé.

```bash
docker compose up --build
```

Puis ouvre http://localhost:3000 dans ton navigateur.

## Tester

1. Clique sur « Créer un sondage », écris une question et des réponses.
2. Tu arrives sur l'écran des résultats, avec un **code à 4 chiffres**.
3. Ouvre un autre onglet (ou ton téléphone sur le même Wi-Fi : http://IP-DE-TON-PC:3000), clique sur « Rejoindre » et tape le code.
4. Vote : le graphique de l'écran bouge tout seul.

## Les fichiers

| Fichier | Rôle |
|---|---|
| `server.js` | Le serveur : crée les sondages, reçoit les votes, envoie les résultats en direct (WebSocket) |
| `public/index.html` | Page d'accueil (rejoindre ou créer) |
| `public/creer.html` | Création d'un sondage |
| `public/vote.html` | Page du participant |
| `public/connexion.html` | Connexion et création de compte |
| `public/mon-espace.html` | Mes sondages (animateur) et mes votes (participant) |
| `public/ecran.html` | Écran de projection : code, QR code et résultats en direct |
| `public/creer-quiz.html` | Création d'un quiz (questions + bonne réponse) |
| `public/quiz.html` | Page du participant au quiz (réponse, correction, score, rang) |
| `public/quiz-ecran.html` | Écran du quiz : pilotage par l'animateur, réponses en direct, classement |
| `public/style.css` | L'apparence (feuille de style commune) |
| `public/common.js` | Code partagé : en-tête, barres de résultats animées, état de connexion |
| `public/favicon.svg` | Icône de l'application |
| `Dockerfile` | Fabrique l'image Docker du serveur |
| `docker-compose.yml` | Lance le serveur et Redis ensemble |

## Ce qui rend l'application plus professionnelle

- Interface unifiée (en-tête, couleurs, typographie), adaptée mobile et grand écran.
- Écran de projection avec **QR code** (`/api/qr?code=XXXX`), bouton « Copier le lien » et « Plein écran ».
- Pastille « En direct / Reconnexion… » liée à l'état du WebSocket.
- Résultats animés, option en tête mise en évidence, « Ton vote » signalé au participant.
- Création de sondage plus fluide : suppression de réponses, compteur de caractères, validation claire.
- Serveur : limites de longueur, erreurs Redis gérées sans plantage, en-têtes de sécurité.
- Accessibilité : labels, `aria-live`, barres de progression annoncées, focus visible.

## Comptes, votes modifiables et espace personnel

- **Compte obligatoire** pour voter et pour créer un sondage : inscription (`connexion.html?mode=inscription`), connexion, déconnexion.
- Mots de passe hachés avec **scrypt** (jamais stockés en clair). La connexion est un cookie `httpOnly` dont la session est conservée dans Redis, donc valable quel que soit le Pod.
- **Un vote par compte et par sondage, modifiable** : revenir sur la page de vote et choisir une autre réponse met les résultats à jour pour tout le monde (le total ne change pas).
- `mon-espace.html` :
  - **Mes sondages** : les sondages créés, avec résultats en direct, code, lien de vote et écran de projection.
  - **Mes votes** : les sondages auxquels on a participé, avec son choix, et un bouton « Modifier mon vote ».
- Les sondages et les votes sont conservés 7 jours dans Redis.
- Limite de tentatives sur la connexion et l'inscription (30 par IP et par 15 min).

| Route | Rôle |
|---|---|
| `POST /api/inscription`, `POST /api/connexion`, `POST /api/deconnexion` | Gestion du compte |
| `GET /api/me` | Utilisateur connecté |
| `GET /api/mes-sondages`, `GET /api/mes-votes` | Espace personnel |

## Pourquoi Redis ?

Redis stocke les sondages et les votes, et permet à plusieurs copies du serveur
(plusieurs Pods Kubernetes) de se transmettre les résultats. Sans lui, un vote reçu
par un Pod ne serait pas vu par les clients connectés à un autre Pod.

## Mode quiz (bonnes réponses, points, classement)

En plus des sondages, l'animateur peut créer un **quiz** (`creer-quiz.html`) : 1 à 20 questions,
chacune avec sa bonne réponse.

1. L'écran de projection (`quiz-ecran.html`) affiche le QR code ; les participants attendent.
2. L'animateur clique **Commencer**, puis pour chaque question **Révéler la bonne réponse**, puis
   **Question suivante**. Seul le créateur du quiz peut piloter (vérifié côté serveur).
3. Une seule réponse par participant et par question. Bonne réponse = 1000 points moins 20 par
   seconde de réflexion (500 minimum).
4. Après chaque révélation : bonne réponse en vert et **classement** en direct (sorted set Redis
   `classement:CODE`), sur l'écran et sur chaque téléphone, quel que soit le Pod.

Le même code à 4 chiffres et le même QR code fonctionnent pour un sondage ou un quiz :
`vote.html` et `ecran.html` redirigent automatiquement vers les pages du quiz.

## DevOps : où trouver quoi

| Exigence | Fichiers |
|---|---|
| Git | ce dépôt, branches + pull requests |
| CI/CD Jenkins | `Jenkinsfile` (build, tests, push, déploiement, smoke test, rollback), `jenkins/` |
| Docker | `Dockerfile`, `docker-compose.yml`, `docker-compose.ci.yml` |
| Kubernetes | `k8s/app.yaml` (3 réplicas, probes, rolling update, preStop, Service avec affinité), `k8s/redis.yaml` (volume persistant), `k8s/ingress.yaml` (affinité par cookie) |
| Nagios | `local/nagios/` (sondes `/health`, réplicas prêts, contact et notifications) |
| Supervision complémentaire | `k8s/monitoring/` (Prometheus, Grafana, Loki), `docs/MONITORING.md` |
| Démonstration | **`docs/DEMO.md`** : les 6 points de l'énoncé, dans l'ordre, avec les commandes |

Le serveur écrit le nom du Pod dans ses logs (`[nom-du-pod] ...`) : c'est ce qui prouve,
pendant la démo, qu'un client reste connecté au même Pod.
