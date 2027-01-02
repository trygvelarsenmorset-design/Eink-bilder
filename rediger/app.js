import { initializeApp } from "https://www.gstatic.com/firebasejs/13.5.1/firebase-app.js";
import * as A from "https://www.gstatic.com/firebasejs/13.5.1/firebase-auth.js";
import * as F from "https://www.gstatic.com/firebasejs/13.5.1/firebase-firestore-lite.js";
import config from "./firebase-config.js";

const $ = (id) => document.getElementById(id);
const TYPENAVN = { poster: "Bilde med tekst", photo: "Bilde", weather: "Vær", program: "Program", family: "Familiekalender", home: "Dato, vær og bilde", collage: "Bilder og vær", month: "Kalender", news: "Nyheter", forecast: "Detaljert vær" };
const MED_TITTEL = ["poster", "weather", "program", "family", "month"];
const kanBytteBilde = (s) => ["photo", "poster"].includes(s.type) || (s.type === "home" && s.has_photo);
const MAKS_SIDER = 8;
const MAKS_VIST = 3; // rammen har tre knapper, én per side

const lokal = location.hostname === "localhost";
const app = initializeApp(lokal ? { apiKey: "demo", projectId: "demo-eink", authDomain: "localhost" } : config);
const auth = A.getAuth(app);
const db = F.getFirestore(app);
if (lokal) {
  A.connectAuthEmulator(auth, "http://localhost:9099", { disableWarnings: true });
  F.connectFirestoreEmulator(db, "localhost", 8085);
}
auth.languageCode = "no";

// ---------- Hjelpere ----------

/** Lager et element. Tekst settes alltid som tekst, aldri som HTML. */
function el(tag, egenskaper = {}, ...barn) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(egenskaper)) {
    if (k.startsWith("on")) e.addEventListener(k.slice(2), v);
    else if (k.startsWith("aria-")) e.setAttribute(k, v);
    else e[k] = v;
  }
  e.append(...barn.filter((b) => b != null));
  return e;
}

function vis(id) {
  for (const s of document.querySelectorAll("main > section")) s.hidden = s.id !== id;
}

function meld(tekst) {
  $("melding").textContent = tekst || "";
  $("melding").hidden = !tekst;
  if (tekst) $("melding").scrollIntoView({ block: "nearest" });
}

const FEIL_PASSORD = "Feil navn eller passord. Spør Trygve hvis du har mistet passordet.";
const FEIL = {
  "auth/invalid-credential": FEIL_PASSORD,
  "auth/wrong-password": FEIL_PASSORD,
  "auth/user-not-found": FEIL_PASSORD,
  "auth/invalid-email": "Navnet på rammen ser ikke riktig ut. Skriv for eksempel «Vatn».",
  "auth/popup-blocked": "Nettleseren stoppet Google-vinduet. Tillat vinduet, eller bruk passordet til rammen.",
  "auth/too-many-requests": "For mange forsøk. Vent noen minutter og prøv igjen.",
  "auth/network-request-failed": "Får ikke kontakt med nettet. Prøv igjen.",
};

/** Kjører noe fra en knapp: sperrer den imens og viser feilen hvis det går galt. */
async function forsok(knapp, jobb) {
  meld();
  if (knapp) knapp.disabled = true;
  try {
    await jobb();
  } catch (e) {
    if (!["auth/popup-closed-by-user", "auth/cancelled-popup-request"].includes(e.code)) {
      console.error(e);
      meld(FEIL[e.code] || e.norsk || "Noe gikk galt. Prøv igjen om litt.");
    }
  } finally {
    if (knapp) knapp.disabled = false;
  }
}
const norsk = (tekst) => Object.assign(new Error(tekst), { norsk: tekst });

// ---------- Innlogging ----------

$("google").onclick = (e) => forsok(e.currentTarget, () => A.signInWithPopup(auth, new A.GoogleAuthProvider()));

// Hver ramme har én bruker i Firebase. Mottakeren skriver bare navnet på rammen og passordet.
// Lenken eller QR-koden til rammen kan ha navnet i seg: …/rediger/?ramme=vatn
const RAMMEDOMENE = "@eink-rammer.firebaseapp.com";
const rammeId = (navn) => navn.trim().toLowerCase().replace(/[åæ]/g, "a").replace(/ø/g, "o");

const fraLenke = new URLSearchParams(location.search).get("ramme");
if (fraLenke) $("rammenavn").value = fraLenke;

