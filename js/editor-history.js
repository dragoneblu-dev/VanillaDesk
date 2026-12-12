/**
 * EditorHistory.js
 * Mixin per Undo, Redo e Snapshot tracking con Tokenizzazione Immagini, Audio
 * e Re-Idratazione dello stato RAM di tutti i Widget complessi.
 * Ripristino matematico della posizione del cursore per elenchi numerati, liste, blocchi di testo,
 * intestazioni e blocchi di codice (incluso il ripristino della posizione dopo taglio/cancellazione di selezioni estese).
 * Cattura dello snapshot e inserimento del marcatore cursore eseguiti interamente off-DOM su cloneNode(true),
 * lasciando intatti i nodi di testo, la Selection attiva e la composizione durante la digitazione.
 * Parametro forcePush su saveSnapshot per bypassare il controllo di deduplicazione
 * durante le mutazioni asincrone da trascinamento testo, garantendo la creazione corretta del punto di ripristino.
 * Al ripristino di uno snapshot di Undo/Redo, le note collegate (record_note)
 * che erano state messe nel cestino a seguito della cancellazione della riga vengono automaticamente de-archiviate
 * (rimozione di deletedAt), eliminando i puntatori "Pagina Orfana".
 * Caching delle stringhe Base64 dei widget per evitare serializzazioni JSON e btoa() ridondanti
 * durante la digitazione di testo ordinario, eliminando il micro-stuttering da Garbage Collector.
 * Al ripristino Undo/Redo in prossimità di liste UL/OL, il cursore viene fatto atterrare
 * direttamente dentro il <li> della lista invece che su noteContent, eliminando la creazione di <p></p> parassiti da parte di Blink.
 * Depurazione automatica della classe transitoria .adv-cell-selected
 * dagli snapshot e azzeramento selettore TableManager.Selection al ripristino per garantire il funzionamento perfetto di Ctrl+Z e Ctrl+Y.
 * Preservazione assoluta della selezione attiva per comandi di formattazione (B, I, Colori)
 * e neutralizzazione del fallback a riga 1 mediante ancoraggio al blocco corrente su ripristino Undo.
 * Storico multi-nota LRU (_historyCache, max 5 note modificate) con strip dei data-b64-state dei widget autonomi (database, pivot, journal, buttonbar) al cambio nota per garantire integrità Cross-DB e minimo consumo RAM.
 * FIX I18N TOOLBAR UNDO/REDO: Selezione dei pulsanti tramite #btnUndo e #btnRedo in updateUndoRedoUI() per supportare tutte le lingue.
 * FIX COLUMNS SYNC IN SNAPSHOT: _buildHistorySnapshot sincronizza dal DOM vivo lo stato dei widget .widget-type-columns prima della serializzazione Base64.
 */
