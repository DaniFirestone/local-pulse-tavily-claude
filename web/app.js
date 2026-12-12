import * as data from "./data.js";
import {
  addDays, weekday, todayIn, toMin, planFor, unitsFor, signalDates, effectOn, categoryEffect,
  categoryAdjustment, isPending, sourceOn, typicalFor, hoursFor,
} from "./plan.js";

const app = document.getElementById("app");
const overlay = document.getElementById("overlay");
const WD = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WDL = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const STATUS = {
  new: ["New", "hot"], review: ["To review", "hot"], accepted: ["Accepted", "ok"],
  waiting: ["Waiting", "neutral"], dismissed: ["Dismissed", "off"], cancelled: ["Cancelled", "off"],
};
const ORDER = { new: 0, review: 1, accepted: 2, waiting: 3, dismissed: 4, cancelled: 5 };

// UI state that lives only in this browser tab
const ui = {
  week: 1, showUnits: false, hoursError: false, signInError: "", showIntro: true, busy: false, back: "today",
  close: { date: null, editing: false, actual: "", left: "", sold: {}, error: false },
  cats: {}, // signalId -> { catId: "35" } unsaved edits on Signal detail
  toast: null,
};

// ---------- helpers ----------
const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const bold = (s) => esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
const safeUrl = (u) => (/^https:\/\//i.test(u || "") ? esc(u) : "");
const fmt = (n) => Math.round(n).toLocaleString("en-US");
const pct = (x) => { const r = Math.round((x || 0) * 100); return r === 0 ? "0%" : (r > 0 ? "+" : "−") + Math.abs(r) + "%"; };
const pct1 = (x) => { const r = (x || 0) * 100; return (r > 0.05 ? "+" : r < -0.05 ? "−" : "") + Math.abs(r).toFixed(1) + "%"; };
const shortDay = (iso) => `${WD[weekday(iso)]} ${Number(iso.slice(8))}`;
const monthDay = (iso) => `${MON[Number(iso.slice(5, 7)) - 1]} ${Number(iso.slice(8))}`;
const longDay = (iso) => `${WD[weekday(iso)]} ${monthDay(iso)}`;
const range = (a, b) => (a.slice(5, 7) === b.slice(5, 7) ? `${monthDay(a)} – ${Number(b.slice(8))}` : `${monthDay(a)} – ${monthDay(b)}`);
const clock = (min, full) => { let h = Math.floor(min / 60) % 24; const m = min % 60; const ap = h >= 12 ? "PM" : "AM"; h = h % 12 || 12; return h + (m || full ? ":" + String(m).padStart(2, "0") : "") + " " + ap; };
const hm = (min) => String(Math.floor(min / 60)).padStart(2, "0") + ":" + String(min % 60).padStart(2, "0");

const S = () => data.getState();
const canEdit = () => S().mode === "demo" || S().canEdit === true;
const isViewer = () => S().mode === "firebase" && !canEdit();
const B = () => S().business;
const sigs = () => S().signals;
const today = () => todayIn(B().timezone, B().demoToday);
const lastDay = () => addDays(today(), B().planThroughDays ?? 22);
const planDays = () => { const out = []; for (let d = today(); d <= lastDay(); d = addDays(d, 1)) out.push(d); return out; };
function weekStart(i) { let d = addDays(today(), 1); while (weekday(d) !== 1) d = addDays(d, 1); return addDays(d, i * 7); }
const weekDates = (i) => Array.from({ length: 7 }, (_, k) => addDays(weekStart(i), k));
const WEEKS = [
  { badge: "Next week", note: "Close-in changes still show up here" },
  { badge: "Always 2 weeks out", note: "Tavily rechecks daily at 6:00 AM" },
  { badge: null, note: null, empty: true },
];
const visible = (s) => sourceOn(B(), s);
// The day to start or order: lead days before, moved earlier past any closed day.
function startDay(date, lead) {
  let s = addDays(date, -lead);
  for (let i = 0; i < 7 && lead > 0 && planFor(B(), sigs(), s).closed; i++) s = addDays(s, -1);
  return s;
}
const inDates = (s, dates) => signalDates(s).some((d) => dates.includes(d));
const hoursLabel = (d) => { const h = hoursFor(B(), d); return clock(h.open) + " – " + clock(h.close); };

function effectLabel(s) {
  if (s.status === "cancelled") return s.previousEffect ? `${pct(s.previousEffect)} → 0%` : "0%";
  if ((s.closes || []).length) return "Closed";
  const vals = signalDates(s).map((d) => effectOn(s, d)).filter((v) => v !== 0);
  if (!vals.length) return s.status === "waiting" ? "—" : "0%";
  const lo = Math.min(...vals), hi = Math.max(...vals);
  return lo === hi ? pct(lo) : `${lo < 0 ? "−" : "+"}${Math.abs(Math.round(lo * 100))}–${Math.abs(Math.round(hi * 100))}%`;
}

function toast(text, action, fn, ms = 7000) {
  ui.toast = { text, action, fn };
  clearTimeout(toast.t); toast.t = setTimeout(() => { ui.toast = null; paintToast(); }, ms);
  paintToast();
}
function paintToast() {
  const t = document.getElementById("toast");
  if (!ui.toast) { t.hidden = true; return; }
  t.hidden = false;
  t.innerHTML = `<span>${esc(ui.toast.text)}</span>${ui.toast.action ? `<button type="button" data-act="toast">${esc(ui.toast.action)}</button>` : ""}<button type="button" data-act="toastx" aria-label="Close">×</button>`;
}

// ---------- Today ----------
function viewToday() {
  const t = today(), b = B(), p = planFor(b, sigs(), t), h = hoursFor(b, t);
  const saved = S().days[t] || {};
  if (ui.close.date !== t) ui.close = { date: t, editing: false, actual: saved.actual ?? "", left: saved.leftovers || "", sold: Object.fromEntries((saved.sellouts || []).map((s) => [s.item, s.time])), error: false };
  const closedOut = typeof saved.actual === "number" && !ui.close.editing;
  const todays = sigs().filter((s) => visible(s) && signalDates(s).includes(t) && s.status !== "cancelled" && s.status !== "dismissed");
  const next = [1, 2, 3].map((n) => addDays(t, n));
  const times = []; for (let m = h.open + 30; m < h.close; m += 30) times.push(m);
  const soldText = (saved.sellouts || []).map((s) => `${s.item}${s.time ? " " + clock(toMin(s.time), true) : ""}`).join(", ");
  return `
  <div class="row between">
    <div class="stack" style="gap:6px"><h1>Today · ${esc(longDay(t))}</h1>
      <p class="muted" style="margin:0">${p.closed ? "Closed today" : `${fmt(p.planned)} customers planned · ${p.staff} on staff · open ${esc(hoursLabel(t))}`}</p></div>
    <div class="row" style="gap:8px"><button class="btn" type="button" data-act="intro">${ui.showIntro ? "Hide how it works" : "How it works"}</button>
      <a class="btn primary" href="#prep/${t}">Today’s bake sheet</a></div>
  </div>
  <section class="stack" aria-labelledby="sig">
    <div class="row between"><h2 id="sig">Around the Market today</h2><span class="small muted">Found by Tavily · scored with Local Pulse rules</span></div>
    ${todays.length ? todays.map((s) => { const v = s.status === "accepted" ? effectOn(s, t) : 0;
      const cls = v >= 0.1 ? "hot" : v > 0 ? "ok" : "neutral";
      return `<a class="sig" href="#signal/${encodeURIComponent(s.id)}/today"><span class="body"><span class="title">${esc(s.title)}</span><span class="small muted">${esc(s.todaySub || s.sub || "")}</span></span>
        <span class="tag ${cls}">${pct(v)}</span><span class="muted" aria-hidden="true">›</span></a>`; }).join("")
      : `<div class="card muted">Nothing nearby today.</div>`}
  </section>
  <section class="stack" aria-labelledby="ahead">
    <div class="row between"><h2 id="ahead">Next 3 days</h2><span class="small muted">Tap a day for its bake sheet</span></div>
    <div class="grid">${next.map((d) => { const q = planFor(b, sigs(), d);
      return `<a class="card stat" href="#prep/${d}" style="text-decoration:none;color:inherit"><div class="row between"><strong>${esc(shortDay(d))}</strong><span class="${q.adjustment > 0 ? "up" : "muted"}">${q.closed ? "Closed" : pct(q.adjustment)}</span></div>
        <div class="n">${q.closed ? "—" : fmt(q.planned)} <span class="small muted" style="font-weight:500">customers</span></div>
        <div class="small muted">${esc(q.closed ? "Market closed" : q.accepted.map((s) => s.short || s.title).join(" · ") || "Quiet day")}</div>
        ${q.waiting.length ? `<span class="tag hot" style="align-self:flex-start">${q.waiting.length} to review</span>` : ""}
        <span class="small up">Bake sheet →</span></a>`; }).join("")}</div>
  </section>
  ${!canEdit() && !closedOut ? `<section class="card stack" style="gap:4px"><h2 style="font-size:16px">At close</h2><span class="small muted">The owner enters today’s customer count and sell-outs at close. Look back updates the moment they save.</span></section>`
  : closedOut ? `<section class="card row between" aria-labelledby="closed"><div class="stack" style="gap:4px;flex:1 1 360px"><h2 id="closed" style="font-size:16px">Closed out for today</h2>
      <p style="margin:0;font-size:14px;color:#3E434A">${fmt(saved.actual)} customers, ${pct1(saved.actual / Math.max(p.planned, 1) - 1)} vs. the ${fmt(p.planned)} planned. ${soldText ? "Sold out: " + esc(soldText) + "." : "Nothing sold out."}${saved.leftovers ? " Left over: " + esc(saved.leftovers) + "." : ""}</p></div>
      <div class="row" style="gap:8px">${canEdit() ? `<button class="btn" type="button" data-act="editclose">Edit</button>` : ""}<a class="btn primary" href="#lookback">See Look back</a></div></section>`
  : `<section class="card stack" aria-labelledby="close" style="gap:18px">
    <div class="stack" style="gap:2px"><h2 id="close" style="font-size:16px">At close</h2><span class="small muted">About a minute. Look back learns from it.</span></div>
    <div class="row"><label for="total" style="flex:1 1 280px" class="stack"><strong>Customers today</strong><span class="small muted">Transaction count from your register</span></label>
      <input id="total" type="number" min="1" inputmode="numeric" placeholder="e.g. 652" value="${esc(ui.close.actual)}" style="width:140px" ${ui.close.error ? 'aria-invalid="true" aria-describedby="totalErr"' : ""}></div>
    ${ui.close.error ? `<p id="totalErr" class="small" style="margin:-8px 0 0;color:#14222B;font-weight:600">Enter today’s customer count from your register.</p>` : ""}
    <div class="stack"><div class="stack" style="gap:2px"><strong>What sold out, and about when?</strong><span class="small muted">Tap each one. A sell-out means people wanted more than the register shows.</span></div>
      <div class="row" style="gap:8px">${b.items.map((it) => `<button class="chip" type="button" data-sold="${esc(it.name)}" aria-pressed="${it.name in ui.close.sold}">${esc(it.name)}</button>`).join("")}</div>
      ${Object.keys(ui.close.sold).map((name, i) => `<div class="row" style="gap:12px"><label for="so${i}" style="flex:0 0 200px;font-size:14px">${esc(name)} sold out about</label>
        <select id="so${i}" data-soldtime="${esc(name)}" style="height:40px;border:1px solid var(--border-input);border-radius:8px;font:inherit;padding:0 10px">
        <option value="">Pick a time</option>${times.map((m) => `<option value="${hm(m)}"${ui.close.sold[name] === hm(m) ? " selected" : ""}>${clock(m, true)}</option>`).join("")}</select></div>`).join("")}
    </div>
    <div class="row"><label for="left" style="flex:1 1 280px" class="stack"><strong>Anything left over? <span class="muted" style="font-weight:400">Optional</span></strong><span class="small muted">e.g. 14 sourdough</span></label>
      <input id="left" type="text" maxlength="200" placeholder="Item and count" value="${esc(ui.close.left)}" style="width:220px"></div>
    <button class="btn primary big" type="button" data-act="saveclose" style="align-self:flex-end"${ui.busy ? " disabled" : ""}>Save close-out</button>
  </section>`}`;
}

// ---------- Plan ----------
function viewPlan() {
  const b = B(), w = WEEKS[ui.week], dates = weekDates(ui.week);
  const plans = dates.map((d) => planFor(b, sigs(), d));
  const typT = plans.reduce((t, p) => t + p.typical, 0), plT = plans.reduce((t, p) => t + p.planned, 0), stT = plans.reduce((t, p) => t + p.staff, 0);
  const closedDays = plans.filter((p) => p.closed).map((p) => shortDay(p.date));
  const list = sigs().filter((s) => visible(s) && inDates(s, dates)).sort((x, y) => ORDER[x.status] - ORDER[y.status]);
  const unscheduled = ui.week === 1 ? sigs().filter((s) => s.status === "new" && !signalDates(s).length) : [];
  const pend = list.filter((s) => isPending(s)).length + unscheduled.length;
  const fresh = list.filter((s) => s.status === "new").length + unscheduled.length;
  const peak = plans.reduce((m, p) => (!p.closed && (p.adjustment + p.pending) > ((m?.adjustment ?? -1) + (m?.pending ?? 0)) ? p : m), null);
  const units = ui.showUnits ? dates.map((d) => unitsFor(b, sigs(), d)) : [];
  const opens = addDays(weekStart(ui.week), -14);
  const badge = w.empty ? `Opens ${longDay(opens)}` : w.badge;
  const note = w.empty ? `Baseline only for now. Tavily starts looking at this week on ${longDay(opens)}.`
    : pend ? `${pend} signal${pend > 1 ? "s" : ""} to review${fresh ? ` · ${fresh} new` : ""}` : `All signals reviewed · ${w.note}`;
  return `
  <div class="row between">
    <div class="stack" style="gap:6px"><div class="row" style="gap:10px"><h1>Plan ${esc(range(dates[0], dates[6]))}</h1><span class="tag ${w.empty ? "neutral" : "ok"}">${esc(badge)}</span></div>
      <p class="muted" style="margin:0">${pend && !w.empty ? `<strong style="color:var(--ink)">${esc(note)}</strong>` : esc(note)}</p></div>
    <div class="row" style="gap:8px"><button class="btn" type="button" data-week="-1"${ui.week === 0 ? " disabled" : ""}>‹ ${esc(range(weekDates(Math.max(ui.week - 1, 0))[0], weekDates(Math.max(ui.week - 1, 0))[6]))}</button>
      <button class="btn" type="button" data-week="1"${ui.week === 2 ? " disabled" : ""}>${esc(range(weekDates(Math.min(ui.week + 1, 2))[0], weekDates(Math.min(ui.week + 1, 2))[6]))} ›</button></div>
  </div>
  <section class="card stack" aria-label="Week at a glance" style="padding:16px">
    <div class="row between" style="padding:0 10px"><span class="small muted"><strong style="color:var(--ink)">Customers</strong> = transactions at the register, one per visit. Only accepted signals count.</span>
      <button class="btn" type="button" data-act="units" aria-expanded="${ui.showUnits}">${ui.showUnits ? "Hide units by item" : "Units by item"}</button></div>
    <div class="scroll"><table class="t" style="min-width:760px">
      <thead><tr><th style="width:18%"></th>${plans.map((p) => `<th style="color:${p.closed ? "var(--muted-2)" : "var(--ink)"};font-size:13px">${esc(shortDay(p.date))}</th>`).join("")}<th style="color:var(--ink);font-size:13px">Week</th></tr></thead>
      <tbody>
        <tr><th class="muted" style="font-weight:500">Customers, typical</th>${plans.map((p) => `<td class="muted">${fmt(p.typical)}</td>`).join("")}<td class="muted">${fmt(typT)}</td></tr>
        <tr><th class="muted" style="font-weight:500">Adjustment</th>${plans.map((p) => `<td class="${p.closed ? "muted" : p.adjustment > 0 ? "up" : "muted"}">${p.closed ? "Closed" : pct(p.adjustment)}${!p.closed && p.waiting.length ? `<div><a class="tiny" href="#signal/${encodeURIComponent(p.waiting[0].id)}/plan" style="font-weight:600">${pct(p.pending)} to review</a></div>` : ""}</td>`).join("")}
          <td class="muted">${typT ? pct(plT / typT - 1) : "0%"}${closedDays.length ? `<div class="tiny">closed ${esc(closedDays.join(", "))}</div>` : ""}</td></tr>
        <tr><th>Customers, planned</th>${plans.map((p) => `<td class="strong">${p.closed ? "—" : fmt(p.planned)}</td>`).join("")}<td class="strong">${fmt(plT)}</td></tr>
        <tr><th class="muted" style="font-weight:500">Staff</th>${plans.map((p) => `<td>${p.closed ? "—" : p.staff}</td>`).join("")}<td>${stT} shifts</td></tr>
      </tbody></table></div>
    ${ui.showUnits ? `<div class="scroll" style="border-top:1px solid var(--border-soft);padding-top:8px"><table class="t" style="min-width:760px">
      <thead><tr><th style="width:18%">Units by item</th>${dates.map((d) => `<th>${esc(shortDay(d))}</th>`).join("")}<th>Week</th></tr></thead>
      <tbody>${b.items.map((it, k) => `<tr><th style="font-weight:500">${esc(it.name)}</th>${units.map((u) => `<td>${u.plan.closed ? "—" : fmt(u.items[k].units)}</td>`).join("")}<td class="strong">${fmt(units.reduce((t, u) => t + u.items[k].units, 0))}</td></tr>`).join("")}</tbody></table>
      ${peak ? `<p class="small muted" style="margin:8px 10px 0">Units follow each accepted signal’s effect by category. <a href="#prep/${peak.date}">Open the ${esc(longDay(peak.date))} bake sheet</a></p>` : ""}</div>` : ""}
  </section>
  <section class="stack" aria-labelledby="sig">
    <div class="row between"><h2 id="sig">Signals</h2><span class="small muted">Found by Tavily, rechecked daily at 6:00 AM · scored with Local Pulse rules</span></div>
    ${list.map((s) => sigRow(s, "plan")).join("")}
    ${unscheduled.length ? `<h3 style="margin-top:8px">New from Tavily · needs a date and score</h3>${unscheduled.map((s) => sigRow(s, "plan")).join("")}` : ""}
    ${!list.length && !unscheduled.length ? `<div class="card muted">No signals yet. The numbers above are your baseline until Tavily starts on this week.</div>` : ""}
  </section>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start">
    <section class="card stack"><h3>New to Post Alley</h3>
      <div class="stack" style="font-size:14px;color:#3E434A">${(b.newcomerNotes || []).map((n) => `<div>${bold(n)}</div>`).join("")}</div>
      <span class="tiny muted">pikeplacemarket.org · portseattle.org</span></section>
    <section class="card stack"><div class="row between"><h3>Baseline</h3><a class="small" href="#settings">Edit in Settings</a></div>
      <div style="font-size:14px;color:#3E434A">Typical customers by weekday: ${[1, 2, 3, 4, 5, 6, 0].map((i) => `${WD[i]} ${typicalFor(b, addDays("2026-12-13", i))}`).join(" · ")}</div>
      <div style="font-size:14px;color:#3E434A">Sales mix: ${b.categories.map((c) => `${esc(c.name)} ${Math.round(c.mix * 100)}%`).join(" · ")}</div>
      <div class="small muted">Sales history replaces this once your POS is connected.</div></section>
  </div>`;
}

function sigRow(s, from) {
  const [label, cls] = STATUS[s.status] || STATUS.new, pending = isPending(s);
  const dim = s.status === "dismissed" || s.status === "cancelled";
  const eff = s.status === "dismissed" ? "0%" : effectLabel(s);
  const href = `#signal/${encodeURIComponent(s.id)}/${from}`;
  return `<div class="sig${dim ? " dim" : ""}${s.status === "cancelled" ? " dashed" : ""}">
    <span class="tag ${cls}">${label}</span>
    <span class="body"><span class="title${s.status === "cancelled" ? " strike" : ""}">${esc(s.title)}</span><span class="small muted">${esc(s.sub || [s.tag, s.sourceName].filter(Boolean).join(" · "))}</span></span>
    <span class="strong" style="color:${s.status === "accepted" && eff.startsWith("+") ? "var(--primary)" : pending ? "var(--ink)" : "var(--muted)"}">${esc(eff)}</span>
    ${s.status === "cancelled" ? `<span class="small up">Removed automatically</span>`
      : s.status === "waiting" ? "" : `<a class="small" href="${href}" style="font-weight:600">${pending ? "Review" : "View"} →</a>`}
    ${pending && signalDates(s).length && canEdit() ? `<button class="btn" type="button" data-accept="${esc(s.id)}" style="height:36px">Accept</button>` : ""}
  </div>`;
}

// ---------- Signal detail ----------
function viewSignal(id, from) {
  const b = B(), s = sigs().find((x) => x.id === id);
  ui.back = from === "today" ? "today" : "plan";
  const backHref = ui.back === "today" ? "#today" : "#plan";
  if (!s) return `<a href="${backHref}">← Back</a><div class="card">That signal isn’t here any more.</div>`;
  const [label, cls] = STATUS[s.status] || STATUS.new;
  const days = signalDates(s).filter((d) => !(s.dates || []).includes(d) || (s.effects || {})[d] !== undefined);
  const numeric = days.filter((d) => (s.effects || {})[d] !== undefined || s.override?.effects?.[d] !== undefined);
  const single = numeric.length === 1 ? numeric[0] : null;
  const locked = days.length > 0 && days[0] <= today();
  const pending = isPending(s);
  const closure = (s.closes || []).length > 0;
  let impact = "";
  if (single) {
    const others = planFor(b, sigs().map((x) => (x.id === s.id ? { ...x, status: "dismissed" } : x)), single);
    const v = effectOn(s, single);
    const after = Math.round(others.typical * (1 + Math.min(others.adjustment + v, b.maxDailyLift ?? 0.4)));
    impact = pending ? `suggested <strong style="color:var(--ink)">${pct(v)}</strong> (${fmt(others.planned)} → ${fmt(after)} customers)`
      : s.status === "accepted" ? `<strong style="color:var(--ink)">${pct(v)}</strong> in the plan (${fmt(others.planned)} → ${fmt(after)} customers)`
      : `${pct(v)} · not in the plan`;
  }
  const edits = ui.cats[s.id] || {};
  const catVal = (c) => (edits[c] !== undefined ? (Number(edits[c]) || 0) / 100 : categoryEffect(s, c));
  const mix = (fn) => b.categories.reduce((t, c) => t + c.mix * fn(c.id), 0);
  const formula = s.terms ? (s.terms.reduce((t, x) => t + x.v, 0) * (s.factors || []).reduce((t, f) => t * f.v, 1)) : null;
  const edited = Object.keys(edits).length > 0 || !!s.override?.categoryEffects;
  const actions = !canEdit() ? `<span class="tag ${cls}">${pending ? "Waiting for the owner" : s.status === "accepted" ? "In the plan" : "Not in the plan"}</span>`
    : locked ? `<span class="tag neutral">${days[0] === today() ? "Locked in · today’s plan is set" : "Locked in"}</span>`
    : pending ? `<button class="btn big" type="button" data-decide="dismissed">Dismiss</button><button class="btn primary big" type="button" data-decide="accepted">Accept</button>`
    : s.status === "accepted" ? `<span class="tag ok">In the plan</span><button class="btn big" type="button" data-decide="dismissed">Take it out</button>`
    : s.status === "dismissed" ? `<span class="tag off">Not in the plan</span><button class="btn big" type="button" data-decide="review">Review again</button>` : "";
  return `
  <a href="${backHref}" style="font-size:14px;text-decoration:none">← ${ui.back === "today" ? "Today" : "Plan"}</a>
  <div class="row between">
    <div class="stack" style="gap:8px"><div class="row" style="gap:8px"><span class="tag ${cls}">${label}</span>${s.tag ? `<span class="tag neutral" style="font-weight:500">${esc(s.tag)}</span>` : ""}</div>
      <h1 class="${s.status === "cancelled" ? "strike" : ""}">${esc(s.title)}</h1>
      <p class="muted" style="margin:0">${esc(s.dateLabel || (days[0] ? longDay(days[0]) : "Needs a date"))}${closure ? " · closed all day, no customers or shifts planned" : single ? " · " + impact : numeric.length > 1 ? ` · ${esc(effectLabel(s))} by day` : ""}</p></div>
    ${s.status === "cancelled" || s.status === "waiting" ? "" : `<div class="row" style="gap:8px">${actions}</div>`}
  </div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">
    <div class="card stat" style="padding:16px"><span class="tiny muted">When</span><strong>${esc(s.when || "—")}</strong></div>
    <div class="card stat" style="padding:16px"><span class="tiny muted">Who</span><strong>${esc(s.who || "—")}</strong></div>
    <div class="card stat" style="padding:16px"><span class="tiny muted">How sure</span><strong>${esc(s.sure || "—")}</strong></div>
  </div>
  ${s.why || s.snippet ? `<section class="card stack"><h3>Why</h3><p style="margin:0;font-size:14px;color:#3E434A">${esc(s.why || s.snippet)}</p>
    <div class="row small" style="gap:8px 20px">${safeUrl(s.sourceUrl) ? `<a href="${safeUrl(s.sourceUrl)}" target="_blank" rel="noopener noreferrer">${esc(s.sourceName || s.sourceUrl)}</a>` : ""}<span class="muted">${esc(s.found || "Found by Tavily")}</span></div></section>` : ""}
  ${formula !== null ? `<section class="card stack" style="gap:16px">
    <div class="row between"><div class="row" style="gap:10px"><h3>How ${pct(formula)} is worked out</h3><span class="tag neutral" style="font-weight:500">Local Pulse rules</span></div><span class="small muted">${esc(s.fx || "")}</span></div>
    <div class="formula">${s.terms.map((x, i) => `${i ? '<span class="op">+</span>' : ""}<div class="f"><span class="tiny muted">${esc(x.label)}</span><span class="v up">${pct(x.v)}</span><span class="small">${esc(x.note)}</span></div>`).join("")}
      ${(s.factors || []).map((f) => `<span class="op">×</span><div class="f"><span class="tiny muted">${esc(f.label)}</span><span class="v">${Number(f.v).toFixed(1)}</span><span class="small">${esc(f.note)}</span></div>`).join("")}
      <span class="op">=</span><div class="f res"><span class="tiny">Customers</span><span class="v">${pct(formula)}</span></div></div>
    <div class="grid small" style="gap:8px 24px;color:#3E434A;border-top:1px solid var(--border-soft);padding-top:14px">
      <div><strong>Confidence</strong><br>High 1.0 · Medium 0.6 · Low 0.3</div><div><strong>Distance</strong> (for events)<br>In the Market 1.0 · under 1 mi 0.5 · 1–2 mi 0.2</div>
      <div><strong>Fits our hours</strong><br>Share of the crowd that arrives while we’re open</div><div><strong>Same-day signals</strong><br>Add up, capped at +${Math.round((b.maxDailyLift ?? 0.4) * 100)}%</div></div>
    <span class="small muted">These are starting rules. As close-outs come in, Look back adjusts each weight to match what really happens here.</span></section>` : ""}
  ${numeric.length > 1 ? `<section class="card stack"><h3>By day</h3><div class="scroll"><table class="t" style="min-width:560px">
    <thead><tr><th>Day</th><th>Typical</th><th>This signal</th><th>Planned</th><th class="left">Note</th></tr></thead>
    <tbody>${numeric.map((d) => { const p = planFor(b, sigs(), d); return `<tr><th>${esc(longDay(d))}</th><td class="muted">${fmt(p.typical)}</td><td>${pct(effectOn(s, d))}</td><td class="strong">${p.closed ? "—" : fmt(p.planned)}</td><td class="left muted">${esc((s.notes || {})[d] || "")}</td></tr>`; }).join("")}</tbody></table></div></section>` : ""}
  ${s.categoryEffects ? `<section class="card stack"><div class="row between"><div class="stack" style="gap:2px"><h3>Effect by category</h3><span class="small muted">Change any number. Bake sheets follow your call once the signal is accepted.</span></div>
      ${edited && !locked && canEdit() ? `<button class="btn" type="button" data-act="resetcats">Back to suggested</button>` : ""}</div>
    <div class="scroll"><table class="t" style="min-width:560px"><thead><tr><th style="width:34%">Category</th><th>Suggested</th><th>Your call</th><th class="left">Commit by</th></tr></thead>
    <tbody>${b.categories.map((c) => { const start = single ? startDay(single, c.leadDays) : today();
      const commit = c.commit === "morning" ? `${WD[weekday(single || today())]} morning` : c.commit === "order" ? `Milk order ${shortDay(start)}` : shortDay(start);
      return `<tr><th>${esc(c.name)}</th><td class="muted">${pct(s.categoryEffects[c.id] || 0)}</td>
        <td><label class="sr" for="cat-${c.id}">Your call for ${esc(c.name)}</label><input id="cat-${c.id}" data-cat="${esc(c.id)}" type="number" step="1" value="${esc(edits[c.id] ?? Math.round(categoryEffect(s, c.id) * 100))}" style="width:84px;height:36px;text-align:right"${locked || !canEdit() ? " disabled" : ""}> %</td>
        <td class="left muted">${esc(commit)}</td></tr>`; }).join("")}</tbody>
    <tfoot><tr><th>Overall (by sales mix)</th><td>${pct(mix((c) => s.categoryEffects[c] || 0))}</td><td>${pct(mix(catVal))}</td><td></td></tr></tfoot></table></div>
    ${s.status === "accepted" && Object.keys(edits).length && !locked && canEdit() ? `<button class="btn primary" type="button" data-act="savecats" style="align-self:flex-end">Save my numbers</button>` : ""}</section>` : ""}
  ${!days.length && pending && canEdit() ? `<section class="card stack"><h3>Score it</h3><span class="small muted">Tavily found this but couldn’t place it. Pick the day it affects and how much.</span>
    <div class="row"><label class="stack" for="nd"><span class="small muted">Day</span><input id="nd" data-newdate type="date" min="${today()}" max="${lastDay()}" style="width:180px"></label>
    <label class="stack" for="ne"><span class="small muted">Customers %</span><input id="ne" data-neweff type="number" step="1" placeholder="e.g. 5" style="width:120px"></label></div></section>` : ""}`;
}

// ---------- Prep ----------
function viewPrep(dateArg) {
  const b = B(), all = planDays();
  const d = all.includes(dateArg) ? dateArg : today();
  const { plan: p, items, milk } = unitsFor(b, sigs(), d), h = hoursFor(b, d), t = today();
  const i = all.indexOf(d);
  const start = (c) => {
    const s = startDay(d, c.leadDays);
    if (c.commit === "morning") return [d === t ? "This morning" : "Morning of", s === t ? 0 : 1];
    if (c.commit === "order") return s < t ? [`Ordered ${shortDay(s)}`, -1] : s === t ? ["Order today", 0] : [`Order by ${shortDay(s)}`, 1];
    return s < t ? [`Started ${shortDay(s)}`, -1] : s === t ? ["Start today", 0] : [shortDay(s), 1];
  };
  const ahead = [...b.categories].sort((x, y) => y.leadDays - x.leadDays).map((c) => {
    const [txt, when] = start(c), v = categoryAdjustment(b, sigs(), d, c.id);
    const n = c.id === "drink" ? `${milk} gal milk` : fmt(items.filter((it) => it.category === c.id).reduce((s2, it) => s2 + it.units, 0));
    return `<tr><th>${esc(c.name)}</th><td class="strong">${esc(n)}</td><td class="${v > 0 ? "up" : "muted"}">${pct(v)}</td><td class="left" style="color:${when < 0 ? "var(--muted-2)" : "var(--ink)"};font-weight:${when === 0 ? 700 : 400}">${esc(txt)}</td></tr>`;
  }).join("");
  const batches = b.batches.map((x) => ({ name: x.name, at: x.fromOpen !== undefined ? h.open + x.fromOpen : h.close + x.fromClose, lines: [] }));
  items.forEach((it) => {
    const amts = it.split.map((s2) => Math.round(it.units * s2));
    const last = it.split.reduce((a, s2, k) => (s2 > 0 ? k : a), 0);
    amts[last] += it.units - amts.reduce((a, n) => a + n, 0);
    amts.forEach((n, k) => { if (n > 0) batches[k].lines.push([it.name, n]); });
  });
  const sub = p.closed ? "Market closed · nothing to bake"
    : [p.accepted.length ? p.accepted.map((s) => s.short || s.title).join(" + ") : `Typical ${WDL[weekday(d)]}`, `${fmt(p.planned)} customers planned`, `open ${hoursLabel(d)}`].join(" · ");
  return `
  <div class="row between">
    <div class="stack" style="gap:6px"><h1>Prep for ${esc(longDay(d))}${d === t ? " (today)" : ""}</h1><p class="muted" style="margin:0">${esc(sub)}</p></div>
    <div class="row" style="gap:8px">
      <button class="btn" type="button" data-day="${all[i - 1] || ""}"${i <= 0 ? " disabled" : ""} aria-label="Previous day">‹ Day</button>
      <label class="sr" for="daypick">Pick a day</label>
      <select id="daypick" data-act="daypick" style="height:40px;border:1px solid var(--border-input);border-radius:8px;font:inherit;padding:0 10px">${all.map((x) => `<option value="${x}"${x === d ? " selected" : ""}>${esc(longDay(x))}${x === t ? " · today" : ""}${planFor(b, sigs(), x).closed ? " · closed" : ""}</option>`).join("")}</select>
      <button class="btn" type="button" data-day="${all[i + 1] || ""}"${i >= all.length - 1 ? " disabled" : ""} aria-label="Next day">Day ›</button>
      ${d !== t ? `<button class="btn" type="button" data-day="${t}">Today</button>` : ""}
    </div>
  </div>
  ${!p.closed && p.waiting.length ? `<section class="card row between" style="background:var(--accent-tint);border-color:var(--accent-tint)"><div class="stack" style="gap:2px;flex:1 1 360px"><strong>${esc(p.waiting.map((s) => s.title).join(" and "))}</strong>
    <span class="small">${pct(p.pending)} is waiting for review. This sheet uses the plan without it.</span></div><a class="btn" href="#signal/${encodeURIComponent(p.waiting[0].id)}/plan">Review</a></section>` : ""}
  ${p.closed ? `<div class="card muted">The Market is closed this day. Nothing to bake, no shifts.</div>` : `
  <section class="card stack"><h3>Start ahead</h3><div class="scroll"><table class="t" style="min-width:560px">
    <thead><tr><th style="width:34%">Category</th><th>Units</th><th>vs. typical</th><th class="left">Start by</th></tr></thead><tbody>${ahead}</tbody></table></div></section>
  <section class="stack"><div class="row between"><h2>Bake sheet · ${esc(longDay(d))}</h2><span class="small muted">Stop baking <strong style="color:var(--ink)">${clock(h.close - (b.stopBakingBeforeClose ?? 150))}</strong> · close ${clock(h.close)}</span></div>
    <div class="grid">${batches.filter((x) => x.lines.length).map((x) => `<div class="card stack"><div class="row between"><h3>${esc(x.name)}</h3><span class="small muted">${clock(x.at)}</span></div>
      ${x.lines.map(([n, c]) => `<div class="row between" style="font-size:14px"><span>${esc(n)}</span><strong>${fmt(c)}</strong></div>`).join("")}</div>`).join("")}</div></section>`}`;
}

// ---------- Look back ----------
// "Found late": the close-in plan cut the 2-week miss at least in half, so the signal existed but showed up late.
const lateFind = (r) => Math.abs(r.m2) >= 0.05 && Math.abs(r.mc) <= Math.abs(r.m2) / 2;
function missAdvice(r) {
  const so = r.sellouts?.[0];
  const sold = so ? `, and ${so.item.toLowerCase()} sold out${so.time ? " by " + clock(toMin(so.time), true) : ""}, so real demand was higher still` : "";
  const head = `Actual ${fmt(r.actual)} vs. ${fmt(r.f2)} planned two weeks out (${pct1(r.m2)})${sold}.`;
  if (lateFind(r)) return `${head} The close-in plan got much closer, so the cause was found late. Watching the Market’s event calendar would catch more of these at 2 weeks.`;
  return `${head} Close-in missed too. Keep logging sell-outs and leftovers so the next plan lands closer.`;
}
function viewLookBack() {
  const b = B(), t = today(), days = S().days;
  const d0 = days[t] || {}, snap = d0.snapshots || {};
  const rows = Object.values(days).filter((d) => d.date <= t && typeof d.actual === "number" && d.snapshots?.twoWeek && d.snapshots?.closeIn)
    .sort((x, y) => (x.date < y.date ? -1 : 1)).slice(-7)
    .map((d) => ({ ...d, f2: d.snapshots.twoWeek.planned, fc: d.snapshots.closeIn.planned, m2: d.actual / d.snapshots.twoWeek.planned - 1, mc: d.actual / d.snapshots.closeIn.planned - 1 }));
  const avg = (k) => (rows.length ? rows.reduce((s, r) => s + Math.abs(r[k]), 0) / rows.length : 0);
  const worst = rows.reduce((m, r) => (!m || Math.abs(r.m2) > Math.abs(m.m2) ? r : m), null);
  const watching = (b.sourcesOn || {}).marketEvents === true;
  const step = (label, n, note, dashed) => `<div class="card stat" style="padding:16px${dashed ? ";border-style:dashed" : ""}"><span class="tiny muted">${esc(label)}</span><span class="n">${n}</span><span class="small muted">${note}</span></div>`;
  const sold = (r) => (r.sellouts || []).map((s) => `${s.item}${s.time ? " " + clock(toMin(s.time), true) : ""}`).join(", ");
  return `
  <div class="stack" style="gap:6px"><h1>Look back</h1><p class="muted" style="margin:0">How each day’s customer forecast changed, and what actually happened</p></div>
  <section class="stack"><h2>Today, ${esc(longDay(t))}</h2><div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:12px">
    ${step(`Typical ${WDL[weekday(t)]} customers`, fmt(typicalFor(b, t)), "Baseline")}
    ${step(`2-week plan${snap.twoWeek?.at ? " · " + snap.twoWeek.at : ""}`, snap.twoWeek ? fmt(snap.twoWeek.planned) : "—", esc(snap.twoWeek?.note || ""))}
    ${step(`Close-in${snap.closeIn?.at ? " · " + snap.closeIn.at : ""}`, snap.closeIn ? fmt(snap.closeIn.planned) : "—", esc(snap.closeIn?.note || ""))}
    ${typeof d0.actual === "number" ? step("Actual", fmt(d0.actual), `${pct1(d0.actual / (snap.closeIn?.planned || d0.actual) - 1)} vs. close-in`)
      : step("Actual", "—", `<a href="#today">Close out on Today</a>`, true)}
  </div></section>
  <section class="card stack"><div class="row between"><h3>Last ${rows.length} days</h3><span class="small muted">Customers (transactions) · miss = actual vs. forecast</span></div>
    <div class="scroll"><table class="t" style="min-width:860px"><thead><tr><th>Day</th><th class="left">Main signal</th><th>2-week</th><th>Close-in</th><th>Actual</th><th>Miss at 2 wks</th><th>Miss close-in</th><th class="left">Sold out</th></tr></thead>
    <tbody>${rows.map((r) => `<tr${r.date === t ? ' style="background:#F5FAFC"' : ""}><th>${esc(shortDay(r.date))}</th><td class="left muted">${esc(r.mainSignal || "—")}</td><td>${fmt(r.f2)}</td><td>${fmt(r.fc)}</td><td class="strong">${fmt(r.actual)}</td>
      <td class="${Math.abs(r.m2) >= 0.05 ? "strong" : ""}">${pct1(r.m2)}</td><td class="${Math.abs(r.mc) >= 0.05 ? "strong" : ""}">${pct1(r.mc)}</td><td class="left ${sold(r) ? "strong" : "muted"}">${esc(sold(r) || "—")}</td></tr>`).join("")}</tbody>
    <tfoot><tr><th>Average</th><td class="left muted" style="font-weight:400">size of miss</td><td></td><td></td><td></td><td>${(avg("m2") * 100).toFixed(1)}%</td><td class="up">${(avg("mc") * 100).toFixed(1)}%</td><td></td></tr></tfoot></table></div></section>
  ${worst ? `<section class="card row between"><div class="stack" style="flex:1 1 420px;gap:6px"><h3>Biggest miss: ${worst.date === t ? "today, " : ""}${esc(longDay(worst.date))}${worst.mainSignal && worst.mainSignal !== "—" ? ", " + esc(worst.mainSignal) : ""}</h3>
    <p style="margin:0;font-size:14px;color:#3E434A">${esc(missAdvice(worst))}</p></div>
    ${lateFind(worst) && (watching || canEdit()) ? (watching ? `<span class="tag ok">Watching the Market’s events</span>` : `<button class="btn primary big" type="button" data-act="watchevents"${ui.busy ? " disabled" : ""}>Watch pikeplacemarket.org events</button>`) : ""}</section>` : ""}`;
}

// ---------- Settings ----------
function viewSettings() {
  const b = B(), st = S();
  const bad = ui.hoursError;
  const ro = canEdit() ? "" : " disabled";
  const count = (src) => sigs().filter((s) => s.source === src).length;
  return `
  <div class="row between"><div class="stack" style="gap:6px"><h1>Settings</h1><p class="muted" style="margin:0">${st.mode === "demo" ? "Demo mode: changes last until you reload." : canEdit() ? "Changes apply right away to every screen." : "View only. The owner’s changes show up here live."}</p></div>
    <a class="btn primary big" href="#${esc(ui.back || "today")}">Done</a></div>
  <div class="grid" style="grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start">
    <section class="card stack" style="gap:14px"><h3>Business</h3>
      <label class="stack" for="bizname"><span class="small muted">Name</span><input id="bizname" type="text" maxlength="60" data-biz="name" value="${esc(b.name)}"${ro}></label>
      <div class="row"><label class="stack" for="opens"><span class="small muted">Opens</span><input id="opens" type="time" data-biz="opens" value="${esc(b.opens)}"${ro}></label>
        <label class="stack" for="closes"><span class="small muted">Closes</span><input id="closes" type="time" data-biz="closes" value="${esc(b.closes)}"${bad ? ' aria-invalid="true"' : ""}${ro}></label></div>
      ${bad ? `<p class="small" style="margin:0;font-weight:600">Closing time needs to be after opening time. Kept ${esc(clock(toMin(b.opens)))} – ${esc(clock(toMin(b.closes)))}.</p>` : ""}
      <span class="small muted">${esc(b.location)}${Object.values(b.specialHours || {}).map((x) => " · " + x.note).join("")}</span></section>
    <section class="card stack" style="gap:14px"><div class="stack" style="gap:2px"><h3>Typical customers by weekday</h3><span class="small muted">Your baseline before any signals. Sales history replaces this once your POS is connected.</span></div>
      <div class="row" style="gap:8px">${[1, 2, 3, 4, 5, 6, 0].map((i) => `<label class="stack" for="base${i}" style="gap:2px"><span class="small muted">${WD[i]}</span><input id="base${i}" type="number" min="0" max="5000" data-base="${i}" value="${esc(b.typicalByWeekday[i])}" style="width:76px"${ro}></label>`).join("")}</div></section>
  </div>
  <section class="card stack" style="gap:12px"><div class="stack" style="gap:2px"><h3>What Tavily watches</h3><span class="small muted">Checked daily at 6:00 AM, about ${esc(b.radiusMiles)} miles around you. Turn one off and its signals leave the plan.</span></div>
    ${(b.sources || []).map((s) => { const on = (b.sourcesOn || {})[s.id] !== false, n = count(s.id);
      return `<div class="row between" style="border-top:1px solid var(--border-soft);padding-top:12px"><div class="stack" style="gap:2px;flex:1 1 260px"><strong style="font-size:14px">${esc(s.name)}</strong><span class="small muted">${esc(s.site)} · ${n ? n + (n === 1 ? " signal" : " signals") : "No signals yet"}</span></div>
        <button class="chip" type="button" role="switch" aria-checked="${on}" data-source="${esc(s.id)}"${ro}>${on ? "On" : "Off"}</button></div>`; }).join("")}
    ${!canEdit() ? "" : `<div class="row" style="gap:8px;border-top:1px solid var(--border-soft);padding-top:12px"><button class="btn" type="button" data-act="refresh"${ui.busy ? " disabled" : ""}>Refresh signals now</button>
      <span class="small muted">New results arrive as “New” signals with no effect until you score and accept them.</span></div>`}</section>
  ${st.user?.viewer ? "" : `<section class="card row between"><div class="stack" style="gap:4px;flex:1 1 320px"><h3>Demo data</h3><span class="small muted">Reset puts every signal, plan snapshot, close-out and setting back to the Dec 12 demo state. Use it before each run-through.</span></div>
    <div class="row" style="gap:8px"><button class="btn" type="button" data-act="reset"${ui.busy ? " disabled" : ""}>Reset demo data</button>${st.mode === "firebase" ? `<button class="btn" type="button" data-act="signout">Sign out</button>` : ""}</div></section>`}`;
}

function viewSignIn() {
  return `<div class="center"><form class="card stack" data-form="signin" style="width:100%;max-width:400px;gap:14px;padding:32px" novalidate>
    <a href="#today" class="small" style="text-decoration:none">← Back to the live view</a>
    <h1 style="font-size:24px">Owner sign in</h1><p class="muted" style="margin:0">Sign in to plan with Scales &amp; Scones. Visitors don’t need an account.</p>
    <label class="stack" for="si-email" style="gap:4px"><span class="small muted">Email</span><input id="si-email" type="email" autocomplete="username" required></label>
    <label class="stack" for="si-pass" style="gap:4px"><span class="small muted">Password</span><input id="si-pass" type="password" autocomplete="current-password" required></label>
    ${ui.signInError ? `<p class="small" role="alert" style="margin:0;font-weight:600">${esc(ui.signInError)}</p>` : ""}
    <button class="btn primary big" type="submit"${ui.busy ? " disabled" : ""}>Sign in</button>
    <button class="btn" type="button" data-act="forgot" style="border:none;background:none;color:var(--primary);height:auto;padding:0;align-self:flex-start">Forgot password?</button>
    <div class="row" style="gap:10px;color:var(--muted)"><span style="flex:1;border-top:1px solid var(--border)"></span><span class="small">or</span><span style="flex:1;border-top:1px solid var(--border)"></span></div>
    <button class="btn big" type="button" data-act="signin">Sign in with Google</button></form></div>`;
}
const AUTH_ERRORS = {
  "auth/invalid-credential": "That email and password don’t match.", "auth/wrong-password": "That email and password don’t match.",
  "auth/user-not-found": "That email and password don’t match.", "auth/invalid-email": "Enter a valid email address.",
  "auth/too-many-requests": "Too many tries. Wait a minute, or reset your password.", "auth/missing-password": "Enter your password.",
  "auth/user-disabled": "This account is turned off in Firebase.",
};
const authMessage = (e) => AUTH_ERRORS[e?.code] || "Couldn’t sign in. Check your email and password.";
function viewNoData() {
  const st = S();
  if (st.error === "viewer-off") return `<div class="center"><div class="card stack" style="max-width:460px;gap:12px"><h2>Viewing isn’t switched on yet</h2>
    <p class="muted" style="margin:0">Turn on <strong>Anonymous</strong> sign-in in Firebase Authentication so visitors can watch, or sign in as the owner.</p>
    <a class="btn primary" href="#signin" style="align-self:flex-start">Owner sign in</a></div></div>`;
  if (st.user?.viewer) return `<div class="center"><div class="card stack" style="max-width:460px;gap:12px"><h2>Not set up yet</h2>
    <p class="muted" style="margin:0">The owner hasn’t loaded the demo data. Check back in a moment.</p>
    <a class="small" href="#signin">Owner sign in</a></div></div>`;
  return `<div class="center"><div class="card stack" style="max-width:460px;gap:12px"><h2>No business data yet</h2>
    <p class="muted" style="margin:0">Load the Scales &amp; Scones demo data to start. Only the email set as DEMO_OWNER_EMAIL can do this.</p>
    <div class="row" style="gap:8px"><button class="btn primary" type="button" data-act="load"${ui.busy ? " disabled" : ""}>Load demo data</button>${st.mode === "firebase" ? `<button class="btn" type="button" data-act="signout">Sign out</button>` : ""}</div></div></div>`;
}

function introPanel() {
  const chk = `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#FF9C85" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="flex:0 0 18px;margin-top:1px"><path d="M5 12l5 5L20 7"></path></svg>`;
  return `<div class="intro" role="dialog" aria-labelledby="introTitle"><div class="intro-in">
    <div class="row between"><div class="row" style="align-items:baseline;gap:6px 14px"><h2 id="introTitle" style="font-size:24px">What you actually do</h2><span class="muted">Two small habits. Tavily and the plan do the rest.</span></div>
      <button class="btn primary big" type="button" data-act="gotit">Got it</button></div>
    <div class="cards">
      <div class="c daily"><div class="row" style="gap:10px"><div class="sq" style="background:var(--primary)"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"></path></svg></div><strong><span class="label" style="color:var(--primary)">EVERY DAY</span>At close</strong></div>
        <div class="mock" style="border:2px solid var(--primary);justify-content:space-between"><span class="small muted">Customers today</span><span style="font-size:24px;font-weight:700">652<span style="color:var(--primary);font-weight:400">|</span></span></div>
        <p style="margin:0;font-size:14px">Type the <strong>customer count</strong> from your register and tap what sold out. About a minute. Look back learns from it.</p></div>
      <div class="c weekly"><div class="row" style="gap:10px"><div class="sq" style="background:var(--accent)"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="#14222B" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="16" rx="2"></rect><path d="M3 10h18M8 3v4M16 3v4"></path></svg></div><strong><span class="label">ONCE A WEEK</span>2 weeks out</strong></div>
        <div class="mock" style="border:2px solid var(--accent)"><span class="tag hot">New</span><span style="font-weight:600;flex:1">Christmas Eve rush</span><span class="up">Accept ✓</span></div>
        <p style="margin:0;font-size:14px">On <strong>Plan</strong>, accept or dismiss what Tavily found. Only accepted signals change the numbers. After that, only changes show.</p></div>
      <div class="c gains"><span class="label" style="color:var(--on-dark-accent)">WHAT YOU GET</span>
        <div class="gain">${chk}<span><strong>Bake the right amount</strong>: fewer sell-outs, less waste</span></div>
        <div class="gain">${chk}<span><strong>Staff the busy days</strong> before the schedule goes out</span></div>
        <div class="gain">${chk}<span><strong>No surprises</strong>: local events found for you</span></div></div>
    </div></div></div>`;
}

// ---------- routing and rendering ----------
function route() { const [name, a, b2] = (location.hash.slice(1) || "today").split("/"); return { name, arg: a ? decodeURIComponent(a) : null, from: b2 || null }; }

function render() {
  const st = S();
  const signingIn = location.hash.startsWith("#signin");
  document.body.classList.toggle("signed-out", signingIn);
  const pill = document.getElementById("modePill");
  pill.hidden = !(st.mode === "demo" || st.business?.demoToday);
  pill.textContent = st.mode === "demo" ? "Demo mode" : "Illustrative sales · real signals";
  if (signingIn) {
    if (st.user && !st.user.viewer && st.ready) { location.hash = "#today"; return; }
    app.innerHTML = viewSignIn(); overlay.innerHTML = ""; paintToast(); return;
  }
  if (!st.ready) { app.innerHTML = `<p class="muted">Loading…</p>`; return; }
  if (!st.user) { app.innerHTML = `<p class="muted">Loading…</p>`; return; }
  if (!st.business) { app.innerHTML = viewNoData(); overlay.innerHTML = ""; return; }
  document.getElementById("bizName").textContent = st.business.name?.trim() || "Your business";
  const r = route();
  if (r.name !== "settings" && r.name !== "signal") ui.back = r.name;
  const nav = { today: "today", plan: "plan", signal: r.from === "today" ? "today" : "plan", prep: "prep", lookback: "lookback" }[r.name];
  document.querySelectorAll("[data-nav]").forEach((a) => (a.getAttribute("data-nav") === nav ? a.setAttribute("aria-current", "page") : a.removeAttribute("aria-current")));
  const sb = document.getElementById("settingsBtn"); r.name === "settings" ? sb.setAttribute("aria-current", "page") : sb.removeAttribute("aria-current");
  const views = { today: viewToday, plan: viewPlan, signal: () => viewSignal(r.arg, r.from), prep: () => viewPrep(r.arg), lookback: viewLookBack, settings: viewSettings };
  const focusId = document.activeElement?.id;
  document.getElementById("editBiz").hidden = !!st.user?.viewer;
  const banner = isViewer() ? `<div class="live" role="status"><span class="dot" aria-hidden="true"></span><span><strong>You’re watching live.</strong> Changes appear here as they’re made.</span><a href="#signin" class="small">Owner sign in</a></div>` : "";
  app.innerHTML = banner + (views[r.name] || viewToday)();
  if (focusId && /^(base\d|bizname|opens|closes|total|left|cat-\w+)$/.test(focusId)) { const el = document.getElementById(focusId); if (el) { el.focus(); try { const v = el.value; el.value = ""; el.value = v; } catch { /* number inputs */ } } }
  overlay.innerHTML = r.name === "today" && ui.showIntro ? introPanel() : "";
  paintToast();
}

async function guarded(fn) {
  if (ui.busy) return; ui.busy = true; render();
  try { await fn(); } catch (e) { toast(e.message || "Something went wrong"); console.error(e); }
  ui.busy = false; render();
}

function impactText(s) {
  const ds = signalDates(s).filter((d) => effectOn(s, d) !== 0);
  if (ds.length !== 1) return ds.length ? "The plan is updated." : "";
  return `${shortDay(ds[0])} is now ${fmt(planFor(B(), sigs(), ds[0]).planned)} customers.`;
}

async function decide(id, status, extra = {}) {
  const s = sigs().find((x) => x.id === id); if (!s) return;
  const before = { status: s.status, override: s.override ?? null };
  await data.updateSignal(id, { status, override: s.override ?? null, ...extra });
  delete ui.cats[id];
  const s2 = sigs().find((x) => x.id === id) || s;
  const text = status === "accepted" ? `Accepted “${s.title}”. ${impactText(s2)}` : status === "dismissed" ? `Dismissed “${s.title}”.` : `Moved “${s.title}” back to review.`;
  toast(text.trim(), "Undo", () => guarded(async () => { await data.updateSignal(id, before); toast(`Undone. “${s.title}” is back to ${STATUS[before.status]?.[0].toLowerCase() || before.status}.`); }));
}

const WRITE_ACTS = ["saveclose", "editclose", "resetcats", "savecats", "watchevents", "refresh", "reset"];
document.addEventListener("click", (e) => {
  const el = e.target.closest("button"); if (!el) return;
  const act = el.dataset.act;
  if (!canEdit() && S().business && !(act === "reset" && !S().user?.viewer) && (WRITE_ACTS.includes(act) || el.dataset.accept || el.dataset.decide || el.dataset.source || el.dataset.sold)) return;
  if (el.id === "editBiz") return (location.hash = "#settings");
  if (el.id === "settingsBtn") return (location.hash = "#settings");
  if (act === "toast") { const fn = ui.toast?.fn; ui.toast = null; paintToast(); return fn && fn(); }
  if (act === "toastx") { ui.toast = null; return paintToast(); }
  if (act === "intro") { ui.showIntro = !ui.showIntro; if (ui.showIntro) window.scrollTo(0, 0); return render(); }
  if (act === "gotit") { ui.showIntro = false; return render(); }
  if (act === "units") { ui.showUnits = !ui.showUnits; return render(); }
  if (el.dataset.week) { ui.week = Math.max(0, Math.min(2, ui.week + Number(el.dataset.week))); return render(); }
  if (el.dataset.day) return (location.hash = `#prep/${el.dataset.day}`);
  if (el.dataset.sold) { const n = el.dataset.sold; if (n in ui.close.sold) delete ui.close.sold[n]; else ui.close.sold[n] = ""; return render(); }
  if (act === "editclose") { ui.close.editing = true; return render(); }
  if (act === "saveclose") {
    const n = parseInt(ui.close.actual, 10);
    if (!(n > 0 && n < 10000)) { ui.close.error = true; render(); return document.getElementById("total")?.focus(); }
    const sellouts = Object.entries(ui.close.sold).map(([item, time]) => ({ item, time }));
    return guarded(async () => {
      await data.saveCloseOut(today(), { actual: n, sellouts, leftovers: ui.close.left.trim().slice(0, 200) });
      ui.close.editing = false; ui.close.error = false;
      toast("Close-out saved. Look back is updated.", "View", () => (location.hash = "#lookback"));
    });
  }
  if (el.dataset.accept) return guarded(() => decide(el.dataset.accept, "accepted"));
  if (el.dataset.decide) {
    const r = route(), s = sigs().find((x) => x.id === r.arg); if (!s) return;
    const extra = {}, edits = ui.cats[s.id] || {};
    const cats = Object.fromEntries(Object.entries(edits).map(([k, v]) => [k, (Number(v) || 0) / 100]));
    const effs = {};
    const nd = document.querySelector("[data-newdate]"), ne = document.querySelector("[data-neweff]");
    if (nd && el.dataset.decide === "accepted") {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(nd.value) || ne.value === "" || !Number.isFinite(Number(ne.value))) return toast("Add the day and a % before accepting.");
      effs[nd.value] = Number(ne.value) / 100;
    }
    if (Object.keys(cats).length || Object.keys(effs).length) extra.override = { ...(s.override || {}), ...(Object.keys(cats).length ? { categoryEffects: { ...(s.override?.categoryEffects || {}), ...cats } } : {}), ...(Object.keys(effs).length ? { effects: effs } : {}) };
    const status = el.dataset.decide;
    return guarded(async () => { await decide(s.id, status, extra); if (status !== "review") location.hash = ui.back === "today" ? "#today" : "#plan"; });
  }
  if (act === "resetcats") {
    const id = route().arg, s = sigs().find((x) => x.id === id); delete ui.cats[id];
    if (s?.override?.categoryEffects) { const o = { ...s.override }; delete o.categoryEffects; return guarded(() => data.updateSignal(id, { status: s.status, override: Object.keys(o).length ? o : null })); }
    return render();
  }
  if (act === "savecats") {
    const id = route().arg, s = sigs().find((x) => x.id === id), edits = ui.cats[id] || {};
    const cats = Object.fromEntries(Object.entries(edits).map(([k, v]) => [k, (Number(v) || 0) / 100]));
    return guarded(async () => { await data.updateSignal(id, { status: s.status, override: { ...(s.override || {}), categoryEffects: { ...(s.override?.categoryEffects || {}), ...cats } } }); delete ui.cats[id]; toast("Your numbers are saved. Bake sheets are updated."); });
  }
  if (el.dataset.source) {
    const id = el.dataset.source, on = (B().sourcesOn || {})[id] !== false;
    return guarded(() => data.updateBusiness({ sourcesOn: { ...(B().sourcesOn || {}), [id]: !on } }));
  }
  if (act === "watchevents") return guarded(async () => { await data.updateBusiness({ sourcesOn: { ...(B().sourcesOn || {}), marketEvents: true } }); toast("Now watching pikeplacemarket.org events. Tavily checks the calendar daily."); });
  if (act === "signin") return data.signIn().then(() => { location.hash = "#today"; }).catch((err) => { if (err?.code !== "auth/popup-closed-by-user") toast(err.message); });
  if (act === "forgot") {
    const email = document.getElementById("si-email")?.value.trim();
    if (!email) { ui.signInError = "Enter your email first, then tap Forgot password."; return render(); }
    return data.resetPassword(email).then(() => toast("If that email has an account, a reset link is on its way."))
      .catch(() => toast("If that email has an account, a reset link is on its way."));
  }
  if (act === "signout") return data.signOutUser().then(() => { location.hash = "#today"; toast("Signed out. You’re back on the live view."); });
  if (act === "refresh") return guarded(async () => { const r = await data.refreshSignals(); toast(`Tavily ran ${r.searches} searches · ${r.added} new signal${r.added === 1 ? "" : "s"}`); });
  if (act === "load") return guarded(async () => { await data.loadDemoData(false); toast("Demo data loaded."); });
  if (act === "reset") { if (!confirm("Reset all demo data to the Dec 12 state?")) return; return guarded(async () => { ui.cats = {}; ui.close.date = null; await data.loadDemoData(true); toast("Demo data reset."); }); }
});

