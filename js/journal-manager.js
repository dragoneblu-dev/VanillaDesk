/**
 * JournalManager.js
 * Modulo per la gestione degli elenchi di tipo Diario/Log.
 * FIX CITAZIONI: Disattivate maniglie, click checkbox e focus input se il widget si trova in una citazione.
 * FEAT PRIORITÀ: Aggiunto sistema per indicare priorità Alta/Bassa sulle singole attività interagendo con la gutter laterale.
 * FIX RICERCA DIARIO: Isolamento eventi da tastiera con stopPropagation su input di ricerca,
 * rimozione del blocco readonly e ripristino asincrono del cursore post-render.
 * FIX CALENDAR CUTOFF: Calcolo matematico della data limite solare rispetto ad Oggi per il filtro 7/14 giorni,
 * impedendo la ricomparsa di voci risalenti a mesi precedenti.
 * FEAT ORDINAMENTO PER COMPLETAMENTO: Supporto all'ordinamento per data di completamento (sortBy: 'creation' | 'completion')
 * con conservazione della data di creazione sui task pendenti e collocazione coerente a fine storico.
 * FIX SIDEBAR SYNC ON DELETE: deleteJournal invoca UI.renderTree() per aggiornare la sidebar alla rimozione del diario.
 * FIX FOCUS POST-RENDER: Applicazione sincrona immediata del focus su _focusAfterRender (delegando al setTimeout il solo scroll) e fallback di ripristino cursore su voci con soli <br> in focusBackup.
 * FIX ESCAPE TITOLO: state.title escapato con UI.escapeHTML() nel template iniziale di wrapper.innerHTML.
 * FIX CSV FORMULA INJECTION (A14): Neutralizzazione con apostrofo per valori che iniziano con =, +, -, @, tab o CR in exportJournalCSV e quoting completo di \r.
 * FIX VANISHING, COLLAPSE & READ-MODE TOGGLE: isVanishing mantenuto solo in RAM con bonifica orfani in render(); addEntry espande il gruppo di destinazione; toggleDate verifica lo stato ed evita mutazioni/salvataggi in Lettura o citazioni.
 * FIX A14 SPAZI & NUMERI NEGATIVI CSV: Rimosso .trim() distruttivo e aggiunta esclusione isPlainNumber in exportJournalCSV.
 */

