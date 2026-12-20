# HomeSpend

Home expenses for the household: record and categorise every expense, set monthly budgets, scan bills with the
phone camera, and compare what the same item costs at different shops. Dashboard look: white cards on a soft grey canvas, lime / yellow / orange striped charts, left sidebar.

- Web app: hosted on Vercel from this repository (`index.html`, plus `api/scan.js` for bill scanning).
- Android app: built by GitHub Actions on every push to `main` and published to Releases. `/download` links to it.
- iPhone: installed from Safari (Share > Add to Home Screen) as a full-screen app. No App Store or Mac needed.
- Data: the Tudo Supabase project, in separate `hs_` tables and a separate `hs-bills` storage bucket.

## Features

| Tab | What it does |
|---|---|
| Dashboard | Month spend with a 7-day / weekly / 6-month stacked chart, budget left, daily average, monthly budget bar, a saving tip, spending by category, budget health gauge, per-category budget tracker, household card with quick actions, recent expenses |
| Expenses | Every bill grouped by day, filter by category, search, CSV download, edit or delete |
| Scan bill | Photo, screenshot or PDF invoice. The items, pack sizes, amounts and categories are read and shown for checking before saving |
| Prices | Each item's price per kg, litre or piece at every shop where it was bought, cheapest first, with purchase history |

- Each item on a bill has its own category, so one supermarket bill can split across Groceries, Cleaning and Baby care.
- Default categories: Groceries, Vegetables & Fruits, Milk & Dairy, Baby care, Household & Cleaning, Utilities, Rent,
  Food delivery, Medical, Others. Add your own in Settings > Categories & budgets.
- Recurring expenses (daily milk, rent, newspaper, salaries): set once under **Recurring**, or choose **Repeat** when adding an
  expense. Entries are added for each due day up to today whenever someone opens the app. Skip a single day from that day's
  entry; pause one while away so those days are not added.
- Budget alerts: a banner on Overview, and a message when saving an expense pushes a category to 80% or over budget.
- Items are matched across bills by name and by the spellings seen on earlier bills. If one product ends up as two
  items, open it under Prices and use "Same as another item" to combine them.

## Repository layout

| Path | Purpose |
|---|---|
| `index.html` | The whole app (web and Android share this file) |
| `api/scan.js` | Vercel function that reads a bill with Gemini or Claude; the AI key stays on the server |
| `homespend.config.json` | Supabase project URL, anon key, and the site address |
| `supabase/schema.sql` | Tables, access rules, and the bill photo bucket |
| `vendor/supabase.js` | Bundled Supabase library |
| `scripts/` | Web build, Android bundle build, Android project preparation |
| `resources/` | Android icons and splash screens; `__` in a file name stands for a folder |
| `download.html` | Android download page, served at `/download` |

## How Tudo is kept safe

- Only new objects are created: tables and functions named `hs_...`, a storage bucket `hs-bills`, and storage
  policies named `hs: ...`. Nothing touches `tudo_state`, `tudo_log`, `tudo_history`, or Tudo's functions.
- HomeSpend runs on its own Vercel site and its own Android app id, so it has its own sign-in session and storage.
- The load is tiny: a household's expenses are a few thousand small rows a year. Bill photos are shrunk to about
  300 KB before upload. Scanning runs on Vercel, not on Supabase.
- Accounts are shared. The same email and password open both apps. For that reason HomeSpend has no "change
  password", "forgot password" or "delete account": those stay in Tudo, because Tudo uses your password to encrypt
  its data and has to handle them itself.

## One-time setup

1. **Database.** In the Tudo Supabase project: SQL Editor > New query > paste `supabase/schema.sql` > Run.
   Then do the same with `supabase/002_recurring.sql` (recurring expenses). Both files are safe to run again.