document.addEventListener("submit", (e) => {
  if (e.target.dataset.form !== "signin") return;
  e.preventDefault();
  const email = document.getElementById("si-email").value.trim(), pass = document.getElementById("si-pass").value;
  if (!email || !pass) { ui.signInError = "Enter your email and password."; return render(); }
  ui.signInError = "";
  guarded(() => data.signInEmail(email, pass).then(() => { location.hash = "#today"; }).catch((err) => { ui.signInError = authMessage(err); }));
});

document.addEventListener("input", (e) => {
  const el = e.target;
  if (el.id === "total") { ui.close.actual = el.value; if (ui.close.error) { ui.close.error = false; } }
  if (el.id === "left") ui.close.left = el.value;
  if (el.dataset.cat) { const id = route().arg; ui.cats[id] = { ...(ui.cats[id] || {}), [el.dataset.cat]: el.value }; render(); }
});

document.addEventListener("change", (e) => {
  const el = e.target;
  if (!canEdit() && (el.dataset.biz || el.dataset.base !== undefined)) return;
  if (el.dataset.soldtime !== undefined && el.dataset.soldtime) { ui.close.sold[el.dataset.soldtime] = el.value; return; }
  if (el.dataset.act === "daypick") { location.hash = `#prep/${el.value}`; return; }
  if (el.dataset.biz) {
    const v = el.value.trim(); if (el.dataset.biz === "name" && !v) return;
    if (el.dataset.biz !== "name" && !/^\d{2}:\d{2}$/.test(v)) return;
    if (el.dataset.biz !== "name") {
      const o = el.dataset.biz === "opens" ? v : B().opens, c = el.dataset.biz === "closes" ? v : B().closes;
      ui.hoursError = !(toMin(c) > toMin(o));
      if (ui.hoursError) return render();
    }
    return guarded(() => data.updateBusiness({ [el.dataset.biz]: el.dataset.biz === "name" ? v.slice(0, 60) : v }));
  }
  if (el.dataset.base !== undefined) {
    const n = parseInt(el.value, 10); if (!(n >= 0 && n <= 5000)) return toast("Use a number from 0 to 5,000.");
    const arr = [...B().typicalByWeekday]; arr[Number(el.dataset.base)] = n;
    return guarded(() => data.updateBusiness({ typicalByWeekday: arr }));
  }
});

window.addEventListener("hashchange", () => { window.scrollTo(0, 0); render(); });
data.onChange(render);
data.start().catch((e) => { app.innerHTML = `<div class="card">Couldn’t start: ${esc(e.message)}</div>`; });
