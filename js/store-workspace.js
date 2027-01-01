/**
 * js/store-workspace.js
 * Sottomodulo di Store: I/O File System Access API, Concorrenza e Sincronizzazione Workspace.
 * Responsabilità:
 * 1. File System Access API: Apertura, creazione e navigazione cartelle fisiche (openWorkspace, createWorkspace).
 * 2. Scritture Atomiche Protette: Stream di swap sicuri con gestione abort() automatico (_safeWriteFile).
 * 3. 3-Way Field-Level Merge: Fusione concorrente non distruttiva a livello di singola cella per RDBMS e Diari (_mergeDatabaseStates).
 * 4. Concorrenza Ottimistica Note: Verifica dei Revision Token (revId) e rilevamento conflitti concorrenti (handleNoteConflict).
 * 5. JIT Component Sync: Riconciliazione in lettura al volo per database e frammenti da disco o IndexedDB (syncWidgetsForNote, syncNoteFromDisk, readDatabaseFromDisk).
 * 6. Gestione Asset Fisici & GC su Richiesta: Streaming di immagini/audio e potatura directory (_loadAssetsIntoRAM, executePhysicalGarbageCollection).
 * 7. BroadcastChannel Multi-Scheda: Sincronizzazione in tempo reale isolata per workspaceId operante sia su disco che su IndexedDB.
 * Scrittura concorrente controllata in batch con notifica di progresso in tempo reale.
 * Preservazione dello stato di visualizzazione locale (expanded, _tocCollapsed, _lastScroll) nel sync multi-scheda e JIT.
 * PERF LAZY ASSETS LOADING: Apertura workspace istantanea (<50ms) con zero blob caricati in RAM all'avvio e revoca pulita ObjectURL.
 * FEAT PHYSICAL DELETION FEEDBACK: Monitoraggio ed emissione del progresso reale su disco durante l'eliminazione fisica dei file.
 * FEAT INTELLIGENT WORKSPACE RECONNECT: Riconoscimento contestuale tra nuovo workspace da zero e salvataggio/ricollegamento
 * di sessione esistente su cartella di lavoro, eliminando avvisi allarmistici fuorvianti.
 * FEAT DUAL STORAGE ENGINE (IDB & FSAA): Supporto trasparente per il salvataggio di asset e note sia su disco sia in IndexedDB.
 * Azzeramento completo dello storico multi-nota (Editor.clearAllHistory) al cambio/creazione Workspace su disco e invalidazione su sync multi-scheda (BroadcastChannel).
 * FIX DATA SAFETY (#1, #3, #6, A21, A22, A25): openWorkspace esegue rollback completo se cartella/password non valide prima di azzerare stato e crash_recovery;
 * _decryptAndProcess valida la struttura del backup (_isValidBackupPayload) rifiutando JSON estranei ({}, Schema, Modpack);
 * riconoscimento cifratura V1/V2 tramite CryptoUtils.isEncrypted(); createWorkspace copia in assets/ eventuali asset ripristinati in RAM da Store._lastImportedAssets.
 * FIX A21 & A07b: _isValidBackupPayload rifiuta array vuoto []; saveToFile restituisce esito booleano (true/false) per propagare eventuali errori di scrittura ai chiamanti.
 */