$("passordskjema").onsubmit = (e) => {
  e.preventDefault();
  forsok(e.submitter, async () => {
    await A.signInWithEmailAndPassword(auth, rammeId($("rammenavn").value) + RAMMEDOMENE, $("passord").value);
    $("passord").value = "";
  });
};
for (const b of document.querySelectorAll(".ut")) b.onclick = () => {
  if (!endret || confirm("Du har endringer som ikke er lagret. Logge ut likevel?")) A.signOut(auth);
};

A.onAuthStateChanged(auth, (bruker) => forsok(null, () => start(bruker)));

// ---------- Hente rammen ----------

let ramme, utgangspunkt, sider, sted, endret = false;
let bilder = new Map(); // side-id → ferdig krympet JPEG som ikke er lagret ennå

async function start(bruker) {
  settEndret(false);
  if (!bruker) return vis("inn");
  vis("laster");
  const mine = await F.getDocs(F.query(F.collection(db, "frames"),
    F.where("emails", "array-contains", bruker.email.toLowerCase())));
  if (mine.empty) {
    $("ingen-epost").textContent = bruker.email;
    return vis("ingen");
  }
  $("rammevalg").replaceChildren(...mine.docs.map((d) => el("option", { value: d.id, textContent: d.data().name || d.id })));
  $("velg-ramme").hidden = mine.size < 2;
  await apne(mine.docs[0].id);
}

$("rammevalg").onchange = (e) => {
  if (endret && !confirm("Du har endringer som ikke er lagret. Bytte ramme likevel?")) {
    e.target.value = ramme;
    return;
  }
  forsok(e.target, () => apne(e.target.value));
};

const dok = (...sti) => F.doc(db, "frames", ramme, ...sti);

async function apne(id) {
  ramme = id;
  bilder = new Map();
  const [std, valgt] = await Promise.all([F.getDoc(dok("private", "defaults")), F.getDoc(dok("private", "settings"))]);
  utgangspunkt = std.data() || { views: [], location: {} };
  const grunn = new Map(utgangspunkt.views.map((v) => [v.id, v]));
  const lagret = valgt.data();
  sider = lagret
    ? lagret.views.map((v) => ({ ...grunn.get(v.id), ...v }))
    : utgangspunkt.views.map((v) => ({ ...v }));
  // Sider som er kommet til i oppsettet siden sist, vises som avslått.
  for (const v of utgangspunkt.views) if (!sider.some((s) => s.id === v.id)) sider.push({ ...v, on: false });
  sted = lagret?.location || utgangspunkt.location;
  $("navn").textContent = $("rammevalg").selectedOptions[0]?.textContent || "Rammen min";
  $("treff").replaceChildren();
  tegn();
  settEndret(false);
  vis("rediger");
}

async function hentBilde(sti) {
  const d = (await F.getDoc(dok(...sti))).data();
  return d?.jpeg ? new Blob([d.jpeg.toUint8Array()], { type: "image/jpeg" }) : null;
}

// ---------- Tegne skjemaet ----------

function settEndret(ja) {
  endret = ja;
  $("lagre").disabled = !ja;
  if (ja) $("status").textContent = "Du har endringer som ikke er lagret.";
}
const rort = () => settEndret(true);
addEventListener("beforeunload", (e) => { if (endret) e.preventDefault(); });

function tegn(apen) {
  $("sted").textContent = sted?.name || "ikke valgt";
  $("sider").replaceChildren(...sider.map((s, i) => tegnSide(s, i, s.id === apen)));
  for (const b of $("legg-til").children) b.disabled = sider.length >= MAKS_SIDER;
}

function flytt(i, hvor) {
  const [s] = sider.splice(i, 1);
  sider.splice(i + hvor, 0, s);
  rort();
  tegn();
}

