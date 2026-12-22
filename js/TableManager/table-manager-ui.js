/**
 * table-manager-ui.js
 * Trigger visivi e Context Menus (Tasti ingranaggio, righe e colonne).
 * RISOLUZIONE CELLE UNITE: Algoritmo 2D basato su getGridMap per insertRow, insertCol, deleteRow, deleteCol.
 * Se una linea di inserimento/cancellazione taglia una cella con colspan o rowspan, lo span viene 
 * ricalcolato ed espanso/ridotto correttamente, preservando l'esatta simmetria della griglia.
 * FIX SELEZIONE: Logica per forzare il grassetto programmatico su un array di celle.
 * FIX DRAWER CONFLICT: I controlli e i trigger ignorano completamente le tabelle incluse nel pannello laterale.
 * REFACTOR MENU SEPARATI: La maniglia globale #tableMoveTrigger (⠿) apre ora il menu dell'intera tabella
 * (openTableMenu) con guardia anti-drag, mentre l'ingranaggio #tableTriggerBtn (openMainMenu) gestisce
 * esclusivamente la cella corrente (Allineamento, Sfondo, Dividi se fusa), senza etichette di sezione ridondanti.
 * FIX ROW SCOPE: Dichiarazione esplicita di row = cell.parentElement in performAction per setRowType e colorRow.
 * FIX RESIZER HOVER ACCIDENTALE: L'hover-resizer segue il mouse durante il drag solo se il movimento reale è iniziato (hasMoved === true).
 * FEAT ACTIVE COLOR & STICKY TRIGGERS ON SCROLL: Evidenziazione colore comune attivo nei sottomenu cella/riga/colonna
 * e mantenimento/riposizionamento continuo dei trigger allo scroll della nota dentro i confini di #editorScrollContent.
 */

