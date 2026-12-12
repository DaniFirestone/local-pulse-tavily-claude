# Local Pulse · Scales & Scones (Firebase)

The demo app on Firebase: Firestore stores the data, Firebase Auth handles Google sign-in, Hosting serves the web app, and a Cloud Function runs the Tavily searches every morning at 6:00 Seattle time.

Same screens as the design (Today, Plan, Signal detail, Prep, Look back) plus a working Settings screen behind the gear icon.

**Who does what:** Tavily finds local events; the numbers (lifts, units, staff, bake sheets, misses) come from the Local Pulse rules in `web/plan.js`, shown on each signal; the owner accepts or dismisses. No AI model scores anything yet.

**The one rule:** only **accepted** signals change the numbers. New and to-review signals show as “+35% to review” until the owner accepts them, with Undo after every decision.

---

## Try it first, no Firebase needed

From this folder:

```
python3 -m http.server 8000 -d web
```

Open http://localhost:8000. With no Firebase config the app runs in **Demo mode** on `web/demo-data.json`: everything works, nothing is saved, and a reload resets it. (Opening `index.html` by double-clicking won't work; it needs a local server.)

---

## Set it up on Firebase (about 15 minutes)

You need: a Google account, your Tavily API key (app.tavily.com), and Node.js 22 or newer.

### 1. In the Firebase console (console.firebase.google.com)

1. **Create a project**, e.g. `local-pulse-demo`. Google Analytics is optional.
2. **Upgrade to the Blaze plan** (bottom-left, "Upgrade"). Cloud Functions and Secret Manager need it. The demo stays inside the free allowance; set a budget alert (e.g. $5) while you're there.
3. **Build › Firestore Database › Create database**: choose **production mode** and location **us-west1 (Oregon)**.
4. **Build › Authentication › Get started**, then turn on **Anonymous** (so visitors can watch without an account) and **Google** and/or **Email/Password** sign-in for you. For email/password, add your user under **Users**, and under **Settings › User actions** turn off **Enable create (sign-up)** so only accounts you add can sign in.
5. **Project settings (gear) › Your apps › Web (`</>`)**: register an app called "Local Pulse". Copy the `firebaseConfig` it shows.

### 2. In this folder

6. Paste the config into `web/config.js`, replacing `null`:
   ```js
   export const firebaseConfig = { apiKey: "...", authDomain: "...", projectId: "...", ... };
   ```
7. Put your project id in `.firebaserc` (replace `YOUR-FIREBASE-PROJECT-ID`).
8. Install the tools and sign in:
   ```
   npm install -g firebase-tools
   firebase login
   cd functions && npm install && cd ..
   ```
9. Store the Tavily key as a secret (it never goes in the code or the browser):
   ```
   firebase functions:secrets:set TAVILY_API_KEY
   ```
   Paste the key when asked.
10. Deploy everything:
    ```
    firebase deploy
    ```
    The first deploy asks for **DEMO_OWNER_EMAIL**: enter the Google account you'll sign in with. It may also ask to turn on a few Google Cloud APIs: say yes. It takes a few minutes.

### 3. First run

11. Open `https://YOUR-PROJECT-ID.web.app`, click **Owner sign in**, sign in, and click **Load demo data**.

You're live. The Dec 12 demo data is loaded and you're the only member.

---

## Sharing it while you demo

Share the site link. Visitors are signed in anonymously and see everything **live and read-only**, with a “You’re watching live” banner: when you accept a signal or save a close-out on your laptop, their screens update within a second. Only you (signed in via **Owner sign in**) can change anything. The member list lives in `businesses/{id}/private/access`, which visitors can't read, and decisions are signed with a user id, not an email.

## Before each demo

Gear icon › **Reset demo data**. This puts every signal, plan snapshot and close-out back to the Dec 12 state, so a rehearsal doesn't leak into the real run.

**Live Tavily moment:** gear icon (Settings) › **Refresh signals now** runs all the watched searches live. New finds appear on the Plan page under "New from Tavily · needs a date and score". Open one, add the day and a %, and accept it to see the plan move.

---

## How it fits together

```
web/                    Firebase Hosting (static, no build step)
  index.html, styles.css
  app.js                the screens
  data.js               Firestore reads/writes (or demo mode)
  plan.js               the planning formula (shared with functions)
  config.js             your Firebase config
  demo-data.json        demo data for demo mode
functions/              Cloud Functions (Node 22, region us-west1)
  index.js              dailyPulse (6 AM), refreshSignals, loadDemoData
  plan.js               GENERATED copy of web/plan.js (npm run sync; also runs on deploy)
  demo-data.json        GENERATED copy of web/demo-data.json (same sync)
firestore.rules         who can read and write what
firebase.json, .firebaserc
```

**Firestore layout**

```
businesses/{businessId}           setup, typical customers by weekday, items, categories, weights, memberEmails
  signals/{signalId}              one per event: effects by date, category effects, status, owner override
  days/{YYYY-MM-DD}               frozen plan snapshots (twoWeek, closeIn) + close-out (actual, sellouts, leftovers)
  sources/{id}                    raw Tavily results, for traceability
```

**The daily job (dailyPulse, 6:00 AM Seattle):** for each business it runs the watched searches in Tavily, saves new results as "New" signals, then freezes the plan for the day 14 days out (`snapshots.twoWeek`) and 2 days out (`snapshots.closeIn`). Snapshots are never overwritten, so Look back can compare "what we said" with "what happened".

**Settings:** business name, opening and closing times, typical customers by weekday, and five Tavily source switches. Changes save to Firestore and every screen recalculates right away. A source that's switched off drops its signals from the plan and isn't searched by the daily job.

**Security (firestore.rules):** only emails in `memberEmails` can read a business. The browser can write just three things: close-outs, signal decisions and the Settings fields, each checked for shape (decisions and close-outs are signed with the user's email). Everything else (plans, snapshots, Tavily results, the member list, special hours) is written only by the Cloud Functions.

---

## Good to know

- **The demo date.** The business has `demoToday: "2026-12-12"` so the screens match the demo. Delete that field in Firestore to run on the real date.
- **New Tavily finds arrive unscored.** The function saves the result, a type guess and the source; the owner adds the day and the % before it moves the plan. Having Claude read each find and suggest the day, crowd and lift is a natural next step.
- **Tavily credits.** The daily job runs 6 searches at `advanced` depth. Check what that costs on your Tavily plan, or switch `search_depth` to `basic` in `functions/index.js`.
- **Edit** opens Settings; **+ New** (a second business) is still a placeholder.
- **Locked signals.** Signals for today or earlier can't be changed in the app. The database rules don't enforce this, because they can't reliably compare a signal's dates with the business's local date.
- **Special hours** (Christmas Eve closes at 3 PM) live in `specialHours` on the business document; edit them in the Firestore console.
- **Changing the formula or the demo data:** edit `web/plan.js` or `web/demo-data.json`; the copies in `functions/` are regenerated on every deploy.
- **Adding staff:** add their Google email to `memberEmails` on the business document in the Firestore console.
