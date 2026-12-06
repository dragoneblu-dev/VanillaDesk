/* FIX SHORTCUT: Corretta scorciatoia ricerca sidebar da Ctrl+P a Ctrl+F.
 * DOC UPDATE: Aggiunti menu cronologia/gerarchia su pressione prolungata/tasto destro e pillole estese sidebar.
 */
Manual.registerSection(
    'sec-1',
    '1. Interfaccia, Minimappa, Drawer e Navigazione',
    `<p>L'applicazione è strutturata per farti concentrare sui contenuti, mantenendo l'ordine gerarchico sempre a portata di mano e fornendo strumenti di layout pensati per massimizzare la produttività.</p>
    <ul>
        <li><b>L'Albero delle Note (Sidebar):</b> Sulla sinistra troverai tutte le tue note. Puoi creare infiniti livelli di "sotto-note". Clicca sul simbolo <b>+</b> accanto a una nota per creare immediatamente una nota figlia. L'albero supporta il <b>Drag & Drop</b> strutturale: trascina e rilascia per riordinare le note. Passando il mouse su titoli molto lunghi e troncati, una pillola estesa in sovraimpressione mostra il nome completo senza dover allargare la barra. Premendo <kbd>Ctrl + F</kbd> da qualsiasi punto dell'app, la sidebar si apre automaticamente e focalizza la barra di ricerca.</li>

        <li><b>Navigazione Cronologica e Gerarchica:</b> Nella barra superiore sono presenti i pulsanti <b>Indietro</b> (<kbd>Alt + ←</kbd>), <b>Avanti</b> (<kbd>Alt + →</kbd>) per muoverti nello storico delle note visitate (ricordando anche il capitolo in lettura), e <b>Livello Superiore</b> per risalire rapidamente alla nota genitore o al database di origine di una Pagina Record. Tenendo premuto o cliccando con il <b>tasto destro</b> su queste tre frecce si apre il menu rapido per saltare direttamente a qualsiasi nota nella cronologia o nella gerarchia. Cliccando sul nome del Workspace o della Nota nell'intestazione, tornerai alla <b>Dashboard Home</b> (dove puoi organizzare Citazioni Live tramite Drag & Drop e consultare le statistiche globali del Workspace).</li>

        <li><b>Software Multilingua:</b> VanillaDesk supporta nativamente 4 lingue (Italiano, Inglese, Spagnolo e Tedesco). Puoi cambiare lingua dal menu principale (☰) sotto <i>"Personalizza ➔ Lingua / Language"</i>.</li>
        
        <li><b>Proprietà e Tag di Pagina (🏷️):</b> Nell'intestazione di ogni nota troverai l'icona Etichetta (con contatore dei campi valorizzati). Cliccandola si aprirà un pannello per assegnare Tag (es. "Importante", "Da rivedere") o altre proprietà a quell'intera Nota. Stai inserendo dati all'interno di un <i>Database di Sistema Invisibile</i> che potrai interrogare globalmente! Dal menu opzioni della nota (⋮) puoi inoltre scegliere di mostrare queste proprietà direttamente in cima alla pagina.
        <br><span style="color:var(--text-secondary); font-size: 0.85em;">💡 <b>Pro-Tip:</b> Non sei limitato ai soli Tag! Entrando nelle opzioni di questo database di sistema, puoi aggiungere nuove colonne (Es. "Data Scadenza Nota" o "Autore") che diventeranno compilabili per tutte le pagine del tuo Workspace. Inoltre, se la nota è collegata a una riga di un database (Pagina Record), all'inizio della nota compare anche il pulsante rapido per aprire e consultare direttamente il record nel suo database d'origine.</span></li>
        
        <li><b>Il Pannello Laterale (Drawer) e l'Ergonomia:</b> Quando apri le impostazioni di un database o le proprietà di una nota, l'app utilizza un cassetto scorrevole (Drawer) ridimensionabile trascinandone il bordo. Questo pannello è dotato di funzionalità avanzate per non farti perdere il focus:
            <ul style="margin-top:5px; margin-bottom:5px;">
                <li><b>Dock Destra/Sinistra:</b> Cliccando sull'icona delle frecce nell'intestazione del pannello, puoi sganciarlo e incollarlo sul lato destro o sinistro dello schermo, togliendolo da eventuali aree della tabella che ti serve leggere. L'app ricorderà la tua scelta.</li>
                <li><b>Modalità X-Ray / Ghost Mode (👁️):</b> Hai bisogno di copiare un testo o leggere una cella della tabella che si trova <b>esattamente</b> dietro al pannello che stai compilando? Clicca sull'icona dell'Occhio: il pannello svanirà temporaneamente diventando intangibile, lasciando galleggiare solo l'intestazione. Fai ciò che devi fare nell'editor sottostante, poi riclicca l'occhio per far riapparire il tuo modulo intatto!</li>
                <li><b>Storico Nidificato (←) e Salvataggio Rapido:</b> Se da dentro il pannello apri un sottomenu o un'altra vista (es. apri un record, e da lì apri la scheda di un record collegato), apparirà una freccia indietro. Cliccandola tornerai al pannello precedente senza perdere ciò che stavi digitando. Premendo <kbd>Ctrl + Invio</kbd> confermi e chiudi rapidamente il pannello.</li>
            </ul>
        </li>

        <li><b>Spostamento Inter-Nota dei Moduli (Drag & Drop):</b> Hai creato un Database o inserito un'Immagine, ma ti rendi conto che dovrebbe stare in un'altra pagina? Afferra il modulo dalla sua maniglia (⠿) e <b>trascinalo direttamente sopra il nome di un'altra nota nell'albero laterale</b>. Il modulo verrà "teletrasportato" in fondo a quella nota!</li>

        <li><b>Minimappa (VS Code Style):</b> Per le note molto lunghe, in alto a destra troverai l'icona della Minimappa. Attivandola, comparirà una barra laterale destra che mostra un'anteprima in miniatura del documento. Clicca o trascina il riquadro grigio per scorrere velocemente il testo.</li>
        
        <li><b>Temi Visivi e Interfaccia:</b> Dal menu principale (☰) sotto la voce "Personalizza", puoi adattare l'editor alle tue preferenze visive. Oltre ai font (Serif, Mono, EasyReading per dislessia), puoi scegliere tra 5 combinazioni cromatiche globali: <i>Bianco Puro, Carta Avorio (Light), Fresco Pastello, Blu Lavagna (Dark) e Notte Stellata (Notion-Dark)</i>. Tutti i colori delle tabelle e dei grafici si adatteranno magicamente per garantire sempre il massimo contrasto.</li>

        <li><b>Personalizzazione con Stili Utente (custom.css):</b> Nella cartella <code>css/</code> dell'applicazione è presente il file <code>custom.css</code> (configurabile anche visivamente aprendo <code>custom-theme-builder.html</code>). Questo file risiede sull'installazione locale del browser e non all'interno del Workspace condiviso: ti permette di ridefinire liberamente variabili CSS, font, colori di accento o stili delle tabelle per adattarli alla tua postazione di lavoro senza alterare i dati degli altri colleghi. Le modifiche inserite in questo file hanno la priorità su tutti gli altri stili e si attivano ricaricando la pagina (<kbd>F5</kbd> o <kbd>Ctrl+F5</kbd>).</li>

        <li><b>Modelli (Templates):</b> Scrivi spesso lo stesso tipo di documento (es. Verbali o Schede)? Crea la struttura una volta, apri il menu delle opzioni della nota (⋮) in alto a destra e scegli <b>"Salva come Template Locale"</b>. La prossima volta che creerai una nota vuota, ti verrà proposto di applicarlo con un solo click (incluse eventuali proprietà e tag di pagina).</li>
        
        <li><b>Impostazioni di Editazione:</b> Dal menu principale (☰), puoi attivare l'<b>Edit Continuo</b> (navigando da una nota all'altra, l'editor resterà in modalità scrittura; attivo di default alla creazione di un nuovo workspace) o disabilitare l'andata a capo automatica (<b>No Word Wrap</b>).</li>
        
        <li><b>Sommario Dinamico (TOC):</b> Se all'interno di una nota scrivi dei titoli (H1, H2 o H3), questi appariranno automaticamente sotto il nome della nota nell'albero di sinistra. Cliccandoci, la pagina scorrerà in quel punto. Il TOC integra uno "Scroll Spy": mentre leggi, il titolo corrente nell'albero si illuminerà.</li>
    </ul>`
);