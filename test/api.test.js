// Tests d'intégration : lancés par Jenkins contre l'application démarrée avec docker compose
// Depuis la version avec comptes, créer un sondage exige d'être connecté (cookie ql_session).
const test = require("node:test");
const assert = require("node:assert");

const BASE = process.env.BASE_URL || "http://localhost:3000";
// Nom unique à chaque exécution (3 à 20 caractères : lettres, chiffres, _ . -)
const USER = `ci_${Date.now() % 1e8}`;
const PASS = "motdepasse-ci";
let cookie = "";

const json = (body, extra = {}) => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...extra },
  body: JSON.stringify(body),
});

// Attend que le serveur (et Redis) soit prêt, 30 s maximum
test.before(async () => {
  for (let i = 0; i < 30; i++) {
    try {
      if ((await fetch(`${BASE}/health`)).ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error(`Le serveur ne répond pas sur ${BASE}`);
});

test("GET /health répond ok", async () => {
  const r = await fetch(`${BASE}/health`);
  assert.strictEqual(r.status, 200);
  assert.match(await r.text(), /^ok /);
});

test("créer un sondage sans être connecté est refusé (401)", async () => {
  const r = await fetch(`${BASE}/api/sessions`, json({ question: "Test ?", options: ["Oui", "Non"] }));
  assert.strictEqual(r.status, 401);
});

test("inscription : crée le compte et ouvre la connexion", async () => {
  const r = await fetch(`${BASE}/api/inscription`, json({ username: USER, password: PASS }));
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).username, USER);
  const c = r.headers.getSetCookie().find((h) => h.startsWith("ql_session="));
  assert.ok(c, "cookie ql_session absent");
  cookie = c.split(";")[0];
});

test("inscription avec un nom déjà pris est refusée (409)", async () => {
  const r = await fetch(`${BASE}/api/inscription`, json({ username: USER, password: PASS }));
  assert.strictEqual(r.status, 409);
});

test("connexion avec un mauvais mot de passe est refusée (401)", async () => {
  const r = await fetch(`${BASE}/api/connexion`, json({ username: USER, password: "mauvais" }));
  assert.strictEqual(r.status, 401);
});

test("GET /api/me renvoie l'utilisateur connecté", async () => {
  const r = await fetch(`${BASE}/api/me`, { headers: { Cookie: cookie } });
  assert.strictEqual(r.status, 200);
  assert.strictEqual((await r.json()).username, USER);
});

test("un sondage invalide est refusé (400)", async () => {
  const r = await fetch(`${BASE}/api/sessions`, json({ question: "", options: ["A"] }, { Cookie: cookie }));
  assert.strictEqual(r.status, 400);
});

test("un sondage valide renvoie un code à 4 chiffres, visible dans Mes sondages et en QR code", async () => {
  const r = await fetch(`${BASE}/api/sessions`, json({ question: "Test ?", options: ["Oui", "Non"] }, { Cookie: cookie }));
  assert.strictEqual(r.status, 200);
  const { code } = await r.json();
  assert.match(code, /^\d{4}$/);

  const mes = await (await fetch(`${BASE}/api/mes-sondages`, { headers: { Cookie: cookie } })).json();
  assert.ok(mes.some((s) => s.code === code && s.question === "Test ?"), "sondage absent de Mes sondages");

  const qr = await fetch(`${BASE}/api/qr?code=${code}`);
  assert.strictEqual(qr.status, 200);
  assert.match(qr.headers.get("content-type"), /svg/);
});

test("GET /metrics expose les métriques Prometheus de l'application", async () => {
  const r = await fetch(`${BASE}/metrics`);
  assert.strictEqual(r.status, 200);
  const texte = await r.text();
  for (const nom of ["quiz_http_requests_total", "quiz_sondages_crees_total", "quiz_websocket_connections", "process_cpu_seconds_total"]) {
    assert.ok(texte.includes(nom), `métrique ${nom} absente`);
  }
  assert.match(texte, /quiz_sondages_crees_total \d+/);
});

test("un quiz sans bonne réponse est refusé (400)", async () => {
  const r = await fetch(`${BASE}/api/sessions`, json({
    type: "quiz", titre: "Quiz CI",
    questions: [{ question: "2 + 2 ?", options: ["3", "4"] }],
  }, { Cookie: cookie }));
  assert.strictEqual(r.status, 400);
  assert.match((await r.json()).erreur, /bonne réponse/);
});

test("un quiz valide est créé, en salle d'attente, sans révéler la bonne réponse", async () => {
  const r = await fetch(`${BASE}/api/sessions`, json({
    type: "quiz", titre: "Quiz CI",
    questions: [
      { question: "2 + 2 ?", options: ["3", "4", "5"], bonne: 1 },
      { question: "Capitale du Maroc ?", options: ["Rabat", "Larache"], bonne: 0 },
    ],
  }, { Cookie: cookie }));
  assert.strictEqual(r.status, 200);
  const { code } = await r.json();
  assert.match(code, /^\d{4}$/);

  const mes = await (await fetch(`${BASE}/api/mes-sondages`, { headers: { Cookie: cookie } })).json();
  const quiz = mes.find((s) => s.code === code);
  assert.ok(quiz, "quiz absent de Mes sondages");
  assert.strictEqual(quiz.type, "quiz");
  assert.strictEqual(quiz.titre, "Quiz CI");
  assert.strictEqual(quiz.nb, 2);
  assert.strictEqual(quiz.index, -1);
  assert.strictEqual(quiz.bonne, null);
});
