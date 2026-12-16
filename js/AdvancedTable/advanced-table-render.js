/**
 * AdvancedTableRender.js
 * Motore Grafico Base. Legge lo stato del Database e genera l'HTML dell'infrastruttura Tabella.
 * Disabilita i controlli "Aggiungi/Elimina Riga" se la vista sta visualizzando il Database di Sistema.
 * Propagazione del blocco della modalità modifica (isEdit = false) per le citazioni.
 * Rimozione logiche duplicate di sortRows e filterRows con delega ad advanced-table-data.js.
 * Supporto per Opacità Dinamica (CSS color-mix) via Javascript o Valore Fisso.
 * Unificate le informazioni di Commento e Filtro Attivo nell'unico tooltip di colonna (TH) per evitare conflitti di hover.
 * Icona e layout per colonna 'note_link'.
 * Routing automatico verso AdvancedTree.render quando viewType === 'tree'.
 * Ripristinata integralmente la funzione attachCellEvents e il mouseover globale.
 * Il pulsante refresh ricarica e sincronizza fedelmente i dati dal disco.
 * Andare a capo su un campo di testo apre automaticamente il drawer a tutta altezza.
 * PERF LAZY VIRTUAL RESOLUTION: In assenza di filtri/ordinamenti attivi, risolve solo le righe
 * paginate visibili (10 o 25 righe), riducendo a <1ms l'apertura di tabelle con oltre 20.000 record.
 * FEAT CELL-LEVEL CONDITIONAL STYLING: Applicazione di classi e sfondi diretti sui tag <td> per regole cell-scope.
 * FIX CTRL+A CELL ISOLATION: Intercettazione in attachCellEvents di Ctrl+A / Cmd+A su campi di testo e numerici
 * per selezionare esclusivamente il testo della cella impedendo al browser di selezionare tutta la pagina.
 * FEAT CTRL+A WIDGET TITLE ISOLATION: Intercettazione in attachCellEvents di Ctrl+A / Cmd+A sul titolo del database
 * per selezionare unicamente il testo del titolo senza estendere la selezione al documento principale.
 * FIX UX FOOTER AUTO-NAVIGATION: Se hideFooterControls è attivo ma i record superano la dimensione
 * della pagina (totalPages > 1), viene mostrata la sola barra di navigazione/conteggio senza tasti di inserimento,
 * impedendo che tabelle estese appaiano troncate o corrotte.
 * FEAT ZERO-RESULTS FILTER FEEDBACK (1B): Feedback descrittivo con conteggio record e pulsante per azzerare filtri e ricerca con un click.
 * FEAT SELECT ALL VISIBLE IN FOOTER: Pulsante compatto con tooltip per selezionare tutti i record visibili nella pagina corrente,
 * eliminando il superfluo "Apri Record" e ottimizzando l'ingombro orizzontale.
 */

