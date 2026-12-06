/**
 * AdvancedTablePivotMenus.js
 * Interfaccia Utente per la generazione di Linked Views e Tabelle Pivot.
 * FIX VISIBILITÀ: Inserito sottomenu "Visualizza Campo" per nascondere colonne anche nelle Viste Analitiche e Board.
 * FIX CONTROLLI: Reintegrato il comando per abilitare/disabilitare l'aggiunta di nuove righe dalle Viste Collegate.
 * FEAT WBS LINKED VIEW: Aggiunta la possibilità di creare Viste Collegate in formato Gerarchia WBS (Albero).
 * EREDITARIETÀ SEMANTICA: Lettura di col.treeDirection per assegnare automaticamente la direzione della WBS.
 * FEAT ALPHABETICAL SOURCE SELECTION: Selettore del database di origine ordinato alfabeticamente A-Z,
 * con ricerca testuale simultanea su nome DB e pagina contenitrice, card a due righe a tutta altezza,
 * allineamento flex dell'icona di ricerca e pieno supporto al tasto Invio.
 * FEAT DUAL ANALYTICS BUTTONS: Separazione del pulsante analitico dello Step 2 in due pulsanti distinti
 * per l'autoselezione immediata di "Tabella Pivot" o "Grafico Visivo".
 * FEAT TIME SERIES CHART: Opzioni Asse Temporale (Granularità, Finestra con 15d/160d, Riempimento giorni vuoti),
 * palette ereditata da colonne Select, pre-impostazione Conteggio e auto-stacking.
 * FEAT LIVE PREVIEW & CHART OPTIONS: Pulsante "Applica" con ripristino su Annulla, ordinamento categorie,
 * limite Top-N + Altri, opzione beginAtZero e scala 100% per grafici impilati.
 * FEAT VISUAL ICON CONTROLS: Sostituzione dei dropdown di Ordine, Legenda e Altezza con selettori
 * visivi ad icone SVG dotati di tooltip, griglia palette responsive (2/3 colonne) e visibilità contestuale per Ciambella/Stacking.
 * FEAT AUTO-FOCUS TITLE ON CREATE: Selezione automatica del titolo del widget alla creazione fisica di una vista collegata o pivot.
 * FIX SELECT PALETTE PREVIEW: Escluso --tx-c1 (bianco/nero) dalla preview dei colori Select mappandolo su --tx-c2 e allineando il fallback al tema.
 */

