# Hem — Energipanel (Tibber + NIBE S735-4)

En egen, snabb hemmaskärm / energipanel byggd för surfplatta på väggen eller webbläsare i hemmanätverket.

## Funktioner
- **Realtidseffekt via Tibber Pulse** (en enda gemensam WebSocket-koppling på servern som strömmar live till alla skärmar via SSE) med live-sparkline och **3-fasbelastning (L1/L2/L3)** mot din huvudsäkring.
- **Elpris idag & imorgon** med växling mellan **kvartspris (15 min)** och **timpris**, färgkodade prisnivåer och överlagd faktisk timförbrukning (`kWh`).
- **Billigaste starttid** — räknar automatiskt ut billigaste sammanhängande `1h / 2h / 3h / 4h`-fönster för tvätt, disk och laddning.
- **NIBE S735-4 & kopplade enheter** — hämtar automatiskt din NIBE S735-4 och övriga enheter via **Tibber Data API (OAuth2 + PKCE)**, samt valfri direkt **lokal Modbus TCP** mot NIBE (meny `7.5.9`) för kompressor-Hz, varmvatten, framledning och **elpatron-varning**.
- **Effekttariff-vakt** — visar månadens topp 3 timmar (`kW`) och snitt mot valbar målgräns samt 7-dagars förbrukning.
- **Mörkt & ljust väggläge** + helskärmsknapp (Kiosk).

---

## Kom igång på din hemmadator (`192.168.1.29`)

### 1. Klona repot och skapa `.env.local`
```bash
git clone https://github.com/t0mteee/home.git
cd home
cp .env.example .env.local
```

Öppna `.env.local` och klistra in dina nycklar:
- `TIBBER_ACCESS_TOKEN` — Personal Access Token från [developer.tibber.com/settings/access-token](https://developer.tibber.com/settings/access-token)
- `TIBBER_CLIENT_ID` & `TIBBER_CLIENT_SECRET` — från [data-api.tibber.com/clients/manage](https://data-api.tibber.com/clients/manage)
- `TIBBER_REDIRECT_URI` — sätt till `http://192.168.1.29:3050/api/auth/tibber/callback` (och lägg till den som Redirect URI i Tibbers Client Management; vill du använda en annan port ändrar du bara `PORT` i `.env.local`).

### 2. Starta med Node.js (snabbast)
```bash
npm install
npm run build
npm start
```
Öppna sedan `http://192.168.1.29:3050` (eller `http://localhost:3050`) och klicka på **Koppla Tibber Data API** i NIBE-kortet en gång så sparas refresh-token säkert i `.data/tibber-oauth.json`.

### Alternativ: Kör med Docker (startar automatiskt vid omstart)
```bash
docker compose up -d --build
```
*(Använder port `3050` som standard, eller valfri port via `PORT=8080 docker compose up -d`.)*

---

## Valfritt: Direkt lokal Modbus TCP mot NIBE S735-4
För ännu djupare realtidsdata direkt från pumpen (kompressorfrekvens, varmvattentopp BT7, framledning/retur och **elpatron i kW**):
1. På din NIBE S735-4: gå till **Meny 7.5.9 → Modbus TCP/IP** och sätt till **På**.
2. Läs av pumpens IP-adress under **Meny 3.1.13** (och reservera gärna fast IP i routern).
3. Lägg till `NIBE_MODBUS_HOST=192.168.1.xxx` i `.env.local` och starta om appen.
