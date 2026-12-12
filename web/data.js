// Data layer. With a Firebase config it reads and writes Firestore; without one it runs on demo-data.json in memory.
import { firebaseConfig, BUSINESS_ID, FUNCTIONS_REGION } from "./config.js";

const SDK = "https://www.gstatic.com/firebasejs/10.12.2";
let listeners = [];
let state = { mode: firebaseConfig ? "firebase" : "demo", user: null, canEdit: false, business: null, signals: [], days: {}, ready: false, error: null };
const emit = () => listeners.forEach((fn) => fn(state));
const set = (patch) => { state = { ...state, ...patch }; emit(); };

export function onChange(fn) { listeners.push(fn); fn(state); }
export function getState() { return state; }

let fb = null; // Firebase handles once loaded

export async function start() {
  if (!firebaseConfig) return startDemo();
  const [{ initializeApp }, auth, fs, fns] = await Promise.all([
    import(`${SDK}/firebase-app.js`), import(`${SDK}/firebase-auth.js`),
    import(`${SDK}/firebase-firestore.js`), import(`${SDK}/firebase-functions.js`),
  ]);
  const app = initializeApp(firebaseConfig);
  fb = { auth, fs, fns, a: auth.getAuth(app), db: fs.getFirestore(app), f: fns.getFunctions(app, FUNCTIONS_REGION) };
  let unsub = [];
  // Visitors are signed in anonymously and watch live, read-only. The owner signs in with email/password or Google to edit.
  auth.onAuthStateChanged(fb.a, (user) => {
    unsub.forEach((u) => u()); unsub = [];
    if (!user) {
      set({ user: null, canEdit: false, business: null, signals: [], days: {}, ready: false, error: null });
      auth.signInAnonymously(fb.a).catch(() => set({ ready: true, error: "viewer-off" }));
      return;
    }
    set({ user: { uid: user.uid, email: user.email, name: user.displayName, viewer: user.isAnonymous }, canEdit: false, business: null, signals: [], days: {}, ready: false, error: null });
    const bizRef = fs.doc(fb.db, "businesses", BUSINESS_ID);
    const onErr = (e) => set({ ready: true, error: e.code === "permission-denied" ? "no-access" : e.message });
    if (!user.isAnonymous) {
      unsub.push(fs.onSnapshot(fs.doc(bizRef, "private", "access"),
        (snap) => set({ canEdit: snap.exists() && (snap.data().memberEmails || []).includes(user.email) }),
        () => set({ canEdit: false })));
    }
    unsub.push(fs.onSnapshot(bizRef, (snap) => set({ business: snap.exists() ? snap.data() : null, ready: true }), onErr));
    unsub.push(fs.onSnapshot(fs.collection(bizRef, "signals"), (q) => set({ signals: q.docs.map((d) => ({ id: d.id, ...d.data() })) }), onErr));
    unsub.push(fs.onSnapshot(fs.collection(bizRef, "days"), (q) => {
      const days = {}; q.docs.forEach((d) => (days[d.id] = d.data())); set({ days });
    }, onErr));
  });
}

async function startDemo() {
  const res = await fetch("./demo-data.json");
  const data = await res.json();
  const days = {}; data.days.forEach((d) => (days[d.date] = d));
  set({ user: { email: "demo", name: "Demo", viewer: false }, canEdit: true, business: data.business, signals: data.signals, days, ready: true });
}

export async function signIn() {
  const provider = new fb.auth.GoogleAuthProvider();
  await fb.auth.signInWithPopup(fb.a, provider);
}
export async function signInEmail(email, password) {
  await fb.auth.signInWithEmailAndPassword(fb.a, email, password);
}
export async function resetPassword(email) {
  await fb.auth.sendPasswordResetEmail(fb.a, email);
}
export async function signOutUser() { if (fb) await fb.auth.signOut(fb.a); }

// Decisions and close-outs are signed with the user id, not the email, so viewers never see an address.
const who = () => state.user?.uid || "demo";

// Owner's call on a signal: status and optional overrides.
export async function updateSignal(id, patch) {
  const full = { ...patch, decidedBy: who() };
  if (state.mode === "demo") {
    set({ signals: state.signals.map((s) => (s.id === id ? { ...s, ...full, decidedAt: new Date().toISOString() } : s)) });
    return;
  }
  const { doc, updateDoc, serverTimestamp } = fb.fs;
  await updateDoc(doc(fb.db, "businesses", BUSINESS_ID, "signals", id), { ...full, decidedAt: serverTimestamp() });
}

// Settings: business name, hours, typical customers, source switches. Whole fields only (no dotted paths).
const BUSINESS_FIELDS = ["name", "opens", "closes", "typicalByWeekday", "sourcesOn"];
export async function updateBusiness(patch) {
  const clean = Object.fromEntries(Object.entries(patch).filter(([k]) => BUSINESS_FIELDS.includes(k)));
  if (state.mode === "demo") { set({ business: { ...state.business, ...clean } }); return; }
  const { doc, updateDoc } = fb.fs;
  await updateDoc(doc(fb.db, "businesses", BUSINESS_ID), clean);
}

// The daily close-out: customer count, sell-outs, optional leftovers.
export async function saveCloseOut(date, { actual, sellouts, leftovers }) {
  const patch = { date, actual, sellouts, leftovers: leftovers || "", closedOutBy: who() };
  if (state.mode === "demo") {
    set({ days: { ...state.days, [date]: { ...(state.days[date] || {}), ...patch, closedOutAt: new Date().toISOString() } } });
    return;
  }
  const { doc, setDoc, serverTimestamp } = fb.fs;
  await setDoc(doc(fb.db, "businesses", BUSINESS_ID, "days", date), { ...patch, closedOutAt: serverTimestamp() }, { merge: true });
}

async function callable(name, payload) {
  if (state.mode === "demo") throw new Error("Connect Firebase to use this (see README).");
  const fn = fb.fns.httpsCallable(fb.f, name, { timeout: 300000 });
  return (await fn(payload)).data;
}
export const refreshSignals = () => callable("refreshSignals", { businessId: BUSINESS_ID });
export const loadDemoData = (reset = false) => (state.mode === "demo" ? startDemo() : callable("loadDemoData", { businessId: BUSINESS_ID, reset }));