Object.assign(Store, {

    // Scrittura sicura con gestione atomica dello stream di swap e abort in caso di eccezione
    _safeWriteFile: async (dirHandle, fileName, textContent) => {
        if (typeof textContent !== 'string') {
            throw new Error(`Payload di scrittura non valido per ${fileName}: attesa stringa.`);
        }
        const fileHandle = await dirHandle.getFileHandle(fileName, { create: true });
        const writable = await fileHandle.createWritable({ keepExistingData: false });
        try {
            await writable.write(textContent);
            await writable.close();
        } catch (err) {
            try {
                await writable.abort();
            } catch (_) {}
            throw err;
        }
    },

    saveAsset: async (file, typePrefix) => {
        // 1. MODALITÀ BROWSER (IndexedDB)
        if (AppState.storageMode === 'idb' && AppState.workspaceId) {
            try {
                const ext = file.name.split('.').pop();
                const fileName = `${typePrefix}_${Store.generateId()}.${ext}`;
                await Store.idbSaveAsset(AppState.workspaceId, fileName, file, file.type);

                const url = URL.createObjectURL(file);
                if (typePrefix === 'img') Editor.imageCache[fileName] = url;
                if (typePrefix === 'aud') Editor.audioCache[fileName] = url;

                return fileName;
            } catch (e) {
                console.error("Errore salvataggio asset in IndexedDB:", e);
                alert(I18n.t('store_workspace.alert_error_saving_browser_asset'));
                return null;
            }
        }

        // 2. MODALITÀ CARTELLA PC (FSAA) - Nessun tocco ad IndexedDB
        if (!AppState.assetsHandle) {
            alert(I18n.t('store_workspace.alert_need_workspace_assets'));
            return null;
        }
        try {
            const ext = file.name.split('.').pop();
            const fileName = `${typePrefix}_${Store.generateId()}.${ext}`;
            const fileHandle = await AppState.assetsHandle.getFileHandle(fileName, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(file);
            await writable.close();
            
            const url = URL.createObjectURL(file);
            if (typePrefix === 'img') Editor.imageCache[fileName] = url;
            if (typePrefix === 'aud') Editor.audioCache[fileName] = url;
            
            return fileName;
        } catch (e) {
            console.error("Errore salvataggio asset su disco:", e);
            alert(I18n.t('store_workspace.alert_error_saving_disk_asset'));
            return null;
        }
    },

    // Azzeramento cache di sessione all'avvio con revoca pulita dei blob precedenti: nessun precaricamento preventivo in RAM
    _loadAssetsIntoRAM: async () => {
        if (Editor.imageCache) {
            Object.values(Editor.imageCache).forEach(url => {
                try { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); } catch (_) {}
            });
        }
        if (Editor.audioCache) {
            Object.values(Editor.audioCache).forEach(url => {
                try { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); } catch (_) {}
            });
        }
        Editor.imageCache = {}; 
        Editor.audioCache = {};
    },

    executePhysicalGarbageCollection: async (onProgress = null) => {
        // In modalità IDB, delega al salvataggio differenziale su IndexedDB
        if (AppState.storageMode === 'idb') {
            await Store.saveToIndexedDB();
            return;
        }

        // Reset del flag di richiesta GC fisica per storage su disco
        Store._needsPhysicalGC = false;

        if (!AppState.workspaceHandle) return;

        const { activeDbIds, activeImageIds, activeAudioIds, validNoteIds } = Store.scanActiveEntities();

        if (AppState.assetsHandle) {
            try {
                for await (const entry of AppState.assetsHandle.values()) {
                    if (entry.kind === 'file') {
                        if (entry.name.startsWith('img_') && !activeImageIds.has(entry.name)) {
                            await AppState.assetsHandle.removeEntry(entry.name);
                            if (Editor.imageCache[entry.name]) { 
                                URL.revokeObjectURL(Editor.imageCache[entry.name]); 
                                delete Editor.imageCache[entry.name]; 
                            }
                        } else if (entry.name.startsWith('aud_') && !activeAudioIds.has(entry.name)) {
                            await AppState.assetsHandle.removeEntry(entry.name);
                            if (Editor.audioCache[entry.name]) { 
                                URL.revokeObjectURL(Editor.audioCache[entry.name]); 
                                delete Editor.audioCache[entry.name]; 
                            }
                        }
                    }
                }
            } catch (e) {}
        }

        try {
            const notesDir = await AppState.workspaceHandle.getDirectoryHandle('notes', { create: false });
            
            // 1. Censimento preventivo dei file di note da eliminare fisicamente dal disco
            const notesToDelete = [];
            for await (const entry of notesDir.values()) {
                if (entry.kind === 'file' && entry.name.endsWith('.json')) {
                    const noteId = entry.name.replace('.json', '');
                    if (!validNoteIds.has(noteId)) {
                        notesToDelete.push(entry.name);
                    }
                }
            }

            const totalNotesToDelete = notesToDelete.length;
            let currentNoteDeleted = 0;

            for (const fileName of notesToDelete) {
                const noteId = fileName.replace('.json', '');
                await notesDir.removeEntry(fileName);
                delete Store._diskHashes.notes[noteId];
                currentNoteDeleted++;

                if (onProgress) {
                    onProgress({
                        phase: 'deleting_notes',
                        current: currentNoteDeleted,
                        total: totalNotesToDelete,
                        message: I18n.t('progress.deleting_disk', {
                            current: currentNoteDeleted,
                            total: totalNotesToDelete,
                            pct: Math.round((currentNoteDeleted / (totalNotesToDelete || 1)) * 100)
                        })
                    });
                }
            }

            const dbDir = await AppState.workspaceHandle.getDirectoryHandle('databases', { create: false });

            for await (const entry of dbDir.values()) {
                if (entry.kind === 'file' && entry.name.endsWith('.json')) {
                    const dbId = entry.name.replace('.json', '');
                    if (!activeDbIds.has(dbId)) {
                        await dbDir.removeEntry(entry.name);
                        delete Store._diskHashes.databases[dbId];
                        delete Store._baseDatabases[dbId];
                    }
                }
            }
        } catch (e) {
            console.warn("[GC] Eccezione durante la potatura fisica su disco:", e);
        }
    },

    _readFragmentFromDisk: async (dirHandle, fileName) => {
        try {
            const fileHandle = await dirHandle.getFileHandle(fileName);
            const file = await fileHandle.getFile();
            let text = await file.text();
            
            if (CryptoUtils.isEncrypted(text) && AppState.documentPassword) {
                try {
                    text = await CryptoUtils.decrypt(text, AppState.documentPassword);
                } catch(e) { 
                    console.error(`🔴 [SYNC LOG] Errore di decrittografia per il file ${fileName}.`);
                    return { status: 'error', error: e }; 
                }
            }
            return { status: 'success', data: text };
        } catch(e) {
            if (e.name === 'NotFoundError') return { status: 'not_found' };
            console.error(`🔴 [SYNC LOG] Impossibile leggere il file ${fileName} (I/O Error):`, e);
            return { status: 'error', error: e }; 
        }
    },

    readDatabaseFromDisk: async (dbId) => {
        // 1. MODALITÀ BROWSER (IndexedDB)
        if (AppState.storageMode === 'idb' && AppState.workspaceId && typeof Store.idbGetDatabase === 'function') {
            try {
                const fresh = await Store.idbGetDatabase(AppState.workspaceId, dbId);
                if (fresh) {
                    Store._baseDatabases[dbId] = JSON.parse(JSON.stringify(fresh));
                    return fresh;
                }
            } catch(e) {
                console.warn(`[STORE] Impossibile ricaricare il database ${dbId} da IndexedDB:`, e);
            }
            return null;
        }

        // 2. MODALITÀ CARTELLA SU DISCO (FSAA)
        if (!AppState.workspaceHandle) return null;
        try {
            const dbDir = await AppState.workspaceHandle.getDirectoryHandle('databases', { create: false });
            const res = await Store._readFragmentFromDisk(dbDir, `${dbId}.json`);
            if (res.status === 'success') {
                const fresh = JSON.parse(res.data);
                Store._baseDatabases[dbId] = JSON.parse(JSON.stringify(fresh));
                return fresh;
            }
        } catch(e) {
            console.warn(`[STORE] Impossibile ricaricare il database ${dbId} dal disco:`, e);
        }
        return null;
    },

    syncNoteFromDisk: async (noteId) => {
        const localNote = Store.getNote(noteId);
        if (localNote && (localNote._isDraft || !Store._diskHashes.notes[noteId])) return { status: 'draft' };

        // 1. MODALITÀ BROWSER (IndexedDB)
        if (AppState.storageMode === 'idb' && AppState.workspaceId && typeof Store.idbGetNote === 'function') {
            try {
                const diskNote = await Store.idbGetNote(AppState.workspaceId, noteId);

                if (!diskNote) {
                    return { status: 'deleted' };
                }

                if (diskNote.deletedAt) return { status: 'deleted' };
                if (!diskNote.revId) diskNote.revId = Store.generateId();
                const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";
                const cleanDisk = { ...diskNote };
                Object.keys(cleanDisk).forEach(k => { if (k.startsWith('_')) delete cleanDisk[k]; });
                Store._diskHashes.notes[noteId] = Store._hashObj(cleanDisk, cryptoPrefix);
                return { status: 'success', note: diskNote };
            } catch (e) {
                console.warn(`[SYNC] Impossibile verificare nota ${noteId} in IndexedDB:`, e);
                return { status: 'error', error: e };
            }
        }

        // 2. MODALITÀ CARTELLA SU DISCO (FSAA)
        if (!AppState.workspaceHandle) return { status: 'skipped' };

        try {
            const notesDir = await AppState.workspaceHandle.getDirectoryHandle('notes', { create: false });
            const res = await Store._readFragmentFromDisk(notesDir, `${noteId}.json`);
            
            if (res.status === 'not_found') {
                return { status: 'deleted' };
            }
            if (res.status === 'error') {
                console.error(`[SYNC] Errore lettura disco per nota ${noteId}:`, res.error);
                return { status: 'error', error: res.error };
            }
            if (res.status === 'success') {
                const diskNote = JSON.parse(res.data);
                if (diskNote.deletedAt) {
                    return { status: 'deleted' };
                }
                if (!diskNote.revId) diskNote.revId = Store.generateId();
                const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";
                const cleanDisk = { ...diskNote };
                Object.keys(cleanDisk).forEach(k => { if (k.startsWith('_')) delete cleanDisk[k]; });
                Store._diskHashes.notes[noteId] = Store._hashObj(cleanDisk, cryptoPrefix);
                return { status: 'success', note: diskNote };
            }
        } catch (e) {
            console.warn(`[SYNC] Impossibile verificare nota ${noteId} su disco:`, e);
            return { status: 'error', error: e };
        }
        return { status: 'unknown' };
    },

    // Sincronizzazione JIT in lettura per tutti i componenti/widget richiamati all'interno di una nota
    syncWidgetsForNote: async (contentHtml) => {
        if (!contentHtml || typeof contentHtml !== 'string') return;
        if (!AppState.workspaceHandle && AppState.storageMode !== 'idb') return;

        const widgetIdRegex = /\bid=["'](adv_[a-zA-Z0-9_]+?)["']/g;
        const widgetIds = new Set();
        let match;

        while ((match = widgetIdRegex.exec(contentHtml)) !== null) {
            const rawId = match[1];
            const cleanId = rawId.split('_cited_')[0];
            widgetIds.add(cleanId);
        }

        // Se vi sono viste collegate o pivot, includiamo anche le rispettive sorgenti originali
        widgetIds.forEach(id => {
            const s = AppState.databases ? AppState.databases[id] : null;
            if (s && (s.isLinkedView || s.isPivot) && s.sourceTableId) {
                widgetIds.add(s.sourceTableId.split('_cited_')[0]);
            }
        });

        if (widgetIds.size === 0) return;

        const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";
        const updatedWidgetIds = [];

        // Riconciliazione
        for (const widgetId of widgetIds) {
            try {
                let diskData = null;
                if (AppState.storageMode === 'idb') {
                    diskData = await Store.readDatabaseFromDisk(widgetId);
                } else if (AppState.workspaceHandle) {
                    const dbDir = await AppState.workspaceHandle.getDirectoryHandle('databases', { create: false });
                    const diskResult = await Store._readFragmentFromDisk(dbDir, `${widgetId}.json`);
                    if (diskResult.status === 'success') {
                        diskData = JSON.parse(diskResult.data);
                    }
                }

                if (!diskData) continue;

                const diskHash = Store._hashObj(diskData, cryptoPrefix);
                const storedHash = Store._diskHashes.databases[widgetId];

                // Se l'hash su disco differisce da quello registrato in memoria, il file è stato mutato esternamente
                if (storedHash && storedHash !== diskHash) {
                    const ramState = AppState.databases ? AppState.databases[widgetId] : null;

                    if (ramState) {
                        const currentRamHash = Store._hashObj(ramState, cryptoPrefix);

                        // Se la RAM non ha subito modifiche locali pendenti, aggiorniamo direttamente con i dati del disco
                        if (currentRamHash === storedHash) {
                            AppState.databases[widgetId] = diskData;
                            Store._baseDatabases[widgetId] = JSON.parse(JSON.stringify(diskData));
                            Store._diskHashes.databases[widgetId] = diskHash;
                            updatedWidgetIds.push(widgetId);
                        } else {
                            // Se in RAM c'erano modifiche concorrenti non salvate, eseguiamo il 3-Way Merge
                            const merged = Store._mergeDatabaseStates(widgetId, diskData, ramState);
                            AppState.databases[widgetId] = merged;
                            Store._baseDatabases[widgetId] = JSON.parse(JSON.stringify(diskData));
                            updatedWidgetIds.push(widgetId);
                        }
                    } else {
                        // Se non era ancora presente in memoria, carichiamo lo stato del disco
                        if (!AppState.databases) AppState.databases = {};
                        AppState.databases[widgetId] = diskData;
                        Store._baseDatabases[widgetId] = JSON.parse(JSON.stringify(diskData));
                        Store._diskHashes.databases[widgetId] = diskHash;
                        updatedWidgetIds.push(widgetId);
                    }
                } else if (!storedHash) {
                    // Prima volta che vediamo l'hash di questo widget: allineiamo la base
                    Store._diskHashes.databases[widgetId] = diskHash;
                    if (!Store._baseDatabases[widgetId]) {
                        Store._baseDatabases[widgetId] = JSON.parse(JSON.stringify(diskData));
                    }
                }
            } catch (err) {
                console.warn(`[STORE] Impossibile riconciliare JIT il widget ${widgetId}:`, err);
            }
        }

        // Ricalcola le viste e le celle virtuali per i widget effettivamente aggiornati
        if (updatedWidgetIds.length > 0 && typeof AdvancedTable !== 'undefined') {
            updatedWidgetIds.forEach(id => {
                AdvancedTable.updateDependentViews(id);
            });
        }
    },

    _mergeDatabaseStates: (dbId, diskState, ramState) => {
        // 1. SUPPORTO FUSIONE PER WIDGET DIARIO / LOG (Struttura basata su 'entries')
        if (ramState.entries || diskState.entries) {
            const baseEntries = (Store._baseDatabases[dbId]?.entries) || [];
            const baseEntryMap = new Map(baseEntries.map(e => [e.id, e]));
            const diskEntryMap = new Map((diskState.entries || []).map(e => [e.id, e]));
            const ramEntryMap = new Map((ramState.entries || []).map(e => [e.id, e]));
            const mergedEntriesMap = new Map();

            const allEntryIds = new Set([...ramEntryMap.keys(), ...diskEntryMap.keys()]);

            allEntryIds.forEach(eId => {
                const eRam = ramEntryMap.get(eId);
                const eDisk = diskEntryMap.get(eId);
                const eBase = baseEntryMap.get(eId);

                if (eRam && !eDisk) {
                    if (eBase && !diskEntryMap.has(eId)) {
                        const ramChanged = JSON.stringify(eRam) !== JSON.stringify(eBase);
                        if (ramChanged) mergedEntriesMap.set(eId, eRam);
                    } else {
                        mergedEntriesMap.set(eId, eRam);
                    }
                } else if (!eRam && eDisk) {
                    if (eBase && !ramEntryMap.has(eId)) {
                        // Cancellato da RAM
                    } else {
                        mergedEntriesMap.set(eId, eDisk);
                    }
                } else if (eRam && eDisk) {
                    const ramTime = eRam.timestamp || 0;
                    const diskTime = eDisk.timestamp || 0;
                    mergedEntriesMap.set(eId, ramTime >= diskTime ? eRam : eDisk);
                }
            });

            const merged = { ...diskState, ...ramState };
            merged.entries = Array.from(mergedEntriesMap.values());
            return merged;
        }

        // 2. FUSIONE PER TABELLE RDBMS (3-Way Field-Level Merge su singola cella)
        const merged = { ...diskState, ...ramState };

        // Fusione Colonne
        const colMap = new Map();
        (diskState.columns || []).forEach(c => colMap.set(c.id, c));
        (ramState.columns || []).forEach(c => colMap.set(c.id, c)); 
        merged.columns = Array.from(colMap.values());

        // Fusione Opzioni Select & Colori
        merged.selectOptions = { ...(diskState.selectOptions || {}) };
        merged.selectColors = { ...(diskState.selectColors || {}) };

        for (const [colId, opts] of Object.entries(ramState.selectOptions || {})) {
            const diskOpts = merged.selectOptions[colId] || [];
            merged.selectOptions[colId] = Array.from(new Set([...diskOpts, ...opts]));
        }
        for (const [colId, colors] of Object.entries(ramState.selectColors || {})) {
            merged.selectColors[colId] = { ...(merged.selectColors[colId] || {}), ...colors };
        }

        // Fusione Righe e Celle a livello di singola proprietà (3-Way Field Merge)
        const baseRows = (Store._baseDatabases[dbId]?.rows) || [];
        const baseRowMap = new Map(baseRows.map(r => [r.id, r]));
        const diskRowMap = new Map((diskState.rows || []).map(r => [r.id, r]));
        const ramRowMap = new Map((ramState.rows || []).map(r => [r.id, r]));
        const mergedRowsMap = new Map();

        const allRowIds = new Set([...ramRowMap.keys(), ...diskRowMap.keys()]);

        allRowIds.forEach(rowId => {
            const rRam = ramRowMap.get(rowId);
            const rDisk = diskRowMap.get(rowId);
            const rBase = baseRowMap.get(rowId);

            if (rRam && !rDisk) {
                if (rBase && !diskRowMap.has(rowId)) {
                    const ramChanged = JSON.stringify(rRam.cells) !== JSON.stringify(rBase.cells);
                    if (ramChanged) mergedRowsMap.set(rowId, rRam);
                } else {
                    mergedRowsMap.set(rowId, rRam);
                }
            } else if (!rRam && rDisk) {
                if (rBase && !ramRowMap.has(rowId)) {
                    // Rimossa in RAM
                } else {
                    mergedRowsMap.set(rowId, rDisk);
                }
            } else if (rRam && rDisk) {
                const ramTime = rRam.updatedAt || rRam.createdAt || 0;
                const diskTime = rDisk.updatedAt || rDisk.createdAt || 0;

                const baseCells = (rBase && rBase.cells) ? rBase.cells : {};
                const diskCells = rDisk.cells || {};
                const ramCells = rRam.cells || {};

                const mergedCells = { ...diskCells, ...ramCells };
                const allColIds = new Set([...Object.keys(diskCells), ...Object.keys(ramCells)]);

                allColIds.forEach(colId => {
                    const valDisk = diskCells[colId];
                    const valRam = ramCells[colId];
                    const valBase = baseCells[colId];

                    const diskChanged = JSON.stringify(valDisk) !== JSON.stringify(valBase);
                    const ramChanged = JSON.stringify(valRam) !== JSON.stringify(valBase);

                    if (ramChanged && !diskChanged) {
                        mergedCells[colId] = valRam;
                    } else if (diskChanged && !ramChanged) {
                        mergedCells[colId] = valDisk;
                    } else if (diskChanged && ramChanged) {
                        mergedCells[colId] = ramTime >= diskTime ? valRam : valDisk;
                    } else {
                        mergedCells[colId] = valDisk !== undefined ? valDisk : valRam;
                    }
                });

                mergedRowsMap.set(rowId, {
                    id: rowId,
                    createdAt: rDisk.createdAt || rRam.createdAt || Date.now(),
                    updatedAt: Math.max(ramTime, diskTime),
                    cells: mergedCells,
                    color: ramTime >= diskTime ? (rRam.color || rDisk.color || 'none') : (rDisk.color || rRam.color || 'none'),
                    opacity: ramTime >= diskTime ? (rRam.opacity !== undefined ? rRam.opacity : rDisk.opacity) : (rDisk.opacity !== undefined ? rDisk.opacity : rRam.opacity)
                });
            }
        });

        merged.rows = Array.from(mergedRowsMap.values());
        return merged;
    },

    handleNoteConflict: async (localNote, diskNote) => {
        Store._isConflictResolving = true;
        let choice = 'reload';

        try {
            if (typeof UI !== 'undefined' && typeof UI.promptNoteConflict === 'function') {
                choice = await UI.promptNoteConflict(localNote, diskNote);
            } else {
                choice = 'reload';
            }
        } finally {
            Store._isConflictResolving = false;
        }

        if (choice === 'reload') {
            // 1. Salvaguardia: salva la versione locale nello stack Undo dell'editor
            if (AppState.currentNoteId === localNote.id) {
                Editor.saveSnapshot();
            }

            // 2. Allinea la nota in RAM con la copia del disco preservando lo stato UI
            const currentExpanded = localNote.expanded;
            const currentTocCollapsed = localNote._tocCollapsed;
            const currentLastScroll = localNote._lastScroll;
            Object.assign(localNote, diskNote);
            if (currentExpanded !== undefined) localNote.expanded = currentExpanded;
            if (currentTocCollapsed !== undefined) localNote._tocCollapsed = currentTocCollapsed;
            if (currentLastScroll !== undefined) localNote._lastScroll = currentLastScroll;

            localNote._baseRevId = diskNote.revId || Store.generateId();
            localNote.revId = localNote._baseRevId;
            localNote._isDirty = false;
            delete localNote._isDraft;

            const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";
            const cleanDisk = { ...diskNote };
            Object.keys(cleanDisk).forEach(key => { if (key.startsWith('_')) delete cleanDisk[key]; });
            Store._diskHashes.notes[localNote.id] = Store._hashObj(cleanDisk, cryptoPrefix);

            // 3. Ricarica la nota a schermo se è quella correntemente aperta
            if (AppState.currentNoteId === localNote.id) {
                AppState.isSwitchingNote = true;
                try {
                    const titleInput = document.getElementById('noteTitle');
                    const contentDiv = document.getElementById('noteContent');
                    if (titleInput) titleInput.value = localNote.title || "";
                    if (contentDiv) {
                        contentDiv.innerHTML = localNote.content || "<p><br></p>";
                        Editor.hydrateMedia(contentDiv);
                        Editor.saveSnapshot();
                        WidgetManager.mountAll(contentDiv);
                        if (typeof CitationManager !== 'undefined') CitationManager.renderLiveCitations();
                    }
                    if (typeof UI !== 'undefined') {
                        UI.updateBreadcrumb(localNote);
                        UI.renderInlineFootnotes();
                        if (typeof UI.renderTree === 'function') UI.renderTree();
                        if (typeof UI.showToast === 'function') {
                            UI.showToast(I18n.t('conflict.toast_reloaded'), "info");
                        }
                    }
                } finally {
                    setTimeout(() => { AppState.isSwitchingNote = false; }, 100);
                }
            }
            return 'reload';
        } else {
            // Scelta: Sovrascrivi (Forza la versione locale corrente)
            localNote._baseRevId = diskNote.revId;
            localNote._isDirty = true;
            return 'overwrite';
        }
    },

    saveToFile: async (onProgress = null) => {
        // Se siamo in modalità IndexedDB Browser, dirotta la persistenza sullo store nativo IDB
        if (AppState.storageMode === 'idb') {
            const res = await Store.saveToIndexedDB(onProgress);
            return res !== false;
        }

        // Se un salvataggio è già in corso o se stiamo aspettando la scelta sul pop-up di conflitto, non procedere
        if (Store._isSavingFile || Store._isConflictResolving) { 
            Store._saveQueuePending = true; 
            return false; 
        }
        if (!AppState.workspaceHandle) { 
            const backupOk = await Store.saveLocalBackup(); 
            UI.showStatus("unsaved"); 
            return backupOk; 
        }

        Store._isSavingFile = true;
        let hasWriteErrors = false;

        try {
            UI.showStatus("saving");

            if (AppState.currentNoteId && AppState.isEditMode && !AppState.isSwitchingNote) {
                const currentNote = Store.getNote(AppState.currentNoteId);
                if (currentNote) {
                    const cleanHtml = Editor.getCleanHTML();
                    if (cleanHtml && cleanHtml !== currentNote.content) {
                        currentNote.content = cleanHtml;
                        currentNote._isDirty = true;
                        currentNote.updatedAt = new Date().toISOString();
                    }
                }
            }

            // ZERO DOPPIA SCRITTURA: Nessuna chiamata a IndexedDB durante il salvataggio su Hard Disk.
            const notesDir = await AppState.workspaceHandle.getDirectoryHandle('notes', { create: true });
            const dbDir = await AppState.workspaceHandle.getDirectoryHandle('databases', { create: true });

            const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";

            // Assegna e garantisce l'ID univoco del workspace se mancante
            if (!AppState.workspaceId) {
                AppState.workspaceId = 'ws_' + Store.generateId();
            }

            // Inizializzazione della chiave e del salt comune di Workspace (previene il PBKDF2 Storm)
            const workspaceSalt = AppState.documentPassword ? Store._getWorkspaceSalt() : null;

            // 1. SALVATAGGIO INDEX
            const indexPayload = { 
                workspaceId: AppState.workspaceId,
                vaultSalt: AppState.vaultSaltHex || null,
                templates: AppState.templates || [], 
                homeCitations: AppState.homeCitations || [], 
                noteOrder: AppState.notes.map(n => n.id) 
            };
            const indexStr = JSON.stringify(indexPayload, null, 2);
            const indexHash = Store._hashObj(indexPayload, cryptoPrefix);

            if (Store._diskHashes.index !== indexHash) {
                try {
                    let dataToWrite = AppState.documentPassword 
                        ? await CryptoUtils.encrypt(indexStr, AppState.documentPassword, workspaceSalt) 
                        : indexStr;
                    await Store._safeWriteFile(AppState.workspaceHandle, 'index.json', dataToWrite);
                    Store._diskHashes.index = indexHash;
                } catch (writeErr) {
                    console.error("Errore scrittura index.json:", writeErr);
                    hasWriteErrors = true;
                }
            }

            // 2. SALVATAGGIO DATABASE CON 3-WAY FIELD-LEVEL MERGE E NOTIFICA DI PROGRESSO
            const dbsToWrite = [];
            for (const [dbId, ramState] of Object.entries(AppState.databases || {})) {
                let currentRamHash = Store._hashObj(ramState, cryptoPrefix);
                if (!Store._diskHashes.databases[dbId] || Store._diskHashes.databases[dbId] !== currentRamHash) {
                    dbsToWrite.push({ dbId, ramState });
                }
            }

            const totalDbsToWrite = dbsToWrite.length;
            let currentDbWritten = 0;

            for (const { dbId, ramState } of dbsToWrite) {
                currentDbWritten++;
                if (onProgress) {
                    onProgress({
                        phase: 'databases',
                        current: currentDbWritten,
                        total: totalDbsToWrite,
                        message: I18n.t('store_workspace.writing_databases_progress', { current: currentDbWritten, total: totalDbsToWrite })
                    });
                }

                const diskResult = await Store._readFragmentFromDisk(dbDir, `${dbId}.json`);
                let finalStateToWrite = ramState;

                if (diskResult.status === 'error') {
                    hasWriteErrors = true;
                    continue;
                } 
                else if (diskResult.status === 'success') {
                    if (!CryptoUtils.isEncrypted(diskResult.data) || AppState.documentPassword) {
                        try {
                            const diskState = JSON.parse(diskResult.data);
                            const currentDiskHash = Store._hashObj(diskState, cryptoPrefix);
                            
                            if (Store._diskHashes.databases[dbId] && currentDiskHash !== Store._diskHashes.databases[dbId]) {
                                finalStateToWrite = Store._mergeDatabaseStates(dbId, diskState, ramState);
                                AppState.databases[dbId] = finalStateToWrite;

                                if (typeof AdvancedTable !== 'undefined') {
                                    AdvancedTable.updateDependentViews(dbId);
                                    if (AdvancedTable.activeRecordId) {
                                        const activeTId = AdvancedTable.activeTableId || dbId;
                                        AdvancedTable.openRecordView(activeTId, AdvancedTable.activeRecordId);
                                    }
                                }
                            }
                        } catch(e) { 
                            console.error(`[SYNC ERROR] Impossibile fondere il DB ${dbId}:`, e); 
                        }
                    }
                }

                try {
                    const finalJsonStr = JSON.stringify(finalStateToWrite, null, 2);
                    let dataToWrite = AppState.documentPassword 
                        ? await CryptoUtils.encrypt(finalJsonStr, AppState.documentPassword, workspaceSalt) 
                        : finalJsonStr;
                    await Store._safeWriteFile(dbDir, `${dbId}.json`, dataToWrite);
                    Store._diskHashes.databases[dbId] = Store._hashObj(finalStateToWrite, cryptoPrefix);
                    Store._baseDatabases[dbId] = JSON.parse(JSON.stringify(finalStateToWrite));

                    if (Store._syncChannel && AppState.workspaceId) {
                        Store._syncChannel.postMessage({ 
                            workspaceId: AppState.workspaceId,
                            type: 'db_saved', 
                            tableId: dbId 
                        });
                    }
                } catch (writeErr) {
                    console.error(`Errore scrittura DB ${dbId}.json:`, writeErr);
                    hasWriteErrors = true;
                }
            }

            // 3. SALVATAGGIO NOTE (CON SCANSIONE O(1) E SCRITTURA IN BATCH CONCORRENTI CONTROLLATI)
            const notesToWrite = [];

            for (const note of AppState.notes) {
                // BYPASS ISTANTANEO: Se la nota non ha subito modifiche in RAM ed è già sincronizzata su disco, salta
                if (!note._isDirty && !note._isDraft && Store._diskHashes.notes[note.id]) {
                    continue;
                }

                const cleanNote = { ...note };
                Object.keys(cleanNote).forEach(key => { if (key.startsWith('_')) delete cleanNote[key]; });
                const currentHash = Store._hashObj(cleanNote, cryptoPrefix);

                if (note._isDirty || !Store._diskHashes.notes[note.id] || Store._diskHashes.notes[note.id] !== currentHash) {
                    notesToWrite.push({ note, cleanNote, currentHash });
                }
            }

            const totalNotesToWrite = notesToWrite.length;
            let writtenNotesCount = 0;

            const BATCH_SIZE = 10;
            for (let i = 0; i < notesToWrite.length; i += BATCH_SIZE) {
                const batch = notesToWrite.slice(i, i + BATCH_SIZE);

                await Promise.all(batch.map(async ({ note, cleanNote, currentHash }) => {
                    if (!note._isDraft && !note.deletedAt && Store._diskHashes.notes[note.id]) {
                        const diskRes = await Store._readFragmentFromDisk(notesDir, `${note.id}.json`);
                        if (diskRes.status === 'success') {
                            try {
                                const diskNote = JSON.parse(diskRes.data);
                                if (diskNote.revId && note._baseRevId && diskNote.revId !== note._baseRevId) {
                                    if (AppState.currentNoteId === note.id) {
                                        const resolution = await Store.handleNoteConflict(note, diskNote);
                                        if (resolution === 'reload') return; 
                                    } else {
                                        note._baseRevId = diskNote.revId;
                                    }
                                }
                            } catch (e) {
                                console.error("[SYNC] Errore lettura disco per pre-save check:", e);
                            }
                        }
                    }

                    const nextRevId = Store.generateId();
                    note.revId = nextRevId;
                    cleanNote.revId = nextRevId;
                    note._baseRevId = nextRevId;

                    try {
                        const noteStr = JSON.stringify(cleanNote, null, 2);
                        let dataToWrite = AppState.documentPassword 
                            ? await CryptoUtils.encrypt(noteStr, AppState.documentPassword, workspaceSalt) 
                            : noteStr;
                        await Store._safeWriteFile(notesDir, `${note.id}.json`, dataToWrite);

                        Store._diskHashes.notes[note.id] = Store._hashObj(cleanNote, cryptoPrefix);
                        note._isDirty = false;
                        delete note._isDraft;

                        if (Store._syncChannel && AppState.workspaceId) {
                            Store._syncChannel.postMessage({ 
                                workspaceId: AppState.workspaceId,
                                type: 'note_saved', 
                                noteId: note.id 
                            });
                        }
                    } catch (writeErr) {
                        console.error(`Errore scrittura nota ${note.id}.json:`, writeErr);
                        hasWriteErrors = true;
                    }
                }));

                writtenNotesCount += batch.length;
                if (onProgress) {
                    onProgress({
                        phase: 'notes',
                        current: writtenNotesCount,
                        total: totalNotesToWrite,
                        message: I18n.t('progress.updating_disk', {
                            current: writtenNotesCount,
                            total: totalNotesToWrite,
                            pct: Math.round((writtenNotesCount / (totalNotesToWrite || 1)) * 100)
                        })
                    });
                }
            }

            // 4. GARBAGE COLLECTION FISICA
            if (hasWriteErrors) {
                Store.isDirty = true;
                UI.showStatus("error");
                return false;
                //console.error("[STORE] Salvataggio completato con errori di I/O.");
            } else {
                if (Store._needsPhysicalGC) {
                    await Store.executePhysicalGarbageCollection(onProgress);
                }

                Store.isDirty = false;
                UI.showStatus("saved");

                // Pulizia deterministica della memoria di recupero dopo salvataggio consolidato su disco
                if (typeof Store.clearLocalBackup === 'function') {
                    Store.clearLocalBackup();
                }

                if (onProgress) {
                    onProgress({
                        phase: 'complete',
                        current: totalNotesToWrite,
                        total: totalNotesToWrite,
                        message: I18n.t('progress.completed')
                    });
                }
                return true;
            }

        } catch (err) {
            Store.isDirty = true; 
            UI.showStatus("error");
            console.error("I/O Write Error:", err);
            return false;
        } finally {
            Store._isSavingFile = false;
            if (Store._saveQueuePending && !Store._isConflictResolving) { 
                Store._saveQueuePending = false; 
                Store.saveToFile(); 
            }
        }
    },

    _finalizeUIAfterLoad: () => {
        AppState.searchFilter = "";
        const searchInput = document.getElementById('searchInput');
        if (searchInput) searchInput.value = "";
        
        AppState.showFavoritesInTree = false;
        AppState.showBookmarksInTree = false;
        AppState.showDbNotesInTree = false;

        UI._updateTabsUI('notes');
        UI.updateFileName(AppState.fileName);
        UI.renderTree();
        UI.closeEditor();

        const sb = document.getElementById('sidebar');
        const btn = document.getElementById('sidebarToggleBtn');
        if (sb) { sb.classList.remove('collapsed'); if (btn) btn.classList.add('active'); }

        Store.isDirty = false;
        UI.showStatus("saved");

        setTimeout(() => { if (AppState.showMinimap) UI.Minimap.sync(); }, 300);
    },

    openWorkspace: async () => {
        let dirHandle = null;
        try {
            dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
        } catch (err) {
            if (err.name !== 'AbortError') alert(I18n.t('store_workspace.alert_workspace_open_error', { error: err.message }));
            return;
        }

        // Snapshot completo dello stato precedente per rollback in caso di cartella invalida o password annullata/errata
        const prevPassword = AppState.documentPassword;
        const prevSalt = AppState.vaultSaltHex;
        const prevStorageMode = AppState.storageMode;
        const prevWorkspaceHandle = AppState.workspaceHandle;
        const prevAssetsHandle = AppState.assetsHandle;
        const prevFileName = AppState.fileName;
        const prevWorkspaceId = AppState.workspaceId;
        const prevNotes = AppState.notes;
        const prevDatabases = AppState.databases;
        const prevTemplates = AppState.templates;
        const prevHomeCitations = AppState.homeCitations;
        const prevDiskHashes = Store._diskHashes;
        const prevBaseDatabases = Store._baseDatabases;
        const prevNoteOrderCache = AppState._noteOrderCache;
        const prevImageCache = Editor.imageCache;
        const prevAudioCache = Editor.audioCache;

        const rollback = () => {
            AppState.documentPassword = prevPassword;
            AppState.vaultSaltHex = prevSalt;
            AppState.storageMode = prevStorageMode;
            AppState.workspaceHandle = prevWorkspaceHandle;
            AppState.assetsHandle = prevAssetsHandle;
            AppState.fileName = prevFileName;
            AppState.workspaceId = prevWorkspaceId;
            AppState.notes = prevNotes;
            AppState.databases = prevDatabases;
            AppState.templates = prevTemplates;
            AppState.homeCitations = prevHomeCitations;
            Store._diskHashes = prevDiskHashes;
            Store._baseDatabases = prevBaseDatabases;
            if (prevNoteOrderCache !== undefined) AppState._noteOrderCache = prevNoteOrderCache;
            else delete AppState._noteOrderCache;
            Editor.imageCache = prevImageCache;
            Editor.audioCache = prevAudioCache;
            CryptoUtils.clearCache();
            UI.showStatus(prevWorkspaceHandle || prevStorageMode === 'idb' ? "saved" : "unsaved");
        };

        try {
            UI.showStatus("loading");

            // Isola il contesto temporaneo senza toccare localStorage, cronologia Undo o crash_recovery
            AppState.documentPassword = null;
            AppState.vaultSaltHex = null;
            Store._diskHashes = { notes: {}, databases: {}, index: "" };
            Store._baseDatabases = {};
            delete AppState._noteOrderCache;
            CryptoUtils.clearCache();
            Editor.imageCache = {};
            Editor.audioCache = {};

            // Rilevamento Architettura: verifica della retrocompatibilità verso workspace legacy monolitici (data.json)
            let isLegacyMonolith = false;
            try {
                const dataFileHandle = await dirHandle.getFileHandle('data.json');
                const file = await dataFileHandle.getFile();
                const text = await file.text();
                
                isLegacyMonolith = true;
                const success = await Store._decryptAndProcess(text);
                if (!success) {
                    rollback();
                    return;
                }
            } catch (e) {
                isLegacyMonolith = false;
            }

            if (!isLegacyMonolith) {
                try {
                    const indexHandle = await dirHandle.getFileHandle('index.json');
                    const idxFile = await indexHandle.getFile();
                    const success = await Store._decryptAndProcessFragment(await idxFile.text(), 'index');
                    if (!success) {
                        rollback();
                        return;
                    }

                    const notesDir = await dirHandle.getDirectoryHandle('notes');
                    AppState.notes = []; 
                    for await (const entry of notesDir.values()) {
                        if (entry.kind === 'file' && entry.name.endsWith('.json')) {
                            const nHandle = await notesDir.getFileHandle(entry.name);
                            const nFile = await nHandle.getFile();
                            const nOk = await Store._decryptAndProcessFragment(await nFile.text(), 'note');
                            if (!nOk) {
                                rollback();
                                return;
                            }
                        }
                    }

                    const dbDir = await dirHandle.getDirectoryHandle('databases');
                    AppState.databases = {}; 
                    for await (const entry of dbDir.values()) {
                        if (entry.kind === 'file' && entry.name.endsWith('.json')) {
                            const dbId = entry.name.replace('.json', '');
                            const dHandle = await dbDir.getFileHandle(entry.name);
                            const dFile = await dHandle.getFile();
                            const dText = await dFile.text();

                            const dOk = await Store._decryptAndProcessFragment(dText, 'database', dbId);
                            if (!dOk) {
                                rollback();
                                return;
                            }
                        }
                    }

                    if (AppState._noteOrderCache && AppState._noteOrderCache.length > 0) {
                        AppState.notes.sort((a, b) => {
                            let idxA = AppState._noteOrderCache.indexOf(a.id);
                            let idxB = AppState._noteOrderCache.indexOf(b.id);
                            if (idxA === -1) idxA = 999999;
                            if (idxB === -1) idxB = 999999;
                            return idxA - idxB;
                        });
                        delete AppState._noteOrderCache; 
                    }

                } catch (e) {
                    console.error(e);
                    rollback();
                    if (e.message === "DECRYPT_FAIL") {
                        alert(I18n.t('store_workspace.alert_wrong_password'));
                    } else {
                        alert(I18n.t('store_workspace.alert_invalid_workspace_folder'));
                    }
                    UI.showStatus("error");
                    return;
                }
            }

            // Validazione e decifratura riuscite: commit definitivo del nuovo workspace
            if (typeof Editor !== 'undefined' && typeof Editor.clearAllHistory === 'function') {
                Editor.clearAllHistory();
            }

            // Revoca pulita dei soli blob precedenti (preservando eventuali nuovi asset caricati dal monolite)
            if (prevImageCache) {
                Object.values(prevImageCache).forEach(url => {
                    try { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); } catch (_) {}
                });
            }
            if (prevAudioCache) {
                Object.values(prevAudioCache).forEach(url => {
                    try { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); } catch (_) {}
                });
            }

            AppState.storageMode = 'fsaa';
            localStorage.setItem('vanilladesk_storage_mode', 'fsaa');
            localStorage.removeItem('vanilladesk_active_idb_ws');

            AppState.workspaceHandle = dirHandle;
            AppState.fileName = dirHandle.name;
            AppState.assetsHandle = null;
            try { AppState.assetsHandle = await dirHandle.getDirectoryHandle('assets', { create: true }); } catch (e) {}

            // All'apertura confermata di un Workspace fisico su disco, rimuove eventuali vecchi residui di crash recovery da IndexedDB
            if (typeof Store.clearLocalBackup === 'function') {
                await Store.clearLocalBackup();
            }

            if (typeof AdvancedTable !== 'undefined') AdvancedTable.ensureSystemPropertiesDB();
            Store._finalizeUIAfterLoad();

            // Migrazione automatica da data.json legacy verso la moderna architettura a frammenti
            if (isLegacyMonolith) {
                Store.isDirty = true;
                await Store.saveToFile();
                try {
                    const oldHandle = await dirHandle.getFileHandle('data.json');
                    const file = await oldHandle.getFile();
                    const backupHandle = await dirHandle.getFileHandle('data_legacy_backup.json', {create: true});
                    const writable = await backupHandle.createWritable();
                    await writable.write(await file.text());
                    await writable.close();
                    await dirHandle.removeEntry('data.json');
                } catch(err) {}
            }

        } catch (err) {
            rollback();
            if (err.name !== 'AbortError') alert(I18n.t('store_workspace.alert_workspace_open_error', { error: err.message }));
        }
    },

    createWorkspace: async (forceFresh = false) => {
        if (AppState.workspaceHandle && Store.isDirty) {
            if (!confirm(I18n.t('store_workspace.confirm_switch_workspace_loss'))) return;
        }

        // Riconoscimento contestuale tra nuovo workspace da zero e salvataggio/ricollegamento di sessione esistente
        const hadExistingNotesInRAM = AppState.notes && AppState.notes.length > 0;
        const isSavingExistingSession = !forceFresh && hadExistingNotesInRAM && !AppState.workspaceHandle;

        if (UI.promptWorkspaceGuide) {
            const proceed = await UI.promptWorkspaceGuide(isSavingExistingSession);
            if (!proceed) return;
        }

        try {
            const dirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });

            let isEmpty = true;
            let isExistingVanillaWorkspace = false;
            try { 
                for await (const entry of dirHandle.values()) { 
                    isEmpty = false; 
                    if (entry.name === 'index.json' || entry.name === 'notes') {
                        isExistingVanillaWorkspace = true;
                    }
                } 
            } catch(e) {}

            if (!isEmpty) {
                if (isExistingVanillaWorkspace) {
                    const msg = I18n.t('workspace_guide.confirm_update_existing_ws');
                    if (!confirm(msg)) return;
                } else {
                    const msg = I18n.t('workspace_guide.confirm_folder_not_empty');
                    if (!confirm(msg)) return;
                }
            }

            // Se l'utente era già in un Workspace aperto o ha richiesto un ambiente pulito, azzera sempre la memoria
            const isSwitchingFromExistingWorkspace = !!AppState.workspaceHandle;
            const shouldReset = forceFresh || isSwitchingFromExistingWorkspace || !hadExistingNotesInRAM;

            if (shouldReset) {
                if (typeof Editor.clearAllHistory === 'function') Editor.clearAllHistory();
                else Editor.clearHistory();
                Editor.imageCache = {};
                Editor.audioCache = {};
                Store._lastImportedAssets = null;
                AppState.notes = []; 
                AppState.databases = {}; 
                AppState.homeCitations = []; 
                AppState.templates = []; 
                AppState.currentNoteId = null; 
                AppState.searchFilter = "";
            }

            AppState.storageMode = 'fsaa';
            localStorage.setItem('vanilladesk_storage_mode', 'fsaa');
            localStorage.removeItem('vanilladesk_active_idb_ws');

            AppState.workspaceHandle = dirHandle;
            AppState.workspaceId = 'ws_' + Store.generateId();
            AppState.fileName = dirHandle.name;
            AppState.documentPassword = null; 
            AppState.vaultSaltHex = null;
            CryptoUtils.clearCache();
            
            try { AppState.assetsHandle = await dirHandle.getDirectoryHandle('assets', { create: true }); } catch(e) {}

            // Copia su disco eventuali asset ripristinati in RAM da un backup JSON (A22)
            if (!shouldReset && Store._lastImportedAssets && AppState.assetsHandle) {
                for (const [name, dataUrl] of Object.entries(Store._lastImportedAssets)) {
                    if (!name || typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) continue;
                    try {
                        const res = await fetch(dataUrl);
                        const blob = await res.blob();
                        const fileHandle = await AppState.assetsHandle.getFileHandle(name, { create: true });
                        const writable = await fileHandle.createWritable();
                        await writable.write(blob);
                        await writable.close();
                        const blobUrl = URL.createObjectURL(blob);
                        if (name.startsWith('img_')) Editor.imageCache[name] = blobUrl;
                        if (name.startsWith('aud_')) Editor.audioCache[name] = blobUrl;
                    } catch (assetErr) {
                        console.warn(`[STORE] Impossibile copiare asset ripristinato ${name} su disco:`, assetErr);
                    }
                }
                Store._lastImportedAssets = null;
            }

            Store._diskHashes = { notes: {}, databases: {}, index: "" };
            Store._baseDatabases = {};
            
            if (AppState.notes.length === 0) {
                const newNoteId = Store.generateId();
                const now = new Date().toISOString();
                const initialRevId = Store.generateId();

                // Creazione della prima nota informativa di benvenuto
                AppState.notes.push({
                    id: newNoteId,
                    parentId: null,
                    title: I18n.t('store_workspace.welcome_note_title'),
                    content: `
                        <blockquote>
                            <b>👋 Benvenuto nel tuo nuovo Workspace!</b><br>
                            Questo workspace vive sul tuo computer nella cartella selezionata: massima velocità, nessun dato inviato a server esterni, zero abbonamenti. Questa pagina riassume le funzioni chiave e le viste a tua disposizione.
                        </blockquote>

                        <h2>1. La Magia dei Database: Viste Multiple</h2>
                        <p>In VanillaDesk i <b>Database</b> non sono semplici tabelle, ma motori di dati flessibili. Se desideri una delle seguenti visualizzazioni, ti basta inserire un <b>Database</b> (dal menu <b>Blocchi ➔ Database</b>) e cliccare sul tasto <b>"Vista"</b> nell'intestazione:</p>
                        <ul>
                            <li><b>Bacheca Kanban:</b> Gestisci attività a schede trascinabili per stati o fasi (richiede un campo <i>Select</i>).</li>
                            <li><b>Calendario:</b> Pianifica scadenze su vista Mese, Settimana o Giorno (richiede un campo <i>Data</i>).</li>
                            <li><b>Timeline (Gantt):</b> Cronoprogramma con durate, milestone e frecce di dipendenza (richiede <i>Data con Fine</i>).</li>
                            <li><b>Gerarchia WBS (Albero):</b> Struttura task e sotto-attività ad albero infinito (richiede una <i>Relazione</i> verso la tabella stessa).</li>
                            <li><b>Workflow Studio:</b> Esplora la mappa concettuale e il grafo dei processi a nodi 2D interattivi.</li>
                            <li><b>Viste Collegate:</b> Crea specchi dello stesso database, con filtri e ordinamenti indipendenti.</li>
                            <li><b>Tabelle Pivot & Grafici:</b> Raggruppa e calcola totali, medie o percentuali trasformandoli in grafici.</li>
                        </ul>

                        <h2>2. Scorciatoie e Trucchi Rapidi</h2>
                        <div class="adv-widget-shell simple-table-wrapper" data-widget-type="simple-table" contenteditable="false">
                            <table class="table-striped" style="width:100%; table-layout:auto;">
                                <tbody>
                                    <tr>
                                        <th style="width:25%;">Scorciatoia</th>
                                        <th style="width:25%;">Funzionalità</th>
                                        <th style="width:50%;">Descrizione Operativa</th>
                                    </tr>
                                    <tr>
                                        <td><code>[[</code></td>
                                        <td><span class="tx-c4"><b>Link Rapidi</b></span></td>
                                        <td>Digita due quadre per cercare e collegare all'istante un'altra nota o capitolo.</td>
                                    </tr>
                                    <tr>
                                        <td><kbd>Ctrl</kbd> + <kbd>D</kbd></td>
                                        <td><span class="tx-c3"><b>Cursori Multipli</b></span></td>
                                        <td>Seleziona e modifica in contemporanea tutte le occorrenze identiche della parola.</td>
                                    </tr>
                                    <tr>
                                        <td><code>[] </code> o <code>- </code></td>
                                        <td><span class="tx-c6"><b>Checklist & Liste</b></span></td>
                                        <td>Inizia una to-do list o elenco puntato. Usa <kbd>Tab</kbd> / <kbd>Shift+Tab</kbd> per i sotto-livelli.</td>
                                    </tr>
                                    <tr>
                                        <td><kbd>Alt</kbd> + <kbd>⬆</kbd> / <kbd>⬇</kbd></td>
                                        <td><span class="tx-c7"><b>Sposta Blocco</b></span></td>
                                        <td>Sposta fisicamente il paragrafo o riga corrente in alto o in basso senza tagliare.</td>
                                    </tr>
                                    <tr>
                                        <td><kbd>Ctrl</kbd> + <kbd>Shift</kbd> + <kbd>B</kbd></td>
                                        <td><span class="tx-c8"><b>Segnalibro & Timer</b></span></td>
                                        <td>Fissa un segnalibro nel testo ed imposta promemoria con allarme sonoro.</td>
                                    </tr>
                                    <tr>
                                        <td><kbd>Shift</kbd> + Rotella</td>
                                        <td><span class="tx-c9"><b>Scroll Orizzontale</b></span></td>
                                        <td>Scorri lateralmente tabelle, database e bacheche Kanban senza trascinare la scrollbar.</td>
                                    </tr>
                                </tbody>
                            </table>
                        </div>

                        <h2>3. Elementi Interattivi Dimostrativi</h2>
                        <p>
                            Snippet con copia rapida con un click:
                            <span class="adv-copy-snippet adv-inline-shell" data-widget-type="snippet" contenteditable="false">
                                <span class="snippet-text widget-editable-area" contenteditable="true">workspace-local-token-2026</span>
                                <span class="snippet-copy-btn" title="Copia">📋</span>
                            </span>
                        </p>
                        <p>
                            Puoi nascondere note e approfondimenti a margine <span class="inline-note-wrapper adv-inline-shell" data-widget-type="inline-note" contenteditable="false"><span class="inline-note-marker">💬</span><span class="inline-note-data" style="display: none;">Questo appunto appare passando il mouse sopra l'icona e viene raccolto a fine pagina!</span></span> che non spezzano la lettura del testo principale.
                        </p>

                        <h2>4. Riservatezza Assoluta</h2>
                        <p>Questo Workspace è salvato nella cartella del tuo computer che hai appena selezionato. <b>Nessun dato viene inviato a server esterni</b>: le tue note, i database e le immagini sono al sicuro e sotto il tuo esclusivo controllo.</p>
                        <p><br></p>
                    `.trim(),
                    isMarked: true,
                    expanded: true,
                    createdAt: now,
                    updatedAt: now,
                    revId: initialRevId,
                    _baseRevId: initialRevId,
                    _isDraft: false,
                    _isDirty: true
                });
            }

            if (typeof AdvancedTable !== 'undefined') {
                AdvancedTable.ensureSystemPropertiesDB();
            }

            UI.setContinuousEdit(true);

            Store.isDirty = true;
            await Store.saveToFile();

            // Pulisce qualsiasi vecchio residuo di recovery presente in IndexedDB
            if (typeof Store.clearLocalBackup === 'function') {
                await Store.clearLocalBackup();
            }

            Store._finalizeUIAfterLoad();

            if (AppState.notes.length > 0) {
                UI.selectNote(AppState.notes[0].id);
            }
            UI.showToast(I18n.t('store_workspace.toast_workspace_connected_saved'), "success");

        } catch (err) {
            if (err.name !== 'AbortError') alert(I18n.t('store_workspace.alert_workspace_creation_error', { error: err.message }));
        }
    },

    _isValidBackupPayload: (parsedData) => {
        if (!parsedData) return false;
        if (Array.isArray(parsedData)) {
            return parsedData.length > 0 && parsedData.every(n => n && typeof n === 'object' && ('id' in n || 'title' in n || 'content' in n));
        }
        if (typeof parsedData !== 'object') return false;
        if (parsedData.format === 'vanilladesk_db_schema_v1') return false;
        if (parsedData.type === 'vanilladesk_modpack_v2') return false;
        return Array.isArray(parsedData.notes);
    },

    _decryptAndProcess: async (text) => {
        try {
            if (CryptoUtils.isEncrypted(text)) {
                const password = await UI.PasswordManager.promptForOpen();
                if (!password) return false; 
                try {
                    const decryptedJson = await CryptoUtils.decrypt(text, password);
                    const parsed = JSON.parse(decryptedJson);
                    if (!Store._isValidBackupPayload(parsed)) {
                        alert(I18n.t('store_workspace.alert_invalid_file_format'));
                        return false;
                    }
                    AppState.documentPassword = password; 
                    Store._processLoadedMonolith(parsed);
                    return true;
                } catch (err) { alert(I18n.t('store_workspace.alert_wrong_password_or_corrupted')); return false; }
            } else {
                const parsed = JSON.parse(text);
                if (!Store._isValidBackupPayload(parsed)) {
                    alert(I18n.t('store_workspace.alert_invalid_file_format'));
                    return false;
                }
                AppState.documentPassword = null;
                Store._processLoadedMonolith(parsed);
                return true;
            }
        } catch (e) { alert(I18n.t('store_workspace.alert_invalid_file_format')); return false; }
    },

    _decryptAndProcessFragment: async (text, type, entityId = null) => {
        let jsonStr = text;
        
        if (CryptoUtils.isEncrypted(text)) {
            if (!AppState.documentPassword) {
                const password = await UI.PasswordManager.promptForOpen("Sblocca il Workspace");
                if (!password) return false;
                AppState.documentPassword = password;
            }
            try { 
                jsonStr = await CryptoUtils.decrypt(text, AppState.documentPassword); 
            } catch (e) { 
                throw new Error("DECRYPT_FAIL"); 
            }
        }

        const data = JSON.parse(jsonStr);
        const cryptoPrefix = AppState.documentPassword ? "ENC_" : "RAW_";

        if (type === 'index') {
            AppState.workspaceId = data.workspaceId || ('ws_' + Store.generateId());
            if (data.vaultSalt && /^[0-9a-fA-F]{32}$/.test(data.vaultSalt)) {
                AppState.vaultSaltHex = data.vaultSalt;
            }
            AppState.templates = data.templates || [];
            AppState.homeCitations = data.homeCitations || [];
            AppState._noteOrderCache = data.noteOrder || []; 
            Store._diskHashes.index = Store._hashObj(data, cryptoPrefix);
        } else if (type === 'note') {
            if (!data.revId) data.revId = Store.generateId();
            data._baseRevId = data.revId;
            AppState.notes.push(data);
            
            // L'hash iniziale viene calcolato pulendo le chiavi volatili (_*) per coerenza assoluta con saveToFile
            const cleanData = { ...data };
            Object.keys(cleanData).forEach(k => { if (k.startsWith('_')) delete cleanData[k]; });
            Store._diskHashes.notes[data.id] = Store._hashObj(cleanData, cryptoPrefix);
        } else if (type === 'database') {
            const dbId = entityId || data.id;
            AppState.databases[dbId] = data;
            
            const realHash = Store._hashObj(data, cryptoPrefix);
            Store._diskHashes.databases[dbId] = realHash;
            Store._baseDatabases[dbId] = JSON.parse(JSON.stringify(data));
        }
        return true;
    },

    _processLoadedMonolith: (parsedData) => {
        AppState.workspaceId = parsedData.workspaceId || ('ws_' + Store.generateId());
        if (parsedData.vaultSalt && /^[0-9a-fA-F]{32}$/.test(parsedData.vaultSalt)) {
            AppState.vaultSaltHex = parsedData.vaultSalt;
        }
        AppState.databases = parsedData.databases || {};
        AppState.homeCitations = parsedData.homeCitations || [];
        AppState.templates = parsedData.templates || []; 

        // Recupero e memorizzazione provvisoria degli asset serializzati nel backup JSON
        if (parsedData.assets && typeof parsedData.assets === 'object') {
            Store._lastImportedAssets = parsedData.assets;
            for (const [filename, dataUrl] of Object.entries(parsedData.assets)) {
                if (filename.startsWith('img_')) {
                    Editor.imageCache[filename] = dataUrl;
                } else if (filename.startsWith('aud_')) {
                    Editor.audioCache[filename] = dataUrl;
                }
            }
        } else {
            Store._lastImportedAssets = null;
        }

        let rawNotes = Array.isArray(parsedData) ? parsedData : (parsedData.notes || []);
        const parser = new DOMParser();

        AppState.notes = rawNotes.map(note => {
            if (Array.isArray(note.content)) note.content = note.content.join('');
            
            if (note.content) {
                let contentHTML = note.content;
                const imgRegex = /data-image-ref=["']([^"']+)["']/g;
                let match;
                while ((match = imgRegex.exec(contentHTML)) !== null) {
                    const filename = match[1];
                    if (Editor.imageCache[filename]) {
                        contentHTML = contentHTML.replace(new RegExp(`src=["'][^"']*["']\\s*data-image-ref=["']${filename}["']`, 'g'), `src="${Editor.imageCache[filename]}" data-image-ref="${filename}"`);
                    }
                }
                const audRegex = /data-audio-ref=["']([^"']+)["']/g;
                while ((match = audRegex.exec(contentHTML)) !== null) {
                    const filename = match[1];
                    if (Editor.audioCache[filename]) {
                        contentHTML = contentHTML.replace(new RegExp(`src=["'][^"']*["']\\s*data-audio-ref=["']${filename}["']`, 'g'), `src="${Editor.audioCache[filename]}" data-audio-ref="${filename}"`);
                    }
                }
                note.content = contentHTML;
            }

            if (note.content && note.content.includes('data-state')) {
                let changed = false;
                const doc = parser.parseFromString(note.content, 'text/html');
                doc.querySelectorAll('.adv-widget-shell, .adv-table-wrapper, .adv-journal-wrapper').forEach(el => {
                    if (el.hasAttribute('data-state')) {
                        try { AppState.databases[el.id] = JSON.parse(el.getAttribute('data-state').replace(/&quot;/g, '"')); el.removeAttribute('data-state'); changed = true; } catch(e) {}
                    }
                });
                if (changed) note.content = doc.body.innerHTML;
            }

            if (!note.revId) note.revId = Store.generateId();
            note._baseRevId = note.revId;
            return note;
        });

        Object.keys(AppState.databases).forEach(id => {
            Store._baseDatabases[id] = JSON.parse(JSON.stringify(AppState.databases[id]));
        });
    }
});

