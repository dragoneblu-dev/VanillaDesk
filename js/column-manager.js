/**
 * ColumnManager.js
 * Modulo per il Widget Testo a Colonne (Continua vs Indipendenti)
 * Soddisfa i requisiti: Ridimensionamento a passi del 5%.
 * FIX INSERIMENTO: Sostituzione netta delle righe vuote per impedire la corruzione del DOM (Nesting p > div) e barriera anti-annidamento in altri widget.
 * FEAT UX: Aggiunto Tooltip dinamico che segue il mouse durante il resize per indicare le percentuali delle colonne.
 * FEAT DRAG HANDLE & PARITY: Aggiunta maniglia di selezione e spostamento (drag & drop) conforme a tutti gli altri widget.
 * FEAT PROGRAMMATIC HELPERS: Aggiunti createFromContents, syncStateFromDOM e insertColumnAt per creazione/espansione colonne da Drag & Drop.
 * FIX SETCOLUMNS REDUCTION: Sincronizzazione dal DOM vivo, eliminazione prioritaria delle colonne vuote (spazi/a capo) e accodamento dell'ultima colonna alla precedente se tutte piene, con snapshot Undo.
 * FIX MEDIA HYDRATION & STORAGE SANITIZATION: Richiamo a Editor.hydrateMedia in render() per risolvere il mancato caricamento immagini al primo open workspace, sanitizzazione di state.contents (rimozione blob:/broken/search-highlight) e unwrap pulito in destroyAndUnwrap.
 * FIX RESIZE UNDO/REDO & ZERO-DELTA: Snapshot pre-resize catturato in startResize e registrato in undoStack prima di applicare le nuove larghezze in handleMouseUp; ripristino immediato alle larghezze iniziali se snappedDelta torna a 0.
 * CLEANUP MENU COLONNE: Rimossa la voce ridondante "Elimina" da ColumnManager.openMenu.
 * FEAT UNIFIED DRAG/OPTIONS HANDLE: Rimossa .columns-opt-btn (⚙️); la maniglia .columns-drag-handle (⠿) gestisce sia drag sia menu contestuale (con guardia anti-drag).
 * COMPACT SPACING & LINE BREAK MENU: Ridotto il margine esterno del widget colonne in render() e aggiunta la voce "Inserisci riga sotto" in openMenu().
 */

