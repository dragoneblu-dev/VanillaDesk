/**
 * tests/test-store-data-safety.js
 * Suite di collaudo per i fix di integrità e sicurezza dati (#1, #2, #3, #4, #5, #6, #8, #9).
 */

describe("Store & Trash Data Safety (Fix #1, #2, #3, #4, #5, #6, #8, #9)", () => {

    const makeMockDir = (filesMap = {}, dirsMap = {}) => {
        const makeFileHandle = (name, content) => ({
            kind: 'file',
            name,
            getFile: async () => (content instanceof Blob ? content : new Blob([content], { type: 'text/plain' }))
        });
        return {
            kind: 'directory',
            name: 'MockWs',
            getFileHandle: async (name) => {
                if (!(name in filesMap)) {
                    const err = new Error('NotFoundError');
                    err.name = 'NotFoundError'; 
                    throw err;
                }
                return makeFileHandle(name, filesMap[name]);
            },
            getDirectoryHandle: async (name, opts) => {
                if (!(name in dirsMap)) {
                    if (opts && opts.create) {
                        dirsMap[name] = makeMockDir({}, {});
                        return dirsMap[name];
                    }
                    const err = new Error('NotFoundError');
                    err.name = 'NotFoundError';
                    throw err;
                }
                return dirsMap[name];
            },
            values: async function* () {
                for (const [k, v] of Object.entries(filesMap)) {
                    yield makeFileHandle(k, v);
                }
                for (const [k, v] of Object.entries(dirsMap)) {
                    yield v;
                }
            }
        };
    };

    const snapshotGlobals = () => ({
        notes: AppState.notes,
        databases: AppState.databases,
        homeCitations: AppState.homeCitations,
        templates: AppState.templates,
        currentNoteId: AppState.currentNoteId,
        workspaceHandle: AppState.workspaceHandle,
        assetsHandle: AppState.assetsHandle,
        storageMode: AppState.storageMode,
        workspaceId: AppState.workspaceId,
        idbWorkspaceId: AppState.idbWorkspaceId,
        fileName: AppState.fileName,
        documentPassword: AppState.documentPassword,
        vaultSaltHex: AppState.vaultSaltHex,
        noteOrderCache: AppState._noteOrderCache,
        diskHashes: Store._diskHashes,
        baseDatabases: Store._baseDatabases,
        pendingRecoveryData: Store._pendingRecoveryData,
        needsPhysicalGC: Store._needsPhysicalGC,
        isDirty: Store.isDirty,
        imageCache: Editor.imageCache,
        audioCache: Editor.audioCache,
        undoStack: Editor.undoStack,
        redoStack: Editor.redoStack,
        showDirectoryPicker: window.showDirectoryPicker,
        showOpenFilePicker: window.showOpenFilePicker,
        confirm: window.confirm,
        alert: window.alert,
        clearLocalBackup: Store.clearLocalBackup,
        idbClearWorkspaceData: Store.idbClearWorkspaceData,
        saveToIndexedDB: Store.saveToIndexedDB,
        saveToFile: Store.saveToFile,
        deleteOrphanedAssets: Store.deleteOrphanedAssets,
        finalizeUIAfterLoad: Store._finalizeUIAfterLoad,
        promptForOpen: UI.PasswordManager ? UI.PasswordManager.promptForOpen : null,
        showToast: UI.showToast,
        renderTree: UI.renderTree,
        trashOpen: UI.Trash.open,
        lsMode: localStorage.getItem('vanilladesk_storage_mode'),
        lsIdbWs: localStorage.getItem('vanilladesk_active_idb_ws')
    });

    const restoreGlobals = (s) => {
        AppState.notes = s.notes;
        AppState.databases = s.databases;
        AppState.homeCitations = s.homeCitations;
        AppState.templates = s.templates;
        AppState.currentNoteId = s.currentNoteId;
        AppState.workspaceHandle = s.workspaceHandle;
        AppState.assetsHandle = s.assetsHandle;
        AppState.storageMode = s.storageMode;
        AppState.workspaceId = s.workspaceId;
        AppState.idbWorkspaceId = s.idbWorkspaceId;
        AppState.fileName = s.fileName;
        AppState.documentPassword = s.documentPassword;
        AppState.vaultSaltHex = s.vaultSaltHex;
        if (s.noteOrderCache !== undefined) AppState._noteOrderCache = s.noteOrderCache;
        else delete AppState._noteOrderCache;
        Store._diskHashes = s.diskHashes;
        Store._baseDatabases = s.baseDatabases;
        Store._pendingRecoveryData = s.pendingRecoveryData;
        Store._needsPhysicalGC = s.needsPhysicalGC;
        Store.isDirty = s.isDirty;
        Editor.imageCache = s.imageCache;
        Editor.audioCache = s.audioCache;
        Editor.undoStack = s.undoStack;
        Editor.redoStack = s.redoStack;
        window.showDirectoryPicker = s.showDirectoryPicker;
        window.showOpenFilePicker = s.showOpenFilePicker;
        window.confirm = s.confirm;
        window.alert = s.alert;
        Store.clearLocalBackup = s.clearLocalBackup;
        Store.idbClearWorkspaceData = s.idbClearWorkspaceData;
        Store.saveToIndexedDB = s.saveToIndexedDB;
        Store.saveToFile = s.saveToFile;
        Store.deleteOrphanedAssets = s.deleteOrphanedAssets;
        Store._finalizeUIAfterLoad = s.finalizeUIAfterLoad;
        if (UI.PasswordManager && s.promptForOpen) UI.PasswordManager.promptForOpen = s.promptForOpen;
        UI.showToast = s.showToast;
        UI.renderTree = s.renderTree;
        UI.Trash.open = s.trashOpen;
        if (s.lsMode !== null) localStorage.setItem('vanilladesk_storage_mode', s.lsMode);
        else localStorage.removeItem('vanilladesk_storage_mode');
        if (s.lsIdbWs !== null) localStorage.setItem('vanilladesk_active_idb_ws', s.lsIdbWs);
        else localStorage.removeItem('vanilladesk_active_idb_ws');
    };

    test("#1 openWorkspace su cartella non valida esegue rollback completo senza toccare crash_recovery", async () => {
        const snap = snapshotGlobals();
        let clearBackupCalled = false;
        const oldHandle = { name: 'OldWs' };
        AppState.workspaceHandle = oldHandle;
        AppState.fileName = 'OldWs';
        AppState.notes = [{ id: 'n_old', title: 'Vecchia', content: '<p>ok</p>' }];
        Editor.undoStack = ['<p>undo_snap</p>'];
        Store.clearLocalBackup = async () => { clearBackupCalled = true; };
        window.alert = () => {};
        window.showDirectoryPicker = async () => makeMockDir({}, {});

        try {
            await Store.openWorkspace();
            Assert.strictEqual(AppState.workspaceHandle, oldHandle);
            Assert.strictEqual(AppState.fileName, 'OldWs');
            Assert.strictEqual(AppState.notes.length, 1);
            Assert.strictEqual(AppState.notes[0].id, 'n_old');
            Assert.strictEqual(Editor.undoStack.length, 1);
            Assert.isFalse(clearBackupCalled, "crash_recovery non deve essere cancellato se la cartella è invalida");
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#1 openWorkspace con password annullata mantiene intatto il workspace precedente", async () => {
        const snap = snapshotGlobals();
        let clearBackupCalled = false;
        const oldHandle = { name: 'OldWs' };
        AppState.workspaceHandle = oldHandle;
        AppState.notes = [{ id: 'n_old', title: 'Vecchia', content: '<p>ok</p>' }];
        Editor.undoStack = ['<p>undo_snap</p>'];
        Store.clearLocalBackup = async () => { clearBackupCalled = true; };
        UI.PasswordManager.promptForOpen = async () => null;
        window.showDirectoryPicker = async () => makeMockDir({ 'index.json': 'PRONOTES_ENC_V1|fake' }, {});

        try {
            await Store.openWorkspace();
            Assert.strictEqual(AppState.workspaceHandle, oldHandle);
            Assert.strictEqual(AppState.notes[0].id, 'n_old');
            Assert.strictEqual(Editor.undoStack.length, 1);
            Assert.isFalse(clearBackupCalled, "crash_recovery non deve essere cancellato se la password viene annullata");
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#2 loadSnapshot su workspace IDB usa GC atomica senza idbClearWorkspaceData", async () => {
        const snap = snapshotGlobals();
        let clearWsCalled = false;
        let saveIdbCalled = false;
        AppState.storageMode = 'idb';
        AppState.workspaceId = 'ws_target';
        AppState.fileName = 'BrowserWs';
        AppState.notes = [{ id: 'old_n', title: 'Old', content: '<p>old</p>' }];
        Store._needsPhysicalGC = false;
        Store.idbClearWorkspaceData = async () => { clearWsCalled = true; };
        Store.saveToIndexedDB = async () => { saveIdbCalled = true; };
        Store._finalizeUIAfterLoad = () => {};
        UI.showToast = () => {};
        window.confirm = () => true;

        const backupJson = JSON.stringify({
            notes: [{ id: 'new_n', title: 'New', content: '<p>new</p>' }],
            databases: {}
        });
        window.showOpenFilePicker = async () => [{
            getFile: async () => ({ name: 'backup.json', text: async () => backupJson })
        }];

        try {
            await Store.loadSnapshot();
            Assert.isFalse(clearWsCalled, "idbClearWorkspaceData non deve svuotare il DB prima del salvataggio atomico");
            Assert.isTrue(Store._needsPhysicalGC, "Store._needsPhysicalGC deve essere attivo per potare i record vecchi in transazione unica");
            Assert.isTrue(saveIdbCalled, "saveToIndexedDB deve essere eseguito");
            Assert.strictEqual(AppState.notes[0].id, 'new_n');
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#3 openWorkspace carica anche file notes/*.json assenti da noteOrder", async () => {
        const snap = snapshotGlobals();
        const notesDir = makeMockDir({
            'n1.json': JSON.stringify({ id: 'n1', parentId: null, title: 'Prima', content: '<p>1</p>' }),
            'n_extra.json': JSON.stringify({ id: 'n_extra', parentId: null, title: 'Extra Sync', content: '<p>2</p>' })
        });
        const dbDir = makeMockDir({});
        const assetsDir = makeMockDir({});
        const rootDir = makeMockDir(
            { 'index.json': JSON.stringify({ workspaceId: 'ws_sync', noteOrder: ['n1'], templates: [], homeCitations: [] }) },
            { notes: notesDir, databases: dbDir, assets: assetsDir }
        );
        window.showDirectoryPicker = async () => rootDir;
        Store.clearLocalBackup = async () => {};
        Store._finalizeUIAfterLoad = () => {};

        try {
            await Store.openWorkspace();
            const ids = AppState.notes.map(n => n.id);
            Assert.strictEqual(ids.length, 2);
            Assert.strictEqual(ids[0], 'n1');
            Assert.isTrue(ids.includes('n_extra'), "La nota assente da noteOrder non deve essere ignorata");
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#4 loadSnapshot con JSON invalido preserva workspaceHandle, Undo e hash", async () => {
        const snap = snapshotGlobals();
        const origHandle = { name: 'DiskWs' };
        const origAssets = { name: 'assets' };
        AppState.storageMode = 'fsaa';
        AppState.workspaceHandle = origHandle;
        AppState.assetsHandle = origAssets;
        AppState.notes = [{ id: 'n_alive', title: 'Viva', content: '<p>ok</p>' }];
        Store._diskHashes = { notes: { n_alive: 'h1' }, databases: {}, index: 'idx1' };
        Store._pendingRecoveryData = { notes: [] };
        Editor.undoStack = ['<p>u1</p>'];
        window.confirm = () => true;
        window.alert = () => {};
        window.showOpenFilePicker = async () => [{
            getFile: async () => ({ name: 'corrupt.json', text: async () => '{not-valid-json' })
        }];

        try {
            await Store.loadSnapshot();
            Assert.strictEqual(AppState.workspaceHandle, origHandle);
            Assert.strictEqual(AppState.assetsHandle, origAssets);
            Assert.strictEqual(Store._diskHashes.notes.n_alive, 'h1');
            Assert.strictEqual(Editor.undoStack.length, 1);
            Assert.isNotNull(Store._pendingRecoveryData);
            Assert.strictEqual(AppState.notes[0].id, 'n_alive');
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#4 loadSnapshot con password annullata preserva workspaceHandle e Undo", async () => {
        const snap = snapshotGlobals();
        const origHandle = { name: 'DiskWs' };
        AppState.storageMode = 'fsaa';
        AppState.workspaceHandle = origHandle;
        AppState.notes = [{ id: 'n_alive', title: 'Viva', content: '<p>ok</p>' }];
        Editor.undoStack = ['<p>u1</p>'];
        UI.PasswordManager.promptForOpen = async () => null;
        window.confirm = () => true;
        window.showOpenFilePicker = async () => [{
            getFile: async () => ({ name: 'enc.json', text: async () => 'PRONOTES_ENC_V1|cipher' })
        }];

        try {
            await Store.loadSnapshot();
            Assert.strictEqual(AppState.workspaceHandle, origHandle);
            Assert.strictEqual(AppState.notes[0].id, 'n_alive');
            Assert.strictEqual(Editor.undoStack.length, 1);
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#5 downloadSnapshot su FSAA include img_* e aud_* ed esclude file non asset", async () => {
        const snap = snapshotGlobals();
        AppState.storageMode = 'fsaa';
        AppState.documentPassword = null;
        AppState.fileName = 'FsaaWs';
        AppState.notes = [{ id: 'n1', title: 'N1', content: '<img data-image-ref="img_t1.png"><audio data-audio-ref="aud_t1.mp3"></audio>' }];
        AppState.assetsHandle = makeMockDir({
            'img_t1.png': new Blob(['PNGDATA'], { type: 'image/png' }),
            'aud_t1.mp3': new Blob(['MP3DATA'], { type: 'audio/mp3' }),
            'other.txt': new Blob(['skip'], { type: 'text/plain' })
        });

        let capturedHref = '';
        let capturedBlob = null;
        const origSavePicker = window.showSaveFilePicker;
        const origCreateObjUrl = URL.createObjectURL;
        const origRevokeObjUrl = URL.revokeObjectURL;
        const origCreateEl = document.createElement.bind(document);
        window.showSaveFilePicker = undefined;
        URL.createObjectURL = (blob) => {
            capturedBlob = blob;
            return 'blob:mock-snapshot';
        };
        URL.revokeObjectURL = () => {};
        document.createElement = (tag) => {
            if (tag === 'a') {
                return {
                    style: {},
                    setAttribute: (k, v) => { if (k === 'href') capturedHref = v; },
                    click: () => {},
                    remove: () => {}
                };
            }
            return origCreateEl(tag);
        };
        const origAppend = document.body.appendChild.bind(document.body);
        document.body.appendChild = (node) => (node && node.click && node.setAttribute ? node : origAppend(node));

        try {
            await Store.downloadSnapshot();
            Assert.isTrue(capturedHref.startsWith('blob:'));
            Assert.isNotNull(capturedBlob);
            const parsed = JSON.parse(await capturedBlob.text());
            Assert.isNotNull(parsed.assets);
            Assert.isTrue(String(parsed.assets['img_t1.png']).startsWith('data:image/png'));
            Assert.isTrue(String(parsed.assets['aud_t1.mp3']).startsWith('data:audio/mp3'));
            Assert.isFalse('other.txt' in parsed.assets);
        } finally {
            window.showSaveFilePicker = origSavePicker;
            URL.createObjectURL = origCreateObjUrl;
            URL.revokeObjectURL = origRevokeObjUrl;
            document.createElement = origCreateEl;
            document.body.appendChild = origAppend;
            restoreGlobals(snap);
        }
    });

    test("#6 _processLoadedMonolith preserva data-audio-ref sui tag <audio>", () => {
        const snap = snapshotGlobals();
        Editor.imageCache = {};
        Editor.audioCache = {};

        try {
            Store._processLoadedMonolith({
                workspaceId: 'ws_mono',
                notes: [{
                    id: 'n_aud',
                    title: 'Audio',
                    content: '<audio src="" data-audio-ref="aud_123.mp3"></audio>'
                }],
                databases: {},
                assets: {
                    'aud_123.mp3': 'data:audio/mp3;base64,AA=='
                }
            });

            const content = AppState.notes[0].content;
            Assert.isTrue(content.includes('data-audio-ref="aud_123.mp3"'), "data-audio-ref deve restare intatto");
            Assert.isFalse(content.includes('data-image-ref="aud_123.mp3"'), "Non deve essere convertito in data-image-ref");
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#8 deleteNote + UI.Trash.restore ricollega record_note senza sovrascrivere una nuova pagina", async () => {
        const snap = snapshotGlobals();
        AppState.notes = [{
            id: 'rec_note_1',
            parentId: null,
            title: 'Scheda',
            content: '<p>dati</p>',
            isRecordNote: true,
            linkedTableId: 'adv_tbl_rec_test',
            linkedRowId: 'r1'
        }];
        AppState.databases = {
            adv_tbl_rec_test: {
                title: 'DB',
                columns: [{ id: 'c_page', name: 'Pagina', type: 'record_note' }],
                rows: [{ id: 'r1', cells: { c_page: 'rec_note_1' } }]
            }
        };
        AppState.currentNoteId = null;
        Store.saveToFile = async () => {};
        UI.renderTree = () => {};
        UI.showToast = () => {};
        UI.Trash.open = () => {};
        window.confirm = () => true;

        try {
            await UI.deleteNote('rec_note_1');
            Assert.strictEqual(AppState.databases.adv_tbl_rec_test.rows[0].cells.c_page, '');
            Assert.strictEqual(AppState.notes[0].linkedColId, 'c_page');

            UI.Trash.restore('rec_note_1');
            Assert.strictEqual(AppState.databases.adv_tbl_rec_test.rows[0].cells.c_page, 'rec_note_1');
            Assert.strictEqual(AppState.notes[0].linkedColId, undefined);

            // Verifica non-clobber: se la cella è già stata rioccupata, restore non la sovrascrive
            await UI.deleteNote('rec_note_1');
            AppState.databases.adv_tbl_rec_test.rows[0].cells.c_page = 'rec_note_new';
            UI.Trash.restore('rec_note_1');
            Assert.strictEqual(AppState.databases.adv_tbl_rec_test.rows[0].cells.c_page, 'rec_note_new');
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#9 UI.Trash.empty e GC IDB preservano gli allegati presenti in Editor.undoStack", async () => {
        const snap = snapshotGlobals();
        let deleteOrphansCalled = false;
        let saveToFileCalled = false;
        AppState.notes = [
            { id: 'n_live', title: 'Live', content: '<p>ok</p>' },
            { id: 'n_del', title: 'Del', content: '<img data-image-ref="img_trash.png">', deletedAt: Date.now() }
        ];
        AppState.currentNoteId = 'n_live';
        Editor.undoStack = ['<img data-image-ref="img_undo.png">'];
        Store.deleteOrphanedAssets = async () => { deleteOrphansCalled = true; return 0; };
        Store.saveToFile = async () => { saveToFileCalled = true; };
        UI.renderTree = () => {};
        UI.showToast = () => {};
        UI.Trash.open = () => {};
        window.confirm = () => true;

        try {
            const withUndo = Store.scanActiveEntities(true);
            Assert.isTrue(withUndo.activeImageIds.has('img_undo.png'), "scanActiveEntities(true) deve preservare img_undo.png da Undo Stack");

            await UI.Trash.empty();
            Assert.isFalse(deleteOrphansCalled, "UI.Trash.empty non deve chiamare deleteOrphanedAssets(includeUndoStack=false)");
            Assert.isTrue(saveToFileCalled, "UI.Trash.empty deve delegare la GC a saveToFile");
        } finally {
            restoreGlobals(snap);
        }
    });

    test("#9 saveToIndexedDB con _needsPhysicalGC invoca scanActiveEntities(true)", async () => {
        const snap = snapshotGlobals();
        const origScan = Store.scanActiveEntities;
        const origInitDB = Store.initDB;
        let receivedIncludeUndo = null;

        AppState.storageMode = 'idb';
        AppState.workspaceId = 'ws_gc_test';
        AppState.documentPassword = null;
        AppState.notes = [];
        AppState.databases = {};
        Store._needsPhysicalGC = true;
        Store._diskHashes = { notes: {}, databases: {}, index: '' };
        Store.clearLocalBackup = async () => {};

        Store.scanActiveEntities = (flag) => {
            receivedIncludeUndo = flag;
            return { activeDbIds: new Set(['SYS_PROPERTIES_DB']), activeImageIds: new Set(), activeAudioIds: new Set(), validNoteIds: new Set() };
        };

        const fakeCursorReq = () => {
            const req = { onsuccess: null };
            setTimeout(() => { if (req.onsuccess) req.onsuccess({ target: { result: null } }); }, 0);
            return req;
        };
        Store.initDB = async () => ({
            transaction: () => {
                const tx = {
                    oncomplete: null,
                    onerror: null,
                    onabort: null,
                    objectStore: () => ({
                        put: () => {},
                        delete: () => {},
                        index: () => ({ openKeyCursor: fakeCursorReq })
                    })
                };
                setTimeout(() => { if (tx.oncomplete) tx.oncomplete(); }, 10);
                return tx;
            }
        });

        try {
            await Store.saveToIndexedDB();
            Assert.strictEqual(receivedIncludeUndo, true, "La GC su IndexedDB deve chiamare scanActiveEntities(true)");
        } finally {
            Store.scanActiveEntities = origScan;
            Store.initDB = origInitDB;
            restoreGlobals(snap);
        }
    });

});