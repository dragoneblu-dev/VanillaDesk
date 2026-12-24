# VanillaDesk - Local-First Knowledge & Workspace Manager

<p align="center">
  <a href="https://youtu.be/O8-uhmgFaos" target="_blank">
    <img src="https://img.shields.io/badge/Video_Demonstrativo-red?style=for-the-badge&logo=youtube&logoColor=white" alt="Video YouTube" />
  </a>
  <a href="https://dragoneblu-dev.github.io/VanillaDesk/" target="_blank">
    <img src="https://img.shields.io/badge/Provalo_Subito-success?style=for-the-badge&logo=google-chrome&logoColor=white" alt="Prova l'App" />
  </a>
  <a href="https://github.com/dragoneblu-dev/VanillaDesk/archive/refs/heads/main.zip">
    <img src="https://img.shields.io/badge/Download_(ZIP)-blue?style=for-the-badge&logo=github&logoColor=white" alt="Scarica Repository" />
  </a>
</p>

Lingue: [English](README.md) | [Italiano](README.it.md)

![Vanilla JS](https://img.shields.io/badge/Vanilla_JS-1572B6?style=for-the-badge&logo=javascript&logoColor=white)
![HTML5](https://img.shields.io/badge/HTML5-1572B6?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css3&logoColor=white)
![License](https://img.shields.io/badge/License-GPLv3-blue.svg?style=for-the-badge)
![Local First](https://img.shields.io/badge/Architecture-Local_First-success?style=for-the-badge)
![AI Assisted](https://img.shields.io/badge/AI_Assisted_Development-8A2BE2?style=for-the-badge&logo=openai&logoColor=white)

![VanillaDesk Banner](vanillaDesk.png)

VanillaDesk non è un semplice blocco note. È un ambiente di lavoro ibrido che unisce un **elaboratore di testi WYSIWYG avanzato** a un potente **motore di database relazionale (RDBMS) in-memory**, viste a grafo interattive e automazioni programmabili.

Tutto gira alla velocità della luce, direttamente nel tuo browser. Nessun server, nessun cloud, nessun abbonamento, nessuno step di build, nessuna dipendenza (Zero NPM, No React/Vue/Angular). Solo puro, solido e performante **Vanilla JavaScript**.

![Diario e Timeline](vanillaDesk2.png)
![Code & Kamban](vanillaDesk3.png)

## Perché ho creato VanillaDesk?
Lavorando come professionista IT nel settore **AMS (Application Management Services)**, mi trovavo costantemente a gestire task ripetitivi, query di log, frammenti di codice e documentazioni frammentate. Avevo bisogno di uno strumento veloce come un blocco note, ma potente come un database relazionale, che potessi far girare sulle macchine aziendali senza dover installare server o dipendere da Cloud esterni bloccati dai firewall aziendali. Così è nato VanillaDesk.

## Caratteristiche Principali

* **100% Privacy & Doppia Archiviazione Local-First:** I dati non lasciano mai il tuo computer. Puoi scegliere tra:
  * **Cartella su Disco Locale (*File System Access API*):** Salva i dati in file JSON frammentati (`notes/`, `databases/`, `assets/`) direttamente sul tuo PC con scritture atomiche e risoluzione dei conflitti a 3 vie.
  * **Memoria del Browser (*IndexedDB*):** Gestione multi-workspace direttamente nel browser con promemoria di backup JSON offline—ideale per iniziare subito, per postazioni aziendali con restrizioni IT o su browser non-Chromium.
* **Database Relazionali Nativi (RDBMS):** Trasforma le tabelle in **Bacheche Kanban**, **Calendari** (Giorno/Sett. Lavorativa/Settimana/Mese/Anno), **Diagrammi di Gantt (Timeline)** con dipendenze collegabili col mouse, o **Alberi Gerarchici WBS**. Supporta Relazioni, Backlink, Rollup, Formattazione Condizionale (su riga e singola cella) e **Tabelle Pivot / Grafici** con serie temporali continue.
* **Graph View & Workflow Studio:**
  * **Mappa delle Connessioni (Graph View):** Esplora l'intero Workspace (vista Globale o Locale a 3 livelli) con fisica interattiva, colorazione per tag/cartelle e navigazione diretta.
  * **Workflow & Node Graph Studio:** Un canvas nodale 2D dedicato ai database auto-relazionati con routing ortogonale R12 ad evitamento ostacoli, cluster dinamici, minimappa radar ed esportazione SVG.
* **Motore di Automazione & Macro:** Crea Trigger su eventi o orari programmati (Cron) e Azioni massive (`UPDATE`, `INSERT`, `INSERT_SELECT`, `mailto:`). Fai scattare aggiornamenti a catena, allarmi sonori o modifica centinaia di record con un click tramite pulsanti personalizzabili.
* **Formule JS in Sandbox:** Scrivi puro codice JavaScript all'interno delle celle (`riga`, `righe`, `tabella`) per calcoli complessi, lookup cross-database, manipolazioni di date e opacità dinamica, con Generatore di Prompt AI integrato e risoluzione topologica delle dipendenze.
* **Editor WYSIWYG Ricco & Strumenti Media Integrati:**
  * **Testo & Layout:** Multi-cursore (`Ctrl+D`), layout a colonne con drag & drop laterale, snippet copiabili e **Snippet Riservati/Password**, **Diari / Log Operativi**, **Blocchi di Codice** con auto-rilevamento del linguaggio, e **Segnalibri** con appunti e timer in background.
  * **Editor Immagini Integrato (Canvas):** Ritaglia, disegna riquadri/frecce, aggiungi testo spostabile, evidenzia, oscura dati sensibili (Blur) e comprimi in WebP direttamente dentro l'app.
  * **Transclusion (Citazioni Vive):** Cita dinamicamente una nota, un capitolo, un blocco codice o una tabella. Se modifichi l'originale, tutte le citazioni nel Workspace si aggiornano in tempo reale.
* **Ricerca Globale, Proprietà di Pagina & Interoperabilità:**
  * Ricerca full-text multi-termine e per `#tag` su note, database, appunti inline, codice e diari con anteprima interattiva in sidebar.
  * **Import & Export:** Importazione ed esportazione completa di **Vault Obsidian** (cartelle, `[[Wikilinks]]`, Frontmatter YAML, allegati), Markdown, HTML autonomo, CSV + Schema JSON, e **Modpack** autoinstallanti per condividere moduli completi (nota + database + macro).
* **Crittografia Militare & Crash Recovery:** Proteggi l'intero Workspace (sia su disco che in IndexedDB) con crittografia nativa WebCrypto **AES-GCM a 256 bit**, affiancata da backup silente in IndexedDB e cronologia Undo/Redo multi-nota.
* **Personalizzabile & Multilingua:** Interfaccia nativa in **Italiano, Inglese, Spagnolo e Tedesco**, 5 temi colore integrati, supporto CSS personalizzato (`custom-theme-builder.html`) e minimappa di lettura.

## Architettura & Tech Stack
L'obiettivo ingegneristico di VanillaDesk è la longevità assoluta e l'assenza di debito tecnico derivato da framework terzi.
* **Core:** HTML5, CSS3, ES6+ Vanilla JavaScript. Caret Engine, DOM Sanitizer e architettura modulare a Widget.
* **Storage:** File System Access API (Persistenza frammentata su disco + 3-Way Merge) + IndexedDB (Multi-Workspace, Asset Blob Store, RAM Cache & Crash Recovery).
* **Librerie esterne:** Unica libreria esterna inclusa localmente è `Chart.js` (con `chartjs-plugin-datalabels` nella cartella `lib/`) per le Dashboard Analitiche (Tabelle Pivot).

## Sviluppo AI-Assisted (Pair-Programming)
Per la stesura di questo progetto ho adottato un approccio di sviluppo moderno basato sull'Intelligenza Artificiale. L'architettura software, le regole di business, il design del database in-memory e la UX sono frutto della mia visione e della mia esperienza in ambito AMS. I modelli LLM sono stati utilizzati come "Co-Pilot" per accelerare la stesura del codice boilerplate, ottimizzare gli algoritmi di sorting/filtering e rifinire l'interfaccia utente in CSS Vanilla, operando sempre sotto rigide direttive architetturali preimpostate.

## Come usarla (Zero Installazione)
L'applicazione è una vera Single Page Application (SPA) serverless.
1. Clona o scarica il codice sorgente da questo repository.
2. Fai doppio click su `index.html` per aprirlo nel tuo browser.
3. Scegli **"Cartella su Disco Locale"** (per salvare i file direttamente sul tuo PC) oppure **"Memoria del Browser"** (per iniziare subito senza scegliere cartelle).

ℹ️ **Compatibilità Browser:**
* **Memoria del Browser (IndexedDB):** Funziona su tutti i browser moderni (**Chrome, Edge, Brave, Opera, Firefox, Safari**).
* **Cartella su Disco Locale (*File System Access API*):** Richiede un browser basato su Chromium (**Google Chrome, Microsoft Edge, Opera**) per leggere e scrivere fisicamente i file sul tuo hard disk.

## Lavoriamo Insieme / Consulenza
Ho pubblicato questo progetto open-source per condividere uno strumento utile con altri colleghi del settore IT e per dimostrare le mie competenze architetturali e di sviluppo.

Se la tua azienda ha bisogno di un consulente, di uno sviluppatore o di un esperto per ottimizzare processi aziendali (AMS, Automazioni, Sviluppo Web), sentiti libero di contattarmi.

📧 **Email:** [dragoneblu@gmail.com](mailto:dragoneblu@gmail.com)

## Licenza
Questo progetto è rilasciato sotto licenza **GNU General Public License v3.0 (GPLv3)**. Sei libero di usarlo, studiarlo, modificarlo e distribuirlo, nel rispetto delle condizioni della GPLv3. Vedi il file [LICENSE.txt](LICENSE.txt) per i dettagli.