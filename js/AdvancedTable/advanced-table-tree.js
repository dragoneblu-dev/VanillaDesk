/**
 * advanced-table-tree.js
 * Modulo per la Vista Tabella Gerarchica ad Albero (Tree Table / WBS) nei Database Avanzati.
 * Implementa:
 * - Direzione gerarchica ereditata dallo schema colonna (col.treeDirection || singleRecord ? parent : children).
 * - Ordinamento gerarchico tra fratelli dello stesso livello e conservazione degli antenati nei filtri.
 * - Paginazione basata sul conteggio delle sole Radici (Livello 0).
 * - Collasso automatico di tutti i rami genitore alla prima apertura della vista WBS.
 * - Tasto rapido Espandi Tutto / Comprimi Tutto nella barra della tabella.
 * - Differenziazione cromatica per livelli di profondità (Livello 0..4) applicata a freccia, pallino e badge.
 * - FIX HEADER TOOLTIPS & COMMENTS: Mostra i tooltip informativi dei campi, i commenti colonna e l'icona informativa nell'intestazione <th>.
 * - LIVE REFRESH: Pulsante refresh per ricaricare fedelmente i dati dal disco.
 * - FEAT CANCEL SELECTION: Pulsante compatto per annullare la selezione attiva delle righe.
 * - Inizializzazione garantita di createdAt e updatedAt per prevenire anomalie di formattazione date.
 * - PERF REUSE VIRTUALCELLS & DOM SEARCH PRESERVATION: Riuso delle virtualCells già calcolate in memoria su 10.000 righe.
 * - PRESERVAZIONE LINEARE STRUTTURA: Mantenuta la riga canonica html += renderQuickSearchBar senza over-engineering.
 * - FIX SUBTASK AUTOMATIONS: addSubtask ora esegue evaluate e triggerCrossDB al salvataggio per far scattare le regole su nuove righe.
 * - PERF INVERTED INDEX O(1): Mantenimento atomico di AdvancedTable._rowIndices in addSubtask.
 * - FEAT CELL-LEVEL CONDITIONAL STYLING: Applicazione di classi e sfondi diretti sui tag <td> per regole cell-scope nella vista WBS.
 * - FIX DEFENSIVE STATE: Inizializzazione difensiva di sorts, filters e selectedRows per prevenire TypeError su find().
 * - FIX UX FOOTER AUTO-NAVIGATION: Sincronizzazione automatica del footer in modalità navigazione quando hideFooterControls è attivo
 *   ma i record radice superano la pagina (totalPages > 1).
 * - FEAT ZERO-RESULTS FILTER FEEDBACK (1B): Feedback descrittivo con opzione di azzeramento filtri e ricerca con un click.
 * - FEAT AUTOINCREMENT: Generazione ID auto-incrementale per sotto-attività (addSubtask).
 * - FEAT SELECT ALL VISIBLE IN TREE FOOTER: Pulsante per selezionare tutti i nodi visibili nella schermata,
 *   rimozione del tasto ridondante "Apri Record" e ottimizzazione tooltip compatti per display ridotti.
 * - PERF TREE RENDERING & SORTING: Pre-ordinamento globale unico O(N log N) al posto di sort ricorsivi per nodo,
 *   limite incrementale per singolo genitore espanso (50 figli) e cap globale DOM (250 righe) su espansioni massive.
 * - FIX CYCLE GUARD IN FILTER: Interruzione risalita antenati in modalità filtrata su nodi già presenti in visibleInTreeSet.
 * - FIX B1 CICLI WBS: Promozione automatica a radice dei nodi coinvolti in cicli puri (irraggiungibili dalle radici standard) con indicatore visivo di avviso.
 */

