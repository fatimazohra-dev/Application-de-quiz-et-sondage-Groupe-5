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

## Comptes, votes multiples et espace personnel

- **Compte obligatoire** pour voter et pour créer un sondage : inscription (`connexion.html?mode=inscription`), connexion, déconnexion.
- Mots de passe hachés avec **scrypt** (jamais stockés en clair). La connexion est un cookie `httpOnly` dont la session est conservée dans Redis, donc valable quel que soit le Pod.
- **Votes illimités** : un compte peut voter autant de fois qu'il veut sur un sondage (chaque clic ajoute un vote). Le bouton « − » retire un de ses votes pour corriger. Le badge « ×n » indique combien de votes on a mis sur chaque réponse.
- `mon-espace.html` :
  - **Mes sondages** : les sondages créés, avec résultats en direct, code, lien de vote et écran de projection.
  - **Mes votes** : les sondages auxquels on a participé, avec le nombre de ses votes par réponse, et un bouton pour voter à nouveau.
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

## Les étapes suivantes

1. Git : `git init`, `git add .`, `git commit -m "Première version"`, puis envoyer sur GitHub.
2. Kubernetes : fichiers Deployment (plusieurs réplicas), Service, Ingress avec affinité de session.
3. Jenkins : un `Jenkinsfile` (build, test, image Docker, déploiement).
4. Nagios : vérifier `/health` et le nombre de réplicas prêts.

Le serveur écrit le nom du Pod dans ses logs (`[nom-du-pod] ...`) : c'est ce qui servira à
prouver, pendant la démo, qu'un client reste connecté au même Pod.

## Qui voit les résultats ?

- L'écran commun `ecran.html?code=XXXX` affiche les résultats en direct (accessible avec le code).
- Chaque participant voit aussi les résultats en direct sur sa page, **une fois qu'il a voté**.

## Déploiement sur Kubernetes (Minikube)

```bash
minikube start
docker build -t quiz-live:1.0 .
minikube image load quiz-live:1.0
kubectl apply -f k8s/redis.yaml
kubectl apply -f k8s/app.yaml
kubectl get pods
minikube service quiz-live --url
```

Le fichier `k8s/ingress.yaml` (affinité de session par cookie) est optionnel et sert pour l'étape suivante.
