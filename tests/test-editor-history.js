/**
 * tests/test-editor-history.js
 * Suite Modulare di Collaudo Unitario e di Integrazione ad Altissima Copertura (100%).
 * Modulo testato: editor-history (Undo/Redo Engine, Snapshots, B64 State, Record Note Resurrection,
 * LRU Multi-Nota, Strip Autonomous Widgets, Orphaned Assets Recovery & Toolbar UI).
 * FIX TEST TOOLBAR: Aggiornato il test updateUndoRedoUI con #btnUndo e #btnRedo dopo FIX I18N TOOLBAR UNDO/REDO;
 * aggiunti test per clearAllHistory, invalidateNoteHistory, _stripAutonomousWidgetStates, switchNoteHistory LRU,
 * registerTypingStart, _resolveOrphanedAsset, pulizia gusci autonomi orfani, caret liste e TableManager.Selection.
 */

describe("Editor History: Undo/Redo Engine, Snapshots, B64 State & Record Note Resurrection (test-editor-history.js)", () => {

    test("History: saveSnapshot accumula snapshot nello stack undo e svuota redoStack", () => {
        let editorEl = document.getElementById('noteContent');
        if (!editorEl) {
            editorEl = document.createElement('div');
            editorEl.id = 'noteContent';
            document.body.appendChild(editorEl);
        }

        Editor.clearHistory();
        editorEl.innerHTML = '<p>Versione 1</p>';
        Editor.saveSnapshot();

        editorEl.innerHTML = '<p>Versione 2</p>';
        Editor.saveSnapshot();

        Assert.strictEqual(Editor.undoStack.length, 2);
        Assert.strictEqual(Editor.redoStack.length, 0);
    });

    test("History: deduplicazione ignora salvataggi consecutivi a contenuto identico a meno che forcePush sia true", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        editorEl.innerHTML = '<p>Testo Stabile</p>';
        Editor.saveSnapshot();
        Editor.saveSnapshot();
        Assert.strictEqual(Editor.undoStack.length, 1, "Snapshot duplicato consecutivo deve essere ignorato");

        Editor.saveSnapshot(true);
        Assert.strictEqual(Editor.undoStack.length, 2, "Con forcePush attivo deve registrare il nuovo snapshot");
    });

    test("History: undo e redo ripristinano fedelmente i contenuti HTML", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        editorEl.innerHTML = '<p>Stato A</p>';
        Editor.saveSnapshot();

        editorEl.innerHTML = '<p>Stato B</p>';
        Editor.saveSnapshot();

        editorEl.innerHTML = '<p>Stato C</p>';

        Editor.undo();
        Assert.isTrue(editorEl.innerHTML.includes('Stato B'), "Primo Undo deve tornare allo Stato B");

        Editor.undo();
        Assert.isTrue(editorEl.innerHTML.includes('Stato A'), "Secondo Undo deve tornare allo Stato A");

        Editor.redo();
        Assert.isTrue(editorEl.innerHTML.includes('Stato B'), "Redo deve avanzare allo Stato B");
    });

    test("History: clearHistory azzera undoStack, redoStack e flag isTyping preservando _historyCache, mentre clearAllHistory svuota tutto", () => {
        Editor.undoStack = ['<p>Old 1</p>', '<p>Old 2</p>'];
        Editor.redoStack = ['<p>Redo 1</p>'];
        Editor.isTyping = true;
        Editor._historyCache.set('other_note', { undoStack: ['<p>Cached</p>'], redoStack: [] });

        Editor.clearHistory(false);

        Assert.strictEqual(Editor.undoStack.length, 0);
        Assert.strictEqual(Editor.redoStack.length, 0);
        Assert.strictEqual(Editor.isTyping, false);
        Assert.isTrue(Editor._historyCache.has('other_note'), "clearHistory(false) deve preservare la cache LRU delle altre note");

        Editor.clearAllHistory();
        Assert.strictEqual(Editor._historyCache.size, 0, "clearAllHistory deve svuotare anche _historyCache");
    });

    test("History: limite massimo di capienza dello stack fissato a 50 elementi", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        for (let i = 1; i <= 60; i++) {
            editorEl.innerHTML = `<p>Test ${i}</p>`;
            Editor.saveSnapshot(true);
        }

        Assert.strictEqual(Editor.undoStack.length, 50, "Lo stack deve eliminare gli elementi più vecchi e non superare 50");
    });

    test("History: tokenizzazione e conservazione di immagini data-image-ref negli snapshot", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const fakeB64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
        editorEl.innerHTML = `<p>Nota con immagine</p><img src="${fakeB64}">`;

        Editor.saveSnapshot();

        const snapshot = Editor.undoStack[0];
        Assert.isFalse(snapshot.includes(fakeB64), "L'immagine deve essere svestita del payload base64 inline");
        Assert.isTrue(snapshot.includes('data-image-ref='), "L'immagine deve essere tokenizzata con data-image-ref");
    });

    test("History: tokenizzazione e conservazione di audio data-audio-ref negli snapshot", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const fakeAudioB64 = "data:audio/mp3;base64,SUQzBAAAAAAAI1RTU0UAAAAPAAADTGF2ZjU4Ljc2LjEwMAAAAAAAAAAAAAAA";
        editorEl.innerHTML = `<p>Nota audio</p><audio src="${fakeAudioB64}"></audio>`;

        Editor.saveSnapshot();

        const snapshot = Editor.undoStack[0];
        Assert.isFalse(snapshot.includes(fakeAudioB64), "L'audio deve essere tokenizzato senza base64 nel DOM");
        Assert.isTrue(snapshot.includes('data-audio-ref='), "Deve essere presente data-audio-ref");
    });

    test("History: serializzazione Base64 dello stato del database (data-b64-state) nello snapshot", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const dbId = 'adv_tbl_history_test';
        AppState.databases[dbId] = {
            id: dbId,
            title: 'DB Storico',
            columns: [{ id: 'c1', name: 'Campo', type: 'text' }],
            rows: [{ id: 'r1', cells: { c1: 'Dato Prezioso' } }]
        };

        editorEl.innerHTML = `<p>Intro</p><div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;

        Editor.saveSnapshot();

        const snapshot = Editor.undoStack[0];
        Assert.isTrue(snapshot.includes('data-b64-state='), "Lo snapshot deve serializzare lo stato del DB in data-b64-state");

        const match = snapshot.match(/data-b64-state="([^"]+)"/);
        Assert.isNotNull(match);
        const decoded = decodeURIComponent(escape(atob(match[1])));
        Assert.isTrue(decoded.includes('Dato Prezioso'));
    });

    test("History: re-idratazione automatica dello stato RAM dei widget al momento dell'Undo", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const dbId = 'adv_tbl_rehydrate';
        AppState.databases[dbId] = {
            id: dbId,
            title: 'Stato Originale',
            columns: [{ id: 'c1', type: 'text' }],
            rows: [{ id: 'r1', cells: { c1: 'A' } }]
        };

        editorEl.innerHTML = `<div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;
        Editor.saveSnapshot();

        AppState.databases[dbId].title = 'Stato Corrotto';
        AppState.databases[dbId].rows[0].cells.c1 = 'B';
        editorEl.innerHTML = `<p>Testo Sostituito</p>`;
        Editor.saveSnapshot();

        Editor.undo();

        Assert.strictEqual(AppState.databases[dbId].title, 'Stato Originale');
        Assert.strictEqual(AppState.databases[dbId].rows[0].cells.c1, 'A', "Lo stato del database in RAM deve essere re-idratato fedelmente");
    });

    test("History: preservazione e ripristino della posizione del cursore tramite history-undo-marker-temp", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        editorEl.innerHTML = '<p>Prima parte | seconda parte</p>';
        
        const p = editorEl.querySelector('p');
        const textNode = p.firstChild;
        const range = document.createRange();
        range.setStart(textNode, 12);
        range.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        Editor.saveSnapshot();

        const snapshot = Editor.undoStack[0];
        Assert.isTrue(snapshot.includes('history-undo-marker-temp'), "Lo snapshot deve contenere il marcatore di cronologia per il cursore");

        Editor.undo();
        Assert.isNull(editorEl.querySelector('#history-undo-marker-temp'), "Il marcatore temporaneo deve essere rimosso dal DOM post-ripristino");
    });

    test("History: marcatore data-undo-caret per i blocchi di codice preservato nello snapshot", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const codeId = 'adv_code_caret_test';
        AppState.databases[codeId] = { title: 'Code', language: 'js', content: 'const a = 10;' };

        editorEl.innerHTML = `<div id="${codeId}" class="code-wrapper adv-widget-shell" data-widget-type="code"><pre class="code-content">const a = 10;</pre></div>`;

        const pre = editorEl.querySelector('pre');
        const range = document.createRange();
        range.setStart(pre.firstChild, 6);
        range.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);

        Editor.saveSnapshot();

        const snapshot = Editor.undoStack[0];
        Assert.isTrue(snapshot.includes('data-undo-caret='), "Lo snapshot deve memorizzare l'offset numerico del cursore nel blocco codice");
    });

    test("History (Record Note Resurrection): l'Undo di una cancellazione di riga ripristina la nota associata dal cestino eliminando deletedAt", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const dbId = 'adv_tbl_rn_resurrect';
        const noteId = 'note_record_target_777';

        AppState.databases[dbId] = {
            id: dbId,
            title: 'Progetti',
            columns: [
                { id: 'c_title', name: 'Titolo', type: 'text' },
                { id: 'c_page', name: 'Pagina', type: 'record_note' }
            ],
            rows: [
                { id: 'row_1', cells: { c_title: 'Sito Web', c_page: noteId } }
            ]
        };

        AppState.notes = [
            {
                id: noteId,
                title: 'Dettagli Sito Web',
                content: '<p>Specifiche complete del cliente...</p>',
                isRecordNote: true,
                linkedTableId: dbId,
                linkedRowId: 'row_1'
            }
        ];

        editorEl.innerHTML = `<div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;
        Editor.saveSnapshot();

        const noteInRepo = Store.getNote(noteId);
        noteInRepo.deletedAt = Date.now();
        noteInRepo._isDirty = true;
        AppState.databases[dbId].rows = [];

        editorEl.innerHTML = `<div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"><p>Nessun dato</p></div>`;
        Editor.saveSnapshot();

        Assert.isTrue(Boolean(Store.getNote(noteId).deletedAt), "Prima dell'Undo la nota deve risultare nel cestino");

        Editor.undo();

        Assert.strictEqual(AppState.databases[dbId].rows.length, 1);
        Assert.strictEqual(AppState.databases[dbId].rows[0].cells.c_page, noteId);

        const resurrectedNote = Store.getNote(noteId);
        Assert.isNotNull(resurrectedNote);
        Assert.strictEqual(resurrectedNote.deletedAt, undefined, "deletedAt deve essere stato rimosso: la nota è resuscitata con l'Undo");
        Assert.isTrue(resurrectedNote.content.includes('Specifiche complete'), "Il contenuto originale della nota deve essere intatto");
    });

    test("History (Multi-Resurrection): Undo ripristina simultaneamente più note cancellate in blocco", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const dbId = 'db_multi_resurrect';
        const noteIds = ['n_res_1', 'n_res_2', 'n_res_3'];

        AppState.databases[dbId] = {
            id: dbId,
            title: 'Clienti',
            columns: [{ id: 'cp', type: 'record_note' }],
            rows: [
                { id: 'r1', cells: { cp: 'n_res_1' } },
                { id: 'r2', cells: { cp: 'n_res_2' } },
                { id: 'r3', cells: { cp: 'n_res_3' } }
            ]
        };

        AppState.notes = noteIds.map(id => ({ id, title: `Nota ${id}`, isRecordNote: true, content: '<p>OK</p>' }));

        editorEl.innerHTML = `<div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;
        Editor.saveSnapshot();

        const now = Date.now();
        noteIds.forEach(id => {
            Store.getNote(id).deletedAt = now;
        });
        AppState.databases[dbId].rows = [];
        editorEl.innerHTML = '<p>Svuotato</p>';
        Editor.saveSnapshot();

        Editor.undo();

        Assert.strictEqual(AppState.databases[dbId].rows.length, 3);
        noteIds.forEach(id => {
            Assert.strictEqual(Store.getNote(id).deletedAt, undefined, `La nota ${id} deve risultare de-archiviata`);
        });
    });

    test("History: preservazione di regole condizionali e automazioni nello snapshot Base64 del DB", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const dbId = 'db_complex_state';
        AppState.databases[dbId] = {
            id: dbId,
            title: 'Stato Ricco',
            columns: [{ id: 'c1', type: 'text' }],
            rows: [{ id: 'r1', cells: { c1: 'A' } }],
            conditionalColors: [{ id: 'rule_1', active: true, color: 'hl-c4' }],
            automations: [{ id: 'auto_1', active: true, triggers: [], actions: [] }]
        };

        editorEl.innerHTML = `<div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;
        Editor.saveSnapshot();

        delete AppState.databases[dbId].conditionalColors;
        delete AppState.databases[dbId].automations;
        editorEl.innerHTML = '<p>Vuoto</p>';
        Editor.saveSnapshot();

        Editor.undo();

        const restored = AppState.databases[dbId];
        Assert.isNotNull(restored.conditionalColors);
        Assert.strictEqual(restored.conditionalColors[0].id, 'rule_1');
        Assert.isNotNull(restored.automations);
        Assert.strictEqual(restored.automations[0].id, 'auto_1');
    });

    test("History: saveSnapshot ripulisce la classe transitoria .adv-cell-selected dallo snapshot", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        editorEl.innerHTML = '<table><tr><td class="adv-cell-selected">Dato</td></tr></table>';
        Editor.saveSnapshot();

        const snapshot = Editor.undoStack[0];
        Assert.isFalse(snapshot.includes('adv-cell-selected'), "Le classi di selezione celle devono essere epurate dallo snapshot storico");
    });

    test("History: _b64Cache riutilizza la stringa Base64 serializzata se lo stato del DB è invariato", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        const dbId = 'db_cache_test';
        AppState.databases[dbId] = {
            id: dbId,
            title: 'Cache Test DB',
            columns: [{ id: 'col1', type: 'text' }],
            rows: [{ id: 'r1', cells: { col1: 'Static' } }]
        };
        editorEl.innerHTML = `<div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;

        Editor.saveSnapshot();
        const cachedEntry = Editor._b64Cache.get(dbId);
        Assert.isNotNull(cachedEntry);

        // Secondo salvataggio con testo modificato ma stato DB identico
        editorEl.innerHTML = `<p>Testo aggiunto</p><div id="${dbId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div>`;
        Editor.saveSnapshot();

        const secondEntry = Editor._b64Cache.get(dbId);
        Assert.strictEqual(cachedEntry.b64, secondEntry.b64, "Deve riusare la stringa Base64 memorizzata in cache");
    });

    test("History: updateUndoRedoUI aggiorna correttamente la visibilità e lo stato disabilitato dei tasti toolbar", () => {
        const toolbar = document.createElement('div');
        toolbar.id = 'editorToolbar';
        toolbar.innerHTML = `
            <button id="btnUndo" title="Annulla Ultima Modifica"></button>
            <button id="btnRedo" title="Ripeti (Ctrl+Y)"></button>
        `;
        document.body.appendChild(toolbar);

        const undoBtn = document.getElementById('btnUndo');
        const redoBtn = document.getElementById('btnRedo');

        try {
            Editor.undoStack = [];
            Editor.redoStack = [];
            Editor.updateUndoRedoUI();
            Assert.isTrue(undoBtn.disabled);
            Assert.isTrue(redoBtn.disabled);

            Editor.undoStack = ['<p>Uno</p>'];
            Editor.updateUndoRedoUI();
            Assert.isFalse(undoBtn.disabled);
            Assert.isTrue(redoBtn.disabled);

            Editor.redoStack = ['<p>Due</p>'];
            Editor.updateUndoRedoUI();
            Assert.isFalse(undoBtn.disabled);
            Assert.isFalse(redoBtn.disabled);
        } finally {
            toolbar.remove();
        }
    });

    test("History: registerTypingStart gestisce parola continua e consolidamento immediato su delimitatori, Enter e Tab", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        editorEl.innerHTML = '<p>Riga 1</p>';
        Editor.registerTypingStart('a');
        Assert.strictEqual(Editor.undoStack.length, 1, "Primo carattere della parola deve salvare uno snapshot");
        Assert.isTrue(Editor.isTyping);

        editorEl.innerHTML = '<p>Riga 1a</p>';
        Editor.registerTypingStart('b');
        Assert.strictEqual(Editor.undoStack.length, 1, "Caratteri successivi della stessa parola non devono generare duplicati");

        Editor.registerTypingStart(' ');
        Assert.isFalse(Editor.isTyping, "Lo spazio deve concludere la parola corrente");

        editorEl.innerHTML = '<p>Riga 2</p>';
        Editor.registerTypingStart('Enter');
        Assert.strictEqual(Editor.undoStack.length, 2, "Invio deve scattare un salvataggio immediato");
        Assert.isFalse(Editor.isTyping);

        editorEl.innerHTML = '<p>Riga 3</p>';
        Editor.registerTypingStart('Tab');
        Assert.strictEqual(Editor.undoStack.length, 3, "Tab deve consolidare lo snapshot");
    });

    test("History: Smart Fallback su snapshot privo di marker ancora il cursore al blocco attivo", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearHistory();

        editorEl.innerHTML = `
            <p id="bk1">Paragrafo Uno</p>
            <p id="bk2">Paragrafo Due</p>
            <p id="bk3">Paragrafo Tre</p>
        `;

        // Simulazione di cursore collassato sul terzo blocco
        const bk3 = editorEl.querySelector('#bk3');
        const r = document.createRange();
        r.setStart(bk3.firstChild, 4);
        r.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(r);

        // Snapshot puro privo di marker temporaneo
        const rawHtmlWithoutMarker = editorEl.innerHTML;
        Editor._restoreSnapshotWithCursor(rawHtmlWithoutMarker);

        const currentSel = window.getSelection();
        Assert.isTrue(currentSel.rangeCount > 0);
        const activeContainer = currentSel.anchorNode.nodeType === 3 ? currentSel.anchorNode.parentNode : currentSel.anchorNode;
        Assert.strictEqual(activeContainer.closest('p').id, 'bk3', "Il cursore deve riatterrare sul blocco bk3 senza saltare a riga 1");
    });

    test("History: _stripAutonomousWidgetStates rimuove data-b64-state dai widget autonomi ma lo preserva su code e columns", () => {
        const html = `
            <div id="adv_tbl_1" data-widget-type="database" data-b64-state="e30="></div>
            <div id="adv_journal_1" data-widget-type="journal" data-b64-state="e30="></div>
            <div id="adv_btnbar_1" data-widget-type="buttonbar" data-b64-state="e30="></div>
            <div id="adv_code_1" data-widget-type="code" data-b64-state="e30="></div>
            <div id="adv_cols_1" data-widget-type="columns" data-b64-state="e30="></div>
        `;
        const stripped = Editor._stripAutonomousWidgetStates(html);
        const tmp = document.createElement('div');
        tmp.innerHTML = stripped;

        Assert.isNull(tmp.querySelector('#adv_tbl_1').getAttribute('data-b64-state'));
        Assert.isNull(tmp.querySelector('#adv_journal_1').getAttribute('data-b64-state'));
        Assert.isNull(tmp.querySelector('#adv_btnbar_1').getAttribute('data-b64-state'));
        Assert.strictEqual(tmp.querySelector('#adv_code_1').getAttribute('data-b64-state'), 'e30=');
        Assert.strictEqual(tmp.querySelector('#adv_cols_1').getAttribute('data-b64-state'), 'e30=');
    });

    test("History: switchNoteHistory gestisce lo storico multi-nota con eviction LRU oltre MAX_CACHED_NOTES", () => {
        Editor.clearAllHistory();

        Editor.undoStack = ['<p>Nota 1</p>'];
        Editor.switchNoteHistory('n1', 'n2');
        Editor.undoStack = ['<p>Nota 2</p>'];
        Editor.switchNoteHistory('n2', 'n3');
        Editor.undoStack = ['<p>Nota 3</p>'];
        Editor.switchNoteHistory('n3', 'n4');
        Editor.undoStack = ['<p>Nota 4</p>'];
        Editor.switchNoteHistory('n4', 'n5');
        Editor.undoStack = ['<p>Nota 5</p>'];
        Editor.switchNoteHistory('n5', 'n6');

        // MAX_CACHED_NOTES è 4: n1 è la meno recente e deve essere stata rimossa dalla cache
        Assert.strictEqual(Editor._historyCache.size, Editor.MAX_CACHED_NOTES);
        Assert.isFalse(Editor._historyCache.has('n1'));
        Assert.isTrue(Editor._historyCache.has('n2'));
        Assert.isTrue(Editor._historyCache.has('n5'));

        // Riaprendo n2, il suo undoStack deve essere ripristinato dalla cache
        Editor.switchNoteHistory('n6', 'n2');
        Assert.strictEqual(Editor.undoStack.length, 1);
        Assert.strictEqual(Editor.undoStack[0], '<p>Nota 2</p>');

        Editor.clearAllHistory();
    });

    test("History: invalidateNoteHistory rimuove la nota dalla cache LRU e azzera lo stack attivo se corrente", () => {
        Editor.clearAllHistory();
        const origNoteId = AppState.currentNoteId;

        try {
            Editor._historyCache.set('n_bg', { undoStack: ['<p>BG</p>'], redoStack: [] });
            Editor.invalidateNoteHistory('n_bg');
            Assert.isFalse(Editor._historyCache.has('n_bg'));

            AppState.currentNoteId = 'n_active';
            Editor.undoStack = ['<p>Active</p>'];
            Editor.redoStack = ['<p>Active Redo</p>'];
            Editor.invalidateNoteHistory('n_active');
            Assert.strictEqual(Editor.undoStack.length, 0);
            Assert.strictEqual(Editor.redoStack.length, 0);
        } finally {
            AppState.currentNoteId = origNoteId;
            Editor.clearAllHistory();
        }
    });

    test("History: _resolveOrphanedAsset recupera Base64 di immagini e audio da altre note in AppState.notes", () => {
        const origNotes = AppState.notes;
        const sampleImgB64 = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

        try {
            AppState.notes = [
                {
                    id: 'n_source',
                    content: `<p><img src="${sampleImgB64}" data-image-ref="img_orphan_99.png"></p>`
                }
            ];

            const recovered = Editor._resolveOrphanedAsset('img_orphan_99.png', 'img', 'data-image-ref');
            Assert.strictEqual(recovered, sampleImgB64);
        } finally {
            AppState.notes = origNotes;
        }
    });

    test("History: _restoreSnapshotWithCursor rimuove gusci di widget autonomi eliminati non più presenti in RAM", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearAllHistory();
        const orphanId = 'adv_tbl_deleted_elsewhere';
        delete AppState.databases[orphanId];

        const htmlWithOrphanShell = `<p>Sopra</p><div id="${orphanId}" class="adv-widget-shell adv-table-wrapper" data-widget-type="database"></div><p>Sotto</p>`;
        Editor._restoreSnapshotWithCursor(htmlWithOrphanShell);

        Assert.isNull(editorEl.querySelector(`#${orphanId}`), "Il guscio privo di data-b64-state e assente da AppState.databases deve essere rimosso");
        Assert.isTrue(editorEl.innerHTML.includes('Sopra'));
        Assert.isTrue(editorEl.innerHTML.includes('Sotto'));
    });

    test("History: _restoreSnapshotWithCursor ancora il cursore dentro <li> quando il marker è adiacente a una lista", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearAllHistory();

        const htmlWithListMarker = `<span id="history-undo-marker-temp" style="display:none;"></span><ul><li>Voce 1</li><li>Voce 2</li></ul>`;
        Editor._restoreSnapshotWithCursor(htmlWithListMarker);

        const sel = window.getSelection();
        Assert.isTrue(sel.rangeCount > 0);
        const anchorEl = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
        Assert.isNotNull(anchorEl.closest('li'), "Il cursore deve atterrare dentro il tag <li>");
    });

    test("History: _restoreSnapshotWithCursor azzera eventuali selezioni di celle TableManager.Selection", () => {
        let editorEl = document.getElementById('noteContent');
        Editor.clearAllHistory();

        let cleared = false;
        const origClear = TableManager.Selection.clearSelection;
        TableManager.Selection.clearSelection = () => { cleared = true; };

        try {
            Editor._restoreSnapshotWithCursor('<p>Pulito</p>');
            Assert.isTrue(cleared, "clearSelection di TableManager deve essere invocato al ripristino");
        } finally {
            TableManager.Selection.clearSelection = origClear;
        }
    });

});