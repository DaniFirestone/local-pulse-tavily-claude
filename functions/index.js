// Local Pulse Cloud Functions
// - dailyPulse:      every day at 6:00 AM Seattle time, runs each business's Tavily searches and freezes plan snapshots
// - refreshSignals:  the "Refresh signals now" button (members only)
// - loadDemoData:    loads or resets the Scales & Scones demo data (demo owner only)

const crypto = require("crypto");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const { defineSecret, defineString } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { addDays, todayIn, planFor } = require("./plan");
const demo = require("./demo-data.json");

setGlobalOptions({ region: "us-west1", maxInstances: 5 });
initializeApp();
const db = getFirestore();

const TAVILY_API_KEY = defineSecret("TAVILY_API_KEY");
const DEMO_OWNER_EMAIL = defineString("DEMO_OWNER_EMAIL", { description: "Google account email that may load and reset the demo data" });

const MAX_NEW_PER_SEARCH = 5;

// ---------- Tavily ----------
async function tavilySearch(apiKey, search) {
  const body = {
    query: search.query,
    search_depth: "advanced",
    max_results: 8,
    time_range: "month",
    ...(search.includeDomains?.length ? { include_domains: search.includeDomains } : {}),
  };
  const res = await fetch("https://api.tavily.com/search", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Tavily ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const json = await res.json();
  return json.results || [];
}

const TYPE_WORDS = [
  ["Sports", /seahawks|kraken|mariners|sounders|storm|game|vs\.?/i],
  ["Holiday", /christmas|holiday|new year|thanksgiving|hanukkah/i],
  ["Cruise", /cruise|pier 66|pier 91|ship/i],
  ["Access", /closure|closed|detour|construction|protest|march/i],
  ["Event", /festival|market|concert|parade|fair|show|event/i],
];
const guessType = (text) => (TYPE_WORDS.find(([, re]) => re.test(text)) || ["Event"])[0];
const hostOf = (url) => { try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return ""; } };

