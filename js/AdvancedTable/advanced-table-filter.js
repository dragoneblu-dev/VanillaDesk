/**
 * AdvancedTableFilter.js
 * Modulo Filtri Avanzato con Autocompletamento e Gestione Filtri Salvati.
 * Normalizzati i suggerimenti per i campi checkbox con icona chiara e valore associato
 * per guidare l'utente anche in assenza della dicitura testuale nella cella.
 * Gestione date coerente per evitare ambiguità numeriche.
 * MOTORE FILTRI POLIMORFO: Gli operatori (=, !=, <, >, <=, >=) operano coerentemente anche nei filtri live:
 * - Numeri: confronto matematico.
 * - Testo/Select/ID: uguaglianza esatta su '=', esclusione di contenimento su '!=', confronto naturale su '<, >, <=, >='.
 * Allineamento parsing delle date con estrazione sicura di intervalli {start, end}
 * e timestamp di sistema in buildFilteredRows; rimozione automatica di stringhe "Invalid Date" dai suggerimenti unici.
 * Supporto completo e unificato per filtri su intervalli temporali e range.
 * Ancoraggio al bordo destro dell'input con espansione fluida verso sinistra (fino a 2x) e contenimento verticale nella viewport con scrollbar automatica.
 * Tooltip mostrato solo quando il testo della voce è effettivamente troncato (scrollWidth > clientWidth).
 * Placeholder esplicito per guidare l'utente nei campi di tipo checkbox.
 * FIX DATE AUTOCOMPLETE SORT: Ordinamento cronologico decrescente (dalla più recente alla più vecchia)
 * per i suggerimenti delle colonne data (incluse le colonne raggruppate Pivot).
 * PERF AUTOCOMPLETE LIMIT & INCREMENTAL FILTER: Limitato il rendering DOM della tendina a 200 elementi con
 * voce cliccabile "Mostra altri {batch} di {remaining}" per caricare i successivi a blocchi, scrematura incrementale in memoria
 * sull'elenco completo non troncato e ordinamento accelerato tramite Intl.Collator.
 * FIX TOGGLE CLOSE: Chiusura pulita dei menu Filtra e Viste Salvate al secondo click sullo stesso pulsante tramite UI.Menu.consumeToggleClose.
 * FIX PER-TABLE DEBOUNCE: Sostituito _filterTimeout globale con mappa _filterTimeouts per tabella in applyFilter.
 */

