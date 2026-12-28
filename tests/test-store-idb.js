/**
 * tests/test-store-idb.js
 * Suite Modulare di Collaudo Unitario e di Integrazione.
 * Modulo testato: store-idb (js/store-idb.js)
 * Nota: usa uno storage IndexedDB simulato in memoria per non alterare il vero ProNotesDB del browser.
 */

describe("Store IndexedDB (js/store-idb.js): CRUD, Transazione Atomica, Workspace & GC", () => {

    const createFakeIDB = () => {
        const storesData = {
            backupStore: new Map(),
            idb_workspaces: new Map(),
            idb_notes: new Map(),
            idb_databases: new Map(),
            idb_assets: new Map()
        };

        const keyToStr = (k) => Array.isArray(k) ? JSON.stringify(k) : String(k);
        const clone = (v) => (v === undefined ? undefined : (v instanceof Blob ? v : (v && typeof v === 'object' ? { ...v } : v)));

        const makeObjectStore = (storeName, tx) => {
            const map = storesData[storeName];
            const makeReq = (value) => {
                const req = { result: value, onsuccess: null, onerror: null };
                setTimeout(() => { if (req.onsuccess) req.onsuccess({ target: req }); }, 0);
                return req;
            };

            return {
                put: (val, explicitKey) => {
                    let key;
                    if (storeName === 'idb_workspaces') key = val.id;
                    else if (storeName === 'idb_notes' || storeName === 'idb_databases') key = [val.workspaceId, val.id];
                    else if (storeName === 'idb_assets') key = [val.workspaceId, val.name];
                    else key = explicitKey;

                    map.set(keyToStr(key), { rawKey: key, value: clone(val) });
                    tx._scheduleComplete();
                    return makeReq(key);
                },
                get: (key) => {
                    const entry = map.get(keyToStr(key));
                    return makeReq(entry ? clone(entry.value) : undefined);
                },
                getAll: () => {
                    const list = Array.from(map.values()).map(e => clone(e.value));
                    return makeReq(list);
                },
                delete: (key) => {
                    map.delete(keyToStr(key));
                    tx._scheduleComplete();
                    return makeReq(undefined);
                },
                index: (indexName) => ({
                    getAll: (wsId) => {
                        if (indexName !== 'by_workspace') return makeReq([]);
                        const list = Array.from(map.values())
                            .filter(e => e.value && e.value.workspaceId === wsId)
                            .map(e => clone(e.value));
                        return makeReq(list);
                    },
                    openKeyCursor: (range) => {
                        const targetWs = range && range.value !== undefined ? range.value : range;
                        const matchingKeys = Array.from(map.values())
                            .filter(e => e.value && e.value.workspaceId === targetWs)
                            .map(e => e.rawKey);
                        let i = 0;
                        const req = { result: null, onsuccess: null, onerror: null };
                        const step = () => {
                            if (i < matchingKeys.length) {
                                const cursor = {
                                    primaryKey: matchingKeys[i++],
                                    continue: () => setTimeout(step, 0)
                                };
                                req.result = cursor;
                                if (req.onsuccess) req.onsuccess({ target: req });
                            } else {
                                req.result = null;
                                if (req.onsuccess) req.onsuccess({ target: req });
                            }
                        };
                        setTimeout(step, 0);
                        return req;
                    }
                })
            };
        };

        const db = {
            version: Store.DB_VERSION,
            objectStoreNames: {
                contains: (name) => Object.prototype.hasOwnProperty.call(storesData, name)
            },
            close: () => {},
            onversionchange: null,
            transaction: (_storeNames, _mode) => {
                let completeTimer = null;
                const tx = {
                    oncomplete: null,
                    onerror: null,
                    onabort: null,
                    error: null,
                    _completed: false,
                    _scheduleComplete: () => {
                        if (tx._completed) return;
                        clearTimeout(completeTimer);
                        completeTimer = setTimeout(() => {
                            if (!tx._completed && !tx._failed) {
                                tx._completed = true;
                                if (tx.oncomplete) tx.oncomplete();
                            }
                        }, 8);
                    },
                    objectStore: (name) => makeObjectStore(name, tx)
                };
                tx._scheduleComplete();
                return tx;
            }
        };

        return { db, storesData };
    };

    const snapshot = () => ({
        initDB: Store.initDB,
        activeDB: Store._activeDB,
        openingPromise: Store._openingPromise,
        isSavingFile: Store._isSavingFile,
        saveQueuePending: Store._saveQueuePending,
        isConflictResolving: Store._isConflictResolving,
        needsPhysicalGC: Store._needsPhysicalGC,
        isDirty: Store.isDirty,
        diskHashes: Store._diskHashes,
        baseDatabases: Store._baseDatabases,
        clearLocalBackup: Store.clearLocalBackup,
        finalizeUIAfterLoad: Store._finalizeUIAfterLoad,
        scanActiveEntities: Store.scanActiveEntities,
        syncChannel: Store._syncChannel,
        notes: AppState.notes,
        databases: AppState.databases,
        templates: AppState.templates,
        homeCitations: AppState.homeCitations,
        currentNoteId: AppState.currentNoteId,
        storageMode: AppState.storageMode,
        workspaceId: AppState.workspaceId,
        idbWorkspaceId: AppState.idbWorkspaceId,
        workspaceHandle: AppState.workspaceHandle,
        assetsHandle: AppState.assetsHandle,
        fileName: AppState.fileName,
        documentPassword: AppState.documentPassword,
        vaultSaltHex: AppState.vaultSaltHex,
        lastBackupAt: AppState.lastBackupAt,
        imageCache: Editor.imageCache,
        audioCache: Editor.audioCache,
        undoStack: Editor.undoStack,
        redoStack: Editor.redoStack,
        idbKeyRange: window.IDBKeyRange,
        prompt: window.prompt,
        alert: window.alert,
        showStatus: UI.showStatus,
        showToast: UI.showToast,
        updateFileName: UI.updateFileName,
        selectNote: UI.selectNote,
        setContinuousEdit: UI.setContinuousEdit,
        promptForOpen: UI.PasswordManager ? UI.PasswordManager.promptForOpen : null,
        cryptoEncrypt: CryptoUtils.encrypt,
        cryptoDecrypt: CryptoUtils.decrypt,
        lsMode: localStorage.getItem('vanilladesk_storage_mode'),
        lsWs: localStorage.getItem('vanilladesk_active_idb_ws')
    });

    const restore = (s) => {
        Store.initDB = s.initDB;
        Store._activeDB = s.activeDB;
        Store._openingPromise = s.openingPromise;
        Store._isSavingFile = s.isSavingFile;
        Store._saveQueuePending = s.saveQueuePending;
        Store._isConflictResolving = s.isConflictResolving;
        Store._needsPhysicalGC = s.needsPhysicalGC;
        Store.isDirty = s.isDirty;
        Store._diskHashes = s.diskHashes;
        Store._baseDatabases = s.baseDatabases;
        Store.clearLocalBackup = s.clearLocalBackup;
        Store._finalizeUIAfterLoad = s.finalizeUIAfterLoad;
        Store.scanActiveEntities = s.scanActiveEntities;
        Store._syncChannel = s.syncChannel;
        AppState.notes = s.notes;
        AppState.databases = s.databases;
        AppState.templates = s.templates;
        AppState.homeCitations = s.homeCitations;
        AppState.currentNoteId = s.currentNoteId;
        AppState.storageMode = s.storageMode;
        AppState.workspaceId = s.workspaceId;
        AppState.idbWorkspaceId = s.idbWorkspaceId;
        AppState.workspaceHandle = s.workspaceHandle;
        AppState.assetsHandle = s.assetsHandle;
        AppState.fileName = s.fileName;
        AppState.documentPassword = s.documentPassword;
        AppState.vaultSaltHex = s.vaultSaltHex;
        AppState.lastBackupAt = s.lastBackupAt;
        Editor.imageCache = s.imageCache;
        Editor.audioCache = s.audioCache;
        Editor.undoStack = s.undoStack;
        Editor.redoStack = s.redoStack;
        window.IDBKeyRange = s.idbKeyRange;
        window.prompt = s.prompt;
        window.alert = s.alert;
        UI.showStatus = s.showStatus;
        UI.showToast = s.showToast;
        UI.updateFileName = s.updateFileName;
        UI.selectNote = s.selectNote;
        UI.setContinuousEdit = s.setContinuousEdit;
        if (UI.PasswordManager && s.promptForOpen) UI.PasswordManager.promptForOpen = s.promptForOpen;
        CryptoUtils.encrypt = s.cryptoEncrypt;
        CryptoUtils.decrypt = s.cryptoDecrypt;
        if (s.lsMode !== null) localStorage.setItem('vanilladesk_storage_mode', s.lsMode);
        else localStorage.removeItem('vanilladesk_storage_mode');
        if (s.lsWs !== null) localStorage.setItem('vanilladesk_active_idb_ws', s.lsWs);
        else localStorage.removeItem('vanilladesk_active_idb_ws');
    };

    const setupFakeEnv = () => {
        const fake = createFakeIDB();
        Store.initDB = async () => fake.db;
        window.IDBKeyRange = { only: (v) => ({ value: v }) };
        UI.showStatus = () => {};
        UI.showToast = () => {};
        UI.updateFileName = () => {};
        UI.selectNote = () => {};
        UI.setContinuousEdit = () => {};
        Store.clearLocalBackup = async () => {};
        Store._finalizeUIAfterLoad = () => {};
        window.alert = () => {};
        return fake;
    };

    test("Costanti schema IndexedDB definite correttamente", () => {
        Assert.strictEqual(Store.DB_NAME, 'ProNotesDB');
        Assert.strictEqual(Store.DB_VERSION, 3);
        Assert.strictEqual(Store.STORE_BACKUP, 'backupStore');
        Assert.strictEqual(Store.STORE_WORKSPACES, 'idb_workspaces');
        Assert.strictEqual(Store.STORE_NOTES, 'idb_notes');
        Assert.strictEqual(Store.STORE_DATABASES, 'idb_databases');
        Assert.strictEqual(Store.STORE_ASSETS, 'idb_assets');
    });

    test("initDB riutilizza _activeDB valido e lo resetta se mancano objectStore", async () => {
        const snap = snapshot();
        const fake = createFakeIDB();
        let closed = false;

        try {
            Store._activeDB = fake.db;
            Store._openingPromise = null;
            const res = await Store.initDB();
            Assert.strictEqual(res, fake.db);

            // Simula DB obsoleto privo di idb_assets
            Store._activeDB = {
                objectStoreNames: { contains: (n) => n !== Store.STORE_ASSETS },
                close: () => { closed = true; }
            };
            const origOpen = indexedDB.open;
            indexedDB.open = () => {
                const req = { result: fake.db, onsuccess: null, onerror: null, onupgradeneeded: null, onblocked: null };
                setTimeout(() => { if (req.onsuccess) req.onsuccess(); }, 0);
                return req;
            };
            try {
                const reopened = await Store.initDB();
                Assert.isTrue(closed);
                Assert.strictEqual(reopened, fake.db);
            } finally {
                indexedDB.open = origOpen;
            }
        } finally {
            restore(snap);
        }
    });

    test("CRUD asset: idbSaveAsset, idbGetAsset, idbListAssets, idbDeleteAsset", async () => {
        const snap = snapshot();
        setupFakeEnv();
        try {
            Assert.strictEqual(await Store.idbGetAsset(null, 'a'), null);
            Assert.strictEqual((await Store.idbListAssets(null)).length, 0);
            Assert.isFalse(await Store.idbDeleteAsset(null, 'a'));

            const blob1 = new Blob(['abc'], { type: 'image/png' });
            const blob2 = new Blob(['xyz123'], { type: 'audio/mp3' });
            await Store.idbSaveAsset('ws1', 'img_1.png', blob1, 'image/png');
            await Store.idbSaveAsset('ws1', 'aud_1.mp3', blob2, 'audio/mp3');
            await Store.idbSaveAsset('ws2', 'img_other.png', blob1, 'image/png');

            const got = await Store.idbGetAsset('ws1', 'img_1.png');
            Assert.isNotNull(got);
            Assert.strictEqual(got.type, 'image/png');
            Assert.strictEqual(got.size, 3);

            const listWs1 = await Store.idbListAssets('ws1');
            Assert.strictEqual(listWs1.length, 2);

            Assert.isTrue(await Store.idbDeleteAsset('ws1', 'img_1.png'));
            Assert.strictEqual(await Store.idbGetAsset('ws1', 'img_1.png'), null);
            Assert.strictEqual((await Store.idbListAssets('ws1')).length, 1);
        } finally {
            restore(snap);
        }
    });

    test("idbGetNote e idbGetDatabase: lettura in chiaro (rimuove workspaceId) e cifrata", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        try {
            fake.storesData.idb_notes.set(JSON.stringify(['ws1', 'n1']), {
                rawKey: ['ws1', 'n1'],
                value: { workspaceId: 'ws1', id: 'n1', title: 'Test', content: '<p>ok</p>', isEncrypted: false }
            });
            const n = await Store.idbGetNote('ws1', 'n1');
            Assert.strictEqual(n.title, 'Test');
            Assert.strictEqual(n.workspaceId, undefined);

            fake.storesData.idb_databases.set(JSON.stringify(['ws1', 'db1']), {
                rawKey: ['ws1', 'db1'],
                value: { workspaceId: 'ws1', id: 'db1', title: 'Scuola', rows: [], isEncrypted: false }
            });
            const d = await Store.idbGetDatabase('ws1', 'db1');
            Assert.strictEqual(d.title, 'Scuola');
            Assert.strictEqual(d.workspaceId, undefined);

            // Percorso cifrato
            AppState.documentPassword = 'secret';
            CryptoUtils.decrypt = async (payload, pwd) => {
                Assert.strictEqual(pwd, 'secret');
                return payload.replace('ENC:', '');
            };
            fake.storesData.idb_notes.set(JSON.stringify(['ws1', 'n_enc']), {
                rawKey: ['ws1', 'n_enc'],
                value: { workspaceId: 'ws1', id: 'n_enc', isEncrypted: true, payload: 'ENC:{"id":"n_enc","title":"Segreta"}' }
            });
            const nEnc = await Store.idbGetNote('ws1', 'n_enc');
            Assert.strictEqual(nEnc.title, 'Segreta');
            Assert.strictEqual(await Store.idbGetNote('ws1', 'missing'), null);
        } finally {
            restore(snap);
        }
    });

    test("idbClearWorkspaceData preserva o rimuove gli asset in base al parametro clearAssets", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        try {
            fake.storesData.idb_notes.set('["ws1","n1"]', { rawKey: ['ws1', 'n1'], value: { workspaceId: 'ws1', id: 'n1' } });
            fake.storesData.idb_databases.set('["ws1","d1"]', { rawKey: ['ws1', 'd1'], value: { workspaceId: 'ws1', id: 'd1' } });
            fake.storesData.idb_assets.set('["ws1","img_1.png"]', { rawKey: ['ws1', 'img_1.png'], value: { workspaceId: 'ws1', name: 'img_1.png' } });

            await Store.idbClearWorkspaceData('ws1', false);
            Assert.strictEqual(fake.storesData.idb_notes.size, 0);
            Assert.strictEqual(fake.storesData.idb_databases.size, 0);
            Assert.strictEqual(fake.storesData.idb_assets.size, 1);

            await Store.idbClearWorkspaceData('ws1', true);
            Assert.strictEqual(fake.storesData.idb_assets.size, 0);
        } finally {
            restore(snap);
        }
    });

    test("idbListWorkspaces ordina per updatedAt decrescente e idbDeleteWorkspace elimina tutto", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        try {
            fake.storesData.idb_workspaces.set('ws_old', { rawKey: 'ws_old', value: { id: 'ws_old', name: 'Vecchio', updatedAt: 100 } });
            fake.storesData.idb_workspaces.set('ws_new', { rawKey: 'ws_new', value: { id: 'ws_new', name: 'Nuovo', updatedAt: 500 } });
            fake.storesData.idb_notes.set('["ws_old","n1"]', { rawKey: ['ws_old', 'n1'], value: { workspaceId: 'ws_old', id: 'n1' } });
            fake.storesData.idb_assets.set('["ws_old","img_1.png"]', { rawKey: ['ws_old', 'img_1.png'], value: { workspaceId: 'ws_old', name: 'img_1.png' } });

            const list = await Store.idbListWorkspaces();
            Assert.strictEqual(list.length, 2);
            Assert.strictEqual(list[0].id, 'ws_new');
            Assert.strictEqual(list[1].id, 'ws_old');

            await Store.idbDeleteWorkspace('ws_old');
            const after = await Store.idbListWorkspaces();
            Assert.strictEqual(after.length, 1);
            Assert.strictEqual(after[0].id, 'ws_new');
            Assert.strictEqual(fake.storesData.idb_notes.size, 0);
            Assert.strictEqual(fake.storesData.idb_assets.size, 0);
        } finally {
            restore(snap);
        }
    });

    test("saveToIndexedDB salva differenzialmente, esegue GC con Undo Stack (#9) e invia BroadcastChannel", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        const posted = [];
        let clearedBackup = false;

        try {
            AppState.storageMode = 'idb';
            AppState.workspaceId = 'ws_save';
            AppState.fileName = 'MioWS';
            AppState.documentPassword = null;
            AppState.currentNoteId = null;
            AppState.notes = [{ id: 'n_keep', title: 'Keep', content: '<img data-image-ref="img_keep.png">', _isDirty: true }];
            AppState.databases = { adv_tbl_1: { id: 'adv_tbl_1', title: 'DB', columns: [], rows: [] } };
            Editor.undoStack = ['<img data-image-ref="img_undo.png">'];
            Store._diskHashes = { notes: {}, databases: {}, index: '' };
            Store._needsPhysicalGC = true;
            Store._syncChannel = { postMessage: (msg) => posted.push(msg) };
            Store.clearLocalBackup = async () => { clearedBackup = true; };

            // Dati obsoleti da rimuovere via GC + allegato in undoStack da preservare
            fake.storesData.idb_notes.set('["ws_save","n_dead"]', { rawKey: ['ws_save', 'n_dead'], value: { workspaceId: 'ws_save', id: 'n_dead' } });
            fake.storesData.idb_assets.set('["ws_save","img_dead.png"]', { rawKey: ['ws_save', 'img_dead.png'], value: { workspaceId: 'ws_save', name: 'img_dead.png' } });
            fake.storesData.idb_assets.set('["ws_save","img_undo.png"]', { rawKey: ['ws_save', 'img_undo.png'], value: { workspaceId: 'ws_save', name: 'img_undo.png' } });

            await Store.saveToIndexedDB();

            Assert.isFalse(Store._needsPhysicalGC);
            Assert.isFalse(Store.isDirty);
            Assert.isTrue(clearedBackup);
            Assert.isFalse(AppState.notes[0]._isDirty);
            Assert.isTrue(fake.storesData.idb_notes.has('["ws_save","n_keep"]'));
            Assert.isFalse(fake.storesData.idb_notes.has('["ws_save","n_dead"]'));
            Assert.isFalse(fake.storesData.idb_assets.has('["ws_save","img_dead.png"]'));
            Assert.isTrue(fake.storesData.idb_assets.has('["ws_save","img_undo.png"]'), "La GC su IDB deve preservare gli asset ancora in Undo Stack");
            Assert.isTrue(posted.some(m => m.type === 'note_saved' && m.noteId === 'n_keep'));
            Assert.isTrue(posted.some(m => m.type === 'db_saved' && m.tableId === 'adv_tbl_1'));
        } finally {
            restore(snap);
        }
    });

    test("saveToIndexedDB gestisce coda (_isSavingFile) e ignora modalità non-IDB", async () => {
        const snap = snapshot();
        setupFakeEnv();
        try {
            Store._isSavingFile = true;
            Store._saveQueuePending = false;
            await Store.saveToIndexedDB();
            Assert.isTrue(Store._saveQueuePending);

            Store._isSavingFile = false;
            Store._saveQueuePending = false;
            AppState.storageMode = 'ram';
            await Store.saveToIndexedDB();
            Assert.isFalse(Store._isSavingFile);
        } finally {
            restore(snap);
        }
    });

    test("createBrowserWorkspace crea nota di benvenuto, imposta localStorage e annulla su nome vuoto", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        let selectedId = null;
        UI.selectNote = (id) => { selectedId = id; };

        try {
            AppState.notes = [{ id: 'existing', title: 'Old', content: '' }];
            AppState.storageMode = 'ram';
            window.prompt = () => '';
            await Store.createBrowserWorkspace('');
            Assert.strictEqual(AppState.notes.length, 1);

            await Store.createBrowserWorkspace('TestBrowserWS');
            Assert.strictEqual(AppState.storageMode, 'idb');
            Assert.strictEqual(AppState.fileName, 'TestBrowserWS');
            Assert.strictEqual(AppState.notes.length, 1);
            Assert.strictEqual(selectedId, AppState.notes[0].id);
            Assert.strictEqual(localStorage.getItem('vanilladesk_storage_mode'), 'idb');
            Assert.strictEqual(localStorage.getItem('vanilladesk_active_idb_ws'), AppState.workspaceId);
            Assert.isTrue(fake.storesData.idb_workspaces.has(AppState.workspaceId));
        } finally {
            restore(snap);
        }
    });

    test("openBrowserWorkspace carica dati, rispetta noteOrder e gestisce workspace cifrati", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        try {
            Assert.isFalse(await Store.openBrowserWorkspace('non_esiste'));

            fake.storesData.idb_workspaces.set('ws_plain', {
                rawKey: 'ws_plain',
                value: { id: 'ws_plain', name: 'Chiaro', isEncrypted: false, noteOrder: ['n2', 'n1'], templates: [], homeCitations: [] }
            });
            fake.storesData.idb_notes.set('["ws_plain","n1"]', { rawKey: ['ws_plain', 'n1'], value: { workspaceId: 'ws_plain', id: 'n1', title: 'N1' } });
            fake.storesData.idb_notes.set('["ws_plain","n2"]', { rawKey: ['ws_plain', 'n2'], value: { workspaceId: 'ws_plain', id: 'n2', title: 'N2' } });
            fake.storesData.idb_databases.set('["ws_plain","d1"]', { rawKey: ['ws_plain', 'd1'], value: { workspaceId: 'ws_plain', id: 'd1', title: 'DB1' } });

            const ok = await Store.openBrowserWorkspace('ws_plain');
            Assert.isTrue(ok);
            Assert.strictEqual(AppState.storageMode, 'idb');
            Assert.strictEqual(AppState.notes[0].id, 'n2');
            Assert.strictEqual(AppState.notes[1].id, 'n1');
            Assert.strictEqual(AppState.databases.d1.title, 'DB1');

            // Workspace cifrato: annullamento password
            fake.storesData.idb_workspaces.set('ws_enc', {
                rawKey: 'ws_enc',
                value: { id: 'ws_enc', name: 'Cifrato', isEncrypted: true, encryptedPayload: 'ENC:{}' }
            });
            AppState.documentPassword = null;
            UI.PasswordManager.promptForOpen = async () => null;
            Assert.isFalse(await Store.openBrowserWorkspace('ws_enc'));
        } finally {
            restore(snap);
        }
    });

    test("deleteBrowserWorkspace resetta lo stato solo se si elimina il workspace attivo", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        try {
            fake.storesData.idb_workspaces.set('ws_act', { rawKey: 'ws_act', value: { id: 'ws_act', name: 'Attivo' } });
            fake.storesData.idb_workspaces.set('ws_oth', { rawKey: 'ws_oth', value: { id: 'ws_oth', name: 'Altro' } });

            AppState.storageMode = 'idb';
            AppState.workspaceId = 'ws_act';
            AppState.notes = [{ id: 'n1' }];

            await Store.deleteBrowserWorkspace('ws_oth');
            Assert.strictEqual(AppState.workspaceId, 'ws_act');
            Assert.strictEqual(AppState.notes.length, 1);

            await Store.deleteBrowserWorkspace('ws_act');
            Assert.strictEqual(AppState.storageMode, 'ram');
            Assert.strictEqual(AppState.workspaceId, null);
            Assert.strictEqual(AppState.notes.length, 0);
        } finally {
            restore(snap);
        }
    });

    test("renameBrowserWorkspace rinomina e aggiorna AppState.fileName se attivo", async () => {
        const snap = snapshot();
        const fake = setupFakeEnv();
        let renamedUI = null;
        UI.updateFileName = (name) => { renamedUI = name; };

        try {
            fake.storesData.idb_workspaces.set('ws_ren', { rawKey: 'ws_ren', value: { id: 'ws_ren', name: 'Vecchio', updatedAt: 1 } });
            AppState.storageMode = 'idb';
            AppState.workspaceId = 'ws_ren';
            AppState.fileName = 'Vecchio';

            Assert.isFalse(await Store.renameBrowserWorkspace('ws_ren', '   '));
            Assert.isFalse(await Store.renameBrowserWorkspace('ws_missing', 'Nuovo'));

            const ok = await Store.renameBrowserWorkspace('ws_ren', '  Nuovo Nome  ');
            Assert.isTrue(ok);
            Assert.strictEqual(AppState.fileName, 'Nuovo Nome');
            Assert.strictEqual(renamedUI, 'Nuovo Nome');
            Assert.strictEqual(fake.storesData.idb_workspaces.get('ws_ren').value.name, 'Nuovo Nome');
        } finally {
            restore(snap);
        }
    });

});