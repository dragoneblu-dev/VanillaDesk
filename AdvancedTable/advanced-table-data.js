/**
 * AdvancedTableData.js
 * Isolamento delle operazioni CRUD (Create, Read, Update, Delete) per i Database.
 * FIX SEARCH CONTENT: Il filtro text/contains ora cerca anche all'interno del corpo (content) 
 * delle note dedicate (record_note) e non solo nel titolo.
 * Integrazione colonna 'note_link' (Collegamento a Nota).
 * FIX CHECKBOX EXACT MATCH: Supporto a match esatti booleani (= Sì / = No / = true / = false)
 * evitando fallimenti causati da parole chiave descrittive composite.
 * PERF & DOM SHIELD: Uscita immediata (early-exit) in updateData se il valore non è cambiato,
 * prevenendo la distruzione accidentale del DOM e consentendo il click singolo sui campi interattivi.
 * PERF & DOM SHIELD UPDATE DATE RANGE: Estesa l'uscita immediata (early-exit) a updateDateRange per
 * campi data con intervallo (hasEndDate), prevenendo ricalcoli, autosave e re-render inutili al semplice blur.
 * MOTORE FILTRI POLIMORFO: Gli operatori (=, !=, <, >, <=, >=) operano in modo intelligente su tutti i tipi.
 * LIVE REFRESH DA DISCO: forceRecalculate ricarica i dati freschi dal file system (evitando sovrascritture concorrenti).
 * FEAT CLEAR SELECTION: Aggiunta funzione clearSelectedRows per azzerare tutte le righe selezionate.
 * FEAT SELECT ALL VISIBLE: Aggiunta funzione selectAllVisibleRows per selezionare tutti i record visibili nella schermata.
 * FEAT INTERVAL ALGEBRA: Supporto completo e unificato per filtri su intervalli temporali e range con delimitatore ➔.
 * FEAT PAGINAZIONE: Opzioni scala bilanciata [10, 25, 50, 100, 200], default a 25 e clamp massimo a 200.
 * FEAT SYS_PROPERTIES PROPAGATION: Invocazione automatica di triggerFromPropertyChange quando viene mutato SYS_PROPERTIES_DB.
 * FEAT CASCADE CLEANUP RELAZIONI: Eliminazione chirurgica dei puntatori orfani (Dangling Foreign Keys)
 * in tutti i database collegati quando un record viene cancellato (deleteRecord o deleteSelectedRows).
 * FIX SOFT-DELETE RECORD NOTE (UNDO-SAFE): deleteRecord e deleteSelectedRows eseguono Soft-Delete (deletedAt)
 * sulle note collegate invece di Hard-Delete immediato, consentendo all'Undo (Ctrl+Z) di ripristinare la pagina senza orfani.
 * FIX ATOMIC VIRTUALCELLS SYNC: updateData assegna esplicitamente row.virtualCells dal valore restituito da buildVirtualRow.
 * REFACTOR TYPE GUARDS: Sfrutta AppState.getRelationalDatabaseIds() per la pulizia delle relazioni orfane.
 * FEAT DUPLICATE RECORD UX: Clonazione fedele al 100% (senza suffissi arbitrari 'Copia') con transizione
 * immediata del Drawer sulla nuova riga duplicata e visualizzazione del banner informativo.
 * PERF INVERTED INDEX O(1): Mantenimento atomico di AdvancedTable._rowIndices e getRow() nei metodi CRUD.
 * FIX RIGHE ORFANE ADDCOLUMN: Rimozione del refuso di assegnazione non dichiarata (newRowCellsEmpty).
 * FEAT CENTRALIZED SHADOW DB SHIELD: Metodo isSystemDatabaseProtected per bloccare l'inserimento,
 * la duplicazione e l'eliminazione di righe su SYS_PROPERTIES_DB da qualsiasi vista con alert esplicito.
 * FEAT PEEK TRACKING: Aggiornamento tracciamento stato dirty in AdvancedTable._activeRelationPeek con refresh reattivo del footer.
 * FEAT AUTOINCREMENT: Generazione progressiva ID per addRow, duplicateRecord, createRecordAtDate e backfill per addColumn.
 * FEAT SMART RECORD NOTE DUPLICATION: Ispezione complessità note collegate (_isNoteComplexForDuplication), duplicazione
 * trasparente per note semplici con clonazione proprietà SYS_PROPERTIES_DB, e conferma con svuotamento campo per note complesse.
 * FEAT INSTANT RENAME ON ADD COLUMN: Apertura automatica del menu colonna con focus e selezione del nome
 * subito dopo la creazione di nuovi campi standard.
 * REFACTOR I18N: Tutte le stringhe utente, alert, menu paginazione e tipi di dato sono tradotte con I18n.
 * FIX PAGINATION ANCHOR: changePage compensa lo scroll verticale su #editorScrollContent per mantenere
 * fermo il footer di paginazione senza alterare l'altezza del widget con minHeight artificiali.
 * FIX UNIQUE COLUMN NAMES: addColumn disambigua automaticamente i nomi duplicati con suffisso numerico progressivo.
 * FIX DATA SAFETY: Rimosso fallback distruttivo in selectAllVisibleRows; filtrati gli ID stale in deleteSelectedRows;
 * protette le record_note condivise in deleteRecord/deleteSelectedRows; rigenerazione ID interni e parsing DOM reale in duplicazione note.
 */

