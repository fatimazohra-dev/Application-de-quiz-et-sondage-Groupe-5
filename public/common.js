// Code partagé par les pages de Quiz Live
(function () {
  const LOGO =
    '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#4455f0"/>' +
    '<rect x="7" y="17" width="4.5" height="8" rx="1.5" fill="#fff" opacity=".7"/>' +
    '<rect x="13.75" y="11" width="4.5" height="14" rx="1.5" fill="#fff"/>' +
    '<rect x="20.5" y="7" width="4.5" height="18" rx="1.5" fill="#fff" opacity=".85"/></svg>';

  function el(tag, classe, texte) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texte !== undefined) e.textContent = texte;
    return e;
  }

  // L'utilisateur connecté (ou null). Résolu une seule fois par page.
  const moi = fetch("/api/me", { credentials: "same-origin" })
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null);

  // Redirige vers la page de connexion si personne n'est connecté
  async function exiger() {
    const u = await moi;
    if (!u) {
      const suite = location.pathname.replace(/^\//, "") + location.search;
      location.replace("connexion.html?suite=" + encodeURIComponent(suite));
      return new Promise(() => {}); // on n'exécute pas la suite de la page
    }
    return u;
  }

  async function deconnecter() {
    try { await fetch("/api/deconnexion", { method: "POST" }); } catch (e) {}
    location.href = "/";
  }

  // En-tête et pied de page identiques sur toutes les pages
  function habillage() {
    const entete = el("header", "entete");
    const interieur = el("div", "interieur");
    const marque = el("a", "marque");
    marque.href = "/";
    marque.setAttribute("aria-label", "Quiz Live, accueil");
    marque.innerHTML = LOGO + "<span>Quiz Live</span>";
    const nav = el("nav");
    interieur.append(marque, nav);
    entete.appendChild(interieur);
    document.body.prepend(entete);

    moi.then((u) => {
      if (u) {
        const espace = el("a", "", "Mon espace");
        espace.href = "mon-espace.html";
        const nom = el("span", "nom-utilisateur", u.username);
        const sortir = el("button", "lien", "Déconnexion");
        sortir.type = "button";
        sortir.addEventListener("click", deconnecter);
        nav.append(espace, nom, sortir);
      } else {
        const lien = el("a", "", "Se connecter");
        lien.href = "connexion.html";
        nav.append(lien);
      }
    });

    const pied = el("footer", "pied", "Quiz Live · sondages en temps réel");
    document.body.append(pied);
  }

  // Affiche (ou met à jour) les barres de résultats. Les barres existantes sont
  // conservées pour que la largeur s'anime d'un vote à l'autre.
  function afficherResultats(zone, r, monChoix) {
    const max = Math.max(...r.options.map((o) => o.votes));
    if (zone.children.length !== r.options.length) {
      zone.textContent = "";
      r.options.forEach(() => {
        const ligne = el("div", "ligne");
        const titre = el("div", "titre");
        titre.append(el("span", "nom"), el("span", "valeur"));
        const piste = el("div", "piste");
        piste.setAttribute("role", "progressbar");
        piste.setAttribute("aria-valuemin", "0");
        piste.setAttribute("aria-valuemax", "100");
        piste.appendChild(el("div", "barre"));
        ligne.append(titre, piste);
        zone.appendChild(ligne);
      });
    }
    r.options.forEach((o, i) => {
      const pct = r.total ? Math.round((o.votes / r.total) * 100) : 0;
      const ligne = zone.children[i];
      ligne.classList.toggle("tete", max > 0 && o.votes === max);
      ligne.classList.toggle("bonne-reponse", r.bonne === i); // quiz : bonne réponse révélée
      const nom = ligne.querySelector(".nom");
      nom.textContent = o.texte;
      if (monChoix === i) nom.append(el("span", "moi", "Ton vote"));
      const val = ligne.querySelector(".valeur");
      val.textContent = "";
      val.append(el("b", "", pct + " %"), document.createTextNode(" · " + o.votes));
      const piste = ligne.querySelector(".piste");
      piste.setAttribute("aria-valuenow", String(pct));
      piste.setAttribute("aria-label", o.texte + " : " + pct + " %");
      ligne.querySelector(".barre").style.width = pct + "%";
    });
  }

  // Pastille « En direct / Reconnexion… » liée à la connexion WebSocket
  function suivreConnexion(socket, pastille) {
    function etat(classe, texte) {
      pastille.className = "pastille " + classe;
      pastille.textContent = texte;
    }
    etat("attente", "Connexion…");
    socket.on("connect", () => etat("direct", "En direct"));
    socket.on("disconnect", () => etat("hors", "Connexion perdue"));
    socket.io.on("reconnect_attempt", () => etat("attente", "Reconnexion…"));
  }

  // Classement d'un quiz (10 premiers)
  function afficherClassement(liste, classement) {
    liste.textContent = "";
    if (!classement.length) liste.append(el("li", "", "Personne n'a encore répondu."));
    classement.forEach((c) => {
      const li = el("li");
      const pts = el("span", "pts");
      pts.append(el("b", "", String(c.points)), document.createTextNode(" pts"));
      li.append(el("span", "", c.nom), pts);
      liste.append(li);
    });
  }

  function pluriel(n, mot) { return n + " " + mot + (n > 1 ? "s" : ""); }

  function dateFr(ms) {
    return ms ? new Date(ms).toLocaleString("fr-FR", { dateStyle: "medium", timeStyle: "short" }) : "";
  }

  window.QL = { el, moi, exiger, afficherResultats, afficherClassement, suivreConnexion, pluriel, dateFr };
  document.addEventListener("DOMContentLoaded", habillage);
})();