Object.assign(AdvancedTable, {

    // =========================================================================
    // MOTORE FLOATING STICKY HEADER BAR (Allineamento 1:1 e Scudo Click Mouse)
    // =========================================================================
    updateFloatingHeader: (scrollArea) => {
        if (!scrollArea) scrollArea = document.getElementById('editorScrollContent');
        if (!scrollArea) return;

        // Iniezione automatica dello stile della barra fluttuante
        if (!document.getElementById('adv-floating-header-style')) {
            const st = document.createElement('style');
            st.id = 'adv-floating-header-style';
            st.innerHTML = `
                .adv-floating-table-bar {
                    position: absolute;
                    z-index: 85;
                    height: 36px;
                    background: var(--bg-color);
                    border: 1px solid var(--border-color);
                    border-bottom: 2px solid var(--accent-color);
                    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.15);
                    display: flex;
                    align-items: center;
                    overflow: hidden;
                    box-sizing: border-box;
                    pointer-events: auto;
                    cursor: default;
                }
                .adv-floating-header-scroll {
                    width: 100%;
                    height: 100%;
                    overflow-x: hidden;
                    overflow-y: hidden;
                    display: flex;
                    align-items: center;
                    scrollbar-width: none;
                    pointer-events: auto;
                }
                .adv-floating-header-scroll::-webkit-scrollbar {
                    display: none;
                }
                .adv-floating-col-item {
                    display: flex;
                    align-items: center;
                    padding: 0 10px;
                    height: 100%;
                    border-right: 1px solid var(--border-color);
                    box-sizing: border-box;
                    user-select: none;
                    overflow: hidden;
                    pointer-events: auto;
                    cursor: default;
                }
            `;
            document.head.appendChild(st);
        }

        let floatBar = document.getElementById('advFloatingTableBar');
        if (!floatBar) {
            floatBar = document.createElement('div');
            floatBar.id = 'advFloatingTableBar';
            floatBar.className = 'adv-floating-table-bar';
            floatBar.style.display = 'none';

            // Assorbe ed estingue qualsiasi mousedown e click per proteggere le celle sottostanti
            floatBar.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            floatBar.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });
            floatBar.addEventListener('dblclick', (e) => {
                e.preventDefault();
                e.stopPropagation();
            });

            if (scrollArea.parentElement) {
                scrollArea.parentElement.appendChild(floatBar);
            }
        }

        const editor = document.getElementById('noteContent');
        if (!editor || !AppState.currentNoteId) {
            floatBar.style.display = 'none';
            floatBar.dataset.activeTableId = '';
            return;
        }

        const scrollRect = scrollArea.getBoundingClientRect();
        const tables = editor.querySelectorAll('.adv-table-wrapper, [data-widget-type="database"], [data-widget-type="pivot"]');

        let activeTableWrap = null;
        let activeTableEl = null;

        for (const wrap of tables) {
            const tbl = wrap.querySelector('table.adv-table');
            if (!tbl) continue;
            const thead = tbl.querySelector('thead');
            if (!thead) continue;

            const theadRect = thead.getBoundingClientRect();
            const tblRect = tbl.getBoundingClientRect();

            // Il thead reale è salito sopra la visuale, ma la tabella è ancora parzialmente nello schermo
            if (theadRect.bottom < scrollRect.top && tblRect.bottom > scrollRect.top + 60) {
                activeTableWrap = wrap;
                activeTableEl = tbl;
                break;
            }
        }

        if (!activeTableWrap || !activeTableEl) {
            floatBar.style.display = 'none';
            floatBar.dataset.activeTableId = '';
            return;
        }

        const tableId = activeTableWrap.id.split('_cited_')[0];
        const state = AdvancedTable.getState(tableId);
        if (!state) {
            floatBar.style.display = 'none';
            return;
        }

        const sourceScrollContainer = activeTableWrap.querySelector('.adv-scroll-container');
        if (!sourceScrollContainer) {
            floatBar.style.display = 'none';
            return;
        }

        const cRect = sourceScrollContainer.getBoundingClientRect();
        const sRect = scrollArea.getBoundingClientRect();

        // Posizionamento e larghezza coincidenti al millimetro con la tabella sottostante
        floatBar.style.display = 'block';
        floatBar.style.top = scrollArea.offsetTop + 'px';
        floatBar.style.left = (cRect.left - sRect.left + scrollArea.scrollLeft) + 'px';
        floatBar.style.width = sourceScrollContainer.clientWidth + 'px';

        // Supporto scorrimento orizzontale con la rotella del mouse sopra la barra fluttuante
        floatBar.onwheel = (e) => {
            if (sourceScrollContainer) {
                if (e.deltaX !== 0) {
                    sourceScrollContainer.scrollLeft += e.deltaX;
                } else if (e.deltaY !== 0 && (e.shiftKey || sourceScrollContainer.scrollWidth > sourceScrollContainer.clientWidth)) {
                    sourceScrollContainer.scrollLeft += e.deltaY;
                }
            }
        };

        // Ricostruzione delle colonne identiche al thead reale
        const realThs = Array.from(activeTableEl.querySelectorAll('thead th'));
        let colsHtml = '';

        realThs.forEach(th => {
            const colId = th.getAttribute('data-col');
            const w = th.getBoundingClientRect().width;

            if (colId) {
                const col = state.columns.find(c => c.id === colId);
                if (!col) return;

                const isFiltered = state.filters && state.filters[col.id] && String(state.filters[col.id]).trim() !== '';

                const icon = AdvancedTable.getColumnTypeIcon(col.type);

                const bgStyle = isFiltered 
                    ? 'background:var(--accent-soft-bg); color:var(--accent-color);' 
                    : 'background:var(--bg-color); color:var(--text-primary);';

                colsHtml += `
                    <div class="adv-floating-col-item" style="width:${w}px; min-width:${w}px; max-width:${w}px; ${bgStyle}">
                        <span style="display:inline-flex; align-items:center; gap:5px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            <span style="opacity:0.7;">${icon}</span>
                            <span style="font-weight:600; font-size:0.8rem;">${col.name}</span>
                        </span>
                    </div>
                `;
            } else {
                colsHtml += `<div class="adv-floating-col-item" style="width:${w}px; min-width:${w}px; max-width:${w}px; background:var(--bg-color);"></div>`;
            }
        });

        floatBar.innerHTML = `
            <div class="adv-floating-header-scroll" id="advFloatingHeaderScroll">
                <div class="adv-floating-header-cols" style="display:flex; width:${activeTableEl.offsetWidth}px; flex-shrink:0;">
                    ${colsHtml}
                </div>
            </div>
        `;

        // Sincronizzazione immediata dello scorrimento orizzontale
        const floatScroll = document.getElementById('advFloatingHeaderScroll');
        if (floatScroll) {
            floatScroll.scrollLeft = sourceScrollContainer.scrollLeft;
        }
    },

    clearTableFiltersAndSearch: (tableId) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        state.filters = {};
        state.quickSearch = '';
        state.currentPage = 1;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
        Store.triggerAutoSave();
    },

    renderTable: (tableId) => {
        if (!tableId) return;
        const wrapper = document.getElementById(tableId);
        if (!wrapper) return;

        let state = AdvancedTable.getState(tableId);

        if (!state) {
            const type = wrapper.getAttribute('data-widget-type');
            if (type) {
                let bodyContainer = wrapper.querySelector('.widget-body');
                if (!bodyContainer) {
                    wrapper.innerHTML = `<div class="widget-body"></div>`;
                    bodyContainer = wrapper.querySelector('.widget-body');
                }
                bodyContainer.innerHTML = `
                    <div style="display:flex; justify-content:space-between; align-items:center; padding:15px; color:var(--danger-color); border:1px dashed var(--danger-color); border-radius:6px; background:rgba(239, 68, 68, 0.05);">
                        <span><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.alertTriangle} ${I18n.t('adv_render.critical_error_lost')}</span></span>
                        <button class="adv-add-btn danger" style="border: 1px solid var(--danger-color); background: var(--bg-color);" onclick="document.getElementById('${tableId}').remove(); if(typeof Store !== 'undefined') Store.triggerAutoSave();"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.trash} ${I18n.t('adv_render.remove_broken_widget')}</span></button>
                    </div>
                `;
            }
            return;
        }

        if (state.isPivot && typeof AdvancedPivot !== 'undefined') {
            return AdvancedPivot.render(tableId);
        }

        const viewType = state.viewType || 'table';

        if (viewType === 'table') {
            AdvancedTable._renderAsTable(wrapper, state, tableId);
        } else if (viewType === 'tree' && typeof AdvancedTree !== 'undefined') {
            AdvancedTree.render(tableId, wrapper, state);
        } else if (viewType === 'board' && typeof AdvancedBoard !== 'undefined') {
            AdvancedBoard.render(tableId, wrapper, state);
        } else if (viewType === 'timeline' && typeof AdvancedTimeline !== 'undefined') {
            AdvancedTimeline.render(tableId, wrapper, state);
        } else if (viewType === 'calendar' && typeof AdvancedCalendar !== 'undefined') {
            AdvancedCalendar.render(tableId, wrapper, state);
        } else {
            AdvancedTable._renderAsTable(wrapper, state, tableId);
        }
    },

    _renderAsTable: (wrapper, state, tableId) => {
        const perfTableStart = performance.now();
        const rowCount = state.rows ? state.rows.length : 0;
        const tblTitle = state.title || tableId;

        const isCited = tableId.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;
        
        let bodyContainer = wrapper.querySelector('.widget-body');
        
        if (!bodyContainer) {
            wrapper.innerHTML = `
                <div class="widget-header adv-table-header">
                    <span class="widget-drag-handle adv-drag-handle" title="${I18n.t('adv_render.drag_to_move')}" draggable="true" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dragHandle}</span>
                    <span class="widget-options-btn adv-drag-handle" title="${I18n.t('adv_render.options')}" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dotsVertical}</span>
                    <span class="widget-icon" style="display:inline-flex;"></span>
                    <span class="widget-title adv-table-title" contenteditable="${isEdit ? 'true' : 'false'}" style="flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 50px;">${I18n.t('common.loading')}</span>
                    <div class="widget-tools adv-tools" style="flex-shrink: 0;"></div>
                </div>
                <div class="widget-body"></div>
            `;
            bodyContainer = wrapper.querySelector('.widget-body');
        }

        let prevScrollX = 0, prevScrollY = 0;
        const existingScroll = bodyContainer.querySelector('.adv-scroll-container');
        if (existingScroll) {
            prevScrollX = existingScroll.scrollLeft;
            prevScrollY = existingScroll.scrollTop;
        }

        if (state.isLinkedView && state.sourceDeleted) {
            bodyContainer.innerHTML = `
                <div style="display:flex; justify-content:space-between; align-items:center; padding:15px; color:var(--danger-color); border:1px dashed var(--danger-color); border-radius:6px; background:rgba(239, 68, 68, 0.05);">
                    <span><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.alertTriangle} ${I18n.t('adv_render.original_db_deleted')}</span></span>
                    <button class="adv-add-btn danger" style="border: 1px solid var(--danger-color); background: var(--bg-color);" onclick="AdvancedTable.deleteTable('${tableId}', true)"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.trash} ${I18n.t('adv_render.remove_view')}</span></button>
                </div>
            `;
            return;
        }

        const now = Date.now();
        state.rows.forEach(r => {
            if (!r.createdAt) r.createdAt = now;
            if (!r.updatedAt) r.updatedAt = now;
        });

        if (!state.selectedRows) state.selectedRows =[];
        if (state.sorts && !Array.isArray(state.sorts)) state.sorts = state.sorts.colId ? [state.sorts] :[];
        if (!state.sorts) state.sorts =[];

        const viewId = 'table';
        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols :[];

        const visibleCols = state.columns.filter(c => !c.hidden && !hiddenList.includes(c.id));
        const hasHiddenCols = state.columns.length > visibleCols.length;

        let pageSize = state.pageSize ? parseInt(state.pageSize, 10) : 25;
        if (isNaN(pageSize) || pageSize <= 0) pageSize = 25;
        if (pageSize > 200) pageSize = 200;
        let currentPage = state.currentPage || 1;

        const hasFilter = state.filters && Object.keys(state.filters).some(k => state.filters[k].trim() !== '');
        const hasQuickSearch = state.quickSearch && state.quickSearch.trim() !== '';
        const hasActiveFilterOrQuick = hasFilter || hasQuickSearch;
        const hasActiveSort = state.sorts && state.sorts.length > 0;

        let pagedRows = [];
        let totalRows = 0;
        let totalPages = 1;

        // =========================================================================
        // PIPELINE OTTIMIZZATA: LAZY VIRTUAL RESOLUTION
        // In assenza di filtri e sort, elabora ESCLUSIVAMENTE le righe a video (es. 25).
        // =========================================================================
        if (!hasActiveFilterOrQuick && !hasActiveSort) {
            totalRows = state.rows.length;
            totalPages = Math.max(1, Math.ceil(totalRows / pageSize));

            if (currentPage > totalPages) currentPage = totalPages;
            if (currentPage < 1) currentPage = 1;
            state.currentPage = currentPage;

            let startIdx = (currentPage - 1) * pageSize;
            let endIdx = startIdx + pageSize;
            const pagedRawRows = state.rows.slice(startIdx, endIdx);

            const renderCache = {};
            pagedRawRows.forEach(r => {
                const vRow = AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);
                r.virtualCells = vRow.virtualCells;
                pagedRows.push(vRow);
            });
        } else {
            // Pipeline completa (eseguita solo se sono richiesti filtri o ordinamenti)
            let viewRows = [];
            const renderCache = {};
            state.rows.forEach(r => {
                const vRow = AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);
                r.virtualCells = vRow.virtualCells;
                viewRows.push(vRow);
            });

            viewRows = AdvancedTable.filterRows(viewRows, state);
            viewRows = AdvancedTable.sortRows(viewRows, state);

            totalRows = viewRows.length;
            totalPages = Math.max(1, Math.ceil(totalRows / pageSize));

            if (currentPage > totalPages) currentPage = totalPages;
            if (currentPage < 1) currentPage = 1;
            state.currentPage = currentPage;

            let startIdx = (currentPage - 1) * pageSize;
            let endIdx = startIdx + pageSize;
            pagedRows = viewRows.slice(startIdx, endIdx);
        }

        const hasSavedFilters = state.savedFilters && state.savedFilters.length > 0;
        const hasSort = state.sorts.length > 0;
        const hasActiveAuto = state.automations && state.automations.some(a => a.active);

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const isSysDB = realTableId === 'SYS_PROPERTIES_DB';

        if (typeof WidgetManager !== 'undefined') {
            const tools =[];
            if (typeof AdvancedBoard !== 'undefined') {
                tools.push({ id: `adv-view-btn-${tableId}`, icon: Icons.viewList, title: I18n.t('adv_board.select_view_title'), label: I18n.t('table.view'), onClick: AdvancedBoard.openViewMenu });
            }
            if (!state.isLinkedView && !isSysDB) {
                tools.push({ icon: Icons.lightning, active: hasActiveAuto, editOnly: true, title: I18n.t('table.automations'), onClick: AdvancedAutomations.openPanel });
            }

            tools.push({ id: `adv-sort-btn-${tableId}`, icon: Icons.sort, title: I18n.t('table.sort'), active: hasSort, editOnly: false, onClick: AdvancedTable.openSortMenu });

            tools.push({ 
                id: `adv-search-btn-${tableId}`, 
                icon: Icons.search, 
                title: (typeof I18n !== 'undefined' && I18n.t('adv_search.title')), 
                active: !!state.showQuickSearch, 
                editOnly: false, 
                onClick: () => AdvancedTable.toggleQuickSearch(tableId) 
            });

            tools.push({ id: `adv-filter-btn-${tableId}`, icon: Icons.filter, title: I18n.t('table.filter'), active: hasFilter, editOnly: false, onClick: AdvancedTable.openFilterMenu });
            
            const bookmarkIconToUse = hasSavedFilters ? Icons.bookmarkFilled : Icons.bookmark;
            tools.push({ id: `adv-saved-filters-btn-${tableId}`, icon: bookmarkIconToUse, title: I18n.t('adv_filter.saved_views_title'), active: hasFilter, editOnly: false, onClick: AdvancedTable.openSavedFiltersMenu });
            
            tools.push({ icon: Icons.refresh, title: I18n.t('adv_render.reload_from_disk'), onClick: () => AdvancedTable.forceRecalculate(tableId) });

            WidgetManager.updateShellUI(tableId, {
                icon: state.isLinkedView ? Icons.link : '',
                title: state.title || I18n.t('editor.database'),
                optionsId: `adv-opt-btn-${tableId}`,
                tools: tools,
                onTitleChange: AdvancedTable.updateTitle,
                onOptionsClick: state.isLinkedView ? AdvancedPivotMenus.openOptions : AdvancedTableMenus.openTableOptions,
                onDragStart: AdvancedTable.onTableDragStart,
                onDragEnd: AdvancedTable.onTableDragEnd
            });
        }

        // FASE 4: GENERAZIONE STRINGA HTML
        let html = '';
        html += AdvancedTable.renderQuickSearchBar(tableId, state);

        const zebraClass = (state.striped !== false) ? 'table-striped' : '';
        const tableWidthClass = state.freeWidth ? '' : 'adv-table-full-width';
        
        html += `<div class="adv-scroll-container"><table class="adv-table ${zebraClass} ${tableWidthClass}"><thead><tr>`;

        visibleCols.forEach(col => {
            const icon = AdvancedTable.getColumnTypeIcon(col.type);

            let sortIndicator = '';
            const sortRule = state.sorts.find(s => s.colId === col.id);
            if (sortRule) sortIndicator = sortRule.dir === 1 ? ' ↑' : ' ↓';

            const isFiltered = state.filters && state.filters[col.id] && String(state.filters[col.id]).trim() !== '';
            const thStyleOverrides = isFiltered ? `background: rgba(37, 99, 235, 0.15); color: var(--accent-color); border-bottom: 2px solid var(--accent-color);` : '';
            const filterIconHtml = isFiltered ? `<span style="opacity:0.5; color:var(--accent-color); margin-left:2px; font-size:0.8rem;">${Icons.filter}</span>` : '';

            const safeColName = String(col.name || I18n.t('editor.untitled')).replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            
            let tooltipHTML = `<div style='margin-bottom:4px; font-size:1.1em;'><b>${safeColName}</b></div>`;
            let hasTooltipInfo = false;

            if (col.comment) {
                const safeComment = col.comment.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
                tooltipHTML += `<div style='color:var(--tooltip-text-secondary); margin-bottom:4px;'>${safeComment}</div>`;
                hasTooltipInfo = true;
            }

            if (isFiltered) {
                const safeFilterTerm = state.filters[col.id].replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                tooltipHTML += `<div style='color:var(--accent-color); border-top:1px solid rgba(150,150,150,0.2); padding-top:4px;'><b>${I18n.t('adv_render.active_filter_label')}</b> ${safeFilterTerm}</div>`;
                hasTooltipInfo = true;
            }

            const tooltipAttr = hasTooltipInfo ? `data-tooltip="${tooltipHTML}"` : '';
            const commentIcon = col.comment ? `<span style="opacity:0.5; margin-left:4px; display:inline-flex; align-items:center;">${Icons.info}</span>` : '';

            const isReadonlySystemCol = isSysDB && col.id === 'sys_c_note';
            const pointerStyle = isEdit && !isReadonlySystemCol ? 'cursor:pointer;' : 'cursor:default;';

            const clickEvent = isEdit && !isReadonlySystemCol 
                ? `onclick="AdvancedTable.onThClick(event, '${tableId}', '${col.id}')" ondblclick="AdvancedTable.onThDblClick(event, '${tableId}', '${col.id}')"` 
                : `ondblclick="AdvancedTable.onThDblClick(event, '${tableId}', '${col.id}')"`;

            const dragAttrs = isEdit 
                ? `draggable="true" 
                   ondragstart="AdvancedTable.onColDragStart(event, '${tableId}', '${col.id}')" 
                   ondragenter="AdvancedTable.onColDragEnter(event)"
                   ondragover="AdvancedTable.onColDragOver(event)" 
                   ondragleave="AdvancedTable.onColDragLeave(event)" 
                   ondrop="AdvancedTable.onColDrop(event, '${tableId}', '${col.id}')"` 
                : '';

            html += `<th id="adv-th-${tableId}-${col.id}" style="width: ${col.width}px; ${pointerStyle} ${thStyleOverrides}" data-col="${col.id}" ${clickEvent} ${dragAttrs} ${tooltipAttr}>
                        <div class="adv-th-content">
                            <span style="display:flex; align-items:center; gap:5px;"><span style="display:inline-flex;">${icon}</span> ${safeColName} ${commentIcon} ${filterIconHtml}</span>
                            <span>${sortIndicator}</span>
                        </div>
                        ${isEdit ? `<div class="adv-col-resizer" onmousedown="AdvancedTable.startResize(event, '${tableId}', '${col.id}')"></div>` : ''}
                     </th>`;
        });

        let lastColWidth = (isEdit && hasHiddenCols) ? 60 : 40;
        let lastColIcon = '';
        
        if (isEdit) {
            if (state.isLinkedView) {
                lastColIcon = `<button class="adv-add-btn" style="padding:4px; margin:0 auto; display:flex; align-items:center; justify-content:center; color:var(--accent-color);" title="${I18n.t('adv_render.go_to_orig_db_structure')}" onclick="UI.jumpToWidget('${state.sourceTableId}')">${Icons.tableDatabase}</button>`;
            } else {
                lastColIcon = `<button class="adv-add-btn" style="padding:4px; margin:0 auto; display:flex; align-items:center; justify-content:center;" onclick="AdvancedTableColumnMenus.openAddColumnMenu(event, '${tableId}')">${Icons.plus}</button>`;
            }
        }
        
        html += `<th id="adv-th-add-${tableId}" style="width: ${lastColWidth}px; text-align:center; padding:0; vertical-align:middle;">${lastColIcon}</th></tr></thead><tbody>`;

        if (pagedRows.length === 0) {
            const totalStoredRowsCount = state.rows ? state.rows.length : 0;
            if (totalStoredRowsCount > 0 && hasActiveFilterOrQuick) {
                const noMatchesMsg = I18n.t('adv_render.no_filter_matches', { total: totalStoredRowsCount });
                const clearBtnLabel = I18n.t('adv_render.clear_filters_btn');

                html += `<tr><td colspan="${visibleCols.length + 1}" style="text-align:center; color:var(--text-secondary); padding:25px 15px;">
                    <div style="display:flex; flex-direction:column; align-items:center; gap:8px;">
                        <span>${noMatchesMsg}</span>
                        <button class="btn" style="padding:4px 12px; font-size:0.8rem; border-color:var(--accent-color); color:var(--accent-color); cursor:pointer;" onclick="event.stopPropagation(); AdvancedTable.clearTableFiltersAndSearch('${tableId}')">
                            ${clearBtnLabel}
                        </button>
                    </div>
                </td></tr>`;
            } else {
                html += `<tr><td colspan="${visibleCols.length + 1}" style="text-align:center; color:var(--text-secondary); padding:20px;">${I18n.t('adv_render.no_results')}</td></tr>`;
            }
        } else {
            pagedRows.forEach(row => {
                
                let rowColorClass = row.color && row.color !== 'none' ? row.color : '';
                let rowOpacity = row.opacity !== undefined ? row.opacity : '100';
                const cellStyles = {};
                let rowRuleMatched = false;

                if (state.conditionalColors && state.conditionalColors.length > 0) {
                    for (const rule of state.conditionalColors) {
                        if (!rule.active || !rule.conditions || rule.conditions.length === 0) continue;
                        
                        const isCellScope = rule.targetScope === 'cell';
                        const targetColId = rule.targetColId;

                        // Se una regola per riga ha già trovato corrispondenza, salta le successive per riga;
                        // per le celle, salta se quella specifica cella ha già una regola applicata
                        if (!isCellScope && rowRuleMatched) continue;
                        if (isCellScope && (!targetColId || cellStyles[targetColId])) continue;

                        let allMatch = true;
                        for (const cond of rule.conditions) {
                            const colDef = state.columns.find(c => c.id === cond.colId);
                            if (!colDef) { allMatch = false; break; }

                            let cellVal = row.virtualCells[cond.colId];
                            let targetVal = cond.value;

                            if (typeof targetVal === 'string' && targetVal.startsWith('=')) {
                                targetVal = AdvancedTable.evaluateFormula(targetVal.substring(1), row, state.columns, tableId, state.title, row.virtualCells);
                            }

                            if (!LogicEngine.evaluateCondition(cond.operator, targetVal, cellVal, null, colDef, { mode: cond.dateMode, shift: cond.dateShift })) {
                                allMatch = false;
                                break;
                            }
                        }
                        
                        if (allMatch) {
                            let ruleColorClass = rule.color && rule.color !== 'none' ? rule.color : '';
                            
                            let opVal = rule.opacity !== undefined ? rule.opacity : '100';
                            if (rule.opacityType === 'formula') {
                                opVal = AdvancedTable.evaluateFormula(opVal, row, state.columns, tableId, state.title, row.virtualCells);
                            } else if (typeof opVal === 'string' && opVal.startsWith('=')) {
                                opVal = AdvancedTable.evaluateFormula(opVal.substring(1), row, state.columns, tableId, state.title, row.virtualCells);
                            }

                            let pOp = parseFloat(opVal);
                            if (isNaN(pOp)) pOp = 100;
                            pOp = Math.max(0, Math.min(100, pOp));

                            if (isCellScope && targetColId) {
                                let cellBgStyle = '';
                                if (ruleColorClass && pOp < 100) {
                                    cellBgStyle = `background-color: color-mix(in srgb, var(--${ruleColorClass}) ${pOp}%, transparent) !important;`;
                                    ruleColorClass = '';
                                } else if (ruleColorClass) {
                                    cellBgStyle = `background-color: var(--${ruleColorClass}) !important;`;
                                }
                                cellStyles[targetColId] = { colorClass: ruleColorClass, inlineBgStyle: cellBgStyle };
                            } else if (!rowRuleMatched) {
                                rowColorClass = ruleColorClass;
                                rowOpacity = opVal;
                                rowRuleMatched = true;
                            }
                        }
                    }
                }

                if (typeof rowOpacity === 'string' && rowOpacity.startsWith('=')) {
                    rowOpacity = AdvancedTable.evaluateFormula(rowOpacity.substring(1), row, state.columns, tableId, state.title, row.virtualCells);
                }

                let pOp = parseFloat(rowOpacity);
                if (isNaN(pOp)) pOp = 100;
                pOp = Math.max(0, Math.min(100, pOp));

                let inlineBgStyle = '';
                if (rowColorClass && pOp < 100) {
                    inlineBgStyle = `background-color: color-mix(in srgb, var(--${rowColorClass}) ${pOp}%, transparent) !important;`;
                    rowColorClass = ''; 
                }

                const isRowSelected = state.selectedRows && state.selectedRows.includes(row.id);
                const selectedClass = isRowSelected ? 'adv-row-selected' : '';
                const dblClickEvent = isEdit ? `ondblclick="AdvancedTable.openRecordView('${tableId}', '${row.id}')"` : '';
                
                html += `<tr class="${rowColorClass} ${selectedClass}" data-row-id="${row.id}" ${dblClickEvent} style="${inlineBgStyle}">`;

                visibleCols.forEach(col => {
                    const val = row.virtualCells[col.id] !== undefined ? row.virtualCells[col.id] : '';
                    const safeColName = String(col.name || '').replace(/"/g, '&quot;');
                    
                    // FORMATTAZIONE CELL-LEVEL DEDICATA
                    const cellStyleObj = cellStyles[col.id];
                    const cellColorClass = cellStyleObj ? (cellStyleObj.colorClass || '') : '';
                    const cellInlineBg = cellStyleObj ? (cellStyleObj.inlineBgStyle || '') : '';

                    html += `<td class="${cellColorClass}" style="width: ${col.width}px; max-width: ${col.width}px; ${cellInlineBg}" data-col-name="${safeColName}">${AdvancedTable.renderCell(tableId, row, col, val, state, isEdit)}</td>`;
                });

                let actionCell = `<button class="adv-icon-btn" title="${I18n.t('adv_render.options')}" onclick="AdvancedTable.openRecordView('${tableId}', '${row.id}')" style="padding:2px; color:currentColor;">${Icons.recordView}</button>`;
                html += `<td class="adv-action-cell"><div class="adv-action-cell-content">${actionCell}</div></td></tr>`;
            });
        }
        html += `</tbody></table></div>`;

        // FOOTER CONTROLS CON STATUS BAR CONTEGGIO RECORD
        const totalStoredRows = state.rows ? state.rows.length : 0;
        const totalFilteredRows = totalRows;
        const formattedStored = String(totalStoredRows).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
        const formattedFiltered = String(totalFilteredRows).replace(/\B(?=(\d{3})+(?!\d))/g, ".");

        const recordCountHtml = (totalFilteredRows < totalStoredRows)
            ? `<span class="adv-table-count-label" style="font-variant-numeric:tabular-nums; display:inline-flex; align-items:center;" title="Filtro o ricerca attiva"><b style="color:var(--accent-color); margin-right:3px;">${formattedFiltered}</b> di ${formattedStored} record</span>`
            : `<span class="adv-table-count-label" style="font-variant-numeric:tabular-nums; display:inline-flex; align-items:center;">${formattedStored} ${totalStoredRows === 1 ? 'record' : 'record'}</span>`;

        // DETERMINAZIONE LOGICA VISIBILITÀ DEL FOOTER:
        // 1. Footer completo: se hideFooterControls è false (mostra pulsante nuova riga, contatore e paginazione).
        // 2. Footer compatto (solo navigazione): se hideFooterControls è true MA totalPages > 1 (sfogliare i record è essenziale per non perdere dati di vista).
        // 3. Nessun footer: se hideFooterControls è true e tutti i record entrano nell'unica pagina (totalPages <= 1).
        const showFullFooter = !state.hideFooterControls && (isEdit || totalPages > 1 || totalStoredRows > 0);
        const showCompactNavigationFooter = state.hideFooterControls && totalPages > 1;

        if (showFullFooter || showCompactNavigationFooter) {
            html += `<div class="adv-table-footer-controls">`;
            html += `<div class="adv-footer-left" style="align-items:center; gap:6px; flex-wrap:wrap;">`;
            
            if (showFullFooter) {
                if (isEdit && !isSysDB) {
                    html += `<button class="adv-add-btn" onclick="AdvancedTable.addRow(event, '${tableId}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.plus} ${I18n.t('table.new_row')}</span></button>`;
                    html += recordCountHtml;
                    
                    if (state.selectedRows && state.selectedRows.length > 0) {
                        html += `<span style="width:1px; height:14px; background:var(--border-color); margin:0 2px; display:inline-block;"></span>`;

                        const allVisibleSelected = pagedRows.length > 0 && pagedRows.every(r => state.selectedRows.includes(r.id));
                        if (!allVisibleSelected) {
                            html += `<button class="adv-add-btn" title="${I18n.t('table.select_all_visible_tooltip')}" onclick="AdvancedTable.selectAllVisibleRows('${tableId}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.checkSquare} ${I18n.t('table.select_all_visible')}</span></button>`;
                        }

                        html += `<button class="adv-add-btn" title="${I18n.t('table.cancel_selection_tooltip')}" onclick="AdvancedTable.clearSelectedRows('${tableId}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.close} ${I18n.t('table.cancel_selection_btn')}</span></button>`;

                        const delTitle = state.selectedRows.length === 1 
                            ? I18n.t('table.delete_selected_tooltip_single') 
                            : I18n.t('table.delete_selected_tooltip_plural', { count: state.selectedRows.length });
                        const btnLabel = I18n.t('table.delete_selected_btn', { count: state.selectedRows.length });
                        html += `<button class="adv-add-btn danger" title="${delTitle}" onclick="AdvancedTable.deleteSelectedRows('${tableId}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.trash} ${btnLabel}</span></button>`;
                    }
                } else if (!isSysDB) {
                    html += recordCountHtml;
                } else if (isSysDB) {
                    html += `<div style="font-size:0.75rem; color:var(--text-secondary); opacity:0.7; padding:4px;">${I18n.t('adv_render.sys_db_rows_info')}</div>`;
                }
            } else {
                // Modalità compatta: preserva il contatore per informare l'utente del volume complessivo,
                // senza aggiungere pulsanti di creazione riga o azioni invasive.
                if (!isSysDB) {
                    html += recordCountHtml;
                }
            }

            html += `</div><div class="adv-footer-right">`;

            let prevDisabled = (currentPage === 1) ? 'opacity:0.3; pointer-events:none;' : ``;
            let nextDisabled = (currentPage >= totalPages) ? 'opacity:0.3; pointer-events:none;' : ``;
            html += `<button class="adv-add-btn" style="padding:4px 8px; ${prevDisabled}" onclick="AdvancedTable.changePage('${tableId}', -1)">${Icons.chevronLeft}</button>
                     <div id="adv-page-btn-${tableId}" class="adv-add-btn" style="cursor:${isEdit ? 'pointer' : 'default'}; margin:0; font-weight:normal;" ${isEdit ? `onclick="AdvancedTable.togglePageSizeMenu(event, '${tableId}')"` : ''}>${I18n.t('table.page_info', { current: currentPage, total: totalPages })}</div>
                     <button class="adv-add-btn" style="padding:4px 8px; ${nextDisabled}" onclick="AdvancedTable.changePage('${tableId}', 1)">${Icons.chevronRight}</button>`;
            html += `</div></div>`;
        }

        bodyContainer.innerHTML = html;

        if (isEdit && typeof AdvancedTable.attachCellEvents !== 'undefined') {
            AdvancedTable.attachCellEvents(bodyContainer, tableId);
        }

        if (prevScrollX > 0 || prevScrollY > 0) {
            const newScroll = bodyContainer.querySelector('.adv-scroll-container');
            if (newScroll) {
                newScroll.scrollLeft = prevScrollX;
                newScroll.scrollTop = prevScrollY;
            }
        }

        const scrollBox = bodyContainer.querySelector('.adv-scroll-container');
        if (scrollBox) {
            scrollBox.addEventListener('scroll', () => {
                if (typeof AdvancedTable.updateFloatingHeader === 'function') {
                    AdvancedTable.updateFloatingHeader();
                }
            });
        }
    },

    attachCellEvents: (wrapper, tableId) => {
        // Intercettazione Invio e Ctrl+A sul Titolo del Database
        const parentShell = wrapper.closest('.adv-widget-shell, .adv-table-wrapper') || wrapper;
        const titleEl = parentShell.querySelector('.adv-table-title');
        if (titleEl) {
            titleEl.addEventListener('keydown', (e) => {
                if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
                    e.preventDefault();
                    e.stopPropagation();
                    const sel = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(titleEl);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    return;
                }
                if (e.key === 'Enter') {
                    e.preventDefault();
                    titleEl.blur();
                }
            });
        }

        // Celle di Testo: Intercettazione Ctrl+A / Cmd+A isolata per non selezionare la pagina intera
        wrapper.querySelectorAll('.adv-cell-text[contenteditable="true"]').forEach(el => {
            el.addEventListener('dblclick', e => e.stopPropagation());
            el.addEventListener('keydown', e => {
                if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
                    e.preventDefault();
                    e.stopPropagation();
                    const sel = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(el);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    return;
                }

                e.stopPropagation();
                if (e.key === 'Enter') {
                    if (e.ctrlKey || e.metaKey || e.shiftKey) {
                        e.preventDefault();
                        const rowId = el.getAttribute('data-row');
                        const colId = el.getAttribute('data-col');
                        if (!rowId || !colId) return;

                        let caretPos = 0;
                        const sel = window.getSelection();
                        if (sel.rangeCount > 0) {
                            const range = sel.getRangeAt(0);
                            const preRange = range.cloneRange();
                            preRange.selectNodeContents(el);
                            preRange.setEnd(range.startContainer, range.startOffset);
                            caretPos = preRange.toString().length;
                        }

                        const curText = el.innerText || '';
                        const newText = curText.substring(0, caretPos) + '\n' + curText.substring(caretPos);

                        AdvancedTable.updateData(tableId, rowId, colId, newText);
                        AdvancedTable.openLongTextModal(tableId, rowId, colId, caretPos + 1);
                    } else {
                        e.preventDefault();
                        el.blur();
                    }
                }
            });
            el.addEventListener('blur', (e) => {
                AdvancedTable.updateData(tableId, e.target.getAttribute('data-row'), e.target.getAttribute('data-col'), e.target.innerText);
            });
        });
        
        // Checkbox
        wrapper.querySelectorAll('.adv-cell-checkbox input:not([disabled])').forEach(el => {
            if (el.closest('.adv-action-cell')) return;
            el.addEventListener('dblclick', e => e.stopPropagation());
            el.addEventListener('change', (e) => {
                AdvancedTable.updateData(tableId, e.target.getAttribute('data-row'), e.target.getAttribute('data-col'), e.target.checked);
            });
        });
        
        // Date e Campi Numerici: Intercettazione Ctrl+A / Cmd+A isolata all'input attivo
        wrapper.querySelectorAll('.adv-cell-date input:not([readonly]), .adv-number-input:not([readonly])').forEach(el => {
            el.addEventListener('dblclick', e => e.stopPropagation());
            el.addEventListener('keydown', e => {
                if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
                    e.preventDefault();
                    e.stopPropagation();
                    el.select();
                    return;
                }

                e.stopPropagation();
                if (e.key === 'Enter') {
                    e.preventDefault();
                    el.blur();
                }
            });
            el.addEventListener('blur', (e) => {
                setTimeout(() => {
                    if (!e.target.parentNode.closest('.adv-cell-date') || e.target.parentNode.children.length === 1) {
                        let valToSave = e.target.value;
                        if (e.target.classList.contains('adv-number-input')) {
                            let raw = e.target.getAttribute('data-raw-value');
                            if (raw === null || raw === '') {
                                valToSave = '';
                            } else {
                                let parsed = parseFloat(String(raw).replace(',', '.'));
                                valToSave = isNaN(parsed) ? '' : parsed;
                            }
                        }
                        AdvancedTable.updateData(tableId, e.target.getAttribute('data-row'), e.target.getAttribute('data-col'), valToSave);
                    }
                }, 0);
            });
        });

        const tbody = wrapper.querySelector('.adv-table tbody');
        const globalSelector = document.getElementById('adv-global-row-selector');
        
        if (tbody && globalSelector) {
            tbody.addEventListener('mouseover', (e) => {
                const state = AdvancedTable.getState(tableId);
                if (!state || state.hideFooterControls || state.isPivot) {
                    globalSelector.classList.remove('visible');
                    return;
                }

                const tr = e.target.closest('tr');
                if (!tr) return;
                
                if (e.target === tbody) { globalSelector.classList.remove('visible'); return; }

                const rowId = tr.getAttribute('data-row-id');
                if (!rowId) return;

                const trRect = tr.getBoundingClientRect();
                
                const scrollContainer = document.getElementById('editorScrollContent');
                if (scrollContainer) {
                    const scrollRect = scrollContainer.getBoundingClientRect();
                    if (trRect.top < scrollRect.top || trRect.bottom > scrollRect.bottom) {
                        globalSelector.classList.remove('visible');
                        return;
                    }
                }

                const widgetWrapper = document.getElementById(tableId);
                const wrapperRect = widgetWrapper.getBoundingClientRect();

                globalSelector.style.top = (trRect.top + (trRect.height / 2) - 12) + 'px';
                globalSelector.style.left = (wrapperRect.left - 20) + 'px'; 

                const isSelected = tr.classList.contains('adv-row-selected');
                const cb = globalSelector.querySelector('input');
                if (cb) cb.checked = isSelected;
                
                if (isSelected) globalSelector.classList.add('selected');
                else globalSelector.classList.remove('selected');
                
                globalSelector.setAttribute('data-target-table', tableId);
                globalSelector.setAttribute('data-target-row', rowId);
                globalSelector.classList.add('visible');
            });

            wrapper.addEventListener('mouseleave', (e) => {
                if (e.relatedTarget !== globalSelector && !globalSelector.contains(e.relatedTarget)) {
                    globalSelector.classList.remove('visible');
                }
            });
        }
    }
});