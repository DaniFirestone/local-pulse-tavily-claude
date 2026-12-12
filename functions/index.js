// Local Pulse Cloud Functions
// - dailyPulse:      every day at 6:00 AM Seattle time, runs each business's Tavily searches and freezes plan snapshots
// - refreshSignals:  the "Refresh signals now" button (open demo; at most once every 10 minutes)
// - loadDemoData:    loads or resets the Scales & Scones demo data (open demo; at most once every 15 seconds)

const crypto = require("crypto");
const { onSchedule } = require("firebase-functions/v2/scheduler");
const { onCall, HttpsError } = require("firebase-functions/v2/https");
const { setGlobalOptions, logger } = require("firebase-functions/v2");
const { defineSecret } = require("firebase-functions/params");
const { initializeApp } = require("firebase-admin/app");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");
const { addDays, todayIn, planFor } = require("./plan");
const demo = require("./demo-data.json");

setGlobalOptions({ region: "us-west1", maxInstances: 5 });
initializeApp();
const db = getFirestore();

const TAVILY_API_KEY = defineSecret("TAVILY_API_KEY");

const MAX_NEW_PER_SEARCH = 5;
const REFRESH_EVERY_MS = 10 * 60 * 1000; // protects your Tavily credits, since anyone can press Refresh
const RESET_EVERY_MS = 15 * 1000;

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
    signal: AbortSignal.timeout(45000), // one slow search can't hold up the rest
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
  const started = Date.now();
  const active = (business.watchedSearches || []).filter((x) => !(x.source && (business.sourcesOn || {})[x.source] === false)); // switched off in Settings
  // All searches at once, so a refresh takes about as long as the slowest search.
  const outcomes = await Promise.allSettled(active.map((x) => tavilySearch(apiKey, x)));
  let added = 0, failed = 0, found = 0;
  const searches = active.length;
  for (let i = 0; i < active.length; i++) {
    const search = active[i], o = outcomes[i];
    if (o.status === "rejected") { failed++; logger.warn("Tavily search failed", { bizId, query: search.query, error: o.reason?.message }); continue; }
    const results = o.value;
    found += results.length;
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
  const result = { searches, failed, found, added, seconds: Math.round((Date.now() - started) / 1000) };
  if (searches > 0 && failed === searches) {
    // Every search failed (bad key, no credits, Tavily down): record it, but don't start the 10-minute wait.
    await bizRef.set({ tavilyLastResult: { ...result, at: FieldValue.serverTimestamp() } }, { merge: true });
    throw new HttpsError("unavailable", `All ${searches} Tavily searches failed. Check the TAVILY_API_KEY secret and your Tavily credits.`);
  }
  await bizRef.set({ tavilyLastRunAt: FieldValue.serverTimestamp(), tavilyLastResult: { ...result, at: FieldValue.serverTimestamp() } }, { merge: true });
  return result;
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

function checkBizId(bizId) {
  if (typeof bizId !== "string" || bizId !== demo.businessId) throw new HttpsError("invalid-argument", "Unknown business.");
}

// ---------- exported functions ----------
exports.dailyPulse = onSchedule(
  { schedule: "0 6 * * *", timeZone: "America/Los_Angeles", secrets: [TAVILY_API_KEY], timeoutSeconds: 540 },
  async () => {
    const businesses = await db.collection("businesses").get();
    for (const doc of businesses.docs) {
      try {
        let result = {};
        try { result = await runSearches(doc.id, doc.data(), TAVILY_API_KEY.value()); }
        catch (e) { logger.error("dailyPulse searches failed", { bizId: doc.id, error: e.message }); }
        await freezeSnapshots(doc.id, doc.data()); // snapshots still happen if Tavily is down
        logger.info("dailyPulse done", { bizId: doc.id, ...result });
      } catch (e) {
        logger.error("dailyPulse failed", { bizId: doc.id, error: e.message });
      }
    }
  }
);

exports.refreshSignals = onCall({ secrets: [TAVILY_API_KEY], timeoutSeconds: 300 }, async (request) => {
  const bizId = request.data?.businessId;
  checkBizId(bizId);
  const ref = db.collection("businesses").doc(bizId);
  const snap = await ref.get();
  if (!snap.exists) throw new HttpsError("not-found", "Load the demo data first.");
  const last = snap.data().tavilyLastRunAt?.toMillis?.() || 0;
  if (Date.now() - last < REFRESH_EVERY_MS) {
    const mins = Math.ceil((REFRESH_EVERY_MS - (Date.now() - last)) / 60000);
    throw new HttpsError("resource-exhausted", `Tavily ran recently. Try again in ${mins} minute${mins === 1 ? "" : "s"}.`);
  }
  return runSearches(bizId, snap.data(), TAVILY_API_KEY.value());
});

exports.loadDemoData = onCall({ timeoutSeconds: 120 }, async (request) => {
  checkBizId(request.data?.businessId);
  const bizRef = db.collection("businesses").doc(demo.businessId);
  const existing = await bizRef.get();
  if (existing.exists && !request.data?.reset) throw new HttpsError("already-exists", "Demo data is already loaded. Use Reset.");
  const loadedAt = existing.data()?.loadedAt?.toMillis?.() || 0;
  if (existing.exists && Date.now() - loadedAt < RESET_EVERY_MS) throw new HttpsError("resource-exhausted", "It was just reset. Give it a few seconds.");
  if (existing.exists) await db.recursiveDelete(bizRef);
  const batch = db.batch();
  batch.set(bizRef, { ...demo.business, loadedAt: FieldValue.serverTimestamp() });
  for (const { id, ...signal } of demo.signals) batch.set(bizRef.collection("signals").doc(id), signal);
  for (const d of demo.days) batch.set(bizRef.collection("days").doc(d.date), d);
  await batch.commit();
  return { ok: true, signals: demo.signals.length, days: demo.days.length };
});
