/**
 * ui-notes-lifecycle.js
 * Sottomodulo di UI.
 * Gestione essenziale del ciclo di vita della nota: Creazione, Selezione JIT su disco o IndexedDB,
 * Aggiornamento Real-time del contenuto/titolo e Cancellazione sicura nel Cestino.
 * Sincronizzazione atomica del titolo nell'header superiore su due righe (Workspace + Nota attiva).
 * Quando selectNote viene chiamata per la nota già aperta (es. tasto Apri su citazione
 * o link interno in-page, oppure selezione dalla scheda Segnalibri o click su risultato ricerca), non distrugge il DOM ma esegue direttamente lo scroll verso l'elemento target
 * garantendo la dis-espansione degli antenati collassati; all'apertura di un'altra nota verso refId o anchorText posiziona invece la vista istantaneamente senza scroll animato dalla cima.
 * Centramento affidabile della prima occorrenza di ricerca all'apertura nota (anche dopo reflow UI e caricamento asincrono immagini), reset scroll in caso di match sul solo titolo, guardia post-await su cambi nota rapidi e tutela di _lastScroll durante isSwitchingNote.
 * Supporto a _pendingGoToBookmarkNoteId per aprire una nota posizionandola subito sul segnalibro dal menu contestuale della sidebar.
 * Controllo mirato tramite regex all'apertura nota (ZWS duplicati o intrappolati tra lettere)
 * per avviare la bonifica dei cuscinetti solo in presenza di reali anomalie.
 * Calcolo esatto delle sotto-note e dei soli database primari reali (escluse viste/pivot e citazioni) su eliminazione ramo.
 * Isolamento creazione sotto-note con bypass di syncWidgetsForNote sulle note bozza.
 * Applicazione automatica dello stato spellcheck (true/false) all'apertura della nota.
 * Memorizzazione e innesco dell'evidenziazione temporanea sulla riga quando si torna indietro da una record note.
 * Normalizzazione degli spazi multipli nel titolo differita su blur per evitare salti del cursore durante la digitazione.
 * Parametrizzazione di UI.deleteNote(noteId) per supportare l'eliminazione diretta dalla sidebar senza cambiare la nota aperta.
 * Transizione storico multi-nota LRU tramite Editor.switchNoteHistory in addNote/selectNote e invalidazione su aggiornamento esterno da disco.
 * FIX SEARCH CLEAR BUTTON: addNote() nasconde #searchControls anziché #searchClearBtn per non far sparire permanentemente il tasto X.
 * FIX SEARCH SCOPE PILL SYNC: Aggiornamento delle pillole di ambito ricerca (renderPills) in selectNote() al cambio nota.
 * Aggiornamento colori inline dell'icona nodo in updateCurrentNote() tramite variabili --shell-*, mantenendo opacità piena sulle icone con colore caratteristico, ed escape HTML di note.title.
 * FIX SCROLL RESTORE ASYNC IMAGES & HISTORY PRIORITY: Riallineamento di _lastScroll su requestAnimationFrame e su evento load delle immagini, con priorità al ripristino della posizione salvata durante la navigazione sullo storico anche in presenza di una ricerca o filtro segnalibri attivo.
 * FIX RECORD NOTE RESTORE (#8): deleteNote memorizza note.linkedColId prima di svuotare row.cells[c.id] per consentire il ricollegamento automatico al ripristino dal Cestino.
 * FIX FALSE POSITIVE BOOKMARK CHECK: updateCurrentNote() usa Editor.hasBookmarkInHTML() al posto di includes('adv-bookmark-marker') per evitare false icone arancioni sul testo puro.
 */