Object.assign(Editor, {
    undoStack: [],
    redoStack: [],
    _historyCache: new Map(),
    MAX_CACHED_NOTES: 4,
    isTyping: false,
    typingTimer: null,

    _b64Cache: new Map(),

    imageCache: {},
    audioCache: {}, 

    updateUndoRedoUI: () => {
        const undoBtn = document.getElementById('btnUndo');
        const redoBtn = document.getElementById('btnRedo');
        
        if (undoBtn) {
            if (Editor.undoStack.length === 0) {
                undoBtn.disabled = true;
                undoBtn.style.opacity = '0.3';
                undoBtn.style.cursor = 'default';
            } else {
                undoBtn.disabled = false;
                undoBtn.style.opacity = '1';
                undoBtn.style.cursor = 'pointer';
            }
        }
        
        if (redoBtn) {
            if (Editor.redoStack.length === 0) {
                redoBtn.disabled = true;
                redoBtn.style.opacity = '0.3';
                redoBtn.style.cursor = 'default';
            } else {
                redoBtn.disabled = false;
                redoBtn.style.opacity = '1';
                redoBtn.style.cursor = 'pointer';
            }
        }
    },

    clearHistory: (clearAll = false) => {
        Editor.undoStack = [];
        Editor.redoStack = [];
        Editor.isTyping = false;
        clearTimeout(Editor.typingTimer);
        if (Editor._b64Cache) Editor._b64Cache.clear();
        if (clearAll && Editor._historyCache) Editor._historyCache.clear();
        Editor.updateUndoRedoUI();
    },

    clearAllHistory: () => {
        Editor.clearHistory(true);
    },

    invalidateNoteHistory: (noteId) => {
        if (!noteId) return;
        if (Editor._historyCache) Editor._historyCache.delete(noteId);
        if (typeof AppState !== 'undefined' && AppState.currentNoteId === noteId) {
            Editor.clearHistory(false);
        }
    },

    _stripAutonomousWidgetStates: (html) => {
        if (!html || typeof html !== 'string' || !html.includes('data-b64-state')) return html;
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = html;
        let changed = false;
        tempDiv.querySelectorAll('[data-b64-state]').forEach(el => {
            const wType = el.getAttribute('data-widget-type');
            const isCodeOrCols = wType === 'code' || wType === 'columns' ||
                el.classList.contains('code-wrapper') || el.classList.contains('widget-type-columns');
            if (!isCodeOrCols) {
                el.removeAttribute('data-b64-state');
                changed = true;
            }
        });
        return changed ? tempDiv.innerHTML : html;
    },

    switchNoteHistory: (oldNoteId, newNoteId) => {
        if (oldNoteId && oldNoteId === newNoteId) return;

        Editor.isTyping = false;
        clearTimeout(Editor.typingTimer);

        if (oldNoteId && (Editor.undoStack.length > 0 || Editor.redoStack.length > 0)) {
            const sanitizedUndo = Editor.undoStack.map(Editor._stripAutonomousWidgetStates);
            const sanitizedRedo = Editor.redoStack.map(Editor._stripAutonomousWidgetStates);

            if (Editor._historyCache.has(oldNoteId)) {
                Editor._historyCache.delete(oldNoteId);
            }
            Editor._historyCache.set(oldNoteId, {
                undoStack: sanitizedUndo,
                redoStack: sanitizedRedo
            });

            while (Editor._historyCache.size > Editor.MAX_CACHED_NOTES) {
                const oldestKey = Editor._historyCache.keys().next().value;
                Editor._historyCache.delete(oldestKey);
            }
        }

        if (newNoteId && Editor._historyCache.has(newNoteId)) {
            const cached = Editor._historyCache.get(newNoteId);
            Editor._historyCache.delete(newNoteId);
            Editor.undoStack = cached.undoStack || [];
            Editor.redoStack = cached.redoStack || [];
        } else {
            Editor.undoStack = [];
            Editor.redoStack = [];
        }

        if (Editor._b64Cache) Editor._b64Cache.clear();
        Editor.updateUndoRedoUI();
    },

    registerTypingStart: (key) => {
        const wordBoundaries = [' ', '.', ',', ';', ':', '!', '?', 'Enter', 'Tab'];

        if (wordBoundaries.includes(key)) {
            // Un delimitatore di parola (spazio o punteggiatura) conclude la parola corrente.
            // Reset di isTyping senza forzare uno snapshot anticipato prima dell'inserimento del tasto nel DOM.
            clearTimeout(Editor.typingTimer);
            if (Editor.isTyping) {
                Editor.isTyping = false;
            }

            // Per Invio e Tab (cambio riga o blocco) consolidiamo immediatamente lo snapshot
            if (key === 'Enter' || key === 'Tab') {
                Editor.saveSnapshot();
            }
        } else {
            // Primo carattere della nuova parola: scatta UN SOLO snapshot dello stato di partenza
            if (!Editor.isTyping) {
                Editor.saveSnapshot();
                Editor.isTyping = true;
            }
            // Digitazione continua della parola: rinnova il timer di inattività
            clearTimeout(Editor.typingTimer);
            Editor.typingTimer = setTimeout(() => {
                Editor.saveSnapshot();
                Editor.isTyping = false;
            }, 750); 
        }
    },

    _resolveOrphanedAsset: (assetId, tag, attrName) => {
        if (!AppState.notes) return null;
        
        const mime = tag === 'img' ? 'image' : 'audio';

        for (let i = 0; i < AppState.notes.length; i++) {
            const content = AppState.notes[i].content;
            if (!content) continue;
            
            const tokenIndex = content.indexOf(assetId);
            if (tokenIndex !== -1) {
                const regex = new RegExp(`<${tag}[^>]*src=(['"])(data:${mime}\\/[^'"]+)\\1[^>]*${attrName}=['"]${assetId}['"]`, 'i');
                const match = content.match(regex);
                if (match) return match[2];

                const regexFallback = new RegExp(`<${tag}[^>]*src=(['"])(data:${mime}\\/[^'"]+)\\1`, 'gi');
                let fallbackMatch;
                while ((fallbackMatch = regexFallback.exec(content)) !== null) {
                    if (fallbackMatch[2].length > 100) return fallbackMatch[2];
                }
            }
        }
        return null;
    },

    // Estrazione sicura off-DOM per la cronologia: registra le coordinate del cursore in sola lettura
    // e inietta il marcatore esclusivamente sul nodo clonato, senza mai mutare il DOM vivo dell'editor.
    _buildHistorySnapshot: (liveEditorElement) => {
        let codeWrapperId = null;
        let codeCaretPos = null;
        let caretPath = null;
        let caretOffset = 0;

        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && liveEditorElement.contains(sel.anchorNode)) {
            const node = sel.anchorNode;
            const preNode = node.nodeType === 3 ? node.parentNode.closest('.code-content') : (node.closest ? node.closest('.code-content') : null);

            if (preNode) {
                const range = sel.getRangeAt(0);
                const sPos = Editor._getCodeOffset(preNode, range.startContainer, range.startOffset);
                const ePos = Editor._getCodeOffset(preNode, range.endContainer, range.endOffset);
                const activeCodeBlockWrapper = preNode.closest('.code-wrapper, [data-widget-type="code"]');
                if (activeCodeBlockWrapper && activeCodeBlockWrapper.id) {
                    codeWrapperId = activeCodeBlockWrapper.id;
                    codeCaretPos = Math.max(sPos, ePos);
                }
            } else if (sel.isCollapsed) {
                const range = sel.getRangeAt(0);
                const path = [];
                let curr = range.startContainer;
                while (curr && curr !== liveEditorElement) {
                    const p = curr.parentNode;
                    if (!p) break;
                    path.unshift(Array.prototype.indexOf.call(p.childNodes, curr));
                    curr = p;
                }
                if (curr === liveEditorElement) {
                    caretPath = path;
                    caretOffset = range.startOffset;
                }
            }
        }

        // Clonazione profonda 1:1 per preservare esattamente la struttura childNodes/TextNode
        const tempDiv = liveEditorElement.cloneNode(true);

        // Iniezione del marker di cronologia esclusivamente nel clone off-DOM
        if (caretPath !== null) {
            let targetNode = tempDiv;
            for (let i = 0; i < caretPath.length; i++) {
                const idx = caretPath[i];
                if (!targetNode || !targetNode.childNodes || idx < 0 || idx >= targetNode.childNodes.length) {
                    targetNode = null;
                    break;
                }
                targetNode = targetNode.childNodes[idx];
            }

            if (targetNode) {
                const marker = document.createElement('span');
                marker.id = 'history-undo-marker-temp';
                marker.style.display = 'none';

                if (targetNode.nodeType === Node.TEXT_NODE) {
                    const len = targetNode.nodeValue ? targetNode.nodeValue.length : 0;
                    const safeOffset = Math.min(Math.max(0, caretOffset), len);
                    const parent = targetNode.parentNode;
                    if (parent) {
                        if (safeOffset === 0) {
                            parent.insertBefore(marker, targetNode);
                        } else if (safeOffset >= len) {
                            parent.insertBefore(marker, targetNode.nextSibling);
                        } else {
                            const afterText = targetNode.splitText(safeOffset);
                            parent.insertBefore(marker, afterText);
                        }
                    }
                } else if (targetNode.nodeType === Node.ELEMENT_NODE) {
                    const safeIdx = Math.min(Math.max(0, caretOffset), targetNode.childNodes.length);
                    const refChild = targetNode.childNodes[safeIdx] || null;
                    targetNode.insertBefore(marker, refChild);
                }
            }
        }

        // Pulizia della classe temporanea di selezione multicella per non inquinare lo snapshot storico
        tempDiv.querySelectorAll('.adv-cell-selected').forEach(c => c.classList.remove('adv-cell-selected'));

        tempDiv.querySelectorAll('img').forEach(img => {
            const src = img.getAttribute('src');
            
            if (!src || src.trim() === '') {
                const imgId = img.getAttribute('data-image-ref');
                if (imgId && !Editor.imageCache[imgId]) {
                    const recoveredBase64 = Editor._resolveOrphanedAsset(imgId, 'img', 'data-image-ref');
                    if (recoveredBase64) {
                        Editor.imageCache[imgId] = recoveredBase64;
                    }
                }
                return; 
            }

            if (src && src.startsWith('data:image')) {
                let imgId = Object.keys(Editor.imageCache).find(key => Editor.imageCache[key] === src);

                if (!imgId) {
                    imgId = 'img_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
                    Editor.imageCache[imgId] = src;
                }

                img.setAttribute('data-image-ref', imgId);
                img.removeAttribute('src');
            }
        });

        // Codifica e Tokenizzazione AUDIO
        tempDiv.querySelectorAll('audio').forEach(aud => {
            const src = aud.getAttribute('src');
            
            if (!src || src.trim() === '') {
                const audId = aud.getAttribute('data-audio-ref');
                if (audId && !Editor.audioCache[audId]) {
                    const recoveredBase64 = Editor._resolveOrphanedAsset(audId, 'audio', 'data-audio-ref');
                    if (recoveredBase64) {
                        Editor.audioCache[audId] = recoveredBase64;
                    }
                }
                return; 
            }

            if (src && src.startsWith('data:audio')) {
                let audId = Object.keys(Editor.audioCache).find(key => Editor.audioCache[key] === src);

                if (!audId) {
                    audId = 'aud_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
                    Editor.audioCache[audId] = src;
                }

                aud.setAttribute('data-audio-ref', audId);
                aud.removeAttribute('src');
            }
        });

        // Serializzazione atomica in Base64 dello stato di TUTTI i widget supportati da AppState.databases
        const widgetSelector = '.adv-widget-shell, .adv-table-wrapper, .adv-journal-wrapper, .code-wrapper, .adv-action-button-wrapper, .widget-type-columns';
        const liveWidgets = liveEditorElement.querySelectorAll(widgetSelector);
        const cloneWidgets = tempDiv.querySelectorAll(widgetSelector);

        for (let i = 0; i < liveWidgets.length; i++) {
            const liveWidget = liveWidgets[i];
            const cloneWidget = cloneWidgets[i];
            if (!cloneWidget) continue;

            if (codeWrapperId && codeCaretPos !== null && liveWidget.id === codeWrapperId) {
                cloneWidget.setAttribute('data-undo-caret', codeCaretPos);
            }

            const trueId = liveWidget.id.split('_cited_')[0];
            if (!trueId) continue;

            let serializedJson = '';

            // Per i blocchi codice, allinea preventivamente il testo esatto digitato
            const livePre = liveWidget.querySelector('pre.code-content');
            if (livePre) {
                let currentText = livePre.innerText;
                if (currentText.endsWith('\n\n')) currentText = currentText.slice(0, -1);
                else if (currentText.endsWith('\n') && currentText !== '\n') currentText = currentText.slice(0, -1);
                const codeState = { ...(AppState.databases && AppState.databases[trueId] ? AppState.databases[trueId] : { title: I18n.t('code_widget.default_title'), language: 'none' }), content: currentText };
                serializedJson = JSON.stringify(codeState);
            } else if (liveWidget.classList.contains('widget-type-columns') && AppState.databases && AppState.databases[trueId] && typeof ColumnManager !== 'undefined') {
                ColumnManager.syncStateFromDOM(liveWidget.id);
                serializedJson = JSON.stringify(AppState.databases[trueId]);
            } else if (AppState.databases && AppState.databases[trueId]) {
                // Serializzazione diretta senza clonazione profonda ridondante
                serializedJson = JSON.stringify(AppState.databases[trueId]);
            }

            if (serializedJson) {
                try {
                    let b64State = '';
                    const cached = Editor._b64Cache ? Editor._b64Cache.get(trueId) : null;
                    
                    // Riutilizzo istantaneo della stringa Base64 cached se il JSON del widget non è mutato
                    if (cached && cached.json === serializedJson) {
                        b64State = cached.b64;
                    } else {
                        b64State = btoa(unescape(encodeURIComponent(serializedJson)));
                        if (!Editor._b64Cache) Editor._b64Cache = new Map();
                        Editor._b64Cache.set(trueId, { json: serializedJson, b64: b64State });
                    }
                    
                    cloneWidget.setAttribute('data-b64-state', b64State);
                } catch (e) {}
            }
        }

        // Il secondo parametro (true) preserva il marcatore di cronologia per il riposizionamento del cursore
        return Editor.minifyHTMLForStorage(tempDiv.innerHTML, true);
    },

    saveSnapshot: (forcePush = false) => {
        const editor = document.getElementById('noteContent');
        if (!editor) return;

        const htmlToSave = Editor._buildHistorySnapshot(editor);

        // Evita duplicazioni di snapshot identici nel contenuto a meno che non sia forzato (es. Drag & Drop atomico)
        if (!forcePush && Editor.undoStack.length > 0) {
            const cleanRegex = /<span id="history-undo-marker-temp"[^>]*><\/span>/gi;
            const cleanLast = Editor.undoStack[Editor.undoStack.length - 1].replace(cleanRegex, '');
            const cleanNew = htmlToSave.replace(cleanRegex, '');
            if (cleanLast === cleanNew) {
                // Il testo è identico: aggiorniamo l'ultimo snapshot con la nuova posizione del cursore
                Editor.undoStack[Editor.undoStack.length - 1] = htmlToSave;
                return;
            }
        }

        Editor.undoStack.push(htmlToSave);
        if (Editor.undoStack.length > 50) Editor.undoStack.shift();
        Editor.redoStack = [];
        
        Editor.updateUndoRedoUI();
    },

    _restoreSnapshotWithCursor: (htmlData) => {
        // Pulizia preliminare della selezione multicella per non lasciare classi o popover orfani
        if (typeof TableManager !== 'undefined' && TableManager.Selection && typeof TableManager.Selection.clearSelection === 'function') {
            TableManager.Selection.clearSelection();
        }

        const editor = document.getElementById('noteContent');
        const scrollArea = document.querySelector('.editor-scroll-content');
        
        const currentScrollTop = scrollArea ? scrollArea.scrollTop : 0;

        // CATTURA INTELLIGENTE DEL BLOCCO ATTIVO: prima di rimpiazzare l'HTML, memorizziamo l'indice del blocco
        // in cui si trova l'utente per impedire che gli snapshot privi di marker sbalzino il cursore a riga 1
        let targetBlockIndex = -1;
        const currentSel = window.getSelection();
        if (currentSel && currentSel.rangeCount > 0 && editor.contains(currentSel.anchorNode)) {
            const curRange = currentSel.getRangeAt(0);
            let curBlock = curRange.startContainer.nodeType === 3 ? curRange.startContainer.parentNode : curRange.startContainer;
            curBlock = curBlock.closest('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th');
            
            if (curBlock && editor.contains(curBlock)) {
                const allBlocks = Array.from(editor.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th'));
                targetBlockIndex = allBlocks.indexOf(curBlock);
            }
        }

        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = htmlData;

        tempDiv.querySelectorAll('img[data-image-ref]').forEach(img => {
            const imgId = img.getAttribute('data-image-ref');
            if (Editor.imageCache[imgId]) {
                img.setAttribute('src', Editor.imageCache[imgId]);
            } else {
                const recovered = Editor._resolveOrphanedAsset(imgId, 'img', 'data-image-ref');
                if (recovered) {
                    Editor.imageCache[imgId] = recovered;
                    img.setAttribute('src', recovered);
                }
            }
        });

        // Decodifica e Re-Iniezione AUDIO
        tempDiv.querySelectorAll('audio[data-audio-ref]').forEach(aud => {
            const audId = aud.getAttribute('data-audio-ref');
            if (Editor.audioCache[audId]) {
                aud.setAttribute('src', Editor.audioCache[audId]);
            } else {
                const recovered = Editor._resolveOrphanedAsset(audId, 'audio', 'data-audio-ref');
                if (recovered) {
                    Editor.audioCache[audId] = recovered;
                    aud.setAttribute('src', recovered);
                }
            }
        });

        // Re-idratazione universale in RAM per tutti i widget memorizzati in data-b64-state
        tempDiv.querySelectorAll('[data-b64-state]').forEach(wrapper => {
            const b64 = wrapper.getAttribute('data-b64-state');
            if (b64) {
                try {
                    const stateObj = JSON.parse(decodeURIComponent(escape(atob(b64))));
                    const trueId = wrapper.id.split('_cited_')[0];
                    if (!AppState.databases) AppState.databases = {};
                    AppState.databases[trueId] = stateObj;

                    // Ri-attivazione automatica delle note collegate soft-deleted
                    if (stateObj && Array.isArray(stateObj.columns) && Array.isArray(stateObj.rows)) {
                        const recordNoteCols = stateObj.columns.filter(c => c.type === 'record_note');
                        if (recordNoteCols.length > 0 && AppState.notes) {
                            stateObj.rows.forEach(r => {
                                if (!r.cells) return;
                                recordNoteCols.forEach(c => {
                                    const linkedNoteId = r.cells[c.id];
                                    if (linkedNoteId) {
                                        const noteObj = Store.getNote(linkedNoteId);
                                        if (noteObj && noteObj.deletedAt) {
                                            delete noteObj.deletedAt;
                                            noteObj._isDirty = true;
                                        }
                                    }
                                });
                            });
                        }
                    }
                } catch(e) {}
                wrapper.removeAttribute('data-b64-state');
            }
        });

        // Rimuove eventuali gusci di widget autonomi privi sia di data-b64-state sia di stato in AppState.databases (es. eliminati dopo il cambio nota)
        tempDiv.querySelectorAll('[data-widget-type="database"], [data-widget-type="pivot"], [data-widget-type="journal"], [data-widget-type="buttonbar"], .adv-table-wrapper, .adv-journal-wrapper, .adv-action-button-wrapper').forEach(wrapper => {
            if (!wrapper.id) return;
            const trueId = wrapper.id.split('_cited_')[0];
            if (!AppState.databases || !AppState.databases[trueId]) {
                wrapper.remove();
            }
        });

        editor.innerHTML = tempDiv.innerHTML;

        let codeWidgetId = null;
        let codeCaretPos = null;

        const wrapperWithCaret = editor.querySelector('.code-wrapper[data-undo-caret], [data-widget-type="code"][data-undo-caret]');
        if (wrapperWithCaret) {
            codeCaretPos = parseInt(wrapperWithCaret.getAttribute('data-undo-caret'), 10);
            codeWidgetId = wrapperWithCaret.id;
            wrapperWithCaret.removeAttribute('data-undo-caret');
        }

        // Re-idratazione e montaggio di tutti i widget ripristinati
        if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll(editor);

        // RIPOSIZIONAMENTO MATEMATICO DEL CURSORE NEL PUNTO ESATTO DEL SALVATAGGIO
        if (codeWidgetId && codeCaretPos !== null) {
            const wrapper = document.getElementById(codeWidgetId);
            if (wrapper) {
                const freshPre = wrapper.querySelector('pre.code-content');
                if (freshPre) {
                    freshPre.focus({ preventScroll: true }); 
                    Editor._setCodeOffset(freshPre, codeCaretPos, codeCaretPos);
                }
            }
        } else {
            const marker = editor.querySelector('#history-undo-marker-temp');
            if (marker) {
                const parent = marker.parentNode;
                const prev = marker.previousSibling;
                const next = marker.nextSibling;
                
                const range = document.createRange();

                if (prev && prev.nodeType === Node.TEXT_NODE) {
                    range.setStart(prev, prev.nodeValue.length);
                    range.collapse(true);
                } else if (next && next.nodeType === Node.TEXT_NODE) {
                    range.setStart(next, 0);
                    range.collapse(true);
                } else if (next && next.tagName && ['UL', 'OL'].includes(next.tagName)) {
                    // Cursore prima di una lista: atterra all'inizio del primo <li> invece che nudo su noteContent
                    const firstLi = next.querySelector('li');
                    if (firstLi) {
                        range.setStart(firstLi, 0);
                        range.collapse(true);
                    } else {
                        range.setStartBefore(next);
                        range.collapse(true);
                    }
                } else if (prev && prev.tagName && ['UL', 'OL'].includes(prev.tagName)) {
                    // Cursore dopo una lista: atterra alla fine dell'ultimo <li> invece che nudo su noteContent
                    const lastLi = prev.querySelector('li:last-child') || prev.lastElementChild;
                    if (lastLi) {
                        range.selectNodeContents(lastLi);
                        range.collapse(false);
                    } else {
                        range.setStartAfter(prev);
                        range.collapse(true);
                    }
                } else if (next) {
                    range.setStartBefore(next);
                    range.collapse(true);
                } else if (prev) {
                    range.setStartAfter(prev);
                    range.collapse(true);
                } else if (parent) {
                    range.setStart(parent, 0);
                    range.collapse(true);
                }

                marker.remove();

                // Se l'elemento è rimasto vuoto (es. <li> o <p> vuoto), assicura la presenza di un <br>
                if (parent && parent.childNodes.length === 0 && ['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(parent.tagName)) {
                    parent.innerHTML = '<br>';
                    range.setStart(parent, 0);
                    range.collapse(true);
                }

                // Focus PRIMA di assegnare il range alla selezione per impedire reset da parte del browser
                let focusNode = parent;
                const editableTarget = focusNode && focusNode.closest ? focusNode.closest('[contenteditable="true"]') : null;
                if (editableTarget && editableTarget !== editor) {
                    editableTarget.focus({ preventScroll: true });
                } else {
                    editor.focus({ preventScroll: true });
                }

                const sel = window.getSelection();
                sel.removeAllRanges();
                sel.addRange(range);

                // Scorrimento dolce se il cursore ripristinato si trova fuori dalla visuale
                if (focusNode && focusNode.scrollIntoView) {
                    focusNode.scrollIntoView({ behavior: 'auto', block: 'nearest' });
                }
            } else {
                // SMART FALLBACK ANTI-SALTO A RIGA 1:
                // Se lo snapshot non possiede un marker (es. salvato prima di applicare grassetto o colore con selezione estesa),
                // non chiamiamo editor.focus() a vuoto. Posizioniamo il cursore nel blocco esatto in cui l'utente stava lavorando!
                let fallbackTarget = null;
                if (targetBlockIndex >= 0) {
                    const newBlocks = Array.from(editor.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th'));
                    if (newBlocks[targetBlockIndex]) {
                        fallbackTarget = newBlocks[targetBlockIndex];
                    } else if (newBlocks.length > 0) {
                        fallbackTarget = newBlocks[Math.min(targetBlockIndex, newBlocks.length - 1)];
                    }
                }

                if (!fallbackTarget) {
                    // Fallback secondario: trova il blocco visibile all'altezza dello scroll corrente
                    const allBlocks = Array.from(editor.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, pre, td, th'));
                    for (const b of allBlocks) {
                        if (b.offsetTop >= currentScrollTop) {
                            fallbackTarget = b;
                            break;
                        }
                    }
                    if (!fallbackTarget) fallbackTarget = editor.lastElementChild || editor.firstElementChild;
                }

                if (fallbackTarget) {
                    const fallbackRange = document.createRange();
                    fallbackRange.selectNodeContents(fallbackTarget);
                    fallbackRange.collapse(false);

                    const sel = window.getSelection();
                    sel.removeAllRanges();
                    sel.addRange(fallbackRange);

                    const editableTarget = fallbackTarget.closest('[contenteditable="true"]') || editor;
                    editableTarget.focus({ preventScroll: true });

                    if (scrollArea) {
                        scrollArea.scrollTop = currentScrollTop;
                    }
                } else {
                    editor.focus({ preventScroll: true });
                    if (scrollArea) {
                        scrollArea.scrollTop = currentScrollTop;
                    }
                }
            }
        }

        if (typeof UI !== 'undefined' && UI.handleEditorInput) UI.handleEditorInput();
    },

    undo: () => {
        Editor.isTyping = false;
        clearTimeout(Editor.typingTimer);
        
        if (typeof CodeManager !== 'undefined' && CodeManager._typingTimer) {
             clearTimeout(CodeManager._typingTimer);
        }

        if (Editor.undoStack.length > 0) {
            const editor = document.getElementById('noteContent');

            const htmlToSaveForRedo = Editor._buildHistorySnapshot(editor);
            Editor.redoStack.push(htmlToSaveForRedo);

            let snap = Editor.undoStack.pop();
            
            // Pulisce via solo i marcatori di history per fare un paragone accurato del DOM
            const cleanRegex = /<span id="history-undo-marker-temp"[^>]*><\/span>/gi;
            const cleanForComparison = (html) => {
                if (!html) return '';
                return html.replace(cleanRegex, '')
                           .replace(/ data-undo-caret="[^"]*"/g, '');
            };

            const currentHtmlClean = cleanForComparison(htmlToSaveForRedo);
            const snapHtmlClean = cleanForComparison(snap);
            
            if (currentHtmlClean === snapHtmlClean && Editor.undoStack.length > 0) {
                snap = Editor.undoStack.pop();
            }

            Editor._restoreSnapshotWithCursor(snap);
            Editor.updateToolbarFormatting();
            Editor.updateUndoRedoUI();
        }
    },

    redo: () => {
        Editor.isTyping = false;
        clearTimeout(Editor.typingTimer);
        
        if (typeof CodeManager !== 'undefined' && CodeManager._typingTimer) {
             clearTimeout(CodeManager._typingTimer);
        }

        if (Editor.redoStack.length > 0) {
            const editor = document.getElementById('noteContent');

            const htmlToSaveForUndo = Editor._buildHistorySnapshot(editor);
            Editor.undoStack.push(htmlToSaveForUndo);

            const snap = Editor.redoStack.pop();
            Editor._restoreSnapshotWithCursor(snap);
            Editor.updateToolbarFormatting();
            Editor.updateUndoRedoUI();
        }
    }
});