/**
 * AdvancedTableCore.js
 * Motore di Stato (State Management), Lifecycle e Inizializzazione RDBMS.
 * Supporto esteso ai parametri per la Vista Gerarchica ad Albero (Tree Table / WBS).
 * Inizializzazione difensiva e controlli rigorosi su Array.isArray(db.rows) 
 * e r.cells in ensureSystemPropertiesDB, syncSystemPropertiesRow e deleteSystemPropertiesRow.
 * updateDependentViews riconosce esplicitamente i diari (JournalManager),
 * blocchi codice (CodeManager) e button bar (ButtonManager), evitando che vengano ridisegnati come tabelle RDBMS.
 * Inserito commento esplicativo nella colonna Nome sul doppio uso di Invio e Ctrl+Invio.
 * updateDependentViews supporta formule cross-database sia per
 * Titolo (tabella["..."]) che per ID Immutabile (tabella["adv_tbl_..."]), inclusi backtick, trigger SYS_CROSS_DB,
 * azioni insert_row e pulsanti macro, con convergenza ciclica stabilizzata a 2 passaggi.
 * Motore universale di ricerca full-text integrato nello stato (quickSearch, showQuickSearch).
 * Gestione sincrona del focus/cursore senza timeout intermedi e correzione 'event.key' su Escape.
 * Struttura volatile in memoria _rowIndices e lookup atomico getRow() per relazioni e rollup.
 * Rimozione degli stili inline invasivi e adozione della classe .adv-quick-search-input per consentire l'evidenziazione :focus.
 * Sostituzione delle stringhe hardcoded nei default di creazione, nomi di sistema e avvisi con I18n.t().
 * FEAT SHARED VIEW COLOR & TOOLTIP: Centralizzati i helper condivisi tra Calendario e Timeline
 * (getColorSelectCol, resolveSelectBarColors, buildViewColorTool, openViewColorMenu, setViewColorCol, buildEventTooltipHTML)
 * e persistenza di timelineColorCol in setState.
 * FEAT CELL OVERFLOW OVERLAY: Sovrimpressione in posizione (#advCellTextOverlayPortal) per testi troncati nelle celle dei database senza toccare .adv-custom-tooltip globale.
 */