const JournalManager = {
    _focusAfterRender: null,
    _pendingDeletions: {}, 

    _stripSearchHighlights: (html) => {
        if (!html || typeof html !== 'string' || !html.includes('search-highlight')) return html || '';
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        tmp.querySelectorAll('mark.search-highlight').forEach(m => {
            const parent = m.parentNode;
            if (parent) {
                while (m.firstChild) parent.insertBefore(m.firstChild, m);
                parent.removeChild(m);
            }
        });
        tmp.normalize();
        return tmp.innerHTML;
    },

    destroy: (id) => {
        if (typeof JournalManager.deleteJournal === 'function') {
            const wrapper = document.getElementById(id);
            if (wrapper) wrapper.remove();
            
            const trueId = id.split('_cited_')[0];
            if (AppState.databases && AppState.databases[trueId]) {
                delete AppState.databases[trueId];
            }
        }
    },

    init: () => {
    },

    getState: (id) => {
        if (!AppState.databases) AppState.databases = {};
        
        const trueId = id.split('_cited_')[0];
        if (AppState.databases[trueId]) return AppState.databases[trueId];
        
        const wrapper = document.getElementById(id);
        if (!wrapper) return null;
        try {
            if (wrapper.hasAttribute('data-state')) {
                const state = JSON.parse(wrapper.getAttribute('data-state').replace(/&quot;/g, '"'));
                AppState.databases[trueId] = state;
                wrapper.removeAttribute('data-state'); 
                return state;
            }
        } catch (e) { return null; }
        
        return null;
    },

    setState: (id, state) => {
        if (!AppState.databases) AppState.databases = {};
        
        const trueId = id.split('_cited_')[0];
        AppState.databases[trueId] = state;
        Store.triggerAutoSave();
    },

    mountAll: (container = document) => {
        const editor = container.id === 'noteContent' ? container : (container.querySelector ? container.querySelector('#noteContent') || container : document);
        if (!editor || !editor.querySelectorAll) return;

        const defaultJournalTitle = I18n.t('journal.default_title');

        const legacyJournals = editor.querySelectorAll('ul.adv-journal-list[data-journal="true"]');
        legacyJournals.forEach(legacy => {
            const state = { 
                title: defaultJournalTitle,
                entries: [], 
                collapsedDates: [], 
                displayLimit: 'all', 
                showSearch: false, 
                searchTerm: '', 
                hideCompleted: false,
                sortBy: 'creation'
            };
            
            legacy.querySelectorAll('.journal-time-node').forEach(timeNode => {
                const ts = parseInt(timeNode.getAttribute('data-timestamp') || Date.now());
                const dateNode = timeNode.closest('.journal-date-node');
                const dateStr = dateNode ? dateNode.getAttribute('data-date') : JournalManager.formatDate(new Date(ts));
                const timeLabel = timeNode.querySelector('.journal-time-label');
                const timeStr = timeLabel ? timeLabel.innerText.trim() : JournalManager.formatTime(new Date(ts));
                const contentDiv = timeNode.querySelector('.journal-content');
                let contentHTML = contentDiv ? contentDiv.innerHTML.replace(/\u200B/g, '').trim() : '';
                if (contentHTML === '<br>') contentHTML = '';
                const isCompleted = timeLabel && timeLabel.classList.contains('completed');

                state.entries.push({ id: 'je_' + Store.generateId(), timestamp: ts, dateStr, timeStr, content: contentHTML, endTime: isCompleted ? Date.now() : null, priority: null });
            });

            const newId = 'adv_journal_' + Store.generateId();
            const wrapper = typeof WidgetManager !== 'undefined' ? WidgetManager.createShell('journal', newId) : document.createElement('div');
            wrapper.className = 'adv-journal-wrapper adv-widget-shell';
            wrapper.id = newId;
            wrapper.contentEditable = "false";
            
            if (!AppState.databases) AppState.databases = {};
            AppState.databases[newId] = state;

            legacy.parentNode.replaceChild(wrapper, legacy);
            JournalManager.render(newId);
        });

        const wrappers = container.querySelectorAll('.adv-journal-wrapper,[data-widget-type="journal"]');
        const seenIds = new Set();

        wrappers.forEach(wrapper => {
            wrapper.setAttribute('contenteditable', 'false');
            let currentId = wrapper.id;
            if (!currentId || seenIds.has(currentId)) {
                currentId = 'adv_journal_' + Store.generateId();
                wrapper.id = currentId;
                if (wrapper.hasAttribute('data-state')) {
                    try {
                        const s = JSON.parse(wrapper.getAttribute('data-state').replace(/&quot;/g, '"'));
                        if (!AppState.databases) AppState.databases = {};
                        AppState.databases[currentId] = s;
                        wrapper.removeAttribute('data-state');
                    } catch(e) {}
                }
            }
            seenIds.add(currentId);
            const st = JournalManager.getState(currentId);
            if (st) {
                if (st.hideCompleted === undefined) st.hideCompleted = false;
                if (st.sortBy === undefined) st.sortBy = 'creation';
            }
            JournalManager.render(currentId);
        });
    },

    onDragStart: (e, journalId) => {
        if (!AppState.isEditMode) return;
        AppState.draggedBlockId = journalId;
        AppState.draggedBlockType = 'journal';
        e.dataTransfer.effectAllowed = 'move';
        
        UI.Menu.closeAll();

        const wrapper = document.getElementById(journalId);
        if (wrapper) {
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNode(wrapper);
            sel.removeAllRanges();
            sel.addRange(range);
        }
    },

    onDragEnd: (e) => {
        AppState.draggedBlockId = null;
        AppState.draggedBlockType = null;
        document.querySelectorAll('.node-content').forEach(el => el.classList.remove('drag-middle', 'drag-top', 'drag-bottom'));
        const tc = document.getElementById('treeContainer');
        if (tc) tc.classList.remove('drag-over-root');
    },

    formatDate: (dateObj) => {
        return `${dateObj.getFullYear()}/${String(dateObj.getMonth() + 1).padStart(2, '0')}/${String(dateObj.getDate()).padStart(2, '0')}`;
    },

    formatTime: (dateObj) => {
        return `${String(dateObj.getHours()).padStart(2, '0')}:${String(dateObj.getMinutes()).padStart(2, '0')}`;
    },

    openMenu: (e, journalId) => {
        e.preventDefault();
        e.stopPropagation();
        UI.Menu.closeAll(true);

        const state = JournalManager.getState(journalId);
        const limit = state.displayLimit || 'all';
        const isSearchVisible = state.showSearch === true;
        const isHideCompleted = state.hideCompleted === true;
        const currentSort = state.sortBy || 'creation';
        const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';

        const menuItems = [
            { 
                icon: Icons.listFilter, 
                label: I18n.t('journal.hide_completed') + (isHideCompleted ? chk : ''), 
                onClick: () => JournalManager.toggleHideCompleted(journalId) 
            },
            {
                icon: Icons.sort || '⇅',
                label: I18n.t('journal.sort_by') || "Ordinamento Voci",
                type: 'submenu',
                items: [
                    { 
                        label: (I18n.t('journal.sort_creation') || "Per Data di Creazione") + (currentSort === 'creation' ? chk : ''), 
                        onClick: () => JournalManager.setSortBy(journalId, 'creation') 
                    },
                    { 
                        label: (I18n.t('journal.sort_completion') || "Per Data di Completamento") + (currentSort === 'completion' ? chk : ''), 
                        onClick: () => JournalManager.setSortBy(journalId, 'completion') 
                    }
                ]
            },
            { type: 'divider' },
            { 
                icon: Icons.filter, 
                label: I18n.t('journal.show_search') + (isSearchVisible ? chk : ''), 
                onClick: () => JournalManager.toggleSearch(journalId) 
            },
            {
                icon: Icons.date,
                label: I18n.t('journal.displayed_days'),
                type: 'submenu',
                items: [
                    { label: I18n.t('journal.all_days') + (limit === 'all' ? chk : ''), onClick: () => JournalManager.setDisplayLimit(journalId, 'all') },
                    { label: I18n.t('journal.last_7_days') + (limit === 7 ? chk : ''), onClick: () => JournalManager.setDisplayLimit(journalId, 7) },
                    { label: I18n.t('journal.last_14_days') + (limit === 14 ? chk : ''), onClick: () => JournalManager.setDisplayLimit(journalId, 14) }
                ]
            },
            { type: 'divider' },
            { 
                icon: Icons.exportCSV, 
                label: I18n.t('journal.export_csv'), 
                onClick: () => JournalManager.exportJournalCSV(journalId) 
            },
            { type: 'divider' },
            { 
                icon: Icons.trash, 
                label: I18n.t('journal.delete_journal'), 
                danger: true, 
                onClick: () => JournalManager.deleteJournal(journalId)
            }
        ];

        UI.Menu.buildContextMenu(`j-opt-btn-${journalId}`, menuItems);
    },

    setSortBy: (journalId, sortBy) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;
        state.sortBy = sortBy;
        JournalManager.setState(journalId, state);
        JournalManager.render(journalId);
    },

    openPriorityMenu: (e, journalId, entryId) => {
        e.stopPropagation();
        UI.Menu.closeAll(true);
        
        const btnId = `prio-btn-${entryId}`;
        e.currentTarget.id = btnId;
        
        const items = [
            { icon: `<span style="color:var(--danger-color); display:flex; align-items:center;">${Icons.priorityHigh}</span>`, label: I18n.t('journal.priority_high'), onClick: () => JournalManager.setPriority(journalId, entryId, 'high') },
            { icon: `<span style="color:var(--tx-c7); display:flex; align-items:center;">${Icons.priorityLow}</span>`, label: I18n.t('journal.priority_low'), onClick: () => JournalManager.setPriority(journalId, entryId, 'low') },
            { type: 'divider' },
            { icon: `<span style="display:flex; align-items:center;">${Icons.close}</span>`, label: I18n.t('journal.priority_none'), onClick: () => JournalManager.setPriority(journalId, entryId, null) }
        ];
        
        UI.Menu.buildContextMenu(btnId, items);
    },

    setPriority: (journalId, entryId, level) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;
        
        const entry = state.entries.find(e => e.id === entryId);
        if (entry) {
            entry.priority = level;
            JournalManager.setState(journalId, state);
            JournalManager.render(journalId);
        }
    },

    toggleHideCompleted: (journalId) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;
        state.hideCompleted = !state.hideCompleted;
        JournalManager.setState(journalId, state);
        JournalManager.render(journalId);
    },

    toggleSearch: (journalId) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;
        
        state.showSearch = !state.showSearch;
        if (!state.showSearch) state.searchTerm = ''; 

        JournalManager.setState(journalId, state);
        JournalManager.render(journalId);

        if (state.showSearch) {
            setTimeout(() => {
                const input = document.getElementById('j-search-' + journalId);
                if (input) input.focus();
            }, 50);
        }
    },

    setSearchTerm: (journalId, term) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;

        state.searchTerm = term;
        JournalManager.setState(journalId, state);
        
        const inputId = 'j-search-' + journalId;
        const input = document.getElementById(inputId);
        let cursorStart = term.length;
        let cursorEnd = term.length;
        
        if (input) {
            cursorStart = input.selectionStart;
            cursorEnd = input.selectionEnd;
        }
        
        JournalManager._focusAfterRender = { id: inputId, start: cursorStart, end: cursorEnd };
        JournalManager.render(journalId);
    },

    setDisplayLimit: (journalId, limit) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;

        state.displayLimit = limit;
        JournalManager.setState(journalId, state);
        JournalManager.render(journalId);
    },

    deleteJournal: (journalId) => {
        if (!confirm(I18n.t('journal.confirm_delete'))) return;
        
        const wrapper = document.getElementById(journalId);
        if (wrapper) wrapper.remove();
        
        const trueId = journalId.split('_cited_')[0];
        if (AppState.databases && AppState.databases[trueId]) {
            delete AppState.databases[trueId];
        }

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
        if (typeof UI !== 'undefined' && typeof UI.renderTree === 'function') UI.renderTree();
        Store.triggerAutoSave();
    },

    exportJournalCSV: (journalId) => {
        try {
            const state = JournalManager.getState(journalId);
            if (!state || !state.entries || state.entries.length === 0) {
                alert(I18n.t('journal.csv_empty'));
                return;
            }

            const headerDate = I18n.t('journal.csv_header_date');
            const headerTime = I18n.t('journal.csv_header_time');
            const headerComp = I18n.t('journal.csv_header_completed');
            const headerPrio = I18n.t('journal.csv_header_priority');
            const headerCont = I18n.t('journal.csv_header_content');

            let csvContent = `${headerDate};${headerTime};${headerComp};${headerPrio};${headerCont}\n`;
            
            let sorted = [...state.entries];
            if (state.sortBy === 'completion') {
                sorted.sort((a, b) => {
                    const timeA = a.endTime || 0;
                    const timeB = b.endTime || 0;
                    // Voci completate prima (ordinate per chiusura), non completate in coda
                    if (timeA !== 0 && timeB !== 0) return timeA - timeB;
                    if (timeA !== 0) return -1;
                    if (timeB !== 0) return 1;
                    return a.timestamp - b.timestamp;
                });
            } else {
                sorted.sort((a, b) => a.timestamp - b.timestamp);
            }

            sorted.forEach((entry) => {
                let tempDiv = document.createElement('div');
                tempDiv.innerHTML = entry.content.replace(/<br\s*[\/]?>/gi, '\n');
                let cleanText = (tempDiv.innerText || tempDiv.textContent || '');

                const isPlainNumber = /^\s*-?\d+(?:[.,]\d+)?\s*$/.test(cleanText);
                if (!isPlainNumber && /^\s*[=+\-@\t\r]/.test(cleanText)) {
                    cleanText = "'" + cleanText;
                }

                if (cleanText.includes(';') || cleanText.includes('"') || cleanText.includes('\n') || cleanText.includes('\r')) {
                    cleanText = `"${cleanText.replace(/"/g, '""')}"`;
                }

                let completionStr = "";
                if (entry.endTime) {
                    const d = new Date(entry.endTime);
                    completionStr = `${JournalManager.formatDate(d)} ${JournalManager.formatTime(d)}`;
                }

                let prioStr = I18n.t('journal.csv_prio_normal');
                if (entry.priority === 'high') prioStr = I18n.t('journal.csv_prio_high');
                else if (entry.priority === 'low') prioStr = I18n.t('journal.csv_prio_low');

                csvContent += `${entry.dateStr};${entry.timeStr};${completionStr};${prioStr};${cleanText}\n`;
            });

            const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
            const url = window.URL.createObjectURL(blob);
            
            const link = document.createElement("a");
            link.style.display = "none";
            link.setAttribute("href", url);
            link.setAttribute("download", `Diario_${new Date().toISOString().split('T')[0]}.csv`);
            document.body.appendChild(link);
            link.click();
            
            setTimeout(() => {
                document.body.removeChild(link);
                window.URL.revokeObjectURL(url);
            }, 300);

        } catch (err) {
            console.error(err);
            alert("Si è verificato un errore critico durante l'esportazione: " + err.message);
        }
    },

    insert: (fromToolbar = false) => {
        if (!AppState.isEditMode) return;

        if (fromToolbar) {
            Editor.restoreSelection();
            UI.Menu.closeAll(true);
        }

        const selection = window.getSelection();
        if (!selection.rangeCount) return;

        let node = selection.getRangeAt(0).commonAncestorContainer;
        if (node.nodeType === 3) node = node.parentNode;

        if (node && node.closest('.widget-type-columns, .simple-table-wrapper')) {
            alert("Non è permesso inserire Widget Complessi all'interno delle Colonne o delle Tabelle Semplici per prevenire la corruzione del layout.\nSposta il cursore fuori prima di inserire.");
            return;
        }

        Editor.saveSnapshot();

        const existingWrapper = node.closest('.adv-journal-wrapper, [data-widget-type="journal"]');
        if (existingWrapper) {
            JournalManager.addEntry(existingWrapper.id);
            return;
        }

        const journalId = 'adv_journal_' + Store.generateId();
        const now = new Date();
        const entryId = 'je_' + Store.generateId();
        const defaultJournalTitle = I18n.t('journal.default_title');
        
        const state = {
            title: defaultJournalTitle,
            entries:[{
                id: entryId,
                timestamp: now.getTime(),
                dateStr: JournalManager.formatDate(now),
                timeStr: JournalManager.formatTime(now),
                content: '',
                endTime: null,
                priority: null
            }],
            collapsedDates: [],
            displayLimit: 'all',
            showSearch: false,
            searchTerm: '',
            hideCompleted: false,
            sortBy: 'creation'
        };

        if (!AppState.databases) AppState.databases = {};
        AppState.databases[journalId] = state;

        let wrapper;
        if (typeof WidgetManager !== 'undefined') {
            wrapper = WidgetManager.createShell('journal', journalId);
        } else {
            wrapper = document.createElement('div');
            wrapper.className = 'adv-journal-wrapper';
            wrapper.id = journalId;
            wrapper.contentEditable = "false";
        }

        let targetBlock = node ? node.closest('p, div, li, h1, h2, h3, h4, h5, h6') : null;
        const isEmptyBlock = (typeof Editor !== 'undefined' && typeof Editor.isEmptyBlock === 'function')
            ? Editor.isEmptyBlock(targetBlock)
            : (targetBlock && targetBlock.id !== 'noteContent' && targetBlock.textContent.replace(/[\u200B\n\r]/g, '').trim() === '');

        if (isEmptyBlock) {
            targetBlock.parentNode.replaceChild(wrapper, targetBlock);
        } else {
            if (selection.rangeCount) {
                const range = selection.getRangeAt(0);
                range.deleteContents();
                range.insertNode(wrapper);
            } else {
                document.getElementById('noteContent').appendChild(wrapper);
            }
        }

        const p = document.createElement('p'); 
        p.innerHTML = '<br>';
        wrapper.parentNode.insertBefore(p, wrapper.nextSibling);

        JournalManager._focusAfterRender = entryId;
        JournalManager.render(journalId);
        Store.triggerAutoSave();
    },

    addEntry: (journalId) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;

        if (state.searchTerm) state.searchTerm = '';

        const now = new Date();
        const entryId = 'je_' + Store.generateId();
        const dateStr = JournalManager.formatDate(now);
        
        state.entries.push({
            id: entryId,
            timestamp: now.getTime(),
            dateStr: dateStr,
            timeStr: JournalManager.formatTime(now),
            content: '',
            endTime: null,
            priority: null
        });

        if (Array.isArray(state.collapsedDates) && state.collapsedDates.length > 0) {
            const targetGroupKey = (state.sortBy === 'completion')
                ? (I18n.t('journal.pending_group') || "Da Completare")
                : dateStr;
            state.collapsedDates = state.collapsedDates.filter(d => d !== targetGroupKey);
        }

        JournalManager.setState(journalId, state);
        JournalManager._focusAfterRender = entryId;
        JournalManager.render(journalId);
    },

    deleteEntry: (journalId, entryId) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;

        const idx = state.entries.findIndex(e => e.id === entryId);
        if (idx === -1) return;

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();

        state.entries.splice(idx, 1);

        if (state.entries.length === 0) {
            JournalManager._focusAfterRender = null;
            JournalManager.setState(journalId, state);
            JournalManager.render(journalId);
        } else {
            const prevEntry = state.entries[idx - 1] || state.entries[0];
            JournalManager._focusAfterRender = prevEntry.id;
            JournalManager.setState(journalId, state);
            JournalManager.render(journalId);
        }
    },

    updateEntryContent: (journalId, entryId, htmlContent) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;

        const cleanHtml = JournalManager._stripSearchHighlights(htmlContent);
        const entry = state.entries.find(e => e.id === entryId);
        if (entry && entry.content !== cleanHtml) {
            entry.content = cleanHtml;
            JournalManager.setState(journalId, state);
        }
    },

    toggleCompletion: (journalId, entryId, htmlNodeEl) => {
        if (!AppState.isEditMode) return;
        let state = JournalManager.getState(journalId);
        if (!state) return;

        const entry = state.entries.find(e => e.id === entryId);
        if (!entry) return;

        const isCurrentlyCompleted = !!entry.endTime;

        if (isCurrentlyCompleted) {
            entry.endTime = null;
            delete entry.isVanishing;
            
            if (JournalManager._pendingDeletions[entryId]) {
                clearTimeout(JournalManager._pendingDeletions[entryId]);
                delete JournalManager._pendingDeletions[entryId];
                
                if (htmlNodeEl) {
                    htmlNodeEl.classList.remove('vanishing');
                    const label = htmlNodeEl.querySelector('.journal-time-label');
                    if (label) {
                        label.classList.remove('completed');
                        label.removeAttribute('data-tooltip'); 
                    }
                    const content = htmlNodeEl.querySelector('.journal-content');
                    if (content) {
                        content.style.opacity = '1';
                        content.style.textDecoration = 'none';
                    }
                }
            }
            
            JournalManager.setState(journalId, state);
            JournalManager.render(journalId);
            return;
        }

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
        entry.endTime = Date.now();
        JournalManager.setState(journalId, state);

        if (state.hideCompleted && htmlNodeEl) {
            entry.isVanishing = true;
            
            htmlNodeEl.classList.add('vanishing');
            const label = htmlNodeEl.querySelector('.journal-time-label');
            if (label) label.classList.add('completed');
            const content = htmlNodeEl.querySelector('.journal-content');
            if (content) {
                content.style.opacity = '0.5';
                content.style.textDecoration = 'line-through';
            }

            JournalManager._pendingDeletions[entryId] = setTimeout(() => {
                const currentState = JournalManager.getState(journalId);
                if (!currentState) return;
                const currentEntry = currentState.entries.find(e => e.id === entryId);
                
                if (currentEntry && currentEntry.isVanishing) {
                    delete currentEntry.isVanishing;
                    JournalManager.render(journalId); 
                }
                delete JournalManager._pendingDeletions[entryId];
            }, 2500); 

        } else {
            JournalManager.render(journalId);
        }
    },

    toggleDate: (journalId, dateStr, headerEl = null) => {
        const isCited = journalId && journalId.includes('_cited_');
        const canPersist = typeof AppState !== 'undefined' && AppState.isEditMode && !isCited;

        if (!canPersist) {
            const node = headerEl && headerEl.closest ? headerEl.closest('.journal-date-node') : null;
            if (node) {
                node.classList.toggle('collapsed');
            }
            return;
        }

        let state = JournalManager.getState(journalId);
        if (!state) return;
        if (!state.collapsedDates) state.collapsedDates = [];

        const idx = state.collapsedDates.indexOf(dateStr);
        if (idx > -1) state.collapsedDates.splice(idx, 1);
        else state.collapsedDates.push(dateStr);

        JournalManager.setState(journalId, state);
        JournalManager.render(journalId);
    },

    updateTitle: (journalId, newTitle) => {
        let state = JournalManager.getState(journalId);
        if (!state) return;
        state.title = newTitle.trim() || I18n.t('journal.default_title');
        JournalManager.setState(journalId, state);
        UI.renderTree();
    },

    render: (journalId) => {
        const wrapper = document.getElementById(journalId);
        if (!wrapper) return;

        const state = JournalManager.getState(journalId);
        if (!state || !state.entries) return;

        // Bonifica preventiva di eventuali tag search-highlight rimasti salvati nelle voci del diario
        // e di eventuali flag transitori isVanishing rimasti senza timer attivo (es. dopo reload)
        let healedHighlights = false;
        state.entries.forEach(entry => {
            if (entry && entry.isVanishing && !JournalManager._pendingDeletions[entry.id]) {
                delete entry.isVanishing;
            }
            if (entry && entry.content && entry.content.includes('search-highlight')) {
                const cleaned = JournalManager._stripSearchHighlights(entry.content);
                if (cleaned !== entry.content) {
                    entry.content = cleaned;
                    healedHighlights = true;
                }
            }
        });
        if (healedHighlights && typeof Store !== 'undefined') {
            Store.triggerAutoSave();
        }

        let bodyContainer = wrapper.querySelector('.widget-body');
        
        const isCited = journalId.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;

        if (!bodyContainer) {
            wrapper.innerHTML = `
                <div class="widget-header adv-table-header">
                    <span class="widget-drag-handle adv-drag-handle" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dragHandle}</span>
                    <span class="widget-options-btn adv-drag-handle" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dotsVertical}</span>
                    <span class="widget-icon" style="display:inline-flex;">${Icons.journal}</span>
                    <span class="widget-title adv-table-title" contenteditable="${isEdit ? 'true' : 'false'}">${UI.escapeHTML(state.title || I18n.t('journal.default_title'))}</span>
                    <div class="widget-tools adv-tools"></div>
                </div>
                <div class="widget-body"></div>
            `;
            bodyContainer = wrapper.querySelector('.widget-body');
        }

        // Preserva focus e posizione cursore se il render viene invocato mentre l'utente sta scrivendo nel diario
        let focusBackup = null;
        if (!JournalManager._focusAfterRender) {
            const activeEl = document.activeElement;
            if (activeEl && bodyContainer.contains(activeEl)) {
                if (activeEl.classList && activeEl.classList.contains('journal-content') && activeEl.id) {
                    let caretStart = null;
                    let caretEnd = null;
                    if (typeof Editor !== 'undefined' && typeof Editor._getAbsoluteCaretPosition === 'function') {
                        caretStart = Editor._getAbsoluteCaretPosition(activeEl, true);
                        caretEnd = Editor._getAbsoluteCaretPosition(activeEl, false);
                    }
                    focusBackup = { id: activeEl.id, start: caretStart, end: caretEnd, isInput: false };
                } else if (activeEl.tagName === 'INPUT' && activeEl.id) {
                    focusBackup = { id: activeEl.id, start: activeEl.selectionStart, end: activeEl.selectionEnd, isInput: true };
                }
            }
        }

        let activeEntries = [...state.entries];
        
        // 1. Filtro attività completate
        if (state.hideCompleted) {
            activeEntries = activeEntries.filter(e => !e.endTime || e.isVanishing);
        }

        // 2. Filtro temporale solare calcolato rispetto ad Oggi (7 giorni / 14 giorni)
        if (state.displayLimit && state.displayLimit !== 'all') {
            const daysLimit = parseInt(state.displayLimit, 10);
            if (!isNaN(daysLimit) && daysLimit > 0) {
                const now = new Date();
                const cutoffDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (daysLimit - 1));
                const cutoffDateStr = JournalManager.formatDate(cutoffDate);
                const cutoffTime = cutoffDate.getTime();

                activeEntries = activeEntries.filter(e => {
                    const effectiveDateStr = (state.sortBy === 'completion' && e.endTime)
                        ? JournalManager.formatDate(new Date(e.endTime))
                        : e.dateStr;
                    const effectiveTime = (state.sortBy === 'completion' && e.endTime)
                        ? e.endTime
                        : (e.timestamp || 0);

                    if (effectiveDateStr) {
                        return effectiveDateStr >= cutoffDateStr;
                    }
                    if (effectiveTime) {
                        return effectiveTime >= cutoffTime;
                    }
                    return true;
                });
            }
        }

        // 3. Ricerca testuale
        if (state.showSearch && state.searchTerm) {
            const term = state.searchTerm.toLowerCase();
            activeEntries = activeEntries.filter(e => {
                const textContent = e.content.replace(/<[^>]*>?/gm, '').toLowerCase(); 
                return textContent.includes(term) || e.timeStr.includes(term);
            });
        }

        const isSortByCompletion = state.sortBy === 'completion';
        const pendingGroupTitle = I18n.t('journal.pending_group') || "Da Completare";

        // Ordinamento preliminare delle voci
        if (isSortByCompletion) {
            activeEntries.sort((a, b) => {
                const timeA = a.endTime || 0;
                const timeB = b.endTime || 0;
                // Voci completate prima (ordinate per data/ora di chiusura crescente)
                if (timeA !== 0 && timeB !== 0) return timeA - timeB;
                if (timeA !== 0) return -1;
                if (timeB !== 0) return 1;
                // Voci non completate ordinate per data di creazione crescente (dal più vecchio al più recente)
                return a.timestamp - b.timestamp;
            });
        } else {
            activeEntries.sort((a, b) => a.timestamp - b.timestamp);
        }
        
        // Raggruppamento per data
        const grouped = {};
        activeEntries.forEach(entry => {
            let groupKey = entry.dateStr;
            if (isSortByCompletion) {
                if (entry.endTime) {
                    groupKey = JournalManager.formatDate(new Date(entry.endTime));
                } else {
                    groupKey = pendingGroupTitle;
                }
            }
            if (!grouped[groupKey]) grouped[groupKey] = [];
            grouped[groupKey].push(entry);
        });

        // Ordinamento delle cartelle-data:
        // Nella cronologia crescente, 'Da Completare' sta IN FONDO (dopo le date passate chiuse)
        let dateKeys = Object.keys(grouped).sort((a, b) => {
            if (isSortByCompletion) {
                if (a === pendingGroupTitle) return 1;
                if (b === pendingGroupTitle) return -1;
            }
            return a.localeCompare(b);
        });

        if (typeof WidgetManager !== 'undefined') {
            WidgetManager.updateShellUI(journalId, {
                icon: Icons.journal,
                title: state.title || I18n.t('journal.default_title'),
                optionsId: `j-opt-btn-${journalId}`,
                onTitleChange: JournalManager.updateTitle,
                onOptionsClick: JournalManager.openMenu,
                onDragStart: JournalManager.onDragStart,
                onDragEnd: JournalManager.onDragEnd
            });
        }

        let html = '';

        if (state.showSearch) {
            const safeTerm = (state.searchTerm || '').replace(/"/g, '&quot;');
            html += `
                <div class="journal-search-wrapper" onmousedown="event.stopPropagation()">
                    <span class="journal-search-icon">${Icons.search}</span>
                    <input type="text" id="j-search-${journalId}" class="journal-search-input" placeholder="${I18n.t('journal.search_placeholder')}" value="${safeTerm}" 
                           oninput="event.stopPropagation(); JournalManager.setSearchTerm('${journalId}', this.value)"
                           onkeydown="event.stopPropagation()"
                           onkeyup="event.stopPropagation()"
                           onmousedown="event.stopPropagation()">
                </div>
            `;
        }

        html += `<ul class="adv-journal-list" id="j-list-${journalId}">`;

        if (dateKeys.length === 0) {
            if (state.showSearch && state.searchTerm) {
                html += `<li style="padding: 10px; color: var(--text-secondary); font-style: italic; font-size:0.9rem;">${I18n.t('journal.empty_search')}</li>`;
            } else if (state.hideCompleted) {
                html += `<li style="padding: 10px; color: var(--text-secondary); font-style: italic; font-size:0.9rem;">${I18n.t('journal.all_completed')}</li>`;
            } else {
                html += `<li style="padding: 10px; color: var(--text-secondary); font-style: italic; font-size:0.9rem;">${I18n.t('journal.no_records')}</li>`;
            }
        } else {
            dateKeys.forEach(dateStr => {
                const entries = grouped[dateStr];
                const isCollapsed = state.collapsedDates && state.collapsedDates.includes(dateStr);
                const isPendingGroup = isSortByCompletion && dateStr === pendingGroupTitle;

                const headerColor = isPendingGroup ? 'color:var(--accent-color); font-weight:bold;' : '';
                const headerBadge = isPendingGroup ? ` <span style="font-size:0.75rem; color:var(--text-secondary); opacity:0.8; font-weight:normal;">(${entries.length})</span>` : '';

                html += `<li class="journal-date-node ${isCollapsed ? 'collapsed' : ''}" data-date="${dateStr}">`;
                html += `<div class="journal-date-header" onclick="JournalManager.toggleDate('${journalId}', '${dateStr}', this)">`;
                html += `   <span class="journal-toggle">${Icons.chevronDown}</span>
                            <span class="journal-date-label" style="${headerColor}">${dateStr}${headerBadge}</span>
                         </div>`;
                html += `<ul class="journal-time-list">`;

                let lastVisibleTs = 0;

                entries.forEach((entry, index) => {
                    let isCompleted = !!entry.endTime;
                    let hiddenTimeClass = '';
                    
                    const effectiveTs = (isSortByCompletion && entry.endTime) ? entry.endTime : entry.timestamp;

                    // Compattazione orario solo nella modalità standard di creazione se gli eventi sono vicini
                    if (!state.searchTerm && index > 0 && (effectiveTs - lastVisibleTs) < 180000 && !isCompleted && !isSortByCompletion) {
                        hiddenTimeClass = 'hidden-time';
                    } else {
                        lastVisibleTs = effectiveTs;
                    }

                    let completedClass = isCompleted ? 'completed' : '';
                    const strikeStyle = isCompleted ? 'opacity:0.5; text-decoration: line-through;' : '';
                    const vanishingClass = entry.isVanishing ? 'vanishing' : '';

                    // RISOLUZIONE VISIVA TEMPORALE ACCURATA
                    let displayedTimeStr = entry.timeStr;
                    let createdOriginBadge = '';

                    if (isSortByCompletion) {
                        if (isCompleted && entry.endTime) {
                            // Ora di completamento reale
                            displayedTimeStr = JournalManager.formatTime(new Date(entry.endTime));

                            // Se creata in una data diversa rispetto al completamento, mostra badge di origine
                            const completionDateStr = JournalManager.formatDate(new Date(entry.endTime));
                            if (entry.dateStr && entry.dateStr !== completionDateStr) {
                                createdOriginBadge = `<span style="font-size:0.72rem; color:var(--text-secondary); opacity:0.75; margin-left:6px; font-family:monospace;" title="Creata in data: ${entry.dateStr} ${entry.timeStr}">[Creata: ${entry.dateStr} ${entry.timeStr}]</span>`;
                            }
                        } else {
                            // Task PENDENTE: mostra Data di Creazione + Ora (es. 24/10 10:30)
                            displayedTimeStr = `${entry.dateStr} ${entry.timeStr}`;
                        }
                    }

                    let tooltipAttr = '';
                    if (isCompleted) {
                        const endD = new Date(entry.endTime);
                        const endStr = `${JournalManager.formatDate(endD)} ${JournalManager.formatTime(endD)}`;
                        tooltipAttr = `data-tooltip="<b>${I18n.t('journal.tooltip_start')}</b> ${entry.dateStr} ${entry.timeStr}<br><b>${I18n.t('journal.tooltip_end')}</b> ${endStr}" style="cursor:help;"`;
                    }

                    // BOTTONE PRIORITÀ
                    let prioIcon = Icons.flagEmpty;
                    let prioClass = '';
                    if (entry.priority === 'high') { prioIcon = Icons.priorityHigh; prioClass = 'has-priority prio-high'; }
                    else if (entry.priority === 'low') { prioIcon = Icons.priorityLow; prioClass = 'has-priority prio-low'; }

                    const priorityHtml = isEdit 
                        ? `<div class="journal-priority-btn ${prioClass}" onclick="JournalManager.openPriorityMenu(event, '${journalId}', '${entry.id}')" title="${I18n.t('journal.set_priority_title')}">${prioIcon}</div>` 
                        : (entry.priority ? `<div class="journal-priority-btn ${prioClass}" style="cursor:default;">${prioIcon}</div>` : '');

                    html += `
                        <li class="journal-time-node ${vanishingClass}">
                            ${priorityHtml}
                            <span class="journal-time-label ${hiddenTimeClass} ${completedClass}" ${tooltipAttr} ${isEdit ? `onclick="JournalManager.toggleCompletion('${journalId}', '${entry.id}', this.closest('.journal-time-node'))"` : ''}>${displayedTimeStr}</span>
                            ${createdOriginBadge}
                            <div id="${entry.id}" class="journal-content" ${isEdit ? 'contenteditable="true"' : 'contenteditable="false"'} style="${strikeStyle}" placeholder="${I18n.t('journal.input_placeholder')}">${entry.content}</div>
                        </li>
                    `;
                });

                html += `</ul></li>`;
            });
        }
        
        html += `</ul>`;
        
        bodyContainer.innerHTML = html;

        if (isEdit) {
            const containerToBind = bodyContainer;
            containerToBind.querySelectorAll('.journal-content').forEach(contentDiv => {
                const entryId = contentDiv.id;
                const updateContent = (e) => {
                    if (!AppState.isEditMode) return;
                    JournalManager.updateEntryContent(journalId, entryId, e.target.innerHTML);
                };
                contentDiv.addEventListener('input', updateContent);
                contentDiv.addEventListener('blur', updateContent);

                contentDiv.addEventListener('keydown', (e) => {
                    if (!AppState.isEditMode) { e.preventDefault(); return; }
                    e.stopPropagation(); 
                    if (e.key === 'Enter') {
                        if (!e.shiftKey) {
                            e.preventDefault();
                            JournalManager.updateEntryContent(journalId, entryId, e.target.innerHTML);
                            JournalManager.addEntry(journalId);
                        }
                    }
                    else if (e.key === 'Backspace') {
                        if (contentDiv.innerText.replace(/\u200B/g, '').trim() === '') {
                            e.preventDefault();
                            JournalManager.deleteEntry(journalId, entryId);
                        }
                    }
                });
            });
            
            containerToBind.querySelectorAll('span[contenteditable]').forEach(el => {
                el.addEventListener('keydown', (e) => {
                    if(e.key === 'Enter') { e.preventDefault(); e.target.blur(); }
                });
            });
        }

        if (JournalManager._focusAfterRender) {
            const targetInfo = JournalManager._focusAfterRender;
            const targetId = typeof targetInfo === 'string' ? targetInfo : targetInfo.id;

            const applyFocusTarget = () => {
                const targetDiv = document.getElementById(targetId);
                if (!targetDiv) return;
                targetDiv.focus({ preventScroll: true });

                if (targetDiv.tagName === 'INPUT') {
                    if (typeof targetInfo === 'object') {
                        targetDiv.setSelectionRange(targetInfo.start, targetInfo.end);
                    } else {
                        const valLen = targetDiv.value.length;
                        targetDiv.setSelectionRange(valLen, valLen);
                    }
                } else {
                    const sel = window.getSelection();
                    const range = document.createRange();
                    if (targetDiv.childNodes.length === 0) {
                        range.setStart(targetDiv, 0);
                        range.collapse(true);
                    } else {
                        range.selectNodeContents(targetDiv);
                        range.collapse(false);
                    }
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
            };

            applyFocusTarget();
            setTimeout(() => {
                const targetDiv = document.getElementById(targetId);
                if (targetDiv && typeof targetInfo === 'string') {
                    targetDiv.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
            }, 0);

            JournalManager._focusAfterRender = null;
        } else if (focusBackup) {
            const targetEl = document.getElementById(focusBackup.id);
            if (targetEl) {
                targetEl.focus({ preventScroll: true });
                if (focusBackup.isInput && typeof focusBackup.start === 'number') {
                    targetEl.setSelectionRange(focusBackup.start, focusBackup.end);
                } else if (!focusBackup.isInput) {
                    const sel = window.getSelection();
                    if (targetEl.childNodes.length === 0 || focusBackup.start === null) {
                        const range = document.createRange();
                        range.setStart(targetEl, 0);
                        range.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    } else if (typeof focusBackup.start === 'number' && typeof Editor !== 'undefined' && typeof Editor._setAbsoluteCaretPosition === 'function') {
                        Editor._setAbsoluteCaretPosition(targetEl, focusBackup.start, focusBackup.end);
                    }
                    if (!sel.rangeCount || !targetEl.contains(sel.anchorNode)) {
                        const fallbackRange = document.createRange();
                        fallbackRange.selectNodeContents(targetEl);
                        fallbackRange.collapse(false);
                        sel.removeAllRanges();
                        sel.addRange(fallbackRange);
                    }
                }
            }
        }
    }
};

document.addEventListener('DOMContentLoaded', JournalManager.init);