Object.assign(AdvancedTable, {

    _filterTimeouts: {},
    _currentFilterInput: null,
    _activeAutocompleteData: null,

    // Estrae il termine di ricerca attivo a partire dall'ultimo ';' ignorando eventuali operatori iniziali
    _extractCurrentFilterQuery: (rawValue) => {
        const raw = String(rawValue || '');
        const lastSemiIdx = raw.lastIndexOf(';');
        const currentSegment = (lastSemiIdx !== -1 ? raw.substring(lastSemiIdx + 1) : raw).trim();
        const opMatch = currentSegment.match(/^(>=|<=|!=|>|<|=)\s*(.*)$/);
        return (opMatch ? opMatch[2] : currentSegment).trim().toLowerCase();
    },

    // Posiziona la tendina di autocompletamento confinandola ai bordi della viewport con scrollbar automatica
    _positionFilterAutocompletePopup: (popup, inputEl) => {
        const rect = inputEl.getBoundingClientRect();
        const margin = 10;
        const spaceBelow = window.innerHeight - rect.bottom - margin;
        const spaceAbove = rect.top - margin;

        popup.style.position = 'fixed';
        popup.style.zIndex = '99999';
        popup.style.left = 'auto';
        popup.style.right = (window.innerWidth - rect.right) + 'px';

        // LARGHEZZA ELASTICA: Ancorato a destra dell'input, si espande verso sinistra fino a 2x senza uscire dal viewport
        const maxAllowedWidth = Math.min(rect.width * 2, rect.right - margin);
        popup.style.minWidth = rect.width + 'px';
        popup.style.maxWidth = Math.max(rect.width, maxAllowedWidth) + 'px';
        popup.style.width = 'max-content';
        popup.style.boxSizing = 'border-box';
        popup.style.overflowY = 'auto';
        popup.style.overflowX = 'hidden';

        // Vincolo verticale dinamico: si ferma al bordo inferiore attivando la scrollbar,
        // oppure si ribalta sopra l'input se sotto rimane spazio insufficiente e sopra c'è più spazio.
        if (spaceBelow >= 120 || spaceBelow >= spaceAbove) {
            popup.style.top = rect.bottom + 'px';
            popup.style.bottom = 'auto';
            popup.style.maxHeight = Math.max(60, spaceBelow) + 'px';
        } else {
            popup.style.top = 'auto';
            popup.style.bottom = (window.innerHeight - rect.top) + 'px';
            popup.style.maxHeight = Math.max(60, spaceAbove) + 'px';
        }
    },

    // Renderizza nel portale solo le voci coerenti con la porzione digitata dopo l'ultimo ';'
    _renderFilterAutocompleteItems: (tableId, targetColId, inputEl, valArray, isCheckbox = false, preserveScroll = false) => {
        const query = AdvancedTable._extractCurrentFilterQuery(inputEl.value);
        let popup = document.getElementById('adv-filter-autocomplete-portal');
        const prevScrollTop = (preserveScroll && popup) ? popup.scrollTop : 0;

        if (isCheckbox) {
            const cbOpts = [
                { val: 'Sì', label: I18n.t('adv_filter.cb_checked') },
                { val: 'No', label: I18n.t('adv_filter.cb_unchecked') }
            ].filter(opt => !query || opt.val.toLowerCase().includes(query) || opt.label.toLowerCase().includes(query));

            if (cbOpts.length === 0) {
                if (popup) popup.style.display = 'none';
                return;
            }

            if (!popup) {
                popup = document.createElement('div');
                popup.id = 'adv-filter-autocomplete-portal';
                popup.className = 'adv-filter-autocomplete';
                document.body.appendChild(popup);
            }

            let cbHtml = '';
            cbOpts.forEach(opt => {
                cbHtml += `<div class="adv-filter-autocomplete-item" data-val="${opt.val}" onmousedown="event.preventDefault(); AdvancedTable.selectAutocompleteValue('${tableId}', '${targetColId}', this.getAttribute('data-val'))">${opt.label}</div>`;
            });
            popup.innerHTML = cbHtml;
            AdvancedTable._positionFilterAutocompletePopup(popup, inputEl);
            popup.scrollTop = 0;
            popup.style.display = 'block';
            return;
        }

        const cache = AdvancedTable._activeAutocompleteData;
        const canIncremental = cache && cache.tableId === tableId && cache.colId === targetColId &&
            cache.lastQuery !== null && query.startsWith(cache.lastQuery) && Array.isArray(cache.lastMatched);
        const sourcePool = canIncremental ? cache.lastMatched : valArray;

        const filteredVals = query
            ? sourcePool.filter(v => v.toLowerCase().includes(query))
            : valArray;

        if (cache && cache.tableId === tableId && cache.colId === targetColId) {
            cache.lastQuery = query;
            cache.lastMatched = filteredVals;
        }

        if (filteredVals.length === 0) {
            if (popup) popup.style.display = 'none';
            return;
        }

        if (!popup) {
            popup = document.createElement('div');
            popup.id = 'adv-filter-autocomplete-portal';
            popup.className = 'adv-filter-autocomplete';
            document.body.appendChild(popup);
        }

        const limit = (cache && cache.tableId === tableId && cache.colId === targetColId && cache.displayLimit) ? cache.displayLimit : 200;
        const visibleVals = filteredVals.slice(0, limit);

        let html = '';
        visibleVals.forEach(v => {
            const safeAttr = v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            const safeText = v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            html += `<div class="adv-filter-autocomplete-item" style="white-space: nowrap; overflow: hidden; text-overflow: ellipsis;" data-val="${safeAttr}" data-full-title="${safeAttr}" onmouseenter="if (this.scrollWidth > this.clientWidth) { this.title = this.getAttribute('data-full-title'); } else { this.removeAttribute('title'); }" onmousedown="event.preventDefault(); AdvancedTable.selectAutocompleteValue('${tableId}', '${targetColId}', this.getAttribute('data-val'))">${safeText}</div>`;
        });

        if (filteredVals.length > limit) {
            const remaining = filteredVals.length - limit;
            const batch = Math.min(200, remaining);
            const moreLabel = I18n.t('adv_filter.more_items', { batch, remaining });
            html += `<div class="adv-filter-autocomplete-item" style="text-align:center; font-size:0.75rem; font-weight:600; color:var(--accent-color); border-top:1px dashed var(--border-color); margin-top:2px; padding-top:6px; opacity:0.9;" onmousedown="event.preventDefault(); event.stopPropagation(); AdvancedTable.loadMoreFilterAutocomplete('${tableId}', '${targetColId}')">${moreLabel}</div>`;
        }

        popup.innerHTML = html;
        AdvancedTable._positionFilterAutocompletePopup(popup, inputEl);
        popup.scrollTop = preserveScroll ? prevScrollTop : 0;
        popup.style.display = 'block';
    },

    loadMoreFilterAutocomplete: (tableId, targetColId) => {
        const cache = AdvancedTable._activeAutocompleteData;
        const inputEl = AdvancedTable._currentFilterInput;
        if (!cache || !inputEl || cache.tableId !== tableId || cache.colId !== targetColId) return;
        cache.displayLimit = (cache.displayLimit || 200) + 200;
        AdvancedTable._renderFilterAutocompleteItems(tableId, targetColId, inputEl, cache.values, cache.isCheckbox, true);
    },

    // Aggiornamento rapido durante la digitazione sfruttando la cache già estratta al focus
    updateFilterAutocomplete: (tableId, inputEl) => {
        AdvancedTable._currentFilterInput = inputEl;
        const targetColId = inputEl.getAttribute('data-col');
        const cache = AdvancedTable._activeAutocompleteData;

        if (cache && cache.tableId === tableId && cache.colId === targetColId) {
            cache.displayLimit = 200;
            AdvancedTable._renderFilterAutocompleteItems(tableId, targetColId, inputEl, cache.values, cache.isCheckbox);
            return;
        }

        AdvancedTable.showFilterAutocomplete(tableId, inputEl);
    },

    // MENU 1: INPUT DI RICERCA (Filtra)
    openFilterMenu: (e, tableId) => {
        if (e) e.stopPropagation();

        if (e && typeof UI !== 'undefined' && UI.Menu && typeof UI.Menu.consumeToggleClose === 'function' && UI.Menu.consumeToggleClose(`adv-filter-btn-${tableId}`)) {
            return;
        }

        const existing = document.querySelector('.adv-dropdown.filter-menu');
        UI.Menu.closeAll(true);
        if (existing && e) return;

        const state = AdvancedTable.getState(tableId);

        const dropdown = document.createElement('div');
        dropdown.className = 'adv-dropdown filter-menu';
        dropdown.id = 'advFilterMenuDropdown';
        dropdown.onmousedown = (ev) => ev.stopPropagation();
        dropdown.onclick = (ev) => ev.stopPropagation();
        dropdown.style.minWidth = '300px';

        if (!state.filters) state.filters = {};

        const safeTooltipText = I18n.t('adv_filter.tooltip_info');
        
        let html = `<div class="adv-dropdown-title" style="margin-bottom:10px; display:flex; justify-content:space-between; align-items:center; text-transform:uppercase; letter-spacing:0.05em;">
                    <span>${I18n.t('adv_filter.title')}</span>
                    <span data-tooltip="${safeTooltipText}" style="cursor:help; opacity:0.6; display:inline-flex; align-items:center; color:var(--text-primary); transition: opacity 0.2s;" onmouseenter="this.style.opacity='1'" onmouseleave="this.style.opacity='0.6'">${Icons.info}</span>
                 </div>`;

        html += `<div id="advFilterScrollArea" class="adv-scroll-container" style="max-height: 50vh; overflow-y: auto; overflow-x: hidden; padding-right: 5px; padding-bottom: 5px;" onscroll="AdvancedTable.hideFilterAutocomplete()">`;

        const visibleCols = [];
        const hiddenCols = [];

        let viewId = 'table';
        if (state.viewType === 'board') viewId = 'board_' + state.boardGroupBy;
        else if (state.viewType === 'calendar') viewId = 'calendar_' + state.calendarDateCol;
        else if (state.viewType === 'timeline') viewId = 'timeline_' + state.timelineDateCol;

        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols : [];

        (state.columns || []).forEach(c => {
            const isHidden = c.hidden || hiddenList.includes(c.id);
            if (isHidden) hiddenCols.push(c);
            else visibleCols.push(c);
        });

        const buildInputHTML = (c) => {
            const val = state.filters[c.id] || '';
            const safeVal = val.replace(/"/g, '&quot;');
            
            const clearBtn = val ? `<button class="adv-icon-btn danger" style="position:absolute; right:2px; top:50%; transform:translateY(-50%); padding:2px; margin:0;" onclick="event.stopPropagation(); AdvancedTable.clearSingleFilter('${tableId}', '${c.id}')" title="${I18n.t('adv_filter.clear_filter_title')}">${Icons.close}</button>` : '';

            // Placeholder dedicato e informativo per le colonne checkbox
            let placeholderText = '...';

            return `<div style="display:flex; flex-direction:row; align-items:center; justify-content:space-between; gap: 10px; margin-bottom:5px; position:relative;">
                        <span style="font-size:0.75rem; color:var(--text-secondary); white-space:nowrap; width: 100px; overflow:hidden; text-overflow:ellipsis;" title="${c.name.replace(/"/g, '&quot;')}">${c.name}</span>
                        <div style="flex:1; position:relative; display:flex; align-items:center;">
                            <input type="text" class="adv-menu-input" style="margin:0; padding-right:${val ? '25px' : '5px'};" 
                                   autocomplete="chrome-off" name="prevent_autofill_${c.id}" data-lpignore="true" data-1p-ignore="true" spellcheck="false"
                                   data-col="${c.id}" value="${safeVal}" placeholder="${placeholderText}" 
                                   onkeydown="event.stopPropagation()" 
                                   oninput="AdvancedTable.applyFilter('${tableId}', this); AdvancedTable.updateFilterAutocomplete('${tableId}', this);"
                                   onfocus="AdvancedTable.showFilterAutocomplete('${tableId}', this)"
                                   onblur="AdvancedTable.hideFilterAutocomplete()">
                            ${clearBtn}
                        </div>
                     </div>`;
        };

        visibleCols.forEach(c => { html += buildInputHTML(c); });

        if (hiddenCols.length > 0) {
            html += `<div class="adv-dropdown-title" style="margin-top: 15px; margin-bottom: 10px; padding-top: 10px; border-top: 1px solid var(--border-color);">${I18n.t('adv_filter.hidden_fields')}</div>`;
            hiddenCols.forEach(c => { html += buildInputHTML(c); });
        }

        html += `</div>`; 

        dropdown.innerHTML = html;
        document.body.appendChild(dropdown);
        UI.Menu.positionAt(dropdown, `adv-filter-btn-${tableId}`);
    },

    // MENU 2: GESTIONE SALVATAGGI (Viste Salvate)
    openSavedFiltersMenu: (e, tableId) => {
        if (e) e.stopPropagation();

        if (e && typeof UI !== 'undefined' && UI.Menu && typeof UI.Menu.consumeToggleClose === 'function' && UI.Menu.consumeToggleClose(`adv-saved-filters-btn-${tableId}`)) {
            return;
        }

        const existing = document.querySelector('.adv-dropdown.saved-filters-menu');
        UI.Menu.closeAll(true);
        if (existing && e) return;

        const state = AdvancedTable.getState(tableId);

        const dropdown = document.createElement('div');
        dropdown.className = 'adv-dropdown saved-filters-menu';
        dropdown.id = 'advSavedFiltersMenuDropdown';
        dropdown.onmousedown = (ev) => ev.stopPropagation();
        dropdown.onclick = (ev) => ev.stopPropagation();
        dropdown.style.minWidth = '280px';

        if (!state.filters) state.filters = {};
        if (!state.savedFilters) state.savedFilters = [];

        const currentFilters = {};
        Object.keys(state.filters).forEach(k => { 
            if(state.filters[k].trim()) currentFilters[k] = state.filters[k].trim();
        });
        const hasActiveFilters = Object.keys(currentFilters).length > 0;

        let isDuplicate = false;
        state.savedFilters.forEach(sf => {
            const cleanSaved = {};
            Object.keys(sf.filters).forEach(k => { if(sf.filters[k].trim()) cleanSaved[k] = sf.filters[k].trim();});
            if (JSON.stringify(currentFilters) === JSON.stringify(cleanSaved)) {
                isDuplicate = true;
            }
        });

        const canSave = hasActiveFilters && !isDuplicate;

        let html = `<div class="adv-dropdown-title" style="margin-bottom:8px; display:flex; justify-content:space-between; align-items:center; text-transform:uppercase; letter-spacing:0.05em;">
                        <span>${I18n.t('adv_filter.saved_views_title')}</span>
                    </div>`;

        html += `<div style="display:flex; flex-direction:column; gap:6px; padding: 0 4px; max-height: 40vh; overflow-y: auto;">`;
        
        if (state.savedFilters.length === 0) {
            html += `<div style="font-size:0.8rem; color:var(--text-secondary); text-align:center; font-style:italic; padding:10px 0;">${I18n.t('adv_filter.no_saved_views')}</div>`;
        }

        state.savedFilters.forEach(sf => {
            const cleanSaved = {};
            Object.keys(sf.filters).forEach(k => { if(sf.filters[k].trim()) cleanSaved[k] = sf.filters[k].trim();});
            
            const isActive = JSON.stringify(currentFilters) === JSON.stringify(cleanSaved) && Object.keys(cleanSaved).length > 0;
            const activeStyle = isActive ? 'border-color: var(--accent-color); background: var(--accent-soft-bg);' : 'border-color: var(--border-color); background: var(--bg-color);';
            const titleWeight = isActive ? 'font-weight:bold; color:var(--accent-color);' : 'color:var(--text-primary);';

            html += `   <div style="display:flex; align-items:center; justify-content:space-between; border: 1px solid var(--border-color); border-radius: 6px; padding: 4px 6px 4px 10px; cursor:pointer; transition: all 0.2s ease; ${activeStyle}"
                             onmouseenter="this.style.borderColor='var(--accent-color)'" 
                             onmouseleave="this.style.borderColor='${isActive ? 'var(--accent-color)' : 'var(--border-color)'}'">
                            
                            <div style="display:flex; align-items:center; gap:8px; flex:1; min-width:0;" onclick="event.stopPropagation(); AdvancedTable.applySavedFilter('${tableId}', '${sf.id}')">
                                <span style="color:var(--accent-color); display:inline-flex; width:14px; height:14px; opacity:${isActive ? '1' : '0.6'};">${Icons.bookmark}</span>
                                <span style="font-size:0.8rem; ${titleWeight} white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${sf.name.replace(/</g, '&lt;')}</span>
                            </div>

                            <button class="adv-icon-btn danger" style="padding: 4px; margin:0; flex-shrink:0; opacity:0.5; transition: opacity 0.2s;" 
                                    onmouseenter="this.style.opacity='1'" onmouseleave="this.style.opacity='0.5'"
                                    onclick="event.stopPropagation(); AdvancedTable.deleteSavedFilter('${tableId}', '${sf.id}')" title="${I18n.t('adv_filter.delete_saved_filter')}">
                                ${Icons.trash}
                            </button>
                        </div>`;
        });
        html += `</div>`;

        // Se c'è almeno un'azione da mostrare (Salva o Azzera), inseriamo il separatore e i bottoni
        if (canSave || hasActiveFilters) {
            html += `<hr style="border:0; border-top:1px solid var(--border-color); margin: 10px 0;">`;
            
            if (canSave) {
                html += `
                    <button class="adv-menu-btn" style="width:100%; display:flex; justify-content:center; align-items:center; gap:5px; margin-bottom: 5px;" onclick="event.stopPropagation(); AdvancedTable.saveCurrentFilter('${tableId}')">
                        <span style="display:inline-flex; align-items:center; width:14px;">${Icons.save}</span> ${I18n.t('adv_filter.save_current_view')}
                    </button>
                `;
            }

            if (hasActiveFilters) {
                html += `
                <div style="padding-top: ${canSave ? '5px' : '0'};">
                    <button class="adv-menu-btn" style="width:100%; display:flex; justify-content:center; align-items:center; gap:5px; color:var(--danger-color); background:rgba(239, 68, 68, 0.1);" onclick="event.stopPropagation(); AdvancedTable.clearAllFilters('${tableId}', false)">
                        ${I18n.t('adv_filter.clear_all_filters')}
                    </button>
                </div>`;
            }
        }

        dropdown.innerHTML = html;
        document.body.appendChild(dropdown);
        UI.Menu.positionAt(dropdown, `adv-saved-filters-btn-${tableId}`);
    },

    saveCurrentFilter: (tableId) => {
        let state = AdvancedTable.getState(tableId);
        
        const hasActiveFilters = state.filters && Object.values(state.filters).some(val => val.trim() !== '');
        if (!hasActiveFilters) return;

        const filterName = prompt(I18n.t('adv_filter.prompt_name'));
        if (!filterName || filterName.trim() === '') return;

        if (!state.savedFilters) state.savedFilters = [];
        
        const cleanFilters = {};
        Object.keys(state.filters).forEach(k => {
            if(state.filters[k].trim()) cleanFilters[k] = state.filters[k].trim();
        });

        state.savedFilters.push({
            id: 'sf_' + Date.now() + Math.random().toString(36).substr(2, 5),
            name: filterName.trim(),
            filters: cleanFilters
        });

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        
        AdvancedTable.openSavedFiltersMenu(null, tableId);
    },

    applySavedFilter: (tableId, filterId) => {
        let state = AdvancedTable.getState(tableId);
        if (!state.savedFilters) return;

        const sf = state.savedFilters.find(f => f.id === filterId);
        if (!sf) return;

        state.filters = JSON.parse(JSON.stringify(sf.filters));

        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
        Store.triggerAutoSave();
        
        AdvancedTable.openSavedFiltersMenu(null, tableId);
    },

    deleteSavedFilter: (tableId, filterId) => {
        if (!confirm(I18n.t('adv_filter.confirm_delete_saved'))) return;

        let state = AdvancedTable.getState(tableId);
        if (!state.savedFilters) return;

        state.savedFilters = state.savedFilters.filter(f => f.id !== filterId);

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        
        AdvancedTable.openSavedFiltersMenu(null, tableId);
    },

    clearSingleFilter: (tableId, colId) => {
        let state = AdvancedTable.getState(tableId);
        if (state.filters && state.filters[colId]) {
            state.filters[colId] = '';
            AdvancedTable.setState(tableId, state);
            AdvancedTable.renderTable(tableId);
            Store.triggerAutoSave();
            AdvancedTable.openFilterMenu(null, tableId);
        }
    },

    clearAllFilters: (tableId, keepMenuOpen = false) => {
        let state = AdvancedTable.getState(tableId);
        state.filters = {};
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
        Store.triggerAutoSave();

        if (keepMenuOpen) {
            AdvancedTable.openFilterMenu(null, tableId);
        } else {
            UI.Menu.closeAll(true);
        }
    },

    showFilterAutocomplete: (tableId, inputEl) => {
        AdvancedTable._currentFilterInput = inputEl;
        const targetColId = inputEl.getAttribute('data-col');
        const state = AdvancedTable.getState(tableId);
        const tgtColDef = (state.columns || []).find(c => c.id === targetColId);

        // GESTIONE CHECKBOX: Suggerimenti visivi con icona e valore, eliminando ogni disorientamento
        if (tgtColDef && tgtColDef.type === 'checkbox') {
            AdvancedTable._activeAutocompleteData = {
                tableId,
                colId: targetColId,
                values: [],
                isCheckbox: true
            };
            AdvancedTable._renderFilterAutocompleteItems(tableId, targetColId, inputEl, [], true);
            return;
        }

        let uniqueVals = new Set();
        const sharedRenderCache = {};

        const isStrictNumeric = (str) => {
            if (str === null || str === undefined) return false;
            const s = String(str).trim().replace(',', '.');
            return s !== '' && !isNaN(s) && !isNaN(parseFloat(s)) && isFinite(Number(s));
        };

        const buildFilteredRows = (rowsData, isPivot) => {
            let tempRows = rowsData || [];
            if (state.filters) {
                Object.keys(state.filters).forEach(cId => {
                    if (cId === targetColId) return;
                    const rawTerm = state.filters[cId].trim();
                    if (!rawTerm) return;

                    const terms = (rawTerm.split(';') || []).map(t => t.trim()).filter(t => t);
                    if (terms.length === 0) return;

                    const colDef = (state.columns || []).find(c => c.id === cId);
                    if (!colDef) return;

                    tempRows = tempRows.filter(r => {
                        let cellVal = r.virtualCells[cId];

                        // Usiamo il Core per convertire le matrici complesse in testo semplice in modo coerente
                        const displayVal = AdvancedTable.getFormatDisplayValue(colDef, cellVal, sharedRenderCache);

                        return terms.some(term => {
                            const matchOp = term.match(/^(>=|<=|!=|>|<|=)\s*(.*)/);

                            if (matchOp) {
                                const operator = matchOp[1];
                                let targetVal = matchOp[2].trim();

                                let isDateType = false;
                                if (isPivot && cId.startsWith('grp_')) {
                                    const sourceState = AdvancedTable.getTableState(state.sourceTableId);
                                    const scId = (state.columns || []).find(c => c.id === cId)?.sourceColId;
                                    const sCol = (sourceState?.columns || []).find(c => c.id === scId);
                                    if (sCol && ['date', 'datetime', 'time', 'created_time', 'last_edited_time'].includes(sCol.type)) isDateType = true;
                                } else if (!isPivot && ['date', 'datetime', 'created_time', 'last_edited_time'].includes(colDef.type)) {
                                    isDateType = true;
                                }

                                if (isDateType) {
                                    const cellInterval = AdvancedTable._extractIntervalFromValue(cellVal, colDef, r, isPivot);
                                    const targetInterval = AdvancedTable._extractIntervalFromValue(targetVal);

                                    if (cellInterval && targetInterval) {
                                        const isTargetRange = targetInterval.startMs !== targetInterval.endMs;

                                        if (isTargetRange) {
                                            const overlaps = (cellInterval.startMs <= targetInterval.endMs) && (cellInterval.endMs >= targetInterval.startMs);
                                            if (operator === '=') return overlaps;
                                            if (operator === '!=') return !overlaps;
                                            if (operator === '>') return cellInterval.startMs > targetInterval.endMs;
                                            if (operator === '<') return cellInterval.endMs < targetInterval.startMs;
                                            if (operator === '>=') return cellInterval.endMs >= targetInterval.startMs;
                                            if (operator === '<=') return cellInterval.startMs <= targetInterval.endMs;
                                        } else {
                                            const hasExplicitTime = targetVal.includes(':');
                                            let dayStart = targetInterval.startMs;
                                            let dayEnd = targetInterval.endMs;

                                            if (!hasExplicitTime) {
                                                const d = new Date(targetInterval.startMs);
                                                d.setHours(0, 0, 0, 0);
                                                dayStart = d.getTime();
                                                d.setHours(23, 59, 59, 999);
                                                dayEnd = d.getTime();
                                            }

                                            const isInDayOrOverlaps = (cellInterval.startMs <= dayEnd) && (cellInterval.endMs >= dayStart);
                                            if (operator === '=') return isInDayOrOverlaps;
                                            if (operator === '!=') return !isInDayOrOverlaps;
                                            if (operator === '>') return cellInterval.startMs > dayEnd;
                                            if (operator === '<') return cellInterval.endMs < dayStart;
                                            if (operator === '>=') return cellInterval.endMs >= dayStart;
                                            if (operator === '<=') return cellInterval.startMs <= dayEnd;
                                        }
                                    }
                                }

                                // Confronto numerico matematico puro
                                const isColNumeric = ['number', 'formula', 'rollup'].includes(colDef.type);
                                const isBothNumeric = isStrictNumeric(cellVal) && isStrictNumeric(targetVal);

                                if (isColNumeric || isBothNumeric) {
                                    const cNum = parseFloat(String(cellVal).replace(',', '.'));
                                    const tNum = parseFloat(String(targetVal).replace(',', '.'));
                                    if (!isNaN(cNum) && !isNaN(tNum)) {
                                        if (operator === '>') return cNum > tNum; if (operator === '<') return cNum < tNum;
                                        if (operator === '>=') return cNum >= tNum; if (operator === '<=') return cNum <= tNum;
                                        if (operator === '=') return cNum === tNum; if (operator === '!=') return cNum !== tNum;
                                    }
                                }
                                
                                const strA = String(displayVal || '').toLowerCase();
                                const strB = String(targetVal || '').toLowerCase();

                                if (operator === '=') return strA === strB;
                                if (operator === '!=') return !strA.includes(strB);

                                const cmp = strA.localeCompare(strB, undefined, { numeric: true, sensitivity: 'base' });
                                if (operator === '>') return cmp > 0;
                                if (operator === '<') return cmp < 0;
                                if (operator === '>=') return cmp >= 0;
                                if (operator === '<=') return cmp <= 0;
                            }
                            return String(displayVal || '').toLowerCase().includes(term.toLowerCase());
                        });
                    });
                });
            }
            return tempRows;
        };

        if (state.isPivot) {
            const sourceState = AdvancedTable.getTableState(state.sourceTableId);
            if (!sourceState) return;

            let sourceRows = [];
            (sourceState.rows || []).forEach(r => {
                let vRow = { ...r, virtualCells: { ...r.cells } };
                (sourceState.columns || []).forEach(col => {
                    if (col.type === 'formula') {
                        vRow.virtualCells[col.id] = (typeof AdvancedTable.evaluateFormula === 'function') ? AdvancedTable.evaluateFormula(col.formula, vRow, sourceState.columns, state.sourceTableId, sourceState.title, vRow.virtualCells, sharedRenderCache) : '';
                    } else vRow.virtualCells[col.id] = vRow.cells[col.id];
                });
                sourceRows.push(vRow);
            });

            const relationCache = {};
            const isDateCache = {};
            (state.groupBy || []).forEach(gColId => {
                const sc = (sourceState.columns || []).find(c => c.id === gColId);
                if (sc) {
                    if (sc.type === 'relation' && sc.targetTableId) {
                        const targetState = AdvancedTable.getTableState(sc.targetTableId);
                        if (targetState) relationCache[sc.id] = { state: targetState, colId: sc.targetColId };
                    }
                    if (['date', 'datetime', 'time', 'created_time', 'last_edited_time'].includes(sc.type)) isDateCache[sc.id] = true;
                }
            });

            const groupedData = {};
            sourceRows.forEach(row => {
                let keyParts = (state.groupBy || []).map(gColId => {
                    let val = row.virtualCells[gColId];
                    if (relationCache[gColId]) {
                        const tCache = relationCache[gColId];
                        let arr = Array.isArray(val) ? val : (val ? [val] : []);
                        let resolvedNames = arr.map(tId => {
                            const tRow = (tCache.state.rows || []).find(r => r.id === tId);
                            return tRow ? (tRow.cells[tCache.colId] || 'Senza Nome') : 'Orfano';
                        });
                        if (resolvedNames.length > 0) return resolvedNames;
                    }
                    if (isDateCache[gColId] && val) {
                        return AdvancedTable.formatTime(val);
                    }
                    if (Array.isArray(val)) return val.join(', ');
                    return String(val || '(Vuoto)').trim() || '(Vuoto)';
                });
                let compositeKey = JSON.stringify(keyParts);
                if (!groupedData[compositeKey]) groupedData[compositeKey] = { keys: keyParts, rows: [] };
                groupedData[compositeKey].rows.push(row);
            });

            let rawPivotRows = [];
            for (const [compKey, data] of Object.entries(groupedData)) {
                let pRow = { virtualCells: {} };
                (state.groupBy || []).forEach((gColId, idx) => {
                    let val = data.keys[idx];
                    if (Array.isArray(val)) val = val.join(', ');
                    pRow.virtualCells['grp_' + idx] = String(val);
                });
                (state.aggregations || []).forEach((agg, idx) => {
                    let aggColId = 'agg_' + idx;
                    let result = '';
                    if (agg.type === 'count') result = data.rows.length;
                    else if (agg.type === 'list') {
                        let items = (data.rows || []).map(r => {
                            let v = r.virtualCells[agg.sourceColId];
                            const sCol = (sourceState.columns || []).find(c => c.id === agg.sourceColId);
                            if (sCol && sCol.type === 'relation' && sCol.targetTableId) {
                                const tState = AdvancedTable.getTableState(sCol.targetTableId);
                                if (tState) {
                                    let arr = Array.isArray(v) ? v : (v ? [v] : []);
                                    v = arr.map(tId => {
                                        const tr = (tState.rows || []).find(tx => tx.id === tId);
                                        return tr ? (tr.cells[sCol.targetColId] || 'Senza Nome') : 'Orfano';
                                    }).join(', ');
                                }
                            } else if (sCol && ['date', 'datetime', 'time', 'created_time', 'last_edited_time'].includes(sCol.type) && v) {
                                return AdvancedTable.formatTime(v);
                            } else if (Array.isArray(v)) v = v.join(', ');
                            return String(v || '').trim();
                        }).filter(s => s !== '');
                        result = [...new Set(items)].join(', ');
                    } else {
                        const sourceCol = (sourceState.columns || []).find(c => c.id === agg.sourceColId);
                        let vals = (data.rows || []).map(r => r.virtualCells[agg.sourceColId]).filter(v => v !== undefined && v !== null && v !== '');
                        if (vals.length === 0) result = '-';
                        else if (agg.type === 'sum' || agg.type === 'avg') {
                            let nums = vals.map(v => parseFloat(v)).filter(n => !isNaN(n));
                            if (nums.length === 0) result = '-';
                            else if (agg.type === 'sum') result = nums.reduce((a, b) => a + b, 0);
                            else if (agg.type === 'avg') result = (nums.reduce((a, b) => a + b, 0) / nums.length);
                        } else if (agg.type === 'max' || agg.type === 'min') {
                            if (sourceCol && ['date', 'datetime', 'time', 'created_time', 'last_edited_time'].includes(sourceCol.type)) {
                                let times = vals.map(v => {
                                    const intv = AdvancedTable._extractIntervalFromValue(v);
                                    return intv ? intv.startMs : null;
                                }).filter(t => t !== null);
                                if (times.length === 0) result = '-';
                                else {
                                    let targetTime = agg.type === 'max' ? Math.max(...times) : Math.min(...times);
                                    const resDate = new Date(targetTime);
                                    if (sourceCol.type === 'time') result = resDate.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
                                    else if (sourceCol.type === 'date') result = resDate.toLocaleDateString('it-IT');
                                    else result = AdvancedTable.formatTime(resDate);
                                }
                            } else if ((sourceCol && ['number'].includes(sourceCol.type)) || vals.every(v => !isNaN(parseFloat(v)))) {
                                let nums = vals.map(v => parseFloat(v));
                                result = agg.type === 'max' ? Math.max(...nums) : Math.min(...nums);
                            } else {
                                let strings = vals.map(v => String(v));
                                strings.sort((a, b) => a.localeCompare(b));
                                result = agg.type === 'min' ? strings[0] : strings[strings.length - 1];
                            }
                        }
                    }
                    if (typeof result === 'number' && result % 1 !== 0) result = Math.round(result * 100) / 100;
                    pRow.virtualCells[aggColId] = String(result);
                });
                rawPivotRows.push(pRow);
            }

            const filteredRows = buildFilteredRows(rawPivotRows, true);
            filteredRows.forEach(r => {
                let extractedVal = r.virtualCells[targetColId];
                if (extractedVal !== undefined && extractedVal !== null && extractedVal !== '' && extractedVal !== '-' && !String(extractedVal).includes('Invalid Date')) {
                    uniqueVals.add(String(extractedVal).trim());
                }
            });

        } else {
            // DATABASE STANDARD
            let rawDbRows = [];
            (state.rows || []).forEach(r => {
                rawDbRows.push(AdvancedTable.buildVirtualRow(tableId, r, state, sharedRenderCache));
            });

            const filteredRows = buildFilteredRows(rawDbRows, false);

            filteredRows.forEach(r => {
                let val = r.virtualCells[targetColId];
                
                if (tgtColDef) {
                    if (tgtColDef.type === 'relation' || (tgtColDef.type === 'relation_backlink' && (!tgtColDef.backlinkDisplay || tgtColDef.backlinkDisplay === 'list'))) {
                        // Per le relazioni vogliamo i singoli nomi esposti separatamente nell'autocomplete (non il listone aggregato)
                        const names = AdvancedTable._resolveRelationNames(tgtColDef, val, sharedRenderCache);
                        names.forEach(n => {
                            if (n && !String(n).includes('Invalid Date')) uniqueVals.add(String(n).trim());
                        });
                    } else if (tgtColDef.type === 'multi-select') {
                        // Stessa cosa per i multi-select, vogliamo poter filtrare per singolo TAG
                        const valArr = Array.isArray(val) ? val : (val ? [val] : []);
                        valArr.forEach(v => {
                            if (v && !String(v).includes('Invalid Date')) uniqueVals.add(String(v).trim());
                        });
                    } else {
                        // Per tutto il resto usiamo il Core (Date formattate, Record Note, ecc)
                        val = AdvancedTable.getFormatDisplayValue(tgtColDef, val, sharedRenderCache);
                        if (val !== undefined && val !== null && val !== '' && !String(val).includes('Invalid Date')) {
                            uniqueVals.add(String(val).trim());
                        }
                    }
                } else {
                     if (Array.isArray(val)) {
                         val.forEach(v => {
                             if (v && !String(v).includes('Invalid Date')) uniqueVals.add(String(v).trim());
                         });
                     } else if (val !== undefined && val !== null && val !== '' && !String(val).includes('Invalid Date')) {
                         uniqueVals.add(String(val).trim());
                     }
                }
            });
        }

        let valArray = Array.from(uniqueVals).filter(v => v !== '');
        if (valArray.length === 0) {
            AdvancedTable._activeAutocompleteData = null;
            const popup = document.getElementById('adv-filter-autocomplete-portal');
            if (popup) popup.style.display = 'none';
            return;
        }

        let isTargetDateCol = !!(tgtColDef && ['date', 'datetime', 'created_time', 'last_edited_time'].includes(tgtColDef.type));
        if (!isTargetDateCol && state.isPivot && targetColId.startsWith('grp_')) {
            const sourceState = AdvancedTable.getTableState(state.sourceTableId);
            const scId = tgtColDef ? tgtColDef.sourceColId : null;
            const sCol = (sourceState?.columns || []).find(c => c.id === scId);
            if (sCol && ['date', 'datetime', 'created_time', 'last_edited_time'].includes(sCol.type)) {
                isTargetDateCol = true;
            }
        }

        if (isTargetDateCol && typeof AdvancedTable._extractIntervalFromValue === 'function') {
            valArray.sort((a, b) => {
                const intA = AdvancedTable._extractIntervalFromValue(a);
                const intB = AdvancedTable._extractIntervalFromValue(b);
                const tA = intA ? intA.startMs : -Infinity;
                const tB = intB ? intB.startMs : -Infinity;
                if (tB !== tA) return tB - tA;
                const eA = intA ? intA.endMs : -Infinity;
                const eB = intB ? intB.endMs : -Infinity;
                if (eB !== eA) return eB - eA;
                return b.localeCompare(a);
            });
        } else {
            const collator = new Intl.Collator();
            valArray.sort((a, b) => {
                if (!isNaN(parseFloat(a)) && !isNaN(parseFloat(b))) return parseFloat(a) - parseFloat(b);
                return collator.compare(a, b);
            });
        }

        AdvancedTable._activeAutocompleteData = {
            tableId,
            colId: targetColId,
            values: valArray,
            isCheckbox: false,
            displayLimit: 200,
            lastQuery: null,
            lastMatched: valArray
        };

        AdvancedTable._renderFilterAutocompleteItems(tableId, targetColId, inputEl, valArray, false);
    },

    hideFilterAutocomplete: () => {
        AdvancedTable._activeAutocompleteData = null;
        const popup = document.getElementById('adv-filter-autocomplete-portal');
        if (popup) popup.style.display = 'none';
    },

    selectAutocompleteValue: (tableId, colId, value) => {
        const inputEl = AdvancedTable._currentFilterInput;
        if (!inputEl) return;

        const rawVal = inputEl.value || '';
        const lastSemiIdx = rawVal.lastIndexOf(';');

        const prefixBefore = lastSemiIdx !== -1 ? rawVal.substring(0, lastSemiIdx).trim() : '';
        const currentSegment = (lastSemiIdx !== -1 ? rawVal.substring(lastSemiIdx + 1) : rawVal).trim();

        let newTerm = value;
        if (!/^(>=|<=|!=|>|<|=)\s*/.test(newTerm)) {
            const opMatch = currentSegment.match(/^(>=|<=|!=|>|<|=)\s*/);
            const prefixOp = opMatch ? (opMatch[1] + ' ') : '= ';
            newTerm = prefixOp + newTerm;
        }

        if (prefixBefore) {
            const prevTerms = prefixBefore.split(';').map(t => t.trim()).filter(Boolean);
            const alreadyExists = prevTerms.some(t => t.toLowerCase() === newTerm.toLowerCase());
            inputEl.value = alreadyExists
                ? prevTerms.join('; ')
                : (prevTerms.length > 0 ? (prevTerms.join('; ') + '; ' + newTerm) : newTerm);
        } else {
            inputEl.value = newTerm;
        }
        
        AdvancedTable.applyFilter(tableId, inputEl);
        AdvancedTable.hideFilterAutocomplete();
    },

    applyFilter: (tableId, inputEl) => {
        const colId = inputEl.getAttribute('data-col');
        const term = inputEl.value;
        let state = AdvancedTable.getState(tableId);

        if (!state.filters) state.filters = {};
        state.filters[colId] = term;

        AdvancedTable.setState(tableId, state);
        
        if (!AdvancedTable._filterTimeouts) AdvancedTable._filterTimeouts = {};
        clearTimeout(AdvancedTable._filterTimeouts[tableId]);
        AdvancedTable._filterTimeouts[tableId] = setTimeout(() => {
            delete AdvancedTable._filterTimeouts[tableId];
            AdvancedTable.renderTable(tableId);
            Store.triggerAutoSave();
        }, 350);
    }
});