// Runs one business's watched searches. New results become "new" signals with no effect until the owner scores them.
async function runSearches(bizId, business, apiKey) {
  const bizRef = db.collection("businesses").doc(bizId);
  let added = 0, searches = 0;
  for (const search of business.watchedSearches || []) {
    if (search.source && (business.sourcesOn || {})[search.source] === false) continue; // switched off in Settings
    searches++;
    let results = [];
    try { results = await tavilySearch(apiKey, search); }
    catch (e) { logger.warn("Tavily search failed", { bizId, query: search.query, error: e.message }); continue; }
    let newHere = 0;
    for (const r of results) {
      if (!r.url || !/^https:\/\//i.test(r.url) || newHere >= MAX_NEW_PER_SEARCH) continue;
      const id = crypto.createHash("sha1").update(r.url).digest("hex").slice(0, 16);
      const srcRef = bizRef.collection("sources").doc(id);
      const exists = (await srcRef.get()).exists;
      const source = {
        url: r.url, title: String(r.title || "").slice(0, 200), snippet: String(r.content || "").slice(0, 500),
        score: typeof r.score === "number" ? r.score : null, query: search.query, source: search.source || null,
        lastSeenAt: FieldValue.serverTimestamp(),
      };
      if (exists) { await srcRef.set(source, { merge: true }); continue; }
      await srcRef.set({ ...source, firstSeenAt: FieldValue.serverTimestamp() });
      await bizRef.collection("signals").doc(`tv-${id}`).set({
        title: source.title || hostOf(r.url), tag: guessType(`${source.title} ${source.snippet}`), source: search.source || null, status: "new",
        snippet: source.snippet, sourceUrl: r.url, sourceName: hostOf(r.url), tavilyScore: source.score,
        sub: `${guessType(`${source.title} ${source.snippet}`)} · ${hostOf(r.url)} · needs a date and score`, found: `Found by Tavily · ${hostOf(r.url)}`,
        effects: {}, needsScoring: true, foundAt: FieldValue.serverTimestamp(),
      });
      added++; newHere++;
    }
  }
  await bizRef.set({ tavilyLastRunAt: FieldValue.serverTimestamp() }, { merge: true });
  return { searches, added };
}

// Freezes the plan (accepted signals only) two weeks out and two days out, so Look back can compare what was promised with what happened.
async function freezeSnapshots(bizId, business) {
  const bizRef = db.collection("businesses").doc(bizId);
  const signals = (await bizRef.collection("signals").get()).docs.map((d) => ({ id: d.id, ...d.data() }));
  const today = todayIn(business.timezone || "America/Los_Angeles");
  for (const [key, offset] of [["twoWeek", 14], ["closeIn", 2]]) {
    const date = addDays(today, offset);
    const dayRef = bizRef.collection("days").doc(date);
    const snap = await dayRef.get();
    if (snap.exists && snap.data().snapshots?.[key]) continue;
    const p = planFor(business, signals, date);
    await dayRef.set({
      date, typical: p.typical,
      snapshots: { [key]: { planned: p.planned, adjustment: p.adjustment, closed: p.closed, at: FieldValue.serverTimestamp() } },
    }, { merge: true });
  }
}

async function requireMember(request, bizId) {
  const email = request.auth?.token?.email;
  if (!email || !(request.auth.token.email_verified || request.auth.token.firebase?.sign_in_provider === "password")) throw new HttpsError("unauthenticated", "Sign in first.");
  if (typeof bizId !== "string" || !/^[a-z0-9-]{1,60}$/.test(bizId)) throw new HttpsError("invalid-argument", "Bad business id.");
  const snap = await db.collection("businesses").doc(bizId).get();
  if (!snap.exists) throw new HttpsError("not-found", "No such business.");
  const access = await snap.ref.collection("private").doc("access").get();
  if (!(access.data()?.memberEmails || []).includes(email)) throw new HttpsError("permission-denied", "Not a member of this business.");
  return snap.data();
}

// ---------- exported functions ----------
exports.dailyPulse = onSchedule(
  { schedule: "0 6 * * *", timeZone: "America/Los_Angeles", secrets: [TAVILY_API_KEY], timeoutSeconds: 540 },
  async () => {
    const businesses = await db.collection("businesses").get();
    for (const doc of businesses.docs) {
      try {
        const result = await runSearches(doc.id, doc.data(), TAVILY_API_KEY.value());
        await freezeSnapshots(doc.id, doc.data());
        logger.info("dailyPulse done", { bizId: doc.id, ...result });
      } catch (e) {
        logger.error("dailyPulse failed", { bizId: doc.id, error: e.message });
      }
    }
  }
);

exports.refreshSignals = onCall({ secrets: [TAVILY_API_KEY], timeoutSeconds: 300 }, async (request) => {
  const bizId = request.data?.businessId;
  const business = await requireMember(request, bizId);
  return runSearches(bizId, business, TAVILY_API_KEY.value());
});

exports.loadDemoData = onCall({ timeoutSeconds: 120 }, async (request) => {
  const email = request.auth?.token?.email;
  if (!email || !(request.auth.token.email_verified || request.auth.token.firebase?.sign_in_provider === "password")) throw new HttpsError("unauthenticated", "Sign in first.");
  const owner = DEMO_OWNER_EMAIL.value().trim().toLowerCase();
  if (email.toLowerCase() !== owner) throw new HttpsError("permission-denied", "Only the demo owner can load or reset demo data.");
  const bizRef = db.collection("businesses").doc(demo.businessId);
  const existing = await bizRef.get();
  if (existing.exists && !request.data?.reset) throw new HttpsError("already-exists", "Demo data is already loaded. Use Reset.");
  if (existing.exists) await db.recursiveDelete(bizRef);
  const batch = db.batch();
  batch.set(bizRef, { ...demo.business, loadedAt: FieldValue.serverTimestamp() });
  batch.set(bizRef.collection("private").doc("access"), { memberEmails: [email] });
  for (const { id, ...signal } of demo.signals) batch.set(bizRef.collection("signals").doc(id), signal);
  for (const d of demo.days) batch.set(bizRef.collection("days").doc(d.date), d);
  await batch.commit();
  return { ok: true, signals: demo.signals.length, days: demo.days.length };
});
