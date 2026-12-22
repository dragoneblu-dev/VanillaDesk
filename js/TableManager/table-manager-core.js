/**
 * table-manager-core.js
 * Inizializzazione, Isolamento Leggero e funzioni di utilità base per Tabelle Semplici.
 * FIX LAYOUT W3C: Introdotto l'uso di <colgroup> e <col> per il dimensionamento. 
 * Questo scavalca il limite nativo dei browser che bloccava il ridimensionamento
 * se la prima riga della tabella conteneva celle unite (colspan).
 * FEAT DISTRIBUTE COLS: Distribuzione uniforme della larghezza delle colonne al 100%.
 * FEAT STICKY HEADER: Toggle per fissare l'intestazione allo scorrimento verticale.
 * FEAT CONTINUITÀ PROPORZIONI: La conversione da 'auto' a 'percent' rileva a freddo
 * le larghezze naturali preesistenti evitando la ridistribuzione a parti uguali.
 * FEAT ACTIVE COLOR SWATCH: Aggiunto getCommonHighlightColor e parametro activeColor su getColorGridHTML.
 */

window.TableManager = {
    activeCell: null,
    currentTable: null,
    editingTable: null,

    UI: {},
    Selection: {},
    Drag: {},
    CSV: {},

    init: () => {
        try { document.execCommand("enableObjectResizing", false, false); } catch (e) {}
        
        if (typeof WidgetManager !== 'undefined') {
            WidgetManager.register('simple-table', TableManager);
        }

        setTimeout(() => {
            if (typeof TableManager.UI.initTriggers === 'function') TableManager.UI.initTriggers();
            if (typeof TableManager.Selection.init === 'function') TableManager.Selection.init();
            if (typeof TableManager.Drag.init === 'function') TableManager.Drag.init();
        }, 50);
    },

    hideTriggers: () => { if (typeof TableManager.UI.hideTriggers === 'function') TableManager.UI.hideTriggers(); },
    hideMenus: () => { if (typeof TableManager.UI.hideMenus === 'function') TableManager.UI.hideMenus(); },
    checkSelection: () => { if (typeof TableManager.UI.checkSelection === 'function') TableManager.UI.checkSelection(); },
    
    openCreationModal: () => {
        if (typeof TableManager.CSV.openCreationModal === 'function') {
            TableManager.CSV.openCreationModal();
        }
    },
    
    editCurrentTable: (tableNode) => {
        TableManager.currentTable = tableNode;
        if (typeof TableManager.CSV.editDataAsCSV === 'function') {
            TableManager.CSV.editDataAsCSV();
        }
    },

    getGridMap: (table) => {
        const grid = [];
        const cellData = new Map();
        
        // Raccogliamo solo le righe vere (ignorando eventuali colgroup)
        const rows = Array.from(table.rows);
        
        for (let r = 0; r < rows.length; r++) {
            if (!grid[r]) grid[r] = [];
            const row = rows[r];
            let x = 0;
            
            for (let c = 0; c < row.cells.length; c++) {
                const cell = row.cells[c];
                
                while (grid[r][x]) { x++; }
                
                const rs = parseInt(cell.getAttribute('rowspan')) || 1;
                const cs = parseInt(cell.getAttribute('colspan')) || 1;
                
                cellData.set(cell, { 
                    x: x, 
                    y: r, 
                    w: cs, 
                    h: rs, 
                    maxX: x + cs - 1, 
                    maxY: r + rs - 1 
                });
                
                for (let yy = 0; yy < rs; yy++) {
                    if (!grid[r + yy]) grid[r + yy] = [];
                    for (let xx = 0; xx < cs; xx++) {
                        grid[r + yy][x + xx] = cell;
                    }
                }
                x += cs;
            }
        }
        return { grid, cellData };
    },

    mountAll: (container = document) => {
        const root = container.id === 'noteContent' ? container : (container.querySelector ? container.querySelector('#noteContent') || container : document);
        
        const nakedTables = root.querySelectorAll('table:not(.adv-table)');
        nakedTables.forEach(table => {
            if (table.closest('.simple-table-wrapper')) return; 
            
            const wrapper = document.createElement('div');
            wrapper.className = 'adv-widget-shell simple-table-wrapper';
            wrapper.setAttribute('data-widget-type', 'simple-table');
            
            const uniqueId = 'stbl_' + (typeof Store !== 'undefined' ? Store.generateId() : Date.now());
            wrapper.id = uniqueId;
            
            table.parentNode.insertBefore(wrapper, table);
            wrapper.appendChild(table);
        });

        const wrappers = root.querySelectorAll('.simple-table-wrapper, [data-widget-type="simple-table"]');
        wrappers.forEach(wrapper => {
            const isEdit = typeof AppState !== 'undefined' ? AppState.isEditMode : false;
            if (!wrapper.id) wrapper.id = 'stbl_' + (typeof Store !== 'undefined' ? Store.generateId() : Date.now());
            
            wrapper.setAttribute('contenteditable', 'false'); 
            
            wrapper.querySelectorAll('td, th').forEach(cell => {
                cell.setAttribute('contenteditable', isEdit ? 'true' : 'false');
            });
        });
    },

    getCommonHighlightColor: (cells) => {
        if (!cells || cells.length === 0) return null;
        const getHl = (c) => {
            if (!c || !c.classList) return '';
            return Array.from(c.classList).find(name => /^hl-c\d+$/.test(name)) || '';
        };
        const first = getHl(cells[0]);
        if (!first) return null;
        return cells.every(c => getHl(c) === first) ? first : null;
    },

    getColorGridHTML: (actionType, activeColor = null) => {
        const swatches = [
            { cls: 'hl-c1', title: 'Grigio' },
            { cls: 'hl-c2', title: 'Grigio Scuro' },
            { cls: 'hl-c3', title: 'Marrone' },
            { cls: 'hl-c4', title: 'Arancione' },
            { cls: 'hl-c5', title: 'Giallo' },
            { cls: 'hl-c6', title: 'Verde' },
            { cls: 'hl-c7', title: 'Blu' },
            { cls: 'hl-c8', title: 'Viola' },
            { cls: 'hl-c9', title: 'Rosa' },
            { cls: 'hl-c10', title: 'Rosso' }
        ];

        const swatchesHtml = swatches.map(s => {
            const activeCls = activeColor === s.cls ? ' active' : '';
            return `<div class="color-swatch ${s.cls}${activeCls}" onclick="TableManager.UI.performAction('${actionType}', '${s.cls}')" title="${s.title}"></div>`;
        }).join('');

        return `
            <div class="color-grid" style="padding:5px; display:grid; grid-template-columns: repeat(5, 1fr); gap:6px;">
                <div class="color-swatch bg-none" onclick="TableManager.UI.performAction('${actionType}', '')" title="Nessuno (Pulisci)"></div>
                ${swatchesHtml}
            </div>
        `;
    },

    _stripLegacyWidths: (table) => {
        // Pulisce tutti gli stili width dalle celle, lasciando il controllo al <colgroup>
        const allCells = table.querySelectorAll('td, th');
        allCells.forEach(c => {
            c.removeAttribute('width');
            c.removeAttribute('height');
            c.style.width = '';
            c.style.maxWidth = '';
            c.style.minWidth = '';
        });
    },

    _ensureColgroup: (table, colCount) => {
        let colgroup = table.querySelector('colgroup');
        if (!colgroup || colgroup.children.length !== colCount) {
            if (colgroup) colgroup.remove();
            colgroup = document.createElement('colgroup');
            for (let i = 0; i < colCount; i++) {
                colgroup.appendChild(document.createElement('col'));
            }
            table.insertBefore(colgroup, table.firstChild);
        }
        return colgroup;
    },

    setLayoutMode: (mode, silent = false) => {
        const table = TableManager.editingTable || TableManager.currentTable;
        if (!table) return;

        const { grid, cellData } = TableManager.getGridMap(table);
        const colCount = grid[0] ? grid[0].length : 0;
        if (colCount <= 0) return;

        if (mode === 'auto') {
            TableManager._stripLegacyWidths(table);
            table.style.width = '100%';
            table.style.tableLayout = 'auto';
            const existingColgroup = table.querySelector('colgroup');
            if (existingColgroup) existingColgroup.remove();
        }
        else if (mode === 'percent' || mode === 'pixel') {
            // Misurazione naturale a freddo prima di alterare il layout a 'fixed'
            const tableWidth = table.getBoundingClientRect().width || 1;
            const colWidths = [];

            for (let x = 0; x < colCount; x++) {
                let repCell = null;
                for (let y = 0; y < grid.length; y++) {
                    let cell = grid[y][x];
                    if (cell && cellData.get(cell).x === x && cellData.get(cell).w === 1) {
                        repCell = cell; break;
                    }
                }
                colWidths[x] = repCell ? repCell.getBoundingClientRect().width : (tableWidth / colCount);
            }

            const totalWidth = colWidths.reduce((sum, w) => sum + w, 0) || tableWidth;

            TableManager._stripLegacyWidths(table);
            table.style.width = mode === 'percent' ? '100%' : 'max-content';
            table.style.tableLayout = 'fixed';

            const colgroup = TableManager._ensureColgroup(table, colCount);

            for (let x = 0; x < colCount; x++) {
                let wStr = mode === 'percent' 
                    ? ((colWidths[x] / totalWidth) * 100).toFixed(2) + '%' 
                    : Math.round(colWidths[x]) + 'px';
                colgroup.children[x].style.width = wStr;
            }
        }

        if (!silent) {
            if (typeof Editor !== 'undefined') Editor.saveSnapshot();
            if (typeof Store !== 'undefined') Store.triggerAutoSave();
            if (typeof TableManager.UI.hideTriggers === 'function') TableManager.UI.hideTriggers();
        }
    },

    toggleZebraCurrent: () => {
        const table = TableManager.currentTable || TableManager.editingTable || (TableManager.activeCell ? TableManager.activeCell.closest('table') : null);
        if (table) {
            table.classList.toggle('table-striped');
            if (typeof Editor !== 'undefined') Editor.saveSnapshot();
            if (typeof Store !== 'undefined') Store.triggerAutoSave();
        }
    },

    toggleStickyHeaderCurrent: () => {
        const table = TableManager.currentTable || TableManager.editingTable || (TableManager.activeCell ? TableManager.activeCell.closest('table') : null);
        if (table) {
            table.classList.toggle('table-sticky-header');
            if (typeof Editor !== 'undefined') Editor.saveSnapshot();
            if (typeof Store !== 'undefined') Store.triggerAutoSave();
        }
    },

    distributeColumnsEvenly: () => {
        const table = TableManager.currentTable || TableManager.editingTable || (TableManager.activeCell ? TableManager.activeCell.closest('table') : null);
        if (!table) return;

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();

        TableManager._stripLegacyWidths(table);

        const { grid } = TableManager.getGridMap(table);
        const colCount = grid[0] ? grid[0].length : 0;
        if (colCount <= 0) return;

        table.style.width = '100%';
        table.style.tableLayout = 'fixed';

        const colgroup = TableManager._ensureColgroup(table, colCount);
        const equalPct = (100 / colCount).toFixed(2) + '%';

        for (let x = 0; x < colCount; x++) {
            colgroup.children[x].style.width = equalPct;
        }

        if (typeof Store !== 'undefined') Store.triggerAutoSave();
        if (typeof TableManager.UI.hideTriggers === 'function') TableManager.UI.hideTriggers();
        if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
            UI.showToast(I18n.t('table_ui.distribute_cols_toast'), "info");
        }
    }
};

document.addEventListener('DOMContentLoaded', TableManager.init);