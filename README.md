# Hem — Energipanel (Tibber + NIBE S735-4 + Growatt + Elbil)

En egen, snabb hemmaskärm / energipanel byggd för surfplatta på väggen eller webbläsare i hemmanätverket.

## Funktioner
- **Realtidseffekt via Tibber Pulse** (en enda gemensam WebSocket-koppling på servern som strömmar live till alla skärmar via SSE) med live-sparkline och **3-fasbelastning (L1/L2/L3)** mot din huvudsäkring.
- **D2 — Animerat realtids-energiflöde** (`Solceller → Hemmet / NIBE S735-4 / Elbil ↔ Elnät`) med beräknad självförsörjningsgrad.
- **D1 — Dagens smarta energistrategi** — kombinerar Tibbers 15-minuters spotpriser, solprognos för Fjärås (Open-Meteo), NIBE S735-4 gradminuter och elbilens batterinivå till konkreta råd.
- **Elpris idag & imorgon** med växling mellan **kvartspris (15 min)** och **timpris**, färgkodade prisnivåer och överlagd faktisk timförbrukning (`kWh`).
- **NIBE S735-4 (Modbus TCP + D4 myUplink API v2)** — visar innetemp, trådlös luftfuktighet (`% RF`), utetemp, varmvatten, framledning/retur (`ΔT`), kompressor (`Hz`), gradminuter och **elpatron-översikt** (marginal till startgräns, inställningar samt loggad historik över när elpatronen gått in för värme respektive varmvatten).
- **D3 — NIBE S735-4 Säker Autopilot** (avstängd som standard) — kompressor-säker varmvattenboost (`Varmvattenläge Lyx`, reg `56` utan att tvinga elpatron), valbar topp-sparning (`-1` kurva vid mycket dyrt elpris) och hårda säkerhetsspärrar på min innetemp & gradminuter.
- **Solceller & väderprognos** — Growatt MOD 4000TL3-XH + förväntad solproduktion idag & imorgon via gratis Open-Meteo (förinställt på Katjavägen 3, Fjärås) samt valfri lokal **ShineWiFi / Grott**-koppling.
- **Elbil, laddbox & Tibber Grid Rewards** — XPENG G6 + Zaptec Go via Tibber Data API samt valfritt stöd för inofficiella Tibber App-API:t för live Grid Rewards-status & intjänat.
- **7-dagars & månadsöversikt** + mörkt & ljust väggläge med helskärmsknapp (Kiosk).

---

## Kom igång / uppdatera på din hemmadator (`192.168.1.29`)

### Uppdatera befintlig installation
```bash
cd ~/home
git pull
npm install
npm run build
npm start
```
*(Eller med Docker: `cd ~/home && git pull && docker compose up -d --build`)*

### Miljövariabler i `.env.local`
Kopiera `.env.example` till `.env.local` och fyll i de nycklar du vill använda:
- **Tibber GraphQL**: `TIBBER_ACCESS_TOKEN` från [developer.tibber.com/settings/access-token](https://developer.tibber.com/settings/access-token)
- **Tibber Data API (OAuth2)**: `TIBBER_CLIENT_ID`, `TIBBER_CLIENT_SECRET`, `TIBBER_REDIRECT_URI=http://192.168.1.29:3050/api/auth/tibber/callback`
- **Tibber Grid Rewards (valfritt, inofficiellt App-API)**: `TIBBER_APP_EMAIL`, `TIBBER_APP_PASSWORD`
- **NIBE lokal Modbus TCP**: `NIBE_MODBUS_HOST=192.168.1.xxx` (Meny `7.5.9` → Modbus TCP/IP = På; slå AV "Endast läsbar Modbus" för styrning/autopilot)
- **myUplink API v2 (OAuth2, för trådlös luftfuktighet & elpatron-inställningar)**: skapa gratis app på [dev.myuplink.com](https://dev.myuplink.com) med Callback URL `http://192.168.1.29:3050/api/auth/myuplink/callback`, fyll i `MYUPLINK_CLIENT_ID` & `MYUPLINK_CLIENT_SECRET` och klicka **Koppla myUplink** i panelen.
- **Solprognos**: förinställt på `57.4591, 12.1751` (`Fjärås`, `4.0 kWp`). Valfritt `GROTT_URL` om du kör lokal Grott mot din Growatt ShineWiFi-dongel.
