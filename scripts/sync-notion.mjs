// Haalt de agenda en de producties uit Notion en schrijft ze naar site/data/.
// Draait automatisch via GitHub Actions (zie .github/workflows/notion.yml).
// Nodig: NOTION_TOKEN, AGENDA_DB en PRODUCTIES_DB als omgevingsvariabelen.

import fs from "node:fs/promises";
import path from "node:path";
import { verwerkFoto } from "./foto.mjs";
import { VELDEN, VERTAALD, KOLOM, LANGE_TEKST, blokkenNaarMd, mdNaarBlokken } from "./talen.mjs";

const TOKEN = process.env.NOTION_TOKEN;
// Staat WESPDATA_URL ingesteld (bv. https://wesp-data.smetsjochen.workers.dev), dan komt de agenda uit WESP-data i.p.v. Notion.
const WESPDATA = (process.env.WESPDATA_URL || "").replace(/\/$/, "");
const AGENDA_DB = process.env.AGENDA_DB;
const PRODUCTIES_DB = process.env.PRODUCTIES_DB;
// Beeldbank: standaard de database “Beeldbank (website)”; overschrijfbaar met BEELDBANK_DB.
const BEELDBANK_DB = process.env.BEELDBANK_DB || "4194280648e841659ebdef6307358815";
// Teksten: standaard de database “Teksten (website)”; overschrijfbaar met TEKSTEN_DB.
const TEKSTEN_DB = process.env.TEKSTEN_DB || "57e78e458ed5461f8166cafdb391d7af";
if (!WESPDATA && (!TOKEN || !AGENDA_DB || !PRODUCTIES_DB)) {
  console.error("NOTION_TOKEN, AGENDA_DB en PRODUCTIES_DB moeten ingesteld zijn.");
  process.exit(1);
}

const OUT = path.resolve("site/data");
const FOTO = path.join(OUT, "foto");
let sharp = null;
try { sharp = (await import("sharp")).default; }
catch { console.log("sharp niet gevonden: foto’s worden niet verkleind."); }