2. **Repository.** Push this folder to a new GitHub repository (for example `epbaskar26/homespend`).
3. **Web app.** In Vercel: Add New > Project > import the repository. `vercel.json` sets the build; nothing to change.
4. **Bill scanning key.** In Vercel > Project > Settings > Environment Variables, add one of:
   - `GEMINI_API_KEY` from Google AI Studio (aistudio.google.com > Get API key). Optional `GEMINI_MODEL`, default `gemini-flash-latest`.
   - `ANTHROPIC_API_KEY` from the Claude Console. Optional `ANTHROPIC_MODEL`, default `claude-haiku-5-5`.

   Then redeploy (Deployments > ... > Redeploy). Each scan is one AI request.
5. **Site address.** Put the Vercel address in `homespend.config.json` as `siteUrl` (for example
   `https://homespend.vercel.app`), commit and push. The Android app needs it to reach the scanning function.
6. **Supabase sign-in links.** Authentication > URL Configuration > Redirect URLs: add the HomeSpend Vercel address
   (needed only for sign-up confirmation links).
7. **Android signing.** Repository Settings > Secrets and variables > Actions: add `HS_KEYSTORE_BASE64`,
   `HS_KEYSTORE_PASSWORD`, `HS_KEY_ALIAS`, `HS_KEY_PASSWORD`. You can reuse Tudo's keystore values (alias `tudo`)
   or make a new key (see Tudo's README for the `keytool` command). Keep the keystore; without it the next APK
   cannot update the installed app.

### Bill scanning keys (fallbacks)

Scanning tries each reader you have a key for, in this order, moving on when one is busy:

| Variable | Where to get it | Reader |
|---|---|---|
| `GEMINI_API_KEY` | aistudio.google.com | Gemini Flash, retried once, then Gemini Flash-Lite |
| `GROQ_API_KEY` | console.groq.com | Llama 4 Scout (open-weight), photos only |
| `OPENROUTER_API_KEY` | openrouter.ai | Qwen2.5-VL 72B free (open-weight), photos only |
| `ANTHROPIC_API_KEY` | console.anthropic.com | Claude Haiku |

Optional model overrides: `GEMINI_MODEL`, `GEMINI_FALLBACK_MODEL`, `GROQ_MODEL`, `OPENROUTER_MODEL`, `ANTHROPIC_MODEL`.
Redeploy after adding or changing a key.

## Adding your wife (or anyone else) to the household

1. You sign in with your Tudo account, choose **Create household**.
2. Settings (gear) > Household shows an invite code.
3. She needs an account in the same Supabase project. Because the project has no email sender set up, a sign-up
   confirmation email will not reach her. Instead, in Supabase: Authentication > Users > Add user > Create new user,
   enter her email and a password, tick **Auto Confirm User**.
4. She signs in to HomeSpend, chooses **Join household**, enters the code. You both now see and edit the same data.

Her account can also open Tudo, where it starts empty and separate from yours.

## iPhone

The web app installs on an iPhone like an app: open the HomeSpend site in Safari, tap Share, then Add to Home
Screen. It gets its own icon, opens full screen, uses the camera for bill scans, and updates whenever the site is
deployed. On an iPhone the app also shows an "Install" banner on Overview and in Settings with these steps.

A native App Store / TestFlight build is possible later (Capacitor iOS), but it needs a paid Apple Developer
Program membership and a Mac or a macOS build server for signing. A free Apple ID build expires after 7 days.

## Building the Android app locally

Requirements: Node.js 22+, JDK 21, Android SDK 36.

```bash
npm ci        # first time: npm install (creates package-lock.json, which the GitHub build needs; commit it)
npm run android:init     # first time: generates android/
npm run android:apk      # debug APK: android/app/build/outputs/apk/debug/app-debug.apk
```

## Notes and limits

- Two-step sign-in: if it is on for the account in Tudo, HomeSpend asks for the authenticator code too, and the
  database refuses the data until it is entered.
- Long bills: very long receipts read better in two photos, saved as two expenses.
- Prices compare per kg, litre or piece when the pack size is known. Without a pack size, the price per pack is used.
- Budget alerts show in the app. There are no phone notifications yet.
- Amazon, Swiggy and Zepto orders: screenshot the order summary or download the invoice PDF and scan it.
