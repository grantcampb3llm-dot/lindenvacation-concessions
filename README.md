# Concession Forecast

Concession demand and inventory forecasting dashboard. It links Square POS sales to home games by time, then forecasts how much of each item to prep and buy for the next game, with a confidence score.

## What it does

- **Prep sheet:** units to prep, cases to buy, cost, revenue and confidence for each item at an upcoming game. Pick a past game to see the forecast next to actual sales.
- **Games:** the schedule, game-time weather (Open-Meteo) and linked sales.
- **Import:** a schedule CSV and Square item-sales CSVs. A sale counts toward a game when it falls between 60 minutes before the start and 60 minutes after the end.
- **Items:** case size, cost, price, stock on hand, and the item names Square uses.
- **Settings:** multipliers for sport, level and special-event tags, plus the sales window, safety buffers, indoor sports and the weather location.
- **AI review:** Claude checks the forecast and suggests changes for specific items. You choose whether to apply them.

The app is locked behind an access code.

## Deploy on Railway

1. In Railway, create a **New Project** and choose **Deploy from GitHub repo**. Pick this repository.
2. Open the service, go to **Variables**, and add:
   - `ACCESS_CODE`: the code to unlock the site. The default is `1924`.
   - `ANTHROPIC_API_KEY`: optional. Turns on AI review.
3. Right-click the service and choose **Attach Volume**, with mount path `/data`. Then add the variable `DATA_DIR=/data`. Without a volume, your data is erased on every redeploy.
4. Go to **Settings → Networking → Custom Domain** and add `lindenvacation.com`. Railway shows a CNAME target and a TXT verification record. Add both at your domain registrar.
   - A root domain needs a registrar that supports CNAME flattening or ALIAS records, such as Cloudflare, Namecheap (ALIAS) or Porkbun (ALIAS). If yours doesn't, move the DNS to Cloudflare (free) or use `www.lindenvacation.com`.
5. Wait for the domain to show as active in Railway, then open https://lindenvacation.com and enter the code.

The first start loads the 19 items and the 30 confirmed home games from Oct to Dec 2026 out of `seed/`.

## Run locally

```bash
npm install
```

```bash
npm start
```

Then open http://localhost:3000. The code is 1924.

## Environment variables

| Name | Default | Purpose |
|---|---|---|
| `PORT` | 3000 | Set by Railway |
| `ACCESS_CODE` | 1924 | Code to unlock the site |
| `DATA_DIR` | `./data` | Where `data.json` is stored. Point it at a Railway volume. |
| `ANTHROPIC_API_KEY` | none | Turns on AI review |
| `SESSION_SECRET` | random, kept in `DATA_DIR` | Signs login cookies |