Object.assign(AdvancedTable, {

    // =========================================================================
    // GUARDIA CENTRALIZZATA DI PROTEZIONE RIGHE PER LO SHADOW DATABASE
    // =========================================================================
    isSystemDatabaseProtected: (tableId, notifyUser = true) => {
        if (!tableId) return false;
        const realTableId = (typeof AdvancedTable._resolveSourceId === 'function')
            ? AdvancedTable._resolveSourceId(tableId)
            : tableId.split('_cited_')[0];

        if (realTableId === 'SYS_PROPERTIES_DB') {
            if (notifyUser) {
                const msg = (typeof I18n !== 'undefined' && typeof I18n.t === 'function')
                    ? I18n.t('table.sys_db_mutation_blocked')
                    : "⚠️ Operazione non consentita:\nQuesto database rappresenta la struttura di sistema delle Proprietà e Tag delle Note.\nI record corrispondono alle pagine del Workspace e non possono essere aggiunti o rimossi manualmente da questa vista.";
                alert(msg);
            }
            return true;
        }

        const state = AdvancedTable.getState ? AdvancedTable.getState(realTableId) : null;
        if (state && state.isSystemDB) {
            if (notifyUser) {
                const msg = (typeof I18n !== 'undefined' && typeof I18n.t === 'function')
                    ? I18n.t('table.sys_db_mutation_blocked')
                    : "⚠️ Operazione non consentita:\nQuesto database rappresenta la struttura di sistema delle Proprietà e Tag delle Note.\nI record corrispondono alle pagine del Workspace e non possono essere aggiunti o rimossi manualmente da questa vista.";
                alert(msg);
            }
            return true;
        }

        return false;
    },

    // =========================================================================
    // VERIFICA RIFERIMENTI RESIDUI A UNA RECORD_NOTE PRIMA DEL SOFT-DELETE
    // =========================================================================
    _isRecordNoteReferencedElsewhere: (noteId, excludeDbId, excludeRowIdsSet) => {
        if (!noteId || !AppState.databases) return false;
        const relIds = typeof AppState.getRelationalDatabaseIds === 'function'
            ? AppState.getRelationalDatabaseIds()
            : Object.keys(AppState.databases);
        for (const dbId of relIds) {
            const db = AppState.databases[dbId];
            if (!db || db.isLinkedView || db.isPivot || !Array.isArray(db.columns) || !Array.isArray(db.rows)) continue;
            const noteCols = db.columns.filter(c => c.type === 'record_note');
            if (noteCols.length === 0) continue;
            for (const r of db.rows) {
                if (!r || !r.cells) continue;
                if (dbId === excludeDbId && excludeRowIdsSet.has(r.id)) continue;
                if (noteCols.some(c => r.cells[c.id] === noteId)) return true;
            }
        }
        return false;
    },

    // Rigenera gli ID DOM degli elementi stateless (tabelle semplici, segnalibri, citazioni, capitoli, audio/video)
    // e rimappa eventuali self-link interni verso la nuova nota clonata.
    _cloneSimpleNoteContent: (rawHtml, oldNoteId, newNoteId) => {
        if (!rawHtml || typeof rawHtml !== 'string') return '<p><br></p>';
        const temp = document.createElement('div');
        temp.innerHTML = rawHtml;
        const idMap = new Map();
        const prefixes = ['stbl_', 'bkm_', 'cit_', 'blk_', 'adv_vid_', 'adv_aud_'];

        temp.querySelectorAll('[id]').forEach(el => {
            if (el.parentElement && el.parentElement.closest('.block-citation')) return;
            const oldId = el.id;
            const matchedPrefix = prefixes.find(p => oldId.startsWith(p));
            if (!matchedPrefix) return;
            const freshId = matchedPrefix + Store.generateId();
            idMap.set(oldId, freshId);
            el.id = freshId;
        });

        if (idMap.size > 0 || (oldNoteId && newNoteId)) {
            temp.querySelectorAll('a.internal-link[data-note-id]').forEach(link => {
                if (link.closest('.block-citation')) return;
                if (link.getAttribute('data-note-id') === oldNoteId) {
                    link.setAttribute('data-note-id', newNoteId);
                    const refId = link.getAttribute('data-ref-id');
                    if (refId && idMap.has(refId)) {
                        link.setAttribute('data-ref-id', idMap.get(refId));
                    }
                }
            });
        }

        return temp.innerHTML;
    },

    // =========================================================================
    // ISPEZIONE COMPLESSITÀ NOTA PER LA DUPLICAZIONE
    // Identifica se una nota associata possiede sotto-note o widget complessi con stato
    // =========================================================================
    _isNoteComplexForDuplication: (noteId) => {
        if (!noteId || typeof Store === 'undefined') return false;
        const note = Store.getNote(noteId);
        if (!note) return false;

        // 1. Possiede sotto-note figlie nell'albero gerarchico?
        const children = Store.getChildren(note.id, false);
        if (children && children.length > 0) return true;

        // 2. Contiene widget complessi dotati di stato registrato in AppState.databases o tipi sconosciuti
        if (note.content && typeof note.content === 'string') {
            const temp = document.createElement('div');
            temp.innerHTML = note.content;
            // Rimuove tramite DOM reale le citazioni live (gestisce anche eventuali blockquote annidati)
            temp.querySelectorAll('.block-citation').forEach(el => el.remove());

            const statefulPrefixRegex = /^(adv_tbl_|adv_pivot_|adv_link_|adv_journal_|adv_btnbar_|adv_cols_|adv_code_)/i;
            const hasStatefulId = Array.from(temp.querySelectorAll('[id]')).some(el =>
                el.id && !el.id.includes('_cited_') && statefulPrefixRegex.test(el.id)
            );
            if (hasStatefulId) return true;

            const statelessWidgetTypes = new Set(['simple-table', 'citation', 'video', 'audio']);
            const hasStatefulType = Array.from(temp.querySelectorAll('[data-widget-type]')).some(el => {
                const wType = (el.getAttribute('data-widget-type') || '').toLowerCase();
                return wType && !statelessWidgetTypes.has(wType);
            });
            if (hasStatefulType) return true;
        }

        return false;
    },

    touchRecordUpdate: (tableId, rowId) => {
        if (!tableId || !rowId) return;
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let state = AdvancedTable.getState(realTableId);
        if (!state || state.isPivot) return;

        const row = AdvancedTable.getRow(realTableId, rowId) || state.rows.find(r => r.id === rowId);
        if (row) {
            row.updatedAt = Date.now();
            AdvancedTable.setState(realTableId, state);
            
            // Forza silenziosamente l'aggiornamento visivo di chiunque stia dipendendo da questa tabella
            if (typeof AdvancedPivot !== 'undefined') AdvancedPivot.updateDependent(realTableId);
        }
    },

    updateData: async (tableId, rowId, colId, value) => {
        if (!tableId || !rowId || !colId) return;
        
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let state = AdvancedTable.getState(realTableId);
        if (!state || state.isPivot) return;

        const row = AdvancedTable.getRow(realTableId, rowId) || state.rows.find(r => r.id === rowId);
        if (!row) return;

        // Se il dato non è cambiato, non tocchiamo il DOM
        const isChanged = JSON.stringify(row.cells[colId]) !== JSON.stringify(value);
        if (!isChanged) {
            return;
        }

        let oldRowContext = JSON.parse(JSON.stringify(row));
        const oldValue = oldRowContext.cells[colId];
        row.cells[colId] = value;
        row.updatedAt = Date.now();

        // Sincronizzazione atomica immediata su virtualCells tramite ricalcolo della riga virtuale
        if (typeof AdvancedTable.buildVirtualRow === 'function') {
            const freshVRow = AdvancedTable.buildVirtualRow(realTableId, row, state);
            row.virtualCells = freshVRow.virtualCells;
        } else if (row.virtualCells) {
            row.virtualCells[colId] = value;
        }

        // Traccia lo stato modificato se la riga appartiene alla sessione attiva di Quick Peek
        if (AdvancedTable._activeRelationPeek && AdvancedTable._activeRelationPeek.targetRowId === rowId) {
            AdvancedTable._activeRelationPeek.isDirty = true;
            if (typeof AdvancedTable.updateRelationQuickPeekFooter === 'function') {
                AdvancedTable.updateRelationQuickPeekFooter();
            }
        }

        AdvancedTable.setState(realTableId, state);

        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, rowId, false, oldRowContext);
            await AdvancedAutomations.triggerCrossDB(realTableId); 

            // Se stiamo modificando una proprietà/tag nel database di sistema, propaga l'evento alle tabelle collegate
            if (realTableId === 'SYS_PROPERTIES_DB') {
                const noteId = row.cells['sys_c_note'];
                if (noteId && typeof AdvancedAutomations.triggerFromPropertyChange === 'function') {
                    await AdvancedAutomations.triggerFromPropertyChange(noteId, colId, oldValue, value);
                }
            }
        }
        
        state = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        if (typeof AdvancedPivot !== 'undefined') AdvancedPivot.updateDependent(realTableId);

        const drawer = document.getElementById('advGlobalDrawer');
        const drawerTitle = document.getElementById('advDrawerTitle');
        if (drawer && drawer.classList.contains('open') && drawerTitle && (drawerTitle.innerText.includes('Dettaglio Record') || drawerTitle.innerText.includes('Tag e Proprietà')) && AdvancedTable.activeRecordId === rowId) {
            AdvancedTable.openRecordView(tableId, rowId);
        }

        if (realTableId === 'SYS_PROPERTIES_DB' && typeof UI !== 'undefined' && typeof UI.checkAndUpdatePropertiesIcon === 'function') {
            UI.checkAndUpdatePropertiesIcon(AppState.currentNoteId);
        }
    },

    updateDateRange: async (tableId, rowId, colId, value, part) => {
        if (!tableId || !rowId || !colId) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let state = AdvancedTable.getState(realTableId);
        if (!state || state.isPivot) return;

        const row = AdvancedTable.getRow(realTableId, rowId) || state.rows.find(r => r.id === rowId);
        if (!row) return;

        let current = row.cells[colId];
        let dateObj = (typeof current === 'object' && current !== null)
            ? { start: current.start || '', end: current.end || '' }
            : { start: current || '', end: '' };

        let normalizedValue = value ? String(value).trim() : '';
        let wasAdjusted = false;

        if (normalizedValue) {
            const newValMs = new Date(normalizedValue).getTime();
            if (!isNaN(newValMs)) {
                if (part === 'start' && dateObj.end) {
                    const endMs = new Date(dateObj.end).getTime();
                    if (!isNaN(endMs) && newValMs > endMs) {
                        dateObj.end = normalizedValue;
                        wasAdjusted = true;
                    }
                } else if (part === 'end' && dateObj.start) {
                    const startMs = new Date(dateObj.start).getTime();
                    if (!isNaN(startMs) && newValMs < startMs) {
                        alert(I18n.t('adv_data.date_end_before_start_alert'));
                        normalizedValue = dateObj.start;
                        wasAdjusted = true;
                    }
                }
            }
        }

        dateObj[part] = normalizedValue;

        const isCurrentlyEmpty = !dateObj.start && !dateObj.end;
        const wasPreviouslyEmpty = !current || (typeof current === 'object' ? (!current.start && !current.end) : !String(current).trim());
        if (isCurrentlyEmpty && wasPreviouslyEmpty) {
            return;
        }

        const isChanged = wasAdjusted || JSON.stringify(row.cells[colId]) !== JSON.stringify(dateObj);
        if (!isChanged) {
            return;
        }

        let oldRowContext = JSON.parse(JSON.stringify(row));
        row.cells[colId] = dateObj;
        row.updatedAt = Date.now();

        if (typeof AdvancedTable.buildVirtualRow === 'function') {
            const freshVRow = AdvancedTable.buildVirtualRow(realTableId, row, state);
            row.virtualCells = freshVRow.virtualCells;
        } else if (row.virtualCells) {
            row.virtualCells[colId] = dateObj;
        }

        // Traccia lo stato modificato se la riga appartiene alla sessione attiva di Quick Peek
        if (AdvancedTable._activeRelationPeek && AdvancedTable._activeRelationPeek.targetRowId === rowId) {
            AdvancedTable._activeRelationPeek.isDirty = true;
            if (typeof AdvancedTable.updateRelationQuickPeekFooter === 'function') {
                AdvancedTable.updateRelationQuickPeekFooter();
            }
        }

        AdvancedTable.setState(realTableId, state);

        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, rowId, false, oldRowContext);
            await AdvancedAutomations.triggerCrossDB(realTableId);

            if (realTableId === 'SYS_PROPERTIES_DB') {
                const noteId = row.cells['sys_c_note'];
                if (noteId && typeof AdvancedAutomations.triggerFromPropertyChange === 'function') {
                    await AdvancedAutomations.triggerFromPropertyChange(noteId, colId, oldRowContext.cells[colId], dateObj);
                }
            }
        }

        state = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        if (typeof AdvancedPivot !== 'undefined') AdvancedPivot.updateDependent(realTableId);

        const drawer = document.getElementById('advGlobalDrawer');
        const drawerTitle = document.getElementById('advDrawerTitle');
        if (drawer && drawer.classList.contains('open') && drawerTitle && (drawerTitle.innerText.includes('Dettaglio Record') || drawerTitle.innerText.includes('Tag e Proprietà')) && AdvancedTable.activeRecordId === rowId) {
            AdvancedTable.openRecordView(tableId, rowId);
        }

        if (realTableId === 'SYS_PROPERTIES_DB' && typeof UI !== 'undefined' && typeof UI.checkAndUpdatePropertiesIcon === 'function') {
            UI.checkAndUpdatePropertiesIcon(AppState.currentNoteId);
        }
    },

    addRow: async (e, tableId) => {
        if (e) e.stopPropagation();
        if (!tableId) return;
        
        // GUARDIA CENTRALE: Blocco inserimento manuale righe sullo Shadow Database
        if (AdvancedTable.isSystemDatabaseProtected(tableId)) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let state = AdvancedTable.getState(realTableId);
        if (!state || state.isPivot) return;

        const now = Date.now();
        const newRow = { id: 'r' + Store.generateId(), createdAt: now, updatedAt: now, cells: {} };
        
        state.columns.forEach(c => {
            if (c.type === 'autoincrement') {
                newRow.cells[c.id] = AdvancedTable.generateAutoIncrementValue(c, state);
            } else if (c.type === 'checkbox') {
                newRow.cells[c.id] = false;
            } else if (c.type === 'multi-select' || c.type === 'relation') {
                newRow.cells[c.id] = [];
            } else {
                newRow.cells[c.id] = '';
            }
        });
        state.rows.push(newRow);

        // Aggiorna l'indice hash O(1) in memoria
        if (AdvancedTable._rowIndices && AdvancedTable._rowIndices.has(realTableId)) {
            AdvancedTable._rowIndices.get(realTableId).set(newRow.id, newRow);
        }

        const freshVRow = AdvancedTable.buildVirtualRow(realTableId, newRow, state);
        newRow.virtualCells = freshVRow.virtualCells;
        AdvancedTable.setState(realTableId, state);

        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, newRow.id, true);
            await AdvancedAutomations.triggerCrossDB(realTableId);
        }

        state = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        // APERTURA REATTIVA IMMEDIATA: Apre direttamente il drawer per compilare il record
        AdvancedTable.openRecordView(tableId, newRow.id);
    },

    // =========================================================================
    // DUPLICAZIONE RECORD CON UN CLICK (CLONE ROW)
    // Gestione differenziale: duplicazione fedele per note semplici; avviso trasparente
    // con azzeramento del campo per note contenenti sotto-note o widget complessi.
    // =========================================================================
    duplicateRecord: async (tableId, rowId) => {
        if (!tableId || !rowId) return;

        // GUARDIA CENTRALE: Blocco duplicazione righe sullo Shadow Database
        if (AdvancedTable.isSystemDatabaseProtected(tableId)) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        let state = AdvancedTable.getState(realTableId);
        if (!state || !Array.isArray(state.rows)) return;

        const srcIdx = state.rows.findIndex(r => r.id === rowId);
        if (srcIdx === -1) return;
        const sourceRow = state.rows[srcIdx];

        // 1. ISPEZIONE PREVENTIVA DELLE NOTE COLLEGATE
        const recordNoteCols = state.columns.filter(c => c.type === 'record_note');
        const complexNotesFound = [];

        recordNoteCols.forEach(c => {
            const oldNoteId = sourceRow.cells ? sourceRow.cells[c.id] : null;
            if (oldNoteId && AdvancedTable._isNoteComplexForDuplication(oldNoteId)) {
                const oldNote = Store.getNote(oldNoteId);
                const titleStr = oldNote ? (oldNote.title || I18n.t('editor.untitled')) : I18n.t('editor.untitled');
                complexNotesFound.push({ colId: c.id, colName: c.name, noteTitle: titleStr });
            }
        });

        // Se sono presenti note complesse, avvisa chiaramente l'utente
        if (complexNotesFound.length > 0) {
            const namesList = complexNotesFound.map(item => `"${item.noteTitle}" (${item.colName})`).join(', ');
            const confirmMsg = (typeof I18n !== 'undefined' && typeof I18n.t === 'function')
                ? I18n.t('table.duplicate_complex_note_warning', { names: namesList })
                : `Attenzione: La pagina collegata a questo record [${namesList}] contiene elementi complessi (database, diari, codice o sotto-note) che non possono essere duplicati automaticamente.\n\nSe prosegui, il record verrà duplicato ma il collegamento alla pagina complessa non verrà clonato nel nuovo record (il campo rimarrà vuoto, preservando la pagina originale).\n\nVuoi procedere con la duplicazione?`;

            if (!confirm(confirmMsg)) {
                return;
            }
        }

        const now = Date.now();
        const newRowId = 'r' + Store.generateId();

        const clonedCells = JSON.parse(JSON.stringify(sourceRow.cells || {}));

        // GESTIONE AUTOINCREMENT NELLA DUPLICAZIONE: Assegna un nuovo ID univoco progressivo!
        state.columns.filter(c => c.type === 'autoincrement').forEach(c => {
            clonedCells[c.id] = AdvancedTable.generateAutoIncrementValue(c, state);
        });

        // 2. CLONAZIONE DELLE CELLE RECORD NOTE
        recordNoteCols.forEach(c => {
            const oldNoteId = clonedCells[c.id];
            const isComplex = complexNotesFound.some(item => item.colId === c.id);

            if (isComplex) {
                // Per le note complesse approvate dall'utente, il campo viene lasciato vuoto nel nuovo record
                clonedCells[c.id] = '';
            } else if (oldNoteId && typeof Store !== 'undefined') {
                // Per le note semplici (testo, checklist, immagini, tabelle semplici, citazioni live): clonazione sicura con rigenerazione ID interni
                const oldNote = Store.getNote(oldNoteId);
                const freshNoteId = Store.generateId();
                const nowStr = new Date().toISOString();
                const initialRevId = Store.generateId();

                const newTitle = oldNote ? (oldNote.title || '') : '';
                const newContent = oldNote
                    ? AdvancedTable._cloneSimpleNoteContent(oldNote.content, oldNoteId, freshNoteId)
                    : '<p><br></p>';

                const clonedNote = {
                    id: freshNoteId,
                    parentId: (oldNote && oldNote.parentId) ? oldNote.parentId : (AppState.currentNoteId || null),
                    title: newTitle,
                    content: newContent,
                    isMarked: false,
                    expanded: true,
                    createdAt: nowStr,
                    updatedAt: nowStr,
                    revId: initialRevId,
                    _baseRevId: initialRevId,
                    _isDraft: true,
                    _isDirty: true,
                    isRecordNote: true,
                    linkedTableId: realTableId,
                    linkedRowId: newRowId
                };
                AppState.notes.push(clonedNote);

                if (typeof AdvancedTable.syncSystemPropertiesRow === 'function') {
                    AdvancedTable.syncSystemPropertiesRow(freshNoteId);
                    // Copia fedele dei tag e delle proprietà di pagina per la nuova nota in SYS_PROPERTIES_DB
                    const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
                    if (propsDb && Array.isArray(propsDb.rows)) {
                        const oldSysRow = propsDb.rows.find(r => r && r.cells && r.cells['sys_c_note'] === oldNoteId);
                        const newSysRow = propsDb.rows.find(r => r && r.cells && r.cells['sys_c_note'] === freshNoteId);
                        if (oldSysRow && newSysRow) {
                            newSysRow.cells = JSON.parse(JSON.stringify(oldSysRow.cells));
                            newSysRow.cells['sys_c_note'] = freshNoteId;
                            newSysRow.updatedAt = Date.now();
                        }
                    }
                }
                clonedCells[c.id] = freshNoteId;
            } else {
                clonedCells[c.id] = '';
            }
        });

        const newRow = {
            id: newRowId,
            createdAt: now,
            updatedAt: now,
            cells: clonedCells,
            color: sourceRow.color || 'none',
            opacity: sourceRow.opacity !== undefined ? sourceRow.opacity : '100'
        };

        // Inserimento della riga duplicata subito sotto quella di partenza
        state.rows.splice(srcIdx + 1, 0, newRow);

        // Aggiorna l'indice hash O(1) in memoria
        if (AdvancedTable._rowIndices && AdvancedTable._rowIndices.has(realTableId)) {
            AdvancedTable._rowIndices.get(realTableId).set(newRowId, newRow);
        }

        const freshVRow = AdvancedTable.buildVirtualRow(realTableId, newRow, state);
        newRow.virtualCells = freshVRow.virtualCells;
        AdvancedTable.setState(realTableId, state);

        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, newRow.id, true);
            await AdvancedAutomations.triggerCrossDB(realTableId);
        }

        state = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        AdvancedTable.openRecordView(tableId, newRowId, null, true);

        if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
            UI.showToast(I18n.t('adv_data.record_duplicated_toast'), "success");
        }
    },

    _cascadeDeleteRecordReferences: (sourceDbId, deletedRowIdsSet) => {
        if (!sourceDbId || !deletedRowIdsSet || deletedRowIdsSet.size === 0 || !AppState.databases) return;

        AppState.getRelationalDatabaseIds().forEach(otherDbId => {
            const otherState = AppState.databases[otherDbId];
            if (!otherState || !Array.isArray(otherState.columns) || !Array.isArray(otherState.rows)) return;

            const relCols = otherState.columns.filter(c => c.type === 'relation' && c.targetTableId === sourceDbId);
            if (relCols.length === 0) return;

            let dbChanged = false;

            otherState.rows.forEach(r => {
                if (!r || !r.cells) return;

                relCols.forEach(col => {
                    let val = r.cells[col.id];
                    if (val === undefined || val === null || val === '') return;

                    if (Array.isArray(val)) {
                        const originalLen = val.length;
                        const filtered = val.filter(id => !deletedRowIdsSet.has(id));
                        if (filtered.length !== originalLen) {
                            r.cells[col.id] = filtered;
                            r.updatedAt = Date.now();
                            dbChanged = true;
                        }
                    } else if (deletedRowIdsSet.has(val)) {
                        r.cells[col.id] = '';
                        r.updatedAt = Date.now();
                        dbChanged = true;
                    }
                });
            });

            if (dbChanged) {
                AdvancedTable.setState(otherDbId, otherState);
                if (otherDbId !== sourceDbId) {
                    AdvancedTable.updateDependentViews(otherDbId);
                }
            }
        });
    },

    deleteRecord: (tableId, rowId) => {
        // GUARDIA CENTRALE: Blocco eliminazione riga sullo Shadow Database
        if (AdvancedTable.isSystemDatabaseProtected(tableId)) return;

        if (!confirm(I18n.t('adv_data.confirm_delete_record'))) return;
        
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        let state = AdvancedTable.getState(realTableId);
        if(!state) return;

        const row = AdvancedTable.getRow(realTableId, rowId) || state.rows.find(r => r.id === rowId);
        const deletedIdsSet = new Set([rowId]);
        if (row) {
            const nowTime = Date.now();
            state.columns.filter(c => c.type === 'record_note').forEach(c => {
                const noteId = row.cells[c.id];
                if (noteId && typeof Store !== 'undefined' && !AdvancedTable._isRecordNoteReferencedElsewhere(noteId, realTableId, deletedIdsSet)) {
                    const linkedNote = Store.getNote(noteId);
                    if (linkedNote) {
                        linkedNote.deletedAt = nowTime;
                        linkedNote._isDirty = true;
                    }
                }
            });
        }

        state.rows = state.rows.filter(r => r.id !== rowId);
        if (state.selectedRows) {
            state.selectedRows = state.selectedRows.filter(id => id !== rowId);
        }

        // Rimuove la chiave dall'indice hash O(1)
        if (AdvancedTable._rowIndices && AdvancedTable._rowIndices.has(realTableId)) {
            AdvancedTable._rowIndices.get(realTableId).delete(rowId);
        }

        // Pulizia referenziale delle relazioni orfane in tutti i database
        AdvancedTable._cascadeDeleteRecordReferences(realTableId, deletedIdsSet);

        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();
        
        if (typeof UI !== 'undefined' && typeof UI.closeDrawer !== 'undefined') UI.closeDrawer();
    },

    createRecordAtDate: async (tableId, timestampMs, dateColIdOverride = null, groupColId = null, groupValue = null) => {
        if (!tableId) return;

        // GUARDIA CENTRALE: Blocco inserimento righe da data (Calendario / Timeline) sullo Shadow Database
        if (AdvancedTable.isSystemDatabaseProtected(tableId)) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let sourceState = AdvancedTable.getState(realTableId);
        let viewState = AdvancedTable.getState(tableId); 

        if (!sourceState || sourceState.isPivot) return;
        if (isNaN(timestampMs)) return;

        const dateColId = dateColIdOverride || (viewState ? (viewState.calendarDateCol || viewState.timelineDateCol) : null) || sourceState.columns.find(c => c.type === 'date' || c.type === 'datetime')?.id;
        
        if (!dateColId) {
            AdvancedTable.addRow(null, tableId);
            return;
        }

        const col = sourceState.columns.find(c => c.id === dateColId);
        if (!col) return;
        
        const d = new Date(timestampMs);
        const yyyy = d.getFullYear();
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const dd = String(d.getDate()).padStart(2, '0');
        const hh = String(d.getHours()).padStart(2, '0');
        const mins = String(d.getMinutes()).padStart(2, '0');
        
        const localISODate = `${yyyy}-${mm}-${dd}`;
        const localISOTime = `${localISODate}T${hh}:${mins}`;

        let startVal = col.type === 'datetime' ? localISOTime : localISODate;
        let endVal = startVal;

        if (col.hasEndDate) {
            if (col.type === 'datetime') {
                const dEnd = new Date(timestampMs + 3600000); 
                const ehh = String(dEnd.getHours()).padStart(2, '0');
                const emins = String(dEnd.getMinutes()).padStart(2, '0');
                const eyyyy = dEnd.getFullYear();
                const emm = String(dEnd.getMonth() + 1).padStart(2, '0');
                const edd = String(dEnd.getDate()).padStart(2, '0');
                endVal = `${eyyyy}-${emm}-${edd}T${ehh}:${emins}`;
            } else {
                const dEnd = new Date(timestampMs + 86400000);
                const eyyyy = dEnd.getFullYear();
                const emm = String(dEnd.getMonth() + 1).padStart(2, '0');
                const edd = String(dEnd.getDate()).padStart(2, '0');
                endVal = `${eyyyy}-${emm}-${edd}`;
            }
        }
        
        const now = Date.now();
        const newRow = { id: 'r' + Store.generateId(), createdAt: now, updatedAt: now, cells: {} };

        sourceState.columns.forEach(c => {
            if (c.type === 'autoincrement') {
                newRow.cells[c.id] = AdvancedTable.generateAutoIncrementValue(c, sourceState);
            } else if (c.id === dateColId) {
                newRow.cells[c.id] = col.hasEndDate ? {start: startVal, end: endVal} : startVal;
            } else if (groupColId && c.id === groupColId) {
                if (c.type === 'multi-select' || c.type === 'relation') {
                    newRow.cells[c.id] = groupValue ? [groupValue] : [];
                } else {
                    newRow.cells[c.id] = groupValue || '';
                }
            } else if (c.type === 'checkbox') {
                newRow.cells[c.id] = false;
            } else if (c.type === 'multi-select' || c.type === 'relation') {
                newRow.cells[c.id] = [];
            } else {
                newRow.cells[c.id] = '';
            }
        });
        
        sourceState.rows.push(newRow);

        if (AdvancedTable._rowIndices && AdvancedTable._rowIndices.has(realTableId)) {
            AdvancedTable._rowIndices.get(realTableId).set(newRow.id, newRow);
        }

        const freshVRow = AdvancedTable.buildVirtualRow(realTableId, newRow, sourceState);
        newRow.virtualCells = freshVRow.virtualCells;
        AdvancedTable.setState(realTableId, sourceState);

        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, newRow.id, true);
            await AdvancedAutomations.triggerCrossDB(realTableId);
        }

        sourceState = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, sourceState);
        Store.triggerAutoSave();
        
        AdvancedTable.updateDependentViews(realTableId);
        AdvancedTable.openRecordView(tableId, newRow.id);
    },

    toggleRowSelection: (tableId, rowId, isChecked) => {
        if (!tableId) return;
        let viewState = AdvancedTable.getState(tableId);
        if (!viewState || viewState.isPivot) return;

        if (!viewState.selectedRows) viewState.selectedRows = [];

        if (isChecked) {
            if (!viewState.selectedRows.includes(rowId)) viewState.selectedRows.push(rowId);
        } else {
            viewState.selectedRows = viewState.selectedRows.filter(id => id !== rowId);
        }

        AdvancedTable.setState(tableId, viewState);
        AdvancedTable.renderTable(tableId);
    },

    selectAllVisibleRows: (tableId) => {
        if (!tableId) return;
        let viewState = AdvancedTable.getState(tableId);
        if (!viewState || viewState.isPivot) return;

        const tableWrapper = document.getElementById(tableId);
        if (!tableWrapper) return;

        const trs = tableWrapper.querySelectorAll('tbody tr[data-row-id]');
        const visibleIds = Array.from(trs).map(tr => tr.getAttribute('data-row-id')).filter(Boolean);
        if (visibleIds.length === 0) return;

        if (!viewState.selectedRows) viewState.selectedRows = [];
        const currentSet = new Set(viewState.selectedRows);
        visibleIds.forEach(id => currentSet.add(id));
        viewState.selectedRows = Array.from(currentSet);

        AdvancedTable.setState(tableId, viewState);
        AdvancedTable.renderTable(tableId);
    },

    clearSelectedRows: (tableId) => {
        if (!tableId) return;
        let viewState = AdvancedTable.getState(tableId);
        if (!viewState || viewState.isPivot) return;

        viewState.selectedRows = [];

        const globalSelector = document.getElementById('adv-global-row-selector');
        if (globalSelector) {
            globalSelector.classList.remove('selected');
            const cb = globalSelector.querySelector('input');
            if (cb) cb.checked = false;
        }

        AdvancedTable.setState(tableId, viewState);
        AdvancedTable.renderTable(tableId);
    },

    deleteSelectedRows: (tableId, force = false) => {
        if (!tableId) return;

        // GUARDIA CENTRALE: Blocco eliminazione massiva righe sullo Shadow Database
        if (AdvancedTable.isSystemDatabaseProtected(tableId)) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let state = AdvancedTable.getState(realTableId);
        let viewState = AdvancedTable.getState(tableId);
        
        if (!state || !viewState || state.isPivot) return;
        if (!viewState.selectedRows || viewState.selectedRows.length === 0) return;

        // Filtra eventuali ID stale non più presenti in state.rows
        const existingIdsSet = new Set((state.rows || []).map(r => r.id));
        const validSelectedIds = viewState.selectedRows.filter(id => existingIdsSet.has(id));
        if (validSelectedIds.length === 0) {
            viewState.selectedRows = [];
            AdvancedTable.setState(tableId, viewState);
            AdvancedTable.renderTable(tableId);
            return;
        }

        const count = validSelectedIds.length;
        const confirmMessage = count === 1
            ? I18n.t('table.delete_confirm_single')
            : I18n.t('table.delete_confirm_plural', { count: count });

        if (!force && !confirm(confirmMessage)) return;

        const deletedIdsSet = new Set(validSelectedIds);

        // FIX TRANSAZIONALITÀ: Soft-Delete (Cestino) delle pagine collegate solo se non referenziate altrove
        const nowTime = Date.now();
        state.columns.filter(c => c.type === 'record_note').forEach(c => {
            validSelectedIds.forEach(rowId => {
                const row = AdvancedTable.getRow(realTableId, rowId) || state.rows.find(r => r.id === rowId);
                if (row && row.cells[c.id] && typeof Store !== 'undefined') {
                    const noteId = row.cells[c.id];
                    if (!AdvancedTable._isRecordNoteReferencedElsewhere(noteId, realTableId, deletedIdsSet)) {
                        const linkedNote = Store.getNote(noteId);
                        if (linkedNote) {
                            linkedNote.deletedAt = nowTime;
                            linkedNote._isDirty = true;
                        }
                    }
                }
            });
        });

        state.rows = state.rows.filter(r => !deletedIdsSet.has(r.id));
        viewState.selectedRows = [];

        if (AdvancedTable._rowIndices && AdvancedTable._rowIndices.has(realTableId)) {
            deletedIdsSet.forEach(id => AdvancedTable._rowIndices.get(realTableId).delete(id));
        }

        AdvancedTable._cascadeDeleteRecordReferences(realTableId, deletedIdsSet);

        // Reset del selettore fluttuante globale
        const globalSelector = document.getElementById('adv-global-row-selector');
        if (globalSelector) {
            globalSelector.classList.remove('selected');
            const cb = globalSelector.querySelector('input');
            if (cb) cb.checked = false;
        }

        AdvancedTable.setState(realTableId, state);
        if (realTableId !== tableId) AdvancedTable.setState(tableId, viewState);
        
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
            const toastMsg = count === 1 ? I18n.t('table.row_deleted_single') : I18n.t('table.row_deleted_plural', { count: count });
            UI.showToast(toastMsg, "warning");
        }
    },

    addColumn: (tableId, type) => {
        if (!tableId) return;
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        let state = AdvancedTable.getState(realTableId);
        if (!state) return;
        
        const newColId = 'c_' + Store.generateId();

        const typeNames = {
            'text': I18n.t('adv_col_menu.type_text'),
            'number': I18n.t('adv_col_menu.type_number'),
            'autoincrement': I18n.t('adv_col_menu.type_autoincrement') || "ID",
            'select': I18n.t('adv_col_menu.type_select'),
            'multi-select': I18n.t('adv_col_menu.type_multi_select'),
            'date': I18n.t('adv_col_menu.type_date'),
            'datetime': I18n.t('adv_col_menu.type_datetime'),
            'time': I18n.t('adv_col_menu.type_time'),
            'checkbox': I18n.t('adv_col_menu.type_checkbox'),
            'formula': I18n.t('adv_col_menu.type_formula'),
            'relation': I18n.t('adv_col_menu.type_relation'),
            'rollup': I18n.t('adv_col_menu.type_rollup'),
            'url': I18n.t('adv_col_menu.type_url'),
            'created_time': I18n.t('adv_col_menu.type_created_time'),
            'last_edited_time': I18n.t('adv_col_menu.type_last_edited_time'),
            'record_note': I18n.t('adv_col_menu.type_record_note'),
            'note_link': I18n.t('adv_col_menu.type_note_link'),
            'button': I18n.t('adv_col_menu.type_button')
        };
        let colName = typeNames[type] || I18n.t('adv_data.default_new_column');
        const existingNames = new Set((state.columns || []).map(c => String(c.name || '').trim().toLowerCase()));
        if (existingNames.has(colName.trim().toLowerCase())) {
            let suffix = 2;
            while (existingNames.has(`${colName} ${suffix}`.trim().toLowerCase())) {
                suffix++;
            }
            colName = `${colName} ${suffix}`;
        }

        const newCol = { id: newColId, name: colName, type: type, width: 150 };
        
        if (type === 'autoincrement') {
            newCol.prefix = '@';
            newCol.digits = 0;
            newCol.width = 110;
        } else if (type === 'button') {
            newCol.buttonLabel = I18n.t('adv_data.default_button_run');
            newCol.buttonColor = '#2563eb';
            newCol.buttonIcon = typeof Icons !== 'undefined' ? Icons.play : '▶';
            newCol.requireConfirm = false;
            newCol.actionBlocks = [];
        }
        if (state.isPivot && type === 'formula') newCol.isViewFormula = true;

        state.columns.push(newCol);

        // BACKFILL DELLE RIGHE ESISTENTI
        if (!state.isPivot) {
            state.rows.forEach(r => {
                if (type === 'autoincrement') {
                    r.cells[newColId] = AdvancedTable.generateAutoIncrementValue(newCol, state);
                } else if (type === 'checkbox') {
                    r.cells[newColId] = false;
                } else if (type === 'multi-select' || type === 'relation') {
                    r.cells[newColId] = [];
                } else {
                    r.cells[newColId] = '';
                }
                if (r.virtualCells) r.virtualCells[newColId] = r.cells[newColId];
            });
        }

        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();
        AdvancedTable.closeDropdowns(true);

        if (realTableId === 'SYS_PROPERTIES_DB' && AdvancedTable.activeRecordId) {
            AdvancedTable.openRecordView(tableId, AdvancedTable.activeRecordId);
        }

        if (type === 'relation') {
            AdvancedTable.openRelationConfig(realTableId, newColId);
        } else if (type === 'rollup') {
            AdvancedTable.openRollupConfig(realTableId, newColId);
        } else if (type === 'formula') {
            AdvancedTable.editFormula(realTableId, newColId);
        } else if (type === 'button') {
            AdvancedTable.openButtonColConfig(realTableId, newColId);
        } else {
            // Apertura differita del menu colonna con focus e selezione immediata del nome
            // (dopo il ciclo sincrono di chiusura menu di UI.Menu)
            setTimeout(() => {
                if (typeof AdvancedTableColumnMenus === 'undefined') return;

                let targetAnchorId = `adv-th-${tableId}-${newColId}`;
                if (!document.getElementById(targetAnchorId)) {
                    const drawerPropEl = document.getElementById(`drawer-prop-${newColId}`);
                    if (drawerPropEl) {
                        const hiddenDetails = drawerPropEl.closest('.adv-hidden-fields-details');
                        if (hiddenDetails && !hiddenDetails.hasAttribute('open')) {
                            hiddenDetails.setAttribute('open', 'true');
                        }
                        targetAnchorId = drawerPropEl.id;
                    } else if (document.getElementById(`adv-th-add-${tableId}`)) {
                        targetAnchorId = `adv-th-add-${tableId}`;
                    } else if (document.getElementById(`adv-opt-btn-${tableId}`)) {
                        targetAnchorId = `adv-opt-btn-${tableId}`;
                    }
                }

                if (document.getElementById(targetAnchorId)) {
                    AdvancedTableColumnMenus.openColMenu(null, tableId, newColId, true, targetAnchorId);
                }
            }, 30);
        }
    },

    restoreHiddenColInView: (tableId, colId) => {
        if (!tableId) return;
        let state = AdvancedTable.getState(tableId);
        if (!state || !state.isPivot) return;

        const col = state.columns.find(c => c.id === colId);
        if (col) {
            col.hidden = false;
            AdvancedTable.setState(tableId, state);
            AdvancedTable.renderTable(tableId);
            Store.triggerAutoSave();
            AdvancedTable.closeDropdowns(true);
        }
    },

    forceRecalculate: async (tableId, silent = false) => {
        if (!tableId) return;
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId) return;

        if ((AppState.workspaceHandle || AppState.storageMode === 'idb') && typeof Store.readDatabaseFromDisk === 'function') {
            const freshState = await Store.readDatabaseFromDisk(realTableId);
            if (freshState) {
                AppState.databases[realTableId] = freshState;
                const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";
                Store._diskHashes.databases[realTableId] = Store._hashObj(freshState, cryptoPrefix);
            }
        }

        AdvancedTable.invalidateRowIndex(realTableId);
        AdvancedTable.updateDependentViews(realTableId);
        if (typeof AdvancedPivot !== 'undefined') AdvancedPivot.updateDependent(realTableId);

        if (!silent && typeof UI !== 'undefined' && UI.showToast) {
            UI.showToast(I18n.t('adv_data.table_reloaded_toast'), "info");
        }
    },

    changePage: (tableId, delta) => {
        if (!tableId) return;
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        if (!state.currentPage) state.currentPage = 1;

        const pageBtnBefore = document.getElementById(`adv-page-btn-${tableId}`);
        const footerBefore = pageBtnBefore ? pageBtnBefore.closest('.adv-table-footer-controls') : null;
        const oldTop = footerBefore ? footerBefore.getBoundingClientRect().top : null;
        const scrollArea = document.getElementById('editorScrollContent') || document.querySelector('.editor-scroll-content');

        state.currentPage += delta;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);

        if (oldTop !== null && scrollArea) {
            const pageBtnAfter = document.getElementById(`adv-page-btn-${tableId}`);
            const footerAfter = pageBtnAfter ? pageBtnAfter.closest('.adv-table-footer-controls') : null;
            if (footerAfter) {
                const diffY = footerAfter.getBoundingClientRect().top - oldTop;
                if (diffY !== 0) {
                    scrollArea.scrollTop += diffY;
                }
            }
        }
    },

    togglePageSizeMenu: (e, tableId) => {
        e.stopPropagation();
        AdvancedTable.closeDropdowns(true);
        if (!tableId) return;
        const state = AdvancedTable.getState(tableId);
        if (!state) return;

        const dropdown = document.createElement('div');
        dropdown.className = 'adv-dropdown';
        dropdown.id = 'advPageSizeDropdown';

        dropdown.onmousedown = (ev) => ev.stopPropagation();
        dropdown.onclick = (ev) => ev.stopPropagation();

        const opts = [
            { val: 10, label: I18n.t('adv_data.rows_per_page_10') },
            { val: 25, label: I18n.t('adv_data.rows_per_page_25') },
            { val: 50, label: I18n.t('adv_data.rows_per_page_50') },
            { val: 100, label: I18n.t('adv_data.rows_per_page_100') },
            { val: 200, label: I18n.t('adv_data.rows_per_page_200') }
        ];

        let html = `<div class="adv-dropdown-title">${I18n.t('adv_data.rows_per_page_title')}</div>`;
        opts.forEach(opt => {
            let isActive = (state.pageSize || 25) == opt.val;
            html += `<div class="adv-dropdown-item ${isActive ? 'active' : ''}" onclick="AdvancedTable.setPageSize('${tableId}', '${opt.val}')">
                        <span>${opt.label}</span>
                     </div>`;
        });

        dropdown.innerHTML = html;
        document.body.appendChild(dropdown);
        AdvancedTable._positionDropdown(dropdown, e.currentTarget.id);
    },

    setPageSize: (tableId, size) => {
        if (!tableId) return;
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        let parsed = parseInt(size, 10);
        if (isNaN(parsed) || parsed <= 0) parsed = 25;
        if (parsed > 200) parsed = 200;
        state.pageSize = parsed;
        state.currentPage = 1;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
        AdvancedTable.closeDropdowns(true);
        Store.triggerAutoSave();
    }
});