// Inizializzazione ricevitore sincronizzazione live tra finestre (Workflow Studio <-> VanillaDesk <-> Multi-Schede)
if (typeof BroadcastChannel !== 'undefined') {
    try {
        Store._syncChannel = new BroadcastChannel('vanilladesk_sync');
        Store._syncChannel.onmessage = async (event) => {
            const data = event.data;
            if (!data) return;

            // Isolamento rigoroso: se la scheda non ha un workspace aperto o il messaggio proviene da un workspace diverso, scarta subito
            if ((!AppState.workspaceHandle && AppState.storageMode !== 'idb') || !AppState.workspaceId || !data.workspaceId) return;
            if (data.workspaceId !== AppState.workspaceId) return;

            if (data.type === 'db_saved' && data.tableId) {
                if (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable.forceRecalculate === 'function') {
                    // Sincronizzazione automatica silenziosa senza toast di disturbo
                    AdvancedTable.forceRecalculate(data.tableId, true);
                }
            } 
            else if (data.type === 'note_saved' && data.noteId) {
                const noteId = data.noteId;
                const currentOpenId = AppState.currentNoteId;

                if (currentOpenId !== noteId) {
                    // Nota NON correntemente aperta
                    const syncRes = await Store.syncNoteFromDisk(noteId);
                    if (syncRes.status === 'success' && syncRes.note) {
                        const existingNote = Store.getNote(noteId);
                        if (existingNote) {
                            if (!existingNote._isDirty) {
                                if (typeof Editor !== 'undefined' && typeof Editor.invalidateNoteHistory === 'function') {
                                    Editor.invalidateNoteHistory(noteId);
                                }
                                const curExp = existingNote.expanded;
                                const curToc = existingNote._tocCollapsed;
                                const curScroll = existingNote._lastScroll;
                                Object.assign(existingNote, syncRes.note);
                                if (curExp !== undefined) existingNote.expanded = curExp;
                                if (curToc !== undefined) existingNote._tocCollapsed = curToc;
                                if (curScroll !== undefined) existingNote._lastScroll = curScroll;
                                existingNote._baseRevId = syncRes.note.revId || existingNote.revId;
                                existingNote._isDirty = false;
                            }
                        } else {
                            syncRes.note._baseRevId = syncRes.note.revId;
                            AppState.notes.push(syncRes.note);
                        }
                    } else if (syncRes.status === 'deleted') {
                        if (typeof Editor !== 'undefined' && typeof Editor.invalidateNoteHistory === 'function') {
                            Editor.invalidateNoteHistory(noteId);
                        }
                        const idx = AppState.notes.findIndex(n => n.id === noteId);
                        if (idx > -1) AppState.notes.splice(idx, 1);
                        if (typeof AdvancedTable !== 'undefined' && AdvancedTable.deleteSystemPropertiesRow) {
                            AdvancedTable.deleteSystemPropertiesRow(noteId);
                        }
                    }
                    if (typeof UI !== 'undefined' && typeof UI.renderTree === 'function') {
                        UI.renderTree();
                    }
                } else {
                    // Nota aperta nella scheda corrente: ricarica dal disco solo se non ci sono modifiche pendenti
                    const currentNote = Store.getNote(noteId);
                    if (currentNote && !currentNote._isDirty) {
                        const syncRes = await Store.syncNoteFromDisk(noteId);
                        if (syncRes.status === 'success' && syncRes.note) {
                            if (typeof Editor !== 'undefined' && typeof Editor.invalidateNoteHistory === 'function') {
                                Editor.invalidateNoteHistory(noteId);
                            }
                            const curExp = currentNote.expanded;
                            const curToc = currentNote._tocCollapsed;
                            const curScroll = currentNote._lastScroll;
                            Object.assign(currentNote, syncRes.note);
                            if (curExp !== undefined) currentNote.expanded = curExp;
                            if (curToc !== undefined) currentNote._tocCollapsed = curToc;
                            if (curScroll !== undefined) currentNote._lastScroll = curScroll;
                            currentNote._baseRevId = syncRes.note.revId || currentNote.revId;
                            currentNote._isDirty = false;

                            const titleInput = document.getElementById('noteTitle');
                            const contentDiv = document.getElementById('noteContent');
                            if (titleInput) titleInput.value = currentNote.title || "";
                            if (contentDiv) {
                                contentDiv.innerHTML = currentNote.content || "<p><br></p>";
                                if (typeof Editor !== 'undefined') {
                                    if (Editor.hydrateMedia) Editor.hydrateMedia(contentDiv);
                                    if (Editor.saveSnapshot) Editor.saveSnapshot();
                                }
                                if (typeof WidgetManager !== 'undefined') {
                                    WidgetManager.mountAll(contentDiv);
                                }
                                if (typeof CitationManager !== 'undefined') {
                                    CitationManager.renderLiveCitations();
                                }
                            }
                            if (typeof UI !== 'undefined' && typeof UI.renderTree === 'function') {
                                UI.renderTree();
                            }
                        } else if (syncRes.status === 'deleted') {
                            if (typeof Editor !== 'undefined' && typeof Editor.invalidateNoteHistory === 'function') {
                                Editor.invalidateNoteHistory(noteId);
                            }
                            const idx = AppState.notes.findIndex(n => n.id === noteId);
                            if (idx > -1) AppState.notes.splice(idx, 1);
                            if (typeof AdvancedTable !== 'undefined' && AdvancedTable.deleteSystemPropertiesRow) {
                                AdvancedTable.deleteSystemPropertiesRow(noteId);
                            }
                            if (typeof UI !== 'undefined' && typeof UI.renderTree === 'function') {
                                UI.renderTree();
                            }
                            if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
                                UI.showToast(I18n.t('store_workspace.toast_note_not_available'), "warning");
                            }
                            UI.goHome();
                        }
                    }
                }
            }
        };
    } catch(e) {}
}