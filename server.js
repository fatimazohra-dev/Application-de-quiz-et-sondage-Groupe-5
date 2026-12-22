// Quiz Live : serveur Express + Socket.io (WebSocket) + Redis
const express = require("express");
const http = require("http");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
const { Server } = require("socket.io");
const { createClient } = require("redis");
const { createAdapter } = require("@socket.io/redis-adapter");
const QRCode = require("qrcode");
const { metriques, mesurerHttp, exposer } = require("./metrics");

const scrypt = promisify(crypto.scrypt);

const PORT = process.env.PORT || 3000;
const REDIS_URL = process.env.REDIS_URL || "redis://localhost:6379";
// Dans Kubernetes, HOSTNAME = nom du Pod. Pratique pour la démo (logs).
const POD = process.env.HOSTNAME || "local";

const COOKIE = "ql_session";
const DUREE_SONDAGE = 60 * 60 * 24 * 7; // un sondage est conservé 7 jours
const DUREE_CONNEXION = 60 * 60 * 24 * 7; // une connexion dure 7 jours

function lireCookies(entete = "") {
  const out = {};
  entete.split(";").forEach((p) => {
    const i = p.indexOf("=");
    if (i > 0) {
      try { out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } catch (e) {}
    }
  });
  return out;
}

// Change le vote d'un utilisateur de façon atomique (même s'il vote depuis 2 Pods)
const SCRIPT_VOTE = `
local ancien = redis.call('HGET', KEYS[1], ARGV[1])
if ancien == ARGV[2] then return 0 end
if ancien then redis.call('HINCRBY', KEYS[2], ancien, -1) end
redis.call('HSET', KEYS[1], ARGV[1], ARGV[2])
redis.call('HINCRBY', KEYS[2], ARGV[2], 1)
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('EXPIRE', KEYS[2], ARGV[3])
if ancien then return 2 end
return 1
`;

// Quiz : une seule réponse par utilisateur et par question (pas de modification)
const SCRIPT_REPONSE_QUIZ = `
if redis.call('HSETNX', KEYS[1], ARGV[1], ARGV[2]) == 0 then return 0 end
redis.call('HINCRBY', KEYS[2], ARGV[2], 1)
redis.call('EXPIRE', KEYS[1], ARGV[3])
redis.call('EXPIRE', KEYS[2], ARGV[3])
return 1
`;

// Points d'une bonne réponse : 1000, moins 20 par seconde de réflexion (500 minimum)
function pointsQuiz(ms) {
  return Math.max(500, 1000 - Math.floor(ms / 1000) * 20);
}

// Vérifie et nettoie les questions d'un quiz envoyées par l'animateur
function lireQuestionsQuiz(brut) {
  const liste = Array.isArray(brut) ? brut : [];
  if (liste.length < 1 || liste.length > 20) return { erreur: "Un quiz contient entre 1 et 20 questions." };
  const questions = [];
  for (const [n, q] of liste.entries()) {
    const question = String((q && q.question) || "").trim();
    const options = (Array.isArray(q && q.options) ? q.options : []).map((o) => String(o).trim()).filter(Boolean);
    const bonne = q && q.bonne;
    if (!question || options.length < 2 || options.length > 6) {
      return { erreur: `Question ${n + 1} : il faut un énoncé et entre 2 et 6 réponses.` };
    }
    if (question.length > 200 || options.some((o) => o.length > 80)) {
      return { erreur: `Question ${n + 1} : énoncé 200 caractères maximum, réponses 80 maximum.` };
    }
    if (!Number.isInteger(bonne) || bonne < 0 || bonne >= options.length) {
      return { erreur: `Question ${n + 1} : indiquez la bonne réponse.` };
    }
    questions.push({ question, options, bonne });
  }
  return { questions };
}