const ColumnManager = {
    resizingData: null,

    init: () => {
        document.addEventListener('mousemove', ColumnManager.handleMouseMove);
        document.addEventListener('mouseup', ColumnManager.handleMouseUp);
    },

    getState: (id) => {
        if (!AppState.databases) AppState.databases = {};
        const trueId = id.split('_cited_')[0];
        return AppState.databases[trueId] || null;
    },

    setState: (id, state) => {
        if (!AppState.databases) AppState.databases = {};
        const trueId = id.split('_cited_')[0];
        AppState.databases[trueId] = state;
    },

    _isColumnContentEmpty: (html) => {
        if (!html || typeof html !== 'string') return true;
        const tmp = document.createElement('div');
        tmp.innerHTML = html;
        const text = (tmp.textContent || '').replace(/[\u200B\uFEFF\u00A0\s\r\n]/g, '');
        if (text.length > 0) return false;
        if (tmp.querySelector('img, audio, video, iframe, input, svg, table, hr, .adv-inline-shell, .adv-widget-shell')) {
            return false;
        }
        return true;
    },

    _sanitizeColumnHTMLForStorage: (html) => {
        if (!html || typeof html !== 'string') return html || '';
        const needsClean = html.includes('data-image-ref') ||
                           html.includes('data-audio-ref') ||
                           html.includes('broken-image') ||
                           html.includes('data-broken') ||
                           html.includes('search-highlight') ||
                           html.includes('blob:');
        if (!needsClean) return html;

        const tmp = document.createElement('div');
        tmp.innerHTML = html;

        tmp.querySelectorAll('img[data-image-ref]').forEach(img => {
            img.removeAttribute('src');
            img.classList.remove('broken-image');
            img.removeAttribute('data-broken');
        });
        tmp.querySelectorAll('audio[data-audio-ref]').forEach(aud => {
            aud.removeAttribute('src');
        });

        if (html.includes('search-highlight') && typeof Editor !== 'undefined' && typeof Editor.stripTransientArtifacts === 'function') {
            Editor.stripTransientArtifacts(tmp, { removeSearchHighlights: true, removeMarkedShadows: false });
        }

        return tmp.innerHTML;
    },

    _mergeColumnFragments: (fragments) => {
        const nonEmpty = (fragments || []).filter(f => !ColumnManager._isColumnContentEmpty(f));
        if (nonEmpty.length === 0) return '<p><br></p>';

        const blockBoundaryStartRegex = /^\s*<(p|ul|ol|h[1-6]|blockquote|div|table|hr)\b/i;
        const blockBoundaryEndRegex = /<\/(p|ul|ol|h[1-6]|blockquote|div|table)>\s*$/i;

        let merged = nonEmpty[0];
        for (let i = 1; i < nonEmpty.length; i++) {
            const nextHtml = nonEmpty[i];
            if (blockBoundaryEndRegex.test(merged) || blockBoundaryStartRegex.test(nextHtml)) {
                merged += nextHtml;
            } else {
                merged += '<br>' + nextHtml;
            }
        }
        return merged;
    },

    createFromContents: (contents, mode = 'independent') => {
        const id = 'adv_cols_' + Store.generateId();
        const safeContents = Array.isArray(contents) && contents.length > 0
            ? contents.map(c => ColumnManager._sanitizeColumnHTMLForStorage(c))
            : ['<p><br></p>', '<p><br></p>'];
        const count = safeContents.length;
        const state = {
            columns: count,
            mode: mode,
            contents: safeContents,
            widths: Array(count).fill(100 / count)
        };
        ColumnManager.setState(id, state);

        let wrapper;
        if (typeof WidgetManager !== 'undefined') {
            wrapper = WidgetManager.createShell('columns', id);
        } else {
            wrapper = document.createElement('div');
            wrapper.className = 'adv-widget-shell widget-type-columns';
            wrapper.id = id;
            wrapper.contentEditable = "false";
            wrapper.setAttribute('data-widget-type', 'columns');
        }
        return { id, wrapper };
    },

    syncStateFromDOM: (id) => {
        const wrapper = document.getElementById(id);
        if (!wrapper) return;
        const state = ColumnManager.getState(id);
        if (!state) return;

        const existingWrap = wrapper.querySelector('.adv-columns-container-wrap');
        if (!existingWrap) return;

        if (state.mode === 'independent') {
            const boxes = existingWrap.querySelectorAll('.col-box');
            if (boxes.length > 0) {
                state.contents = Array.from(boxes).map(b => ColumnManager._sanitizeColumnHTMLForStorage(b.innerHTML));
            }
        } else {
            const cont = existingWrap.querySelector('.adv-columns-continuous');
            if (cont) state.contents = [ColumnManager._sanitizeColumnHTMLForStorage(cont.innerHTML)];
        }
        ColumnManager.setState(id, state);
    },

    insertColumnAt: (id, insertIdx, htmlContent) => {
        const wrapper = document.getElementById(id);
        const state = ColumnManager.getState(id);
        if (!wrapper || !state || state.mode !== 'independent' || state.columns >= 3) return false;

        ColumnManager.syncStateFromDOM(id);

        const contents = Array.isArray(state.contents) ? [...state.contents] : [];
        const safeIdx = Math.max(0, Math.min(contents.length, insertIdx));
        contents.splice(safeIdx, 0, ColumnManager._sanitizeColumnHTMLForStorage(htmlContent || '<p><br></p>'));

        state.columns = contents.length;
        state.contents = contents;
        state.widths = Array(state.columns).fill(100 / state.columns);

        ColumnManager.setState(id, state);

        const body = wrapper.querySelector('.widget-body');
        if (body) body.innerHTML = '';

        ColumnManager.render(id);
        return true;
    },

    onDragStart: (e, id) => {
        if (!AppState.isEditMode) return;
        AppState.draggedBlockId = id;
        AppState.draggedBlockType = 'columns';
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', id);
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll();
    },

    onDragEnd: (e) => {
        AppState.draggedBlockId = null;
        AppState.draggedBlockType = null;
    },

    insert: () => {
        if (!AppState.isEditMode) return;
        Editor.restoreSelection();
        UI.Menu.closeAll(true);

        const selection = window.getSelection();
        if (!selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        let checkNode = range.commonAncestorContainer;
        if (checkNode && checkNode.nodeType === 3) checkNode = checkNode.parentNode;

        if (checkNode && checkNode.closest && checkNode.closest('.widget-type-columns, .simple-table-wrapper, pre.code-content, .adv-widget-shell')) {
            alert(I18n.t('format_blocks.alert_columns_barrier'));
            return;
        }

        Editor.saveSnapshot();
        const id = 'adv_cols_' + Store.generateId();

        let selectedHTML = '';
        if (!selection.isCollapsed) {
            const tempDiv = document.createElement('div');
            tempDiv.appendChild(range.cloneContents());
            selectedHTML = ColumnManager._sanitizeColumnHTMLForStorage(tempDiv.innerHTML.trim());
        }

        let state;
        if (selectedHTML !== '') {
            state = { columns: 2, mode: 'continuous', contents: [selectedHTML] };
        } else {
            state = { columns: 2, mode: 'independent', contents: ['<p><br></p>', '<p><br></p>'], widths: [50, 50] };
        }

        ColumnManager.setState(id, state);

        let wrapper;
        if (typeof WidgetManager !== 'undefined') {
            wrapper = WidgetManager.createShell('columns', id);
        } else {
            wrapper = document.createElement('div');
            wrapper.className = 'adv-widget-shell widget-type-columns';
            wrapper.id = id;
            wrapper.contentEditable = "false";
            wrapper.setAttribute('data-widget-type', 'columns');
        }

        let node = range.commonAncestorContainer;
        if (node.nodeType === 3) node = node.parentNode;

        // 1. Cerca il blocco contenitore più vicino al cursore (paragrafo, div, intestazione)
        let targetBlock = node ? node.closest('p, div, li, h1, h2, h3, h4, h5, h6') : null;
        
        // 2. Verifica se il blocco trovato è "vuoto" (ignorando spazi invisibili, a capo e ritorni a carrello)
        // Assicurandosi anche di non eliminare accidentalmente l'intero editor (id !== 'noteContent')
        const isEmptyBlock = targetBlock && targetBlock.id !== 'noteContent' && targetBlock.textContent.replace(/[\u200B\n\r]/g, '').trim() === '';

        if (selectedHTML === '' && isEmptyBlock) {
            // 3a. Se la riga è vuota, la SOSTITUISCE interamente con il nuovo widget.
            // Questo previene il bug del "Nesting" in cui il widget finisce dentro un <p>
            targetBlock.parentNode.replaceChild(wrapper, targetBlock);
        } else {
            // 3b. Se la riga contiene testo, NON la distrugge. Inserisce il widget spaccando il testo
            // nel punto esatto in cui si trova il cursore.
            range.deleteContents();
            range.insertNode(wrapper);
        }

        // 4. Crea un nuovo paragrafo vuoto (<br>) e lo posiziona subito DOPO il widget appena inserito.
        // Questo permette all'utente di avere un punto in cui cliccare per continuare a scrivere.
        const p = document.createElement('p'); 
        p.innerHTML = '<br>';
        wrapper.parentNode.insertBefore(p, wrapper.nextSibling);

        ColumnManager.render(id);
        Store.triggerAutoSave();
    },

    mountAll: (container = document) => {
        const wrappers = container.querySelectorAll('[data-widget-type="columns"]');
        const seenIds = new Set();

        wrappers.forEach(wrapper => {
            if (wrapper.closest('.block-citation') && container.id === 'noteContent') return;
            wrapper.setAttribute('contenteditable', 'false');

            let currentId = wrapper.id;
            if (!currentId || seenIds.has(currentId)) {
                currentId = 'adv_cols_' + Store.generateId();
                wrapper.id = currentId;
            }
            seenIds.add(currentId);

            if (wrapper.hasAttribute('data-state')) {
                try {
                    const s = JSON.parse(wrapper.getAttribute('data-state').replace(/&quot;/g, '"'));
                    ColumnManager.setState(currentId, s);
                    wrapper.removeAttribute('data-state');
                } catch(e) {}
            }
            ColumnManager.render(currentId);
        });
    },

    _initWidths: (state) => {
        if (!state.widths || state.widths.length !== state.columns) {
            const fraction = 100 / state.columns;
            state.widths = Array(state.columns).fill(fraction);
        }
        return state.widths;
    },

    render: (id) => {
        const wrapper = document.getElementById(id);
        if (!wrapper) return;

        const state = ColumnManager.getState(id);
        if (!state) return;

        const existingWrap = wrapper.querySelector('.adv-columns-container-wrap');
        if (existingWrap) {
            if (state.mode === 'independent') {
                const boxes = existingWrap.querySelectorAll('.col-box');
                if (boxes.length > 0) {
                    state.contents = Array.from(boxes).map(b => ColumnManager._sanitizeColumnHTMLForStorage(b.innerHTML));
                }
            } else {
                const cont = existingWrap.querySelector('.adv-columns-continuous');
                if (cont) state.contents = [ColumnManager._sanitizeColumnHTMLForStorage(cont.innerHTML)];
            }
        } else if (Array.isArray(state.contents)) {
            state.contents = state.contents.map(c => ColumnManager._sanitizeColumnHTMLForStorage(c));
        }

        const isCited = id.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;

        if (typeof WidgetManager !== 'undefined') {
            WidgetManager.updateShellUI(id, { hideHeader: true });
        }
        wrapper.style.margin = isEdit ? '4px 0' : '0';

        let bodyContainer = wrapper.querySelector('.widget-body') || wrapper;
        
        let innerHTML = '';
        if (state.mode === 'continuous') {
            const joinedText = (state.contents && state.contents.length > 0) ? state.contents.join('<br>') : '<p><br></p>';
            innerHTML = `
                <div class="adv-columns-continuous widget-editable-area" 
                     style="column-count: ${state.columns};" 
                     contenteditable="${isEdit ? 'true' : 'false'}">${joinedText}</div>
            `;
        } else {
            const widths = ColumnManager._initWidths(state);
            const gridTemplate = widths.map(w => w + '%').join(' ');

            innerHTML = `<div class="adv-columns-independent" style="grid-template-columns: ${gridTemplate};">`;
            
            for (let i = 0; i < state.columns; i++) {
                const colContent = (state.contents && state.contents[i]) ? state.contents[i] : '<p><br></p>';
                innerHTML += `<div class="col-box widget-editable-area" contenteditable="${isEdit ? 'true' : 'false'}">${colContent}</div>`;
            }

            if (isEdit && state.columns > 1) {
                let cumulative = 0;
                for(let i = 0; i < state.columns - 1; i++) {
                    cumulative += widths[i];
                    innerHTML += `<div class="col-resizer" data-col-idx="${i}" style="left: ${cumulative}%;" onmousedown="ColumnManager.startResize(event, '${id}', ${i})"></div>`;
                }
            }
            innerHTML += `</div>`;
        }

        bodyContainer.innerHTML = `
            <div class="adv-columns-container-wrap">
                ${isEdit ? `
                <span class="widget-drag-handle adv-drag-handle columns-drag-handle" id="col-opt-${id}" title="${I18n.t('widget_manager.drag_or_options')}" draggable="true" onmousedown="this._didDrag=false;" ondragstart="this._didDrag=true; ColumnManager.onDragStart(event, '${id}')" ondragend="ColumnManager.onDragEnd(event); const el=this; setTimeout(()=>{el._didDrag=false;},0);" onclick="if(this._didDrag){this._didDrag=false;return;} ColumnManager.openMenu(event, '${id}')">
                    ${Icons.dragHandle}
                </span>
                ` : ''}
                ${innerHTML}
            </div>
        `;

        // Idratazione immediata dei media (immagini e audio) dentro i nuovi nodi DOM delle colonne
        if (typeof Editor !== 'undefined' && typeof Editor.hydrateMedia === 'function') {
            Editor.hydrateMedia(bodyContainer);
        }

        if (isEdit) {
            bodyContainer.querySelectorAll('.widget-editable-area').forEach(el => {
                el.addEventListener('input', () => {
                    const curState = ColumnManager.getState(id);
                    if (!curState) return;
                    if (curState.mode === 'independent') {
                        const boxes = bodyContainer.querySelectorAll('.col-box');
                        curState.contents = Array.from(boxes).map(b => ColumnManager._sanitizeColumnHTMLForStorage(b.innerHTML));
                    } else {
                        curState.contents = [ColumnManager._sanitizeColumnHTMLForStorage(el.innerHTML)];
                    }
                    ColumnManager.setState(id, curState);
                });
            });
        }
    },

    openMenu: (e, id) => {
        if (e) e.stopPropagation();
        UI.Menu.closeAll(true);

        const state = ColumnManager.getState(id);
        if (!state) return;

        const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';

        const menuItems = [
            { type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-bottom:4px;">${I18n.t('columns_widget.col_count_group')}</div>` },
            { icon: Icons.text, label: I18n.t('columns_widget.col_1'), onClick: () => ColumnManager.destroyAndUnwrap(id) },
            { icon: Icons.columns, label: I18n.t('columns_widget.col_2') + (state.columns === 2 ? chk : ''), onClick: () => ColumnManager.setColumns(id, 2) },
            { icon: Icons.columns, label: I18n.t('columns_widget.col_3') + (state.columns === 3 ? chk : ''), onClick: () => ColumnManager.setColumns(id, 3) },
            { type: 'divider' },
            { type: 'custom', html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-bottom:4px;">${I18n.t('columns_widget.behavior_group')}</div>` },
            { icon: Icons.listFilter, label: I18n.t('columns_widget.mode_continuous') + (state.mode === 'continuous' ? chk : ''), onClick: () => ColumnManager.setMode(id, 'continuous') },
            { icon: Icons.viewBoard, label: I18n.t('columns_widget.mode_independent') + (state.mode === 'independent' ? chk : ''), onClick: () => ColumnManager.setMode(id, 'independent') },
            { type: 'divider' },
            { icon: Icons.down, label: I18n.t('columns_widget.insert_line_below'), onClick: () => WidgetManager.insertLineBreakAfter(id) }
        ];

        UI.Menu.buildContextMenu(`col-opt-${id}`, menuItems);
    },

    setColumns: (id, count) => {
        const state = ColumnManager.getState(id);
        if (!state) return;

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
        ColumnManager.syncStateFromDOM(id);

        if (state.mode === 'independent' && Array.isArray(state.contents) && state.contents.length > count) {
            const contents = [...state.contents];

            // 1. Elimina prioritariamente le colonne vuote (o con soli spazi/a capo)
            while (contents.length > count) {
                const emptyIdx = contents.findIndex(c => ColumnManager._isColumnContentEmpty(c));
                if (emptyIdx === -1) break;
                contents.splice(emptyIdx, 1);
            }

            // 2. Se nessuna colonna residua è vuota, sposta il contenuto dell'ultima colonna in fondo alla precedente
            while (contents.length > count) {
                const extraHtml = contents.pop();
                if (!ColumnManager._isColumnContentEmpty(extraHtml)) {
                    const targetIdx = contents.length - 1;
                    contents[targetIdx] = ColumnManager._mergeColumnFragments([contents[targetIdx], extraHtml]);
                }
            }

            state.contents = contents;
        }

        state.columns = count;
        const fraction = 100 / count;
        state.widths = Array(count).fill(fraction);

        ColumnManager.setState(id, state);

        const wrapper = document.getElementById(id);
        const body = wrapper ? wrapper.querySelector('.widget-body') : null;
        if (body) body.innerHTML = '';

        ColumnManager.render(id);
        Store.triggerAutoSave();
        UI.Menu.closeAll(true);
    },

    setMode: (id, mode) => {
        const state = ColumnManager.getState(id);
        if (!state || state.mode === mode) return;

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
        ColumnManager.syncStateFromDOM(id);

        if (mode === 'continuous') {
            if (state.contents) state.contents = [ColumnManager._mergeColumnFragments(state.contents)];
        } else {
            const mainContent = (state.contents && state.contents[0]) ? state.contents[0] : '<p><br></p>';
            state.contents = [mainContent];
            if (!state.widths || state.widths.length !== state.columns) {
                const fraction = 100 / state.columns;
                state.widths = Array(state.columns).fill(fraction);
            }
        }
        
        state.mode = mode;
        ColumnManager.setState(id, state);

        const wrapper = document.getElementById(id);
        const body = wrapper ? wrapper.querySelector('.widget-body') : null;
        if (body) body.innerHTML = '';

        ColumnManager.render(id);
        Store.triggerAutoSave();
        UI.Menu.closeAll(true);
    },

    startResize: (e, id, colIdx) => {
        e.preventDefault();
        e.stopPropagation();

        ColumnManager.syncStateFromDOM(id);
        const editorEl = document.getElementById('noteContent');
        const preResizeSnapshot = (typeof Editor !== 'undefined' && typeof Editor._buildHistorySnapshot === 'function' && editorEl)
            ? Editor._buildHistorySnapshot(editorEl)
            : null;

        const wrapper = document.getElementById(id);
        const grid = wrapper.querySelector('.adv-columns-independent');
        const state = ColumnManager.getState(id);

        // Creazione dinamica del Tooltip visivo per le percentuali
        const tooltip = document.createElement('div');
        tooltip.id = 'adv-col-resizer-tooltip';
        tooltip.style.cssText = `
            position: fixed;
            z-index: 100000;
            background: rgba(0, 0, 0, 0.85);
            color: #fff;
            padding: 4px 10px;
            border-radius: 4px;
            font-size: 0.75rem;
            font-family: monospace;
            font-weight: bold;
            pointer-events: none;
            transform: translate(-50%, -150%);
            box-shadow: 0 4px 6px rgba(0,0,0,0.3);
        `;
        // Imposta i valori di partenza
        tooltip.innerText = `Col ${colIdx + 1}: ${Math.round(state.widths[colIdx])}% | Col ${colIdx + 2}: ${Math.round(state.widths[colIdx + 1])}%`;
        tooltip.style.left = e.clientX + 'px';
        tooltip.style.top = e.clientY + 'px';
        document.body.appendChild(tooltip);

        ColumnManager.resizingData = {
            id: id,
            colIdx: parseInt(colIdx),
            startX: e.pageX,
            totalWidth: grid.getBoundingClientRect().width,
            state: JSON.parse(JSON.stringify(state)),
            grid: grid,
            resizer: e.target,
            tooltip: tooltip,
            lastSnappedDelta: 0,
            preResizeSnapshot: preResizeSnapshot
        };

        e.target.classList.add('resizing');
        document.body.style.cursor = 'col-resize';
        document.body.style.userSelect = 'none';
    },

    handleMouseMove: (e) => {
        const data = ColumnManager.resizingData;
        if (!data) return;

        const deltaX = e.pageX - data.startX;
        const deltaPct = (deltaX / data.totalWidth) * 100;
        
        const snappedDelta = Math.round(deltaPct / 5) * 5;
        
        // Anche se lo snap non è cambiato, continuiamo a muovere visivamente il tooltip col mouse
        if (data.tooltip) {
            data.tooltip.style.left = e.clientX + 'px';
            data.tooltip.style.top = e.clientY + 'px';
        }

        if (snappedDelta === data.lastSnappedDelta) return;

        if (snappedDelta === 0) {
            data.lastSnappedDelta = 0;
            data.grid.style.gridTemplateColumns = data.state.widths.map(w => w + '%').join(' ');

            let cumulative = 0;
            data.grid.querySelectorAll('.col-resizer').forEach((resizer, i) => {
                cumulative += data.state.widths[i];
                resizer.style.left = `${cumulative}%`;
            });

            if (data.tooltip) {
                data.tooltip.innerText = `Col ${colIdxPrefix(data.colIdx)}: ${Math.round(data.state.widths[data.colIdx])}% | Col ${colIdxPrefix(data.colIdx + 1)}: ${Math.round(data.state.widths[data.colIdx + 1])}%`;
            }

            data.currentNewWidths = null;
            return;
        }

        const originalLeft = data.state.widths[data.colIdx];
        const originalRight = data.state.widths[data.colIdx + 1];

        let newLeft = originalLeft + snappedDelta;
        let newRight = originalRight - snappedDelta;

        if (newLeft >= 10 && newRight >= 10) {
            let tempWidths = [...data.state.widths];
            tempWidths[data.colIdx] = newLeft;
            tempWidths[data.colIdx + 1] = newRight;

            data.grid.style.gridTemplateColumns = tempWidths.map(w => w + '%').join(' ');

            let cumulative = 0;
            data.grid.querySelectorAll('.col-resizer').forEach((resizer, i) => {
                cumulative += tempWidths[i];
                resizer.style.left = `${cumulative}%`;
            });

            // Aggiorna il testo del tooltip con le nuove percentuali
            if (data.tooltip) {
                data.tooltip.innerText = `Col ${colIdxPrefix(data.colIdx)}: ${Math.round(newLeft)}% | Col ${colIdxPrefix(data.colIdx + 1)}: ${Math.round(newRight)}%`;
            }

            data.lastSnappedDelta = snappedDelta;
            data.currentNewWidths = tempWidths;
        }
    },

    handleMouseUp: (e) => {
        const data = ColumnManager.resizingData;
        if (!data) return;

        data.resizer.classList.remove('resizing');
        document.body.style.cursor = '';
        document.body.style.userSelect = '';

        // Distrugge il tooltip alla fine del trascinamento per fare pulizia del DOM
        if (data.tooltip) {
            data.tooltip.remove();
        }

        if (data.currentNewWidths) {
            // Registra lo snapshot PRE-resize su undoStack prima di applicare le nuove larghezze
            if (data.preResizeSnapshot && typeof Editor !== 'undefined' && Array.isArray(Editor.undoStack)) {
                const cleanRegex = /<span id="history-undo-marker-temp"[^>]*><\/span>/gi;
                const cleanNew = data.preResizeSnapshot.replace(cleanRegex, '');
                const lastSnap = Editor.undoStack.length > 0 ? Editor.undoStack[Editor.undoStack.length - 1] : null;
                const cleanLast = lastSnap ? lastSnap.replace(cleanRegex, '') : null;

                if (cleanLast === cleanNew) {
                    Editor.undoStack[Editor.undoStack.length - 1] = data.preResizeSnapshot;
                } else {
                    Editor.undoStack.push(data.preResizeSnapshot);
                    if (Editor.undoStack.length > 50) Editor.undoStack.shift();
                }
                Editor.redoStack = [];
                if (typeof Editor.updateUndoRedoUI === 'function') Editor.updateUndoRedoUI();
            }

            let actualState = ColumnManager.getState(data.id);
            actualState.widths = data.currentNewWidths;
            ColumnManager.setState(data.id, actualState);
            Store.triggerAutoSave();
        }

        ColumnManager.resizingData = null;
    },

    destroyAndUnwrap: (id) => {
        const wrapper = document.getElementById(id);
        if (!wrapper) return;
        
        const state = ColumnManager.getState(id);
        Editor.saveSnapshot();

        let textToRescue = '';
        const existingWrap = wrapper.querySelector('.adv-columns-container-wrap');
        if (existingWrap) {
            if (state.mode === 'independent') {
                const boxes = existingWrap.querySelectorAll('.col-box');
                textToRescue = ColumnManager._mergeColumnFragments(Array.from(boxes).map(b => b.innerHTML));
            } else {
                const cont = existingWrap.querySelector('.adv-columns-continuous');
                if (cont) textToRescue = cont.innerHTML;
            }
        }

        const div = document.createElement('div');
        div.innerHTML = textToRescue;

        // Normalizza eventuali nodi inline o <br> orfani al livello radice in <p> prima di uscire dalle colonne
        const blockTagSet = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR']);
        const frag = document.createDocumentFragment();
        let inlineBuf = [];
        const flushBuf = () => {
            if (inlineBuf.length === 0) return;
            const hasContent = inlineBuf.some(n =>
                (n.nodeType === 3 && n.nodeValue.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) ||
                (n.nodeType === 1 && n.tagName !== 'BR')
            );
            if (hasContent) {
                const p = document.createElement('p');
                inlineBuf.forEach(n => p.appendChild(n));
                frag.appendChild(p);
            }
            inlineBuf = [];
        };

        Array.from(div.childNodes).forEach(n => {
            if (n.nodeType === 1 && blockTagSet.has(n.tagName.toUpperCase())) {
                flushBuf();
                frag.appendChild(n);
            } else if (n.nodeType === 1 && n.tagName === 'BR') {
                flushBuf();
            } else {
                inlineBuf.push(n);
            }
        });
        flushBuf();

        if (frag.childNodes.length === 0) {
            const emptyP = document.createElement('p');
            emptyP.innerHTML = '<br>';
            frag.appendChild(emptyP);
        }

        const parentEl = wrapper.parentNode;
        parentEl.replaceChild(frag, wrapper);
        
        const trueId = id.split('_cited_')[0];
        if (AppState.databases && AppState.databases[trueId]) delete AppState.databases[trueId];

        if (typeof Editor !== 'undefined') {
            if (typeof Editor.hydrateMedia === 'function' && parentEl) {
                Editor.hydrateMedia(parentEl);
            }
            if (typeof Editor._ensureLastLineBreak === 'function') {
                Editor._ensureLastLineBreak(document.getElementById('noteContent'));
            }
        }

        Store.triggerAutoSave();
        UI.Menu.closeAll(true);
    }
};

function colIdxPrefix(idx) {
    return idx + 1;
}

document.addEventListener('DOMContentLoaded', ColumnManager.init);