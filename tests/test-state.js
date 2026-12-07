/**
 * tests/test-state.js
 * Suite Modulare di Collaudo Unitario e di Integrazione.
 * Modulo testato: state.js & navigazione note
 * FIX TEST BREADCRUMB & COVERAGE: Aggiornato test obsoleto su updateBreadcrumb (esclude la nota corrente)
 * e aggiunti test unitari per parseSearchTerms, isRelationalTable, getRelationalDatabaseIds,
 * matchesPropertyFilters e _focusHighlight.
 */

describe("AppState: Gestione Stato Globale, Ricerca & Navigazione Note (38 Test)", () => {

    const ensureEditorDOM = () => {
        let editor = document.getElementById('noteContent');
        if (!editor) {
            let scrollContent = document.getElementById('editorScrollContent');
            if (!scrollContent) {
                let sandbox = document.getElementById('testSandBox');
                if (!sandbox) {
                    sandbox = document.createElement('div');
                    sandbox.id = 'testSandBox';
                    document.body.appendChild(sandbox);
                }
                scrollContent = document.createElement('div');
                scrollContent.id = 'editorScrollContent';
                sandbox.appendChild(scrollContent);
            }
            editor = document.createElement('div');
            editor.id = 'noteContent';
            editor.className = 'editor-content';
            scrollContent.appendChild(editor);
        }
        return editor;
    };

    test("Store: prepareForSave rimuove selettivamente proprietà effimere (prefisso '_')", () => {
        AppState.notes = [
            { id: 'n1', title: 'Nota', content: '<p>x</p>', _lastScroll: 450, _highlightIdx: 2 }
        ];
        AppState.databases = {};
        AppState.homeCitations = [];
        AppState.templates = [];

        const payload = Store.prepareForSave();
        const savedNote = payload.notes[0];

        Assert.strictEqual(savedNote.id, 'n1');
        Assert.strictEqual(savedNote.title, 'Nota');
        Assert.strictEqual(savedNote._lastScroll, undefined);
        Assert.strictEqual(savedNote._highlightIdx, undefined);
        Assert.strictEqual(savedNote._oldTitle, undefined);
    });

    test("Store: prepareForSave preserva database attivi presenti nelle note", () => {
        AppState.notes = [{ id: 'n1', title: 'Nota', content: '<div id="adv_tbl_mock1"></div>' }];
        AppState.databases = { adv_tbl_mock1: { title: 'DB Valido', columns: [], rows: [] } };
        AppState.templates = [{ id: 't1', title: 'Tpl' }];

        const payload = Store.prepareForSave();
        Assert.strictEqual(payload.databases.adv_tbl_mock1.title, 'DB Valido');
        Assert.strictEqual(payload.templates[0].title, 'Tpl');
    });

    test("UI: updateBreadcrumb costruisce il percorso ascendente completo delle note", () => {
        const pRoot = { id: 'root', title: 'Root Note', parentId: null };
        const pMid = { id: 'mid', title: 'Mid Note', parentId: 'root' };
        const pSub = { id: 'sub', title: 'Sub Note', parentId: 'mid' };
        AppState.notes = [pRoot, pMid, pSub];

        let bcEl = document.getElementById('breadcrumb');
        if (!bcEl) {
            bcEl = document.createElement('span');
            bcEl.id = 'breadcrumb';
            document.body.appendChild(bcEl);
        }

        UI.updateBreadcrumb(pSub);
        Assert.isTrue(bcEl.textContent.includes('Root Note'));
        Assert.isTrue(bcEl.textContent.includes('Mid Note'));
        Assert.isFalse(bcEl.textContent.includes('Sub Note'), "La nota corrente non deve essere duplicata nel breadcrumb");
    });

    test("UI: updateBreadcrumb inietta il badge Cestino se la nota è eliminata", () => {
        const trashed = { id: 'tr', title: 'Trash Note', parentId: null, deletedAt: Date.now() };
        AppState.notes = [trashed];

        const bcEl = document.getElementById('breadcrumb');
        UI.updateBreadcrumb(trashed);
        Assert.isTrue(bcEl.innerHTML.includes('Cestino'));
    });

    test("UI: checkAndUpdatePropertiesIcon attiva il pulsante se ci sono proprietà in SYS_PROPERTIES_DB", () => {
        let btn = document.getElementById('btnNoteProperties');
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'btnNoteProperties';
            document.body.appendChild(btn);
        }

        AppState.databases['SYS_PROPERTIES_DB'] = {
            columns: [{ id: 'sys_c_tags', name: 'Tags', type: 'multi-select' }],
            rows: [{ cells: { sys_c_note: 'note_tagged', sys_c_tags: ['Urgente'] } }]
        };

        UI.checkAndUpdatePropertiesIcon('note_tagged');
        Assert.isTrue(btn.classList.contains('active'));
    });

    test("UI.Trash: restore ripristina la nota rimuovendo deletedAt", () => {
        const note = { id: 'n_rest', title: 'Da Ripristinare', deletedAt: 123456 };
        AppState.notes = [note];

        UI.Trash.restore('n_rest');
        Assert.strictEqual(note.deletedAt, undefined);
    });

    test("UI.Trash: restore assegna parentId nullo se il genitore è ancora nel cestino", () => {
        const pTrashed = { id: 'p_tr', title: 'Padre', deletedAt: 123456 };
        const child = { id: 'c_tr', parentId: 'p_tr', title: 'Figlio', deletedAt: 123456 };
        AppState.notes = [pTrashed, child];

        UI.Trash.restore('c_tr');
        Assert.strictEqual(child.parentId, null);
    });

    test("UI.Trash: forceHardDeleteRecursive elimina a cascata nota e discendenti", () => {
        const p1 = { id: 'del_1', parentId: null };
        const c1 = { id: 'del_1_1', parentId: 'del_1' };
        const sc1 = { id: 'del_1_1_1', parentId: 'del_1_1' };
        const other = { id: 'safe', parentId: null };
        AppState.notes = [p1, c1, sc1, other];

        UI.Trash.forceHardDeleteRecursive('del_1');
        Assert.strictEqual(AppState.notes.length, 1);
        Assert.strictEqual(AppState.notes[0].id, 'safe');
    });

    test("UI.Trash: forceHardDeleteRecursive rimuove record associati in SYS_PROPERTIES_DB", () => {
        AppState.databases['SYS_PROPERTIES_DB'] = {
            columns: [],
            rows: [
                { cells: { sys_c_note: 'del_prop' } },
                { cells: { sys_c_note: 'keep_prop' } }
            ]
        };
        AppState.notes = [{ id: 'del_prop' }];

        UI.Trash.forceHardDeleteRecursive('del_prop');
        Assert.strictEqual(AppState.databases['SYS_PROPERTIES_DB'].rows.length, 1);
        Assert.strictEqual(AppState.databases['SYS_PROPERTIES_DB'].rows[0].cells.sys_c_note, 'keep_prop');
    });

    test("UI: isDescendant identifica correttamente relazioni parentali ad albero", () => {
        AppState.notes = [
            { id: 'gp', parentId: null },
            { id: 'p', parentId: 'gp' },
            { id: 'c', parentId: 'p' },
            { id: 'alien', parentId: null }
        ];

        Assert.isTrue(UI.isDescendant('gp', 'c'));
        Assert.isTrue(UI.isDescendant('p', 'c'));
        Assert.isFalse(UI.isDescendant('c', 'gp'));
        Assert.isFalse(UI.isDescendant('alien', 'c'));
    });

    test("Relazioni Multiple: rilevamento di tutte le colonne auto-referenziali in un database", () => {
        const dbComplex = {
            id: 'db_complex_rels',
            columns: [
                { id: 'c_title', name: 'Task', type: 'text' },
                { id: 'c_parent', name: 'Padre', type: 'relation', targetTableId: 'db_complex_rels' },
                { id: 'c_child', name: 'Figli', type: 'relation', targetTableId: 'db_complex_rels' },
                { id: 'c_ext', name: 'Cliente Esterno', type: 'relation', targetTableId: 'db_other' },
                { id: 'c_dep', name: 'Predecessore', type: 'relation', targetTableId: 'db_complex_rels' }
            ],
            rows: []
        };
        AppState.databases['db_complex_rels'] = dbComplex;

        const selfRels = dbComplex.columns.filter(c => c.type === 'relation' && c.targetTableId === 'db_complex_rels');
        Assert.strictEqual(selfRels.length, 3);
        Assert.deepEqual(selfRels.map(r => r.id), ['c_parent', 'c_child', 'c_dep']);
    });

    test("Store: estrazione gerarchica ricorsiva del sottoalbero tramite getChildren", () => {
        AppState.notes = [
            { id: 'r', parentId: null },
            { id: 'c1', parentId: 'r' },
            { id: 'c2', parentId: 'r' },
            { id: 'gc1', parentId: 'c1' },
            { id: 'unrelated', parentId: null }
        ];

        const collectSubtree = (parentId) => {
            const list = [];
            const children = Store.getChildren(parentId, false);
            children.forEach(c => {
                list.push(c);
                list.push(...collectSubtree(c.id));
            });
            return list;
        };

        const subtree = collectSubtree('r');
        Assert.strictEqual(subtree.length, 3);
        Assert.isTrue(subtree.some(n => n.id === 'c1'));
        Assert.isTrue(subtree.some(n => n.id === 'c2'));
        Assert.isTrue(subtree.some(n => n.id === 'gc1'));
    });

    test("Store: getChildren ignora note eliminate (deletedAt) a meno che specificato", () => {
        AppState.notes = [
            { id: 'act1', parentId: 'root' },
            { id: 'act2', parentId: 'root' },
            { id: 'del1', parentId: 'root', deletedAt: 123456 }
        ];

        const normal = Store.getChildren('root');
        Assert.strictEqual(normal.length, 2);

        const withDeleted = Store.getChildren('root', true);
        Assert.strictEqual(withDeleted.length, 3);
    });

    test("UI Trash: empty elimina fisicamente tutte le note con deletedAt", () => {
        AppState.notes = [
            { id: 'live_note', title: 'Viva' },
            { id: 't1', title: 'Cestinata 1', deletedAt: 100 },
            { id: 't2', title: 'Cestinata 2', deletedAt: 200 }
        ];

        const origConfirm = window.confirm;
        window.confirm = () => true;

        try {
            UI.Trash.empty();
            Assert.strictEqual(AppState.notes.length, 1);
            Assert.strictEqual(AppState.notes[0].id, 'live_note');
        } finally {
            window.confirm = origConfirm;
        }
    });

    test("UI Security: removePassword azzera documentPassword e invalida la cache hash", () => {
        AppState.documentPassword = "PasswordSegreta";
        Store._diskHashes = { notes: { 'n1': 'h1' }, databases: {}, index: 'idx' };

        const origConfirm = window.confirm;
        window.confirm = () => true;

        try {
            UI.PasswordManager.removePassword();
            Assert.isNull(AppState.documentPassword);
            Assert.deepEqual(Store._diskHashes.notes, {});
            Assert.strictEqual(Store._diskHashes.index, "");
        } finally {
            window.confirm = origConfirm;
        }
    });

    test("UI Minimap: de-duplicazione ID converte id in data-mini-id", () => {
        let editorArea = document.getElementById('editorScrollContent');
        if (!editorArea) {
            editorArea = document.createElement('div');
            editorArea.id = 'editorScrollContent';
            document.body.appendChild(editorArea);
        }
        editorArea.innerHTML = '<div id="test_widget_id">Test</div>';

        let container = document.getElementById('minimapContainer');
        let createdContainer = false;
        if (!container) {
            container = document.createElement('div');
            container.id = 'minimapContainer';
            container.innerHTML = `
                <div id="minimapContentWrapper">
                    <div id="minimapContent"></div>
                </div>
                <div id="minimapViewport"></div>
            `;
            document.body.appendChild(container);
            createdContainer = true;
        }

        try {
            AppState.showMinimap = true;
            UI.Minimap.sync();

            const mini = document.getElementById('minimapContent');
            Assert.isNull(mini.querySelector('#test_widget_id'));
            Assert.isNotNull(mini.querySelector('[data-mini-id="test_widget_id"]'));
        } finally {
            if (createdContainer) container.remove();
        }
    });

    test("UI Minimap: toggle alterna la classe hidden e salva preferenze in localStorage", () => {
        let container = document.getElementById('minimapContainer');
        let createdContainer = false;
        if (!container) {
            container = document.createElement('div');
            container.id = 'minimapContainer';
            container.className = 'hidden';
            container.innerHTML = `
                <div id="minimapContentWrapper">
                    <div id="minimapContent"></div>
                </div>
                <div id="minimapViewport"></div>
            `;
            document.body.appendChild(container);
            createdContainer = true;
        }

        let btn = document.getElementById('minimapBtn');
        let createdBtn = false;
        if (!btn) {
            btn = document.createElement('button');
            btn.id = 'minimapBtn';
            document.body.appendChild(btn);
            createdBtn = true;
        }

        try {
            AppState.showMinimap = false;
            UI.Minimap.toggle();
            Assert.isTrue(AppState.showMinimap);
            Assert.strictEqual(localStorage.getItem('pronotes_minimap'), 'true');

            UI.Minimap.toggle();
            Assert.isFalse(AppState.showMinimap);
            Assert.strictEqual(localStorage.getItem('pronotes_minimap'), 'false');
        } finally {
            if (createdContainer) container.remove();
            if (createdBtn) btn.remove();
        }
    });

    test("UI Preferences: toggleContinuousEdit alterna la modalità di edit continuo", () => {
        AppState.continuousEditMode = false;
        UI.toggleContinuousEdit();
        Assert.isTrue(AppState.continuousEditMode);
        Assert.strictEqual(localStorage.getItem('pronotes_continuous'), 'true');

        UI.toggleContinuousEdit();
        Assert.isFalse(AppState.continuousEditMode);
        Assert.strictEqual(localStorage.getItem('pronotes_continuous'), 'false');
    });

    test("UI Preferences: toggleWordWrap aggiunge e rimuove la classe .no-wrap dall'editor", () => {
        let editor = ensureEditorDOM();
        AppState.noWrapMode = false;

        UI.toggleWordWrap();
        Assert.isTrue(AppState.noWrapMode);
        Assert.isTrue(editor.classList.contains('no-wrap'));

        UI.toggleWordWrap();
        Assert.isFalse(AppState.noWrapMode);
        Assert.isFalse(editor.classList.contains('no-wrap'));
    });

    test("Store: getChildren esclude le note nel cestino se includeDeleted === false", () => {
        AppState.notes = [
            { id: '1', parentId: null },
            { id: '2', parentId: null, deletedAt: 12345 }
        ];
        const res = Store.getChildren(null, false);
        Assert.strictEqual(res.length, 1);
        Assert.strictEqual(res[0].id, '1');
    });

    test("Store: getChildren include le note nel cestino se includeDeleted === true", () => {
        AppState.notes = [
            { id: '1', parentId: null },
            { id: '2', parentId: null, deletedAt: 12345 }
        ];
        const res = Store.getChildren(null, true);
        Assert.strictEqual(res.length, 2);
    });

    // =========================================================================
    // NUOVI TEST INTEGRATIVI: RICERCA, FILTRI E NAVIGAZIONE IN APPSTATE
    // =========================================================================

    test("AppState: _findNextNoteWithMatches trova note per corrispondenza nel titolo", () => {
        AppState.notes = [
            { id: 'n1', parentId: null, title: 'Architettura Progetto', content: '<p>testo</p>' },
            { id: 'n2', parentId: null, title: 'Note Riunione', content: '<p>varie</p>' },
            { id: 'n3', parentId: null, title: 'Architettura Database', content: '<p>schema</p>' }
        ];
        AppState.showDbNotesInTree = false;
        AppState.currentNoteId = 'n1';
        AppState.searchFilter = 'architettura';
        AppState.activePropertyFilters = [];

        const nextId = AppState._findNextNoteWithMatches(1);
        Assert.strictEqual(nextId, 'n3');
    });

    test("AppState: _findNextNoteWithMatches trova note per corrispondenza nel contenuto", () => {
        AppState.notes = [
            { id: 'n1', parentId: null, title: 'Titolo 1', content: '<p>Contiene la parola segreta Alfa</p>' },
            { id: 'n2', parentId: null, title: 'Titolo 2', content: '<p>Nessuna parola chiave</p>' }
        ];
        AppState.showDbNotesInTree = false;
        AppState.currentNoteId = 'n2';
        AppState.searchFilter = 'segreta';
        AppState.activePropertyFilters = [];

        const foundId = AppState._findNextNoteWithMatches(1);
        Assert.strictEqual(foundId, 'n1');
    });

    test("AppState: _findNextNoteWithMatches esclude note nel cestino anche se corrispondenti", () => {
        AppState.notes = [
            { id: 'n_live', parentId: null, title: 'Documento Attivo', content: '<p>Alfa</p>' },
            { id: 'n_trash', parentId: null, title: 'Documento Cestinato', content: '<p>Alfa</p>', deletedAt: Date.now() }
        ];
        AppState.showDbNotesInTree = false;
        AppState.currentNoteId = 'n_live';
        AppState.searchFilter = 'alfa';
        AppState.activePropertyFilters = [];

        const nextId = AppState._findNextNoteWithMatches(1);
        Assert.strictEqual(nextId, 'n_live');
    });

    test("AppState: _findNextNoteWithMatches supporta navigazione ciclica all'indietro (direction = -1)", () => {
        AppState.notes = [
            { id: 'n1', parentId: null, title: 'Nota Alfa', content: '<p></p>' },
            { id: 'n2', parentId: null, title: 'Nota Beta', content: '<p></p>' },
            { id: 'n3', parentId: null, title: 'Nota Gamma Alfa', content: '<p></p>' }
        ];
        AppState.showDbNotesInTree = false;
        AppState.currentNoteId = 'n1';
        AppState.searchFilter = 'alfa';
        AppState.activePropertyFilters = [];

        const prevId = AppState._findNextNoteWithMatches(-1);
        Assert.strictEqual(prevId, 'n3', "Navigando indietro dalla prima nota deve ciclare sull'ultima corrispondente");
    });

    test("AppState: _findNextNoteWithMatches filtra per activePropertyFilters (*EXISTS*)", () => {
        AppState.notes = [
            { id: 'n_prop', parentId: null, title: 'Nota con Tag', content: '<p></p>' },
            { id: 'n_empty', parentId: null, title: 'Nota senza Tag', content: '<p></p>' }
        ];
        AppState.showDbNotesInTree = false;
        AppState.currentNoteId = 'n_empty';
        AppState.searchFilter = '';
        AppState.databases['SYS_PROPERTIES_DB'] = {
            columns: [{ id: 'sys_c_tags', name: 'Tags', type: 'multi-select' }],
            rows: [
                { cells: { sys_c_note: 'n_prop', sys_c_tags: ['Importante'] } },
                { cells: { sys_c_note: 'n_empty', sys_c_tags: [] } }
            ]
        };
        AppState.activePropertyFilters = [
            { colId: 'sys_c_tags', realValue: '*EXISTS*', colName: 'Tags' }
        ];

        const matchId = AppState._findNextNoteWithMatches(1);
        Assert.strictEqual(matchId, 'n_prop');
    });

    test("AppState: _findNextNoteWithMatches filtra per activePropertyFilters (valore esatto)", () => {
        AppState.notes = [
            { id: 'n_urg', parentId: null, title: 'Task Urgente', content: '<p></p>' },
            { id: 'n_norm', parentId: null, title: 'Task Normale', content: '<p></p>' }
        ];
        AppState.showDbNotesInTree = false;
        AppState.currentNoteId = 'n_norm';
        AppState.searchFilter = '';
        AppState.databases['SYS_PROPERTIES_DB'] = {
            columns: [{ id: 'col_prio', name: 'Priorità', type: 'select' }],
            rows: [
                { cells: { sys_c_note: 'n_urg', col_prio: 'Urgente' } },
                { cells: { sys_c_note: 'n_norm', col_prio: 'Bassa' } }
            ]
        };
        AppState.activePropertyFilters = [
            { colId: 'col_prio', realValue: 'Urgente', colName: 'Priorità' }
        ];

        const matchId = AppState._findNextNoteWithMatches(1);
        Assert.strictEqual(matchId, 'n_urg');
    });

    test("AppState: findNext e findPrevious ciclano _currentHighlightIndex con wrap-around", () => {
        AppState._globalHighlights = 3;
        AppState._totalHighlights = 3;
        AppState._currentHighlightIndex = 0;
        AppState.currentNoteId = 'n_static';
        AppState.notes = [{ id: 'n_static', parentId: null, title: 'Test', content: '<p></p>' }];

        // Incremento
        AppState.findNext();
        Assert.strictEqual(AppState._currentHighlightIndex, 1);
        AppState.findNext();
        Assert.strictEqual(AppState._currentHighlightIndex, 2);
        AppState.findNext();
        Assert.strictEqual(AppState._currentHighlightIndex, 0, "Al superamento del totale deve ripartire da 0");

        // Decremento
        AppState.findPrevious();
        Assert.strictEqual(AppState._currentHighlightIndex, 2, "Sotto lo 0 deve ciclare sull'ultimo indice");
    });

    // =========================================================================
    // TEST AGGIUNTIVI DI COPERTURA COMPLETA SU STATE.JS
    // =========================================================================

    test("AppState: parseSearchTerms gestisce spazi AND, virgolette, escape e deduplicazione", () => {
        Assert.deepEqual(AppState.parseSearchTerms(''), []);
        Assert.deepEqual(AppState.parseSearchTerms('   '), []);
        Assert.deepEqual(AppState.parseSearchTerms(null), []);

        const parsed = AppState.parseSearchTerms('alfa "mario\u00A0rossi" \\"citato\\" Alfa beta\\\\gamma');
        Assert.deepEqual(parsed, ['alfa', 'mario rossi', '"citato"', 'beta\\gamma']);
    });

    test("AppState: isRelationalTable e getRelationalDatabaseIds filtrano widget non-RDBMS", () => {
        AppState.databases = {
            'adv_tbl_1': { title: 'Clienti', columns: [], rows: [] },
            'SYS_PROPERTIES_DB': { isSystemDB: true, columns: [], rows: [] },
            'adv_code_1': { title: 'JS', language: 'js', content: '' },
            'adv_journal_1': { title: 'Diario', entries: [] },
            'adv_btnbar_1': { buttons: [] },
            'adv_cols_1': { columns: 2, mode: 'independent' }
        };

        Assert.isTrue(AppState.isRelationalTable('adv_tbl_1'));
        Assert.isTrue(AppState.isRelationalTable('SYS_PROPERTIES_DB'));
        Assert.isFalse(AppState.isRelationalTable('adv_code_1'));
        Assert.isFalse(AppState.isRelationalTable('adv_journal_1'));
        Assert.isFalse(AppState.isRelationalTable('adv_btnbar_1'));
        Assert.isFalse(AppState.isRelationalTable('adv_cols_1'));
        Assert.isFalse(AppState.isRelationalTable(null));

        const ids = AppState.getRelationalDatabaseIds();
        Assert.deepEqual(ids.sort(), ['SYS_PROPERTIES_DB', 'adv_tbl_1']);
    });

    test("AppState: matchesPropertyFilters supporta *EMPTY* su tipi diversi", () => {
        const emptyRow = {
            cells: {
                c_str: '   ',
                c_arr: [],
                c_bool: false,
                c_range: { start: '', end: '' },
                c_link: { noteId: '', title: '' }
            }
        };
        const valuedRow = {
            cells: {
                c_str: 'test',
                c_arr: ['A'],
                c_bool: true,
                c_range: { start: '2026-01-01', end: '' },
                c_link: { noteId: 'n1', title: 'Nota' }
            }
        };

        ['c_str', 'c_arr', 'c_bool', 'c_range', 'c_link'].forEach(colId => {
            Assert.isTrue(AppState.matchesPropertyFilters(emptyRow, [{ colId, realValue: '*EMPTY*' }]));
            Assert.isFalse(AppState.matchesPropertyFilters(valuedRow, [{ colId, realValue: '*EMPTY*' }]));
        });
        Assert.isTrue(AppState.matchesPropertyFilters(null, [{ colId: 'c_str', realValue: '*EMPTY*' }]));
    });

    test("AppState: matchesPropertyFilters supporta *EXISTS* su date range e note_link", () => {
        const row = {
            cells: {
                c_range: { start: '2026-05-01', end: '' },
                c_link: { noteId: 'n_dest', title: 'Specifica' },
                c_bool: true
            }
        };
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_range', realValue: '*EXISTS*' }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_link', realValue: '*EXISTS*' }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_bool', realValue: '*EXISTS*' }]));
        Assert.isFalse(AppState.matchesPropertyFilters({ cells: { c_bool: false } }, [{ colId: 'c_bool', realValue: '*EXISTS*' }]));
    });

    test("AppState: matchesPropertyFilters supporta boolean, array, note_link e date range", () => {
        const row = {
            cells: {
                c_bool: true,
                c_tags: ['Backend', 'Urgente'],
                c_link: { noteId: 'n_10', title: 'Manuale Operativo' },
                c_date: { start: '2026-03-10', end: '2026-03-20' }
            }
        };

        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_bool', realValue: true }]));
        Assert.isFalse(AppState.matchesPropertyFilters(row, [{ colId: 'c_bool', realValue: false }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_tags', realValue: 'urgente' }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_link', realValue: 'operativo' }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_link', realValue: 'n_10' }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_date', realValue: '2026-03-10' }]));
        Assert.isTrue(AppState.matchesPropertyFilters(row, [{ colId: 'c_date', realValue: '2026-03-20' }]));
    });

    test("AppState: _focusHighlight evidenzia il target, aggiorna counter ed espande blocchi collassati", () => {
        const editor = ensureEditorDOM();
        editor.innerHTML = `
            <div class="collapsed" id="collapsedParent">
                <p><mark class="search-highlight">Uno</mark> e <mark class="search-highlight">Due</mark></p>
            </div>
        `;
        let counterEl = document.getElementById('searchCounter');
        let createdCounter = false;
        if (!counterEl) {
            counterEl = document.createElement('span');
            counterEl.id = 'searchCounter';
            document.body.appendChild(counterEl);
            createdCounter = true;
        }

        try {
            AppState._totalHighlights = 2;
            AppState._focusHighlight(1, false);

            const marks = editor.querySelectorAll('mark.search-highlight');
            Assert.isFalse(marks[0].classList.contains('active-highlight'));
            Assert.isTrue(marks[1].classList.contains('active-highlight'));
            Assert.isFalse(document.getElementById('collapsedParent').classList.contains('collapsed'));
            Assert.strictEqual(counterEl.innerText, '2/2');
        } finally {
            if (createdCounter) counterEl.remove();
        }
    });

});