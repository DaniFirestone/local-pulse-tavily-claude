// GENERATED from web/plan.js by `npm run sync`. Do not edit here.
// Planning math shared by the web app and the Cloud Functions.
// functions/plan.js is generated from this file by `npm run sync` in functions/ (also on every deploy). Edit this one.
// Rule of thumb: only ACCEPTED signals change the plan. New and to-review signals are shown as "pending".

function addDays(iso, n) {
  const d = new Date(iso + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function weekday(iso) {
  return new Date(iso + "T12:00:00Z").getUTCDay(); // 0 = Sunday
}

function todayIn(timezone, override) {
  if (override) return override;
  return new Intl.DateTimeFormat("en-CA", { timeZone: timezone || "America/Los_Angeles" }).format(new Date());
}

function toMin(hm) {
  const p = String(hm || "").split(":").map(Number);
  return (p[0] || 0) * 60 + (p[1] || 0);
}

function isPending(signal) {
  return signal.status === "new" || signal.status === "review";
}

// A signal counts only while its Tavily source is switched on.
function sourceOn(business, signal) {
  return !signal.source || (business.sourcesOn || {})[signal.source] !== false;
}

function signalDates(signal) {
  return [...new Set([...(signal.dates || []), ...Object.keys(signal.effects || {}), ...Object.keys(signal.override?.effects || {}), ...(signal.closes || [])])].sort();
}

// The effect of one signal on one day (a fraction, 0.35 = +35%), after any owner override.
function effectOn(signal, date) {
  if (signal.override && typeof signal.override.effects?.[date] === "number") return signal.override.effects[date];
  return (signal.effects || {})[date] || 0;
}

function categoryEffect(signal, catId) {
  const own = signal.override?.categoryEffects?.[catId];
  if (typeof own === "number") return own;
  return (signal.categoryEffects || {})[catId] ?? 0;
}

function typicalFor(business, date) {
  const n = Number(business.typicalByWeekday?.[weekday(date)]);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function hoursFor(business, date) {
  let open = toMin(business.opens || "07:00"), close = toMin(business.closes || "18:00");
  if (!(close > open)) { open = 7 * 60; close = 18 * 60; }
  const special = (business.specialHours || {})[date];
  if (special?.closes) close = Math.min(close, toMin(special.closes));
  if (special?.opens) open = Math.max(open, toMin(special.opens));
  return { open, close };
}

function staffFor(business, planned) {
  let staff = 0;
  for (const rule of business.staffRules || []) if (planned >= rule.min) staff = rule.staff;
  return staff;
}

// One day's plan: typical × (1 + accepted signals, capped). Pending signals are summed separately.
function planFor(business, signals, date) {
  const typical = typicalFor(business, date);
  const cap = business.maxDailyLift ?? 0.4;
  let adjustment = 0, pending = 0, closed = (business.closedDates || []).includes(date);
  const accepted = [], waiting = [];
  for (const s of signals) {
    if (!sourceOn(business, s)) continue;
    if ((s.closes || []).includes(date) && s.status === "accepted") closed = true;
    if (!signalDates(s).includes(date) || (s.closes || []).includes(date)) continue;
    const v = effectOn(s, date);
    if (s.status === "accepted") { adjustment += v; if (v) accepted.push(s); }
    else if (isPending(s) && v) { pending += v; waiting.push(s); }
  }
  adjustment = Math.max(-cap, Math.min(cap, adjustment));
  accepted.sort((a, b) => effectOn(b, date) - effectOn(a, date));
  const planned = closed ? 0 : Math.round(typical * (1 + adjustment));
  return { date, typical, closed, adjustment, pending, accepted, waiting, planned, staff: closed ? 0 : staffFor(business, planned) };
}

// Adjustment for one product category: accepted signals' category effects, or their overall effect if they have none.
function categoryAdjustment(business, signals, date, catId) {
  let sum = 0;
  for (const s of signals) {
    if (!sourceOn(business, s) || s.status !== "accepted" || !signalDates(s).includes(date) || (s.closes || []).includes(date)) continue;
    const v = effectOn(s, date);
    if (!v && !s.categoryEffects) continue;
    sum += s.categoryEffects ? categoryEffect(s, catId) : v;
  }
  return sum;
}

function unitsFor(business, signals, date) {
  const plan = planFor(business, signals, date);
  const items = (business.items || []).map((item) => ({
    ...item,
    units: plan.closed ? 0 : Math.round(plan.typical * item.perCustomer * (1 + categoryAdjustment(business, signals, date, item.category))),
  }));
  const milk = plan.closed ? 0 : Math.round(plan.typical * (business.milkGallonsPerCustomer || 0) * (1 + categoryAdjustment(business, signals, date, "drink")));
  return { plan, items, milk };
}

module.exports = { addDays, weekday, todayIn, toMin, isPending, sourceOn, signalDates, effectOn, categoryEffect, typicalFor, hoursFor, staffFor, planFor, categoryAdjustment, unitsFor };