async function notion(url, body) {
  const res = await fetch("https://api.notion.com/v1/" + url, {
    method: body ? "POST" : "GET",
    headers: {
      Authorization: "Bearer " + TOKEN,
      "Notion-Version": "2022-06-28",
      "Content-Type": "application/json",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`Notion ${res.status}: ${await res.text()}`);
  return res.json();
}

async function queryAll(db, sorts) {
  const rows = [];
  let cursor;
  do {
    const r = await notion(`databases/${db}/query`, {
      filter: { property: "Online", checkbox: { equals: true } },
      sorts, start_cursor: cursor, page_size: 100,
    });
    rows.push(...r.results);
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return rows;
}

// Een Notion-eigenschap omzetten naar gewone tekst
const text = p => !p ? "" :
  p.type === "title" ? p.title.map(t => t.plain_text).join("") :
  p.type === "rich_text" ? p.rich_text.map(t => t.plain_text).join("") :
  p.type === "url" ? (p.url || "") :
  p.type === "select" ? (p.select?.name || "") :
  p.type === "number" ? String(p.number ?? "") : "";

// De uitgebreide tekst staat in de pagina zelf (onder de eigenschappen in Notion).
const esc = t => String(t ?? "").replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const richHtml = rt => (rt || []).map(x => {
  let h = esc(x.plain_text);
  const a = x.annotations || {};
  if (a.bold) h = `<strong>${h}</strong>`;
  if (a.italic) h = `<em>${h}</em>`;
  if (x.href) h = `<a href="${esc(x.href)}">${h}</a>`;
  return h;
}).join("");
const BLOK = { paragraph: "p", bulleted_list_item: "li", numbered_list_item: "li", quote: "quote", heading_1: "h", heading_2: "h", heading_3: "h" };
async function blokken(id) {
  const out = [];
  let cursor;
  do {
    const r = await notion(`blocks/${id}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    for (const b of r.results) {
      const type = BLOK[b.type];
      if (!type) continue;
      const html = richHtml(b[b.type].rich_text);
      if (html.trim()) out.push({ type, html });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return out;
}

// Rijkere versie voor de productiepagina’s: koppen, lijsten (genummerd of niet) en citaten.
const RIJK = { paragraph: "p", heading_1: "h2", heading_2: "h2", heading_3: "h3", bulleted_list_item: "ul", numbered_list_item: "ol", quote: "quote" };
async function blokkenRijk(id) {
  const out = [];
  let cursor;
  do {
    const r = await notion(`blocks/${id}/children?page_size=100${cursor ? "&start_cursor=" + cursor : ""}`);
    for (const b of r.results) {
      const type = RIJK[b.type];
      if (!type) continue;
      const html = richHtml(b[b.type].rich_text).replace(/\n/g, "<br>");
      if (html.trim()) out.push({ type, html });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return out;
}

// Eén link per regel, eventueel met titel: "https://… | Titel"
const regelsMetTitel = p => text(p).split(/\n+/).map(l => l.trim()).filter(Boolean).map(l => {
  const [url, ...rest] = l.split("|");
  return { url: url.trim(), titel: rest.join("|").trim() };
}).filter(x => /^https?:\/\//.test(x.url));
// Eén item per regel (zonder titel)
const regels = p => text(p).split(/\n+/).map(l => l.trim()).filter(Boolean);
// Een eigenschap zoeken, ook als de naam met een andere apostrof geschreven is
const prop = (p, ...namen) => { for (const n of namen) if (p[n]) return p[n]; return undefined; };

// Meerdere links in één tekstveld: één per regel (of gescheiden door spaties)
const lines = p => text(p).split(/\s+/).filter(x => /^https?:\/\//.test(x));

// Een gedeelde Google Drive-link omzetten naar een rechtstreekse download.
// Werkt voor links zoals drive.google.com/file/d/<id>/view en drive.google.com/open?id=<id>.
export function directLink(url) {
  const m = url.match(/drive\.google\.com\/(?:file\/d\/|open\?id=|uc\?(?:.*&)?id=)([\w-]{20,})/);
  return m ? `https://drive.google.com/uc?export=download&id=${m[1]}` : url;
}

// Foto’s uit Notion verlopen na een uur, dus we downloaden ze naar de site.
// Volgorde: eerst het veld Foto (upload of ingesloten link), anders het veld Fotolink.
// Enkel echt doorzichtige beelden blijven PNG, de rest wordt WebP (zie foto.mjs).
// Uitzondering: foto’s in de beeldbank op R2 (beeld.merodefestival.be) blijven daar staan;
// de site linkt er rechtstreeks naar, en een Fotolink daarheen gaat vóór het veld Foto.
const BEELDBANK_URL = /^https:\/\/beeld\.merodefestival\.be\//;
const used = new Set();
async function haalFoto(url, sleutel) {
  if (BEELDBANK_URL.test(url)) return url;
  url = directLink(url);
  let res;
  try { res = await fetch(url, { redirect: "follow" }); } catch { res = null; }
  const type = res?.headers.get("content-type") || "";
  if (!res?.ok || !type.startsWith("image/")) {
    console.warn(`Foto niet bruikbaar voor ${sleutel}: ${res ? res.status + " " + type : "geen antwoord"}.` +
      (url.includes("drive.google.com") ? " Staat het bestand gedeeld met ‘iedereen met de link’?" : ""));
    return "";
  }
  let buf = Buffer.from(await res.arrayBuffer());
  let ext = "jpg";
  try { if (sharp) ({ buf, ext } = await verwerkFoto(buf, sharp)); else if (type.includes("png")) ext = "png"; }
  catch (err) { console.warn(`Foto ${sleutel} niet verwerkt (${err.message}), origineel bewaard.`); if (type.includes("png")) ext = "png"; }
  const name = sleutel + "." + ext;
  used.add(name);
  await fs.writeFile(path.join(FOTO, name), buf);
  return "data/foto/" + name;
}
async function foto(page, filesProp, linkProp) {
  if (BEELDBANK_URL.test(linkProp?.url || "")) return linkProp.url;
  const f = filesProp?.files?.[0];
  const url = f ? (f.type === "external" ? f.external.url : f.file.url) : (linkProp?.url || "");
  return url ? haalFoto(url, page.id.replace(/-/g, "")) : "";
}
// Alle foto’s na de eerste in het veld Foto (voor een reeks onder de tekst)
async function fotoReeks(page, filesProp) {
  const out = [];
  const files = (filesProp?.files || []).slice(1, 9);
  for (const [i, f] of files.entries()) {
    const url = f.type === "external" ? f.external.url : f.file.url;
    const pad = url ? await haalFoto(url, `${page.id.replace(/-/g, "")}-${i + 1}`) : "";
    if (pad) out.push(pad);
  }
  return out;
}

// Extra foto’s via links: één adres per regel in het veld Fotolinks (bijvoorbeeld foto’s die al op de site staan)
async function fotoLinks(page, prop) {
  const out = [];
  const urls = text(prop).split(/\s+/).filter(u => /^https?:\/\//.test(u)).slice(0, 8);
  for (const [i, url] of urls.entries()) {
    const pad = await haalFoto(url, `${page.id.replace(/-/g, "")}-l${i + 1}`);
    if (pad) out.push(pad);
  }
  return out;
}

// Vertalingen in Notion (kolommen "<veld> EN" en "<veld> FR"): vertaal.mjs leest ze uit .build/notion-bron.json,
// neemt aanpassingen over en vult lege kolommen aan. Dat bestand komt niet op de site.
const bron = [];
function noteerBron(db, page, x, velden, lang) {
  const p = page.properties, v = {};
  for (const [veld, kolom] of Object.entries(velden)) {
    const nl = Array.isArray(x[veld]) ? x[veld].join("\n") : x[veld];
    v[veld] = { kolom, nl: nl || "", ...Object.fromEntries(VERTAALD.map(t => [t, text(p[`${kolom} ${KOLOM[t]}`])])) };
  }
  if (lang !== undefined) v.lang = { kolom: LANGE_TEKST, nl: blokkenNaarMd(lang), ...Object.fromEntries(VERTAALD.map(t => [t, text(p[`${LANGE_TEKST} ${KOLOM[t]}`])])) };
  bron.push({ db, id: page.id, velden: v });
}

async function write(name, data) {
  const json = JSON.stringify(data, null, 2);
  await fs.writeFile(path.join(OUT, name + ".json"), json + "\n");
  // .js-versie zodat de pagina’s ook zonder server (dubbelklik) werken
  await fs.writeFile(path.join(OUT, name + ".js"), `window.${name.toUpperCase()} = ${json};\n`);
}

await fs.mkdir(FOTO, { recursive: true });

// Artiesten met een eigen website (Andries Boone, Mandolinman) delen de Agenda en de Beeldbank, maar horen niet op merodefestival.be.
// Een rij met enkel zo'n site bij Website slaan we over; staat er ook Merodefestival of een reeks bij, dan blijft ze.
const ANDERE_SITES = ["Andries Boone", "Mandolinman", "Lenny en de Wespen"];
const enkelAndereSite = p => {
  const s = (p.Website?.multi_select || []).map(o => o.name);
  return s.length > 0 && s.every(x => ANDERE_SITES.includes(x));
};

// Agenda uit WESP-data (zelfde vorm als uit Notion). Vertalingen gaan als bron mee naar vertaal.mjs (id "wd:<nr>").
const WD_VELD = { sub: "ondertitel", text: "beschrijving", time: "uur", duur: "duur", price: "prijs", cta: "knoptekst" };
async function agendaUitWespData() {
  const res = await fetch(WESPDATA + "/pub/agenda");
  if (!res.ok) throw new Error(`WESP-data ${res.status}`);
  const links = t => String(t || "").split(/\s+/).filter(x => /^https?:\/\//.test(x));
  const uit = [];
  for (const r of await res.json()) {
    if (r.websites.length && r.websites.every(x => ANDERE_SITES.includes(x))) continue;
    const e = {
      start: r.datum.slice(0, 10), end: r.einddatum ? r.einddatum.slice(0, 10) : undefined, time: r.uur || "",
      village: r.dorp || "", place: r.locatie || "", artist: r.titel,
      kind: (r.soort === "Kerkconcert" && !r.reeks_label) ? "Merodefestival kerkconcert" : [r.soort, r.reeks_label].filter(Boolean).join(", "),
      sites: r.websites, reeks: r.reeks_label || "", price: r.prijs || "", tickets: r.ticketlink || "", cta: r.knoptekst || undefined,
      volzet: r.volzet, capaciteit: r.capaciteit ?? undefined, info: r.meer_info || "", sub: r.ondertitel || "", origin: r.herkomst || "",
      text: r.beschrijving || "", adres: r.adres || "", duur: r.duur || "", lang: mdNaarBlokken(r.lange_tekst),
      videos: links(r.videos), spotify: links(r.spotify), webadres: r.webadres || "",
      foto: r.foto ? (BEELDBANK_URL.test(r.foto) ? r.foto : await haalFoto(r.foto, "wd" + r.id)) : "",
      _id: "wd" + r.id,   // voor de koppeling met de beeldbank
    };
    e._extra = [];   // extra foto's (veld Extra foto's), komen vóór die uit de beeldbank
    for (const [i, f] of String(r.fotos || "").split(/\n+/).map(x => x.trim()).filter(Boolean).entries()) { const x = await wdFoto(f, `wd${r.id}-${i + 1}`); if (x) e._extra.push(x); }
    uit.push(e);
    const v = {}, vt = r.vertalingen || {};
    for (const [veld, kolom] of Object.entries(VELDEN.agenda)) v[veld] = { kolom, nl: e[veld] || "", ...Object.fromEntries(VERTAALD.map(t => [t, vt[WD_VELD[veld]]?.[t] || ""])) };
    v.lang = { kolom: LANGE_TEKST, nl: blokkenNaarMd(e.lang), ...Object.fromEntries(VERTAALD.map(t => [t, vt.lange_tekst?.[t] || ""])) };
    bron.push({ db: "agenda", id: "wd:" + r.id, velden: v });
  }
  return uit;
}

// Producties, teksten en beeldbank uit WESP-data (zelfde vorm als uit Notion)
async function wespData(naam) {
  const res = await fetch(`${WESPDATA}/pub/${naam}`);
  if (!res.ok) throw new Error(`WESP-data ${naam}: ${res.status}`);
  return res.json();
}
const perRegel = t => String(t || "").split(/\n+/).map(l => l.trim()).filter(Boolean);
const lijstMetTitel = t => perRegel(t).map(l => { const [url, ...rest] = l.split("|"); return { url: url.trim(), titel: rest.join("|").trim() }; })
  .filter(x => /^https?:\/\//.test(x.url));
async function wdFoto(url, sleutel) {
  if (!url) return "";
  if (/^data\/foto\//.test(url)) { used.add(url.slice("data/foto/".length)); return url; }   // al eerder gedownload, staat in de site
  if (!/^https?:\/\//.test(url)) return url;   // pad in de site, bv. img/beeld/kerk.jpg
  return BEELDBANK_URL.test(url) ? url : haalFoto(url, sleutel);
}
async function productiesUitWespData() {
  const uit = [];
  for (const r of await wespData("producties")) {
    const p = {
      slug: r.webadres || r.titel.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, ""),
      soort: r.soort || "Podiumproductie", titel: r.titel, label: r.label || "", makers: r.makers || "", tekst: r.tekst || "", extra: r.extra || "",
      waar: r.waar || "", vorm: r.vorm || "", speelduur: r.speelduur || "", periode: r.periode || "", data: perRegel(r.data),
      bezetting: r.bezetting || "", techniek: r.techniek || "", geschikt: r.geschikt || "", prijs: r.prijs || "", contact: r.contact || "",
      knop: r.knoptekst || "", knoplink: r.knoplink || "", uitsnede: r.uitsnede || "",
      videos: lijstMetTitel(r.videos), spotify: links(r.spotify), soundcloud: links(r.soundcloud),
      lang: mdNaarBlokken(r.lange_tekst, "rijk"),
      foto: await wdFoto(r.foto, "wdp" + r.id),
    };
    p.fotos = [];
    for (const [i, f] of perRegel(r.fotos).entries()) { const x = await wdFoto(f, `wdp${r.id}-${i + 1}`); if (x) p.fotos.push(x); }
    p.verborgen = !!r.verborgen;
    uit.push(p);
    noteerBronWd("producties", "wdp:" + r.id, p, VELDEN.producties, p.lang);
  }
  return uit;
}
// Bron voor vertaal.mjs: zonder vertaalkolommen (vertalingen staan in vertalingen/cache.json)
function noteerBronWd(db, id, x, velden, lang) {
  const v = {};
  for (const [veld, kolom] of Object.entries(velden)) v[veld] = { kolom, nl: (Array.isArray(x[veld]) ? x[veld].join("\n") : x[veld]) || "", en: "", fr: "" };
  if (lang !== undefined) v.lang = { kolom: LANGE_TEKST, nl: blokkenNaarMd(lang), en: "", fr: "" };
  bron.push({ db, id, velden: v });
}
const links = t => String(t || "").split(/\s+/).filter(x => /^https?:\/\//.test(x));

// Agenda
const agenda = WESPDATA ? await agendaUitWespData() : [];
if (!WESPDATA) for (const r of await queryAll(AGENDA_DB, [{ property: "Datum", direction: "ascending" }])) {
  const p = r.properties, d = p.Datum?.date;
  if (!d?.start || enkelAndereSite(p)) continue;
  agenda.push({
    start: d.start.slice(0, 10),
    end: d.end ? d.end.slice(0, 10) : undefined,
    time: text(p.Uur),
    village: text(p.Dorp),
    place: text(p.Locatie),
    artist: text(p.Artiest),
    // Eigen kerkconcerten (zonder reeks) als "Merodefestival kerkconcert"; die van Holsbeek Sessies blijven "Kerkconcert, Holsbeek Sessies"
    kind: (text(p.Soort) === "Kerkconcert" && !text(p.Reeks)) ? "Merodefestival kerkconcert"
      : [text(p.Soort), text(p.Reeks)].filter(Boolean).join(", "),
    sites: (p.Website?.multi_select || []).map(o => o.name),
    reeks: text(p.Reeks),
    price: text(p.Prijs),
    tickets: text(p.Ticketlink),
    cta: text(p.Knoptekst) || undefined,
    volzet: p.Volzet?.checkbox === true,
    capaciteit: p.Capaciteit?.number ?? undefined,   // alleen voor cijfers.merodefestival.be
    info: text(p["Meer info"]),
    sub: text(p.Ondertitel),
    origin: text(p.Herkomst),
    text: text(p.Beschrijving),
    adres: text(p.Adres),
    duur: text(p.Duur),
    lang: await blokken(r.id),
    videos: lines(p["Video’s"]),
    spotify: lines(p.Spotify),
    webadres: text(p.Webadres),
    foto: await foto(r, p.Foto, p.Fotolink),
    _extra: await fotoReeks(r, p.Foto),   // alle foto’s na de eerste in het veld Foto
    _id: r.id,
  });
  noteerBron("agenda", r, agenda[agenda.length - 1], VELDEN.agenda, agenda[agenda.length - 1].lang);
}

// Producties (podiumproducties, installaties, playlists en concepten op maat)
const producties = WESPDATA ? await productiesUitWespData() : [];
if (!WESPDATA) for (const r of await queryAll(PRODUCTIES_DB, [{ property: "Volgorde", direction: "ascending" }])) {
  const p = r.properties;
  const titel = text(p.Titel);
  const slug = text(p.Webadres) || titel.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  producties.push({
    slug,
    soort: text(p.Soort) || "Podiumproductie",
    titel,
    label: text(p.Label),
    makers: text(p.Makers),
    tekst: text(p.Tekst),
    extra: text(p.Extra),
    waar: text(p.Waar),
    vorm: text(p.Vorm),
    speelduur: text(p.Speelduur),
    periode: text(p.Periode),
    data: regels(p.Data),
    bezetting: text(p.Bezetting),
    techniek: text(p.Techniek),
    geschikt: text(p["Geschikt voor"]),
    prijs: text(p.Prijs),
    contact: text(p.Contact),
    knop: text(p.Knoptekst),
    knoplink: text(p.Knoplink),
    uitsnede: text(p.Uitsnede),
    videos: regelsMetTitel(prop(p, "Video's", "Video’s")),
    spotify: lines(p.Spotify),
    soundcloud: lines(p.SoundCloud),
    lang: await blokkenRijk(r.id),
    foto: await foto(r, p.Foto, p.Fotolink),
    fotos: [...(await fotoReeks(r, p.Foto)), ...(await fotoLinks(r, p.Fotolinks))],
    verborgen: p.Verborgen?.checkbox === true,   // pagina bestaat, maar staat niet in het overzicht, de sitemap of de zoekmachines
  });
  noteerBron("producties", r, producties[producties.length - 1], VELDEN.producties, producties[producties.length - 1].lang);
}
await write("producties", producties);

// Vaste teksten van de site (kolommen Sleutel en Tekst). Wat leeg is, valt terug op de standaardtekst in de code.
const teksten = {};
if (WESPDATA) for (const r of await wespData("teksten")) {
  if (r.site !== "merode") continue;
  if (r.tekst && r.tekst.trim()) teksten[r.sleutel] = r.tekst;
  bron.push({ db: "teksten", id: "wdt:" + r.sleutel, sleutel: r.sleutel, velden: { tekst: { kolom: "Tekst", nl: r.tekst || "", en: "", fr: "" } } });
}
if (!WESPDATA) for (const r of await queryAll(TEKSTEN_DB, [{ property: "Sleutel", direction: "ascending" }])) {
  const sleutel = text(r.properties.Sleutel).trim();
  const tekst = text(r.properties.Tekst);
  if (sleutel && tekst.trim()) teksten[sleutel] = tekst;
  if (sleutel) { noteerBron("teksten", r, { tekst }, { tekst: "Tekst" }); bron[bron.length - 1].sleutel = sleutel; }
}
await write("teksten", teksten);

// Beeldbank
const beeldbank = [];
if (WESPDATA) for (const r of await wespData("beeldbank")) {
  const sites = r.websites ? r.websites.split(/,\s*/) : [];
  if (sites.length && sites.every(x => ANDERE_SITES.includes(x))) continue;
  const src = await wdFoto(r.src, "wdb" + r.id);
  if (!src) continue;
  beeldbank.push({
    titel: r.titel || "", src, alt: r.alt || r.titel || "", fotograaf: r.fotograaf || "", jaar: r.jaar ?? null,
    onderwerp: r.onderwerp || "", uitsnede: (r.uitsnede || "").toLowerCase(), gebruik: r.gebruik ? r.gebruik.split(/,\s*/) : [],
    volgorde: r.volgorde ?? null, sites, concerten: r.concerten ? String(r.concerten).split(",").map(x => "wd" + x) : [],
  });
}
if (!WESPDATA) for (const r of await queryAll(BEELDBANK_DB, [{ property: "Volgorde", direction: "ascending" }])) {
  const p = r.properties;
  if (p.Online?.checkbox !== true || enkelAndereSite(p)) continue;
  const src = (await foto(r, p.Foto, p.Fotolink)) || text(p["Lokaal bestand"]);
  if (!src) continue;
  beeldbank.push({
    titel: text(p.Titel),
    src,
    alt: text(p["Alt-tekst"]) || text(p.Titel),
    fotograaf: text(p.Fotograaf),
    jaar: p.Jaar?.number ?? null,
    onderwerp: p.Onderwerp?.select?.name || "",
    uitsnede: (p.Uitsnede?.select?.name || "").toLowerCase(),
    gebruik: (p.Gebruik?.multi_select || []).map(o => o.name),
    volgorde: p.Volgorde?.number ?? null,
    sites: (p.Website?.multi_select || []).map(o => o.name),
    concerten: (p.Concert?.relation || []).map(x => x.id),
  });
}

// Foto’s uit de beeldbank bij het bijhorende concert zetten (relatie “Concert”).
// Enkel foto’s voor dezelfde website als het concert (veld Website; leeg = Merodefestival).
// Heeft het concert zelf geen Foto/Fotolink, dan wordt de eerste beeldbankfoto de hoofdfoto.
const websites = x => x.sites.length ? x.sites : ["Merodefestival"];
for (const e of agenda) {
  const b = beeldbank.filter(x => x.concerten.includes(e._id) && websites(x).some(s => websites(e).includes(s)));
  // Extra foto’s in het veld Foto van het concert (na de eerste) komen vóór die uit de beeldbank
  const extra = (e._extra || []).map((src, i) => ({ src, alt: `${e.artist}, foto ${i + 1}`, fotograaf: "" }));
  if (b.length || extra.length) {
    e.beelden = [...extra, ...b.map(x => ({ src: x.src, alt: x.alt, fotograaf: x.fotograaf }))];
    if (!e.foto && b.length) { e.foto = b[0].src; e.fotoAlt = b[0].alt; e.fotograaf = b[0].fotograaf; }
  }
  delete e._id;
  delete e._extra;
}
await write("agenda", agenda);
await write("beeldbank", beeldbank.map(({ concerten, ...x }) => x));

await fs.mkdir(path.resolve(".build"), { recursive: true });
await fs.writeFile(path.resolve(".build/notion-bron.json"), JSON.stringify(bron) + "\n");

// Foto’s die niet meer gebruikt worden opruimen
for (const f of await fs.readdir(FOTO)) if (!used.has(f)) await fs.unlink(path.join(FOTO, f));

console.log(`Klaar: ${agenda.length} agenda-items, ${producties.length} producties, ${beeldbank.length} beelden, ${Object.keys(teksten).length} teksten.`);