function tegnSide(s, i, apen) {
  const navn = () => s.menu || s.title || TYPENAVN[s.type] || "Side";
  const overskrift = el("h3", { textContent: navn() });
  const mini = el("div", { className: "bilde", textContent: "Vises når rammen er oppdatert" });
  const settMini = (blob) => blob && mini.replaceChildren(el("img", { alt: `Slik ser «${navn()}» ut`, src: URL.createObjectURL(blob) }));
  if (bilder.has(s.id)) settMini(bilder.get(s.id));
  else hentBilde(["private", `preview-${s.id}`]).then(settMini).catch(console.error);

  const egen = !utgangspunkt.views.some((v) => v.id === s.id);
  const kort = el("li", { className: s.on === false ? "side av" : "side" });
  const innhold = felter(s, () => { overskrift.textContent = navn(); }, settMini);
  kort.append(
    mini,
    el("div", {},
      overskrift,
      el("label", {}, el("input", {
        type: "checkbox", checked: s.on !== false,
        onchange: (e) => { s.on = e.target.checked; kort.classList.toggle("av", !s.on); rort(); },
      }), "Vis på rammen"),
      el("div", { className: "rad knapper" },
        el("button", { textContent: "↑", "aria-label": `Flytt ${navn()} opp`, disabled: i === 0, onclick: () => flytt(i, -1) }),
        el("button", { textContent: "↓", "aria-label": `Flytt ${navn()} ned`, disabled: i === sider.length - 1, onclick: () => flytt(i, 1) }),
        egen ? el("button", { textContent: "Fjern", onclick: () => {
          if (!confirm(`Fjerne «${navn()}»?`)) return;
          sider.splice(i, 1); bilder.delete(s.id); rort(); tegn();
        } }) : null)),
    innhold.length ? el("details", { open: !!apen }, el("summary", { textContent: "Endre innhold" }), ...innhold) : "");
  return kort;
}

function felter(s, nyttNavn, settMini) {
  const ut = [];
  if (MED_TITTEL.includes(s.type)) ut.push(el("label", {}, "Tittel", el("input", {
    value: s.title || "", maxLength: 30, oninput: (e) => { s.title = e.target.value; nyttNavn(); rort(); },
  })));
  if (kanBytteBilde(s)) ut.push(...bildefelt(s, settMini));
  if (s.type === "poster") {
    s.lines = [0, 1, 2].map((n) => ({ label: "", text: "", ...s.lines?.[n] }));
    ut.push(el("p", { textContent: "Tekstlinjer under bildet. Tomme linjer vises ikke." }));
    s.lines.forEach((l, n) => ut.push(el("div", { className: "linje" },
      el("input", { value: l.label, maxLength: 16, placeholder: "Overskrift", "aria-label": `Overskrift på linje ${n + 1}`, oninput: (e) => { l.label = e.target.value; rort(); } }),
      el("input", { value: l.text, maxLength: 40, placeholder: "Tekst", "aria-label": `Tekst på linje ${n + 1}`, oninput: (e) => { l.text = e.target.value; rort(); } }))));
    ut.push(el("label", {}, el("input", { type: "checkbox", checked: s.weather !== false, onchange: (e) => { s.weather = e.target.checked; rort(); } }), "Vis været nederst"));
  }
  return ut;
}

function bildefelt(s, settMini) {
  // Samme utsnitt som på rammen, så det du ser her er det som blir vist.
  const form = { photo: 1200 / 1600, poster: 1080 / 720, home: 1080 / 780 }[s.type];
  const img = el("img", { className: "utsnitt", alt: "Utsnittet som vises på rammen", hidden: true });
  img.style.aspectRatio = form;
  const skyv = el("input", { type: "range", min: 0, max: 100 });
  const skyvFelt = el("label", { hidden: true }, "Flytt utsnittet", skyv);
  let [x, y] = (s.photo_focus || "50% 50%").match(/\d+/g).map(Number);
  const plasser = () => { img.style.objectPosition = `${x}% ${y}%`; };
  img.onload = () => {
    const bredt = img.naturalWidth / img.naturalHeight > form;
    skyv.value = bredt ? x : y;
    skyv.oninput = () => {
      if (bredt) x = +skyv.value; else y = +skyv.value;
      s.photo_focus = `${x}% ${y}%`;
      plasser(); rort();
    };
    plasser();
    img.hidden = skyvFelt.hidden = false;
  };
  const visBilde = (blob) => { if (blob) img.src = URL.createObjectURL(blob); };
  if (bilder.has(s.id)) visBilde(bilder.get(s.id));
  else if (s.own_photo) hentBilde(["photos", s.id]).then(visBilde).catch(console.error);

  const velg = el("input", { type: "file", accept: "image/*", onchange: () => velg.files[0] && forsok(velg, async () => {
    const jpeg = await krymp(velg.files[0]);
    bilder.set(s.id, jpeg);
    s.own_photo = true;
    [x, y] = [50, 50];
    s.photo_focus = "50% 50%";
    visBilde(jpeg); settMini(jpeg); rort();
  }) });
  return [img, skyvFelt, el("label", {}, s.own_photo || s.has_photo ? "Bytt bilde" : "Velg bilde", velg)];
}

