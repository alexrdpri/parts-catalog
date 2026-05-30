# Deploying Parts Catalog to Render (free)

Result: the app is live at `https://<name>.onrender.com` with HTTPS, free, no credit card.

> **Note about the free tier:** the service sleeps after 15 minutes of inactivity. First request after sleep takes ~50 seconds. Subsequent requests are instant. 750 hours/month included (enough for one always-on service).

---

## 0. Before anything — rotate the password
The current password was pasted in chat and must be considered leaked. Generate a new password + hash **locally on your machine** (the plaintext password never leaves your computer):

```powershell
cd "C:\Users\User\OneDrive - RDP Rani Dabush Priority Ltd\AI\PartsCatalog\backend"
node -e "const b=require('bcryptjs'); const pw=require('readline-sync').question('New password: ',{hideEchoBack:true}); console.log('HASH:', b.hashSync(pw,12));"
```

(If `readline-sync` is missing, run `npm i readline-sync` once first — or just edit the `pw` literal in the one-liner.)

Save the resulting `$2a$12$…` string — you'll paste it into Render in step 4. Remember the plaintext password yourself.

Also generate a fresh session secret:
```powershell
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

---

## 1. Push the code to GitHub

```powershell
cd "C:\Users\User\OneDrive - RDP Rani Dabush Priority Ltd\AI\PartsCatalog"
git init
git add .
git status     # verify .env is NOT listed
git commit -m "Initial commit"
```

Create a new **private** repo at https://github.com/new (private — the catalog data is internal), then:

```powershell
git remote add origin https://github.com/<your-user>/parts-catalog.git
git branch -M main
git push -u origin main
```

---

## 2. Create the service on Render

1. Go to https://dashboard.render.com → sign in (GitHub or email).
2. **New +** → **Blueprint** → connect your GitHub → select the `parts-catalog` repo.
3. Render reads `render.yaml` and proposes the service. Click **Apply**.

---

## 3. Set the secret environment variables

In the Render dashboard → your service → **Environment** tab → add each:

| Variable | Value |
|---|---|
| `APP_USERNAME` | `alex` |
| `APP_PASSWORD_HASH` | the hash from step 0 |
| `SESSION_SECRET` | the random hex from step 0 |
| `PRIORITY_BASE_URL` | `https://prioritydemo.rdpri.com/odata/Priority/tabula.ini/motor` |
| `PRIORITY_USER` | (the Priority API token) |
| `PRIORITY_PASSWORD` | `PAT` |
| `ANTHROPIC_API_KEY` | (leave empty until you have one) |

`COOKIE_SECURE=true` and `ANTHROPIC_MODEL` are already set by `render.yaml`.

Save → Render redeploys automatically (~2 minutes).

---

## 4. Verify

- Open `https://<name>.onrender.com` → login screen appears.
- Sign in with `alex` + new password → catalog loads.
- Open a sub-assembly → stock balances appear (Priority is reachable from Render).
- Open "פרטים על הזמנות" → existing test orders refresh on click.

---

## 5. Keep the service always-on (free)

Render Free puts the service to sleep after 15 min of inactivity (first request after sleep takes ~50s). To avoid this, set up a free uptime monitor that pings the app every 5 min:

1. Sign up free at https://uptimerobot.com (no credit card).
2. **Add New Monitor** → type: **HTTP(s)**.
3. URL: `https://<name>.onrender.com/api/auth/config` (lightweight endpoint, doesn't require login).
4. Monitoring interval: **5 minutes**.
5. Save.

That's it — the app will receive a request every 5 min, never sleep, and be always reachable. Independent of your laptop / Wi-Fi / sleep mode.

---

## Pushing future updates

Just commit and push to `main`:
```powershell
git add .
git commit -m "what changed"
git push
```
Render auto-deploys on every push.

---

## Custom domain later (optional)
Free TLDs (.tk/.ml/.ga) are essentially defunct in 2026. If you want a real domain, the cheapest paid option is `.xyz` (~$1/year) or `.online` (~$1/year first year). Add it in Render under **Settings → Custom Domains** and point your DNS to the Render CNAME.

---

## Security recap (already done in code)
- `.env` git-ignored — secrets only live in Render's env panel.
- Password stored as bcrypt hash, never plaintext.
- Cookie HttpOnly + SameSite + Secure (HTTPS enforced by Render).
- 6 failed login attempts / 15 min triggers a lockout per IP.
- All `/api/*` (except `/api/auth/*`) gated by valid session.
