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

// Retire un vote de l'utilisateur (de façon atomique, jamais sous zéro)
const SCRIPT_RETIRER = `
local n = tonumber(redis.call('HGET', KEYS[1], ARGV[1]) or '0')
if n <= 0 then return 0 end
redis.call('HINCRBY', KEYS[1], ARGV[1], -1)
redis.call('HINCRBY', KEYS[2], ARGV[1], -1)
return 1
`;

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
      res.status(500).json({ erreur: "Le serveur est indisponible, réessayez." });
    }
  }

  // Enveloppe les routes async pour renvoyer une erreur propre
  const route = (fn) => async (req, res) => {
    try {
      await fn(req, res);
    } catch (e) {
      console.error(`[${POD}] erreur :`, e.message);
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
    res.json({ username: nom });
  }));

  app.post("/api/connexion", route(async (req, res) => {
    if (await tropDEssais(req, res)) return;
    const id = String(req.body.username || "").trim().toLowerCase();
    const mdp = String(req.body.password || "");
    const echec = () => res.status(401).json({ erreur: "Nom d'utilisateur ou mot de passe incorrect." });
    if (!/^[a-z0-9_.-]{3,20}$/.test(id) || mdp.length > 100) return echec();
    const u = await redis.hGetAll(`user:${id}`);
    if (!u.hash) return echec();
    const attendu = Buffer.from(u.hash, "hex");
    const recu = Buffer.from(await hacher(mdp, u.sel), "hex");
    if (attendu.length !== recu.length || !crypto.timingSafeEqual(attendu, recu)) return echec();
    await ouvrirConnexion(req, res, id);
    console.log(`[${POD}] connexion : ${id}`);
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

  // Vérification de santé (utile pour Kubernetes et Nagios)
  app.get("/health", async (req, res) => {
    try {
      await redis.ping();
      res.status(200).send(`ok ${POD}`);
    } catch (e) {
      res.status(500).send("redis indisponible");
    }
  });

  // L'animateur (connecté) crée un sondage
  app.post("/api/sessions", authentifier, route(async (req, res) => {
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
    });
    await redis.expire(`session:${code}`, DUREE_SONDAGE);
    await redis.zAdd(`user:${req.user.id}:sondages`, { score: maintenant, value: code });
    console.log(`[${POD}] session ${code} créée par ${req.user.id}`);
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

  // Les votes d'un utilisateur sur un sondage : un nombre par option (ou null s'il n'a pas voté)
  async function mesVotes(code, id, nbOptions) {
    const h = await redis.hGetAll(`mesvotes:${code}:${id}`);
    const mes = Array.from({ length: nbOptions }, (_, i) => Math.max(0, parseInt(h[String(i)] || "0", 10)));
    return mes.some((n) => n > 0) ? mes : null;
  }

  // Les sondages auxquels l'utilisateur a voté, avec ses votes
  app.get("/api/mes-votes", authentifier, route(async (req, res) => {
    const cle = `user:${req.user.id}:votes`;
    const liste = [];
    for (const code of await redis.sMembers(cle)) {
      const r = await resultats(code);
      const mes = r && (await mesVotes(code, req.user.id, r.options.length));
      if (mes) liste.push({ ...r, mes });
      else await redis.sRem(cle, code); // expiré, ou tous les votes retirés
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
      }
    };
  }

  io.on("connection", (socket) => {
    console.log(`[${POD}] client ${socket.id} connecté (${socket.data.user ? socket.data.user.id : "anonyme"})`);
    socket.emit("pod", POD);

    // Un participant rejoint : il reçoit la question, les options et ses votes actuels.
    // S'il a déjà voté, il reçoit aussi les résultats en direct.
    socket.on("rejoindre", safe(async (code) => {
      code = String(code);
      if (!/^\d{4}$/.test(code)) return socket.emit("erreur", "Code introuvable");
      const r = await resultats(code);
      if (!r) return socket.emit("erreur", "Code introuvable");
      const mes = socket.data.user ? await mesVotes(code, socket.data.user.id, r.options.length) : null;
      console.log(`[${POD}] client ${socket.id} a rejoint la session ${code}`);
      socket.emit("question", {
        question: r.question,
        options: r.options.map((o) => o.texte),
        mes,
      });
      if (mes) {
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

    // Voter (autant de fois qu'on veut) ou retirer un de ses votes
    async function traiterVote(data, reponse, ajouter) {
      if (!socket.data.user) return reponse({ ok: false, erreur: "Connecte-toi pour voter." });
      const code = String(data.code);
      if (!/^\d{4}$/.test(code)) return reponse({ ok: false, erreur: "Code introuvable" });
      const maintenant = Date.now();
      if (maintenant - (socket.data.dernierVote || 0) < 150) {
        return reponse({ ok: false, erreur: "Doucement : un vote à la fois." });
      }
      socket.data.dernierVote = maintenant;
      const r = await resultats(code);
      if (!r) return reponse({ ok: false, erreur: "Code introuvable" });
      const choix = data.choix;
      if (!Number.isInteger(choix) || choix < 0 || choix >= r.options.length) {
        return reponse({ ok: false, erreur: "Choix invalide." });
      }
      const id = socket.data.user.id;
      const cleMes = `mesvotes:${code}:${id}`;
      if (ajouter) {
        await redis.hIncrBy(`votes:${code}`, String(choix), 1);
        await redis.hIncrBy(cleMes, String(choix), 1);
        await redis.sAdd(`user:${id}:votes`, code);
      } else {
        await redis.eval(SCRIPT_RETIRER, { keys: [cleMes, `votes:${code}`], arguments: [String(choix)] });
      }
      await redis.expire(`votes:${code}`, DUREE_SONDAGE);
      await redis.expire(cleMes, DUREE_SONDAGE);
      console.log(`[${POD}] ${ajouter ? "vote" : "retrait"} de ${id} : session ${code}, option ${choix}`);
      // Celui qui vote peut désormais voir les résultats en direct
      socket.join(`ecran:${code}`);
      // Envoie les nouveaux résultats aux écrans de résultats et aux votants,
      // même s'ils sont connectés à un autre Pod
      io.to(`ecran:${code}`).emit("resultats", await resultats(code));
      reponse({ ok: true, mes: await mesVotes(code, id, r.options.length) });
    }
    socket.on("voter", safe((data = {}, ack) =>
      traiterVote(data, typeof ack === "function" ? ack : () => {}, true)));
    socket.on("retirer-vote", safe((data = {}, ack) =>
      traiterVote(data, typeof ack === "function" ? ack : () => {}, false)));

    socket.on("disconnect", () => {
      console.log(`[${POD}] client ${socket.id} déconnecté`);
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
