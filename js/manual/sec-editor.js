/* DOC UPDATE: Aggiunti Editor Immagini (ritaglio, annotazioni, blur), Storico Undo/Redo multi-nota (5 note), Word-Snap, sottolineature colorate e separatore rapido ---. */
Manual.registerSection(
    'sec-2',
    '2. Editor Testuale, Cursori Multipli e Media',
    `<p>Il cuore dell'applicazione è un elaboratore testi pulito (WYSIWYG) con funzioni professionali di sanificazione e markup pensate per gli sviluppatori.</p>
    <ul>
        <li><b>Formattazione Rapida e Word-Snap:</b> Oltre ai tasti della toolbar, puoi usare la tastiera. Se il cursore si trova su una parola senza averla selezionata manualmente, i comandi di stile (Grassetto, Colori, Maiuscolo/Minuscolo) si applicano automaticamente all'intera parola (<i>Word-Snap</i>):
            <ul style="margin-top:5px; margin-bottom:10px;">
                <li><kbd>Ctrl + B</kbd> : Grassetto (Bold)</li>
                <li><kbd>Ctrl + I</kbd> : Corsivo (Italic)</li>
                <li><kbd>Ctrl + U</kbd> : Sottolineato (Underline)</li>
                <li><kbd>Ctrl + K</kbd> : Alterna Maiuscolo / Minuscolo (Toggle Case) sul testo selezionato.</li>
                <li><kbd>Ctrl + Shift + H</kbd> : Applica o rimuove l'ultimo Evidenziatore usato (sfondo pieno o sottolineatura colorata).</li>
                <li><kbd>Ctrl + Alt + H</kbd> : Applica o rimuove l'ultimo Colore Testo usato.</li>
                <li><kbd>Ctrl + Alt + 1</kbd> (o <kbd>Ctrl + Shift + 1</kbd>) : Trasforma il blocco in Titolo Principale (H1).</li>
                <li><kbd>Ctrl + Alt + 2</kbd> (o <kbd>Ctrl + Shift + 2</kbd>) : Trasforma il blocco in Titolo Secondario (H2).</li>
                <li><kbd>Ctrl + Alt + 3</kbd> (o <kbd>Ctrl + Shift + 3</kbd>) : Trasforma il blocco in Titolo Terziario (H3).</li>
                <li><kbd>Ctrl + Alt + 0</kbd> : Riconverte il titolo in Paragrafo normale (&lt;p&gt;).</li>
                <li><kbd>Ctrl + Z</kbd> / <kbd>Ctrl + Y</kbd> (o <kbd>Ctrl + Shift + Z</kbd>) : Annulla o Ripeti l'ultima modifica.</li>
            </ul>
        </li>
        <li><b>Storico Multi-Nota (Undo / Redo):</b> L'editor conserva automaticamente in memoria la cronologia delle modifiche (fino a 50 passaggi) per le ultime <b>5 note modificate</b>. Anche se passi a un'altra pagina e poi torni indietro, potrai continuare a usare <kbd>Ctrl + Z</kbd> su testi, liste, tabelle semplici, immagini, colonne e codice (i Database mantengono invece il loro stato aggiornato per proteggere l'integrità tra viste collegate).</li>
        <li><b>Pulsante Elenchi Interattivo e Linea di Divisione:</b> L'icona degli elenchi nella toolbar è dinamica: mostra l'icona dell'elenco attualmente attivo sotto il cursore e permette con un click di attivarlo o disattivarlo per tornare a testo normale. Negli elenchi numerati puoi impostare il numero di partenza, continuare la numerazione da un elenco precedente o unire due elenchi separati. Digitando <code>---</code> a inizio riga (o dal menu Inserisci) crei una linea di divisione orizzontale.</li>
        <li><b>Click e Doppio Click nel Margine Sinistro:</b> Cliccando nello spazio di padding sinistro dell'editor, il cursore si posiziona automaticamente all'inizio della riga corrispondente; facendo doppio click nello stesso margine viene selezionato istantaneamente l'intero paragrafo.</li>
        <li><b>Tastiera Avanzata (Smart Home e Liste):</b> L'editor supporta lo "Smart Home": premendo <kbd>Home</kbd> (Inizio) all'interno di un blocco di codice, il cursore si sposterà intelligentemente tra il primo carattere non vuoto e l'inizio effettivo della riga. Inoltre, puoi usare <kbd>Tab</kbd> e <kbd>Shift + Tab</kbd> per aumentare o ridurre l'indentazione (i rientri) di qualsiasi elenco puntato, numerato o Checklist.</li>
        <li><b>Incolla Perfetto da Word, Google Docs ed Excel:</b> Quando incolli testi da Word o Google Docs, il sistema interpreta e converte correttamente gli elenchi numerati e puntati (MsoList) in liste HTML native pulite, rimuovendo gli stili parassiti e gli a capo doppi. Se incolli una selezione di celle da Excel o Fogli Google, l'editor la converte automaticamente in una Tabella Semplice nativa.</li>
        <li><b>Controllo Ortografico e Sorgente HTML:</b> Dal menu opzioni nota (⋮) puoi attivare o disattivare il controllo ortografico specifico per la singola nota, oppure aprire la schermata a tutto schermo "Modifica Sorgente HTML..." per visualizzare, copiare o modificare direttamente il codice sorgente minificato della pagina e reidratarlo all'istante.</li>
        <li><b>Gestione Caratteri Invisibili (&ZeroWidthSpace;):</b> I caratteri invisibili di separazione attorno ai widget inline (come snippet e note) vengono gestiti e ripristinati automaticamente, eliminando gli orfani al salvataggio o quando si usa la gomma per non sporcare il testo.</li>
        <li><b>Testo a Colonne (||):</b> Dal menu "Blocchi" puoi dividere la pagina in più colonne. Cliccando sull'ingranaggio del modulo, puoi scegliere se usare un <i>"Flusso Continuo"</i> (il testo scivola automaticamente da una colonna all'altra in stile giornale) o <i>"Moduli Indipendenti"</i>. In quest'ultimo caso appariranno delle maniglie blu tra le colonne per ridimensionarne la larghezza in percentuale trascinandole con il mouse!</li>
        <li><b>Cursori Multipli (Ctrl+D):</b> Devi rinominare la stessa variabile o parola più volte in un testo? Seleziona la prima parola e premi <kbd>Ctrl + D</kbd>. L'editor selezionerà la successiva occorrenza identica. Quello che digiterai verrà scritto in contemporanea su tutte le selezioni attive!</li>
        <li><b>Segnalibri, Appunti e Timer (⏱️):</b> Usa la scorciatoia <kbd>Ctrl+Shift+B</kbd> o il menu Inserisci per piazzare un Segnalibro nel testo. Cliccando sull'icona del segnalibro, puoi aggiungere un <b>appunto/commento</b> oppure avviare un <b>Timer di 15 minuti</b> (sommabili). Anche se cambi nota, allo scadere del tempo il motore in background suonerà un allarme sonoro globale per avvisarti, permettendoti di posticipare (Snooze) o saltare direttamente al punto in cui avevi lasciato il segnalibro!</li>
        <li><b>Snippet Copiabili e Riservati (📋):</b> Dal menu Inserisci, puoi creare un piccolo blocco di testo grigio con un bottone affiancato (oppure uno <b>Snippet Riservato / Password</b> che maschera il testo a schermo). È l'ideale per conservare password, IP, codici cliente o comandi shell: con un solo click l'utente copierà l'esatto contenuto nella clipboard senza doverlo evidenziare a mano.</li>
        
        <li><b>Il Diario / Log Operativo:</b> Dal menu Blocchi puoi inserire un Diario. Questo strumento è perfetto per i meeting o il tracciamento attività:
            <ul style="margin-top:5px; margin-bottom:10px;">
                <li><b>Log Istantaneo:</b> Cliccando il +, viene registrata automaticamente l'ora. Scrivi l'appunto e premi Invio per creare la riga successiva in automatico.</li>
                <li><b>Completamento:</b> Cliccando sull'orario, l'appunto verrà sbarrato, sbiadito, e verrà registrato il Timestamp di fine lavoro (calcolando la durata in background).</li>
                <li><b>Priorità, Ordinamento e Filtri:</b> Spostando il mouse a sinistra dell'orario, apparirà un'icona a bandierina per impostare la Priorità (Alta = Rosso, Bassa = Blu). L'ingranaggio del Diario ti permette di ordinare le voci per <i>Data di Creazione</i> o <i>Data di Completamento</i>, attivare una barra di ricerca interna o nascondere automaticamente i log vecchi o completati.</li>
            </ul>
        </li>

        <li><b>Gestione Media (Immagini, Editor Integrato e Audio):</b> Puoi incollare o caricare immagini (fino a 50MB) o file Audio (.mp3, .wav). I file non rallentano l'editor perché vengono salvati in streaming sul disco fisso o in IndexedDB. 
            <ul>
                <li><i>Immagini ed Editor Integrato:</i> Clicca su un'immagine per attivare le maniglie di <b>ridimensionamento visivo</b> e la barra fluttuante: da qui puoi scegliere l'allineamento, aprirla a pieno schermo con zoom (Lightbox), copiarla negli appunti, aggiungere una <b>descrizione/didascalia</b> (ricercabile dalla sidebar) o aprire l'<b>Editor Immagini</b>. Nell'Editor Immagini puoi ritagliare, disegnare riquadri, frecce, testi spostabili, evidenziatori semi-trasparenti, oscurare aree sensibili (Blur) e comprimere l'immagine in formato WebP. Se un'immagine viene eliminata dal disco, l'editor mostra un segnaposto chiaro con il nome del file mancante.</li>
                <li><i>Audio:</i> Genera un player nativo da cui ascoltare tracce o memo vocali. Dal menu opzioni del player potrai scaricare il file originale in qualsiasi momento.</li>
            </ul>
        </li>
        <li><b>Checklist Interattive (☑):</b> Usa l'apposito pulsante (o digita <code>[] </code>) per creare una lista di cose da fare, spuntabile anche in modalità lettura. Se premi <kbd>Tab</kbd> o <kbd>Shift+Tab</kbd> puoi indentare le liste creando sotto-livelli infiniti.</li>
        <li><b>Spostamento Magico dei Blocchi (<kbd>Alt + Freccia ⬆ / ⬇</kbd>):</b> Non c'è bisogno di fare Taglia e Incolla per riordinare un testo! Posiziona il cursore su un paragrafo o lista, tieni premuto <b>Alt</b> e usa le frecce su e giù. Il blocco si sposterà fisicamente lungo la pagina.</li>
        <li><b>Appunti Inline (Footnotes - 💬):</b> Hai bisogno di aggiungere una nota al testo senza spezzare la lettura? Clicca sull'icona della "Nuvoletta". Verrà inserito un indicatore. Cliccandolo potrai scriverci dentro. L'app genererà automaticamente una sezione "Note a Piè di Pagina" a fine documento!</li>
        <li><b>La Gomma Magica (🧽):</b> Hai incollato del testo da Microsoft Word o da internet e ti ritrovi con font microscopici o colori sballati? Seleziona il testo corrotto e premi l'icona della Spugna (🧽). Il motore di <i>Deep Sanitization</i> annienterà chirurgicamente tutto l'HTML malevolo lasciando intatte solo le tabelle native e i link.</li>
        <li><b>Blocchi di Codice (&lt;/&gt;):</b> Digita <code>'''</code> o <code>\`\`\`</code> a inizio riga (o usa il menu Blocchi) per inserire un blocco di codice. Il sistema rileva automaticamente il linguaggio mentre scrivi o incolli, oppure puoi selezionarlo manualmente dall'ingranaggio (es. Javascript, PHP, SQL, Formula). Il tasto "Download" ti permette di scaricare lo snippet come file fisico (es. <code>script.js</code>) e, sui blocchi lunghi, compare una barra fluttuante per copiare o comprimere il blocco.</li>
    </ul>`
);