const AdvancedTree = {
    _expandedChildrenLimits: {},
    _renderLimits: {},

    loadMoreChildren: (e, tableId, parentRowId, step = 50) => {
        if (e) e.stopPropagation();
        AdvancedTree._expandedChildrenLimits = AdvancedTree._expandedChildrenLimits || {};
        const key = `${tableId}_${parentRowId}`;
        AdvancedTree._expandedChildrenLimits[key] = (AdvancedTree._expandedChildrenLimits[key] || 50) + step;
        AdvancedTable.renderTable(tableId);
    },

    loadMoreRows: (e, tableId, step = 250) => {
        if (e) e.stopPropagation();
        AdvancedTree._renderLimits = AdvancedTree._renderLimits || {};
        AdvancedTree._renderLimits[tableId] = (AdvancedTree._renderLimits[tableId] || 250) + step;
        AdvancedTable.renderTable(tableId);
    },

    setView: (tableId, relColId, direction = null) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const realState = AdvancedTable.getState(realTableId);
        const col = (realState && realState.columns ? realState.columns.find(c => c.id === relColId) : null) || (state.columns || []).find(c => c.id === relColId);

        const effectiveDirection = direction || (col && col.treeDirection) || (col && col.singleRecord ? 'parent' : 'children');

        state.viewType = 'tree';
        state.treeRelationColId = relColId;
        state.treeRelationDirection = effectiveDirection;

        // All'attivazione iniziale della vista WBS, collassa tutti i rami di default per non disorientare l'utente
        const allParentIds = new Set();
        state.rows.forEach(r => {
            let targets = r.cells[relColId];
            if (!targets) return;
            if (!Array.isArray(targets)) targets = [targets];
            if (effectiveDirection === 'children') {
                if (targets.length > 0) allParentIds.add(r.id);
            } else {
                targets.forEach(pId => { if (pId) allParentIds.add(pId); });
            }
        });
        state.treeCollapsedNodes = Array.from(allParentIds);

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
        AdvancedTable.renderTable(tableId);
    },

    toggleNode: (tableId, rowId) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;
        if (!state.treeCollapsedNodes) state.treeCollapsedNodes = [];

        const idx = state.treeCollapsedNodes.indexOf(rowId);
        if (idx > -1) {
            state.treeCollapsedNodes.splice(idx, 1);
        } else {
            state.treeCollapsedNodes.push(rowId);
        }

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        AdvancedTable.renderTable(tableId);
    },

    toggleCollapseAll: (tableId) => {
        let state = AdvancedTable.getState(tableId);
        if (!state) return;

        const relColId = state.treeRelationColId;
        const direction = state.treeRelationDirection || 'children';

        // Identifica tutti i nodi genitore effettivi
        const allParentIds = new Set();
        state.rows.forEach(r => {
            let targets = r.cells[relColId];
            if (!targets) return;
            if (!Array.isArray(targets)) targets = [targets];
            if (direction === 'children') {
                if (targets.length > 0) allParentIds.add(r.id);
            } else {
                targets.forEach(pId => { if (pId) allParentIds.add(pId); });
            }
        });

        const currentCollapsed = new Set(state.treeCollapsedNodes || []);
        const hasOpenParents = Array.from(allParentIds).some(id => !currentCollapsed.has(id));

        if (hasOpenParents) {
            state.treeCollapsedNodes = Array.from(allParentIds);
        } else {
            state.treeCollapsedNodes = [];
            if (AdvancedTree._renderLimits) {
                AdvancedTree._renderLimits[tableId] = 250;
            }
        }

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        AdvancedTable.renderTable(tableId);
    },

    addSubtask: async (tableId, parentRowId) => {
        if (!AppState.isEditMode) return;
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        let viewState = AdvancedTable.getState(tableId);
        let state = AdvancedTable.getState(realTableId);
        if (!state) return;

        const relColId = (viewState && viewState.treeRelationColId) || state.treeRelationColId;
        const direction = (viewState && viewState.treeRelationDirection) || state.treeRelationDirection || 'children';
        if (!relColId) return;

        const parentRow = parentRowId ? (AdvancedTable.getRow(realTableId, parentRowId) || state.rows.find(r => r.id === parentRowId)) : null;
        if (!parentRow) return;

        if (typeof Editor !== 'undefined' && Editor.saveSnapshot) Editor.saveSnapshot();

        const now = Date.now();
        const newRowId = 'r' + Store.generateId();
        const newRow = { id: newRowId, createdAt: now, updatedAt: now, cells: {} };

        // Inizializza tutte le colonne del nuovo record
        state.columns.forEach(c => {
            if (c.type === 'autoincrement') {
                newRow.cells[c.id] = AdvancedTable.generateAutoIncrementValue(c, state);
            } else if (c.type === 'checkbox') {
                newRow.cells[c.id] = false;
            } else if (['multi-select', 'relation'].includes(c.type)) {
                newRow.cells[c.id] = [];
            } else if (['date', 'datetime'].includes(c.type)) {
                newRow.cells[c.id] = c.hasEndDate ? { start: '', end: '' } : '';
            } else {
                newRow.cells[c.id] = '';
            }
        });

        // Collega gerarchicamente il nuovo record in base alla direzione dello schema
        if (direction === 'children') {
            let currentChildren = parentRow.cells[relColId];
            if (!Array.isArray(currentChildren)) currentChildren = currentChildren ? [currentChildren] : [];
            currentChildren.push(newRowId);
            parentRow.cells[relColId] = currentChildren;
            parentRow.updatedAt = now;
        } else {
            const relCol = state.columns.find(c => c.id === relColId);
            newRow.cells[relColId] = (relCol && relCol.singleRecord) ? parentRowId : [parentRowId];
        }

        state.rows.push(newRow);

        // Aggiorna l'indice hash O(1) in memoria
        if (AdvancedTable._rowIndices && AdvancedTable._rowIndices.has(realTableId)) {
            AdvancedTable._rowIndices.get(realTableId).set(newRowId, newRow);
        }

        // Se il genitore era collassato, espandilo per mostrare il nuovo subtask
        if (viewState && viewState.treeCollapsedNodes) {
            viewState.treeCollapsedNodes = viewState.treeCollapsedNodes.filter(id => id !== parentRowId);
            if (tableId !== realTableId) AdvancedTable.setState(tableId, viewState);
        }
        if (state.treeCollapsedNodes) {
            state.treeCollapsedNodes = state.treeCollapsedNodes.filter(id => id !== parentRowId);
        }

        const freshVRow = AdvancedTable.buildVirtualRow(realTableId, newRow, state);
        newRow.virtualCells = freshVRow.virtualCells;
        AdvancedTable.setState(realTableId, state);

        // Esecuzione automazioni per nuova riga creata come sotto-attività
        if (typeof AdvancedAutomations !== 'undefined') {
            await AdvancedAutomations.evaluate(realTableId, newRowId, true);
            await AdvancedAutomations.triggerCrossDB(realTableId);
        }

        state = AdvancedTable.getState(realTableId);
        AdvancedTable.setState(realTableId, state);
        AdvancedTable.updateDependentViews(realTableId);
        Store.triggerAutoSave();

        // Metti a fuoco il titolo del nuovo sotto-task appena inserito
        setTimeout(() => {
            const tableEl = document.getElementById(tableId);
            if (tableEl) {
                const titleColId = state.columns[0]?.id;
                const newCellInput = tableEl.querySelector(`td [data-row="${newRowId}"][data-col="${titleColId}"]`);
                if (newCellInput) {
                    newCellInput.focus();
                }
            }
        }, 120);
    },

    render: (tableId, wrapper, state) => {
        const isCited = tableId.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;

        let bodyContainer = wrapper.querySelector('.widget-body');
        if (!bodyContainer) {
            wrapper.innerHTML = `
                <div class="widget-header adv-table-header">
                    <span class="widget-drag-handle adv-drag-handle" title="${I18n.t('widget_manager.drag_to_move')}" draggable="true" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dragHandle}</span>
                    <span class="widget-options-btn adv-drag-handle" title="${I18n.t('widget_manager.options')}" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dotsVertical}</span>
                    <span class="widget-icon" style="display:inline-flex;"></span>
                    <span class="widget-title adv-table-title" contenteditable="${isEdit ? 'true' : 'false'}" style="flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 50px;">${I18n.t('widget_manager.loading')}</span>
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

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const isSysDB = realTableId === 'SYS_PROPERTIES_DB';

        // Normalizzazione difensiva completa dello stato per prevenire TypeError sui metodi nativi
        if (!state.rows) state.rows = [];
        if (!state.columns) state.columns = [];
        if (!state.sorts) state.sorts = [];
        if (!state.filters) state.filters = {};
        if (!state.selectedRows) state.selectedRows = [];
        if (!state.treeCollapsedNodes) state.treeCollapsedNodes = [];

        // Inizializzazione difensiva dei timestamp per tutte le righe
        const now = Date.now();
        state.rows.forEach(r => {
            if (!r.createdAt) r.createdAt = now;
            if (!r.updatedAt) r.updatedAt = now;
        });

        // 1. Identificazione Colonna Auto-Relazione
        let relColId = state.treeRelationColId;
        let relCol = (state.columns || []).find(c => c.id === relColId);
        
        if (!relCol) {
            relCol = (state.columns || []).find(c => c.type === 'relation' && (c.targetTableId === tableId || c.targetTableId === realTableId));
            if (relCol) {
                relColId = relCol.id;
                state.treeRelationColId = relColId;
            }
        }

        // Se non esiste alcuna relazione con se stesso, torna alla vista tabella classica
        if (!relCol) {
            state.viewType = 'table';
            AdvancedTable.setState(tableId, state);
            return AdvancedTable._renderAsTable(wrapper, state, tableId);
        }

        // Direzione gerarchica ricavata dallo schema colonna
        const colDefForDir = (state.columns || []).find(c => c.id === relColId);
        const direction = state.treeRelationDirection || (colDefForDir && colDefForDir.treeDirection) || (colDefForDir && colDefForDir.singleRecord ? 'parent' : 'children');
        state.treeRelationDirection = direction;

        // 2. Toolbar Tools
        const hasFilter = state.filters && Object.keys(state.filters).some(k => state.filters[k].trim() !== '');
        const hasSavedFilters = state.savedFilters && state.savedFilters.length > 0;
        const hasSort = state.sorts && state.sorts.length > 0;
        const hasActiveAuto = state.automations && state.automations.some(a => a.active);

        const allParentIds = new Set();
        state.rows.forEach(r => {
            let targets = r.cells[relColId];
            if (!targets) return;
            if (!Array.isArray(targets)) targets = [targets];
            if (direction === 'children') {
                if (targets.length > 0) allParentIds.add(r.id);
            } else {
                targets.forEach(pId => { if (pId) allParentIds.add(pId); });
            }
        });
        const hasOpenParents = Array.from(allParentIds).some(id => !state.treeCollapsedNodes.includes(id));

        if (typeof WidgetManager !== 'undefined') {
            const tools = [];
            const safeRelColName = UI.escapeHTML(relCol.name);
            tools.push({ id: `adv-view-btn-${tableId}`, icon: Icons.treeNode, title: `${I18n.t('adv_board.select_view_title')} (${I18n.t('table.view_tree')}: ${relCol.name})`, label: `<span style="max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeRelColName}</span>`, onClick: AdvancedBoard.openViewMenu });
            
            // Pulsante di Usabilità Operativa: Espandi / Collassa Tutti i Rami
            if (allParentIds.size > 0) {
                tools.push({
                    icon: hasOpenParents ? Icons.chevronDown : Icons.chevronRight,
                    label: hasOpenParents ? I18n.t('tree_view.collapse_all') : I18n.t('tree_view.expand_all'),
                    title: hasOpenParents ? I18n.t('tree_view.collapse_all_title') : I18n.t('tree_view.expand_all_title'),
                    onClick: () => AdvancedTree.toggleCollapseAll(tableId)
                });
            }

            if (!state.isLinkedView && !isSysDB) {
                tools.push({ icon: Icons.lightning, active: hasActiveAuto, editOnly: true, title: I18n.t('table.automations'), onClick: AdvancedAutomations.openPanel });
            }

            tools.push({ id: `adv-sort-btn-${tableId}`, icon: Icons.sort, title: I18n.t('tree_view.sort_siblings'), active: hasSort, editOnly: false, onClick: AdvancedTable.openSortMenu });

            // TOOL: RICERCA RAPIDA UNIVERSALE (FULL-TEXT OR/AND)
            tools.push({ 
                id: `adv-search-btn-${tableId}`, 
                icon: Icons.search, 
                title: (typeof I18n !== 'undefined' && I18n.t('adv_search.title')), 
                active: !!state.showQuickSearch, 
                editOnly: false, 
                onClick: () => AdvancedTable.toggleQuickSearch(tableId) 
            });

            tools.push({ id: `adv-filter-btn-${tableId}`, icon: Icons.filter, title: I18n.t('tree_view.filter_fields'), active: hasFilter, editOnly: false, onClick: AdvancedTable.openFilterMenu });

            const bookmarkIconToUse = hasSavedFilters ? Icons.bookmarkFilled : Icons.bookmark;
            tools.push({ id: `adv-saved-filters-btn-${tableId}`, icon: bookmarkIconToUse, title: I18n.t('tree_view.saved_views_filters'), active: hasFilter, editOnly: false, onClick: AdvancedTable.openSavedFiltersMenu });

            // Pulsante di ricarica e sincronizzazione con il disco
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

        // 3. Calcolo Colonne Visibili
        const viewId = 'table';
        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols : [];
        const visibleCols = state.columns.filter(c => !c.hidden && !hiddenList.includes(c.id));
        const hasHiddenCols = state.columns.length > visibleCols.length;
        const titleCol = visibleCols.length > 0 ? visibleCols[0] : state.columns[0];

        // 4. Mappatura Virtuale delle Righe (Riuso O(1) di virtualCells già presenti)
        const renderCache = {};
        const virtualRowsMap = new Map();
        state.rows.forEach(r => {
            if (r.virtualCells) {
                virtualRowsMap.set(r.id, r);
            } else {
                const vRow = AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);
                r.virtualCells = vRow.virtualCells;
                virtualRowsMap.set(r.id, vRow);
            }
        });

        // 5. Costruzione Mappa Antenati e Discendenti
        const childrenMap = new Map();
        const parentMap = new Map();
        const allRowIds = new Set(state.rows.map(r => r.id));

        state.rows.forEach(r => {
            childrenMap.set(r.id, []);
        });

        state.rows.forEach(r => {
            let targets = r.cells[relColId];
            if (!targets) return;
            if (!Array.isArray(targets)) targets = [targets];

            targets.forEach(targetId => {
                if (!allRowIds.has(targetId) || targetId === r.id) return;

                if (direction === 'children') {
                    const list = childrenMap.get(r.id);
                    if (!list.includes(targetId)) list.push(targetId);
                    parentMap.set(targetId, r.id);
                } else {
                    const list = childrenMap.get(targetId);
                    if (!list.includes(r.id)) list.push(r.id);
                    parentMap.set(r.id, targetId);
                }
            });
        });

        // 6. Rilevamento Nodi Radice (Level 0) e Promozione Sicura dei Nodi in Cicli Puri
        let rootRowIds = [];
        const reachableFromRoots = new Set();
        const markReachable = (startId) => {
            const stack = [startId];
            while (stack.length > 0) {
                const currId = stack.pop();
                if (reachableFromRoots.has(currId)) continue;
                reachableFromRoots.add(currId);
                const ch = childrenMap.get(currId) || [];
                for (let i = 0; i < ch.length; i++) {
                    if (!reachableFromRoots.has(ch[i])) stack.push(ch[i]);
                }
            }
        };

        state.rows.forEach(r => {
            if (!parentMap.has(r.id)) {
                rootRowIds.push(r.id);
                markReachable(r.id);
            }
        });

        const cycleRootIds = new Set();
        state.rows.forEach(r => {
            if (!reachableFromRoots.has(r.id)) {
                rootRowIds.push(r.id);
                cycleRootIds.add(r.id);
                markReachable(r.id);
            }
        });

        // 7. Filtro e Conservazione Percorso Antenati
        let matchingRowIds = null;
        let visibleInTreeSet = null;

        const isFilteredMode = (hasFilter || (state.quickSearch && state.quickSearch.trim() !== ''));

        if (isFilteredMode) {
            const allVirtualList = Array.from(virtualRowsMap.values());
            const filteredRows = AdvancedTable.filterRows(allVirtualList, state);
            matchingRowIds = new Set(filteredRows.map(r => r.id));
            visibleInTreeSet = new Set();

            matchingRowIds.forEach(id => {
                let curr = id;
                while (curr && !visibleInTreeSet.has(curr)) {
                    visibleInTreeSet.add(curr);
                    curr = parentMap.get(curr);
                }
            });
        }

        // 8. Ordinamento Gerarchico tra Fratelli tramite indice ordinato calcolato una sola volta
        const siblingRankMap = new Map();
        if (hasSort) {
            const allSorted = AdvancedTable.sortRows(Array.from(virtualRowsMap.values()), state);
            allSorted.forEach((r, idx) => siblingRankMap.set(r.id, idx));
        }

        const sortSiblingRowIds = (idList) => {
            if (!hasSort || idList.length <= 1) return idList;
            return [...idList].sort((a, b) => (siblingRankMap.get(a) ?? 0) - (siblingRankMap.get(b) ?? 0));
        };

        rootRowIds = sortSiblingRowIds(rootRowIds);

        if (isFilteredMode) {
            rootRowIds = rootRowIds.filter(id => visibleInTreeSet.has(id));
        }

        // 9. Paginazione basata sulle sole Radici di Livello 0
        let pageSize = state.pageSize ? parseInt(state.pageSize, 10) : 25;
        if (isNaN(pageSize) || pageSize <= 0) pageSize = 25;
        if (pageSize > 200) pageSize = 200;
        let currentPage = state.currentPage || 1;
        let totalRoots = rootRowIds.length;
        let totalPages = Math.max(1, Math.ceil(totalRoots / pageSize));

        if (currentPage > totalPages) currentPage = totalPages;
        if (currentPage < 1) currentPage = 1;
        state.currentPage = currentPage;

        const startIdx = (currentPage - 1) * pageSize;
        const pagedRootIds = rootRowIds.slice(startIdx, startIdx + pageSize);

        // 10. Appiattimento Ricorsivo con Protezione da Cicli e Limite per Singolo Genitore
        const flatTreeRows = [];
        const visitedCycles = new Set();

        const traverseTree = (rowId, level) => {
            if (visitedCycles.has(rowId)) return;
            visitedCycles.add(rowId);

            const vRow = virtualRowsMap.get(rowId);
            if (!vRow) {
                visitedCycles.delete(rowId);
                return;
            }

            let children = childrenMap.get(rowId) || [];
            if (isFilteredMode) {
                children = children.filter(cId => visibleInTreeSet.has(cId));
            }
            children = sortSiblingRowIds(children);

            const hasChildren = children.length > 0;
            const forceExpandedByFilter = isFilteredMode && children.some(cId => visibleInTreeSet.has(cId));
            const isCollapsed = !forceExpandedByFilter && (state.treeCollapsedNodes && state.treeCollapsedNodes.includes(rowId));

            flatTreeRows.push({
                row: vRow,
                level: level,
                hasChildren: hasChildren,
                childrenCount: (childrenMap.get(rowId) || []).length,
                isCollapsed: isCollapsed,
                isMatchDirect: !isFilteredMode || matchingRowIds.has(rowId)
            });

            if (hasChildren && !isCollapsed) {
                const childLimit = (AdvancedTree._expandedChildrenLimits && AdvancedTree._expandedChildrenLimits[`${tableId}_${rowId}`]) || 50;
                const visibleChildren = children.slice(0, childLimit);
                visibleChildren.forEach(childId => {
                    traverseTree(childId, level + 1);
                });
                if (children.length > childLimit) {
                    const remaining = children.length - childLimit;
                    flatTreeRows.push({
                        isMoreChildrenMarker: true,
                        parentRowId: rowId,
                        level: level + 1,
                        remaining: remaining,
                        batch: Math.min(50, remaining)
                    });
                }
            }

            visitedCycles.delete(rowId);
        };

        pagedRootIds.forEach(rootId => {
            traverseTree(rootId, 0);
        });

        const renderLimit = (AdvancedTree._renderLimits && AdvancedTree._renderLimits[tableId]) || 250;
        let renderedTreeRows = flatTreeRows.slice(0, renderLimit);
        const totalExpandedCount = flatTreeRows.filter(i => !i.isMoreChildrenMarker).length;
        let realRenderedCount = renderedTreeRows.filter(i => !i.isMoreChildrenMarker).length;
        if (flatTreeRows.length > renderLimit && totalExpandedCount === realRenderedCount) {
            renderedTreeRows = flatTreeRows;
        }

        // 11. Costruzione Markup Tabella Fluida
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
            const thStyleOverrides = isFiltered ? `background: var(--accent-soft-border); color: var(--accent-color); border-bottom: 2px solid var(--accent-color);` : '';
            const filterIconHtml = isFiltered ? `<span style="opacity:0.5; color:var(--accent-color); margin-left:2px; font-size:0.8rem;">${Icons.filter}</span>` : '';

            const safeColName = String(col.name || I18n.t('editor.untitled')).replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
            
            // GESTIONE TOOLTIP, COMMENTO E FILTRO ATTIVO NELL'INTESTAZIONE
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

            // Singolo click (debounced) apre opzioni colonna, doppio click esegue ordinamento rapido
            const clickEvent = isEdit && !isReadonlySystemCol 
                ? `onclick="AdvancedTable.onThClick(event, '${tableId}', '${col.id}')" ondblclick="AdvancedTable.onThDblClick(event, '${tableId}', '${col.id}')"` 
                : `ondblclick="AdvancedTable.onThDblClick(event, '${tableId}', '${col.id}')"`;

            html += `<th id="adv-th-${tableId}-${col.id}" style="width: ${col.width || 150}px; ${pointerStyle} ${thStyleOverrides}" data-col="${col.id}" ${clickEvent} ${tooltipAttr}>
                        <div class="adv-th-content">
                            <span style="display:flex; align-items:center; gap:5px;">
                                <span style="display:inline-flex;">${icon}</span> 
                                ${safeColName} 
                                ${commentIcon}
                                ${col.id === titleCol.id ? '<span style="font-size:0.7rem; color:var(--accent-color); margin-left:4px;">(WBS)</span>' : ''}
                                ${filterIconHtml}
                            </span>
                            <span>${sortIndicator}</span>
                        </div>
                        ${isEdit ? `<div class="adv-col-resizer" onmousedown="AdvancedTable.startResize(event, '${tableId}', '${col.id}')"></div>` : ''}
                     </th>`;
        });

        let lastColWidth = (isEdit && hasHiddenCols) ? 60 : 40;
        let lastColIcon = isEdit ? `<button class="adv-add-btn" style="padding:4px; margin:0 auto; display:flex; align-items:center; justify-content:center;" onclick="AdvancedTableColumnMenus.openAddColumnMenu(event, '${tableId}')">${Icons.plus}</button>` : '';

        html += `<th id="adv-th-add-${tableId}" style="width: ${lastColWidth}px; text-align:center; padding:0; vertical-align:middle;">${lastColIcon}</th></tr></thead><tbody>`;

        const totalStoredRows = state.rows ? state.rows.length : 0;

        if (renderedTreeRows.length === 0) {
            if (totalStoredRows > 0 && isFilteredMode) {
                const noMatchesMsg = I18n.t('adv_render.no_filter_matches', { total: totalStoredRows });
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
                html += `<tr><td colspan="${visibleCols.length + 1}" style="text-align:center; color:var(--text-secondary); padding:25px;">${I18n.t('tree_view.no_records_match_filters')}</td></tr>`;
            }
        } else {
            renderedTreeRows.forEach(item => {
                if (item.isMoreChildrenMarker) {
                    const indentPx = Math.max(8, 8 + (item.level * 22));
                    const moreLabel = I18n.t('tree_view.show_more_children', { batch: item.batch, remaining: item.remaining });
                    html += `<tr class="adv-tree-row"><td colspan="${visibleCols.length + 1}" style="padding:4px 10px 4px ${indentPx}px;">
                        <button class="adv-add-btn" style="padding:2px 8px; font-size:0.75rem; color:var(--accent-color); border:1px dashed var(--border-color);" onclick="event.stopPropagation(); AdvancedTree.loadMoreChildren(event, '${tableId}', '${item.parentRowId}')">${moreLabel}</button>
                    </td></tr>`;
                    return;
                }

                const row = item.row;
                const isMatchDirect = item.isMatchDirect;
                const isRowSelected = state.selectedRows && state.selectedRows.includes(row.id);
                const selectedClass = isRowSelected ? 'adv-row-selected' : '';
                const ghostClass = !isMatchDirect ? 'tree-ancestor-dimmed' : '';

                let rowColorClass = row.color && row.color !== 'none' ? row.color : '';
                let rowOpacity = row.opacity !== undefined ? row.opacity : '100';
                const cellStyles = {};
                let rowRuleMatched = false;

                // Valutazione regole condizionali (con separazione riga vs cella)
                if (state.conditionalColors && state.conditionalColors.length > 0) {
                    for (const rule of state.conditionalColors) {
                        if (!rule.active || !rule.conditions || rule.conditions.length === 0) continue;

                        const isCellScope = rule.targetScope === 'cell';
                        const targetColId = rule.targetColId;

                        if (!isCellScope && rowRuleMatched) continue;
                        if (isCellScope && (!targetColId || cellStyles[targetColId])) continue;

                        let allMatch = true;
                        for (const cond of rule.conditions) {
                            const colDef = state.columns.find(c => c.id === cond.colId);
                            if (!colDef) { allMatch = false; break; }
                            let cellVal = row.virtualCells[cond.colId];
                            let targetVal = cond.value;
                            if (typeof targetVal === 'string' && targetVal.startsWith('=')) {
                                targetVal = AdvancedTable.evaluateFormula(targetVal.substring(1), row, state.columns, tableId, state.title, row.virtualCells, renderCache);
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
                                opVal = AdvancedTable.evaluateFormula(opVal, row, state.columns, tableId, state.title, row.virtualCells, renderCache);
                            } else if (typeof opVal === 'string' && opVal.startsWith('=')) {
                                opVal = AdvancedTable.evaluateFormula(opVal.substring(1), row, state.columns, tableId, state.title, row.virtualCells, renderCache);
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

                let pOp = parseFloat(rowOpacity);
                if (isNaN(pOp)) pOp = 100;
                pOp = Math.max(0, Math.min(100, pOp));

                let inlineBgStyle = '';
                if (rowColorClass && pOp < 100) {
                    inlineBgStyle = `background-color: color-mix(in srgb, var(--${rowColorClass}) ${pOp}%, transparent) !important;`;
                    rowColorClass = ''; 
                }

                const dblClickEvent = isEdit ? `ondblclick="AdvancedTable.openRecordView('${tableId}', '${row.id}')"` : '';

                html += `<tr class="${rowColorClass} ${selectedClass} ${ghostClass} adv-tree-row" data-row-id="${row.id}" ${dblClickEvent} style="${inlineBgStyle}">`;

                visibleCols.forEach(col => {
                    const isTitle = (col.id === titleCol.id);
                    const val = row.virtualCells[col.id] !== undefined ? row.virtualCells[col.id] : '';
                    const safeColName = String(col.name || '').replace(/"/g, '&quot;');

                    const cellStyleObj = cellStyles[col.id];
                    const cellColorClass = cellStyleObj ? (cellStyleObj.colorClass || '') : '';
                    const cellInlineBg = cellStyleObj ? (cellStyleObj.inlineBgStyle || '') : '';

                    if (isTitle) {
                        const indentPx = Math.max(8, 8 + (item.level * 22));
                        const levelColorClass = `adv-tree-level-${Math.min(item.level, 4)}`;

                        let toggleHtml = '';
                        if (item.hasChildren) {
                            const iconSvg = item.isCollapsed ? Icons.chevronRight : Icons.chevronDown;
                            const badgeCountHtml = item.isCollapsed ? `<span class="adv-tree-badge-count" title="${I18n.t('tree_view.subtasks_count', { count: item.childrenCount })}">${item.childrenCount}</span>` : '';

                            toggleHtml = `
                                <span class="adv-tree-toggle ${levelColorClass}" onclick="event.stopPropagation(); AdvancedTree.toggleNode('${tableId}', '${row.id}')" title="${item.isCollapsed ? I18n.t('tree_view.expand_branch') : I18n.t('tree_view.collapse_branch')}">
                                    ${iconSvg}
                                </span>
                                ${badgeCountHtml}
                            `;
                        } else {
                            toggleHtml = `<span class="adv-tree-leaf-bullet ${levelColorClass}">•</span>`;
                        }

                        const cycleWarnHtml = (item.level === 0 && cycleRootIds.has(row.id))
                            ? `<span style="color:#d97706; display:inline-flex; align-items:center; flex-shrink:0;" title="${I18n.t('adv_context.circular_ref_warning')}">${typeof Icons !== 'undefined' && Icons.alertTriangle ? Icons.alertTriangle : '⚠️'}</span>`
                            : '';

                        const quickAddSubtaskBtn = isEdit ? `
                            <button class="adv-tree-quick-add" onclick="event.stopPropagation(); AdvancedTree.addSubtask('${tableId}', '${row.id}')" title="${I18n.t('tree_view.add_subtask_tooltip')}">+</button>
                        ` : '';

                        const cellRendererHtml = AdvancedTable.renderCell(tableId, row, col, val, state, isEdit);

                        html += `
                            <td class="${cellColorClass}" style="width: ${col.width || 150}px; max-width: ${col.width || 150}px; padding-left: 0 !important; ${cellInlineBg}" data-col-name="${safeColName}">
                                <div class="adv-tree-cell-wrapper" style="padding-left: ${indentPx}px;">
                                    ${toggleHtml}
                                    ${cycleWarnHtml}
                                    <div class="adv-tree-content-inner" style="flex: 1; min-width: 0;">
                                        ${cellRendererHtml}
                                    </div>
                                    ${quickAddSubtaskBtn}
                                </div>
                            </td>
                        `;
                    } else {
                        html += `<td class="${cellColorClass}" style="width: ${col.width || 150}px; max-width: ${col.width || 150}px; ${cellInlineBg}" data-col-name="${safeColName}">${AdvancedTable.renderCell(tableId, row, col, val, state, isEdit)}</td>`;
                    }
                });

                let actionCell = `<button class="adv-icon-btn" title="${I18n.t('adv_render.open_record')}" onclick="AdvancedTable.openRecordView('${tableId}', '${row.id}')" style="padding:2px; color:currentColor;">${Icons.recordView}</button>`;
                html += `<td class="adv-action-cell"><div class="adv-action-cell-content">${actionCell}</div></td></tr>`;
            });

            const capRemaining = totalExpandedCount - realRenderedCount;
            if (capRemaining > 0) {
                const capBatch = Math.min(250, capRemaining);
                const capLabel = I18n.t('tree_view.show_more_rows_cap', { shown: realRenderedCount, total: totalExpandedCount, batch: capBatch });
                html += `<tr><td colspan="${visibleCols.length + 1}" style="text-align:center; padding:8px;">
                    <button class="adv-add-btn" style="border:1px dashed var(--border-color); color:var(--accent-color); font-size:0.78rem;" onclick="event.stopPropagation(); AdvancedTree.loadMoreRows(event, '${tableId}', 250)">${capLabel}</button>
                </td></tr>`;
            }
        }

        html += `</tbody></table></div>`;

        // Footer Controls con indicatore conteggio totale record
        const formattedStored = String(totalStoredRows).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
        const recordCountHtml = `<span class="adv-table-count-label" style="font-variant-numeric:tabular-nums; display:inline-block; vertical-align:middle;">${formattedStored} record</span>`;

        // DETERMINAZIONE LOGICA VISIBILITÀ DEL FOOTER (Tree View):
        // 1. Footer completo: se hideFooterControls è false (mostra pulsante nuova radice, contatore e paginazione radici).
        // 2. Footer compatto (solo navigazione): se hideFooterControls è true MA totalPages > 1 (sfogliare le radici è indispensabile).
        // 3. Nessun footer: se hideFooterControls è true e tutte le radici entrano in un'unica pagina (totalPages <= 1).
        const showFullFooter = !state.hideFooterControls && (isEdit || totalPages > 1 || totalStoredRows > 0);
        const showCompactNavigationFooter = state.hideFooterControls && totalPages > 1;

        if (showFullFooter || showCompactNavigationFooter) {
            html += `<div class="adv-table-footer-controls">`;
            html += `<div class="adv-footer-left" style="display:flex; align-items:center; gap:6px; flex-wrap:wrap;">`;

            if (showFullFooter) {
                if (isEdit && !isSysDB) {
                    html += `<button class="adv-add-btn" onclick="AdvancedTable.addRow(event, '${tableId}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.plus} ${I18n.t('tree_view.new_root_task')}</span></button>`;
                    html += recordCountHtml;

                    if (state.selectedRows && state.selectedRows.length > 0) {
                        html += `<span style="width:1px; height:14px; background:var(--border-color); margin:0 2px; display:inline-block;"></span>`;

                        const visibleTreeRows = renderedTreeRows.filter(item => !item.isMoreChildrenMarker && item.row).map(item => item.row);
                        const allVisibleSelected = visibleTreeRows.length > 0 && visibleTreeRows.every(r => state.selectedRows.includes(r.id));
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
                // senza aggiungere pulsanti di creazione radice o azioni invasive.
                if (!isSysDB) {
                    html += recordCountHtml;
                }
            }

            html += `</div><div class="adv-footer-right">`;

            let prevDisabled = (currentPage === 1) ? 'opacity:0.3; pointer-events:none;' : ``;
            let nextDisabled = (currentPage >= totalPages) ? 'opacity:0.3; pointer-events:none;' : ``;
            html += `<button class="adv-add-btn" style="padding:4px 8px; ${prevDisabled}" onclick="AdvancedTable.changePage('${tableId}', -1)">${Icons.chevronLeft}</button>
                     <div id="adv-page-btn-${tableId}" class="adv-add-btn" style="cursor:${isEdit ? 'pointer' : 'default'}; margin:0; font-weight:normal;" ${isEdit ? `onclick="AdvancedTable.togglePageSizeMenu(event, '${tableId}')"` : ''}>${I18n.t('tree_view.root_pagination', { current: currentPage, total: totalPages, count: totalRoots })}</div>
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
    }
};