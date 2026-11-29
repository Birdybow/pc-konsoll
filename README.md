# PC Konsoll

> **Utviklet i samarbeid av Bård og Gemini.**

En sikker, selvhostet mobil-PWA for Windows 11 som lar deg åpne ekte PowerShell-konsoller (**ConPTY**) direkte fra telefonen over **Tailscale Serve** – perfekt for å starte og styre interaktive terminalverktøy og AI-agenter (som `agy`, Claude Code, Codex m.fl.) i valgte prosjektmapper, med full støtte for å overta den *samme* pågående økten i et ekte Windows Terminal-vindu på PC-en.

## Funksjoner
- **Uavhengig mobil-PWA:** Eget ikon, `standalone`-modus, lokal `xterm.js` (ingen ekstern CDN) og offline-fallback.
- **Mappevelger med flere rotmapper:** Konfigurer egne rotmapper i `roots.json`, filtrer undermapper, og start en konsoll i valgt mappe med ett trykk.
- **Vedvarende ConPTY-økter:** Økten fortsetter å kjøre på PC-en selv om telefonen låser seg eller mister dekning – når du åpner appen igjen, tegnes skjermhistorikken automatisk opp.
- **Mobilvennlig bruk:** Hurtigtastlinje (`Esc`, `Tab`, piltaster, `Ctrl+C`, `Ctrl+D`, `Enter`), skriftstørrelse (`A-`/`A+`), og et eget tekstfelt nederst for enkel skriving og diktering av lengre prompter.
- **«Vis på PC» + Skrivebord-snarvei:** Trykk **PC** i mobilappen (eller dobbeltklikk snarveien på PC-en) for å åpne et ekte Windows Terminal-vindu koblet live til den *samme* økten. Trykk `Ctrl+]` (eller lukk vinduet) for å koble fra PC-en uten å avslutte økten på telefonen.

## Sikkerhetsmodell
Å eksponere et interaktivt skall krever stram sikkerhet. **PC Konsoll** bruker flere uavhengige lag:
1. **Kun localhost + Tailscale Serve:** Lytter kun på `127.0.0.1` (aldri eksponert på LAN eller internett) og skal kun nås over privat tailnet (`tailscale serve`, aldri Funnel).
2. **Tailscale-brukerkontroll:** Validerer `Tailscale-User-Login` (satt av lokal `tailscaled`) mot `REMOTE_KONSOLL_ALLOWED_LOGINS` på alle forespørsler.
3. **Engangs-paring + `HttpOnly`-cookie:** Enheter må pares med en 10-minutters engangskode generert lokalt på PC-en (`npm run pair`). Kun SHA-256-hashen av enhetstokenet lagres på disk (`%LOCALAPPDATA%\RemoteKonsoll\devices.json`), med rate-limit på paring (5 feil / 15 min) og mulighet til å tilbakekalle enheter når som helst.
4. **Origin- og sti-validering:** Streng `Origin`-sjekk på alle muterende HTTP-kall og WebSocket-oppgraderinger, CSP uten inline-skript, og streng validering mot sti-traversal (`..`) og symlinker utenfor godkjente rotmapper.
5. **Isolert lokal PC-attach:** Det lokale Windows Terminal-endepunktet aksepterer kun direkte loopback uten proxy-/Origin-headere, pluss en per-oppstart 32-bytes lokal nøkkel som kun din Windows-bruker har lesetilgang til.

## Krav
- Windows 11 (med innebygd ConPTY; PowerShell 7 / `pwsh.exe` anbefales, `powershell.exe` brukes som reserve)
- [Node.js](https://nodejs.org/) v20 eller nyere
- [Tailscale](https://tailscale.com/) på PC og telefon (med Tailscale Serve aktivert på tailnettet)
- *(Valgfritt)* Windows Terminal (`wt.exe`) for best visning ved lokal tilkobling på PC-en

## Kom i gang

1. **Klon og installer avhengigheter:**
   ```powershell
   git clone https://github.com/Birdybow/pc-konsoll.git
   cd pc-konsoll
   npm install
   ```

2. **Konfigurer miljø og rotmapper:**
   ```powershell
   Copy-Item .env.example .env
   Copy-Item roots.example.json roots.json
   ```
   Rediger `.env` med ditt eget Tailscale-vertsnavn og din Tailscale-innlogging (`REMOTE_KONSOLL_ORIGIN` og `REMOTE_KONSOLL_ALLOWED_LOGINS`), og rediger `roots.json` med mappene du vil kunne åpne konsoller i.

3. **Eksponer på egen port over Tailscale Serve (kun tailnet):**
   ```powershell
   tailscale serve --bg --https=8443 http://127.0.0.1:7779
   ```

4. **Start tjenesten (eller installer skjult autostart ved innlogging):**
   ```powershell
   # Manuelt:
   npm start

   # Eller som skjult bakgrunnsoppgave ved innlogging:
   .\scripts\install-autostart.ps1
   Start-ScheduledTask -TaskName 'RemoteKonsoll'
   ```

5. **Par telefonen:**
   ```powershell
   npm run pair
   ```
   Åpne lenken (eller skann QR-koden) i Chrome på telefonen, koble til enheten, og velg **«Installer app»** for eget ikon på hjemskjermen.

6. *(Valgfritt)* **Lag snarvei på Skrivebordet på PC-en:**
   ```powershell
   .\scripts\create-shortcut.ps1
   ```

## Nyttige kommandoer
```powershell
npm start          # Start tjenesten
npm run pair       # Lag ny 10-minutters engangskode + QR-kode for mobil
npm run attach     # Koble dette terminalvinduet til en pågående økt
npm run devices    # List parede enheter
npm run revoke     # Koble fra alle parede enheter
npm test           # Kjør automatiserte sikkerhets- og ConPTY-tester
```

## Kreditering og lisens
Utviklet i samarbeid av **Bård og Gemini**.  
Lisensiert under [MIT-lisensen](LICENSE).
