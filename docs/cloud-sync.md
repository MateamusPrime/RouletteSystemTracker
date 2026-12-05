# Cloud sync: the same sessions on every device

Out of the box the tracker keeps everything in the browser you use it in. Cloud
sync is optional: connect a Supabase project and sign in with your email, and
your sessions, custom systems and table profiles follow you between your phone
and your computer. Nothing changes until you do this; with no project set, the
app makes no network requests.

Supabase's free plan is plenty. A session of a few hundred spins is a few
kilobytes.

## One-time setup (about ten minutes)

1. **Create a project.** Sign in at supabase.com, create a project on the free
   plan, and wait for it to start.
2. **Create the table.** Open **SQL Editor**, paste in
   [`supabase/migrations/20261205000000_records.sql`](../supabase/migrations/20261205000000_records.sql)
   and run it. (With the Supabase CLI, `supabase db push` does the same.) It is
   safe to run twice.
3. **Turn on email codes.** Under **Authentication → Sign In / Providers**, make
   sure **Email** is enabled. Then under **Authentication → Emails → Templates**,
   edit **Magic Link** so the email shows the code, for example:

   ```html
   <h2>Your sign-in code</h2>
   <p>Enter this code in Roulette System Tracker: {{ .Token }}</p>
   ```

   The app signs in with that six-digit code, so the link is not needed. Do the
   same for **Confirm signup** if you want a brand-new address to get a code on
   its first sign-in too.
4. **Copy the connection details.** Under **Project Settings → API** (or
   **Connect**), copy the **Project URL** and the **publishable** key (older
   projects call it the **anon public** key). Both are safe to put in the app:
   the database only ever shows each signed-in person their own rows. Never use
   the `service_role` or secret key.

## Point the app at it

Either:

- **In the app:** open **Sign in to sync** in the top bar, paste the URL and
  key, and press **Connect**. This is saved in that browser, so it works with
  the double-click `RouletteTracker.html` too. Do it once per device.
- **In the hosted build:** set `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`
  as build variables (on Cloudflare: the Worker's **Settings → Build → Variables
  and secrets**, then redeploy; locally: a `.env.local` file). Every visitor
  then only needs to sign in.

Then sign in with your email, type the code from the email, and the app syncs
straight away.

## How it behaves

- It syncs a couple of seconds after each change, when you come back to the
  tab, when the network returns, and every minute while the tab is open.
- Offline, everything keeps working and is saved locally; it catches up when
  you are back online.
- If the same session was changed on two devices, the later change wins.
- Deleting a session or system on one device deletes it on the others.
- Signing out keeps everything on that device and just stops syncing.
- The first time a device signs in, what it already had is merged with what is
  in your account.

## Things to know

- Supabase's built-in email service only sends a few emails an hour and is
  meant for trying things out. If codes stop arriving, wait a while, or set up
  your own email provider under **Authentication → Emails → SMTP Settings**.
- Free projects pause after a week with no activity; un-pause from the
  Supabase dashboard if sync starts failing after a long break.
- Each person who signs in gets their own private space, so one project can
  serve friends too.

## How it is built

- `supabase/migrations/…_records.sql`: one `records` table keyed by
  `(user_id, kind, id)`, JSON data, tombstones for deletions, row-level
  security limiting each user to their rows, and a trigger that keeps the newer
  edit when an older one arrives late.
- `src/storage/cloud/`: the connection settings, a small fetch-based client for
  Supabase Auth and REST (no SDK, so the single-file build stays small), the
  sync engine, and the React hook that runs it.
- `src/components/CloudSyncDialog.tsx`: connect, sign in, status.
