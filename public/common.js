// Code partagé par les pages de Quiz Live
(function () {
  const LOGO =
    '<svg viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="9" fill="#4455f0"/>' +
    '<rect x="7" y="17" width="4.5" height="8" rx="1.5" fill="#fff" opacity=".7"/>' +
    '<rect x="13.75" y="11" width="4.5" height="14" rx="1.5" fill="#fff"/>' +
    '<rect x="20.5" y="7" width="4.5" height="18" rx="1.5" fill="#fff" opacity=".85"/></svg>';

  // En-tête et pied de page identiques sur toutes les pages
  function habillage() {
    const entete = document.createElement("header");
    entete.className = "entete";
    entete.innerHTML =
      '<div class="interieur"><a class="marque" href="/" aria-label="Quiz Live, accueil">' +
      LOGO + '<span>Quiz Live</span></a>' +
      '<nav><a href="creer.html">Créer un sondage</a></nav></div>';
    document.body.prepend(entete);
    const pied = document.createElement("footer");
    pied.className = "pied";
    pied.textContent = "Quiz Live · sondages en temps réel";
    document.body.append(pied);
  }

  function el(tag, classe, texte) {
    const e = document.createElement(tag);
    if (classe) e.className = classe;
    if (texte !== undefined) e.textContent = texte;
    return e;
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
        const nom = el("span", "nom");
        const val = el("span", "valeur");
        titre.append(nom, val);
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
      const nom = ligne.querySelector(".nom");
      nom.textContent = o.texte;
      if (monChoix === i) nom.append(el("span", "moi", "Ton vote"));
      const val = ligne.querySelector(".valeur");
      val.textContent = "";
      val.append(el("b", "", String(pct) + " %"), document.createTextNode(" · " + o.votes));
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

  function pluriel(n, mot) { return n + " " + mot + (n > 1 ? "s" : ""); }

  window.QL = { habillage, el, afficherResultats, suivreConnexion, pluriel };
  document.addEventListener("DOMContentLoaded", habillage);
})();