async function main() {
  // 3 connexions Redis : une pour les données, deux pour le partage entre réplicas
  const redis = createClient({ url: REDIS_URL });
  const pub = redis.duplicate();
  const sub = redis.duplicate();
  await Promise.all([redis.connect(), pub.connect(), sub.connect()]);
  console.log(`[${POD}] connecté à Redis`);

  const app = express();
  app.set("trust proxy", 1); // derrière l'Ingress : bon protocole / hôte dans req
  app.disable("x-powered-by");
  app.use(mesurerHttp);
  app.use((req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "no-referrer",
    });
    next();
  });
  app.use(express.json({ limit: "10kb" }));
  app.use(express.static(path.join(__dirname, "public")));

  const server = http.createServer(app);
  const io = new Server(server, { transports: ["websocket"] });
  // L'adaptateur Redis permet à tous les Pods de se transmettre les messages
  io.adapter(createAdapter(pub, sub));

  // ---------- Comptes et connexions ----------
  async function hacher(motDePasse, sel) {
    return (await scrypt(motDePasse, sel, 64)).toString("hex");
  }

  async function utilisateurDepuisJeton(jeton) {
    if (!jeton || !/^[a-f0-9]{64}$/.test(jeton)) return null;
    const id = await redis.get(`auth:${jeton}`);
    if (!id) return null;
    const nom = await redis.hGet(`user:${id}`, "nom");
    return nom ? { id, nom } : null;
  }

  async function ouvrirConnexion(req, res, id) {
    const jeton = crypto.randomBytes(32).toString("hex");
    await redis.set(`auth:${jeton}`, id, { EX: DUREE_CONNEXION });
    res.cookie(COOKIE, jeton, {
      httpOnly: true,
      sameSite: "lax",
      secure: req.secure,
      maxAge: DUREE_CONNEXION * 1000,
      path: "/",
    });
  }

  // Freine les essais répétés (devinettes de mots de passe)
  async function tropDEssais(req, res) {
    const cle = `limite:${req.ip}`;
    const n = await redis.incr(cle);
    if (n === 1) await redis.expire(cle, 15 * 60);
    if (n > 30) {
      res.status(429).json({ erreur: "Trop de tentatives. Réessayez dans quelques minutes." });
      return true;
    }
    return false;
  }

  async function authentifier(req, res, next) {
    try {
      const u = await utilisateurDepuisJeton(lireCookies(req.headers.cookie)[COOKIE]);
      if (!u) return res.status(401).json({ erreur: "Connexion requise." });
      req.user = u;
      next();
    } catch (e) {
      console.error(`[${POD}] auth :`, e.message);
      metriques.erreurs.inc({ source: "auth" });
      res.status(500).json({ erreur: "Le serveur est indisponible, réessayez." });
    }
  }

  // Enveloppe les routes async pour renvoyer une erreur propre
  const route = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      console.error(`[${POD}] erreur :`, e.message);
      metriques.erreurs.inc({ source: "http" });
      if (!res.headersSent) res.status(500).json({ erreur: "Le serveur est indisponible, réessayez." });
    }
  };

  app.post("/api/inscription", route(async (req, res) => {
    if (await tropDEssais(req, res)) return;
    const nom = String(req.body.username || "").trim();
    const mdp = String(req.body.password || "");
    if (!/^[A-Za-z0-9_.-]{3,20}$/.test(nom)) {
      return res.status(400).json({
        erreur: "Nom d'utilisateur : 3 à 20 caractères (lettres, chiffres, _ . -).",
      });
    }
    if (mdp.length < 6 || mdp.length > 100) {
      return res.status(400).json({ erreur: "Le mot de passe doit contenir au moins 6 caractères." });
    }
    const id = nom.toLowerCase();
    // hSetNX = réserve le nom de façon atomique (pas de doublon)
    const libre = await redis.hSetNX(`user:${id}`, "nom", nom);
    if (!libre) return res.status(409).json({ erreur: "Ce nom d'utilisateur existe déjà." });
    const sel = crypto.randomBytes(16).toString("hex");
    await redis.hSet(`user:${id}`, { sel, hash: await hacher(mdp, sel), creeLe: String(Date.now()) });
    await ouvrirConnexion(req, res, id);
    console.log(`[${POD}] compte créé : ${id}`);
    metriques.comptes.inc();
    res.json({ username: nom });
  }));

  app.post("/api/connexion", route(async (req, res) => {
    if (await tropDEssais(req, res)) return;
    const id = String(req.body.username || "").trim().toLowerCase();
    const mdp = String(req.body.password || "");
    const echec = () => {
      metriques.connexions.inc({ resultat: "echec" });
      return res.status(401).json({ erreur: "Nom d'utilisateur ou mot de passe incorrect." });
    };
    if (!/^[a-z0-9_.-]{3,20}$/.test(id) || mdp.length > 100) return echec();
    const u = await redis.hGetAll(`user:${id}`);
    if (!u.hash) return echec();
    const attendu = Buffer.from(u.hash, "hex");
    const recu = Buffer.from(await hacher(mdp, u.sel), "hex");
    if (attendu.length !== recu.length || !crypto.timingSafeEqual(attendu, recu)) return echec();
    await ouvrirConnexion(req, res, id);
    console.log(`[${POD}] connexion : ${id}`);
    metriques.connexions.inc({ resultat: "succes" });
    res.json({ username: u.nom });
  }));

  app.post("/api/deconnexion", route(async (req, res) => {
    const jeton = lireCookies(req.headers.cookie)[COOKIE];
    if (jeton && /^[a-f0-9]{64}$/.test(jeton)) await redis.del(`auth:${jeton}`);
    res.clearCookie(COOKIE, { path: "/" });
    res.json({ ok: true });
  }));

  app.get("/api/me", authentifier, (req, res) => res.json({ username: req.user.nom }));

  // ---------- Sondages ----------
  // Lit un sondage et ses votes dans Redis
  async function resultats(code) {
    const session = await redis.hGetAll(`session:${code}`);
    if (!session.question) return null;
    if (session.type === "quiz") return etatQuiz(code, session);
    const options = JSON.parse(session.options);
    const votes = await redis.hGetAll(`votes:${code}`);
    const liste = options.map((texte, i) => ({
      texte,
      votes: Math.max(0, parseInt(votes[String(i)] || "0", 10)),
    }));
    const total = liste.reduce((somme, o) => somme + o.votes, 0);
    return {
      code,
      question: session.question,
      options: liste,
      total,
      creeLe: parseInt(session.creeLe || "0", 10),
    };
  }

  // ---------- Quiz ----------
  // État public d'un quiz : question en cours, réponses reçues, classement.
  // La bonne réponse n'est envoyée qu'après « Révéler ».
  async function etatQuiz(code, session) {
    session = session || (await redis.hGetAll(`session:${code}`));
    if (session.type !== "quiz") return null;
    const questions = JSON.parse(session.questions);
    const index = parseInt(session.courante, 10);
    const revele = session.revele === "1";
    const termine = session.termine === "1";
    const q = questions[Math.max(0, index)];
    const votes = index >= 0 ? await redis.hGetAll(`votes:${code}:${index}`) : {};
    const options = q.options.map((texte, i) => ({
      texte,
      votes: Math.max(0, parseInt(votes[String(i)] || "0", 10)),
    }));
    const top = await redis.zRangeWithScores(`classement:${code}`, 0, 9, { REV: true });
    const classement = [];
    for (const { value, score } of top) {
      classement.push({ nom: (await redis.hGet(`user:${value}`, "nom")) || "?", points: score });
    }
    return {
      code,
      type: "quiz",
      titre: session.question,
      question: index >= 0 ? q.question : session.question,
      options,
      total: options.reduce((somme, o) => somme + o.votes, 0),
      index,
      nb: questions.length,
      revele,
      termine,
      bonne: revele ? q.bonne : null,
      participants: await redis.zCard(`classement:${code}`),
      classement,
      creeLe: parseInt(session.creeLe || "0", 10),
    };
  }

  // Métriques pour Prometheus
  app.get("/metrics", exposer);

  // Vérification de santé (utile pour Kubernetes et Nagios)
  app.get("/health", async (req, res) => {
    try {
      await redis.ping();
      res.status(200).send(`ok ${POD}`);
    } catch (e) {
      metriques.erreurs.inc({ source: "redis" });
      res.status(500).send("redis indisponible");
    }
  });

  // L'animateur (connecté) crée un sondage
  app.post("/api/sessions", authentifier, route(async (req, res) => {
    const estQuiz = req.body.type === "quiz";
    let questionsQuiz = null;
    if (estQuiz) {
      const lu = lireQuestionsQuiz(req.body.questions);
      if (lu.erreur) return res.status(400).json({ erreur: lu.erreur });
      questionsQuiz = lu.questions;
      req.body.question = req.body.titre;
      req.body.options = questionsQuiz[0].options;
    }
    const question = String(req.body.question || "").trim();
    const options = (Array.isArray(req.body.options) ? req.body.options : [])
      .map((o) => String(o).trim())
      .filter(Boolean);
    if (!question || options.length < 2 || options.length > 6) {
      return res
        .status(400)
        .json({ erreur: "Il faut une question et entre 2 et 6 réponses." });
    }
    if (question.length > 200 || options.some((o) => o.length > 80)) {
      return res.status(400).json({
        erreur: "Question : 200 caractères maximum. Réponses : 80 maximum.",
      });
    }
    let code;
    let essais = 0;
    do {
      if (++essais > 50) throw new Error("plus de code libre");
      code = String(Math.floor(1000 + Math.random() * 9000)); // code à 4 chiffres
    } while (await redis.exists(`session:${code}`));
    const maintenant = Date.now();
    await redis.hSet(`session:${code}`, {
      question,
      options: JSON.stringify(options),
      proprietaire: req.user.id,
      creeLe: String(maintenant),
      ...(estQuiz && {
        type: "quiz",
        questions: JSON.stringify(questionsQuiz),
        courante: "-1", // -1 : salle d'attente, le quiz n'a pas commencé
        revele: "0",
        termine: "0",
        debut: "0",
      }),
    });
    await redis.expire(`session:${code}`, DUREE_SONDAGE);
    await redis.zAdd(`user:${req.user.id}:sondages`, { score: maintenant, value: code });
    console.log(`[${POD}] ${estQuiz ? "quiz" : "session"} ${code} créé(e) par ${req.user.id}`);
    metriques.sondages.inc();
    res.json({ code });
  }));

  // Les sondages créés par l'utilisateur, avec leurs résultats
  app.get("/api/mes-sondages", authentifier, route(async (req, res) => {
    const cle = `user:${req.user.id}:sondages`;
    const codes = (await redis.zRange(cle, 0, -1)).reverse(); // du plus récent au plus ancien
    const liste = [];
    for (const code of codes) {
      const r = await resultats(code);
      if (r) liste.push(r);
      else await redis.zRem(cle, code); // sondage expiré
    }
    res.json(liste);
  }));

  // Les sondages auxquels l'utilisateur a voté, avec son choix
  app.get("/api/mes-votes", authentifier, route(async (req, res) => {
    const cle = `user:${req.user.id}:votes`;
    const mes = await redis.hGetAll(cle);
    const liste = [];
    for (const [code, choix] of Object.entries(mes)) {
      const r = await resultats(code);
      if (r) liste.push({ ...r, monChoix: parseInt(choix, 10) });
      else await redis.hDel(cle, code);
    }
    liste.sort((a, b) => b.creeLe - a.creeLe);
    res.json(liste);
  }));

  // QR code (SVG) qui mène directement à la page de vote
  app.get("/api/qr", route(async (req, res) => {
    const code = String(req.query.code || "");
    if (!/^\d{4}$/.test(code)) return res.status(400).end();
    const url = `${req.protocol}://${req.get("host")}/vote.html?code=${code}`;
    const svg = await QRCode.toString(url, { type: "svg", margin: 1, color: { dark: "#111936", light: "#ffffff" } });
    res.type("image/svg+xml").set("Cache-Control", "public, max-age=3600").send(svg);
  }));

  // ---------- WebSocket ----------
  // Le cookie de connexion accompagne la poignée de main : on sait qui est connecté
  io.use(async (socket, next) => {
    try {
      const u = await utilisateurDepuisJeton(lireCookies(socket.handshake.headers.cookie)[COOKIE]);
      if (u) socket.data.user = u;
    } catch (e) {}
    next();
  });

  // Une erreur Redis dans un handler ne doit jamais faire tomber le serveur
  function safe(handler) {
    return async (...args) => {
      try {
        await handler(...args);
      } catch (e) {
        console.error(`[${POD}] erreur :`, e.message);
        metriques.erreurs.inc({ source: "websocket" });
      }
    };
  }

  io.on("connection", (socket) => {
    console.log(`[${POD}] client ${socket.id} connecté (${socket.data.user ? socket.data.user.id : "anonyme"})`);
    socket.emit("pod", POD);
    metriques.websockets.inc();

    // Un participant rejoint : il reçoit la question, les options et son vote actuel.
    // S'il a déjà voté, il reçoit aussi les résultats en direct.
    socket.on("rejoindre", safe(async (code) => {
      code = String(code);
      if (!/^\d{4}$/.test(code)) return socket.emit("erreur", "Code introuvable");
      const r = await resultats(code);
      if (!r) return socket.emit("erreur", "Code introuvable");
      if (r.type === "quiz") return socket.emit("question", { type: "quiz" }); // la page redirige
      let monChoix = null;
      if (socket.data.user) {
        const v = await redis.hGet(`voters:${code}`, socket.data.user.id);
        if (v !== null && v !== undefined) monChoix = parseInt(v, 10);
      }
      console.log(`[${POD}] client ${socket.id} a rejoint la session ${code}`);
      socket.emit("question", {
        question: r.question,
        options: r.options.map((o) => o.texte),
        monChoix,
      });
      if (monChoix !== null) {
        socket.join(`ecran:${code}`);
        socket.emit("resultats", r);
      }
    }));

    // L'écran commun des résultats (accessible avec le code)
    socket.on("rejoindre-ecran", safe(async (code) => {
      code = String(code);
      if (!/^\d{4}$/.test(code)) return socket.emit("erreur", "Code introuvable");
      const r = await resultats(code);
      if (!r) return socket.emit("erreur", "Code introuvable");
      socket.join(`ecran:${code}`);
      console.log(`[${POD}] écran des résultats connecté à la session ${code}`);
      socket.emit("resultats", r);
    }));

    // Voter, ou modifier son vote (un seul vote par utilisateur et par sondage)
    socket.on("voter", safe(async (data = {}, ack) => {
      const reponse = typeof ack === "function" ? ack : () => {};
      if (!socket.data.user) return reponse({ ok: false, erreur: "Connecte-toi pour voter." });
      const code = String(data.code);
      if (!/^\d{4}$/.test(code)) return reponse({ ok: false, erreur: "Code introuvable" });
      const r = await resultats(code);
      if (!r || r.type === "quiz") return reponse({ ok: false, erreur: "Code introuvable" });
      const choix = data.choix;
      if (!Number.isInteger(choix) || choix < 0 || choix >= r.options.length) {
        return reponse({ ok: false, erreur: "Choix invalide." });
      }
      const id = socket.data.user.id;
      const change = await redis.eval(SCRIPT_VOTE, {
        keys: [`voters:${code}`, `votes:${code}`],
        arguments: [id, String(choix), String(DUREE_SONDAGE)],
      });
      await redis.hSet(`user:${id}:votes`, code, String(choix));
      if (change) metriques.votes.inc({ type: change === 2 ? "modifie" : "nouveau" });
      console.log(`[${POD}] vote de ${id} : session ${code}, option ${choix}`);
      // Celui qui vient de voter peut désormais voir les résultats en direct
      socket.join(`ecran:${code}`);
      // Envoie les nouveaux résultats aux écrans de résultats et aux votants,
      // même s'ils sont connectés à un autre Pod
      io.to(`ecran:${code}`).emit("resultats", await resultats(code));
      reponse({ ok: true, choix });
    }));

    // ---------- Quiz : participants et écran ----------
    socket.on("quiz-rejoindre", safe(async (code, ack) => {
      const reponse = typeof ack === "function" ? ack : () => {};
      code = String(code);
      const etat = /^\d{4}$/.test(code) ? await etatQuiz(code) : null;
      if (!etat) return reponse({ ok: false, erreur: "Quiz introuvable" });
      socket.join(`quiz:${code}`);
      let monChoix = null;
      let monScore = 0;
      if (socket.data.user && etat.index >= 0) {
        const v = await redis.hGet(`voters:${code}:${etat.index}`, socket.data.user.id);
        if (v !== null && v !== undefined) monChoix = parseInt(v, 10);
        monScore = (await redis.zScore(`classement:${code}`, socket.data.user.id)) || 0;
      }
      console.log(`[${POD}] client ${socket.id} a rejoint le quiz ${code}`);
      const proprietaire = await redis.hGet(`session:${code}`, "proprietaire");
      const animateur = !!socket.data.user && socket.data.user.id === proprietaire;
      reponse({ ok: true, etat, monChoix, monScore, animateur });
    }));

    // Un participant répond à la question en cours (une seule réponse, non modifiable)
    socket.on("quiz-repondre", safe(async (data = {}, ack) => {
      const reponse = typeof ack === "function" ? ack : () => {};
      if (!socket.data.user) return reponse({ ok: false, erreur: "Connecte-toi pour jouer." });
      const code = String(data.code);
      if (!/^\d{4}$/.test(code)) return reponse({ ok: false, erreur: "Quiz introuvable" });
      const session = await redis.hGetAll(`session:${code}`);
      if (session.type !== "quiz") return reponse({ ok: false, erreur: "Quiz introuvable" });
      const index = parseInt(session.courante, 10);
      if (index < 0 || session.revele === "1" || session.termine === "1" || data.index !== index) {
        return reponse({ ok: false, erreur: "Les réponses sont fermées pour cette question." });
      }
      const q = JSON.parse(session.questions)[index];
      const choix = data.choix;
      if (!Number.isInteger(choix) || choix < 0 || choix >= q.options.length) {
        return reponse({ ok: false, erreur: "Choix invalide." });
      }
      const id = socket.data.user.id;
      const nouveau = await redis.eval(SCRIPT_REPONSE_QUIZ, {
        keys: [`voters:${code}:${index}`, `votes:${code}:${index}`],
        arguments: [id, String(choix), String(DUREE_SONDAGE)],
      });
      if (!nouveau) return reponse({ ok: false, erreur: "Tu as déjà répondu à cette question." });
      // Tout participant apparaît au classement, même avec 0 point
      const gain = choix === q.bonne ? pointsQuiz(Date.now() - parseInt(session.debut, 10)) : 0;
      await redis.zIncrBy(`classement:${code}`, gain, id);
      await redis.expire(`classement:${code}`, DUREE_SONDAGE);
      metriques.votes.inc({ type: "quiz" });
      console.log(`[${POD}] quiz ${code} : ${id} répond ${choix} à la question ${index + 1}`);
      io.to(`quiz:${code}`).emit("quiz-etat", await etatQuiz(code));
      reponse({ ok: true, choix });
    }));

    // Après la révélation, chaque participant demande son propre score
    socket.on("quiz-score", safe(async (code, ack) => {
      if (typeof ack !== "function" || !socket.data.user) return;
      code = String(code);
      const cle = `classement:${code}`;
      const points = (await redis.zScore(cle, socket.data.user.id)) || 0;
      const rang = await redis.zRevRank(cle, socket.data.user.id);
      ack({ points, rang: rang === null ? null : rang + 1 });
    }));

    // ---------- Quiz : commandes de l'animateur (propriétaire uniquement) ----------
    socket.on("quiz-animer", safe(async (data = {}, ack) => {
      const reponse = typeof ack === "function" ? ack : () => {};
      const code = String(data.code);
      if (!/^\d{4}$/.test(code)) return reponse({ ok: false, erreur: "Quiz introuvable" });
      const session = await redis.hGetAll(`session:${code}`);
      if (session.type !== "quiz") return reponse({ ok: false, erreur: "Quiz introuvable" });
      if (!socket.data.user || socket.data.user.id !== session.proprietaire) {
        return reponse({ ok: false, erreur: "Seul l'animateur peut piloter le quiz." });
      }
      const index = parseInt(session.courante, 10);
      const nb = JSON.parse(session.questions).length;
      const cle = `session:${code}`;
      if (data.action === "reveler" && index >= 0 && session.revele !== "1") {
        await redis.hSet(cle, "revele", "1");
      } else if (data.action === "suivante" && session.termine !== "1" && (index < 0 || session.revele === "1")) {
        if (index + 1 >= nb) await redis.hSet(cle, "termine", "1");
        else await redis.hSet(cle, { courante: String(index + 1), revele: "0", debut: String(Date.now()) });
      } else {
        return reponse({ ok: false, erreur: "Action impossible maintenant." });
      }
      console.log(`[${POD}] quiz ${code} : action ${data.action}`);
      io.to(`quiz:${code}`).emit("quiz-etat", await etatQuiz(code));
      reponse({ ok: true });
    }));

    socket.on("disconnect", () => {
      console.log(`[${POD}] client ${socket.id} déconnecté`);
      metriques.websockets.dec();
    });
  });

  server.listen(PORT, () => console.log(`[${POD}] serveur sur le port ${PORT}`));

  // Arrêt propre (important pour les mises à jour Kubernetes)
  process.on("SIGTERM", () => {
    console.log(`[${POD}] arrêt demandé`);
    io.close(() => process.exit(0));
  });
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