Object.assign(UI, {
    updateCurrentNoteTimer: null,
    _lastHighlightedWidget: null,
    _pendingGoToBookmarkNoteId: null,

    _findFirstSpecialSearchTarget: (note) => {
        if (!note || !AppState.searchFilter || typeof UI._extractSearchPreviewLines !== 'function') return null;
        const rawTerms = typeof AppState.parseSearchTerms === 'function'
            ? AppState.parseSearchTerms(AppState.searchFilter.toLowerCase())
            : [AppState.searchFilter.toLowerCase()];
        const lowerTerms = rawTerms.map(t => t.toLowerCase()).filter(Boolean);
        if (lowerTerms.length === 0) return null;

        const lines = UI._extractSearchPreviewLines(note);
        const isMulti = lowerTerms.length > 1;
        const scope = isMulti ? (AppState.multiSearchScope || 'paragraph') : 'note';
        const firstSpecial = lines.find(l => {
            if (!l || !l.kind || l.kind === 'text' || l.kind === 'table') return false;
            const low = l.text.toLowerCase();
            return (isMulti && scope === 'paragraph')
                ? lowerTerms.every(t => low.includes(t))
                : lowerTerms.some(t => low.includes(t));
        });
        if (!firstSpecial) return null;
        return {
            noteId: note.id,
            kind: firstSpecial.kind,
            targetIndex: firstSpecial.targetIndex,
            targetId: firstSpecial.targetId
        };
    },

    _scrollToNoteBookmark: (contentEl, animateIcon = true) => {
        if (!contentEl) return;
        const bookmark = Array.from(contentEl.querySelectorAll('.adv-bookmark-marker'))
            .find(b => !b.closest('.block-citation')) || contentEl.querySelector('.adv-bookmark-marker');
        if (!bookmark) return;

        bookmark.scrollIntoView({ behavior: 'instant', block: 'center' });
        if (!animateIcon) return;

        const icon = bookmark.querySelector('.bookmark-icon');
        if (icon) {
            icon.style.transition = 'transform 0.6s, color 0.6s';
            icon.style.transform = 'scale(1.8)';
            icon.style.color = 'var(--danger-color)';
            setTimeout(() => {
                icon.style.transform = 'none';
                icon.style.color = '';
            }, 800);
        }
    },

    // Sanitizzazione preventiva del titolo: max 255 caratteri, rimozione tag HTML e caratteri invisibili
    sanitizeNoteTitle: (rawTitle, trimConsecutiveSpaces = true) => {
        if (!rawTitle || typeof rawTitle !== 'string') return '';
        let res = rawTitle
            .replace(/<[^>]*>/g, '') // Rimuove tag HTML
            .replace(/[\u200B-\u200D\uFEFF]/g, '') // Rimuove Zero-Width Spaces e caratteri invisibili
            .replace(/[\r\n\t\x00-\x1F\x7F]/g, ' '); // Converte a capo, tab e caratteri di controllo in spazi
        if (trimConsecutiveSpaces) {
            res = res.replace(/\s{2,}/g, ' '); // Comprime spazi multipli consecutivi
        }
        return res.slice(0, 255); // Limite standard di sicurezza conforme al File System (255 caratteri)
    },

    addNote: (parentId = null) => {
        const wasSwitchingNote = AppState.isSwitchingNote;
        AppState.isSwitchingNote = true;

        if (AppState.currentNoteId) {
            clearTimeout(UI.updateCurrentNoteTimer);
            const scrollArea = document.querySelector('.editor-scroll-content');
            const currentNote = Store.getNote(AppState.currentNoteId);
            
            if (currentNote) {
                if (scrollArea && !wasSwitchingNote) currentNote._lastScroll = scrollArea.scrollTop;
                
                if (typeof Editor !== 'undefined' && AppState.isEditMode && typeof Editor.syncCurrentNoteFromDOM === 'function') {
                    Editor.syncCurrentNoteFromDOM();
                }
            }
            if (typeof Store !== 'undefined' && currentNote && (currentNote._isDirty || Store.isDirty)) {
                Store.triggerAutoSave(false);
            }
        }

        if (AppState.searchFilter) {
            AppState.searchFilter = "";
            const searchInput = document.getElementById('searchInput');
            const searchControls = document.getElementById('searchControls');
            if (searchInput) searchInput.value = "";
            if (searchControls && (!AppState.activePropertyFilters || AppState.activePropertyFilters.length === 0)) {
                searchControls.classList.add('hidden');
            }
        }

        const sb = document.getElementById('sidebar');
        if (sb && sb.classList.contains('collapsed')) {
            UI.toggleSidebar(); 
        }

        const now = new Date().toISOString();
        const newNoteId = Store.generateId();
        const initialRevId = Store.generateId();

        const newNote = {
            id: newNoteId, 
            parentId: parentId, 
            title: "",
            content: "<p><br></p>",
            isMarked: false, 
            expanded: true, 
            createdAt: now, 
            updatedAt: now,
            revId: initialRevId,
            _baseRevId: initialRevId,
            _isDraft: true,
            _isDirty: true
        };
        
        AppState.notes.push(newNote);
        if (parentId) { 
            const p = Store.getNote(parentId); 
            if (p) p.expanded = true; 
        }

        if (typeof AdvancedTable !== 'undefined') {
            AdvancedTable.syncSystemPropertiesRow(newNoteId);
        }

        if (typeof UI.renderTree !== 'undefined') UI.renderTree();
        
        UI.selectNote(newNote.id, null, null, true);
        
        UI.toggleEditMode(true);
        setTimeout(() => {
            const titleInput = document.getElementById('noteTitle');
            if (titleInput) {
                titleInput.focus();
            }
            if (typeof TemplateManager !== 'undefined') TemplateManager.toggleEmptyOverlay();
        }, 100);
        
        if (typeof Store !== 'undefined') Store.triggerAutoSave(true);
    },

    selectNote: async (id, anchorText = null, refId = null, scrollToTop = false, isHistoryNavigation = false) => {
        // =========================================================================
        // FAST-PATH: NAVIGAZIONE INTERNA ALLA STESSA NOTA GIÀ APERTA A SCHERMO
        // =========================================================================
        if (AppState.currentNoteId === id) {
            AppState.isSwitchingNote = false;
            UI.closeDrawer();
            if (typeof UI.Menu !== 'undefined') UI.Menu.closeAll(true);
            if (isHistoryNavigation && typeof UI.updateNavHistoryUI === 'function') {
                UI.updateNavHistoryUI();
            }

            // Sincronizza lo stato in RAM prima di spostare la vista (solo se non è una bozza vergine)
            if (AppState.isEditMode && typeof Editor !== 'undefined' && typeof Editor.syncCurrentNoteFromDOM === 'function') {
                const curNote = Store.getNote(id);
                if (curNote && !curNote._isDraft) {
                    Editor.syncCurrentNoteFromDOM({ noteId: id, updateTimestamp: false });
                }
            }

            if (refId) {
                const targetEl = document.getElementById(refId) || document.querySelector(`[id^="${refId}_cited_"]`);
                if (targetEl && typeof UI.focusAndPulseElement === 'function') {
                    UI.focusAndPulseElement(targetEl);
                }
                return;
            } else if (anchorText) {
                if (UI._navHistoryIndex >= 0 && UI._navHistoryIndex < UI._navHistory.length) {
                    const curEntry = UI._navHistory[UI._navHistoryIndex];
                    if (typeof UI._getNavHistoryId === 'function' && UI._getNavHistoryId(curEntry) === id) {
                        if (typeof curEntry === 'object' && curEntry !== null) curEntry.chapter = anchorText;
                        else UI._navHistory[UI._navHistoryIndex] = { id, chapter: anchorText };
                    }
                }
                if (typeof UI.scrollToHeader !== 'undefined') {
                    UI.scrollToHeader(anchorText);
                }
                return;
            } else if (scrollToTop) {
                const scrollArea = document.querySelector('.editor-scroll-content');
                if (scrollArea) scrollArea.scrollTop = 0;
                return;
            } else if ((AppState.showBookmarksInTree && !isHistoryNavigation) || UI._pendingGoToBookmarkNoteId === id) {
                UI._pendingGoToBookmarkNoteId = null;
                UI._scrollToNoteBookmark(document.getElementById('noteContent'), true);
                return;
            } else if (AppState.searchFilter && AppState.searchFilter.length > 0 && !isHistoryNavigation) {
                if (AppState._totalHighlights > 0 && typeof AppState._focusHighlight === 'function') {
                    const idx = (AppState._currentHighlightIndex >= 0 && AppState._currentHighlightIndex < AppState._totalHighlights)
                        ? AppState._currentHighlightIndex
                        : 0;
                    AppState._currentHighlightIndex = idx;
                    AppState._focusHighlight(idx, true);
                } else {
                    if (!(UI._pendingSearchTarget && UI._pendingSearchTarget.noteId === id)) {
                        UI._pendingSearchTarget = UI._findFirstSpecialSearchTarget(Store.getNote(id));
                    }
                    if (UI._pendingSearchTarget && UI._pendingSearchTarget.noteId === id && typeof UI._focusPendingSearchTarget === 'function') {
                        UI._focusPendingSearchTarget();
                    }
                }
                return;
            }
            return;
        }

        if (!isHistoryNavigation && typeof UI._captureCurrentHistoryChapter === 'function') {
            UI._captureCurrentHistoryChapter();
        }

        const wasSwitchingNote = AppState.isSwitchingNote;
        AppState.isSwitchingNote = true;
        
        // Pulizia immediata di qualsiasi evidenziazione drag residua sul pannello laterale
        const tc = document.getElementById('treeContainer');
        if (tc) tc.classList.remove('drag-over-root');

        const prevNoteId = AppState.currentNoteId;

        if (prevNoteId && prevNoteId !== id) {
            clearTimeout(UI.updateCurrentNoteTimer);
            const scrollArea = document.querySelector('.editor-scroll-content');
            const currentNote = Store.getNote(prevNoteId);
            
            if (currentNote) {
                if (scrollArea && !wasSwitchingNote) currentNote._lastScroll = scrollArea.scrollTop;

                // TRACCIAMENTO RITORNO RECORD NOTE: se lasciamo una record-note, salviamo il riferimento
                if (currentNote.isRecordNote && currentNote.linkedTableId && currentNote.linkedRowId) {
                    UI._lastLeavingRecord = {
                        tableId: currentNote.linkedTableId,
                        rowId: currentNote.linkedRowId
                    };
                } else {
                    UI._lastLeavingRecord = null;
                }
                
                // Salva il contenuto della nota precedente SOLO se siamo in modalità modifica e vi è stata reale mutazione
                if (typeof Editor !== 'undefined' && AppState.isEditMode && typeof Editor.syncCurrentNoteFromDOM === 'function') {
                    Editor.syncCurrentNoteFromDOM();
                }
            } else {
                UI._lastLeavingRecord = null;
            }
            
            // Salvataggio della nota precedente SOLO SE vi sono modifiche reali in sospeso
            if (typeof Store !== 'undefined' && currentNote && (currentNote._isDirty || Store.isDirty)) {
                Store.triggerAutoSave(false);
            }
        } else {
            UI._lastLeavingRecord = null;
        }

        if (typeof TableManager !== 'undefined') {
            TableManager.hideTriggers();
            TableManager.hideMenus();
            TableManager.activeCell = null;
            TableManager.currentTable = null;
        }

        UI.closeDrawer();
        if (typeof UI.Menu !== 'undefined') UI.Menu.closeAll(true);

        const rowSelector = document.getElementById('adv-global-row-selector');
        if (rowSelector) rowSelector.classList.remove('visible');

        const contextBtn = document.getElementById('btnContextEdit');
        if (contextBtn) contextBtn.style.display = 'none';

        if (typeof Editor !== 'undefined') {
            if (typeof Editor.switchNoteHistory === 'function') {
                Editor.switchNoteHistory(prevNoteId, id);
            } else {
                Editor.clearHistory();
            }
        }

        let note = Store.getNote(id);
        if (!note) { AppState.isSwitchingNote = false; return; }

        // Assegnazione sincrona dell'ID della nota selezionata al punto esatto di transizione
        AppState.currentNoteId = id;

        // Allinea la riga superiore dell'header con il nome della nota appena aperta
        UI.updateHeaderTitles(AppState.fileName, note.title);

        // GESTIONE CRONOLOGIA DI NAVIGAZIONE LINEARE (HISTORY STACK)
        if (!isHistoryNavigation && !note.deletedAt) {
            // Tronca il ramo "avanti" se l'utente naviga verso una nuova nota
            if (UI._navHistoryIndex < UI._navHistory.length - 1) {
                UI._navHistory = UI._navHistory.slice(0, UI._navHistoryIndex + 1);
            }
            // Evita duplicati consecutivi della stessa nota
            const lastId = UI._navHistory.length > 0 && typeof UI._getNavHistoryId === 'function'
                ? UI._getNavHistoryId(UI._navHistory[UI._navHistory.length - 1])
                : (UI._navHistory.length > 0 ? UI._navHistory[UI._navHistory.length - 1] : undefined);
            if (UI._navHistory.length === 0 || lastId !== id) {
                UI._navHistory.push({ id, chapter: anchorText || null });
                // Limite massimo di sicurezza per la cronologia in memoria
                if (UI._navHistory.length > 80) UI._navHistory.shift();
                UI._navHistoryIndex = UI._navHistory.length - 1;
            }
        }
        UI.updateNavHistoryUI();

        // Se è stata richiesta l'apertura forzata all'inizio (es. doppio click per editare il titolo), azzera la posizione di scroll
        if (scrollToTop) {
            note._lastScroll = 0;
        }

        // 1. VERIFICA JIT DELLA NOTA SU DISCO O INDEXEDDB
        if ((AppState.workspaceHandle !== null || AppState.storageMode === 'idb') && !note._isDraft) {
            const syncRes = await Store.syncNoteFromDisk(id);
            if (AppState.currentNoteId !== id) return;
            if (syncRes.status === 'deleted') {
                if (typeof Editor !== 'undefined' && typeof Editor.invalidateNoteHistory === 'function') {
                    Editor.invalidateNoteHistory(id);
                }
                const idx = AppState.notes.findIndex(n => n.id === id);
                if (idx > -1) AppState.notes.splice(idx, 1);
                if (typeof AdvancedTable !== 'undefined' && AdvancedTable.deleteSystemPropertiesRow) {
                    AdvancedTable.deleteSystemPropertiesRow(id);
                }
                if (typeof UI.renderTree !== 'undefined') UI.renderTree();
                if (typeof UI.showToast !== 'undefined') {
                    UI.showToast(I18n.t('ui_lifecycle.toast_note_not_available_storage'), "warning");
                }
                if (AppState.currentNoteId === id) {
                    UI.goHome();
                }
                AppState.isSwitchingNote = false;
                return;
            } else if (syncRes.status === 'success' && syncRes.note) {
                if (!note._isDirty) {
                    if (syncRes.note.revId && note.revId && syncRes.note.revId !== note.revId) {
                        if (typeof Editor !== 'undefined' && typeof Editor.invalidateNoteHistory === 'function') {
                            Editor.invalidateNoteHistory(id);
                        }
                    }
                    const currentExpanded = note.expanded;
                    const currentTocCollapsed = note._tocCollapsed;
                    const currentLastScroll = note._lastScroll;
                    Object.assign(note, syncRes.note);
                    if (currentExpanded !== undefined) note.expanded = currentExpanded;
                    if (currentTocCollapsed !== undefined) note._tocCollapsed = currentTocCollapsed;
                    if (currentLastScroll !== undefined) note._lastScroll = currentLastScroll;
                    note._baseRevId = syncRes.note.revId || note.revId || Store.generateId();
                    note._isDirty = false;
                }
            }

            // 2. JIT COMPONENT RECONCILIATION
            if (typeof Store.syncWidgetsForNote === 'function' && note.content && note.content.includes('adv_')) {
                await Store.syncWidgetsForNote(note.content);
                if (AppState.currentNoteId !== id) return;
            }
        }

        const isTrashed = !!note.deletedAt;

        if (isTrashed || !AppState.continuousEditMode) {
            AppState.isEditMode = false;
        }

        // Rivelazione nota nell'albero gerarchico se non cestinata (incluse le note ospiti dei database)
        if (!isTrashed) {
            let currParentId = note.parentId;
            while(currParentId) {
                let pNote = Store.getNote(currParentId);
                if(pNote) {
                    pNote.expanded = true;
                    currParentId = pNote.parentId;
                } else {
                    break;
                }
            }

            if (typeof UI._getRecordDbHostChain === 'function') {
                const hostChain = UI._getRecordDbHostChain(id);
                hostChain.hostNotes.forEach(hostNote => {
                    hostNote.expanded = true;
                    let hpId = hostNote.parentId;
                    while (hpId) {
                        const hp = Store.getNote(hpId);
                        if (hp) {
                            hp.expanded = true;
                            hpId = hp.parentId;
                        } else {
                            break;
                        }
                    }
                });
            }
        }

        note._oldTitle = note.title;
        note._oldContent = note.content;

        if (typeof UI.renderTree !== 'undefined') UI.renderTree();
        if (typeof SidebarManager !== 'undefined' && SidebarManager.SearchAutocomplete && typeof SidebarManager.SearchAutocomplete.renderPills === 'function') {
            SidebarManager.SearchAutocomplete.renderPills();
        }
        UI.showEditor(true);

        const titleInput = document.getElementById('noteTitle');
        if (titleInput) {
            titleInput.value = note.title || "";

            titleInput.onblur = () => {
                if (!AppState.isEditMode || !AppState.currentNoteId) return;
                const curNote = Store.getNote(AppState.currentNoteId);
                if (!curNote || curNote.deletedAt) return;
                const normalized = UI.sanitizeNoteTitle(titleInput.value, true);
                if (normalized !== titleInput.value) {
                    titleInput.value = normalized;
                }
                if (curNote.title !== normalized) {
                    curNote.title = normalized;
                    curNote._isDirty = true;
                    UI.updateHeaderTitles(AppState.fileName, curNote.title);
                    if (typeof UI.renderTree !== 'undefined') UI.renderTree();
                    if (typeof Store !== 'undefined') Store.triggerAutoSave();
                }
            };
            
            titleInput.onkeydown = (e) => {
                if (e.key === 'Enter') {
                    e.preventDefault();
                    if (!AppState.isEditMode || isTrashed) return;
                    
                    const editorEl = document.getElementById('noteContent');
                    if (editorEl) {
                        editorEl.focus();
                        try {
                            const sel = window.getSelection();
                            const range = document.createRange();
                            
                            if (editorEl.firstChild) {
                                range.setStart(editorEl.firstChild, 0);
                            } else {
                                range.setStart(editorEl, 0);
                            }
                            
                            range.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(range);
                        } catch (err) {}
                    }
                }
            };
        }

        const dateEl = document.getElementById('noteLastUpdate');
        if (dateEl) {
            if (note.updatedAt) {
                dateEl.textContent = UI.formatDate(note.updatedAt);
                dateEl.setAttribute('title', I18n.t('ui_lifecycle.modified_on', { date: UI.formatDate(note.updatedAt) }));
                dateEl.style.cursor = 'help';
            } else {
                dateEl.textContent = "";
                dateEl.removeAttribute('title');
                dateEl.style.cursor = 'default';
            }
        }

        let openRecordBtn = document.getElementById('openRecordBtn');
        if (!openRecordBtn) {
            const btnNoteProps = document.getElementById('btnNoteProperties');
            if (btnNoteProps) {
                openRecordBtn = document.createElement('button');
                openRecordBtn.id = 'openRecordBtn';
                openRecordBtn.className = 'icon-btn';
                openRecordBtn.innerHTML = typeof Icons !== 'undefined' ? Icons.tableDatabase : '📊';
                btnNoteProps.parentNode.insertBefore(openRecordBtn, btnNoteProps);
            }
        }

        if (openRecordBtn) {
            if (note.isRecordNote && note.linkedTableId && note.linkedRowId) {
                openRecordBtn.style.display = 'flex';
                openRecordBtn.title = I18n.t('notes_utils.view_record_in_db');
                openRecordBtn.onclick = () => {
                    if (typeof AdvancedTable !== 'undefined') {
                        AdvancedTable.openRecordView(note.linkedTableId, note.linkedRowId);
                    }
                };
            } else {
                openRecordBtn.style.display = 'none';
            }
        }

        const btnNoteProps = document.getElementById('btnNoteProperties');
        if (btnNoteProps) {
            btnNoteProps.onclick = () => {
                if (typeof AdvancedTable !== 'undefined') {
                    AdvancedTable.openRecordView('SYS_PROPERTIES_DB', 'sys_r_' + id);
                }
            };
        }
        
        // Calcolo e aggiornamento atomico dei badge dell'header all'apertura della nota
        UI.checkAndUpdatePropertiesIcon(id);
        UI.updateNoteInfoIcon(id);

        const contentEl = document.getElementById('noteContent');
        if (contentEl) {
            contentEl.innerHTML = note.content || "<p><br></p>";

            // AUTO-GUARIGIONE UNIFICATA RESIDUI TRANSITORI (highlight ricerca e box-shadow navigazione salvati da chiusure improvvise)
            const hasStaleSearch = note.content && note.content.includes('search-highlight');
            const hasStaleShadow = note.content && note.content.includes('--marked-border');
            if ((hasStaleSearch || hasStaleShadow) && typeof Editor !== 'undefined' && typeof Editor.stripTransientArtifacts === 'function') {
                const cleaned = Editor.stripTransientArtifacts(contentEl, {
                    removeSearchHighlights: hasStaleSearch,
                    removeMarkedShadows: hasStaleShadow
                });
                if (cleaned) {
                    note.content = Editor.minifyHTMLForStorage(contentEl.innerHTML);
                    note._isDirty = true;
                    if (typeof Store !== 'undefined') Store.triggerAutoSave();
                }
            }

            // AUTO-GUARIGIONE SELETTIVA DEI CUSCINETTI ALL'APERTURA DELLA NOTA
            const rawMarkup = contentEl.innerHTML;
            if (rawMarkup && rawMarkup.includes('\u200B')) {
                const hasZwsAnomaly = /\u200B{2,}|[a-zA-Z0-9À-ÿ]\u200B+[a-zA-Z0-9À-ÿ]/.test(rawMarkup);
                if (hasZwsAnomaly && typeof Editor !== 'undefined' && typeof Editor.ensureInlineWidgetBuffers === 'function') {
                    Editor.ensureInlineWidgetBuffers(contentEl);
                }
            }

            if (typeof Editor !== 'undefined' && Editor.hydrateMedia) {
                Editor.hydrateMedia(contentEl);
            }

            if (AppState.noWrapMode) contentEl.classList.add('no-wrap');
            else contentEl.classList.remove('no-wrap');

            UI.toggleEditMode((!isTrashed && AppState.continuousEditMode) ? true : false);

            if (typeof CitationManager !== 'undefined') CitationManager.renderLiveCitations();

            if (AppState.searchFilter && AppState.searchFilter.length > 0) {
                if (typeof Editor !== 'undefined') Editor.applyHighlight(contentEl, AppState.searchFilter);
            }
        }

        // APPLICAZIONE AUTOMATICA DELLO SPELLCHECK PER LA NOTA APERTA
        if (typeof UI.applyNoteSpellcheck === 'function') {
            UI.applyNoteSpellcheck(note);
        }

        // Aggiornamento interfaccia per note cestinate o attive
        UI._updateTrashedNoteUI(note);

        // Rendering delle proprietà del record o tag della pagina in cima alla nota
        if (typeof UI.renderPageHeaderProperties === 'function') {
            UI.renderPageHeaderProperties(note);
        }

        UI.renderInlineFootnotes();
        UI.updateBreadcrumb(note);
        UI.updateMarkBtn(note.isMarked);
        
        if (typeof UI.highlightTreeNode !== 'undefined') UI.highlightTreeNode(id);

        if (refId) {
            const scrollInstantToRef = () => {
                if (AppState.currentNoteId !== id) return;
                const targetEl = document.getElementById(refId) || document.querySelector(`[id^="${refId}_cited_"]`);
                if (targetEl && typeof UI.focusAndPulseElement === 'function') {
                    UI.focusAndPulseElement(targetEl, { behavior: 'instant' });
                }
            };
            scrollInstantToRef();
            setTimeout(() => {
                scrollInstantToRef();
                setTimeout(() => { AppState.isSwitchingNote = false; UI.updateTOCScrollSpy(); }, 150);
            }, 150);
        } else if (anchorText) {
            if (typeof UI.scrollToHeader !== 'undefined') UI.scrollToHeader(anchorText, 'instant');
            setTimeout(() => {
                if (AppState.currentNoteId === id && typeof UI.scrollToHeader !== 'undefined') {
                    UI.scrollToHeader(anchorText, 'instant');
                }
                setTimeout(() => { AppState.isSwitchingNote = false; UI.updateTOCScrollSpy(); }, 100);
            }, 150);
        } else if (UI._pendingGoToBookmarkNoteId === id) {
            UI._pendingGoToBookmarkNoteId = null;
            UI._scrollToNoteBookmark(contentEl, true);
            setTimeout(() => {
                if (AppState.currentNoteId === id) {
                    UI._scrollToNoteBookmark(contentEl, false);
                }
                AppState.isSwitchingNote = false;
                UI.updateTOCScrollSpy();
            }, 80);
        } else if (AppState.searchFilter && AppState.searchFilter.length > 0 && !isHistoryNavigation) {
            const searchOpenedAt = Date.now();
            const hasUserScrolledSinceOpen = () => typeof EventsGlobal !== 'undefined' && EventsGlobal._lastUserScrollInput > searchOpenedAt;

            AppState._totalHighlights = contentEl.querySelectorAll('mark.search-highlight').length;
            AppState._highlightSyncBetween = false;
            const searchCounter = document.getElementById('searchCounter');
            let targetMark = null;
            let specialTargetEl = null;

            const attachMediaRecenter = (recenterFn) => {
                if (!contentEl) return;
                contentEl.querySelectorAll('img').forEach(img => {
                    if (!img.complete || !img.getAttribute('src')) {
                        img.addEventListener('load', () => {
                            if (AppState.currentNoteId !== id || hasUserScrolledSinceOpen()) return;
                            recenterFn();
                        }, { once: true });
                    }
                });
            };
            
            if (searchCounter) {
                if (AppState._totalHighlights > 0) {
                    if (AppState._currentHighlightIndex === -1) AppState._currentHighlightIndex = AppState._totalHighlights - 1;
                    else if (AppState._currentHighlightIndex >= AppState._totalHighlights) AppState._currentHighlightIndex = 0;
                    
                    searchCounter.innerText = `${AppState._currentHighlightIndex + 1}/${AppState._totalHighlights}`;
                    
                    const marks = contentEl.querySelectorAll('mark.search-highlight');
                    targetMark = marks[AppState._currentHighlightIndex];
                    if (targetMark && !(UI._pendingSearchTarget && UI._pendingSearchTarget.noteId === id)) {
                        targetMark.classList.add('active-highlight');
                        targetMark.style.backgroundColor = '';
                        
                        let curr = targetMark;
                        while (curr && curr.id !== 'noteContent') {
                            if (curr.classList && curr.classList.contains('collapsed')) curr.classList.remove('collapsed');
                            curr = curr.parentNode;
                        }

                        const ensureMarkCentered = () => {
                            if (AppState.currentNoteId !== id || !document.body.contains(targetMark)) return;
                            if (hasUserScrolledSinceOpen()) return;
                            AppState.beginAutoScrollHighlight();
                            targetMark.scrollIntoView({ behavior: 'auto', block: 'center' });
                        };

                        ensureMarkCentered();
                        setTimeout(ensureMarkCentered, 60);
                        setTimeout(ensureMarkCentered, 200);
                        attachMediaRecenter(ensureMarkCentered);
                    }
                } else {
                    searchCounter.innerText = "0/0";

                    // Fallback automatico: se non ci sono <mark> visibili nel testo (es. match in codice, diario, link, immagine, bookmark, inline-note),
                    // individua il primo blocco speciale corrispondente e lo porta subito al centro dello schermo
                    if (!(UI._pendingSearchTarget && UI._pendingSearchTarget.noteId === id)) {
                        UI._pendingSearchTarget = UI._findFirstSpecialSearchTarget(note);
                    }
                    if (!(UI._pendingSearchTarget && UI._pendingSearchTarget.noteId === id)) {
                        const scrollArea = document.querySelector('.editor-scroll-content');
                        if (scrollArea) scrollArea.scrollTop = 0;
                    }
                }
            }
            if (UI._pendingSearchTarget && UI._pendingSearchTarget.noteId === id && typeof UI._focusPendingSearchTarget === 'function') {
                setTimeout(() => {
                    if (AppState.currentNoteId !== id) return;
                    specialTargetEl = UI._focusPendingSearchTarget();
                    attachMediaRecenter(() => {
                        if (specialTargetEl && document.body.contains(specialTargetEl)) {
                            specialTargetEl.scrollIntoView({ behavior: 'auto', block: 'center' });
                        }
                    });
                }, 80);
            }
            setTimeout(() => { AppState.isSwitchingNote = false; UI.updateTOCScrollSpy(); }, 300);
        } else if (AppState.showBookmarksInTree && !isHistoryNavigation) {
            UI._scrollToNoteBookmark(contentEl, true);
            setTimeout(() => {
                if (AppState.currentNoteId === id) {
                    UI._scrollToNoteBookmark(contentEl, false);
                }
                AppState.isSwitchingNote = false;
                UI.updateTOCScrollSpy();
            }, 80);
        } else {
            if (AppState.searchFilter && AppState.searchFilter.length > 0) {
                AppState._totalHighlights = contentEl ? contentEl.querySelectorAll('mark.search-highlight').length : 0;
                AppState._highlightSyncBetween = false;
                const searchCounter = document.getElementById('searchCounter');
                if (searchCounter) {
                    searchCounter.innerText = AppState._totalHighlights > 0 ? `1/${AppState._totalHighlights}` : '0/0';
                }
            }
            const openStartedAt = Date.now();
            const hasUserScrolledSinceOpen = () => typeof EventsGlobal !== 'undefined' && EventsGlobal._lastUserScrollInput > openStartedAt;
            const restoreLastScroll = () => {
                if (AppState.currentNoteId !== id) return;
                const scrollArea = document.querySelector('.editor-scroll-content');
                if (scrollArea) {
                    scrollArea.scrollTop = (!scrollToTop && note._lastScroll !== undefined) ? note._lastScroll : 0;
                }
            };
            restoreLastScroll();
            setTimeout(() => {
                if (!hasUserScrolledSinceOpen()) restoreLastScroll();
                setTimeout(() => {
                    AppState.isSwitchingNote = false;
                    UI.updateTOCScrollSpy();
                    if (AppState.searchFilter && AppState._totalHighlights > 0 && typeof AppState.syncHighlightToPosition === 'function') {
                        AppState.syncHighlightToPosition(false);
                    }
                }, 100);
            }, 150);
        }

        // EVIDENZIAZIONE VISIVA DI RITORNO SUL RECORD SPECIFICO
        if (UI._lastLeavingRecord) {
            const { tableId: retTableId, rowId: retRowId } = UI._lastLeavingRecord;
            UI._lastLeavingRecord = null;
            setTimeout(() => {
                if (typeof UI.highlightReturningRecord === 'function') {
                    UI.highlightReturningRecord(retTableId, retRowId);
                }
            }, 180);
        }

        setTimeout(() => {
            if (AppState.showMinimap && typeof UI.Minimap !== 'undefined') UI.Minimap.sync();
        }, 150);

        setTimeout(() => {
            if (typeof TemplateManager !== 'undefined') TemplateManager.toggleEmptyOverlay();
        }, 160);
    },

    updateCurrentNote: () => {
        if (!AppState.currentNoteId) return;

        const note = Store.getNote(AppState.currentNoteId);
        if (!note || note.deletedAt) return; 

        const titleInput = document.getElementById('noteTitle');
        if (titleInput) {
            // Durante la digitazione non comprime spazi multipli sotto il cursore (differito su blur)
            const rawVal = titleInput.value;
            const cleanVal = UI.sanitizeNoteTitle(rawVal, false);
            if (cleanVal !== rawVal) {
                const removedCount = rawVal.length - cleanVal.length;
                const caretPos = Math.max(0, (titleInput.selectionStart || 0) - Math.max(0, removedCount));
                titleInput.value = cleanVal;
                try { titleInput.setSelectionRange(caretPos, caretPos); } catch (_) {}
            }

            if (note.title !== cleanVal) {
                note.title = cleanVal;
                note._isDirty = true;
            }
        }
        // Sincronizza reattivamente in tempo reale il titolo della nota nell'header su due righe
        UI.updateHeaderTitles(AppState.fileName, note.title);

        const treeTitleContainer = document.querySelector(`.node-wrapper[data-id="${AppState.currentNoteId}"] > .node-content .node-title`);
        if (treeTitleContainer) {
            const isNoteEmpty = typeof UI.isNoteContentEmpty === 'function' ? UI.isNoteContentEmpty(note.content) : false;
            let customIcon = isNoteEmpty ? Icons.folder : Icons.file;
            let iconColorStyle = "";
            const hasBookmark = (typeof Editor !== 'undefined' && typeof Editor.hasBookmarkInHTML === 'function')
                ? Editor.hasBookmarkInHTML(note.content)
                : !!(note.content && /<span\b[^>]*\bclass=["'](?:[^"']*\s)?adv-bookmark-marker(?:\s[^"']*)?["']/i.test(note.content));

            // Verifica se la nota appartiene al ramo di un record di database (diretto o tramite antenati)
            const isDbDescendant = Boolean(note.isRecordNote || (() => {
                let curr = note.parentId ? Store.getNote(note.parentId) : null;
                while (curr) {
                    if (curr.isRecordNote) return true;
                    curr = curr.parentId ? Store.getNote(curr.parentId) : null;
                }
                return false;
            })());

            if (isDbDescendant) {
                customIcon = note.isMarked ? Icons.starFilled : Icons.recordPage;
                iconColorStyle = 'color:var(--shell-record-color, var(--record-color));';
            } else {
                if (note.isMarked && hasBookmark) {
                    customIcon = Icons.starFilled;
                    iconColorStyle = 'color:var(--shell-bookmark-color, var(--tx-c3));'; 
                } else if (note.isMarked) {
                    customIcon = Icons.starFilled;
                    iconColorStyle = 'color:var(--shell-marked-color, var(--marked-border));'; 
                } else if (hasBookmark) {
                    iconColorStyle = 'color:var(--shell-bookmark-color, var(--tx-c3));'; 
                }
            }

            const iconSpanStyle = iconColorStyle ? iconColorStyle : 'opacity:0.8;';
            treeTitleContainer.innerHTML = `<span style="${iconSpanStyle}">${customIcon}</span> <span>${UI.escapeHTML(note.title || I18n.t('editor.untitled'))}</span>`;
        }

        UI.updateBreadcrumb(note);

        clearTimeout(UI.updateCurrentNoteTimer);
        UI.updateCurrentNoteTimer = setTimeout(() => {
            note.updatedAt = new Date().toISOString();
            note._isDirty = true;

            const dateEl = document.getElementById('noteLastUpdate');
            if (dateEl) {
                dateEl.textContent = UI.formatDate(note.updatedAt);
                dateEl.setAttribute('title', I18n.t('ui_lifecycle.modified_on', { date: UI.formatDate(note.updatedAt) }));
            }

            if (note.isRecordNote && note.linkedTableId && note.linkedRowId) {
                if (typeof AdvancedTable !== 'undefined') {
                    AdvancedTable.touchRecordUpdate(note.linkedTableId, note.linkedRowId);

                    // PROPAGAZIONE TITOLO NOTA RECORD ALLA TABELLA COLLEGATA
                    const realTableId = AdvancedTable._resolveSourceId(note.linkedTableId);
                    const dbState = AdvancedTable.getState(realTableId);
                    if (dbState && Array.isArray(dbState.columns)) {
                        const recCol = dbState.columns.find(c => c.type === 'record_note');
                        const row = (dbState.rows || []).find(r => r.id === note.linkedRowId);
                        if (row && recCol) {
                            if (typeof AdvancedTable.buildVirtualRow === 'function') {
                                const vRow = AdvancedTable.buildVirtualRow(realTableId, row, dbState);
                                row.virtualCells = vRow.virtualCells;
                            }
                        }
                    }
                    AdvancedTable.updateDependentViews(realTableId);
                    const tableEl = document.getElementById(note.linkedTableId);
                    if (tableEl && typeof AdvancedTable.renderTable === 'function') {
                        AdvancedTable.renderTable(note.linkedTableId);
                    }
                }
            }

            if (note.isRecordNote && note.linkedTableId && typeof AdvancedAutomations !== 'undefined') {
                if (note.title !== note._oldTitle) {
                    const realTableId = typeof AdvancedTable !== 'undefined' ? AdvancedTable._resolveSourceId(note.linkedTableId) : note.linkedTableId;
                    const dbState = typeof AdvancedTable !== 'undefined' ? AdvancedTable.getState(realTableId) : null;
                    const recCol = dbState && dbState.columns ? dbState.columns.find(c => c.type === 'record_note') : null;
                    const colField = recCol ? `${recCol.id}_TITLE` : 'TITLE';

                    AdvancedAutomations.triggerFromNoteChange(note.linkedTableId, note.linkedRowId, colField, note._oldTitle, note.title);
                    note._oldTitle = note.title;
                }
            }

            if (typeof Store !== 'undefined') Store.triggerAutoSave();
        }, 500);
    },

    deleteNote: async (targetNoteId = null) => {
        const targetId = targetNoteId || AppState.currentNoteId;
        if (!targetId) return; 
        
        const note = Store.getNote(targetId);
        if (!note || note.deletedAt) return;

        // Calcolo ricorsivo sotto-note discendenti
        const getDescendants = (parentId) => {
            let list = [];
            const children = AppState.notes.filter(n => n.parentId === parentId && !n.deletedAt);
            children.forEach(c => {
                list.push(c);
                list = list.concat(getDescendants(c.id));
            });
            return list;
        };

        const subnotes = getDescendants(note.id);
        const subnotesCount = subnotes.length;
        const allNotesToCheck = [note, ...subnotes];
        const foundDbIds = new Set();
        // Lo spazio iniziale \sid= esclude automaticamente i data-ref-id delle citazioni
        const dbRegex = /\sid=["'](adv_tbl_[a-zA-Z0-9_]+|adv_pivot_[a-zA-Z0-9_]+|adv_journal_[a-zA-Z0-9_]+)["']/g;

        allNotesToCheck.forEach(n => {
            if (!n.content) return;

            let match;
            dbRegex.lastIndex = 0;
            while ((match = dbRegex.exec(n.content)) !== null) {
                if (match[1].includes('_cited_')) continue;
                const trueId = match[1];
                if (trueId === 'SYS_PROPERTIES_DB') continue;
                const dbState = AppState.databases ? AppState.databases[trueId] : null;
                // Conta solo database primari reali (esclude viste collegate e pivot prive di dati autonomi)
                if (dbState && !dbState.isLinkedView && !dbState.isPivot && AppState.isRelationalTable(trueId)) {
                    foundDbIds.add(trueId);
                }
            }
        });

        const dbCount = foundDbIds.size;
        const totalNotesCount = subnotesCount + 1;
        const safeTitle = note.title || I18n.t('editor.untitled');

        let confirmMsg = '';
        if (subnotesCount > 0 && dbCount > 0) {
            confirmMsg = I18n.t('notes_utils.confirm_move_trash_subnotes_and_dbs', {
                title: safeTitle,
                subnotes: subnotesCount,
                dbs: dbCount,
                total: totalNotesCount
            });
        } else if (subnotesCount > 0) {
            confirmMsg = I18n.t('notes_utils.confirm_move_trash_subnotes', {
                title: safeTitle,
                count: subnotesCount,
                total: totalNotesCount
            });
        } else if (dbCount > 0) {
            confirmMsg = I18n.t('notes_utils.confirm_move_trash_dbs', {
                title: safeTitle,
                dbs: dbCount
            });
        } else {
            confirmMsg = I18n.t('notes_utils.confirm_move_trash_single', {
                title: safeTitle
            });
        }

        if (!confirm(confirmMsg)) return; 
        
        const parentIdToReturn = note.parentId;

        if (note && note.isRecordNote && note.linkedTableId && note.linkedRowId && typeof AdvancedTable !== 'undefined') {
            let dbState = AdvancedTable.getState(note.linkedTableId);
            if (dbState && dbState.rows) {
                const row = dbState.rows.find(r => r.id === note.linkedRowId);
                if (row) {
                    dbState.columns.filter(c => c.type === 'record_note').forEach(c => {
                        if (row.cells[c.id] === note.id) {
                            note.linkedColId = c.id;
                            row.cells[c.id] = '';
                        }
                    });
                    AdvancedTable.setState(note.linkedTableId, dbState);
                }
            }
        }

        const now = Date.now();
        const affectedNotes = [];
        const affectedIds = new Set();
        const traverse = (id) => { 
            const n = Store.getNote(id);
            if (n) {
                n.deletedAt = now;
                n._isDirty = true;
                affectedNotes.push(n);
                affectedIds.add(n.id);
                if (typeof AdvancedTable !== 'undefined') AdvancedTable.deleteSystemPropertiesRow(id);
                AppState.notes.filter(child => child.parentId === id).forEach(child => traverse(child.id));
            }
        };
        traverse(targetId);
        
        if (typeof UI.renderTree !== 'undefined') UI.renderTree(); 

        // Se l'operazione coinvolge molte sotto-note (> 3), mostra all'utente il progresso reale della scrittura su disco
        const showBatchModal = affectedNotes.length > 3 && AppState.workspaceHandle;
        if (showBatchModal) {
            UI.ProgressModal.show(
                I18n.t('progress.moving_to_trash'),
                I18n.t('progress.do_not_close'),
                0,
                affectedNotes.length
            );
        }

        try {
            if (typeof Store !== 'undefined') {
                await Store.saveToFile((p) => {
                    if (showBatchModal) {
                        UI.ProgressModal.update(p.message, p.current, p.total);
                    }
                });
            }
        } finally {
            if (showBatchModal) {
                UI.ProgressModal.hide();
            }
        }

        UI.showToast(I18n.t('notes_utils.toast_moved_trash'), "warning");

        if (AppState.currentNoteId && affectedIds.has(AppState.currentNoteId)) {
            if (parentIdToReturn && Store.getNote(parentIdToReturn) && !Store.getNote(parentIdToReturn).deletedAt) {
                UI.selectNote(parentIdToReturn);
            } else {
                UI.goHome();
            }
        }
    },

    deleteCurrentNote: async () => {
        return UI.deleteNote(AppState.currentNoteId);
    },

    handleEditorInput: () => {
        if (!AppState.currentNoteId) return;
        const note = Store.getNote(AppState.currentNoteId);
        if (!note || note.deletedAt) return; 

        const contentEl = document.getElementById('noteContent');
        
        if (contentEl) {
            const newContent = Editor.minifyHTMLForStorage(contentEl.innerHTML);
            if (note.content !== newContent) {
                note.content = newContent;
                note._isDirty = true;
            }
        }
        note.updatedAt = new Date().toISOString();
        
        const dateEl = document.getElementById('noteLastUpdate');
        if (dateEl) {
            dateEl.textContent = UI.formatDate(note.updatedAt);
            dateEl.setAttribute('title', I18n.t('ui_lifecycle.modified_on', { date: UI.formatDate(note.updatedAt) }));
        }

        if (typeof TemplateManager !== 'undefined') TemplateManager.toggleEmptyOverlay();

        clearTimeout(UI.updateCurrentNoteTimer);
        UI.updateCurrentNoteTimer = setTimeout(() => {
            if (typeof UI.renderTree !== 'undefined') UI.renderTree();
            UI.renderInlineFootnotes();
            if (typeof CitationManager !== 'undefined') CitationManager.renderLiveCitations();

            if (note.isRecordNote && note.linkedTableId && note.linkedRowId) {
                if (typeof AdvancedTable !== 'undefined') {
                    AdvancedTable.touchRecordUpdate(note.linkedTableId, note.linkedRowId);
                }
            }

            if (note.isRecordNote && note.linkedTableId && typeof AdvancedAutomations !== 'undefined') {
                if (note.content !== note._oldContent) {
                    const oldPlain = UI.extractSearchableText(note._oldContent);
                    const newPlain = UI.extractSearchableText(note.content);
                    const realTableId = typeof AdvancedTable !== 'undefined' ? AdvancedTable._resolveSourceId(note.linkedTableId) : note.linkedTableId;
                    const dbState = typeof AdvancedTable !== 'undefined' ? AdvancedTable.getState(realTableId) : null;
                    const recCol = dbState && dbState.columns ? dbState.columns.find(c => c.type === 'record_note') : null;
                    const colField = recCol ? `${recCol.id}_CONTENT` : 'CONTENT';

                    AdvancedAutomations.triggerFromNoteChange(note.linkedTableId, note.linkedRowId, colField, oldPlain, newPlain);
                    note._oldContent = note.content;
                }
            }

            if (AppState.showMinimap && typeof UI.Minimap !== 'undefined') {
                UI.Minimap.sync();
            }

            UI.updateTOCScrollSpy();

        }, 500);

        if (typeof Store !== 'undefined') Store.triggerAutoSave();
    }
});