Object.assign(TableManager, {
    UI: {
        triggerMain: null,
        triggerRow: null,
        triggerCol: null,
        triggerMove: null,

        initTriggers: () => {
            if (!document.getElementById('tableTriggerBtn')) {
                const t = document.createElement('div'); 
                t.id = 'tableTriggerBtn'; 
                t.className = 'table-trigger-common table-trigger-btn'; 
                t.innerHTML = typeof Icons !== 'undefined' ? Icons.gear : '⚙️'; 
                t.onclick = (e) => TableManager.UI.openMainMenu(e); 
                document.body.appendChild(t); 
                TableManager.UI.triggerMain = t;
            }

            if (!document.getElementById('tableMoveTrigger')) {
                const t = document.createElement('div'); 
                t.id = 'tableMoveTrigger'; 
                t.className = 'table-trigger-common table-move-trigger'; 
                t.innerHTML = typeof Icons !== 'undefined' ? Icons.dragHandle : '⠿'; 
                t.title = I18n.t('widget_manager.drag_or_options');
                t.draggable = true;
                t._didDrag = false;
                
                t.onmousedown = () => { t._didDrag = false; };
                t.onclick = (e) => {
                    if (t._didDrag) {
                        t._didDrag = false;
                        return;
                    }
                    TableManager.UI.openTableMenu(e);
                };
                t.ondragstart = (e) => {
                    t._didDrag = true;
                    TableManager.Drag.handleGlobalTableDrag(e);
                };
                t.ondragend = (e) => {
                    TableManager.Drag.handleDragEnd(e);
                    setTimeout(() => { t._didDrag = false; }, 0);
                };
                
                document.body.appendChild(t); 
                TableManager.UI.triggerMove = t;
            }

            if (!document.getElementById('tableRowTrigger')) {
                const t = document.createElement('div'); 
                t.id = 'tableRowTrigger'; 
                t.className = 'table-trigger-common table-row-trigger'; 
                t.innerHTML = typeof Icons !== 'undefined' ? Icons.rowDots : '⋮'; 
                t.draggable = true;
                t.onclick = (e) => TableManager.UI.openRowMenu(e); 
                t.ondragstart = (e) => TableManager.Drag.handleDragStart(e, 'row');
                t.ondragend = (e) => TableManager.Drag.handleDragEnd(e);
                document.body.appendChild(t); 
                TableManager.UI.triggerRow = t;
            }

            if (!document.getElementById('tableColTrigger')) {
                const t = document.createElement('div'); 
                t.id = 'tableColTrigger'; 
                t.className = 'table-trigger-common table-col-trigger'; 
                t.innerHTML = typeof Icons !== 'undefined' ? Icons.colDots : '⋯'; 
                t.draggable = true;
                t.onclick = (e) => TableManager.UI.openColMenu(e); 
                t.ondragstart = (e) => TableManager.Drag.handleDragStart(e, 'col');
                t.ondragend = (e) => TableManager.Drag.handleDragEnd(e);
                document.body.appendChild(t); 
                TableManager.UI.triggerCol = t;
            }

            // INIZIALIZZAZIONE HOVER RESIZER UNIVERSALE (Celle Tabella Semplice)
            if (!document.getElementById('std-table-hover-resizer')) {
                const resizer = document.createElement('div');
                resizer.id = 'std-table-hover-resizer';
                resizer.style.position = 'absolute';
                resizer.style.width = '8px';
                resizer.style.cursor = 'col-resize';
                resizer.style.zIndex = '95';
                resizer.style.backgroundColor = 'transparent';
                resizer.style.display = 'none';
                resizer.style.transition = 'background-color 0.2s';

                resizer.addEventListener('mouseenter', () => { 
                    resizer.style.backgroundColor = 'var(--accent-color)'; 
                });
                resizer.addEventListener('mouseleave', () => { 
                    if (!TableManager.resizingTable) resizer.style.backgroundColor = 'transparent'; 
                });
                
                resizer.addEventListener('mousedown', (e) => {
                    if (!resizer.targetCell || !resizer.targetTable) return;
                    e.preventDefault();
                    resizer.style.backgroundColor = 'var(--accent-color)';
                    TableManager.Drag.startResize(e, resizer.targetCell, resizer.targetTable);
                });

                document.body.appendChild(resizer);
            }

            // Chiusura immediata dei trigger se l'utente clicca fuori dalla tabella (preservando click su scrollbar/toolbar)
            document.addEventListener('mousedown', (e) => {
                const isScrollbarClick = e.target && e.target.id === 'editorScrollContent' && e.offsetX >= e.target.clientWidth;
                if (isScrollbarClick) return;

                if (!e.target.closest('table:not(.adv-table)') && 
                    !e.target.closest('.table-trigger-common') && 
                    !e.target.closest('.adv-dropdown') &&
                    !e.target.closest('#editorToolbar') &&
                    !e.target.closest('.color-picker-group') &&
                    e.target.id !== 'std-table-hover-resizer') {
                    TableManager.activeCell = null;
                    TableManager.currentTable = null;
                    TableManager.UI.hideTriggers();
                }
            });

            // MOTORE GLOBALE MOVIMENTO MOUSE (Drag + Hover Resizer)
            document.addEventListener('mousemove', (e) => {
                const resizer = document.getElementById('std-table-hover-resizer');

                // 1. Se stiamo trascinando una colonna, passa il controllo al modulo Drag
                if (TableManager.resizingTable) {
                    if (resizer && TableManager.hasMoved) {
                        resizer.style.left = (e.pageX - 4) + 'px'; 
                    }
                    if (typeof TableManager.Drag.handleMouseMove === 'function') {
                        TableManager.Drag.handleMouseMove(e);
                    }
                    return;
                }

                // 2. Se non stiamo trascinando, calcoliamo la comparsa della maniglia On-Hover
                if (!resizer || !AppState.isEditMode) return;

                const cell = e.target.closest('.simple-table-wrapper td, .simple-table-wrapper th');
                
                if (cell && !cell.closest('.adv-drawer')) {
                    const rect = cell.getBoundingClientRect();
                    const table = cell.closest('table');
                    const is100Percent = table.style.width === '100%' || !table.style.width;
                    
                    const isLastCell = !cell.nextElementSibling;
                    if (is100Percent && isLastCell) {
                        resizer.style.display = 'none';
                        return;
                    }

                    // Area di attivazione: margine di 8 pixel dal bordo esatto della cella
                    if (Math.abs(e.clientX - rect.right) <= 8) {
                        resizer.style.display = 'block';
                        resizer.style.top = (rect.top + window.scrollY) + 'px';
                        resizer.style.left = (rect.right + window.scrollX - 4) + 'px'; 
                        resizer.style.height = rect.height + 'px'; 
                        
                        resizer.targetCell = cell;
                        resizer.targetTable = table;
                    } else if (e.target !== resizer) {
                        resizer.style.display = 'none';
                    }
                } else if (e.target !== resizer) {
                    resizer.style.display = 'none';
                }
            });

            document.addEventListener('mouseup', (e) => {
                if (typeof TableManager.Drag.handleMouseUp === 'function') {
                    TableManager.Drag.handleMouseUp(e);
                }
            });

            document.addEventListener('mouseleave', (e) => {
                if (e.clientY <= 0 || e.clientX <= 0 || (e.clientX >= window.innerWidth || e.clientY >= window.innerHeight)) {
                    if (typeof TableManager.Drag.handleMouseUp === 'function') {
                        TableManager.Drag.handleMouseUp(e);
                    }
                }
            });
        },

        checkSelection: () => {
            if (!AppState.isEditMode) return;

            // Se sono selezionate 2 o più celle, i trigger singoli non devono interferire con la toolbar di selezione
            if (TableManager.Selection && TableManager.Selection.selectedCells && TableManager.Selection.selectedCells.length > 1) {
                TableManager.UI.hideTriggers();
                return;
            }

            const selection = window.getSelection();
            if (selection.rangeCount > 0) {
                let node = selection.getRangeAt(0).startContainer;
                if (node.nodeType === 3) node = node.parentNode;
                
                const cell = node.closest('td, th');
                if (cell) {
                    const table = cell.closest('table');
                    
                    // FIX DRAWER CONFLICT: Ignora le tabelle RDBMS E tutte le tabelle nel cassetto laterale.
                    if (table && (table.classList.contains('adv-table') || table.closest('.adv-drawer'))) {
                        TableManager.UI.hideTriggers();
                        return;
                    }
                    
                    if (TableManager.currentTable !== table) {
                        TableManager.UI.hideTriggers(); 
                        TableManager.currentTable = table;
                    }
                    TableManager.UI.showTriggers(cell, table);
                } else {
                    if (!TableManager.UI.isInteractingWithMenu() && !TableManager.Drag.dragState) {
                        TableManager.activeCell = null;
                        TableManager.currentTable = null;
                        TableManager.UI.hideTriggers();
                        if (typeof TableManager.Selection !== 'undefined' && typeof TableManager.Selection.clearSelection === 'function') {
                            TableManager.Selection.clearSelection();
                        }
                    }
                }
            }
        },

        isInteractingWithMenu: () => {
            const els = [...document.querySelectorAll('.notion-table-menu, .table-trigger-common, #adv-table-drop-indicator, .adv-floating-popover, #std-table-hover-resizer')];
            return els.some(el => el && (el.matches(':hover') || el.matches(':active') || el.style.display === 'block' || el.classList.contains('visible')));
        },

        updateTriggersOnScroll: () => {
            const hoverResizer = document.getElementById('std-table-hover-resizer');
            if (hoverResizer && !TableManager.resizingTable) {
                hoverResizer.style.display = 'none';
            }

            if (typeof AppState === 'undefined' || !AppState.isEditMode || !TableManager.activeCell || !TableManager.currentTable) {
                TableManager.UI.hideTriggers();
                return;
            }
            if (!document.body.contains(TableManager.activeCell) || !document.body.contains(TableManager.currentTable)) {
                TableManager.activeCell = null;
                TableManager.currentTable = null;
                TableManager.UI.hideTriggers();
                return;
            }
            TableManager.UI.showTriggers(TableManager.activeCell, TableManager.currentTable);
        },

        showTriggers: (cell, table) => {
            // Se c'è una selezione estesa attiva a blocchi, non mostrare i controlli di singola cella
            if (TableManager.Selection && TableManager.Selection.selectedCells && TableManager.Selection.selectedCells.length > 1) {
                TableManager.UI.hideTriggers();
                return;
            }

            TableManager.activeCell = cell;
            const cellRect = cell.getBoundingClientRect();
            const tableRect = table.getBoundingClientRect();
            const scrollX = window.scrollX;
            const scrollY = window.scrollY;

            const scrollArea = document.getElementById('editorScrollContent') || document.querySelector('.editor-scroll-content');
            const scrollRect = scrollArea ? scrollArea.getBoundingClientRect() : null;

            const toggleAt = (el, topPx, leftPx, isInBounds, sizeStyles = null) => {
                if (!el) return;
                if (!isInBounds) {
                    el.classList.remove('visible');
                    return;
                }
                el.style.top = (topPx + scrollY) + 'px';
                el.style.left = (leftPx + scrollX) + 'px';
                if (sizeStyles) Object.assign(el.style, sizeStyles);
                el.classList.add('visible');
            };

            const isVertIn = (top, bottom) => !scrollRect || (bottom > scrollRect.top + 2 && top < scrollRect.bottom - 2);
            const isHorizIn = (left, right) => !scrollRect || (right > scrollRect.left - 24 && left < scrollRect.right + 4);

            const tmTop = cellRect.top - 10;
            const tmLeft = cellRect.right - 15;
            toggleAt(
                TableManager.UI.triggerMain,
                tmTop,
                tmLeft,
                isVertIn(tmTop, tmTop + 26) && isHorizIn(tmLeft, tmLeft + 26)
            );

            const trTop = scrollRect ? Math.max(scrollRect.top, cellRect.top) : cellRect.top;
            const trBottom = scrollRect ? Math.min(scrollRect.bottom, cellRect.bottom) : cellRect.bottom;
            const trHeight = Math.max(0, trBottom - trTop);
            const trLeft = tableRect.left - 22;
            toggleAt(
                TableManager.UI.triggerRow,
                trTop,
                trLeft,
                trHeight >= 10 && isHorizIn(trLeft, trLeft + 18),
                { height: trHeight + 'px' }
            );

            const tcTop = tableRect.top - 22;
            const tcLeft = scrollRect ? Math.max(scrollRect.left, cellRect.left) : cellRect.left;
            const tcRight = scrollRect ? Math.min(scrollRect.right, cellRect.right) : cellRect.right;
            const tcWidth = Math.max(0, tcRight - tcLeft);
            toggleAt(
                TableManager.UI.triggerCol,
                tcTop,
                tcLeft,
                isVertIn(tcTop, tcTop + 18) && tcWidth >= 10,
                { width: tcWidth + 'px' }
            );

            const mvTop = tableRect.top - 22;
            const mvLeft = tableRect.left - 22;
            toggleAt(
                TableManager.UI.triggerMove,
                mvTop,
                mvLeft,
                isVertIn(mvTop, mvTop + 20) && isHorizIn(mvLeft, mvLeft + 20)
            );
        },

        hideTriggers: () => {
            if (TableManager.UI.triggerMain) TableManager.UI.triggerMain.classList.remove('visible');
            if (TableManager.UI.triggerRow) TableManager.UI.triggerRow.classList.remove('visible');
            if (TableManager.UI.triggerCol) TableManager.UI.triggerCol.classList.remove('visible');
            if (TableManager.UI.triggerMove) TableManager.UI.triggerMove.classList.remove('visible');
            
            const hoverResizer = document.getElementById('std-table-hover-resizer');
            if (hoverResizer && !TableManager.resizingTable) {
                hoverResizer.style.display = 'none';
            }

            document.querySelectorAll('.std-col-resizer, .floating-std-col-resizer').forEach(el => {
                const parent = el.parentElement;
                el.remove();
                if (parent && parent.style.position === 'relative') {
                    parent.style.position = '';
                    if (parent.getAttribute('style') === '') parent.removeAttribute('style');
                }
            });
        },

        hideMenus: () => {
            if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll();
        },

        openTableMenu: (e) => {
            if (e) e.stopPropagation();
            const table = TableManager.currentTable;
            if (!table) return;

            const currentLayout = table.style.tableLayout;
            const currentWidth = table.style.width;
            let mode = 'auto';
            if (currentLayout === 'fixed') mode = currentWidth === 'max-content' ? 'pixel' : 'percent';
            const isStriped = table.classList.contains('table-striped');
            const isSticky = table.classList.contains('table-sticky-header');

            const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';

            const menuItems = [
                {
                    icon: Icons.layoutAuto, 
                    label: I18n.t('table_ui.layout_menu'), 
                    type: 'submenu',
                    items: [
                        { icon: Icons.columns, label: I18n.t('table_ui.distribute_cols_evenly'), onClick: () => TableManager.distributeColumnsEvenly() },
                        { type: 'divider' },
                        { icon: Icons.layoutAuto, label: I18n.t('table_ui.layout_auto') + (mode === 'auto' ? chk : ''), onClick: () => TableManager.setLayoutMode('auto') },
                        { icon: Icons.percent, label: I18n.t('table_ui.layout_percent') + (mode === 'percent' ? chk : ''), onClick: () => TableManager.setLayoutMode('percent') },
                        { icon: Icons.pixel, label: I18n.t('table_ui.layout_pixel') + (mode === 'pixel' ? chk : ''), onClick: () => TableManager.setLayoutMode('pixel') }
                    ]
                },
                { 
                    icon: Icons.zebraTbl, 
                    label: I18n.t('table_ui.striped_rows') + (isStriped ? chk : ''), 
                    onClick: () => TableManager.toggleZebraCurrent() 
                },
                { 
                    icon: Icons.up, 
                    label: I18n.t('table_ui.sticky_header') + (isSticky ? chk : ''), 
                    onClick: () => TableManager.toggleStickyHeaderCurrent() 
                },
                { type: 'divider' },
                {
                    icon: Icons.file, 
                    label: I18n.t('table_ui.data_exchange'), 
                    type: 'submenu',
                    items: [
                        { icon: Icons.clipboard, label: I18n.t('table_ui.copy_excel'), onClick: () => TableManager.CSV.copyToClipboardAsExcel() },
                        { type: 'divider' },
                        { icon: Icons.editTbl, label: I18n.t('table_ui.edit_csv'), onClick: () => TableManager.CSV.editDataAsCSV() },
                        { icon: Icons.exportCSV, label: I18n.t('table_ui.export_csv'), onClick: () => TableManager.CSV.exportToCSV() }
                    ]
                },
                { type: 'divider' },
                { 
                    icon: Icons.tableDatabase, 
                    label: I18n.t('table_ui.convert_db'), 
                    onClick: () => TableManager.CSV.convertToDatabase() 
                },
                { 
                    icon: Icons.trash, 
                    label: I18n.t('table_ui.delete_table'), 
                    danger: true, 
                    onClick: () => TableManager.UI.performAction('deleteTable') 
                }
            ];

            UI.Menu.buildContextMenu(e.currentTarget.id, menuItems);
        },

        openMainMenu: (e) => {
            if (e) e.stopPropagation();
            const cell = TableManager.activeCell;
            if (!cell) return;

            const svgLeft = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 6h18v2H3V6zm0 5h12v2H3v-2zm0 5h18v2H3v-2z"/></svg>`;
            const svgCenter = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 6h18v2H3V6zm4 5h10v2H7v-2zm-4 5h18v2H3v-2z"/></svg>`;
            const svgRight = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 6h18v2H3V6zm6 5h12v2H9v-2zm-6 5h18v2H3v-2z"/></svg>`;

            const isMergedCell = (parseInt(cell.getAttribute('rowspan')) || 1) > 1 || (parseInt(cell.getAttribute('colspan')) || 1) > 1;
            const activeCellColor = TableManager.getCommonHighlightColor([cell]);
            const menuItems = [];

            if (isMergedCell) {
                menuItems.push({
                    icon: Icons.split,
                    label: I18n.t('table_ui.split_cell'),
                    onClick: () => {
                        TableManager.Selection.selectedCells = [cell];
                        TableManager.Selection.splitCell();
                    }
                });
            }

            menuItems.push({
                type: 'custom',
                html: `
                    <div style="display:flex; justify-content:space-between; padding:0 4px; gap:5px; margin-bottom:5px;">
                        <button class="adv-icon-btn" onclick="TableManager.UI.performAction('alignCell', 'text-left')" title="${I18n.t('table_ui.align_left')}" style="flex:1; justify-content:center; border:1px solid var(--border-color); border-radius:4px; padding:4px; color:var(--text-primary);">${svgLeft}</button>
                        <button class="adv-icon-btn" onclick="TableManager.UI.performAction('alignCell', 'text-center')" title="${I18n.t('table_ui.align_center')}" style="flex:1; justify-content:center; border:1px solid var(--border-color); border-radius:4px; padding:4px; color:var(--text-primary);">${svgCenter}</button>
                        <button class="adv-icon-btn" onclick="TableManager.UI.performAction('alignCell', 'text-right')" title="${I18n.t('table_ui.align_right')}" style="flex:1; justify-content:center; border:1px solid var(--border-color); border-radius:4px; padding:4px; color:var(--text-primary);">${svgRight}</button>
                    </div>
                `
            });

            menuItems.push({
                icon: Icons.palette,
                label: I18n.t('table_ui.cell_bg'),
                type: 'submenu',
                items: [
                    { type: 'custom', html: TableManager.getColorGridHTML('colorCell', activeCellColor) }
                ]
            });

            UI.Menu.buildContextMenu(e.currentTarget.id, menuItems);
        },

        openRowMenu: (e) => {
            if (e) e.stopPropagation();
            const cell = TableManager.activeCell;
            if (!cell) return;
            const row = cell.parentElement;
            if (!row) return;
            const rowCells = Array.from(row.children);
            const isHeaderRow = rowCells.every(c => c.tagName.toLowerCase() === 'th');
            const activeRowColor = TableManager.getCommonHighlightColor(rowCells);
            const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';

            const menuItems = [
                { icon: Icons.up, label: I18n.t('table_ui.row_insert_up'), onClick: () => TableManager.UI.performAction('insertRow', -1) },
                { icon: Icons.down, label: I18n.t('table_ui.row_insert_down'), onClick: () => TableManager.UI.performAction('insertRow', 1) },
                { type: 'divider' },
                { icon: Icons.h, label: I18n.t('table_ui.row_header') + (isHeaderRow ? chk : ''), onClick: () => TableManager.UI.performAction('setRowType', isHeaderRow ? 'td' : 'th') },
                { type: 'divider' },
                { icon: Icons.palette, label: I18n.t('table_ui.row_bg'), type: 'submenu', items: [
                    { type: 'custom', html: TableManager.getColorGridHTML('colorRow', activeRowColor) }
                ]},
                { type: 'divider' },
                { icon: Icons.trash, label: I18n.t('table_ui.row_delete'), danger: true, onClick: () => TableManager.UI.performAction('deleteRow') }
            ];
            UI.Menu.buildContextMenu(e.currentTarget.id, menuItems);
        },

        openColMenu: (e) => {
            if (e) e.stopPropagation();

            const svgLeft = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 6h18v2H3V6zm0 5h12v2H3v-2zm0 5h18v2H3v-2z"/></svg>`;
            const svgCenter = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 6h18v2H3V6zm4 5h10v2H7v-2zm-4 5h18v2H3v-2z"/></svg>`;
            const svgRight = `<svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><path d="M3 6h18v2H3V6zm6 5h12v2H9v-2zm-6 5h18v2H3v-2z"/></svg>`;

            const cell = TableManager.activeCell;
            if (!cell) return;
            const table = cell.closest('table');
            if (!table) return;

            const { grid, cellData } = TableManager.getGridMap(table);
            const cellPos = cellData.get(cell);
            if (!cellPos) return;

            // Verifica rigorosa tramite la matrice 2D su tutta la colonna geometrica
            const colCells = [];
            const seenColCells = new Set();
            for (let y = 0; y < grid.length; y++) {
                const c = grid[y] && grid[y][cellPos.x];
                if (c && !seenColCells.has(c)) {
                    seenColCells.add(c);
                    colCells.push(c);
                }
            }
            const isHeaderCol = grid.every(r => r[cellPos.x] && r[cellPos.x].tagName.toLowerCase() === 'th');
            const activeColColor = TableManager.getCommonHighlightColor(colCells);
            const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';

            const menuItems = [
                { icon: Icons.left, label: I18n.t('table_ui.col_insert_left'), onClick: () => TableManager.UI.performAction('insertCol', -1) },
                { icon: Icons.right, label: I18n.t('table_ui.col_insert_right'), onClick: () => TableManager.UI.performAction('insertCol', 1) },
                { type: 'divider' },
                { type: 'custom', html: `<div class="adv-dropdown-title" style="margin-bottom:4px;">${I18n.t('table_ui.col_align_title')}</div>` },
                { type: 'custom', html: `
                    <div style="display:flex; justify-content:space-between; padding:0 4px; gap:5px; margin-bottom:5px;">
                        <button class="adv-icon-btn" onclick="TableManager.UI.performAction('setColAlign', 'text-left')" title="${I18n.t('table_ui.align_left')}" style="flex:1; justify-content:center; border:1px solid var(--border-color); border-radius:4px; padding:4px; color:var(--text-primary);">${svgLeft}</button>
                        <button class="adv-icon-btn" onclick="TableManager.UI.performAction('setColAlign', 'text-center')" title="${I18n.t('table_ui.align_center')}" style="flex:1; justify-content:center; border:1px solid var(--border-color); border-radius:4px; padding:4px; color:var(--text-primary);">${svgCenter}</button>
                        <button class="adv-icon-btn" onclick="TableManager.UI.performAction('setColAlign', 'text-right')" title="${I18n.t('table_ui.align_right')}" style="flex:1; justify-content:center; border:1px solid var(--border-color); border-radius:4px; padding:4px; color:var(--text-primary);">${svgRight}</button>
                    </div>
                ` },
                { type: 'divider' },
                { icon: Icons.h, label: I18n.t('table_ui.col_header') + (isHeaderCol ? chk : ''), onClick: () => TableManager.UI.performAction('setColType', isHeaderCol ? 'td' : 'th') },
                { type: 'divider' },
                { icon: Icons.palette, label: I18n.t('table_ui.col_bg'), type: 'submenu', items: [
                    { type: 'custom', html: TableManager.getColorGridHTML('colorCol', activeColColor) }
                ]},
                { type: 'divider' },
                { icon: Icons.trash, label: I18n.t('table_ui.col_delete'), danger: true, onClick: () => TableManager.UI.performAction('deleteCol') }
            ];

            UI.Menu.buildContextMenu(e.currentTarget.id, menuItems);
        },

        performAction: (actionType, param) => {
            if (!TableManager.activeCell && (!TableManager.Selection.selectedCells || TableManager.Selection.selectedCells.length === 0)) return;
            if (typeof Editor !== 'undefined') Editor.saveSnapshot();

            const isMultiSelect = TableManager.Selection.selectedCells && TableManager.Selection.selectedCells.length > 0;
            const cellsToProcess = isMultiSelect ? TableManager.Selection.selectedCells : [TableManager.activeCell];

            if (['insertRow', 'deleteRow', 'setRowType', 'insertCol', 'deleteCol', 'setColType', 'deleteTable', 'colorRow', 'colorCol', 'setColAlign'].includes(actionType)) {
                
                const cell = TableManager.activeCell;
                if (!cell) return;
                const row = cell.parentElement;
                if (!row) return;
                const table = cell.closest('table');
                if (!table) return;

                // Calcolo 2D matematico della griglia per gestire correttamente qualsiasi cella fusa (colspan/rowspan)
                const { grid, cellData } = TableManager.getGridMap(table);
                const cellPos = cellData.get(cell);
                if (!cellPos) return;

                const totalRows = grid.length;
                const totalCols = grid[0] ? grid[0].length : 0;

                // =========================================================================
                // INSERIMENTO RIGA (Sopra / Sotto) con gestione esatta di rowspan
                // =========================================================================
                if (actionType === 'insertRow') {
                    const insertY = param === -1 ? cellPos.y : cellPos.maxY + 1;
                    const newTr = document.createElement('tr');
                    const expandedCells = new Set();

                    for (let x = 0; x < totalCols; x++) {
                        let spanningCell = null;
                        if (insertY > 0 && insertY <= totalRows) {
                            const candidate = grid[insertY - 1][x];
                            if (candidate) {
                                const cInfo = cellData.get(candidate);
                                if (cInfo && cInfo.y < insertY && cInfo.maxY >= insertY) {
                                    spanningCell = candidate;
                                }
                            }
                        }

                        if (spanningCell) {
                            // La cella attraversa la linea di taglio orizzontale: estendiamo il suo rowspan
                            if (!expandedCells.has(spanningCell)) {
                                expandedCells.add(spanningCell);
                                const currentRs = parseInt(spanningCell.getAttribute('rowspan')) || 1;
                                spanningCell.setAttribute('rowspan', currentRs + 1);
                            }
                            const cInfo = cellData.get(spanningCell);
                            x = cInfo.maxX; // Salta le colonne coperte da questa cella
                        } else {
                            // Confine pulito: inseriamo una nuova cella nella riga newTr
                            const refCell = (insertY < totalRows && grid[insertY][x]) ? grid[insertY][x] : (grid[Math.max(0, insertY - 1)][x] || cell);
                            const isAllThRow = (insertY < totalRows && table.rows[insertY])
                                ? Array.from(table.rows[insertY].children).every(c => c.tagName.toLowerCase() === 'th')
                                : (insertY === 0);
                            const tag = (isAllThRow || (refCell && refCell.tagName.toLowerCase() === 'th')) ? 'th' : 'td';

                            const newCell = document.createElement(tag);
                            newCell.innerHTML = '<br>';
                            newCell.setAttribute('contenteditable', 'true');
                            if (refCell && refCell.className) {
                                const cleanClass = refCell.className.replace(/\badv-cell-selected\b/g, '').trim();
                                if (cleanClass) newCell.className = cleanClass;
                            }
                            if (refCell && refCell.style.textAlign) {
                                newCell.style.textAlign = refCell.style.textAlign;
                            }
                            newTr.appendChild(newCell);
                        }
                    }

                    const tbody = table.querySelector('tbody') || table;
                    if (insertY < table.rows.length) {
                        const targetRow = table.rows[insertY];
                        targetRow.parentNode.insertBefore(newTr, targetRow);
                    } else {
                        tbody.appendChild(newTr);
                    }

                    TableManager.currentTable = table;
                    TableManager.setLayoutMode('auto', true);
                }

                // =========================================================================
                // ELIMINAZIONE RIGA con salvaguardia celle rowspan
                // =========================================================================
                else if (actionType === 'deleteRow') {
                    const deleteY = cellPos.y;

                    if (totalRows <= 1) {
                        const wrap = table.closest('.simple-table-wrapper');
                        if (wrap) wrap.remove(); else table.remove();
                        TableManager.activeCell = null;
                    } else {
                        const processedCells = new Set();

                        for (let x = 0; x < totalCols; x++) {
                            const c = grid[deleteY][x];
                            if (!c || processedCells.has(c)) continue;
                            processedCells.add(c);

                            const cInfo = cellData.get(c);
                            if (!cInfo) continue;

                            if (cInfo.h > 1) {
                                if (cInfo.y === deleteY) {
                                    // La cella comincia sulla riga cancellata: spostala sulla riga sottostante con rowspan - 1
                                    const nextRow = table.rows[deleteY + 1];
                                    if (nextRow) {
                                        const newRs = cInfo.h - 1;
                                        if (newRs > 1) c.setAttribute('rowspan', newRs);
                                        else c.removeAttribute('rowspan');

                                        let insertBeforeCell = null;
                                        for (let nx = cInfo.maxX + 1; nx < totalCols; nx++) {
                                            const nextCandidate = grid[deleteY + 1][nx];
                                            if (nextCandidate && nextCandidate.parentNode === nextRow) {
                                                insertBeforeCell = nextCandidate;
                                                break;
                                            }
                                        }
                                        if (insertBeforeCell) {
                                            nextRow.insertBefore(c, insertBeforeCell);
                                        } else {
                                            nextRow.appendChild(c);
                                        }
                                    }
                                } else {
                                    // La cella cominciava sopra: riduci semplicemente il rowspan
                                    const newRs = cInfo.h - 1;
                                    if (newRs > 1) c.setAttribute('rowspan', newRs);
                                    else c.removeAttribute('rowspan');
                                }
                            }
                        }

                        table.deleteRow(deleteY);
                        TableManager.activeCell = null;
                        TableManager.currentTable = table;
                        TableManager.setLayoutMode('auto', true);
                    }
                }

                // =========================================================================
                // INSERIMENTO COLONNA (Sinistra / Destra) con gestione esatta di colspan
                // =========================================================================
                else if (actionType === 'insertCol') {
                    const insertX = param === -1 ? cellPos.x : cellPos.maxX + 1;
                    const expandedCells = new Set();

                    for (let y = 0; y < totalRows; y++) {
                        const tr = table.rows[y];
                        if (!tr) continue;

                        let spanningCell = null;
                        if (insertX > 0 && insertX <= totalCols) {
                            const candidate = grid[y][insertX - 1];
                            if (candidate) {
                                const cInfo = cellData.get(candidate);
                                if (cInfo && cInfo.x < insertX && cInfo.maxX >= insertX) {
                                    spanningCell = candidate;
                                }
                            }
                        }

                        if (spanningCell) {
                            // La cella attraversa la linea di taglio verticale: estendiamo il suo colspan
                            if (!expandedCells.has(spanningCell)) {
                                expandedCells.add(spanningCell);
                                const currentCs = parseInt(spanningCell.getAttribute('colspan')) || 1;
                                spanningCell.setAttribute('colspan', currentCs + 1);
                            }
                        } else {
                            // Confine pulito: inseriamo una nuova cella nella riga tr
                            const refCell = (insertX < totalCols && grid[y][insertX]) ? grid[y][insertX] : (grid[y][Math.max(0, insertX - 1)] || cell);
                            const isAllThRow = Array.from(tr.children).every(c => c.tagName.toLowerCase() === 'th');
                            const tag = (isAllThRow || (refCell && refCell.tagName.toLowerCase() === 'th')) ? 'th' : 'td';

                            const newCell = document.createElement(tag);
                            newCell.innerHTML = '<br>';
                            newCell.setAttribute('contenteditable', 'true');
                            if (refCell && refCell.className) {
                                const cleanClass = refCell.className.replace(/\badv-cell-selected\b/g, '').trim();
                                if (cleanClass) newCell.className = cleanClass;
                            }
                            if (refCell && refCell.style.textAlign) {
                                newCell.style.textAlign = refCell.style.textAlign;
                            }

                            // Posizionamento esatto prima della cella successiva in questa riga
                            let nextCellInRow = null;
                            for (let x = insertX; x < totalCols; x++) {
                                const cCandidate = grid[y][x];
                                if (cCandidate && cCandidate.parentNode === tr) {
                                    const cInfo = cellData.get(cCandidate);
                                    if (cInfo && cInfo.y === y && cInfo.x >= insertX) {
                                        nextCellInRow = cCandidate;
                                        break;
                                    }
                                }
                            }

                            if (nextCellInRow) {
                                tr.insertBefore(newCell, nextCellInRow);
                            } else {
                                tr.appendChild(newCell);
                            }
                        }
                    }

                    TableManager.currentTable = table;
                    TableManager.setLayoutMode('auto', true);
                }

                // =========================================================================
                // ELIMINAZIONE COLONNA con salvaguardia celle colspan
                // =========================================================================
                else if (actionType === 'deleteCol') {
                    const deleteX = cellPos.x;

                    if (totalCols <= 1) {
                        const wrap = table.closest('.simple-table-wrapper');
                        if (wrap) wrap.remove(); else table.remove();
                        TableManager.activeCell = null;
                    } else {
                        const processedCells = new Set();

                        for (let y = 0; y < totalRows; y++) {
                            const c = grid[y][deleteX];
                            if (!c || processedCells.has(c)) continue;
                            processedCells.add(c);

                            const cInfo = cellData.get(c);
                            if (!cInfo) continue;

                            if (cInfo.w > 1) {
                                // Cell spans across multiple columns!
                                const newCs = cInfo.w - 1;
                                if (newCs > 1) c.setAttribute('colspan', newCs);
                                else c.removeAttribute('colspan');
                            } else {
                                c.remove();
                            }
                        }

                        // Pulizia righe rimaste completamente prive di celle
                        const remainingRows = Array.from(table.rows);
                        for (let r of remainingRows) {
                            if (r.cells.length === 0) {
                                r.remove();
                            }
                        }

                        if (table.rows.length === 0) {
                            const wrap = table.closest('.simple-table-wrapper');
                            if (wrap) wrap.remove(); else table.remove();
                        }

                        TableManager.activeCell = null;
                        TableManager.currentTable = table;
                        TableManager.setLayoutMode('auto', true);
                    }
                }

                // =========================================================================
                // ALTRE AZIONI DI RIGA E COLONNA (Preservazione span e matrici 2D)
                // =========================================================================
                else if (actionType === 'setRowType') {
                    const newTag = param.toLowerCase();
                    const oldIndex = Array.from(row.children).indexOf(cell);
                    const cells = Array.from(row.children);
                    const newRow = document.createElement('tr');
                    cells.forEach(oldCell => {
                        const newCell = document.createElement(newTag);
                        newCell.innerHTML = oldCell.innerHTML;
                        if (oldCell.className) newCell.className = oldCell.className;
                        newCell.setAttribute('contenteditable', 'true');
                        if (oldCell.style.textAlign) newCell.style.textAlign = oldCell.style.textAlign;
                        if (oldCell.hasAttribute('colspan')) newCell.setAttribute('colspan', oldCell.getAttribute('colspan'));
                        if (oldCell.hasAttribute('rowspan')) newCell.setAttribute('rowspan', oldCell.getAttribute('rowspan'));
                        if (newCell.getAttribute('class') === '') newCell.removeAttribute('class');
                        newRow.appendChild(newCell);
                    });
                    row.parentNode.replaceChild(newRow, row);
                    if (oldIndex >= 0 && newRow.children[oldIndex]) {
                        TableManager.activeCell = newRow.children[oldIndex];
                    }
                }
                else if (actionType === 'colorRow') {
                    Array.from(row.children).forEach(c => {
                        c.className = c.className.replace(/hl-c\d+/g, '').trim();
                        if (param) c.classList.add(param);
                        if (c.getAttribute('class') === '') c.removeAttribute('class');
                    });
                }
                else if (actionType === 'setColType') {
                    const newTag = param.toLowerCase();
                    const processed = new Set();
                    for (let y = 0; y < totalRows; y++) {
                        const oldCell = grid[y][cellPos.x];
                        if (oldCell && !processed.has(oldCell)) {
                            processed.add(oldCell);
                            const newCell = document.createElement(newTag);
                            newCell.innerHTML = oldCell.innerHTML;
                            if (oldCell.className) newCell.className = oldCell.className;
                            newCell.setAttribute('contenteditable', 'true');
                            if (oldCell.style.textAlign) newCell.style.textAlign = oldCell.style.textAlign;
                            if (oldCell.hasAttribute('colspan')) newCell.setAttribute('colspan', oldCell.getAttribute('colspan'));
                            if (oldCell.hasAttribute('rowspan')) newCell.setAttribute('rowspan', oldCell.getAttribute('rowspan'));
                            if (newCell.getAttribute('class') === '') newCell.removeAttribute('class');
                            
                            const isOldActive = (oldCell === TableManager.activeCell);
                            oldCell.parentNode.replaceChild(newCell, oldCell);
                            if (isOldActive) {
                                TableManager.activeCell = newCell;
                            }
                        }
                    }
                }
                else if (actionType === 'colorCol') {
                    const processed = new Set();
                    for (let y = 0; y < totalRows; y++) {
                        const c = grid[y][cellPos.x];
                        if (c && !processed.has(c)) {
                            processed.add(c);
                            c.className = c.className.replace(/hl-c\d+/g, '').trim();
                            if (param) c.classList.add(param);
                            if (c.getAttribute('class') === '') c.removeAttribute('class');
                        }
                    }
                }
                else if (actionType === 'setColAlign') {
                    const processed = new Set();
                    for (let y = 0; y < totalRows; y++) {
                        const c = grid[y][cellPos.x];
                        if (c && !processed.has(c)) {
                            processed.add(c);
                            c.classList.remove('text-left', 'text-center', 'text-right');
                            if (param) c.classList.add(param);
                            if (c.getAttribute('class') === '') c.removeAttribute('class');
                        }
                    }
                }
                else if (actionType === 'deleteTable') {
                    if (confirm(I18n.t('table_ui.confirm_delete_table'))) {
                        const wrap = table.closest('.simple-table-wrapper');
                        if (wrap) wrap.remove();
                        else table.remove();
                        TableManager.activeCell = null;
                        TableManager.currentTable = null;
                    }
                }
            } 
            else if (actionType === 'colorCell') {
                cellsToProcess.forEach(c => {
                    c.className = c.className.replace(/hl-c\d+/g, '').trim();
                    if (param) c.classList.add(param);
                });
            }
            else if (actionType === 'alignCell') {
                cellsToProcess.forEach(c => {
                    c.classList.remove('text-left', 'text-center', 'text-right');
                    if (param) c.classList.add(param);
                });
            }
            else if (actionType === 'toggleBold') {
                const sel = window.getSelection();
                cellsToProcess.forEach(c => {
                    const range = document.createRange();
                    range.selectNodeContents(c);
                    sel.removeAllRanges();
                    sel.addRange(range);
                    document.execCommand('bold', false, null);
                });
                sel.removeAllRanges();
            }

            UI.Menu.closeAll(true);
            TableManager.UI.hideTriggers();
            if (typeof TableManager.Selection.clearSelection === 'function') TableManager.Selection.clearSelection();
            if (typeof Store !== 'undefined') Store.triggerAutoSave();
        }
    }
});