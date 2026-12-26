/**
 * AdvancedTableBoard.js
 * Modulo Kanban (Bacheca Trello-style) e selettore viste per Tabelle Database.
 * Attivazione diretta WBS a click singolo per ogni auto-relazione.
 * Apertura Workflow Studio con selezione esplicita della relazione se multiple.
 * Lazy Rendering Incrementale per Colonna (Pulsante "Mostra altri 30 di [totale]").
 * Protegge le prestazioni del browser con migliaia di record e mantiene intatta la posizione di scroll.
 * Ricalcolo dinamico ad ogni ciclo di render per riflettere tempestivamente le modifiche delle relazioni.
 * FEAT AUTOINCREMENT: Generazione progressiva dell'ID per nuove schede aggiunte da bacheca.
 * FIX DRAG BUBBLING & GHOST IMAGE: Isolata la propagazione di dragstart/drop e pre-caricata l'immagine vuota
 * a livello di modulo per impedire la doppia immagine nativa fin dal primo trascinamento.
 * FEAT COMPACT EMPTY COLUMNS: Le colonne con 0 record utilizzano la classe adv-board-col-empty (200px) per ottimizzare lo spazio orizzontale.
 * FEAT VIEW MENU UX: Promozione diretta al primo livello delle colonne Data prive di Data di Fine (Calendario diretto,
 * inclusi campi automatici Data Creazione e Ultima Modifica) e raggruppamento delle viste non ancora disponibili
 * nel sottomenu finale "Altre viste..." con scorciatoie azionabili.
 * FEAT TINTED KANBAN COLUMNS: Ereditarietà cromatica tenue su colonne, header e bordi in base al colore dell'opzione Select.
 * FEAT VIEW BUTTON LABEL: Il pulsante Vista mostra il nome del campo di raggruppamento selezionato abbinato all'icona Bacheca.
 * FIX ADDCARD ASYNC AUTOMATIONS: addCard resa asincrona con await su AdvancedAutomations.evaluate, triggerCrossDB, risoluzione realTableId e aggiornamento viste dipendenti.
 */

