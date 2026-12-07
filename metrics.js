// Métriques Prometheus de Quiz Live (exposées sur GET /metrics, lues par Prometheus)
// Le nom du Pod est ajouté par Prometheus (label "pod"), inutile de le mettre ici.
const client = require("prom-client");

const registre = new client.Registry();
client.collectDefaultMetrics({ register: registre }); // CPU, mémoire, event loop de Node.js

const opts = (o) => ({ ...o, registers: [registre] });

const metriques = {
  requetes: new client.Counter(opts({
    name: "quiz_http_requests_total",
    help: "Requêtes HTTP traitées",
    labelNames: ["method", "route", "status"],
  })),
  duree: new client.Histogram(opts({
    name: "quiz_http_request_duration_seconds",
    help: "Durée des requêtes HTTP",
    labelNames: ["method", "route"],
    buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5],
  })),
  websockets: new client.Gauge(opts({
    name: "quiz_websocket_connections",
    help: "Clients WebSocket connectés à ce Pod",
  })),
  votes: new client.Counter(opts({
    name: "quiz_votes_total",
    help: "Votes enregistrés (nouveau ou modifié)",
    labelNames: ["type"],
  })),
  sondages: new client.Counter(opts({
    name: "quiz_sondages_crees_total",
    help: "Sondages créés",
  })),
  comptes: new client.Counter(opts({
    name: "quiz_comptes_crees_total",
    help: "Comptes créés",
  })),
  connexions: new client.Counter(opts({
    name: "quiz_connexions_total",
    help: "Tentatives de connexion",
    labelNames: ["resultat"],
  })),
  erreurs: new client.Counter(opts({
    name: "quiz_erreurs_total",
    help: "Erreurs serveur (Redis indisponible, exception...)",
    labelNames: ["source"],
  })),
};

// Mesure chaque requête HTTP. La route est le chemin déclaré (ex. /api/sessions),
// jamais l'URL brute : le nombre de séries reste limité.
function mesurerHttp(req, res, next) {
  const fin = metriques.duree.startTimer();
  res.on("finish", () => {
    const route = req.route ? req.route.path : res.statusCode === 404 ? "inconnue" : "fichier";
    metriques.requetes.inc({ method: req.method, route, status: String(res.statusCode) });
    fin({ method: req.method, route });
  });
  next();
}

async function exposer(req, res) {
  res.set("Content-Type", registre.contentType);
  res.end(await registre.metrics());
}

module.exports = { metriques, mesurerHttp, exposer };