const AdvancedPivotMenus = {
    pendingConfig: null,
    _initialSnapshot: null,
    draggedIndex: null,
    draggedType: null,
    _availableDbList: [],

    _getDefaultChartConfig: () => ({
        visible: false,
        type: 'bar',
        stacked: false,
        stacked100: false,
        beginAtZero: true,
        sortOrder: 'default',
        topN: 'all',
        showLabels: true,
        centerTotal: true,
        legendPos: 'bottom',
        colorPalette: 'default',
        height: 'medium',
        timeGranularity: 'day',
        timeWindow: 'auto',
        fillTimeGaps: true
    }),

    _focusWidgetTitle: (tableId) => {
        if (!tableId) return;
        setTimeout(() => {
            const wrapperEl = document.getElementById(tableId);
            const titleEl = wrapperEl ? wrapperEl.querySelector('.widget-title, .adv-table-title') : null;
            if (titleEl && titleEl.getAttribute('contenteditable') === 'true') {
                if (titleEl.scrollIntoView) {
                    titleEl.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                }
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
        }, 60);
    },

    openOptions: (e, tableId) => {
        if (e) e.stopPropagation();
        AdvancedTable.closeDropdowns(true);

        let state = AdvancedTable.getState(tableId);
        if (!state) return;

        const isFreeWidth = state.freeWidth === true;
        const isStriped = state.striped !== false;
        const isFooterHidden = state.hideFooterControls === true;

        const widthLabel = I18n.t('adv_menus.fit_page_width') + '&nbsp;' + (!state.freeWidth ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '');
        const zebraLabel = I18n.t('adv_menus.striped_rows') + (state.striped !== false ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '');
        const footerLabel = I18n.t('adv_menus.footer_controls_pivot') + (!isFooterHidden ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '');

        // --- CALCOLO VISIBILITA' CAMPI ---
        let viewId = 'table';
        if (state.viewType === 'board') viewId = 'board_' + state.boardGroupBy;
        else if (state.viewType === 'calendar') viewId = 'calendar_' + state.calendarDateCol;
        else if (state.viewType === 'timeline') viewId = 'timeline_' + state.timelineDateCol;
        else if (state.viewType === 'tree') viewId = 'table';

        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols : [];
        const visibleItems = [];
        const hiddenItems = [];

        state.columns.forEach(c => {
            const isVisible = !hiddenList.includes(c.id);
            const item = { label: c.name, icon: isVisible ? Icons.eye : Icons.eyeOff, disabled: (isVisible && (state.columns.length - hiddenList.length === 1)), onClick: () => AdvancedTableMenus.toggleColVisibility(tableId, c.id) };
            if (isVisible) visibleItems.push(item); else hiddenItems.push(item);
        });

        let visibilityItems = [...visibleItems];
        if (hiddenItems.length > 0) {
            if (visibleItems.length > 0) visibilityItems.push({ type: 'divider' });
            visibilityItems.push({ type: 'custom', html: `<div style="font-size:0.65rem; font-weight:bold; color:var(--text-secondary); padding:4px 8px; text-transform:uppercase; letter-spacing:0.05em;">${I18n.t('adv_menus.hidden_fields')}</div>` });
            visibilityItems = visibilityItems.concat(hiddenItems);
        }

        const menuItems = [
            { icon: Icons.eye, label: I18n.t('adv_menus.view_field'), type: 'submenu', items: visibilityItems },
            { type: 'divider' },
            { icon: Icons.widthFit, label: widthLabel, onClick: () => AdvancedTable.toggleFreeWidth(tableId) },
            { icon: Icons.zebra, label: zebraLabel, onClick: () => AdvancedPivotMenus.toggleZebra(tableId) }
        ];

        if (!state.isPivot) {
            menuItems.push({ icon: Icons.layoutAuto, label: footerLabel, onClick: () => AdvancedTableMenus.toggleFooterControls(tableId) });
        }

        menuItems.push({ type: 'divider' });

        if (state.isPivot) {
            menuItems.push({ icon: Icons.settings, label: I18n.t('adv_menus.modify_pivot'), onClick: () => AdvancedPivotMenus.openCreateWizard(tableId, false) });
            menuItems.push({ type: 'divider' });
        }

        if (state.sourceTableId) {
            menuItems.push({ icon: Icons.tableDatabase, label: I18n.t('adv_menus.go_to_original_db'), onClick: () => UI.jumpToWidget(state.sourceTableId) });
            menuItems.push({ type: 'divider' });
        }

        if (!state.isPivot) {
            menuItems.push({
                icon: Icons.tableSimple || Icons.export,
                label: I18n.t('adv_menus.csv_submenu'),
                type: 'submenu',
                items: [
                    { icon: Icons.export, label: I18n.t('adv_menus.export_csv'), onClick: () => AdvancedTable.exportCSV(tableId) },
                    { icon: Icons.export, label: I18n.t('adv_menus.export_csv_schema'), onClick: () => AdvancedTable.exportCSVWithSchema(tableId) }
                ]
            });
        } else {
            menuItems.push({ icon: Icons.export, label: I18n.t('adv_menus.export_csv'), onClick: () => AdvancedTable.exportCSV(tableId) });
        }
        menuItems.push({ type: 'divider' });
        
        menuItems.push({ 
            icon: Icons.trash, 
            label: state.isPivot ? I18n.t('adv_menus.remove_pivot') : I18n.t('adv_menus.remove_linked_view'), 
            danger: true, 
            onClick: () => AdvancedTable.deleteTable(tableId) 
        });

        const anchor = e ? e.currentTarget.id : `adv-opt-btn-${tableId}`;
        UI.Menu.buildContextMenu(anchor, menuItems);
    },

    toggleZebra: (tableId) => {
        let state = AdvancedTable.getState(tableId);
        state.striped = state.striped === false ? true : false;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
        Store.triggerAutoSave();
    },

    selectChartType: (type) => {
        const input = document.getElementById('pivotChartStyle');
        if (input) input.value = type;
        document.querySelectorAll('.chart-type-card').forEach(card => {
            if (card.dataset.type === type) {
                card.style.borderColor = 'var(--accent-color)';
                card.style.backgroundColor = 'rgba(37, 99, 235, 0.05)';
                const icon = card.querySelector('.chart-type-icon');
                if (icon) icon.style.color = 'var(--accent-color)';
            } else {
                card.style.borderColor = 'var(--border-color)';
                card.style.backgroundColor = 'var(--bg-color)';
                const icon = card.querySelector('.chart-type-icon');
                if (icon) icon.style.color = 'var(--text-secondary)';
            }
        });
        AdvancedPivotMenus.updateTimeSeriesUI();
    },

    selectChartOptionCard: (inputId, groupClass, val) => {
        const input = document.getElementById(inputId);
        if (input) input.value = val;
        document.querySelectorAll('.' + groupClass).forEach(card => {
            if (card.dataset.value === val) {
                card.style.borderColor = 'var(--accent-color)';
                card.style.backgroundColor = 'rgba(37, 99, 235, 0.08)';
                card.style.color = 'var(--accent-color)';
            } else {
                card.style.borderColor = 'var(--border-color)';
                card.style.backgroundColor = 'var(--bg-color)';
                card.style.color = 'var(--text-secondary)';
            }
        });
    },

    selectPalette: (paletteKey) => {
        const input = document.getElementById('chartColorPalette');
        if (input) input.value = paletteKey;
        document.querySelectorAll('.palette-card').forEach(card => {
            if (card.dataset.palette === paletteKey) {
                card.style.borderColor = 'var(--accent-color)';
                card.style.backgroundColor = 'rgba(37, 99, 235, 0.08)';
                card.style.boxShadow = '0 0 0 1px var(--accent-color)';
            } else {
                card.style.borderColor = 'var(--border-color)';
                card.style.backgroundColor = 'transparent';
                card.style.boxShadow = 'none';
            }
        });
    },

    updateTimeSeriesUI: () => {
        const config = AdvancedPivotMenus.pendingConfig;
        if (!config || !config.sourceId) return;

        const sourceState = AdvancedTable.getTableState(config.sourceId);
        if (!sourceState || !Array.isArray(sourceState.columns)) return;

        const chartType = document.getElementById('pivotChartStyle')?.value || 'bar';
        const isPieType = chartType === 'pie' || chartType === 'doughnut';
        const isDoughnut = chartType === 'doughnut';
        const isTimeChartCompatible = ['bar', 'horizontalBar', 'line'].includes(chartType);

        const grp0Col = config.groupBy.length > 0 ? sourceState.columns.find(c => c.id === config.groupBy[0]) : null;
        const grp1Col = config.groupBy.length > 1 ? sourceState.columns.find(c => c.id === config.groupBy[1]) : null;
        const isFirstColDate = !!(grp0Col && ['date', 'datetime', 'created_time', 'last_edited_time'].includes(grp0Col.type));

        const timeBox = document.getElementById('pivotTimeSeriesOptions');
        if (timeBox) {
            timeBox.style.display = (isFirstColDate && isTimeChartCompatible) ? 'flex' : 'none';
        }

        // Gestione visibilità opzioni specifiche per tipo di grafico
        const beginZeroRow = document.getElementById('chartBeginAtZeroRow');
        if (beginZeroRow) {
            beginZeroRow.style.display = isPieType ? 'none' : 'flex';
        }

        const centerTotalRow = document.getElementById('chartCenterTotalRow');
        if (centerTotalRow) {
            centerTotalRow.style.display = isDoughnut ? 'flex' : 'none';
        }

        const hasTwoGroups = config.groupBy.length >= 2;
        const stackedRow = document.getElementById('chartStackedRow');
        const stackedCheck = document.getElementById('chartStacked');
        if (stackedRow) {
            stackedRow.style.display = isPieType ? 'none' : 'flex';
            stackedRow.style.opacity = hasTwoGroups ? '1' : '0.5';
        }
        if (stackedCheck) {
            stackedCheck.disabled = !hasTwoGroups;
        }

        const isStacked = stackedCheck?.checked;
        const stacked100Row = document.getElementById('chartStacked100Row');
        if (stacked100Row) {
            stacked100Row.style.display = (isStacked && !isPieType && hasTwoGroups) ? 'flex' : 'none';
        }

        // Gestione avviso informativo per Multi-Select come seconda dimensione (stacking)
        const multiHint = document.getElementById('pivotMultiSelectStackHint');
        if (multiHint) {
            multiHint.style.display = (isStacked && !isPieType && grp1Col && grp1Col.type === 'multi-select') ? 'block' : 'none';
        }

        // Gestione dinamica della palette "Colori della colonna Select"
        const selectPaletteCard = document.querySelector('.palette-card[data-palette="select"]');
        const selectColForColors = (grp1Col && ['select', 'multi-select'].includes(grp1Col.type))
            ? grp1Col
            : ((grp0Col && ['select', 'multi-select'].includes(grp0Col.type)) ? grp0Col : null);

        if (selectPaletteCard) {
            if (selectColForColors) {
                selectPaletteCard.style.display = 'flex';
                const swatchesBox = selectPaletteCard.querySelector('.palette-swatches');
                if (swatchesBox) {
                    const style = getComputedStyle(document.body);
                    const opts = (sourceState.selectOptions && sourceState.selectOptions[selectColForColors.id]) || [];
                    const colorsMap = (sourceState.selectColors && sourceState.selectColors[selectColForColors.id]) || {};
                    const resolvedSquares = [];
                    const used = new Set();

                    const fallbackPool = [
                        style.getPropertyValue('--accent-color').trim() || '#2563eb',
                        style.getPropertyValue('--tx-c4').trim() || '#ff8600',
                        style.getPropertyValue('--tx-c6').trim() || '#00a856',
                        style.getPropertyValue('--tx-c8').trim() || '#853bc7',
                        style.getPropertyValue('--tx-c9').trim() || '#c52779',
                        style.getPropertyValue('--tx-c3').trim() || '#b15a35',
                        style.getPropertyValue('--tx-c7').trim() || '#0f8ddf',
                        style.getPropertyValue('--tx-c5').trim() || '#c09d00',
                        style.getPropertyValue('--tx-c10').trim() || '#ce1711',
                        style.getPropertyValue('--tx-c2').trim() || '#878787'
                    ];

                    opts.slice(0, 6).forEach(opt => {
                        const cls = colorsMap[opt] || '';
                        const m = cls.match(/(?:hl|tx)-c(\d+)/);
                        const colorIdx = m && m[1] ? (m[1] === '1' ? '2' : m[1]) : null;
                        let hex = colorIdx ? style.getPropertyValue(`--tx-c${colorIdx}`).trim() : '';
                        if (hex) used.add(hex.toLowerCase());
                        if (!hex) {
                            hex = fallbackPool.find(c => !used.has(c.toLowerCase())) || fallbackPool[0];
                            used.add(hex.toLowerCase());
                        }
                        resolvedSquares.push(`<div style="width:16px; height:16px; border-radius:3px; background-color:${hex}; border:1px solid rgba(0,0,0,0.1);"></div>`);
                    });
                    if (resolvedSquares.length === 0) {
                        resolvedSquares.push(`<div style="width:16px; height:16px; border-radius:3px; background-color:var(--accent-color); border:1px solid rgba(0,0,0,0.1);"></div>`);
                    }
                    swatchesBox.innerHTML = resolvedSquares.join('');
                }
            } else {
                selectPaletteCard.style.display = 'none';
                const curPaletteInput = document.getElementById('chartColorPalette');
                if (curPaletteInput && curPaletteInput.value === 'select') {
                    AdvancedPivotMenus.selectPalette('default');
                }
            }
        }
    },

    _syncChartConfigFromDOM: () => {
        if (!AdvancedPivotMenus.pendingConfig) return false;

        const displaySelect = document.getElementById('pivotDisplayType');
        const chartTypeInput = document.getElementById('pivotChartStyle');
        const stackCheck = document.getElementById('chartStacked');
        const stacked100Check = document.getElementById('chartStacked100');
        const beginZeroCheck = document.getElementById('chartBeginAtZero');
        const sortOrderSel = document.getElementById('chartSortOrder');
        const topNSel = document.getElementById('chartTopN');
        const labelsCheck = document.getElementById('chartShowLabels');
        const centerCheck = document.getElementById('chartCenterTotal');
        const legendPosSel = document.getElementById('chartLegendPos');
        const paletteSel = document.getElementById('chartColorPalette');
        const heightSel = document.getElementById('chartHeight');
        const timeGranSel = document.getElementById('chartTimeGranularity');
        const timeWinSel = document.getElementById('chartTimeWindow');
        const fillGapsCheck = document.getElementById('chartFillTimeGaps');

        const isChart = displaySelect ? displaySelect.value === 'chart' : true;

        AdvancedPivotMenus.pendingConfig.chartConfig = {
            visible: isChart,
            type: chartTypeInput ? chartTypeInput.value : 'bar',
            stacked: stackCheck ? stackCheck.checked : false,
            stacked100: stacked100Check ? stacked100Check.checked : false,
            beginAtZero: beginZeroCheck ? beginZeroCheck.checked : true,
            sortOrder: sortOrderSel ? sortOrderSel.value : 'default',
            topN: topNSel ? topNSel.value : 'all',
            showLabels: labelsCheck ? labelsCheck.checked : true,
            centerTotal: centerCheck ? centerCheck.checked : true,
            legendPos: legendPosSel ? legendPosSel.value : 'bottom',
            colorPalette: paletteSel ? paletteSel.value : 'default',
            height: heightSel ? heightSel.value : 'medium',
            timeGranularity: timeGranSel ? timeGranSel.value : 'day',
            timeWindow: timeWinSel ? timeWinSel.value : 'auto',
            fillTimeGaps: fillGapsCheck ? fillGapsCheck.checked : true
        };
        return true;
    },

    switchToFullConfig: (tableId) => {
        AdvancedPivotMenus._syncChartConfigFromDOM();
        AdvancedPivotMenus.openCreateWizard(tableId, false, true);
    },

    // =========================================================================
    // SELETTORE ORIGINE DATI: Render e Filtraggio Dinamico delle Card Database
    // =========================================================================
    renderSourceDatabaseCards: (filterQuery = '') => {
        const container = document.getElementById('pivotSourceCardsContainer');
        if (!container) return;

        const cleanFilter = (filterQuery || '').trim().toLowerCase();
        const databases = AdvancedPivotMenus._availableDbList || [];

        const filtered = databases.filter(db => {
            if (!cleanFilter) return true;
            const matchTitle = db.title.toLowerCase().includes(cleanFilter);
            const matchParent = db.parentNote.toLowerCase().includes(cleanFilter);
            return matchTitle || matchParent;
        });

        if (filtered.length === 0) {
            container.innerHTML = `
                <div style="padding: 30px 15px; text-align: center; color: var(--text-secondary); font-style: italic; background: rgba(0,0,0,0.02); border: 1px dashed var(--border-color); border-radius: 6px;">
                    ${I18n.t('adv_pivot_menu.no_databases_found') || 'Nessun database trovato corrispondente alla ricerca.'}
                </div>
            `;
            return;
        }

        let html = '';
        filtered.forEach((db) => {
            const safeTitle = UI.escapeHTML(db.title);
            const safeParent = UI.escapeHTML(db.parentNote);
            const formattedRecords = db.rowCount.toLocaleString();
            const countLabel = I18n.t('adv_pivot_menu.source_records_count', { records: formattedRecords, cols: db.colCount }) || `${formattedRecords} record • ${db.colCount} col.`;

            let renderedTitle = safeTitle;
            let renderedParent = safeParent;
            if (cleanFilter) {
                const escapedQuery = cleanFilter.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                const regex = new RegExp(`(${escapedQuery})`, 'gi');
                renderedTitle = renderedTitle.replace(regex, '<mark class="search-highlight" style="display:inline; padding:0 2px; border-radius:2px;">$1</mark>');
                renderedParent = renderedParent.replace(regex, '<mark class="search-highlight" style="display:inline; padding:0 2px; border-radius:2px;">$1</mark>');
            }

            html += `
                <div class="source-db-card" 
                     data-db-id="${db.id}" 
                     tabindex="0"
                     style="display: flex; align-items: center; justify-content: space-between; border: 1px solid var(--border-color); padding: 10px 14px; border-radius: 6px; cursor: pointer; transition: all 0.15s ease; background: var(--bg-color); margin-bottom: 8px; outline: none;"
                     onmouseenter="this.style.borderColor='var(--accent-color)'; this.style.backgroundColor='var(--item-hover)';"
                     onmouseleave="this.style.borderColor='var(--border-color)'; this.style.backgroundColor='var(--bg-color)';"
                     onclick="AdvancedPivotMenus.selectSourceDatabase('${db.id}')">
                    
                    <div style="display: flex; align-items: center; gap: 12px; overflow: hidden; min-width: 0; flex: 1;">
                        <span style="color: var(--accent-color); display: inline-flex; flex-shrink: 0; transform: scale(1.15);">${Icons.tableDatabase}</span>
                        <div style="display: flex; flex-direction: column; overflow: hidden; min-width: 0; gap: 3px;">
                            <span style="font-weight: 700; font-size: 0.92rem; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                                ${renderedTitle}
                            </span>
                            <span style="font-size: 0.75rem; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 4px;">
                                <span style="opacity: 0.7; display: inline-flex; width: 12px; justify-content: center;">${Icons.file}</span>
                                <span>${renderedParent}</span>
                            </span>
                        </div>
                    </div>

                    <div style="display: flex; align-items: center; gap: 8px; flex-shrink: 0; margin-left: 10px;">
                        <span style="font-size: 0.72rem; color: var(--text-secondary); background: rgba(0,0,0,0.04); border: 1px solid var(--border-color); padding: 2px 8px; border-radius: 10px; font-family: monospace; font-variant-numeric: tabular-nums;">
                            ${countLabel}
                        </span>
                        <span style="color: var(--accent-color); font-size: 1rem; display: inline-flex; opacity: 0.7;">›</span>
                    </div>
                </div>
            `;
        });

        container.innerHTML = html;
    },

    selectSourceDatabase: (sourceId) => {
        if (!sourceId) return;

        AdvancedPivotMenus.pendingConfig.sourceId = sourceId;
        const hiddenSelect = document.getElementById('pivotSourceSelect');
        if (hiddenSelect) hiddenSelect.value = sourceId;

        AdvancedPivotMenus.pendingConfig.groupBy = [];
        AdvancedPivotMenus.pendingConfig.aggregations = [];

        AdvancedPivotMenus.loadSchemaForStep2();
    },

    resetToSourceSelection: () => {
        const step2 = document.getElementById('linkedStep2');
        if (step2) step2.style.display = 'none';

        const pStep2 = document.getElementById('pivotStep2');
        if (pStep2) pStep2.style.display = 'none';

        const pVis = document.getElementById('pivotVisualSettings');
        if (pVis) pVis.style.display = 'none';

        const applyBtn = document.getElementById('btnApplyPivotPreview');
        if (applyBtn) applyBtn.style.display = 'none';

        const finalizeBtn = document.getElementById('btnFinalizePivot');
        if (finalizeBtn) finalizeBtn.style.display = 'none';

        const step1 = document.getElementById('linkedStep1');
        if (step1) {
            step1.style.display = 'flex';
            const searchInput = document.getElementById('pivotSourceSearch');
            if (searchInput) {
                searchInput.value = '';
                AdvancedPivotMenus.renderSourceDatabaseCards('');
                setTimeout(() => searchInput.focus(), 50);
            }
        }
    },

    _buildIconCardsRowHTML: (inputId, groupClass, currentVal, optionsList) => {
        let html = `<div style="display:flex; gap:6px; flex-wrap:wrap; flex:1;">`;
        html += `<input type="hidden" id="${inputId}" value="${currentVal}">`;
        optionsList.forEach(opt => {
            const isActive = currentVal === opt.value;
            const safeTooltip = UI.escapeHTML(opt.label);
            html += `
                <div class="${groupClass}" data-value="${opt.value}" data-tooltip="${safeTooltip}"
                     onclick="AdvancedPivotMenus.selectChartOptionCard('${inputId}', '${groupClass}', '${opt.value}')"
                     style="width:36px; height:32px; border:1px solid ${isActive ? 'var(--accent-color)' : 'var(--border-color)'}; border-radius:6px; display:flex; align-items:center; justify-content:center; cursor:pointer; transition:all 0.15s ease; background:${isActive ? 'rgba(37, 99, 235, 0.08)' : 'var(--bg-color)'}; color:${isActive ? 'var(--accent-color)' : 'var(--text-secondary)'};">
                    ${opt.svg}
                </div>
            `;
        });
        html += `</div>`;
        return html;
    },

    openCreateWizard: (editTableId = null, chartOnlyMode = false, preserveDraft = false) => {
        AdvancedTable.closeDropdowns(true);
        const dbList = [];
        let sourceDbTitle = '';
        let sourceState = null;

        // POPOLAMENTO E ORDINAMENTO ALFABETICO NATURALE (A-Z) DI TUTTI I DATABASE
        if (AppState.databases) {
            AppState.getRelationalDatabaseIds().forEach(id => {
                const s = AppState.databases[id];
                if (s && !s.isPivot && !s.isLinkedView && s.columns && !id.includes('adv_code_') && !id.includes('adv_btnbar_') && !id.includes('adv_cols_') && !id.includes('adv_journal_')) {
                    const parentName = typeof AdvancedTable.getParentNoteName === 'function' 
                        ? AdvancedTable.getParentNoteName(id) 
                        : (typeof UI.getParentNoteName === 'function' ? UI.getParentNoteName(id) : 'Workspace');
                    
                    dbList.push({ 
                        id: id, 
                        title: s.title || I18n.t('editor.database'),
                        parentNote: parentName || 'Workspace',
                        rowCount: (s.rows || []).length,
                        colCount: (s.columns || []).length
                    });
                }
            });
        }

        dbList.sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
        AdvancedPivotMenus._availableDbList = dbList;

        if (!preserveDraft || !AdvancedPivotMenus.pendingConfig || AdvancedPivotMenus.pendingConfig.tableId !== editTableId) {
            AdvancedPivotMenus.pendingConfig = {
                tableId: editTableId,
                sourceId: null,
                groupBy: [],
                aggregations: [],
                chartConfig: AdvancedPivotMenus._getDefaultChartConfig()
            };

            // Salva lo snapshot iniziale per consentire il ripristino pulito in caso di Annulla dopo Anteprima
            if (editTableId) {
                const origState = AdvancedTable.getState(editTableId);
                AdvancedPivotMenus._initialSnapshot = origState
                    ? { isNew: false, tableId: editTableId, state: JSON.parse(JSON.stringify(origState)), previewApplied: false }
                    : null;
            } else {
                AdvancedPivotMenus._initialSnapshot = { isNew: true, createdTableId: null, previewApplied: false };
            }
        }

        let isEditing = false;
        if (editTableId) {
            const state = AdvancedTable.getState(editTableId);
            if (state && state.isPivot) {
                isEditing = true;
                if (!AdvancedPivotMenus.pendingConfig.sourceId) {
                    AdvancedPivotMenus.pendingConfig.sourceId = state.sourceTableId;
                    AdvancedPivotMenus.pendingConfig.groupBy = [...state.groupBy];
                    AdvancedPivotMenus.pendingConfig.aggregations = JSON.parse(JSON.stringify(state.aggregations));
                    
                    if (state.chartConfig) {
                        AdvancedPivotMenus.pendingConfig.chartConfig = Object.assign(
                            AdvancedPivotMenus._getDefaultChartConfig(), 
                            JSON.parse(JSON.stringify(state.chartConfig))
                        );
                    }
                }

                const dbRef = dbList.find(d => d.id === state.sourceTableId);
                sourceDbTitle = dbRef ? dbRef.title : I18n.t('adv_pivot_menu.source_not_found');
                sourceState = AdvancedTable.getTableState(state.sourceTableId);
            }
        }

        const cCfg = AdvancedPivotMenus.pendingConfig.chartConfig;
        const isChart = cCfg.visible;
        const chartType = cCfg.type || 'bar';
        const sortOrder = cCfg.sortOrder || 'default';
        const topN = cCfg.topN !== undefined ? String(cCfg.topN) : 'all';
        const beginAtZero = cCfg.beginAtZero !== false;
        const stacked100 = cCfg.stacked100 === true;
        const legendPos = cCfg.legendPos || 'bottom';
        const currentPalette = cCfg.colorPalette || 'default';
        const currentHeight = cCfg.height || 'medium';
        const timeGranularity = cCfg.timeGranularity || 'day';
        const timeWindow = cCfg.timeWindow || 'auto';
        const fillTimeGaps = cCfg.fillTimeGaps !== false;

        const svgBar = `<svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" stroke-width="1.5" fill="none"><rect x="18" y="3" width="4" height="18"></rect><rect x="10" y="8" width="4" height="13"></rect><rect x="2" y="13" width="4" height="8"></rect></svg>`;
        const svgHBar = `<svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" stroke-width="1.5" fill="none"><rect x="3" y="2" width="18" height="4"></rect><rect x="3" y="10" width="13" height="4"></rect><rect x="3" y="18" width="8" height="4"></rect></svg>`;
        const svgLine = `<svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" stroke-width="1.5" fill="none"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline></svg>`;
        const svgDoughnut = `<svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" stroke-width="2" fill="none"><circle cx="12" cy="12" r="9"></circle><circle cx="12" cy="12" r="4"></circle></svg>`;
        const svgPie = `<svg viewBox="0 0 24 24" width="32" height="32" stroke="currentColor" stroke-width="2" fill="none"><circle cx="12" cy="12" r="9"></circle><path d="M12 12 L12 3 A9 9 0 0 1 21 12 Z" fill="currentColor" opacity="0.3"></path><path d="M12 3v9h9"></path></svg>`;

        // Icone SVG compatte (18x18) per Ordine Categorie, Posizione Legenda e Altezza Grafico
        const sortOrderCardsHTML = AdvancedPivotMenus._buildIconCardsRowHTML('chartSortOrder', 'chart-sort-card', sortOrder, [
            {
                value: 'default',
                label: I18n.t('adv_pivot_menu.sort_default'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round"><line x1="4" y1="6" x2="14" y2="6"></line><line x1="4" y1="12" x2="20" y2="12"></line><line x1="4" y1="18" x2="11" y2="18"></line></svg>`
            },
            {
                value: 'desc',
                label: I18n.t('adv_pivot_menu.sort_desc'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="18" y2="6"></line><line x1="4" y1="12" x2="13" y2="12"></line><line x1="4" y1="18" x2="8" y2="18"></line><polyline points="16 15 19 18 22 15"></polyline><line x1="19" y1="10" x2="19" y2="18"></line></svg>`
            },
            {
                value: 'asc',
                label: I18n.t('adv_pivot_menu.sort_asc'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"><line x1="4" y1="6" x2="6" y2="6"></line><line x1="4" y1="12" x2="10" y2="12"></line><line x1="4" y1="18" x2="14" y2="18"></line><polyline points="16 15 19 18 22 15"></polyline><line x1="19" y1="10" x2="19" y2="18"></line></svg>`
            }
        ]);

        const legendPosCardsHTML = AdvancedPivotMenus._buildIconCardsRowHTML('chartLegendPos', 'chart-legend-card', legendPos, [
            {
                value: 'bottom',
                label: I18n.t('adv_pivot_menu.legend_bottom'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.4"></rect><rect x="6" y="15" width="12" height="3" rx="1" fill="currentColor" stroke="none"></rect></svg>`
            },
            {
                value: 'right',
                label: I18n.t('adv_pivot_menu.legend_right'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.4"></rect><rect x="15" y="6" width="3" height="12" rx="1" fill="currentColor" stroke="none"></rect></svg>`
            },
            {
                value: 'left',
                label: I18n.t('adv_pivot_menu.legend_left'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.4"></rect><rect x="6" y="6" width="3" height="12" rx="1" fill="currentColor" stroke="none"></rect></svg>`
            },
            {
                value: 'none',
                label: I18n.t('adv_pivot_menu.legend_none'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.4"></rect><line x1="6" y1="18" x2="18" y2="6"></line></svg>`
            }
        ]);

        const heightCardsHTML = AdvancedPivotMenus._buildIconCardsRowHTML('chartHeight', 'chart-height-card', currentHeight, [
            {
                value: 'small',
                label: I18n.t('adv_pivot_menu.chart_height_small'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.3"></rect><rect x="5" y="13" width="14" height="6" rx="1" fill="currentColor" stroke="none"></rect></svg>`
            },
            {
                value: 'medium',
                label: I18n.t('adv_pivot_menu.chart_height_medium'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.3"></rect><rect x="5" y="9" width="14" height="10" rx="1" fill="currentColor" stroke="none"></rect></svg>`
            },
            {
                value: 'large',
                label: I18n.t('adv_pivot_menu.chart_height_large'),
                svg: `<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="1.6" fill="none"><rect x="3" y="3" width="18" height="18" rx="2" opacity="0.3"></rect><rect x="5" y="5" width="14" height="14" rx="1" fill="currentColor" stroke="none"></rect></svg>`
            }
        ]);

        const style = getComputedStyle(document.body);
        const pastelDefaults = ['#93c5fd', '#fca5a5', '#86efac', '#fde047', '#d8b4fe', '#f9a8d4'];
        const vibrantDefaults = ['#2563eb', '#dc2626', '#16a34a', '#ea580c', '#9333ea', '#db2777'];
        const oceanDefaults = ['#0284c7', '#0d9488', '#3b82f6', '#06b6d4', '#6366f1', '#1e40af'];
        const sunsetDefaults = ['#ea580c', '#e11d48', '#d97706', '#9333ea', '#f59e0b', '#be123c'];

        const palettes = {
            default: [
                style.getPropertyValue('--accent-color').trim() || '#2563eb',
                style.getPropertyValue('--tx-c4').trim() || '#ff8600',
                style.getPropertyValue('--tx-c6').trim() || '#00a856',
                style.getPropertyValue('--tx-c8').trim() || '#853bc7',
                style.getPropertyValue('--tx-c9').trim() || '#c52779',
                style.getPropertyValue('--tx-c3').trim() || '#b15a35'
            ],
            pastel: [1, 2, 3, 4, 5, 6].map((i, idx) => style.getPropertyValue(`--chart-pastel-${i}`).trim() || pastelDefaults[idx]),
            vibrant: [1, 2, 3, 4, 5, 6].map((i, idx) => style.getPropertyValue(`--chart-vibrant-${i}`).trim() || vibrantDefaults[idx]),
            ocean: [1, 2, 3, 4, 5, 6].map((i, idx) => style.getPropertyValue(`--chart-ocean-${i}`).trim() || oceanDefaults[idx]),
            sunset: [1, 2, 3, 4, 5, 6].map((i, idx) => style.getPropertyValue(`--chart-sunset-${i}`).trim() || sunsetDefaults[idx])
        };

        const paletteNames = { 
            select: I18n.t('adv_pivot_menu.palette_select'),
            default: I18n.t('adv_pivot_menu.palette_default'), 
            pastel: I18n.t('adv_pivot_menu.palette_pastel'), 
            vibrant: I18n.t('adv_pivot_menu.palette_vibrant'), 
            ocean: I18n.t('adv_pivot_menu.palette_ocean'), 
            sunset: I18n.t('adv_pivot_menu.palette_sunset') 
        };

        let paletteHTML = `<div style="display:grid; grid-template-columns: repeat(auto-fill, minmax(125px, 1fr)); gap:6px; margin-bottom:15px;">
            <input type="hidden" id="chartColorPalette" value="${currentPalette}">`;

        // Card opzionale dinamica per i colori ereditati da Select (visibile solo se una colonna select/multi-select è nei gruppi)
        const isSelectPalActive = currentPalette === 'select';
        paletteHTML += `
            <div class="palette-card" data-palette="select" data-tooltip="${UI.escapeHTML(paletteNames.select)}" onclick="AdvancedPivotMenus.selectPalette('select')"
                 style="display:none; align-items:center; justify-content:center; padding:8px 6px; border-radius:6px; border:1px solid ${isSelectPalActive ? 'var(--accent-color)' : 'var(--border-color)'}; background:${isSelectPalActive ? 'rgba(37,99,235,0.08)' : 'transparent'}; box-shadow:${isSelectPalActive ? '0 0 0 1px var(--accent-color)' : 'none'}; cursor:pointer; transition:all 0.12s;">
                <div class="palette-swatches" style="display:flex; gap:3px;"></div>
            </div>`;

        for (const [key, colors] of Object.entries(palettes)) {
            const isActive = currentPalette === key;
            const colorSquares = colors.map(c => `<div style="width:16px; height:16px; border-radius:3px; background-color:${c}; border:1px solid rgba(0,0,0,0.1);"></div>`).join('');
            
            paletteHTML += `
            <div class="palette-card" data-palette="${key}" data-tooltip="${UI.escapeHTML(paletteNames[key])}" onclick="AdvancedPivotMenus.selectPalette('${key}')"
                 style="display:flex; align-items:center; justify-content:center; padding:8px 6px; border-radius:6px; border:1px solid ${isActive ? 'var(--accent-color)' : 'var(--border-color)'}; background:${isActive ? 'rgba(37,99,235,0.08)' : 'transparent'}; box-shadow:${isActive ? '0 0 0 1px var(--accent-color)' : 'none'}; cursor:pointer; transition:all 0.12s;">
                <div class="palette-swatches" style="display:flex; gap:3px;">${colorSquares}</div>
            </div>`;
        }
        paletteHTML += `</div>`;

        let summaryHTML = '';
        if (chartOnlyMode && isEditing) {
            let xLabels = AdvancedPivotMenus.pendingConfig.groupBy.map(id => {
                const c = sourceState?.columns.find(col => col.id === id);
                return c ? c.name : I18n.t('adv_actions.unknown');
            }).join(' + ');

            let yLabels = AdvancedPivotMenus.pendingConfig.aggregations.map(agg => agg.label).join(', ');

            summaryHTML = `
                <div class="adv-card-interactive" onclick="AdvancedPivotMenus.switchToFullConfig('${editTableId}')"
                     title="Clicca per modificare raggruppamenti, formule e metriche analitiche"
                     style="background: var(--bg-color); padding: 12px 14px; border-radius: 6px; border: 1px solid var(--border-color); margin-bottom: 20px; font-size:0.8rem; cursor: pointer; transition: all 0.2s ease; box-shadow: 0 1px 3px rgba(0,0,0,0.05);"
                     onmouseenter="this.style.borderColor='var(--accent-color)'; this.style.backgroundColor='var(--item-hover)';"
                     onmouseleave="this.style.borderColor='var(--border-color)'; this.style.backgroundColor='var(--bg-color)';">
                    
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; border-bottom:1px solid var(--border-color); padding-bottom:6px;">
                        <span style="font-weight:bold; color:var(--text-secondary); text-transform:uppercase; font-size:0.7rem; letter-spacing:0.05em;">${I18n.t('adv_pivot_menu.data_structure_title')}</span>
                        <span style="font-size:0.75rem; color:var(--accent-color); font-weight:bold; display:inline-flex; align-items:center; gap:4px;">
                            ${Icons.edit} ${I18n.t('adv_pivot_menu.edit_data_groups_btn')}
                        </span>
                    </div>

                    <div style="display:flex; align-items:center; gap:8px; margin-bottom:6px;">
                        <span style="opacity:0.6; display:inline-flex;">${Icons.tableDatabase}</span> 
                        <span style="color:var(--text-secondary);">${I18n.t('adv_pivot_menu.source_label')}</span> <b>${sourceDbTitle}</b>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px; margin-bottom:4px;">
                        <span style="color:var(--accent-color); display:inline-flex;">${Icons.folder}</span> 
                        <span style="color:var(--text-secondary);">${I18n.t('adv_pivot_menu.x_axis_label')}</span> <b>${xLabels || I18n.t('common.none')}</b>
                    </div>
                    <div style="display:flex; align-items:center; gap:8px;">
                        <span style="color:var(--tx-c4); display:inline-flex;">${Icons.formula}</span> 
                        <span style="color:var(--text-secondary);">${I18n.t('adv_pivot_menu.y_axis_label')}</span> <b>${yLabels || I18n.t('common.none')}</b>
                    </div>
                </div>
            `;
        }

        const searchPlaceholder = I18n.t('adv_pivot_menu.search_source_placeholder');

        const bodyHTML = `
            <div style="display:flex; flex-direction:column; flex:1; min-height:0; height:100%;">
                <!-- STEP 1: SELEZIONE DEL DATABASE ORIGINALE CON BARRA DI RICERCA NATIVA E LISTA A TUTTA ALTEZZA -->
                <div id="linkedStep1" style="${isEditing ? 'display:none;' : 'display:flex; flex-direction:column; flex:1; min-height:0;'}">
                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-secondary); text-transform:uppercase; letter-spacing:0.5px; margin-bottom:8px; display:block; flex-shrink:0;">
                        ${I18n.t('adv_pivot_menu.step1_title')}
                    </label>

                    <!-- Input nascosto per preservare l'ID DOM per test e retrocompatibilità -->
                    <input type="hidden" id="pivotSourceSelect" value="">

                    <!-- Barra di ricerca in layout flexbox: icona fissa a sinistra immune da shift verticali -->
                    <div style="display:flex; align-items:center; gap:8px; background:var(--bg-color); border:1px solid var(--border-color); border-radius:6px; padding:6px 10px; margin-bottom:12px; box-sizing:border-box; flex-shrink:0;">
                        <span style="opacity:0.6; display:inline-flex; align-items:center; color:var(--text-secondary); flex-shrink:0;">${Icons.search}</span>
                        <input type="text" id="pivotSourceSearch" 
                               placeholder="${searchPlaceholder}" 
                               autocomplete="off" 
                               style="border:none; background:transparent; color:var(--text-primary); font-size:0.85rem; width:100%; outline:none; padding:0; margin:0;"
                               oninput="AdvancedPivotMenus.renderSourceDatabaseCards(this.value)">
                    </div>

                    <!-- Contenitore lista a espansione fluida 100% altezza -->
                    <div id="pivotSourceCardsContainer" class="adv-scroll-container" style="flex:1; min-height:0; overflow-y:auto; padding-right:2px;">
                        <!-- Popolato dinamicamente da renderSourceDatabaseCards -->
                    </div>
                </div>

                <!-- STEP 2: SCELTA DEL LAYOUT DELLA VISTA COLLEGATA O ANALITICA -->
                <div id="linkedStep2" style="display:none; flex-direction:column;">
                    <div id="selectedSourceHeaderBadge" style="background: rgba(37,99,235,0.06); border: 1px solid rgba(37,99,235,0.25); border-radius: 6px; padding: 10px 14px; margin-bottom: 15px; display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-shrink:0;">
                        <!-- Popolato dinamicamente con il database scelto e il tasto 'Cambia' -->
                    </div>

                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-secondary); margin-bottom:10px; display:block;">${I18n.t('adv_pivot_menu.step2_title')}</label>
                    <div style="display:grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap:10px; margin-bottom: 20px;" id="linkedViewButtonsArea"></div>
                    <div class="separator-h" style="margin:20px 0;"></div>
                    
                    <!-- SEZIONE ANALITICA SEPARATA IN DUE PULSANTI DISTINTI: TABELLA PIVOT VS GRAFICO VISIVO -->
                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-secondary); text-transform:uppercase; letter-spacing:0.5px; margin-bottom:10px; display:block;">
                        ${I18n.t('adv_pivot_menu.analytics_view_title')}
                    </label>
                    
                    <div style="display:grid; grid-template-columns: 1fr 1fr; gap:10px; margin-bottom: 10px;">
                        <!-- 1. Pulsante Tabella Pivot -->
                        <button type="button" class="btn" style="justify-content:center; padding:14px 10px; border-radius:8px; border:1px dashed var(--tx-c4); background:rgba(255, 134, 0, 0.05); cursor:pointer;" onclick="AdvancedPivotMenus.showPivotConfig('table')">
                            <span style="display:flex; flex-direction:column; align-items:center; gap:6px; color:var(--tx-c4);">
                                <span style="font-size:1.4rem; display:inline-flex;">${Icons.tablePivot}</span>
                                <span style="font-weight:bold; font-size:0.85rem;">Tabella Pivot</span>
                                <span style="font-size:0.7rem; color:var(--text-secondary); opacity:0.8; font-weight:normal; text-align:center;">Dati aggregati a griglia</span>
                            </span>
                        </button>
                        <!-- 2. Pulsante Grafico Visivo -->
                        <button type="button" class="btn" style="justify-content:center; padding:14px 10px; border-radius:8px; border:1px dashed var(--tx-c4); background:rgba(255, 134, 0, 0.05); cursor:pointer;" onclick="AdvancedPivotMenus.showPivotConfig('chart')">
                            <span style="display:flex; flex-direction:column; align-items:center; gap:6px; color:var(--tx-c4);">
                                <span style="font-size:1.4rem; display:inline-flex;">${Icons.data || Icons.tablePivot}</span>
                                <span style="font-weight:bold; font-size:0.85rem;">Grafico Visivo</span>
                                <span style="font-size:0.7rem; color:var(--text-secondary); opacity:0.8; font-weight:normal; text-align:center;">Barre, torta, linee</span>
                            </span>
                        </button>
                    </div>
                </div>

                <div id="pivotStep2" style="${(isEditing && !chartOnlyMode) ? 'display:block;' : 'display:none;'}">
                    ${isEditing ? `
                    <div style="background: rgba(0,0,0,0.02); padding: 8px 12px; border-radius: 4px; border: 1px solid var(--border-color); margin-bottom: 15px; font-size:0.8rem;">
                        <span style="color:var(--text-secondary);">${I18n.t('adv_pivot_menu.connected_source')}</span> <b><span style="display:inline-flex; align-items:center; vertical-align:middle; gap:5px;">${Icons.tableDatabase} ${sourceDbTitle}</span></b>
                    </div>
                    ` : ''}

                    <div style="background: rgba(37, 99, 235, 0.05); padding: 15px; border-radius:6px; margin-bottom:15px; border: 1px solid rgba(37, 99, 235, 0.2);">
                        <label style="font-size:0.8rem; font-weight:bold; color:var(--accent-color); display:flex; align-items:center; gap:5px;"><span style="display:inline-flex;">${Icons.folder}</span> ${I18n.t('adv_pivot_menu.group_by_axis')}</label>
                        <div style="display:flex; gap:5px; margin-top:5px; margin-bottom:10px;">
                            <select id="pivotGroupSelect" class="modern-input" style="flex:1; margin:0;"></select>
                            <button class="btn" onclick="AdvancedPivotMenus.addGroup()">${I18n.t('adv_pivot_menu.btn_add')}</button>
                        </div>
                        <div id="pivotGroupList" style="display:flex; flex-direction:column; gap:5px;"></div>
                    </div>

                    <div style="background: rgba(0,0,0,0.02); padding: 15px; border-radius:6px; margin-bottom:20px; border: 1px solid var(--border-color);">
                        <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary); display:flex; align-items:center; gap:5px;"><span style="display:inline-flex;">${Icons.formula}</span> ${I18n.t('adv_pivot_menu.metrics_axis')}</label>
                        <div style="display:flex; gap:5px; margin-top:5px; margin-bottom:10px; align-items:center;">
                            <span style="font-size:0.8rem; color:var(--text-secondary);">${I18n.t('adv_pivot_menu.process_label')}</span>
                            <select id="pivotAggCol" class="modern-input" style="flex:2; margin:0;" onchange="AdvancedPivotMenus.updateAggTypeOptions()"></select>
                            <span style="font-size:0.8rem; color:var(--text-secondary);">${I18n.t('adv_pivot_menu.with_label')}</span>
                            <select id="pivotAggType" class="modern-input" style="flex:1; margin:0;"></select>
                            <button class="btn" onclick="AdvancedPivotMenus.addAgg()">${I18n.t('adv_pivot_menu.btn_add')}</button>
                        </div>
                        <div id="pivotAggList" style="display:flex; flex-direction:column; gap:5px;"></div>
                    </div>
                </div> 

                <div style="background: rgba(0,0,0,0.02); padding: 15px; border-radius:6px; margin-bottom:20px; border: 1px solid var(--border-color); ${!isEditing && !chartOnlyMode ? 'display:none;' : ''}" id="pivotVisualSettings">
                    
                    ${summaryHTML}
                    
                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary); display:block; margin-bottom:10px;">${I18n.t('adv_pivot_menu.result_view_title')}</label>
                    
                    <select id="pivotDisplayType" class="modern-input" style="width:100%; margin-bottom:10px; font-weight:bold; ${chartOnlyMode ? 'display:none;' : ''}" onchange="AdvancedPivotMenus.toggleChartOptions(this.value)">
                        <option value="table" ${!isChart && !chartOnlyMode ? 'selected' : ''}>${I18n.t('adv_pivot_menu.view_as_pivot')}</option>
                        <option value="chart" ${isChart || chartOnlyMode ? 'selected' : ''}>${I18n.t('adv_pivot_menu.view_as_chart')}</option>
                    </select>

                    <div id="pivotChartOptions" style="${isChart || chartOnlyMode ? 'display:block;' : 'display:none;'} margin-top:10px; border-top:1px dashed var(--border-color); padding-top:10px;">
                        
                        <label style="font-size:0.75rem; color:var(--text-secondary); display:block; margin-bottom:10px;">${I18n.t('adv_pivot_menu.chart_style_label')}</label>
                        
                        <div style="display: grid; grid-template-columns: repeat(5, 1fr); gap: 10px; margin-bottom: 20px;">
                            <input type="hidden" id="pivotChartStyle" value="${chartType}">
                            <div class="chart-type-card" data-type="bar" onclick="AdvancedPivotMenus.selectChartType('bar')" style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; align-items: center; cursor: pointer; transition: all 0.2s; background: var(--bg-color);">
                                <span class="chart-type-icon" style="color:var(--text-secondary); margin-bottom:5px;">${svgBar}</span><span style="font-size:0.7rem; font-weight:bold; text-align:center;">${I18n.t('adv_pivot_menu.chart_bar')}</span>
                            </div>
                            <div class="chart-type-card" data-type="horizontalBar" onclick="AdvancedPivotMenus.selectChartType('horizontalBar')" style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; align-items: center; cursor: pointer; transition: all 0.2s; background: var(--bg-color);">
                                <span class="chart-type-icon" style="color:var(--text-secondary); margin-bottom:5px;">${svgHBar}</span><span style="font-size:0.7rem; font-weight:bold; text-align:center;">${I18n.t('adv_pivot_menu.chart_horizontal_bar')}</span>
                            </div>
                            <div class="chart-type-card" data-type="line" onclick="AdvancedPivotMenus.selectChartType('line')" style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; align-items: center; cursor: pointer; transition: all 0.2s; background: var(--bg-color);">
                                <span class="chart-type-icon" style="color:var(--text-secondary); margin-bottom:5px;">${svgLine}</span><span style="font-size:0.7rem; font-weight:bold; text-align:center;">${I18n.t('adv_pivot_menu.chart_line')}</span>
                            </div>
                            <div class="chart-type-card" data-type="doughnut" onclick="AdvancedPivotMenus.selectChartType('doughnut')" style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; align-items: center; cursor: pointer; transition: all 0.2s; background: var(--bg-color);">
                                <span class="chart-type-icon" style="color:var(--text-secondary); margin-bottom:5px;">${svgDoughnut}</span><span style="font-size:0.7rem; font-weight:bold; text-align:center;">${I18n.t('adv_pivot_menu.chart_doughnut')}</span>
                            </div>
                            <div class="chart-type-card" data-type="pie" onclick="AdvancedPivotMenus.selectChartType('pie')" style="border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; display: flex; flex-direction: column; align-items: center; cursor: pointer; transition: all 0.2s; background: var(--bg-color);">
                                <span class="chart-type-icon" style="color:var(--text-secondary); margin-bottom:5px;">${svgPie}</span><span style="font-size:0.7rem; font-weight:bold; text-align:center;">${I18n.t('adv_pivot_menu.chart_pie')}</span>
                            </div>
                        </div>

                        <!-- OPZIONI SERIE TEMPORALI (Visibili automaticamente se il 1° gruppo è una Data) -->
                        <div id="pivotTimeSeriesOptions" style="display:none; flex-direction:column; gap:10px; background:rgba(37, 99, 235, 0.04); border:1px solid rgba(37, 99, 235, 0.2); border-radius:6px; padding:12px; margin-bottom:16px;">
                            <div style="font-size:0.75rem; font-weight:bold; color:var(--accent-color); text-transform:uppercase; letter-spacing:0.4px; display:flex; align-items:center; gap:6px;">
                                <span>${Icons.time}</span> <span>${I18n.t('adv_pivot_menu.time_axis_section')}</span>
                            </div>

                            <div style="display:flex; align-items:center; gap:8px;">
                                <label style="font-size:0.8rem; color:var(--text-secondary); width:130px;">${I18n.t('adv_pivot_menu.time_granularity_label')}</label>
                                <select id="chartTimeGranularity" class="modern-input" style="padding:4px 8px; font-size:0.8rem; flex:1; margin:0;">
                                    <option value="day" ${timeGranularity === 'day' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.granularity_day')}</option>
                                    <option value="week" ${timeGranularity === 'week' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.granularity_week')}</option>
                                    <option value="month" ${timeGranularity === 'month' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.granularity_month')}</option>
                                </select>
                            </div>

                            <div style="display:flex; align-items:center; gap:8px;">
                                <label style="font-size:0.8rem; color:var(--text-secondary); width:130px;">${I18n.t('adv_pivot_menu.time_window_label')}</label>
                                <select id="chartTimeWindow" class="modern-input" style="padding:4px 8px; font-size:0.8rem; flex:1; margin:0;">
                                    <option value="auto" ${timeWindow === 'auto' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_auto')}</option>
                                    <option value="15d" ${timeWindow === '15d' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_15d')}</option>
                                    <option value="30d" ${timeWindow === '30d' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_30d')}</option>
                                    <option value="90d" ${timeWindow === '90d' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_90d')}</option>
                                    <option value="160d" ${timeWindow === '160d' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_160d')}</option>
                                    <option value="365d" ${timeWindow === '365d' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_365d')}</option>
                                    <option value="year" ${timeWindow === 'year' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.window_year')}</option>
                                </select>
                            </div>

                            <label style="display:flex; align-items:center; gap:8px; font-size:0.8rem; cursor:pointer; margin-top:2px;">
                                <input type="checkbox" id="chartFillTimeGaps" style="transform:scale(1.1);" ${fillTimeGaps ? 'checked' : ''}>
                                <span>${I18n.t('adv_pivot_menu.fill_time_gaps')}</span>
                            </label>
                        </div>

                        <label style="font-size:0.75rem; color:var(--text-secondary); display:block; margin-bottom:10px;">${I18n.t('adv_pivot_menu.color_palettes_label')}</label>
                        ${paletteHTML}

                        <div style="display:flex; flex-direction:column; gap:12px; border-top: 1px solid var(--border-color); padding-top:15px;">
                            <label id="chartStackedRow" style="display:flex; align-items:center; gap:8px; font-size:0.8rem; cursor:pointer;">
                                <input type="checkbox" id="chartStacked" style="transform:scale(1.1);" ${cCfg.stacked ? 'checked' : ''} onchange="AdvancedPivotMenus.updateTimeSeriesUI()">
                                ${I18n.t('adv_pivot_menu.chart_stacked')} <span style="color:var(--text-secondary); font-size:0.7rem;">${I18n.t('adv_pivot_menu.chart_stacked_hint')}</span>
                            </label>

                            <label id="chartStacked100Row" style="display:none; align-items:center; gap:8px; font-size:0.8rem; cursor:pointer; margin-left:20px;">
                                <input type="checkbox" id="chartStacked100" style="transform:scale(1.1);" ${stacked100 ? 'checked' : ''}>
                                <span>${I18n.t('adv_pivot_menu.chart_stacked_100')}</span>
                            </label>

                            <div id="pivotMultiSelectStackHint" style="display:none; font-size:0.72rem; color:var(--tx-c4); background:rgba(255, 134, 0, 0.08); border:1px dashed rgba(255, 134, 0, 0.35); border-radius:4px; padding:6px 8px;">
                                ℹ️ ${I18n.t('adv_pivot_menu.multiselect_stack_hint')}
                            </div>

                            <label id="chartBeginAtZeroRow" style="display:flex; align-items:center; gap:8px; font-size:0.8rem; cursor:pointer;">
                                <input type="checkbox" id="chartBeginAtZero" style="transform:scale(1.1);" ${beginAtZero ? 'checked' : ''}>
                                <span>${I18n.t('adv_pivot_menu.chart_begin_at_zero')}</span>
                            </label>
                            
                            <label style="display:flex; align-items:center; gap:8px; font-size:0.8rem; cursor:pointer;">
                                <input type="checkbox" id="chartShowLabels" style="transform:scale(1.1);" ${cCfg.showLabels !== false ? 'checked' : ''}>
                                ${I18n.t('adv_pivot_menu.chart_show_labels')}
                            </label>
                            
                            <label id="chartCenterTotalRow" style="display:none; align-items:center; gap:8px; font-size:0.8rem; cursor:pointer;">
                                <input type="checkbox" id="chartCenterTotal" style="transform:scale(1.1);" ${cCfg.centerTotal !== false ? 'checked' : ''}>
                                <span>${I18n.t('adv_pivot_menu.chart_center_total')}</span>
                            </label>

                            <div style="display:flex; align-items:center; gap:8px; margin-top: 4px;">
                                <label style="font-size:0.8rem; color:var(--text-secondary); width:120px;">${I18n.t('adv_pivot_menu.sort_order_label')}</label>
                                ${sortOrderCardsHTML}
                            </div>

                            <div style="display:flex; align-items:center; gap:8px;">
                                <label style="font-size:0.8rem; color:var(--text-secondary); width:120px;">${I18n.t('adv_pivot_menu.legend_position')}</label>
                                ${legendPosCardsHTML}
                            </div>

                            <div style="display:flex; align-items:center; gap:8px;">
                                <label style="font-size:0.8rem; color:var(--text-secondary); width:120px;">${I18n.t('adv_pivot_menu.chart_height_label')}</label>
                                ${heightCardsHTML}
                            </div>

                            <div style="display:flex; align-items:center; gap:8px;">
                                <label style="font-size:0.8rem; color:var(--text-secondary); width:120px;">${I18n.t('adv_pivot_menu.top_n_label')}</label>
                                <select id="chartTopN" class="modern-input" style="padding: 4px; font-size: 0.8rem; flex:1; margin:0;">
                                    <option value="all" ${topN === 'all' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.top_n_all')}</option>
                                    <option value="5" ${topN === '5' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.top_n_5')}</option>
                                    <option value="8" ${topN === '8' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.top_n_8')}</option>
                                    <option value="10" ${topN === '10' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.top_n_10')}</option>
                                    <option value="12" ${topN === '12' ? 'selected' : ''}>${I18n.t('adv_pivot_menu.top_n_12')}</option>
                                </select>
                            </div>
                        </div>
                    </div>
                </div>
            </div>
        `;

        const showFinalizeBtn = isEditing || chartOnlyMode;

        const footerHTML = `
            <button class="btn" onclick="AdvancedPivotMenus.cancelWizard()">${I18n.t('common.cancel')}</button>
            <button class="btn" id="btnApplyPivotPreview" style="${showFinalizeBtn ? '' : 'display:none;'}" onclick="AdvancedPivotMenus.applyPreview()">${I18n.t('adv_pivot_menu.apply_preview')}</button>
            <button class="btn btn-primary" id="btnFinalizePivot" style="${showFinalizeBtn ? '' : 'display:none;'}" onclick="AdvancedPivotMenus.finalizePivot()">${isEditing && !chartOnlyMode ? I18n.t('adv_pivot_menu.save_config') : I18n.t('adv_pivot_menu.save_chart')}</button>
        `;

        const titleHTML = `<span style="display:flex; align-items:center; gap:5px;"><span style="display:inline-flex;">${Icons.link}</span> ${chartOnlyMode ? I18n.t('adv_pivot_menu.drawer_customize_chart') : (isEditing ? I18n.t('adv_pivot_menu.drawer_edit_analytics_view') : I18n.t('adv_pivot_menu.drawer_create_linked_view'))}</span>`;
        UI.openDrawer(titleHTML, bodyHTML, footerHTML);

        if (isEditing) {
            setTimeout(() => {
                AdvancedPivotMenus.populateSelectors();
                AdvancedPivotMenus.updateAggTypeOptions();
                AdvancedPivotMenus.renderLists();
                AdvancedPivotMenus.selectChartType(chartType);
                if (!chartOnlyMode) document.getElementById('pivotVisualSettings').style.display = 'block';
            }, 50);
        } else {
            setTimeout(() => {
                AdvancedPivotMenus.renderSourceDatabaseCards('');
                AdvancedPivotMenus.selectChartType('bar');

                const searchInput = document.getElementById('pivotSourceSearch');
                if (searchInput) {
                    searchInput.focus();
                    searchInput.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') {
                            e.preventDefault();
                            const firstCard = document.querySelector('#pivotSourceCardsContainer .source-db-card');
                            if (firstCard) {
                                const dbId = firstCard.getAttribute('data-db-id');
                                if (dbId) AdvancedPivotMenus.selectSourceDatabase(dbId);
                            }
                        }
                    });
                }
            }, 50);
        }
    },

    toggleChartOptions: (val) => {
        const optDiv = document.getElementById('pivotChartOptions');
        if (optDiv) {
            optDiv.style.display = val === 'chart' ? 'block' : 'none';
        }
        const finalizeBtn = document.getElementById('btnFinalizePivot');
        if (finalizeBtn) {
            finalizeBtn.textContent = val === 'chart'
                ? (I18n.t('adv_pivot_menu.save_chart'))
                : (I18n.t('adv_pivot_menu.save_config'));
        }
        if (val === 'chart') {
            AdvancedPivotMenus.updateTimeSeriesUI();
        }
    },

    loadSchemaForStep2: () => {
        const hiddenSelect = document.getElementById('pivotSourceSelect');
        const sourceId = (hiddenSelect && hiddenSelect.value) ? hiddenSelect.value : (AdvancedPivotMenus.pendingConfig ? AdvancedPivotMenus.pendingConfig.sourceId : null);
        if (!sourceId) {
            const step2 = document.getElementById('linkedStep2');
            if (step2) step2.style.display = 'none';
            return;
        }

        if (AdvancedPivotMenus.pendingConfig) {
            AdvancedPivotMenus.pendingConfig.sourceId = sourceId;
        }

        const sourceState = AdvancedTable.getTableState(sourceId);
        if (!sourceState) return;

        // Nascondi Step 1 e mostra Step 2
        const step1 = document.getElementById('linkedStep1');
        if (step1) step1.style.display = 'none';

        const step2 = document.getElementById('linkedStep2');
        if (step2) step2.style.display = 'block';

        // Aggiorna badge origine selezionata con pulsante 'Cambia'
        const badgeContainer = document.getElementById('selectedSourceHeaderBadge');
        if (badgeContainer) {
            const safeTitle = UI.escapeHTML(sourceState.title || I18n.t('editor.database'));
            const parentNote = typeof AdvancedTable.getParentNoteName === 'function' 
                ? AdvancedTable.getParentNoteName(sourceId) 
                : (typeof UI.getParentNoteName === 'function' ? UI.getParentNoteName(sourceId) : 'Workspace');
            const changeBtnLabel = I18n.t('adv_pivot_menu.change_source_btn');

            badgeContainer.innerHTML = `
                <div style="display: flex; align-items: center; gap: 8px; overflow: hidden; min-width: 0;">
                    <span style="color: var(--accent-color); display: inline-flex;">${Icons.tableDatabase}</span>
                    <div style="display: flex; flex-direction: column; overflow: hidden;">
                        <span style="font-weight: 700; font-size: 0.88rem; color: var(--text-primary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                            ${safeTitle}
                        </span>
                        <span style="font-size: 0.72rem; color: var(--text-secondary); white-space: nowrap; overflow: hidden; text-overflow: ellipsis;">
                            ${UI.escapeHTML(parentNote)}
                        </span>
                    </div>
                </div>
                <button type="button" class="btn" style="padding: 4px 8px; font-size: 0.75rem; flex-shrink: 0;" onclick="AdvancedPivotMenus.resetToSourceSelection()">
                    ${changeBtnLabel}
                </button>
            `;
        }

        const hasSelect = sourceState.columns.some(c => c.type === 'select');
        const hasCalendarDate = sourceState.columns.some(c => c.type === 'date' || c.type === 'datetime');
        const hasTimelineDate = sourceState.columns.some(c => (c.type === 'date' || c.type === 'datetime') && c.hasEndDate);
        
        // Rilevamento presenza auto-relazione per abilitare la Gerarchia WBS
        const realSourceId = (typeof AdvancedTable._resolveSourceId === 'function') ? AdvancedTable._resolveSourceId(sourceId) : sourceId;
        const selfRelCol = (sourceState.columns || []).find(c => c.type === 'relation' && (c.targetTableId === sourceId || c.targetTableId === realSourceId));
        const hasTreeRelation = !!selfRelCol;

        let buttonsHTML = `
            <button class="btn" style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--accent-color);" onclick="AdvancedPivotMenus.createLinkedView('table')">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--accent-color);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.tableDatabase}</span> ${I18n.t('table.view_table')}
                </span>
            </button>
        `;

        if (hasTreeRelation) {
            buttonsHTML += `
            <button class="btn" style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--accent-color);" onclick="AdvancedPivotMenus.createLinkedView('tree')">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--accent-color);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.treeNode}</span> ${I18n.t('table.view_tree')}
                </span>
            </button>`;
        } else {
            buttonsHTML += `
            <button class="btn" disabled style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--border-color); opacity:0.5;" title="${I18n.t('adv_pivot_menu.no_self_rel_tooltip')}">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--text-secondary);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.treeNode}</span> ${I18n.t('table.view_tree')}
                </span>
            </button>`;
        }

        if (hasSelect) {
            buttonsHTML += `
            <button class="btn" style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--accent-color);" onclick="AdvancedPivotMenus.createLinkedView('board')">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--accent-color);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.viewBoard}</span> ${I18n.t('table.view_board')}
                </span>
            </button>`;
        } else {
            buttonsHTML += `
            <button class="btn" disabled style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--border-color); opacity:0.5;" title="${I18n.t('adv_pivot_menu.no_select_col_tooltip')}">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--text-secondary);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.viewBoard}</span> ${I18n.t('table.view_board')}
                </span>
            </button>`;
        }

        if (hasCalendarDate) {
            buttonsHTML += `
            <button class="btn" style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--accent-color);" onclick="AdvancedPivotMenus.createLinkedView('calendar')">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--accent-color);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.viewCalendar}</span> ${I18n.t('table.view_calendar')}
                </span>
            </button>`;
        } else {
            buttonsHTML += `
            <button class="btn" disabled style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--border-color); opacity:0.5;" title="${I18n.t('adv_pivot_menu.no_date_col_tooltip')}">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--text-secondary);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.viewCalendar}</span> ${I18n.t('table.view_calendar')}
                </span>
            </button>`;
        }

        if (hasTimelineDate) {
            buttonsHTML += `
            <button class="btn" style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--accent-color);" onclick="AdvancedPivotMenus.createLinkedView('timeline')">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--accent-color);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.viewTimeline}</span> ${I18n.t('table.view_timeline')}
                </span>
            </button>`;
        } else {
            buttonsHTML += `
            <button class="btn" disabled style="justify-content:center; padding:15px; border-radius:8px; border:1px solid var(--border-color); opacity:0.5;" title="${I18n.t('adv_pivot_menu.no_timeline_col_tooltip')}">
                <span style="display:flex; flex-direction:column; align-items:center; gap:5px; color:var(--text-secondary);">
                    <span style="font-size:1.5rem; display:inline-flex;">${Icons.viewTimeline}</span> ${I18n.t('table.view_timeline')}
                </span>
            </button>`;
        }

        document.getElementById('linkedViewButtonsArea').innerHTML = buttonsHTML;
    },

    showPivotConfig: (preferredDisplayType = 'table') => {
        const step2 = document.getElementById('linkedStep2');
        if (step2) step2.style.display = 'none';

        const pStep2 = document.getElementById('pivotStep2');
        if (pStep2) pStep2.style.display = 'block';

        const pVis = document.getElementById('pivotVisualSettings');
        if (pVis) pVis.style.display = 'block';

        // Imposta e sincronizza il selettore di visualizzazione (table o chart)
        const displaySelect = document.getElementById('pivotDisplayType');
        if (displaySelect) {
            displaySelect.value = preferredDisplayType;
            AdvancedPivotMenus.toggleChartOptions(preferredDisplayType);
        }

        // Smart default per i nuovi grafici: pre-imposta Conteggio Record così non serve configurare una metrica ridondante
        if (preferredDisplayType === 'chart' && AdvancedPivotMenus.pendingConfig && AdvancedPivotMenus.pendingConfig.aggregations.length === 0) {
            const sourceState = AdvancedTable.getTableState(AdvancedPivotMenus.pendingConfig.sourceId);
            if (sourceState && Array.isArray(sourceState.columns) && sourceState.columns.length > 0) {
                const firstCol = sourceState.columns[0];
                AdvancedPivotMenus.pendingConfig.aggregations.push({
                    type: 'count',
                    sourceColId: firstCol.id,
                    label: I18n.t('adv_pivot_menu.label_total_count', { name: firstCol.name })
                });
            }
        }

        // Mostra i pulsanti di anteprima e salvataggio per la configurazione analitica
        const applyBtn = document.getElementById('btnApplyPivotPreview');
        if (applyBtn) applyBtn.style.display = '';

        const finalizeBtn = document.getElementById('btnFinalizePivot');
        if (finalizeBtn) {
            finalizeBtn.style.display = '';
            finalizeBtn.textContent = preferredDisplayType === 'chart'
                ? (I18n.t('adv_pivot_menu.save_chart'))
                : (I18n.t('adv_pivot_menu.save_config'));
        }

        AdvancedPivotMenus.populateSelectors();
        AdvancedPivotMenus.updateAggTypeOptions();
        AdvancedPivotMenus.renderLists();
    },

    createLinkedView: (type) => {
        const sourceId = AdvancedPivotMenus.pendingConfig.sourceId;
        if (!sourceId) return;

        const sourceState = AdvancedTable.getTableState(sourceId);
        if (!sourceState) return;

        const tableId = 'adv_link_' + Store.generateId();
        
        let linkedState = {
            title: I18n.t('adv_pivot_menu.linked_view_title', { sourceTitle: sourceState.title }),
            isLinkedView: true,
            sourceTableId: sourceId,
            viewType: type,
            freeWidth: false,
            striped: true,
            textClamp: 1,
            filters: {},
            sorts: [],
            viewConfig: {},
            hideFooterControls: true 
        };

        if (type === 'board') {
            const selectCol = sourceState.columns.find(c => c.type === 'select');
            if (selectCol) linkedState.boardGroupBy = selectCol.id;
        } else if (type === 'calendar') {
            const dateCol = sourceState.columns.find(c => c.type === 'date' || c.type === 'datetime');
            if (dateCol) {
                linkedState.calendarDateCol = dateCol.id;
            }
        } else if (type === 'timeline') {
            const timelineDateCol = sourceState.columns.find(c => (c.type === 'date' || c.type === 'datetime') && c.hasEndDate);
            if (timelineDateCol) {
                linkedState.timelineDateCol = timelineDateCol.id;
            }
        } else if (type === 'tree') {
            const realSourceId = (typeof AdvancedTable._resolveSourceId === 'function') ? AdvancedTable._resolveSourceId(sourceId) : sourceId;
            const selfRelCol = (sourceState.columns || []).find(c => c.type === 'relation' && (c.targetTableId === sourceId || c.targetTableId === realSourceId));
            if (selfRelCol) {
                linkedState.treeRelationColId = selfRelCol.id;
                linkedState.treeRelationDirection = selfRelCol.treeDirection || (selfRelCol.singleRecord ? 'parent' : 'children');

                const allParentIds = new Set();
                (sourceState.rows || []).forEach(r => {
                    let targets = r.cells[selfRelCol.id];
                    if (!targets) return;
                    if (!Array.isArray(targets)) targets = [targets];
                    if (linkedState.treeRelationDirection === 'children') {
                        if (targets.length > 0) allParentIds.add(r.id);
                    } else {
                        targets.forEach(pId => { if (pId) allParentIds.add(pId); });
                    }
                });
                linkedState.treeCollapsedNodes = Array.from(allParentIds);
            }
        }

        let wrapper;
        if (typeof WidgetManager !== 'undefined') {
            wrapper = WidgetManager.createShell('database', tableId);
        } else {
            wrapper = document.createElement('div');
            wrapper.className = 'adv-table-wrapper';
            wrapper.id = tableId;
            wrapper.contentEditable = "false";
        }

        AdvancedTable.setState(tableId, linkedState);

        Editor.restoreSelection();
        const sel = window.getSelection();
        if (sel.rangeCount) {
            let range = sel.getRangeAt(0);
            range.insertNode(wrapper);
            const p = document.createElement('p'); p.innerHTML = '<br>';
            wrapper.parentNode.insertBefore(p, wrapper.nextSibling);
        }

        UI.closeDrawer();
        AdvancedTable.renderTable(tableId);
        Store.triggerAutoSave();
        AdvancedPivotMenus._focusWidgetTitle(tableId);
    },

    populateSelectors: () => {
        const sourceState = AdvancedTable.getTableState(AdvancedPivotMenus.pendingConfig.sourceId);
        if (!sourceState || !sourceState.columns) {
            document.getElementById('pivotGroupSelect').innerHTML = `<option value="">-- ${I18n.t('common.empty')} --</option>`;
            document.getElementById('pivotAggCol').innerHTML = `<option value="">-- ${I18n.t('common.empty')} --</option>`;
            return;
        }

        let opts = '';
        sourceState.columns.forEach(c => {
            opts += `<option value="${c.id}" data-type="${c.type}">${c.name}</option>`;
        });
        document.getElementById('pivotGroupSelect').innerHTML = opts;
        document.getElementById('pivotAggCol').innerHTML = opts;
    },

    updateAggTypeOptions: () => {
        const colSelect = document.getElementById('pivotAggCol');
        if (!colSelect || colSelect.selectedIndex === -1) return;

        const colType = colSelect.options[colSelect.selectedIndex].getAttribute('data-type');
        const typeSelect = document.getElementById('pivotAggType');

        let html = `<option value="count">${I18n.t('adv_pivot_menu.agg_count')}</option>`;

        if (colType === 'number' || colType === 'formula' || colType === 'rollup') {
            html += `
                <option value="sum">${I18n.t('adv_pivot_menu.agg_sum')}</option>
                <option value="avg">${I18n.t('adv_pivot_menu.agg_avg')}</option>
            `;
        }

        html += `
            <option value="max">${I18n.t('adv_pivot_menu.agg_max')}</option>
            <option value="min">${I18n.t('adv_pivot_menu.agg_min')}</option>
            <option value="list">${I18n.t('adv_pivot_menu.agg_list')}</option>
        `;

        typeSelect.innerHTML = html;
    },

    addGroup: () => {
        const colId = document.getElementById('pivotGroupSelect').value;
        if (!colId) return;
        if (AdvancedPivotMenus.pendingConfig.groupBy.includes(colId)) {
            alert(I18n.t('adv_pivot_menu.alert_col_already_grouped')); return;
        }
        AdvancedPivotMenus.pendingConfig.groupBy.push(colId);

        // Quando in modalità Grafico viene aggiunta una seconda dimensione (es. Tipologia su Data),
        // attiva automaticamente lo Stacking se si sta usando un grafico a barre
        const displayType = document.getElementById('pivotDisplayType')?.value;
        const chartStyle = document.getElementById('pivotChartStyle')?.value;
        if (displayType === 'chart' && AdvancedPivotMenus.pendingConfig.groupBy.length === 2 && (chartStyle === 'bar' || chartStyle === 'horizontalBar')) {
            const stackCheck = document.getElementById('chartStacked');
            if (stackCheck) stackCheck.checked = true;
        }

        AdvancedPivotMenus.renderLists();
    },

    addAgg: () => {
        const type = document.getElementById('pivotAggType').value;
        const colId = document.getElementById('pivotAggCol').value;
        if (!colId) return;

        const sourceState = AdvancedTable.getTableState(AdvancedPivotMenus.pendingConfig.sourceId);
        const colDef = sourceState.columns.find(c => c.id === colId);

        let label = '';
        if (type === 'count') label = I18n.t('adv_pivot_menu.label_total_count', { name: colDef.name });
        else if (type === 'sum') label = I18n.t('adv_pivot_menu.label_sum', { name: colDef.name });
        else if (type === 'avg') label = I18n.t('adv_pivot_menu.label_avg', { name: colDef.name });
        else if (type === 'max') label = I18n.t('adv_pivot_menu.label_max', { name: colDef.name });
        else if (type === 'min') label = I18n.t('adv_pivot_menu.label_min', { name: colDef.name });
        else if (type === 'list') label = I18n.t('adv_pivot_menu.label_list', { name: colDef.name });

        AdvancedPivotMenus.pendingConfig.aggregations.push({
            type: type,
            sourceColId: colId,
            label: label
        });
        AdvancedPivotMenus.renderLists();
    },

    removeItem: (listName, index) => {
        AdvancedPivotMenus.pendingConfig[listName].splice(index, 1);
        AdvancedPivotMenus.renderLists();
    },

    onDragStart: (e, listName, index) => {
        AdvancedPivotMenus.draggedIndex = index;
        AdvancedPivotMenus.draggedType = listName;
        e.dataTransfer.effectAllowed = 'move';
        e.target.closest('.drag-item').style.opacity = '0.4';
    },

    onDragOver: (e, listName) => {
        e.preventDefault();
        if (AdvancedPivotMenus.draggedType !== listName) return;
        const target = e.target.closest('.drag-item');
        if (target) target.style.borderTop = '2px solid var(--accent-color)';
    },

    onDragLeave: (e) => {
        const target = e.target.closest('.drag-item');
        if (target) target.style.borderTop = '1px solid var(--border-color)';
    },

    onDrop: (e, listName, targetIndex) => {
        e.preventDefault();
        const srcIndex = AdvancedPivotMenus.draggedIndex;
        AdvancedPivotMenus.draggedIndex = null;

        if (AdvancedPivotMenus.draggedType !== listName || srcIndex === null || srcIndex === targetIndex) {
            AdvancedPivotMenus.renderLists();
            return;
        }

        const arr = AdvancedPivotMenus.pendingConfig[listName];
        const [item] = arr.splice(srcIndex, 1);

        let newTarget = targetIndex;
        if (srcIndex < targetIndex) newTarget--;

        arr.splice(newTarget, 0, item);
        AdvancedPivotMenus.renderLists();
    },

    renderLists: () => {
        const gList = document.getElementById('pivotGroupList');
        const aList = document.getElementById('pivotAggList');
        const config = AdvancedPivotMenus.pendingConfig;
        const sourceState = AdvancedTable.getTableState(config.sourceId);

        if (config.groupBy.length === 0) {
            if(gList) gList.innerHTML = `<div style="text-align:center; color:var(--danger-color); font-size:0.8rem; padding:10px;">${I18n.t('adv_pivot_menu.no_groups_warning')}</div>`;
        } else {
            let gHtml = '';
            config.groupBy.forEach((colId, idx) => {
                const name = sourceState?.columns.find(c => c.id === colId)?.name || I18n.t('adv_actions.unknown');
                gHtml += `
                    <div class="drag-item" draggable="true" ondragstart="AdvancedPivotMenus.onDragStart(event, 'groupBy', ${idx})" ondragover="AdvancedPivotMenus.onDragOver(event, 'groupBy')" ondragleave="AdvancedPivotMenus.onDragLeave(event)" ondrop="AdvancedPivotMenus.onDrop(event, 'groupBy', ${idx})" style="display:flex; justify-content:space-between; align-items:center; background:var(--bg-color); padding:8px 12px; border:1px solid var(--border-color); border-radius:4px; font-size:0.8rem;">
                        <span style="display:flex; align-items:center;">
                            <span class="widget-drag-handle" style="cursor:grab; opacity:0.3; margin-right:5px; padding:0 4px;" title="Trascina per riordinare">${Icons.dragHandle}</span>
                            <span style="opacity:0.5; font-family:monospace; margin-right:5px; width:15px;">${idx + 1}.</span> 
                            <b>${name}</b>
                        </span>
                        <button class="adv-icon-btn danger" style="padding: 2px 4px; margin: 0;" onclick="AdvancedPivotMenus.removeItem('groupBy', ${idx})">${Icons.close}</button>
                    </div>`;
            });
            gHtml += `<div class="drag-item" ondragover="AdvancedPivotMenus.onDragOver(event)" ondragleave="AdvancedPivotMenus.onDragLeave(event)" ondrop="AdvancedPivotMenus.onDrop(event, 'groupBy', ${config.groupBy.length})" style="height:10px;"></div>`;
            if(gList) gList.innerHTML = gHtml;
        }

        if (config.aggregations.length === 0) {
            if(aList) aList.innerHTML = `<span style="color:var(--text-secondary); font-size:0.8rem; text-align:center;">${I18n.t('adv_pivot_menu.no_metrics_warning')}</span>`;
        } else {
            let aHtml = '';
            config.aggregations.forEach((agg, idx) => {
                aHtml += `
                    <div class="drag-item" draggable="true" ondragstart="AdvancedPivotMenus.onDragStart(event, 'aggregations', ${idx})" ondragover="AdvancedPivotMenus.onDragOver(event, 'aggregations')" ondragleave="AdvancedPivotMenus.onDragLeave(event)" ondrop="AdvancedPivotMenus.onDrop(event, 'aggregations', ${idx})" style="display:flex; justify-content:space-between; align-items:center; background:var(--bg-color); padding:8px 12px; border:1px solid var(--border-color); border-radius:4px; font-size:0.8rem;">
                        <span style="display:flex; align-items:center;">
                            <span class="widget-drag-handle" style="cursor:grab; opacity:0.3; margin-right:5px; padding:0 4px;" title="Trascina per riordinare">${Icons.dragHandle}</span>
                            <span style="opacity:0.5; font-family:monospace; margin-right:5px; width:15px;">${idx + 1}.</span> 
                            <b>${agg.label}</b>
                        </span>
                        <button class="adv-icon-btn danger" style="padding: 2px 4px; margin: 0;" onclick="AdvancedPivotMenus.removeItem('aggregations', ${idx})">${Icons.close}</button>
                    </div>`;
            });
            aHtml += `<div class="drag-item" ondragover="AdvancedPivotMenus.onDragOver(event)" ondragleave="AdvancedPivotMenus.onDragLeave(event)" ondrop="AdvancedPivotMenus.onDrop(event, 'aggregations', ${config.aggregations.length})" style="height:10px;"></div>`;
            if(aList) aList.innerHTML = aHtml;
        }

        AdvancedPivotMenus.updateTimeSeriesUI();
    },

    applyPreview: () => {
        const config = AdvancedPivotMenus.pendingConfig;
        if (!config) return;
        if (config.groupBy.length === 0) { alert(I18n.t('adv_pivot_menu.alert_require_group')); return; }
        if (config.aggregations.length === 0) { alert(I18n.t('adv_pivot_menu.alert_require_metric')); return; }

        AdvancedPivotMenus._syncChartConfigFromDOM();

        const prevKeys = new Set(Object.keys(AppState.databases || {}));
        AdvancedPivot.createOrUpdate(config.tableId, config.sourceId, config.groupBy, config.aggregations, null, config.chartConfig);

        if (!config.tableId) {
            const createdId = Object.keys(AppState.databases || {}).find(k => !prevKeys.has(k));
            if (createdId) {
                config.tableId = createdId;
                if (AdvancedPivotMenus._initialSnapshot) {
                    AdvancedPivotMenus._initialSnapshot.createdTableId = createdId;
                }
            }
        }

        if (AdvancedPivotMenus._initialSnapshot) {
            AdvancedPivotMenus._initialSnapshot.previewApplied = true;
        }

        if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
            const msg = I18n.t('adv_pivot_menu.preview_applied_toast') !== 'adv_pivot_menu.preview_applied_toast'
                ? I18n.t('adv_pivot_menu.preview_applied_toast')
                : 'Anteprima aggiornata.';
            UI.showToast(msg, 'info');
        }
    },

    cancelWizard: () => {
        const snap = AdvancedPivotMenus._initialSnapshot;
        if (snap && snap.previewApplied) {
            if (snap.isNew && snap.createdTableId) {
                if (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable.deleteTable === 'function') {
                    AdvancedTable.deleteTable(snap.createdTableId, true);
                }
            } else if (!snap.isNew && snap.tableId && snap.state) {
                AdvancedTable.setState(snap.tableId, JSON.parse(JSON.stringify(snap.state)));
                AdvancedPivot.render(snap.tableId);
                if (typeof Store !== 'undefined') Store.triggerAutoSave();
            }
        }
        AdvancedPivotMenus._initialSnapshot = null;
        UI.closeDrawer();
    },

    finalizePivot: () => {
        const config = AdvancedPivotMenus.pendingConfig;
        if (config.groupBy.length === 0) { alert(I18n.t('adv_pivot_menu.alert_require_group')); return; }
        if (config.aggregations.length === 0) { alert(I18n.t('adv_pivot_menu.alert_require_metric')); return; }

        AdvancedPivotMenus._syncChartConfigFromDOM();

        AdvancedPivot.createOrUpdate(config.tableId, config.sourceId, config.groupBy, config.aggregations, null, config.chartConfig);
        AdvancedPivotMenus._initialSnapshot = null;
        UI.closeDrawer();
    }
};