const AdvancedBoard = {
    draggedCardRowId: null,
    draggedFromTableId: null,
    ghostElement: null,
    dragOffsetX: 0,
    dragOffsetY: 0,
    _columnLimits: {},
    _emptyDragImg: (() => {
        const img = new Image();
        img.src = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
        return img;
    })(),

    openViewMenu: (e, tableId) => {
        if (e) e.stopPropagation();
        
        let state = AdvancedTable.getState(tableId);
        if (!state) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const isCited = tableId.includes('_cited_');
        const isSysDB = realTableId === 'SYS_PROPERTIES_DB';
        const canCreateMissingCol = AppState.isEditMode && !isCited && !isSysDB && !state.isLinkedView;

        const selectCols = state.columns.filter(c => c.type === 'select');
        const dateCols = state.columns.filter(c => ['date', 'datetime', 'created_time', 'last_edited_time'].includes(c.type));
        const timelineDateCols = dateCols.filter(c => (c.type === 'date' || c.type === 'datetime') && c.hasEndDate);
        
        // Cerca tutte le colonne di auto-relazione (puntano alla tabella stessa)
        const selfRelCols = (state.columns || []).filter(c => c.type === 'relation' && (c.targetTableId === tableId || c.targetTableId === realTableId));

        const chk = '<span style="color:var(--accent-color); font-weight:bold; float:right; margin-left:10px;">✓</span>';

        const menuItems = [
            { type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-bottom:2px;">${I18n.t('adv_board.select_view_title')}</div>` },
            { 
                icon: Icons.viewList, 
                label: I18n.t('adv_board.view_table') + ((state.viewType === 'table' || !state.viewType) ? chk : ''), 
                onClick: () => AdvancedBoard.setView(tableId, 'table') 
            }
        ];

        // Sezione Vista ad Albero (WBS) - mostrata nel menu principale solo se disponibile
        if (selfRelCols.length > 0) {
            menuItems.push({ type: 'divider' });
            menuItems.push({ type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-top:2px; margin-bottom:2px;">${I18n.t('adv_board.tree_wbs_title')}</div>` });

            // Click diretto sul campo per attivare la WBS corrispondente
            selfRelCols.forEach(c => {
                const isTreeActive = state.viewType === 'tree' && state.treeRelationColId === c.id;
                menuItems.push({
                    icon: Icons.treeNode,
                    label: c.name + (isTreeActive ? chk : ''),
                    onClick: () => {
                        if (typeof AdvancedTree !== 'undefined') {
                            AdvancedTree.setView(tableId, c.id);
                        }
                    }
                });
            });

            // Lancio Workflow Studio: diretto se c'è 1 sola relazione, con sottomenù di scelta se ve ne sono multiple
            if (selfRelCols.length === 1) {
                menuItems.push({
                    icon: Icons.data || Icons.tablePivot,
                    label: I18n.t('adv_board.open_workflow_studio'),
                    onClick: () => {
                        AdvancedBoard.openInWorkflowStudio(tableId, selfRelCols[0].id);
                    }
                });
            } else {
                menuItems.push({
                    icon: Icons.data || Icons.tablePivot,
                    label: I18n.t('adv_board.open_workflow_studio'),
                    type: 'submenu',
                    items: selfRelCols.map(c => ({
                        icon: Icons.relation || Icons.link,
                        label: c.name,
                        onClick: () => {
                            AdvancedBoard.openInWorkflowStudio(tableId, c.id);
                        }
                    }))
                });
            }
        }

        // Sezione Bacheca (Kanban) - mostrata nel menu principale solo se disponibile
        if (selectCols.length > 0) {
            menuItems.push({ type: 'divider' });
            menuItems.push({ type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-top:2px; margin-bottom:2px;">${I18n.t('adv_board.board_group_title')}</div>` });

            selectCols.forEach(c => {
                const isActive = state.viewType === 'board' && state.boardGroupBy === c.id;
                menuItems.push({
                    icon: Icons.viewBoard,
                    label: c.name + (isActive ? chk : ''),
                    onClick: () => AdvancedBoard.setView(tableId, 'board', c.id, null, null)
                });
            });
        }

        // Sezione Viste Temporali - mostrata nel menu principale solo se disponibile
        if (dateCols.length > 0) {
            menuItems.push({ type: 'divider' });
            menuItems.push({ type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-top:2px; margin-bottom:2px;">${I18n.t('adv_board.time_views_title')}</div>` });

            dateCols.forEach(c => {
                const isCalActive = state.viewType === 'calendar' && state.calendarDateCol === c.id;
                const isTlActive = state.viewType === 'timeline' && state.timelineDateCol === c.id;

                if ((c.type === 'date' || c.type === 'datetime') && c.hasEndDate) {
                    const timeSubMenu = [
                        { icon: Icons.viewCalendar, label: I18n.t('adv_board.calendar_view') + (isCalActive ? chk : ''), onClick: () => AdvancedBoard.setView(tableId, 'calendar', null, null, c.id) },
                        { icon: Icons.viewTimeline, label: I18n.t('adv_board.timeline_view') + (isTlActive ? chk : ''), onClick: () => AdvancedBoard.setView(tableId, 'timeline', null, c.id, null) }
                    ];

                    menuItems.push({
                        icon: Icons.time,
                        label: c.name,
                        type: 'submenu',
                        items: timeSubMenu
                    });
                } else {
                    // Solo Calendario disponibile: promozione diretta al menu principale con icona Calendario
                    menuItems.push({
                        icon: Icons.viewCalendar,
                        label: c.name + (isCalActive ? chk : ''),
                        onClick: () => AdvancedBoard.setView(tableId, 'calendar', null, null, c.id)
                    });
                }
            });
        }

        // Costruzione sottomenu compatto per tutte le viste non ancora disponibili
        const buildUnavailableItem = (icon, title, subtitle, missingType) => {
            const safeTitle = UI.escapeHTML(title);
            const safeSub = UI.escapeHTML(subtitle);
            const actionHint = canCreateMissingCol ? UI.escapeHTML(I18n.t('adv_board.click_to_create_col')) : '';

            return {
                icon: icon,
                title: actionHint,
                label: `
                    <div style="display:flex; flex-direction:column; gap:2px; min-width:170px; max-width:250px; ${canCreateMissingCol ? '' : 'opacity:0.7;'}">
                        <span style="font-weight:500; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${safeTitle}</span>
                        <span style="font-size:0.7rem; color:var(--text-secondary); opacity:0.85; white-space:normal; line-height:1.25;">${safeSub}</span>
                    </div>
                `,
                onClick: canCreateMissingCol ? () => AdvancedBoard.activateMissingViewField(tableId, missingType) : undefined
            };
        };

        const unavailableViews = [];

        if (selectCols.length === 0) {
            unavailableViews.push(buildUnavailableItem(
                Icons.viewBoard,
                I18n.t('table.view_board'),
                I18n.t('adv_board.no_select_column'),
                'board'
            ));
        }

        if (dateCols.length === 0) {
            unavailableViews.push(buildUnavailableItem(
                Icons.viewCalendar,
                I18n.t('adv_board.calendar_view'),
                I18n.t('adv_board.no_date_column'),
                'calendar'
            ));
        }

        if (timelineDateCols.length === 0) {
            unavailableViews.push(buildUnavailableItem(
                Icons.viewTimeline,
                I18n.t('adv_board.timeline_view'),
                I18n.t('adv_board.no_timeline_end_date'),
                'timeline'
            ));
        }

        if (selfRelCols.length === 0) {
            unavailableViews.push(buildUnavailableItem(
                Icons.treeNode,
                I18n.t('adv_board.tree_wbs_title'),
                I18n.t('adv_board.no_self_relation'),
                'tree'
            ));
        }

        if (unavailableViews.length > 0) {
            menuItems.push({ type: 'divider' });
            menuItems.push({
                icon: canCreateMissingCol ? Icons.plus : Icons.info,
                label: I18n.t('adv_board.other_views_unavailable'),
                type: 'submenu',
                items: unavailableViews
            });
        }

        const anchorId = e && e.currentTarget ? e.currentTarget.id : `adv-view-btn-${tableId}`;
        UI.Menu.buildContextMenu(anchorId, menuItems);
    },

    activateMissingViewField: (tableId, missingType) => {
        if (!AppState.isEditMode || !tableId) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        if (!realTableId || realTableId === 'SYS_PROPERTIES_DB') return;

        let state = AdvancedTable.getState(tableId);
        let realState = AdvancedTable.getState(realTableId);
        if (!state || !realState || state.isLinkedView || state.isPivot) return;

        // Passa preventivamente alla vista Tabella affinché la nuova colonna sia subito visibile e configurabile
        if (state.viewType && state.viewType !== 'table') {
            state.viewType = 'table';
            AdvancedTable.setState(tableId, state);
            AdvancedTable.renderTable(tableId);
        }

        if (missingType === 'board') {
            AdvancedTable.addColumn(tableId, 'select');
            return;
        }

        if (missingType === 'calendar') {
            AdvancedTable.addColumn(tableId, 'date');
            return;
        }

        if (missingType === 'timeline') {
            AdvancedTable.addColumn(tableId, 'date');
            const updatedState = AdvancedTable.getState(realTableId);
            const lastCol = updatedState && updatedState.columns ? updatedState.columns[updatedState.columns.length - 1] : null;
            if (lastCol && lastCol.type === 'date') {
                lastCol.hasEndDate = true;
                AdvancedTable.setState(realTableId, updatedState);
                AdvancedTable.updateDependentViews(realTableId);
                Store.triggerAutoSave();
            }
            return;
        }

        if (missingType === 'tree') {
            const newColId = 'c_' + Store.generateId();
            const firstCol = realState.columns[0];
            const newCol = {
                id: newColId,
                name: I18n.t('adv_col_menu.type_relation'),
                type: 'relation',
                width: 150,
                targetTableId: realTableId,
                targetColId: firstCol ? firstCol.id : 'c_1',
                treeDirection: 'children'
            };

            realState.columns.push(newCol);
            (realState.rows || []).forEach(r => {
                r.cells[newColId] = [];
                if (r.virtualCells) r.virtualCells[newColId] = [];
            });

            AdvancedTable.setState(realTableId, realState);
            AdvancedTable.updateDependentViews(realTableId);
            Store.triggerAutoSave();
            AdvancedTable.closeDropdowns(true);

            setTimeout(() => {
                if (typeof AdvancedTableColumnMenus === 'undefined') return;
                const targetAnchorId = document.getElementById(`adv-th-${tableId}-${newColId}`)
                    ? `adv-th-${tableId}-${newColId}`
                    : `adv-th-add-${tableId}`;
                if (document.getElementById(targetAnchorId)) {
                    AdvancedTableColumnMenus.openColMenu(null, tableId, newColId, true, targetAnchorId);
                }
            }, 30);
        }
    },

    openInWorkflowStudio: (tableId, relColId) => {
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        
        // Salva le modifiche pendenti su disco in VanillaDesk prima dell'apertura
        if (typeof Store !== 'undefined' && Store.isDirty && AppState.workspaceHandle) {
            Store.saveToFile();
        }

        const hash = `db=${encodeURIComponent(realTableId)}&rel=${encodeURIComponent(relColId)}`;
        const targetUrl = `workflow/index.html#${hash}`;

        window.open(targetUrl, 'VanillaDeskWorkflow');
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
    },

    setView: (tableId, type, groupColId = null, timelineDateColId = null, calendarDateColId = null) => {
        let state = AdvancedTable.getState(tableId);
        state.viewType = type;
        if (groupColId) state.boardGroupBy = groupColId;
        if (timelineDateColId) state.timelineDateCol = timelineDateColId;
        if (calendarDateColId) state.calendarDateCol = calendarDateColId;

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        UI.Menu.closeAll(true);
        AdvancedTable.renderTable(tableId);
    },

    loadMoreCards: (e, tableId, colValue, step = 30) => {
        if (e) e.stopPropagation();
        AdvancedBoard._columnLimits = AdvancedBoard._columnLimits || {};
        const key = `${tableId}_${colValue}`;
        const currentLimit = AdvancedBoard._columnLimits[key] || 30;
        AdvancedBoard._columnLimits[key] = currentLimit + step;
        AdvancedTable.renderTable(tableId);
    },

    render: (tableId, wrapper, state) => {
        const groupColId = state.boardGroupBy;
        const groupCol = state.columns.find(c => c.id === groupColId);

        if (!groupCol || groupCol.type !== 'select') {
            state.viewType = 'table';
            AdvancedTable.setState(tableId, state);
            return AdvancedTable._renderAsTable(wrapper, state, tableId);
        }

        const isCited = tableId.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;

        let bodyContainer = wrapper.querySelector('.widget-body');
        if (!bodyContainer) {
            wrapper.innerHTML = `
                <div class="widget-header adv-table-header">
                    <span class="widget-drag-handle adv-drag-handle" title="Trascina per spostare" draggable="true" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dragHandle}</span>
                    <span class="widget-options-btn adv-drag-handle" title="${I18n.t('menu.configure')}" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dotsVertical}</span>
                    <span class="widget-icon" style="display:inline-flex;"></span>
                    <span class="widget-title adv-table-title" contenteditable="${isEdit ? 'true' : 'false'}" style="flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 50px;">${I18n.t('common.loading')}</span>
                    <div class="widget-tools adv-tools" style="flex-shrink: 0;"></div>
                </div>
                <div class="widget-body"></div>
            `;
            bodyContainer = wrapper.querySelector('.widget-body');
        }

        // Memorizza la posizione di scroll orizzontale della bacheca e verticale di ciascuna colonna
        let prevScrollX = 0;
        const existingScroll = bodyContainer.querySelector('.adv-scroll-container');
        if (existingScroll) prevScrollX = existingScroll.scrollLeft;

        const colScrollTops = {};
        bodyContainer.querySelectorAll('.adv-kanban-col').forEach(colEl => {
            const colVal = colEl.getAttribute('data-col-val');
            if (colVal !== null) {
                colScrollTops[colVal] = colEl.scrollTop;
            }
        });

        const hasFilter = state.filters && Object.keys(state.filters).some(k => state.filters[k].trim() !== '');
        const hasSort = state.sorts && state.sorts.length > 0;
        let hasActiveAuto = state.automations && state.automations.some(a => a.active);
        
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const isSysDB = realTableId === 'SYS_PROPERTIES_DB';

        if (typeof WidgetManager !== 'undefined') {
            const tools =[];
            const safeGroupColName = UI.escapeHTML(groupCol.name);
            tools.push({ id: `adv-view-btn-${tableId}`, icon: Icons.viewBoard, title: `${I18n.t('adv_board.select_view_title')} (${I18n.t('table.view_board')}: ${groupCol.name})`, label: `<span style="max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeGroupColName}</span>`, onClick: AdvancedBoard.openViewMenu });
            if (!state.isLinkedView && !isSysDB) {
                tools.push({ icon: Icons.lightning, active: hasActiveAuto, editOnly: true, title: I18n.t('table.automations'), onClick: AdvancedAutomations.openPanel });
            }

            // TOOL: RICERCA RAPIDA UNIVERSALE (FULL-TEXT OR)
            tools.push({ 
                id: `adv-search-btn-${tableId}`, 
                icon: Icons.search, 
                title: (typeof I18n !== 'undefined' && I18n.t('adv_search.title')), 
                active: !!state.showQuickSearch, 
                editOnly: false, 
                onClick: () => AdvancedTable.toggleQuickSearch(tableId) 
            });

            tools.push({ id: `adv-sort-btn-${tableId}`, icon: Icons.sort, title: I18n.t('table.sort'), active: hasSort, onClick: AdvancedTable.openSortMenu });
            tools.push({ id: `adv-filter-btn-${tableId}`, icon: Icons.filter, title: I18n.t('table.filter'), active: hasFilter, onClick: AdvancedTable.openFilterMenu });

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

        // RICALCOLO DINAMICO RIGHE VIRTUALI
        let viewRows = [];
        const renderCache = {};
        state.rows.forEach(r => {
            const vRow = AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);
            r.virtualCells = vRow.virtualCells;
            viewRows.push(vRow);
        });

        viewRows = AdvancedTable.filterRows(viewRows, state);
        viewRows = AdvancedTable.sortRows(viewRows, state);

        const options = state.selectOptions[groupColId] ||[];
        const columnsData =[];
        options.forEach(opt => columnsData.push({ name: opt, value: opt }));
        columnsData.push({ name: I18n.t('adv_board.without_status'), value: '' });

        const boardData = {};
        columnsData.forEach(c => boardData[c.value] =[]);

        viewRows.forEach(r => {
            let val = String(r.virtualCells[groupColId] || '').trim();
            if (boardData[val] !== undefined) boardData[val].push(r);
            else boardData[''].push(r);
        });

        let html = '';
        html += AdvancedTable.renderQuickSearchBar(tableId, state);
        html += `<div class="adv-scroll-container adv-board-container">`;

        const viewId = 'board_' + groupColId;
        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols :[];

        const allVisible = state.columns.filter(c => !c.hidden && !hiddenList.includes(c.id));
        const titleCol = allVisible.length > 0 ? allVisible[0] : state.columns[0];
        const propCols = allVisible.filter(c => c.id !== titleCol.id && c.id !== groupColId);
        const boardCellState = state.textClamp === 'auto' ? { ...state, textClamp: 4 } : state;

        AdvancedBoard._columnLimits = AdvancedBoard._columnLimits || {};

        columnsData.forEach(colData => {
            const totalInCol = boardData[colData.value].length;
            const colorClass = colData.value ? (state.selectColors[groupColId]?.[colData.value] || 'default-color') : '';
            const safeGrpName = String(colData.name || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const colLimitKey = `${tableId}_${colData.value}`;
            const currentLimit = AdvancedBoard._columnLimits[colLimitKey] || 30;

            const visibleCards = boardData[colData.value].slice(0, currentLimit);
            const hasMoreCards = totalInCol > currentLimit;
            const emptyColClass = totalInCol === 0 ? ' adv-board-col-empty' : '';

            // Tinta tenue su colonna, header e bordo quando l'opzione ha un colore assegnato
            const hasTintColor = colorClass && colorClass !== 'default-color';
            const colWrapperStyle = hasTintColor
                ? `style="background: color-mix(in srgb, var(--${colorClass}) 10%, var(--sidebar-bg)); border-color: color-mix(in srgb, var(--${colorClass}) 25%, var(--border-color));"`
                : '';
            const colHeaderStyle = hasTintColor
                ? `style="background: color-mix(in srgb, var(--${colorClass}) 22%, var(--sidebar-bg)); border-bottom-color: color-mix(in srgb, var(--${colorClass}) 30%, var(--border-color)); border-radius: 7px 7px 0 0;"`
                : '';

            html += `
                <div class="adv-board-col-wrapper${emptyColClass}" ${colWrapperStyle}>
                    <div class="adv-board-col-header" ${colHeaderStyle}>
                        ${colData.value ? `<span class="adv-select-pill ${colorClass}" style="margin:0;">${safeGrpName}</span>` : `<span style="font-weight:bold; color:var(--text-secondary); font-size:0.85rem;">${I18n.t('adv_board.without_status')}</span>`}
                        <span style="color:var(--text-secondary); font-size:0.75rem; opacity:0.7;">${totalInCol}</span>
                    </div>
                    
                    <div class="adv-kanban-col"
                         data-col-val="${colData.value.replace(/"/g, '&quot;')}"
                         ondragover="AdvancedBoard.onDragOver(event)"
                         ondragleave="AdvancedBoard.onDragLeave(event)"
                         ondrop="AdvancedBoard.onDrop(event, '${tableId}', '${colData.value.replace(/'/g, "\\'")}')">
            `;

            visibleCards.forEach(row => {
                let tVal = row.virtualCells[titleCol.id] || I18n.t('editor.untitled');
                if (titleCol.type === 'record_note') {
                    const noteObj = typeof Store !== 'undefined' ? Store.getNote(tVal) : null;
                    if (noteObj) tVal = noteObj.title || I18n.t('editor.untitled');
                }
                tVal = String(tVal).replace(/</g, '&lt;').replace(/>/g, '&gt;');

                html += `
                    <div class="adv-board-card" draggable="${isEdit ? 'true' : 'false'}" 
                         ondragstart="AdvancedBoard.onDragStart(event, '${row.id}', '${tableId}')"
                         ondragend="AdvancedBoard.onDragEnd(event)"
                         style="cursor:${isEdit ? 'grab' : 'pointer'};">
                        
                        <div class="adv-board-card-header">
                            <div class="adv-board-card-title">${tVal}</div>
                            <button class="adv-icon-btn" title="${I18n.t('adv_record.title_record')}" style="margin:0; padding:2px; color:currentColor;" onclick="event.stopPropagation(); AdvancedTable.openRecordView('${tableId}', '${row.id}')">${Icons.recordView}</button>
                        </div>

                        <div class="adv-board-card-props">
                `;

                propCols.forEach(pCol => {
                    let pVal = row.virtualCells[pCol.id];

                    if (pCol.type === 'created_time') pVal = row.createdAt;
                    if (pCol.type === 'last_edited_time') pVal = row.updatedAt;

                    if (pVal === '' || pVal === null || pVal === undefined || (Array.isArray(pVal) && pVal.length === 0)) return;

                    const rendered = AdvancedTable.renderCell(tableId, row, pCol, pVal, boardCellState, false);

                    let pValStr = '';
                    if (typeof pVal === 'string') pValStr = pVal;
                    if (typeof pVal === 'number') pValStr = String(pVal);
                    if (typeof pVal === 'object' && pVal !== null && pVal.start) pValStr = pVal.start;

                    let isLongText = (pCol.type === 'text' || pCol.type === 'url') && (pValStr.length > 30 || pValStr.includes('\n'));
                    let forceColumnLayout = isLongText;

                    const safePColName = String(pCol.name || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

                    if (forceColumnLayout) {
                        html += `
                            <div class="adv-board-prop-col">
                                <span class="adv-board-prop-label">${safePColName}</span>
                                <div class="adv-board-prop-val-col">${rendered}</div>
                            </div>
                        `;
                    } else {
                        html += `
                            <div class="adv-board-prop-row">
                                <span class="adv-board-prop-label">${safePColName}</span>
                                <div class="adv-board-prop-val-row">${rendered}</div>
                            </div>
                        `;
                    }
                });

                html += `</div></div>`;
            });

            // Pulsante "Mostra altri 30 di [totale]" per lazy rendering incrementale
            if (hasMoreCards) {
                const remaining = totalInCol - currentLimit;
                const nextBatch = Math.min(30, remaining);
                html += `
                    <button class="adv-add-btn" 
                            style="text-align:center; justify-content:center; margin-top:4px; margin-bottom:4px; font-weight:bold; border: 1px dashed var(--border-color); background: var(--bg-color); font-size:0.75rem;" 
                            onclick="AdvancedBoard.loadMoreCards(event, '${tableId}', '${colData.value.replace(/'/g, "\\'")}', 30)">
                        ${I18n.t('adv_board.load_more_cards', { batch: nextBatch, total: totalInCol, remaining: remaining })}
                    </button>
                `;
            }

            if (isEdit && !hasFilter && !isSysDB) {
                html += `<button class="adv-add-btn" style="text-align:left; justify-content:flex-start; margin-top:5px; opacity:0.6; flex-shrink:0;" onclick="AdvancedBoard.addCard(event, '${tableId}', '${colData.value.replace(/'/g, "\\'")}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.plus} ${I18n.t('adv_board.new_card')}</span></button>`;
            }

            html += `</div></div>`;
        });

        html += `</div>`;
        
        bodyContainer.innerHTML = html;

        // Ripristina lo scroll orizzontale generale della bacheca
        if (prevScrollX > 0) {
            const newScroll = bodyContainer.querySelector('.adv-scroll-container');
            if (newScroll) newScroll.scrollLeft = prevScrollX;
        }

        // Ripristina la posizione verticale di scroll di ciascuna colonna Kanban
        bodyContainer.querySelectorAll('.adv-kanban-col').forEach(colEl => {
            const colVal = colEl.getAttribute('data-col-val');
            if (colVal !== null && colScrollTops[colVal]) {
                colEl.scrollTop = colScrollTops[colVal];
            }
        });
    },

    onDragStart: (e, rowId, tableId) => {
        e.stopPropagation();
        AdvancedBoard.draggedCardRowId = rowId;
        AdvancedBoard.draggedFromTableId = tableId;
        e.dataTransfer.effectAllowed = 'move';

        const target = e.currentTarget;
        const rect = target.getBoundingClientRect();
        
        AdvancedBoard.dragOffsetX = e.clientX - rect.left;
        AdvancedBoard.dragOffsetY = e.clientY - rect.top;

        e.dataTransfer.setDragImage(AdvancedBoard._emptyDragImg, 0, 0);

        const clone = target.cloneNode(true);
        clone.style.position = 'fixed';
        clone.style.pointerEvents = 'none';
        clone.style.zIndex = '99999';
        clone.style.width = rect.width + 'px';
        clone.style.transform = 'rotate(3deg) scale(1.02)';
        clone.style.boxShadow = '0 15px 30px rgba(0,0,0,0.4)';
        clone.style.opacity = '1';
        clone.style.backgroundColor = getComputedStyle(document.body).getPropertyValue('--bg-color');
        clone.style.border = '2px solid var(--accent-color)';
        clone.style.left = (e.clientX - AdvancedBoard.dragOffsetX) + 'px';
        clone.style.top = (e.clientY - AdvancedBoard.dragOffsetY) + 'px';
        
        document.body.appendChild(clone);
        AdvancedBoard.ghostElement = clone;

        setTimeout(() => {
            target.style.opacity = '0.3';
            target.style.border = '2px dashed var(--accent-color)';
            target.style.backgroundColor = 'var(--item-active)';
        }, 0);

        document.addEventListener('dragover', AdvancedBoard.updateGhostPosition);
    },

    updateGhostPosition: (e) => {
        if (AdvancedBoard.ghostElement) {
            AdvancedBoard.ghostElement.style.left = (e.clientX - AdvancedBoard.dragOffsetX) + 'px';
            AdvancedBoard.ghostElement.style.top = (e.clientY - AdvancedBoard.dragOffsetY) + 'px';
        }
    },

    onDragEnd: (e) => {
        e.currentTarget.style.opacity = '1';
        e.currentTarget.style.border = '1px solid var(--border-color)';
        e.currentTarget.style.backgroundColor = 'var(--bg-color)';
        
        if (AdvancedBoard.ghostElement) {
            AdvancedBoard.ghostElement.remove();
            AdvancedBoard.ghostElement = null;
        }
        
        document.removeEventListener('dragover', AdvancedBoard.updateGhostPosition);
        document.querySelectorAll('.adv-kanban-col').forEach(el => el.style.backgroundColor = 'transparent');
        
        document.querySelectorAll('.node-content').forEach(el => el.classList.remove('drag-middle', 'drag-top', 'drag-bottom'));
        const tc = document.getElementById('treeContainer');
        if (tc) tc.classList.remove('drag-over-root');
    },

    onDragOver: (e) => {
        e.preventDefault();
        const target = e.currentTarget;
        target.style.backgroundColor = 'var(--accent-soft-bg)';
    },

    onDragLeave: (e) => {
        const target = e.currentTarget;
        target.style.backgroundColor = 'transparent';
    },

    onDrop: (e, tableId, newGroupValue) => {
        e.preventDefault();
        e.stopPropagation();
        
        const target = e.currentTarget;
        target.style.backgroundColor = 'transparent';

        const rowId = AdvancedBoard.draggedCardRowId;
        const sourceTableId = AdvancedBoard.draggedFromTableId;

        AdvancedBoard.draggedCardRowId = null;
        AdvancedBoard.draggedFromTableId = null;

        if (AdvancedBoard.ghostElement) {
            AdvancedBoard.ghostElement.remove();
            AdvancedBoard.ghostElement = null;
        }
        document.removeEventListener('dragover', AdvancedBoard.updateGhostPosition);

        if (!rowId || sourceTableId !== tableId) return;

        let state = AdvancedTable.getState(tableId);
        const groupColId = state.boardGroupBy;

        AdvancedTable.updateData(tableId, rowId, groupColId, newGroupValue);
    },

    addCard: async (e, tableId, groupValue) => {
        e.stopPropagation();
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        let state = AdvancedTable.getState(realTableId);
        const viewState = AdvancedTable.getState(tableId);
        if (!state || !viewState) return;
        const groupColId = viewState.boardGroupBy;

        const now = Date.now();
        const newRow = { id: 'r_' + Store.generateId(), createdAt: now, updatedAt: now, cells: {} };

        state.columns.forEach(c => {
            if (c.id === groupColId) {
                newRow.cells[c.id] = groupValue;
            } else if (c.type === 'autoincrement') {
                newRow.cells[c.id] = AdvancedTable.generateAutoIncrementValue(c, state);
            } else if (c.type === 'checkbox') {
                newRow.cells[c.id] = false;
            } else if (c.type === 'multi-select' || c.type === 'relation') {
                newRow.cells[c.id] =[];
            } else {
                newRow.cells[c.id] = '';
            }
        });

        state.rows.push(newRow);

        // Assicura che la nuova scheda rientri nel limite di visualizzazione della colonna di destinazione
        AdvancedBoard._columnLimits = AdvancedBoard._columnLimits || {};
        const colKey = `${tableId}_${groupValue}`;
        const currentLimit = AdvancedBoard._columnLimits[colKey] || 30;
        const currentCountInGroup = state.rows.filter(r => (r.cells[groupColId] || '') === groupValue).length;
        if (currentCountInGroup > currentLimit) {
            AdvancedBoard._columnLimits[colKey] = currentCountInGroup;
        }

        AdvancedTable.setState(realTableId, state);

        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, newRow.id, true);
            await AdvancedAutomations.triggerCrossDB(realTableId);
        }

        state = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        AdvancedTable.openRecordView(tableId, newRow.id);
    }
};