/** Krymper bildet på mobilen, så det passer i databasen (under 950 kB). Fjerner også stedsinfo. */
async function krymp(fil) {
  let kilde;
  try { kilde = await createImageBitmap(fil); } catch { throw norsk("Kunne ikke lese bildet. Prøv et vanlig foto (JPG eller PNG)."); }
  for (const [maks, kvalitet] of [[2000, 0.88], [2000, 0.75], [1600, 0.75], [1600, 0.6], [1200, 0.5]]) {
    const skala = Math.min(1, maks / Math.max(kilde.width, kilde.height));
    const c = el("canvas", { width: Math.round(kilde.width * skala), height: Math.round(kilde.height * skala) });
    c.getContext("2d").drawImage(kilde, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", kvalitet));
    if (blob && blob.size < 940_000) return blob;
  }
  throw norsk("Bildet ble for stort. Prøv et annet.");
}

$("legg-til").onclick = (e) => {
  const type = e.target.dataset.type;
  if (!type) return;
  const id = "v-" + Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => b.toString(16).padStart(2, "0")).join("");
  sider.push({ id, type, on: true, title: type === "weather" ? "Været" : "" });
  rort();
  tegn(id);
  $("sider").lastElementChild.scrollIntoView({ behavior: "smooth", block: "center" });
};

// ---------- Sted ----------

$("stedskjema").onsubmit = (e) => {
  e.preventDefault();
  const sok = $("stedsok").value.trim();
  if (!sok) return;
  forsok(e.submitter, async () => {
    const q = new URLSearchParams({ sok: sok + "*", fuzzy: "true", utkoordsys: "4258", treffPerSide: "8" });
    const r = await fetch("https://api.kartverket.no/stedsnavn/v1/navn?" + q);
    if (!r.ok) throw norsk("Stedssøket svarer ikke. Prøv igjen om litt.");
    const treff = (await r.json()).navn || [];
    if (!treff.length) throw norsk(`Fant ikke «${sok}».`);
    $("treff").replaceChildren(...treff.map((t) => {
      const navn = t.skrivemåte;
      const hvor = [t.navneobjekttype, t.kommuner?.[0]?.kommunenavn].filter(Boolean).join(", ");
      return el("li", {}, el("button", { type: "button", textContent: `${navn} (${hvor})`, onclick: () => {
        // «Været ved Hammervatnet» skal følge med når stedet byttes.
        const gammelt = sted?.name;
        for (const s of sider) if (gammelt && s.type === "weather" && s.title) s.title = s.title.replace(gammelt, () => navn).slice(0, 30);
        sted = { name: navn, lat: t.representasjonspunkt.nord, lon: t.representasjonspunkt.øst };
        tegn();
        $("treff").replaceChildren();
        $("stedsok").value = "";
        rort();
      } }));
    }));
  });
};

// ---------- Lagre ----------

$("lagre").onclick = (e) => forsok(e.currentTarget, async () => {
  const pa = sider.filter((s) => s.on !== false);
  if (!pa.length) throw norsk("Minst én side må vises på rammen.");
  if (pa.length > MAKS_VIST) throw norsk(`Rammen har plass til ${MAKS_VIST} sider. Slå av ${pa.length - MAKS_VIST} før du lagrer.`);
  const uten = pa.find((s) => ["photo", "poster"].includes(s.type) && !s.own_photo && !s.has_photo);
  if (uten) throw norsk(`Velg et bilde til «${uten.title || TYPENAVN[uten.type]}», eller slå siden av.`);

  const views = sider.map((s) => {
    const v = { id: s.id, type: s.type, on: s.on !== false, title: (s.title || "").trim() };
    if (s.photo_focus) v.photo_focus = s.photo_focus;
    if (s.own_photo) v.own_photo = true;
    if (s.type === "poster") Object.assign(v, { lines: s.lines || [], weather: s.weather !== false });
    return v;
  });
  // Alt eller ingenting: valgene peker aldri på et bilde som ikke kom med.
  const pakke = F.writeBatch(db);
  for (const [id, blob] of bilder) {
    if (sider.some((s) => s.id === id)) pakke.set(dok("photos", id), { jpeg: F.Bytes.fromUint8Array(new Uint8Array(await blob.arrayBuffer())) });
  }
  pakke.set(dok("private", "settings"), { views, location: sted || {}, updated: F.serverTimestamp() });
  await pakke.commit();
  settEndret(false);
  $("status").textContent = "Lagret. Rammen viser endringene i løpet av noen timer.";
}).finally(() => { $("lagre").disabled = !endret; });
