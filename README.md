# Turni anestesisti – versione Cloudflare

App dei turni con sincronizzazione automatica in tempo reale tra tutti i dispositivi.
Nessuna password, nessuna chiave: chiunque apra l'indirizzo vede e modifica gli stessi dati.

## Pubblicazione (una volta sola, ~5 minuti)
Servono Node.js 18+ e un account Cloudflare gratuito.

    npm install
    npx wrangler login      # si apre il browser, accedi a Cloudflare
    npx wrangler deploy

Al termine compare l'indirizzo `https://turni-anestesisti.<tuo-nome>.workers.dev`.
Aprilo da PC o telefono: da Chrome/Edge/Safari puoi "Installa app" / "Aggiungi a Home".

Prova in locale: `npm run dev` poi http://localhost:8787

## Come funziona la sincronizzazione
- Ogni modifica è salvata subito sul dispositivo e inviata al server; gli altri dispositivi aperti la ricevono in tempo reale.
- Senza rete l'app funziona lo stesso: le modifiche restano in coda e partono appena torna la connessione (indicatore ● vicino allo stato: verde sincronizzato, arancione in invio, rosso offline).
- Se due persone modificano lo stesso mese nello stesso istante, vale l'ultimo salvataggio (per mese).
- I dati stanno in un Durable Object con storage SQLite (piano gratuito sufficiente). Al primo avvio vengono caricati novembre e dicembre 2026 da `seed.json`.

## Sicurezza
Senza password l'indirizzo è l'unica protezione: non diffonderlo oltre i colleghi. I dati sono solo turni e nomi.
Se in futuro vuoi limitare l'accesso senza password da gestire nell'app, Cloudflare Access (Zero Trust, gratuito fino a 50 utenti) consente di far entrare solo certi indirizzi email, senza modificare il codice.

## Struttura
- `src/index.js` – Worker + Durable Object (WebSocket)
- `public/index.html` – l’app (identica alla versione offline, con Esporta/Importa dati JSON compatibili); `public/sync.js` – sincronizzazione; `public/sw.js` – uso offline
- `wrangler.jsonc` – configurazione; `seed.json` – dati iniziali

## Esporta / Importa dati
I pulsanti "Esporta dati" e "Importa dati" funzionano come nella versione offline (file JSON `{version:1, months:{...}}`). Un file esportato dalla versione offline si può importare qui: i mesi vengono scritti sul server e compaiono subito su tutti i dispositivi.