const AdvancedTable = {
    resizingCol: null,
    draggedColId: null,
    startX: 0,
    startWidth: 0,
    pillColors: ['', 'hl-c1', 'hl-c2', 'hl-c3', 'hl-c4', 'hl-c5', 'hl-c6', 'hl-c7', 'hl-c8', 'hl-c9', 'hl-c10'],
    panState: null,
    _quickSearchTimer: null,
    _rowIndices: new Map(),
    _cellOverlayTimer: null,
    _activeCellOverlayEl: null,

    // =========================================================================
    // SOVRIMPRESSIONE IN POSIZIONE PER CELLE TESTO TRONCATE (SOLO DATABASE)
    // =========================================================================
    _hideCellTextOverlay: () => {
        clearTimeout(AdvancedTable._cellOverlayTimer);
        AdvancedTable._cellOverlayTimer = null;
        AdvancedTable._activeCellOverlayEl = null;
        const overlay = document.getElementById('advCellTextOverlayPortal');
        if (overlay) {
            overlay.style.display = 'none';
            overlay.textContent = '';
        }
    },

    _showCellTextOverlay: (el) => {
        if (!el || !document.body.contains(el)) return;
        if (document.activeElement === el) return;
        if (el.hasAttribute('data-tooltip')) return;
        if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) return;

        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;

        let overlay = document.getElementById('advCellTextOverlayPortal');
        if (!overlay) {
            overlay = document.createElement('div');
            overlay.id = 'advCellTextOverlayPortal';
            document.body.appendChild(overlay);
        }

        const cs = getComputedStyle(el);
        const td = el.closest('td');
        const tr = el.closest('tr');
        const isTransparent = (c) => !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';
        const tdBg = td ? getComputedStyle(td).backgroundColor : '';
        const trBg = tr ? getComputedStyle(tr).backgroundColor : '';
        const tintBg = !isTransparent(tdBg) ? tdBg : (!isTransparent(trBg) ? trBg : '');

        const padY = 4;
        const padX = 6;
        const borderW = 1;
        const topPos = Math.max(6, rect.top - padY - borderW);
        const leftPos = Math.max(6, rect.left - padX - borderW);
        const maxHeight = Math.max(rect.height + (padY + borderW) * 2, window.innerHeight - topPos - 10);

        overlay.textContent = el.textContent || '';
        overlay.style.cssText = `
            position: fixed;
            z-index: 950;
            pointer-events: none;
            box-sizing: border-box;
            top: ${topPos}px;
            left: ${leftPos}px;
            width: ${rect.width + (padX + borderW) * 2}px;
            max-height: ${maxHeight}px;
            overflow: hidden;
            padding: ${padY}px ${padX}px;
            border: ${borderW}px solid var(--accent-color);
            border-radius: 4px;
            box-shadow: 0 6px 20px rgba(0, 0, 0, 0.22);
            background-color: var(--bg-color);
            background-image: ${tintBg ? `linear-gradient(${tintBg}, ${tintBg})` : 'none'};
            color: ${cs.color};
            font-family: ${cs.fontFamily};
            font-size: ${cs.fontSize};
            font-weight: ${cs.fontWeight};
            font-style: ${cs.fontStyle};
            line-height: ${cs.lineHeight};
            letter-spacing: ${cs.letterSpacing};
            text-align: ${cs.textAlign};
            white-space: pre-wrap;
            word-break: break-word;
            display: block;
        `;
        AdvancedTable._activeCellOverlayEl = el;
    },

    // =========================================================================
    // HELPER CONDIVISI PER VISTE TEMPORALI (CALENDARIO & TIMELINE)
    // =========================================================================
    getColorSelectCol: (state, colorPropKey) => {
        if (!state || !Array.isArray(state.columns)) return null;
        const selectCols = state.columns.filter(c => c.type === 'select');
        if (selectCols.length === 0 || state[colorPropKey] === '__none__') return null;
        if (state[colorPropKey]) {
            return selectCols.find(c => c.id === state[colorPropKey]) || selectCols[0];
        }
        return selectCols[0];
    },

    resolveSelectBarColors: (state, selectCol, row, defaultColor = 'var(--accent-color)', defaultBg = 'rgba(37, 99, 235, 0.1)') => {
        let barColor = defaultColor;
        let barBg = defaultBg;
        if (selectCol && row && row.virtualCells && row.virtualCells[selectCol.id]) {
            const optVal = row.virtualCells[selectCol.id];
            const colorClass = state.selectColors && state.selectColors[selectCol.id] && state.selectColors[selectCol.id][optVal]
                ? state.selectColors[selectCol.id][optVal]
                : '';
            const match = colorClass.match(/c(\d+)/);
            if (match && match[1]) {
                barColor = `var(--tx-c${match[1]})`;
                barBg = `var(--hl-c${match[1]})`;
            }
        }
        return { barColor, barBg };
    },

    buildViewColorTool: (tableId, state, selectCol, selectCols, colorPropKey, anchorPrefix) => {
        const hasSelects = selectCols && selectCols.length > 0;
        const canQuickCreateSelect = AppState.isEditMode && !tableId.includes('_cited_') && !state.isLinkedView && AdvancedTable._resolveSourceId(tableId) !== 'SYS_PROPERTIES_DB';
        const title = hasSelects
            ? I18n.t('calendar_view.color_by_title', { name: selectCol ? selectCol.name : I18n.t('calendar_view.color_none') })
            : (canQuickCreateSelect ? I18n.t('calendar_view.no_select_color_edit_hint') : I18n.t('calendar_view.no_select_color_hint'));

        return {
            id: `${anchorPrefix}-${tableId}`,
            icon: Icons.palette,
            label: (hasSelects && selectCol) ? UI.escapeHTML(selectCol.name) : '',
            iconOnly: !hasSelects || !selectCol,
            title: title,
            active: hasSelects && !!selectCol,
            onClick: (e) => AdvancedTable.openViewColorMenu(e, tableId, colorPropKey, anchorPrefix)
        };
    },

    openViewColorMenu: (e, tableId, colorPropKey, anchorPrefix) => {
        if (e) e.stopPropagation();
        const state = AdvancedTable.getState(tableId);
        if (!state) return;

        const selectCols = (state.columns || []).filter(c => c.type === 'select');
        if (selectCols.length === 0) {
            if (AppState.isEditMode && !tableId.includes('_cited_') && !state.isLinkedView && AdvancedTable._resolveSourceId(tableId) !== 'SYS_PROPERTIES_DB') {
                if (typeof AdvancedBoard !== 'undefined' && typeof AdvancedBoard.activateMissingViewField === 'function') {
                    AdvancedBoard.activateMissingViewField(tableId, 'board');
                }
            } else if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('calendar_view.no_select_color_hint'), 'info');
            }
            return;
        }

        const activeColorColId = state[colorPropKey] === '__none__'
            ? '__none__'
            : ((state[colorPropKey] && selectCols.some(c => c.id === state[colorPropKey]))
                ? state[colorPropKey]
                : selectCols[0].id);

        const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right; margin-left:10px;">✓</span>';
        const menuItems = [
            { type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-bottom:2px;">${I18n.t('calendar_view.color_by_label')}</div>` }
        ];

        selectCols.forEach(c => {
            menuItems.push({
                icon: Icons.select,
                label: UI.escapeHTML(c.name) + (activeColorColId === c.id ? chk : ''),
                onClick: () => AdvancedTable.setViewColorCol(tableId, colorPropKey, c.id)
            });
        });

        menuItems.push({ type: 'divider' });
        menuItems.push({
            icon: Icons.eyeOff,
            label: I18n.t('calendar_view.color_none') + (activeColorColId === '__none__' ? chk : ''),
            onClick: () => AdvancedTable.setViewColorCol(tableId, colorPropKey, '__none__')
        });

        const anchor = e && e.currentTarget && e.currentTarget.id ? e.currentTarget.id : `${anchorPrefix}-${tableId}`;
        UI.Menu.buildContextMenu(anchor, menuItems);
    },

    setViewColorCol: (tableId, colorPropKey, colId) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        state[colorPropKey] = colId;
        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        UI.Menu.closeAll(true);
        AdvancedTable.renderTable(tableId);
    },

    buildEventTooltipHTML: (title, timeLabelText, r, propCols) => {
        let tooltipHtml = `<b>${String(title).replace(/</g, '&lt;').replace(/>/g, '&gt;')}</b>`;
        if (timeLabelText) tooltipHtml += `<br><span style="color:var(--tooltip-text-secondary); font-size:0.85rem;">🕒 ${timeLabelText}</span>`;

        if (propCols && propCols.length > 0 && r && r.virtualCells) {
            let propsRowsHtml = '';
            propCols.forEach(p => {
                let rawV = r.virtualCells[p.id];
                if (rawV !== '' && rawV !== null && rawV !== undefined && !(Array.isArray(rawV) && rawV.length === 0)) {
                    let displayV = AdvancedTable.getFormatDisplayValue(p, rawV);
                    if (displayV === '') return;
                    const safeName = String(p.name).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    const safeVal = String(displayV).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    propsRowsHtml += `<div style="margin-bottom:2px;"><span style="color:var(--tooltip-text-secondary);">${safeName}:</span> ${safeVal}</div>`;
                }
            });
            if (propsRowsHtml) {
                tooltipHtml += `<div style="margin-top:6px; border-top:1px solid rgba(150,150,150,0.3); padding-top:6px; font-size:0.8rem;">${propsRowsHtml}</div>`;
            }
        }
        return tooltipHtml.replace(/"/g, '&quot;');
    },

    // =========================================================================
    // HELPER UNIVERSALE ICONE TIPI DI COLONNA (CENTRALIZZATO)
    // =========================================================================
    getColumnTypeIcon: (type) => {
        if (typeof Icons === 'undefined') return '📄';
        switch (type) {
            case 'text': return Icons.text;
            case 'number': return Icons.number;
            case 'autoincrement': return '<span style="font-family:monospace; font-weight:bold; font-size:0.85rem;">@</span>';
            case 'select': return Icons.select;
            case 'multi-select': return Icons.multiSelect;
            case 'date':
            case 'datetime': return Icons.date;
            case 'time':
            case 'created_time':
            case 'last_edited_time': return Icons.time;
            case 'checkbox': return Icons.checkbox;
            case 'formula': return Icons.formula;
            case 'relation':
            case 'relation_backlink': return Icons.relation;
            case 'rollup': return Icons.rollup;
            case 'url': return Icons.url;
            case 'note_link': return Icons.link;
            case 'record_note': return Icons.recordPage;
            case 'button': return Icons.play;
            default: return Icons.text;
        }

    },

    // =========================================================================
    // GENERATORE SEQUENZIALE PER CAMPI AUTO-INCREMENTALI
    // =========================================================================
    generateAutoIncrementValue: (col, state) => {
        if (!state) return '@1';
        
        if (!state.autoIncrementCounter || isNaN(state.autoIncrementCounter) || state.autoIncrementCounter < 1) {
            let maxNum = 0;
            (state.rows || []).forEach(r => {
                const val = String((r.cells && r.cells[col.id]) || '');
                const digitsMatch = val.match(/\d+/g);
                if (digitsMatch) {
                    const lastNum = parseInt(digitsMatch[digitsMatch.length - 1], 10);
                    if (!isNaN(lastNum) && lastNum > maxNum) maxNum = lastNum;
                }
            });
            state.autoIncrementCounter = maxNum + 1;
        }

        const prefix = col.prefix !== undefined ? col.prefix : '@';
        const digits = col.digits !== undefined ? parseInt(col.digits, 10) : 0;
        const currentNum = state.autoIncrementCounter++;
        const numStr = (digits > 0) ? String(currentNum).padStart(digits, '0') : String(currentNum);
        return `${prefix}${numStr}`;
    },

    // =========================================================================
    // INDICE INVERTITO IN MEMORIA (O(1)) PER RECORD LOOKUP E RELAZIONI
    // =========================================================================
    getRow: (tableId, rowId) => {
        if (!tableId || !rowId) return null;
        const realTableId = (typeof AdvancedTable._resolveSourceId === 'function')
            ? AdvancedTable._resolveSourceId(tableId)
            : tableId.split('_cited_')[0];
        const state = AdvancedTable.getTableState(realTableId);
        if (!state || !Array.isArray(state.rows)) return null;

        if (!AdvancedTable._rowIndices) AdvancedTable._rowIndices = new Map();
        let tableIndex = AdvancedTable._rowIndices.get(realTableId);

        // Ricostruisci solo se il riferimento dell'array o il numero di elementi divergono
        if (!tableIndex || tableIndex._sourceRows !== state.rows || tableIndex._count !== state.rows.length) {
            tableIndex = new Map();
            for (let i = 0; i < state.rows.length; i++) {
                const r = state.rows[i];
                if (r && r.id) tableIndex.set(r.id, r);
            }
            tableIndex._sourceRows = state.rows;
            tableIndex._count = state.rows.length;
            AdvancedTable._rowIndices.set(realTableId, tableIndex);
        }

        const row = tableIndex.get(rowId);
        if (row) return row;

        // Fallback protettivo
        return state.rows.find(r => r && r.id === rowId) || null;
    },

    invalidateRowIndex: (tableId) => {
        if (!tableId || !AdvancedTable._rowIndices) return;
        const realTableId = (typeof AdvancedTable._resolveSourceId === 'function')
            ? AdvancedTable._resolveSourceId(tableId)
            : tableId.split('_cited_')[0];
        AdvancedTable._rowIndices.delete(realTableId);
    },

    // =========================================================================
    // MOTORE RICERCA RAPIDA UNIVERSALE (FULL-TEXT OR)
    // =========================================================================
    renderQuickSearchBar: (tableId, state) => {
        if (!state.showQuickSearch) return '';
        const safeTerm = String(state.quickSearch || '').replace(/"/g, '&quot;');
        const rawPlaceholder = (typeof I18n !== 'undefined' ? I18n.t('adv_search.placeholder') : '') || '';
        const safePlaceholder = (typeof UI !== 'undefined' && UI.escapeHTML)
            ? UI.escapeHTML(rawPlaceholder)
            : rawPlaceholder.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
        const clearBtn = state.quickSearch ? `<button class="adv-icon-btn danger" style="position:absolute; right:10px; top:50%; transform:translateY(-50%); padding:2px; margin:0;" onclick="event.stopPropagation(); AdvancedTable.setQuickSearch('${tableId}', '')" title="${(typeof I18n !== 'undefined' && I18n.t('adv_search.clear'))}">${Icons.close}</button>` : '';

        return `
            <div class="adv-quick-search-wrapper" style="padding: 4px 2px 8px 2px; display:flex; align-items:center; width:100%; position:relative;" onmousedown="event.stopPropagation()" onclick="event.stopPropagation()">
                <span class="search-icon">${Icons.search}</span>
                <input type="text" id="adv-search-input-${tableId}" class="adv-quick-search-input" placeholder="${safePlaceholder}" value="${safeTerm}"
                       autocomplete="off"
                       oninput="event.stopPropagation(); AdvancedTable.setQuickSearch('${tableId}', this.value)"
                       onkeydown="if(event.key==='Escape'){ event.stopPropagation(); AdvancedTable.toggleQuickSearch('${tableId}'); } event.stopPropagation();"
                       onkeyup="event.stopPropagation()"
                       onmousedown="event.stopPropagation()"
                       onclick="event.stopPropagation()">
                ${clearBtn}
            </div>
        `;
    },

    toggleQuickSearch: (tableId) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        state.showQuickSearch = !state.showQuickSearch;
        if (!state.showQuickSearch) {
            state.quickSearch = '';
        }
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
        
        if (AppState.isEditMode) {
            Store.triggerAutoSave();
        }

        if (state.showQuickSearch) {
            setTimeout(() => {
                const input = document.getElementById(`adv-search-input-${tableId}`);
                if (input) input.focus();
            }, 50);
        }
    },

    setQuickSearch: (tableId, term) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        state.quickSearch = term;
        state.currentPage = 1;
        AdvancedTable.setState(tableId, state);

        clearTimeout(AdvancedTable._quickSearchTimer);
        AdvancedTable._quickSearchTimer = setTimeout(() => {
            const inputId = `adv-search-input-${tableId}`;
            const activeInput = document.getElementById(inputId);
            const isFocused = activeInput && (document.activeElement === activeInput);
            const start = isFocused ? activeInput.selectionStart : null;
            const end = isFocused ? activeInput.selectionEnd : null;

            AdvancedTable.renderTable(tableId);

            // Ripristino sincrono immediato del focus e del cursore per non interrompere la digitazione
            if (isFocused) {
                const refreshed = document.getElementById(inputId);
                if (refreshed) {
                    refreshed.focus();
                    if (start !== null && end !== null) {
                        refreshed.setSelectionRange(start, end);
                    }
                }
            }
        }, 120);
    },

    // ==========================================
    // GESTIONE SHADOW DATABASE (Proprietà di Pagina e Tag)
    // ==========================================
    ensureSystemPropertiesDB: () => {
        if (!AppState.databases) AppState.databases = {};
        
        if (!AppState.databases['SYS_PROPERTIES_DB']) {
            AppState.databases['SYS_PROPERTIES_DB'] = {
                title: "Proprietà e Tag di Pagina",
                isSystemDB: true,
                columns: [
                    { id: 'sys_c_note', name: I18n.t('adv_core.sys_c_note_name'), type: 'record_note', width: 200, hidden: false },
                    { id: 'sys_c_tags', name: I18n.t('adv_core.sys_c_tags_name'), type: 'multi-select', width: 250, hidden: false }
                ],
                rows: [],
                selectOptions: { 'sys_c_tags': [] },
                selectColors: { 'sys_c_tags': {} },
                sorts: [], 
                filters: {}, 
                automations: []
            };
        }

        const db = AppState.databases['SYS_PROPERTIES_DB'];
        if (!Array.isArray(db.rows)) db.rows = [];
        if (!db.selectOptions) db.selectOptions = { 'sys_c_tags': [] };
        if (!db.selectColors) db.selectColors = { 'sys_c_tags': {} };
        
        if (AppState.notes) {
            AppState.notes.forEach(n => {
                if (!n.deletedAt && !db.rows.find(r => r && r.cells && r.cells['sys_c_note'] === n.id)) {
                    db.rows.push({
                        id: 'sys_r_' + n.id,
                        createdAt: Date.now(),
                        updatedAt: Date.now(),
                        cells: { 'sys_c_note': n.id, 'sys_c_tags': [] }
                    });
                }
            });
        }
    },

    syncSystemPropertiesRow: (noteId) => {
        if (!AppState.databases || !AppState.databases['SYS_PROPERTIES_DB']) return;
        const db = AppState.databases['SYS_PROPERTIES_DB'];
        if (!Array.isArray(db.rows)) db.rows = [];
        if (!db.rows.find(r => r && r.cells && r.cells['sys_c_note'] === noteId)) {
            db.rows.push({
                id: 'sys_r_' + noteId,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                cells: { 'sys_c_note': noteId, 'sys_c_tags': [] }
            });
            AdvancedTable.invalidateRowIndex('SYS_PROPERTIES_DB');
        }
    },

    deleteSystemPropertiesRow: (noteId) => {
        if (!AppState.databases || !AppState.databases['SYS_PROPERTIES_DB']) return;
        const db = AppState.databases['SYS_PROPERTIES_DB'];
        if (!Array.isArray(db.rows)) {
            db.rows = [];
            return;
        }
        db.rows = db.rows.filter(r => r && r.cells && r.cells['sys_c_note'] !== noteId);
        AdvancedTable.invalidateRowIndex('SYS_PROPERTIES_DB');
    },

    destroy: (id) => {
        if (typeof AdvancedTable.deleteTable === 'function') {
            AdvancedTable.deleteTable(id, true);
        }
        AdvancedTable.invalidateRowIndex(id);
    },

    closeDropdowns: (force = false) => {
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(force);
    },

    _positionDropdown: (dropdown, anchorId) => {
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.positionAt(dropdown, anchorId);
    },

    buildContextMenu: (anchorId, items) => {
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.buildContextMenu(anchorId, items);
    },

    // Gestione DB Virtuale in Background
    getParentNoteName: (widgetId) => {
        if (widgetId === 'SYS_PROPERTIES_DB') return I18n.t('adv_core.parent_system_global');
        if (!AppState.notes) return I18n.t('adv_core.parent_workspace');
        for (let n of AppState.notes) {
            if (n.content && n.content.includes(widgetId)) {
                return n.title || I18n.t('editor.untitled');
            }
        }
        return I18n.t('adv_core.parent_orphan');
    },

    _sanitizeState: (state) => {
        if (!state) return state;
        if (!state.rows) state.rows =[];
        if (!state.columns) state.columns = [];
        if (!state.sorts) state.sorts =[];
        if (!state.filters) state.filters = {};
        if (!state.automations) state.automations =[];
        if (!state.selectOptions) state.selectOptions = {};
        if (!state.selectColors) state.selectColors = {};
        if (!state.selectedRows) state.selectedRows = [];
        if (!state.conditionalColors) state.conditionalColors = [];
        if (state.hideFooterControls === undefined) state.hideFooterControls = false;
        if (!state.treeCollapsedNodes) state.treeCollapsedNodes = [];
        if (state.quickSearch === undefined) state.quickSearch = '';
        if (state.showQuickSearch === undefined) state.showQuickSearch = false;

        // Normalizzazione di sicurezza della dimensione pagina (Per vecchie versioni: No unpaged 'all', default 25, max 200)
        if (state.pageSize === 'all') {
            state.pageSize = 200;
        } else if (typeof state.pageSize === 'string') {
            state.pageSize = parseInt(state.pageSize, 10);
        }
        if (!state.pageSize || isNaN(state.pageSize) || state.pageSize <= 0) {
            state.pageSize = 25;
        } else if (state.pageSize > 200) {
            state.pageSize = 200;
        }

        if (!state.currentPage || typeof state.currentPage !== 'number' || state.currentPage < 1) {
            state.currentPage = 1;
        }

        return state;
    },

    _resolveSourceId: (tableId) => {
        const trueId = tableId.split('_cited_')[0];
        const state = AppState.databases ? AppState.databases[trueId] : null;
        return (state && state.isLinkedView) ? state.sourceTableId : trueId;
    },

    updateDependentViews: (sourceTableId, visitedCounts = new Map()) => {
        if (!AppState.databases) return;
        const targetTrueId = sourceTableId.split('_cited_')[0];

        // Massima profondità di convergenza stabilizzata a 2 passaggi per impedire loop infiniti
        const currentCount = visitedCounts.get(targetTrueId) || 0;
        if (currentCount >= 2) return;
        visitedCounts.set(targetTrueId, currentCount + 1);

        const targetState = AppState.databases[targetTrueId];
        const targetTitle = targetState ? targetState.title : null;
        const escapeRegExp = (str) => str ? str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') : '';
        
        // Riconoscimento dipendenza sia tramite Titolo human-readable che tramite ID Immutabile (apici doppi, singoli o backtick)
        const tablePattern = targetTitle ? new RegExp(`tabella\\s*\\[\\s*["'\`]${escapeRegExp(targetTitle)}["'\`]\\s*\\]`) : null;
        const tableIdPattern = new RegExp(`tabella\\s*\\[\\s*["'\`]${escapeRegExp(targetTrueId)}["'\`]\\s*\\]`);
        const matchesTableRef = (val) => {
            if (!val || typeof val !== 'string') return false;
            return (targetTitle && tablePattern && tablePattern.test(val)) || tableIdPattern.test(val);
        };

        const dependentIds = [];

        Object.keys(AppState.databases).forEach(id => {
            const s = AppState.databases[id];
            if (!s) return;

            let hasDependency = false;
            if (s.columns && Array.isArray(s.columns)) {
                hasDependency = s.columns.some(col => 
                    (col.type === 'relation' && col.targetTableId === targetTrueId) ||
                    (col.type === 'relation_backlink' && col.linkedTableId === targetTrueId) ||
                    (col.type === 'rollup' && (col.targetTableId === targetTrueId || (col.relationColId && String(col.relationColId).includes(targetTrueId)))) ||
                    (col.type === 'formula' && matchesTableRef(col.formula)) ||
                    (col.type === 'button' && (
                        matchesTableRef(col.buttonLabel) ||
                        (Array.isArray(col.actionBlocks) && col.actionBlocks.some(blk =>
                            blk.targetDbId === targetTrueId ||
                            blk.sourceDbId === targetTrueId ||
                            (Array.isArray(blk.filters) && blk.filters.some(f => matchesTableRef(f.value))) ||
                            (Array.isArray(blk.actions) && blk.actions.some(a => matchesTableRef(a.value) || matchesTableRef(a.value2)))
                        ))
                    ))
                );
            }

            if (!hasDependency && s.automations && Array.isArray(s.automations)) {
                hasDependency = s.automations.some(a => 
                    (a.triggers && a.triggers.some(t =>
                        (t.colId === 'SYS_CROSS_DB' && t.value === targetTrueId) ||
                        matchesTableRef(t.value)
                    )) ||
                    (a.actions && a.actions.some(act =>
                        (act.colId === 'SYS_ACTION' && act.type === 'insert_row' && act.value === targetTrueId) ||
                        matchesTableRef(act.value) ||
                        matchesTableRef(act.value2)
                    ))
                );
            }

            if (id === targetTrueId || s.sourceTableId === targetTrueId || hasDependency) {
                dependentIds.push(id);
            }
        });

        dependentIds.forEach(id => {
            const s = AppState.databases[id];
            if (!s) return;

            const wrapper = document.getElementById(id);
            if (wrapper) {
                if (s.isPivot && typeof AdvancedPivot !== 'undefined') {
                    AdvancedPivot.render(id);
                } else if (id.startsWith('adv_journal_') && typeof JournalManager !== 'undefined') {
                    JournalManager.render(id);
                } else if (id.startsWith('adv_btnbar_') && typeof ButtonManager !== 'undefined') {
                    ButtonManager.render(id);
                } else if (id.startsWith('adv_code_') && typeof CodeManager !== 'undefined') {
                    CodeManager.mountAll(wrapper);
                } else if (typeof AdvancedTable.renderTable === 'function') {
                    AdvancedTable.renderTable(id);
                }
            }
            
            const citations = document.querySelectorAll(`[id^="${id}_cited_"]`);
            citations.forEach(cit => {
                if (s.isPivot && typeof AdvancedPivot !== 'undefined') {
                    AdvancedPivot.render(cit.id);
                } else if (id.startsWith('adv_journal_') && typeof JournalManager !== 'undefined') {
                    JournalManager.render(cit.id);
                } else if (id.startsWith('adv_btnbar_') && typeof ButtonManager !== 'undefined') {
                    ButtonManager.render(cit.id);
                } else if (id.startsWith('adv_code_') && typeof CodeManager !== 'undefined') {
                    CodeManager.mountAll(cit);
                } else if (typeof AdvancedTable.renderTable === 'function') {
                    AdvancedTable.renderTable(cit.id);
                }
            });

            // Se la tabella dipendente non ha ancora esaurito i 2 passaggi di convergenza, propaga
            if (id !== targetTrueId && (visitedCounts.get(id) || 0) < 2) {
                AdvancedTable.updateDependentViews(id, visitedCounts);
            }
        });

        // Sincronizzazione in tempo reale per Workflow Studio
        if (typeof WorkflowApp !== 'undefined' && WorkflowApp.currentDbId && (WorkflowApp.currentDbId === targetTrueId || dependentIds.includes(WorkflowApp.currentDbId))) {
            if (typeof WorkflowApp.onDatabaseModified === 'function') {
                WorkflowApp.onDatabaseModified(WorkflowApp.currentDbId);
            }
        }
    },

    getTableState: (targetId) => {
        if (!targetId) return null;
        if (!AppState.databases) AppState.databases = {};

        const trueId = targetId.split('_cited_')[0];

        if (AppState.databases[trueId]) {
            const state = AppState.databases[trueId];
            if (state.entries) return AdvancedTable._sanitizeState(AdvancedTable._convertJournalToTableState(trueId, state));
            return AdvancedTable._sanitizeState(state);
        }
        
        const el = document.getElementById(targetId);
        if (el && el.hasAttribute('data-state')) {
            try { 
                const s = JSON.parse(el.getAttribute('data-state').replace(/&quot;/g, '"')); 
                AppState.databases[trueId] = AdvancedTable._sanitizeState(s);
                el.removeAttribute('data-state');
                if (el.classList.contains('adv-journal-wrapper') || el.getAttribute('data-widget-type') === 'journal') {
                    return AdvancedTable._sanitizeState(AdvancedTable._convertJournalToTableState(trueId, s));
                }
                return AdvancedTable._sanitizeState(s);
            } catch (e) { }
        }
        return null;
    },

    _convertJournalToTableState: (id, jState) => {
        const fakeState = {
            title: I18n.t('journal.default_title'),
            isPivot: false,
            columns:[
                { id: 'j_date', name: I18n.t('journal.csv_header_date'), type: 'date' },
                { id: 'j_time', name: I18n.t('journal.csv_header_time'), type: 'time' },
                { id: 'j_text', name: I18n.t('adv_col_menu.type_text'), type: 'text' },
                { id: 'j_done', name: I18n.t('template_preview.status_done'), type: 'checkbox' },
                { id: 'j_end', name: I18n.t('adv_col_menu.end_date'), type: 'datetime' }
            ],
            rows: []
        };

        (jState.entries ||[]).forEach(entry => {
            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = entry.content || '';
            const plainText = tempDiv.innerText || tempDiv.textContent;

            let endFormatted = '';
            if (entry.endTime) {
                const ed = new Date(entry.endTime);
                ed.setMinutes(ed.getMinutes() - ed.getTimezoneOffset());
                endFormatted = ed.toISOString().slice(0, 16);
            }

            fakeState.rows.push({
                id: entry.id,
                createdAt: entry.timestamp,
                updatedAt: entry.endTime || entry.timestamp,
                cells: {
                    'j_date': (entry.dateStr || '').replace(/\//g, '-'),
                    'j_time': entry.timeStr || '',
                    'j_text': plainText,
                    'j_done': !!entry.endTime,
                    'j_end': endFormatted
                }
            });
        });
        return fakeState;
    },

    getState: (tableId) => {
        if (!AppState.databases) AppState.databases = {};
        
        const trueId = tableId.split('_cited_')[0];
        let state = AppState.databases[trueId];

        if (!state) {
            const wrapper = document.getElementById(tableId);
            if (wrapper && wrapper.hasAttribute('data-state')) {
                try {
                    state = JSON.parse(wrapper.getAttribute('data-state').replace(/&quot;/g, '"'));
                    AppState.databases[trueId] = AdvancedTable._sanitizeState(state);
                    wrapper.removeAttribute('data-state');
                } catch (e) { 
                    state = { title: I18n.t('adv_core.corrupt_data_title'), isPivot: false, columns:[{ id: 'c_err', name: I18n.t('adv_core.corrupt_data_col'), type: 'text', width: 200 }], rows:[{ id: 'r_err', cells: { 'c_err': I18n.t('adv_core.corrupt_data_msg') } }], selectOptions: {}, selectColors: {}, sorts: [], filters: {}, automations:[], conditionalColors:[] };
                    AppState.databases[trueId] = state;
                }
            }
        }

        if (state) {
            state = AdvancedTable._sanitizeState(state);

            if (state.isLinkedView) {
                const sourceState = AppState.databases[state.sourceTableId];
                if (sourceState) {
                    state.columns = sourceState.columns;
                    state.rows = sourceState.rows;
                    state.selectOptions = sourceState.selectOptions;
                    state.selectColors = sourceState.selectColors;
                    state.automations = sourceState.automations;
                    state.conditionalColors = sourceState.conditionalColors;
                    state.sourceDeleted = false;
                } else {
                    state.sourceDeleted = true;
                    state.columns = [];
                    state.rows =[];
                }
            }
            return state;
        }

        return null;
    },

    setState: (tableId, state) => {
        if (!AppState.databases) AppState.databases = {};
        if (!state) return;
        
        const trueId = tableId.split('_cited_')[0];

        let safePageSize = state.pageSize;
        if (safePageSize === 'all') safePageSize = 200;
        else if (typeof safePageSize === 'string') safePageSize = parseInt(safePageSize, 10);
        if (!safePageSize || isNaN(safePageSize) || safePageSize <= 0) safePageSize = 25;
        else if (safePageSize > 200) safePageSize = 200;

        const universalConfig = {
            title: state.title,
            isSystemDB: state.isSystemDB,
            isLinkedView: state.isLinkedView,
            isPivot: state.isPivot,
            sourceTableId: state.sourceTableId,
            viewType: state.viewType,
            freeWidth: state.freeWidth,
            striped: state.striped,
            textClamp: state.textClamp,
            filters: state.filters,
            savedFilters: state.savedFilters,
            sorts: state.sorts,
            viewConfig: state.viewConfig,
            boardGroupBy: state.boardGroupBy,
            treeRelationColId: state.treeRelationColId,
            treeRelationDirection: state.treeRelationDirection,
            treeCollapsedNodes: state.treeCollapsedNodes || [],
            calendarDateCol: state.calendarDateCol,
            calendarColorCol: state.calendarColorCol,
            calendarMode: state.calendarMode,
            calendarFocusDate: state.calendarFocusDate,
            calendarZoom: state.calendarZoom,
            timelineDateCol: state.timelineDateCol,
            timelineColorCol: state.timelineColorCol,
            timelineGroupBy: state.timelineGroupBy,
            timelineZoom: state.timelineZoom,
            groupBy: state.groupBy,
            aggregations: state.aggregations,
            chartConfig: state.chartConfig,
            selectedRows: state.selectedRows || [],
            conditionalColors: state.conditionalColors || [],
            pageSize: safePageSize,
            currentPage: state.currentPage || 1,
            hideFooterControls: state.hideFooterControls || false,
            quickSearch: state.quickSearch || '',
            showQuickSearch: !!state.showQuickSearch,
            autoIncrementCounter: state.autoIncrementCounter || 1
        };

        if (state.isLinkedView) {
            AppState.databases[trueId] = universalConfig;
        } else if (state.isPivot) {
            let fullState = AdvancedTable._sanitizeState(state);
            AppState.databases[trueId] = { ...fullState, ...universalConfig };
        } else {
            let fullState = AdvancedTable._sanitizeState(state);
            AppState.databases[trueId] = { ...fullState, ...universalConfig };
        }
    },
    
    startPan: (e) => {
        const tgt = e.target;
        if (tgt.closest('input, textarea, button, a, select, .adv-select-pill, .adv-add-btn, .adv-tool-btn, .adv-icon-btn, .widget-drag-handle, .widget-options-btn, .adv-board-card, .adv-tree-toggle, .adv-tree-quick-add, .adv-quick-search-wrapper')) return;
        if (tgt.closest('.widget-editable-area') || tgt.closest('.adv-col-resizer') || tgt.closest('.adv-cell-text[contenteditable="true"]')) return;
        if (tgt.closest('th')) return;

        const scrollContainer = tgt.closest('.adv-scroll-container, .adv-kanban-col');
        if (!scrollContainer) return;

        const rect = scrollContainer.getBoundingClientRect();
        if (e.clientY > rect.bottom - 15 || e.clientX > rect.right - 15) return;

        if (scrollContainer.scrollWidth <= scrollContainer.clientWidth && 
            scrollContainer.scrollHeight <= scrollContainer.clientHeight) return;

        AdvancedTable.panState = { 
            el: scrollContainer, 
            startX: e.pageX, 
            startY: e.pageY,
            scrollLeft: scrollContainer.scrollLeft,
            scrollTop: scrollContainer.scrollTop
        };
        
        document.body.style.cursor = 'grabbing';
        document.addEventListener('mousemove', AdvancedTable.onPanMove);
        document.addEventListener('mouseup', AdvancedTable.onPanEnd);
    },

    onPanMove: (e) => {
        if (!AdvancedTable.panState) return;
        e.preventDefault(); 
        
        const ps = AdvancedTable.panState;
        const diffX = e.pageX - ps.startX;
        const diffY = e.pageY - ps.startY;
        
        ps.el.scrollLeft = ps.scrollLeft - diffX;
        ps.el.scrollTop = ps.scrollTop - diffY;
    },

    onPanEnd: () => {
        if (!AdvancedTable.panState) return;
        AdvancedTable.panState = null;
        document.removeEventListener('mousemove', AdvancedTable.onPanMove);
        document.removeEventListener('mouseup', AdvancedTable.onPanEnd);
    },

    initEvents: () => {
        document.addEventListener('mousemove', AdvancedTable.handleGlobalMouseMove);
        document.addEventListener('mouseup', AdvancedTable.handleGlobalMouseUp);
        
        document.addEventListener('mouseleave', (e) => {
            if (e.clientY <= 0 || e.clientX <= 0 || (e.clientX >= window.innerWidth || e.clientY >= window.innerHeight)) {
                if (AdvancedTable.resizingCol) AdvancedTable.handleGlobalMouseUp(e);
                AdvancedTable.onPanEnd(); 
            }
        });

        document.addEventListener('mousedown', AdvancedTable.startPan);

        // Sovrimpressione testo troncato nelle celle dei database (senza toccare .adv-custom-tooltip globale)
        document.addEventListener('mouseover', (e) => {
            const el = e.target && e.target.closest ? e.target.closest('.adv-table td .adv-cell-text') : null;
            if (!el || el.hasAttribute('data-tooltip') || document.activeElement === el) return;
            if (AdvancedTable._activeCellOverlayEl === el) return;

            clearTimeout(AdvancedTable._cellOverlayTimer);
            AdvancedTable._cellOverlayTimer = setTimeout(() => {
                AdvancedTable._cellOverlayTimer = null;
                AdvancedTable._showCellTextOverlay(el);
            }, 250);
        });

        document.addEventListener('mouseout', (e) => {
            const el = e.target && e.target.closest ? e.target.closest('.adv-table td .adv-cell-text') : null;
            if (!el) return;
            if (e.relatedTarget && el.contains(e.relatedTarget)) return;
            AdvancedTable._hideCellTextOverlay();
        });

        document.addEventListener('mousedown', AdvancedTable._hideCellTextOverlay, true);
        document.addEventListener('focusin', AdvancedTable._hideCellTextOverlay, true);
        document.addEventListener('scroll', AdvancedTable._hideCellTextOverlay, true);
        document.addEventListener('keydown', AdvancedTable._hideCellTextOverlay, true);
        document.addEventListener('dragstart', AdvancedTable._hideCellTextOverlay, true);
        window.addEventListener('resize', AdvancedTable._hideCellTextOverlay);
    },

    mountAll: (container = document) => {
        const wrappers = container.querySelectorAll('.adv-table-wrapper, [data-widget-type="database"], [data-widget-type="pivot"]');
        const seenIds = new Set();
        
        wrappers.forEach(wrapper => {
            if (wrapper.closest('.block-citation') && container.id === 'noteContent') return;

            wrapper.setAttribute('contenteditable', 'false');

            let currentId = wrapper.id;
            if (!currentId || seenIds.has(currentId)) {
                const newId = 'adv_tbl_' + Store.generateId();
                wrapper.id = newId;
                
                if (wrapper.hasAttribute('data-state')) {
                    try {
                        const s = JSON.parse(wrapper.getAttribute('data-state').replace(/&quot;/g, '"'));
                        if (!AppState.databases) AppState.databases = {};
                        AppState.databases[newId] = AdvancedTable._sanitizeState(s);
                        wrapper.removeAttribute('data-state');
                    } catch(e) {}
                }
                currentId = newId;
            }
            seenIds.add(currentId);

            try {
                const s = AdvancedTable.getState(currentId);
                if (s && s.isPivot && typeof AdvancedPivot !== 'undefined') AdvancedPivot.render(currentId);
                else AdvancedTable.renderTable(currentId);

                if (s && s.automations && typeof AdvancedAutomations !== 'undefined') {
                    setTimeout(() => { AdvancedAutomations.triggerOnLoad(currentId); }, 250);
                }

            } catch (e) { AdvancedTable.renderTable(currentId); }
        });
    },

    create: () => {
        if (!AppState.isEditMode) return;
        Editor.restoreSelection();
        const sel = window.getSelection();
        let node = sel.rangeCount > 0 ? sel.getRangeAt(0).commonAncestorContainer : null;
        if(node && node.nodeType === 3) node = node.parentNode;

        if (node && node.closest('.widget-type-columns, .simple-table-wrapper')) {
            alert(I18n.t('adv_core.alert_widget_nesting_barrier'));
            return;
        }

        const tableId = 'adv_tbl_' + Store.generateId();
        const now = Date.now();
        const defaultNameComment = I18n.t('adv_cell.default_text_col_comment');
        const initialState = {
            title: I18n.t('adv_core.default_new_database'),
            viewType: 'table',
            freeWidth: false,
            striped: true,
            textClamp: 1,
            pageSize: 25,
            currentPage: 1,
            automations: [],
            conditionalColors: [],
            hideFooterControls: false,
            quickSearch: '',
            showQuickSearch: false,
            autoIncrementCounter: 1,
            columns:[
                { id: 'c_1', name: I18n.t('adv_core.default_col_name'), type: 'text', width: 200, hidden: false, comment: defaultNameComment }
            ],
            rows:[
                { id: 'r_1', createdAt: now, updatedAt: now, cells: { c_1: I18n.t('adv_core.default_item_1') } }
            ],
            selectOptions: {},
            selectColors: {},
            sorts: [],
            filters: {},
            selectedRows:[]
        };

        if (!AppState.databases) AppState.databases = {};
        AppState.databases[tableId] = AdvancedTable._sanitizeState(initialState);

        let wrapper;
        if (typeof WidgetManager !== 'undefined') {
            wrapper = WidgetManager.createShell('database', tableId);
        } else {
            wrapper = document.createElement('div');
            wrapper.className = 'adv-table-wrapper';
            wrapper.id = tableId;
            wrapper.contentEditable = "false";
        }

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();

        let targetBlock = node ? node.closest('p, div, li, h1, h2, h3, h4, h5, h6') : null;
        const isEmptyBlock = targetBlock && targetBlock.id !== 'noteContent' && targetBlock.textContent.replace(/[\u200B\n\r]/g, '').trim() === '';

        if (isEmptyBlock) {
            targetBlock.parentNode.replaceChild(wrapper, targetBlock);
        } else {
            if (sel.rangeCount) {
                const range = sel.getRangeAt(0);
                range.deleteContents();
                range.insertNode(wrapper);
            } else {
                document.getElementById('noteContent').appendChild(wrapper);
            }
        }

        const p = document.createElement('p'); 
        p.innerHTML = '<br>';
        wrapper.parentNode.insertBefore(p, wrapper.nextSibling);

        AdvancedTable.renderTable(tableId);
        Store.triggerAutoSave();

        // Seleziona automaticamente il titolo del database appena creato per consentirne la rinomina immediata
        setTimeout(() => {
            const wrapperEl = document.getElementById(tableId);
            const titleEl = wrapperEl ? wrapperEl.querySelector('.widget-title, .adv-table-title') : null;
            if (titleEl && titleEl.getAttribute('contenteditable') === 'true') {
                titleEl.focus();
                try {
                    const currentSel = window.getSelection();
                    if (currentSel) {
                        const range = document.createRange();
                        range.selectNodeContents(titleEl);
                        currentSel.removeAllRanges();
                        currentSel.addRange(range);
                    }
                } catch (_) {}
            }
        }, 50);
    }
};

document.addEventListener('DOMContentLoaded', AdvancedTable.initEvents);