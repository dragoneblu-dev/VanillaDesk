/**
 * AdvancedTableCSV.js
 * Modulo per l'importazione e l'esportazione dei dati da/verso CSV e Schema JSON.
 * - Export in doppia modalità:
 *   1. Solo CSV (con scelta separatore e checkbox per includere/escludere colonne nascoste).
 *   2. CSV + Schema JSON (esporta sempre tutte le colonne dello schema originale + metadati completi).
 * - Importazione a 2 Step nel Drawer (compatibile con tutti i browser via <input type="file">):
 *   - Step 1: Modalità (Sostituisci vs Aggiungi), file CSV, file Schema JSON opzionale, separatore e intestazioni.
 *   - Step 2: Anteprima valori e Mapping Colonne (destinazione, rinomina, tipologia, DB target relazioni).
 * - Matching per nome sui record delle tabelle collegate (relation) e sui titoli nota (note_link).
 * - FIX A15/A16/A17: Parsing numeri europei/US (_parseImportedNumber), serializzazione sicura valori multipli
 *   con virgola (' | '), matching Schema JSON per nome colonna, ripristino configurazione rollup, conferma esplicita
 *   prima di cestinare record_note in modalità Sostituisci e report finale per relazioni/note_link ambigui o irrisolti.
 * - FIX A14 SPAZI IMPORT DB: Preservati spazi iniziali/finali significativi nei campi text durante _executeImport.
 */

Object.assign(AdvancedTable, {

    _pendingCsvImport: null,

    _parseImportedNumber: (rawStr) => {
        let s = String(rawStr || '').replace(/[€$%\s\u00A0]/g, '').trim();
        if (!s) return NaN;
        const lastComma = s.lastIndexOf(',');
        const lastDot = s.lastIndexOf('.');
        if (lastComma !== -1 && lastDot !== -1) {
            if (lastComma > lastDot) {
                s = s.replace(/\./g, '').replace(',', '.');
            } else {
                s = s.replace(/,/g, '');
            }
        } else if (lastComma !== -1) {
            if ((s.match(/,/g) || []).length > 1) s = s.replace(/,/g, '');
            else s = s.replace(',', '.');
        } else if (lastDot !== -1 && (s.match(/\./g) || []).length > 1) {
            s = s.replace(/\./g, '');
        }
        if (!/^-?\d+(?:\.\d+)?$/.test(s)) return NaN;
        return parseFloat(s);
    },

    _joinCsvMultiValues: (values) => {
        const clean = (values || []).map(v => String(v ?? '')).filter(v => v !== '');
        if (clean.length === 0) return '';
        const sep = clean.some(v => v.includes(',')) ? ' | ' : ', ';
        return clean.join(sep);
    },

    _triggerFileDownload: (contentStr, mimeType, filename) => {
        const blob = new Blob([contentStr], { type: mimeType });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.style.display = "none";
        link.setAttribute("href", url);
        link.setAttribute("download", filename);
        document.body.appendChild(link);
        link.click();
        setTimeout(() => {
            if (link.parentNode) document.body.removeChild(link);
            window.URL.revokeObjectURL(url);
        }, 400);
    },

    _getHiddenColIdsForView: (state) => {
        if (!state || !state.viewConfig) return [];
        let viewId = 'table';
        if (state.viewType === 'board') viewId = 'board_' + state.boardGroupBy;
        else if (state.viewType === 'calendar') viewId = 'calendar_' + state.calendarDateCol;
        else if (state.viewType === 'timeline') viewId = 'timeline_' + state.timelineDateCol;
        return (state.viewConfig[viewId] && Array.isArray(state.viewConfig[viewId].hiddenCols))
            ? state.viewConfig[viewId].hiddenCols
            : [];
    },

    _buildCSVContent: (tableId, state, colsToExport, separator = ';') => {
        let csvContent = "";

        if (state.isPivot && typeof AdvancedPivot !== 'undefined') {
            const data = AdvancedPivot.buildPivotData(tableId);
            if (!data || !data.pivotRows) return "";

            const headers = state.columns.map(c => TableManager.CSV.escapeCSV(c.name, separator));
            csvContent += headers.join(separator) + "\n";

            data.pivotRows.forEach((row) => {
                const rowData = state.columns.map((col, cIdx) => {
                    let val = row.virtualCells[col.id] || '';
                    const isGroup = col.id.startsWith('grp_');
                    if (isGroup && row.rawGroupKeys[cIdx] !== '(Vuoto)' && row.rawGroupKeys[cIdx] !== I18n.t('adv_pivot.empty_group_label')) {
                        const srcColDef = data.sourceState.columns.find(c => c.id === col.sourceColId);
                        if (srcColDef && srcColDef.type === 'relation') {
                            const rawArray = Array.isArray(row.rawGroupKeys[cIdx]) ? row.rawGroupKeys[cIdx] : [row.rawGroupKeys[cIdx]];
                            val = AdvancedTable._joinCsvMultiValues(rawArray);
                        }
                    }
                    if (Array.isArray(val)) val = AdvancedTable._joinCsvMultiValues(val);
                    return TableManager.CSV.escapeCSV(String(val), separator);
                });
                csvContent += rowData.join(separator) + "\n";
            });
            return csvContent;
        }

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const realState = AdvancedTable.getState(realTableId) || state;
        const headers = colsToExport.map(c => TableManager.CSV.escapeCSV(c.name, separator));
        csvContent += headers.join(separator) + "\n";

        const renderCache = {};
        const orphanLabel = I18n.t('adv_record.orphan_badge');

        (realState.rows || []).forEach(row => {
            const vRow = AdvancedTable.buildVirtualRow(realTableId, row, realState, renderCache);

            const rowData = colsToExport.map(col => {
                let val = vRow.virtualCells[col.id];

                if (col.type === 'created_time') {
                    val = AdvancedTable.formatTime(row.createdAt);
                } else if (col.type === 'last_edited_time') {
                    val = AdvancedTable.formatTime(row.updatedAt);
                } else if (col.type === 'checkbox') {
                    val = val === true ? 'Sì' : 'No';
                } else if (col.type === 'date' || col.type === 'datetime') {
                    if (val && typeof val === 'object') {
                        val = (col.hasEndDate || val.end) ? `${val.start || ''} -> ${val.end || ''}` : (val.start || '');
                    }
                } else if (col.type === 'relation' || col.type === 'relation_backlink') {
                    const details = AdvancedTable.resolveRelationDetails(col, val, renderCache);
                    val = AdvancedTable._joinCsvMultiValues(details.map(d => d.name).filter(name => name && name !== orphanLabel));
                } else if (col.type === 'note_link' || col.type === 'record_note') {
                    val = AdvancedTable.getFormatDisplayValue(col, val, renderCache);
                } else if (col.type === 'button') {
                    val = '';
                } else if (Array.isArray(val)) {
                    val = AdvancedTable._joinCsvMultiValues(val);
                }

                return TableManager.CSV.escapeCSV(String(val !== undefined && val !== null ? val : ''), separator);
            });

            csvContent += rowData.join(separator) + "\n";
        });

        return csvContent;
    },

    _buildSchemaObject: (realTableId, realState, colsToExport, separator = ';') => {
        const schemaCols = colsToExport.map(col => {
            const colSchema = {
                id: col.id,
                name: col.name,
                type: col.type,
                width: col.width || 150
            };

            if (col.comment) colSchema.comment = col.comment;
            if (col.decimals !== undefined) colSchema.decimals = col.decimals;
            if (col.numberUnit) colSchema.numberUnit = col.numberUnit;
            if (col.hasEndDate) colSchema.hasEndDate = true;
            if (col.prefix !== undefined) colSchema.prefix = col.prefix;
            if (col.digits !== undefined) colSchema.digits = col.digits;
            if (col.formula !== undefined) colSchema.formula = col.formula;
            if (col.singleRecord) colSchema.singleRecord = true;
            if (col.treeDirection) colSchema.treeDirection = col.treeDirection;

            if (col.type === 'relation' && col.targetTableId) {
                colSchema.targetTableId = col.targetTableId;
                const tState = AdvancedTable.getTableState(col.targetTableId);
                if (tState) {
                    colSchema.targetTableTitle = tState.title || '';
                    const tCol = (tState.columns || []).find(tc => tc.id === col.targetColId);
                    if (tCol) colSchema.targetColName = tCol.name || '';
                }
                if (col.targetColId) colSchema.targetColId = col.targetColId;
                if (col.showBacklink) {
                    colSchema.showBacklink = true;
                    if (col.backlinkColId && tState && Array.isArray(tState.columns)) {
                        const blCol = tState.columns.find(tc => tc.id === col.backlinkColId);
                        if (blCol) {
                            colSchema.backlinkDisplay = blCol.backlinkDisplay || 'list';
                            colSchema.backlinkDistinct = blCol.backlinkDistinct !== false;
                            colSchema.backlinkAggType = blCol.backlinkAggType || 'list';
                            if (blCol.backlinkPropertyId) {
                                colSchema.backlinkPropertyId = blCol.backlinkPropertyId;
                                const srcCol = (realState.columns || []).find(sc => sc.id === blCol.backlinkPropertyId);
                                if (srcCol) colSchema.backlinkPropertyName = srcCol.name || '';
                            }
                        }
                    }
                }
            }

            if (col.type === 'rollup') {
                if (col.relationColId) colSchema.relationColId = col.relationColId;
                if (col.targetColId) colSchema.targetColId = col.targetColId;
                if (col.targetTableId) colSchema.targetTableId = col.targetTableId;
                if (col.rollupDirection) colSchema.rollupDirection = col.rollupDirection;
                if (col.foreignRelColId) colSchema.foreignRelColId = col.foreignRelColId;
            }

            if (col.type === 'select' || col.type === 'multi-select') {
                colSchema.selectOptions = (realState.selectOptions && realState.selectOptions[col.id]) ? [...realState.selectOptions[col.id]] : [];
                colSchema.selectColors = (realState.selectColors && realState.selectColors[col.id]) ? { ...realState.selectColors[col.id] } : {};
            }

            if (col.type === 'button') {
                if (col.buttonLabel !== undefined) colSchema.buttonLabel = col.buttonLabel;
                if (col.buttonColor) colSchema.buttonColor = col.buttonColor;
                if (col.buttonComment) colSchema.buttonComment = col.buttonComment;
                if (col.requireConfirm) colSchema.requireConfirm = true;
                if (Array.isArray(col.actionBlocks)) colSchema.actionBlocks = JSON.parse(JSON.stringify(col.actionBlocks));
            }

            return colSchema;
        });

        return {
            format: 'vanilladesk_db_schema_v1',
            exportedAt: new Date().toISOString(),
            sourceTableId: realTableId,
            title: realState.title || I18n.t('editor.database'),
            separator: separator,
            hasHeaders: true,
            striped: realState.striped !== false,
            freeWidth: realState.freeWidth === true,
            textClamp: realState.textClamp !== undefined ? realState.textClamp : 1,
            columns: schemaCols,
            conditionalColors: Array.isArray(realState.conditionalColors) ? JSON.parse(JSON.stringify(realState.conditionalColors)) : []
        };
    },

    exportCSV: (tableId) => {
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
        const state = AdvancedTable.getState(tableId);
        if (!state) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const realState = AdvancedTable.getState(realTableId) || state;

        let hiddenColsCount = 0;
        if (!state.isPivot) {
            const hiddenList = AdvancedTable._getHiddenColIdsForView(state);
            const visibleCols = realState.columns.filter(c => !c.hidden && !hiddenList.includes(c.id));
            hiddenColsCount = Math.max(0, realState.columns.length - visibleCols.length);
        }

        const hiddenOptionHTML = !state.isPivot ? `
            <label style="display:flex; align-items:center; gap:8px; font-size:0.85rem; cursor:pointer; color:var(--text-primary); margin-top:12px;">
                <input type="checkbox" id="advCsvExportIncludeHidden" style="transform:scale(1.15);">
                <span>${I18n.t('adv_csv.export_include_hidden', { count: hiddenColsCount })}</span>
            </label>
        ` : '';

        const bodyHTML = `
            <div style="background: var(--accent-soft-bg); padding: 15px; border-radius: 6px; border: 1px solid var(--accent-soft-border); margin-bottom: 15px;">
                <p style="font-size:0.85rem; color:var(--text-secondary); margin:0 0 15px 0; line-height:1.5;">
                    ${I18n.t('adv_csv.export_simple_desc')}
                </p>

                <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary); display:block; margin-bottom:5px;">${I18n.t('adv_csv.field_separator_label')}</label>
                <select id="advCsvExportSep" class="modern-input" style="width:100%;">
                    <option value=";">${I18n.t('adv_csv.sep_semicolon')}</option>
                    <option value=",">${I18n.t('adv_csv.sep_comma')}</option>
                    <option value="TAB">${I18n.t('adv_csv.sep_tab')}</option>
                </select>

                ${hiddenOptionHTML}
            </div>
        `;

        const footerHTML = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="AdvancedTable._performSimpleCSVExport('${tableId}')">
                <span style="display:inline-flex; align-items:center; gap:5px;">${typeof Icons !== 'undefined' ? Icons.export : '📤'} ${I18n.t('adv_csv.btn_export_csv')}</span>
            </button>
        `;

        UI.openDrawer(I18n.t('adv_csv.drawer_export_title'), bodyHTML, footerHTML);
    },

    _performSimpleCSVExport: (tableId) => {
        try {
            const state = AdvancedTable.getState(tableId);
            if (!state) return;

            const sepEl = document.getElementById('advCsvExportSep');
            const sepRaw = sepEl ? sepEl.value : ';';
            const separator = sepRaw === 'TAB' ? '\t' : sepRaw;

            const includeHiddenEl = document.getElementById('advCsvExportIncludeHidden');
            const includeHidden = includeHiddenEl ? includeHiddenEl.checked : false;

            const realTableId = AdvancedTable._resolveSourceId(tableId);
            const realState = AdvancedTable.getState(realTableId) || state;

            let colsToExport = realState.columns || [];
            if (!state.isPivot && !includeHidden) {
                const hiddenList = AdvancedTable._getHiddenColIdsForView(state);
                colsToExport = colsToExport.filter(c => !c.hidden && !hiddenList.includes(c.id));
            }

            const csvContent = AdvancedTable._buildCSVContent(tableId, state, colsToExport, separator);
            const baseName = (state.title || I18n.t('editor.database')).replace(/[\\/:*?"<>| ]+/g, '_');

            AdvancedTable._triggerFileDownload("\uFEFF" + csvContent, 'text/csv;charset=utf-8;', `${baseName}_export.csv`);
            UI.closeDrawer();
        } catch (err) {
            console.error(err);
            alert(I18n.t('adv_csv.export_error'));
        }
    },

    exportCSVWithSchema: (tableId) => {
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
        try {
            const state = AdvancedTable.getState(tableId);
            if (!state || state.isPivot) return;

            const realTableId = AdvancedTable._resolveSourceId(tableId);
            const realState = AdvancedTable.getState(realTableId) || state;

            // CSV + Schema esporta SEMPRE tutte le colonne dello schema originale
            const colsToExport = realState.columns || [];
            const separator = ';';

            const csvContent = AdvancedTable._buildCSVContent(realTableId, realState, colsToExport, separator);
            const schemaObj = AdvancedTable._buildSchemaObject(realTableId, realState, colsToExport, separator);
            const schemaContent = JSON.stringify(schemaObj, null, 2);

            const baseName = (realState.title || I18n.t('editor.database')).replace(/[\\/:*?"<>| ]+/g, '_');

            AdvancedTable._triggerFileDownload("\uFEFF" + csvContent, 'text/csv;charset=utf-8;', `${baseName}_export.csv`);
            setTimeout(() => {
                AdvancedTable._triggerFileDownload(schemaContent, 'application/json;charset=utf-8;', `${baseName}_schema.json`);
            }, 350);

            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('adv_csv.export_schema_toast'), "success");
            }
        } catch (err) {
            console.error(err);
            alert(I18n.t('adv_csv.export_error'));
        }
    },

    // =========================================================================
    // IMPORTAZIONE CSV + SCHEMA JSON IN 2 STEP NEL DRAWER
    // =========================================================================

    importCSV: (tableId) => {
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
        if (typeof AdvancedTable.isSystemDatabaseProtected === 'function' && AdvancedTable.isSystemDatabaseProtected(tableId)) return;

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const state = AdvancedTable.getState(realTableId);
        if (!state || state.isPivot) return;

        AdvancedTable._pendingCsvImport = {
            tableId,
            realTableId,
            importMode: 'replace', // 'replace' | 'append'
            csvFileName: '',
            csvText: '',
            schemaFileName: '',
            schemaObj: null,
            separator: ';',
            customSeparator: '',
            hasHeaders: true,
            replaceSchemaWithMapping: false,
            parsedRows: [],
            headers: [],
            colMappings: []
        };

        AdvancedTable._renderImportStep1();
    },

    _renderImportStep1: () => {
        const ctx = AdvancedTable._pendingCsvImport;
        if (!ctx) return;

        const hasCsv = !!ctx.csvText;
        const hasSchema = !!ctx.schemaObj;
        const effectiveSep = hasSchema ? (ctx.schemaObj.separator || ';') : ctx.separator;
        const effectiveHeaders = hasSchema ? (ctx.schemaObj.hasHeaders !== false) : ctx.hasHeaders;

        const csvSelectorHtml = hasCsv
            ? `<div style="padding:8px 10px; border-radius:6px; background:var(--accent-soft-bg); border:1px solid var(--accent-soft-border); display:flex; justify-content:space-between; align-items:center; gap:8px;">
                    <div style="font-size:0.8rem; color:var(--accent-color); font-weight:600; overflow:hidden; text-overflow:ellipsis;">
                        ✓ ${UI.escapeHTML(ctx.csvFileName)}
                    </div>
                    <button type="button" class="adv-icon-btn danger" title="${I18n.t('adv_csv.remove_csv_btn')}" onclick="AdvancedTable._clearImportCsv()">✕</button>
               </div>`
            : `<input type="file" id="advCsvFileInput" accept=".csv,text/csv,text/plain" style="width:100%; font-size:0.82rem;" onchange="AdvancedTable._onCsvFileSelected(this)">`;

        const schemaSelectorHtml = hasSchema
            ? `<div style="padding:8px 10px; border-radius:6px; background:rgba(34, 197, 94, 0.08); border:1px solid rgba(34, 197, 94, 0.3); display:flex; justify-content:space-between; align-items:center; gap:8px;">
                    <div style="font-size:0.78rem; color:var(--text-primary); overflow:hidden; text-overflow:ellipsis;">
                        <b>✓ ${UI.escapeHTML(ctx.schemaFileName)}</b><br>
                        <span style="color:var(--text-secondary); font-size:0.72rem;">${I18n.t('adv_csv.schema_loaded_summary', { count: ctx.schemaObj.columns.length, title: UI.escapeHTML(ctx.schemaObj.title || '') })}</span>
                    </div>
                    <button type="button" class="adv-icon-btn danger" title="${I18n.t('adv_csv.remove_schema_btn')}" onclick="AdvancedTable._clearImportSchema()">✕</button>
               </div>`
            : `<input type="file" id="advSchemaFileInput" accept=".json,application/json" style="width:100%; font-size:0.82rem;" onchange="AdvancedTable._onSchemaFileSelected(this)">
               <div style="margin-top:6px; font-size:0.75rem; color:var(--text-secondary);">${I18n.t('adv_csv.schema_optional_hint')}</div>`;

        const bodyHTML = `
            <div style="display:flex; flex-direction:column; gap:14px;">
                <div style="background: var(--accent-soft-bg); padding: 12px 14px; border-radius: 6px; border: 1px solid var(--accent-soft-border);">
                    <p style="font-size:0.83rem; color:var(--text-secondary); margin:0; line-height:1.45;">
                        ${I18n.t('adv_csv.step1_desc')}
                    </p>
                </div>

                <!-- Modalità: Sostituisci vs Aggiungi -->
                <div style="border:1px solid var(--border-color); border-radius:6px; padding:12px; background:var(--bg-color);">
                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary); display:block; margin-bottom:8px;">${I18n.t('adv_csv.import_mode_label')}</label>
                    <div style="display:flex; flex-direction:column; gap:8px;">
                        <label style="display:flex; align-items:flex-start; gap:8px; cursor:pointer; font-size:0.84rem;">
                            <input type="radio" name="advImportMode" value="replace" ${ctx.importMode === 'replace' ? 'checked' : ''} onchange="AdvancedTable._setImportField('importMode', 'replace')">
                            <span><b>${I18n.t('adv_csv.mode_replace')}</b><br><small style="color:var(--text-secondary);">${I18n.t('adv_csv.mode_replace_desc')}</small></span>
                        </label>
                        <label style="display:flex; align-items:flex-start; gap:8px; cursor:pointer; font-size:0.84rem;">
                            <input type="radio" name="advImportMode" value="append" ${ctx.importMode === 'append' ? 'checked' : ''} onchange="AdvancedTable._setImportField('importMode', 'append')">
                            <span><b>${I18n.t('adv_csv.mode_append')}</b><br><small style="color:var(--text-secondary);">${I18n.t('adv_csv.mode_append_desc')}</small></span>
                        </label>
                    </div>
                </div>

                <!-- File CSV -->
                <div style="border:1px solid var(--border-color); border-radius:6px; padding:12px; background:var(--bg-color);">
                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary); display:block; margin-bottom:8px;">${I18n.t('adv_csv.select_csv_label')}</label>
                    ${csvSelectorHtml}
                </div>

                <!-- File Schema JSON Opzionale -->
                <div style="border:1px solid var(--border-color); border-radius:6px; padding:12px; background:var(--bg-color);">
                    <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary); display:block; margin-bottom:8px;">${I18n.t('adv_csv.select_schema_label')}</label>
                    ${schemaSelectorHtml}
                </div>

                <!-- Opzioni Manuali CSV (disabilitate se presente Schema JSON) -->
                <div style="border:1px solid var(--border-color); border-radius:6px; padding:12px; background:var(--bg-color); ${hasSchema ? 'opacity:0.65;' : ''}">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px;">
                        <label style="font-size:0.8rem; font-weight:bold; color:var(--text-primary);">${I18n.t('adv_csv.field_separator_label')}</label>
                        ${hasSchema ? `<span style="font-size:0.72rem; color:var(--accent-color); font-weight:600;">${I18n.t('adv_csv.managed_by_schema')}</span>` : ''}
                    </div>
                    <select id="advCsvSeparator" class="modern-input" style="width:100%; margin-bottom:8px;" ${hasSchema ? 'disabled' : ''} onchange="AdvancedTable._setImportField('separator', this.value)">
                        <option value=";" ${effectiveSep === ';' ? 'selected' : ''}>${I18n.t('adv_csv.sep_semicolon')}</option>
                        <option value="," ${effectiveSep === ',' ? 'selected' : ''}>${I18n.t('adv_csv.sep_comma')}</option>
                        <option value="TAB" ${(effectiveSep === '\t' || effectiveSep === 'TAB') ? 'selected' : ''}>${I18n.t('adv_csv.sep_tab')}</option>
                        <option value="custom" ${![';', ',', '\t', 'TAB'].includes(effectiveSep) ? 'selected' : ''}>${I18n.t('adv_csv.sep_custom')}</option>
                    </select>

                    <input type="text" id="advCsvCustomSep" class="modern-input" style="width:100%; margin-bottom:10px; ${(!hasSchema && effectiveSep === 'custom') ? 'display:block;' : 'display:none;'}" placeholder="${I18n.t('adv_csv.sep_custom_placeholder')}" maxlength="3" value="${UI.escapeHTML(ctx.customSeparator || '')}" oninput="AdvancedTable._pendingCsvImport.customSeparator = this.value">

                    <label style="display:flex; align-items:center; gap:8px; font-size:0.84rem; cursor:${hasSchema ? 'default' : 'pointer'}; color:var(--text-primary); margin-top:6px;">
                        <input type="checkbox" id="advCsvHasHeaders" ${effectiveHeaders ? 'checked' : ''} ${hasSchema ? 'disabled' : ''} style="transform:scale(1.15);" onchange="AdvancedTable._setImportField('hasHeaders', this.checked)">
                        <span>${I18n.t('adv_csv.first_row_headers_checkbox')}</span>
                    </label>
                </div>
            </div>
        `;

        const footerHTML = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button id="advCsvNextStepBtn" class="btn btn-primary" ${hasCsv ? '' : 'disabled style="opacity:0.5; cursor:not-allowed;"'} onclick="AdvancedTable._prepareImportStep2()">
                ${I18n.t('adv_csv.btn_next_mapping')}
            </button>
        `;

        UI.openDrawer(I18n.t('adv_csv.drawer_import_title'), bodyHTML, footerHTML);
    },

    _setImportField: (field, val) => {
        if (!AdvancedTable._pendingCsvImport) return;
        AdvancedTable._pendingCsvImport[field] = val;
        if (field === 'separator') {
            const customEl = document.getElementById('advCsvCustomSep');
            if (customEl) customEl.style.display = val === 'custom' ? 'block' : 'none';
        }
    },

    _onCsvFileSelected: async (input) => {
        if (!input.files || !input.files[0] || !AdvancedTable._pendingCsvImport) return;
        const file = input.files[0];
        try {
            const text = (await file.text()).replace(/^\uFEFF/, '');
            AdvancedTable._pendingCsvImport.csvFileName = file.name;
            AdvancedTable._pendingCsvImport.csvText = text;
            AdvancedTable._renderImportStep1();
        } catch (err) {
            alert(I18n.t('adv_csv.import_error', { error: err.message }));
        }
    },

    _clearImportCsv: () => {
        if (!AdvancedTable._pendingCsvImport) return;
        AdvancedTable._pendingCsvImport.csvFileName = '';
        AdvancedTable._pendingCsvImport.csvText = '';
        AdvancedTable._renderImportStep1();
    },

    _onSchemaFileSelected: async (input) => {
        if (!input.files || !input.files[0] || !AdvancedTable._pendingCsvImport) return;
        const file = input.files[0];
        try {
            const text = (await file.text()).replace(/^\uFEFF/, '');
            const parsed = JSON.parse(text);
            if (!parsed || !Array.isArray(parsed.columns)) {
                alert(I18n.t('adv_csv.invalid_schema_json'));
                input.value = '';
                return;
            }
            AdvancedTable._pendingCsvImport.schemaFileName = file.name;
            AdvancedTable._pendingCsvImport.schemaObj = parsed;
            AdvancedTable._pendingCsvImport.replaceSchemaWithMapping = (AdvancedTable._pendingCsvImport.importMode === 'replace');
            AdvancedTable._renderImportStep1();
        } catch (err) {
            alert(I18n.t('adv_csv.invalid_schema_json'));
            input.value = '';
        }
    },

    _clearImportSchema: () => {
        if (!AdvancedTable._pendingCsvImport) return;
        AdvancedTable._pendingCsvImport.schemaFileName = '';
        AdvancedTable._pendingCsvImport.schemaObj = null;
        AdvancedTable._pendingCsvImport.replaceSchemaWithMapping = false;
        AdvancedTable._renderImportStep1();
    },

    _inferColumnTypeFromRows: (dataRows, colIndex) => {
        const samples = [];
        for (let i = 0; i < dataRows.length && samples.length < 25; i++) {
            const v = (dataRows[i][colIndex] || '').trim();
            if (v !== '') samples.push(v);
        }
        if (samples.length === 0) return 'text';

        const boolSet = new Set(['sì', 'si', 'yes', 'true', 'false', 'no', '1', '0', '☑ sì', '☐ no']);
        if (samples.every(s => boolSet.has(s.toLowerCase()))) return 'checkbox';

        if (samples.every(s => !isNaN(AdvancedTable._parseImportedNumber(s)))) return 'number';

        if (samples.every(s => /^(https?:\/\/\S+|www\.\S+\.\S+)$/i.test(s))) {
            return 'url';
        }

        const dateTimePart = '(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}\\/\\d{4})(?:[T\\s]|,\\s*)\\d{1,2}:\\d{2}';
        if (samples.every(s => new RegExp(`^${dateTimePart}(?:\\s*(->|➔)\\s*(?:${dateTimePart})?)?$`).test(s))) {
            return 'datetime';
        }

        const datePart = '(?:\\d{4}-\\d{2}-\\d{2}|\\d{1,2}\\/\\d{1,2}\\/\\d{4})';
        if (samples.every(s => new RegExp(`^${datePart}(?:\\s*(->|➔)\\s*(?:${datePart})?)?$`).test(s))) {
            return 'date';
        }

        if (samples.every(s => /^\d{1,2}:\d{2}$/.test(s))) {
            return 'time';
        }

        if (samples.length >= 2) {
            const prefixMatches = samples.map(s => s.match(/^([^\d]*)(\d+)$/));
            if (prefixMatches.every(m => m !== null)) {
                const firstPrefix = prefixMatches[0][1];
                if (firstPrefix.length > 0 && prefixMatches.every(m => m[1] === firstPrefix)) {
                    const nums = prefixMatches.map(m => parseInt(m[2], 10));
                    const isSequential = nums.every((n, idx) => idx === 0 || n === nums[idx - 1] + 1);
                    if (isSequential) return 'autoincrement';
                }
            }
        }

        return 'text';
    },

    _resolveTargetDbForSchemaCol: (schemaCol) => {
        if (!schemaCol || !AppState.databases) return { targetTableId: '', targetColId: '' };
        const relDbIds = typeof AppState.getRelationalDatabaseIds === 'function'
            ? AppState.getRelationalDatabaseIds()
            : Object.keys(AppState.databases);

        let targetDbId = '';
        if (schemaCol.targetTableId && AppState.databases[schemaCol.targetTableId] && !AppState.databases[schemaCol.targetTableId].isPivot) {
            targetDbId = schemaCol.targetTableId;
        } else if (schemaCol.targetTableTitle) {
            const foundId = relDbIds.find(id => {
                const s = AppState.databases[id];
                return s && !s.isPivot && !s.isLinkedView && s.title === schemaCol.targetTableTitle;
            });
            if (foundId) targetDbId = foundId;
        }

        if (!targetDbId) return { targetTableId: '', targetColId: '' };

        const targetState = AdvancedTable.getTableState(targetDbId);
        let targetColId = '';
        if (targetState && Array.isArray(targetState.columns)) {
            const byId = schemaCol.targetColId ? targetState.columns.find(c => c.id === schemaCol.targetColId) : null;
            const byName = (!byId && schemaCol.targetColName) ? targetState.columns.find(c => c.name === schemaCol.targetColName) : null;
            targetColId = (byId || byName || targetState.columns[0])?.id || '';
        }

        return { targetTableId: targetDbId, targetColId };
    },

    _prepareImportStep2: () => {
        const ctx = AdvancedTable._pendingCsvImport;
        if (!ctx || !ctx.csvText) return;

        let effectiveSep = ctx.separator;
        let effectiveHasHeaders = ctx.hasHeaders;

        if (ctx.schemaObj) {
            effectiveSep = ctx.schemaObj.separator || ';';
            effectiveHasHeaders = ctx.schemaObj.hasHeaders !== false;
        } else {
            if (effectiveSep === 'TAB') effectiveSep = '\t';
            else if (effectiveSep === 'custom') effectiveSep = ctx.customSeparator || ';';
        }

        const rawParsed = TableManager.CSV.parseFullCSV(ctx.csvText.replace(/^\uFEFF/, ''), effectiveSep);
        const cleanRows = rawParsed.filter(row => row.length > 0 && !(row.length === 1 && row[0].trim() === ''));

        if (cleanRows.length === 0) {
            alert(I18n.t('adv_csv.alert_csv_empty'));
            return;
        }

        let headers = [];
        let dataRows = [];

        if (effectiveHasHeaders) {
            headers = cleanRows[0].map((h, i) => (h || '').trim() || I18n.t('table_csv.default_column_name', { index: i + 1 }));
            dataRows = cleanRows.slice(1);
        } else {
            const maxCols = Math.max(...cleanRows.map(r => r.length));
            headers = Array.from({ length: maxCols }, (_, i) => {
                if (ctx.schemaObj && ctx.schemaObj.columns[i] && ctx.schemaObj.columns[i].name) {
                    return ctx.schemaObj.columns[i].name;
                }
                return I18n.t('table_csv.default_column_name', { index: i + 1 });
            });
            dataRows = cleanRows;
        }

        if (dataRows.length === 0) {
            alert(I18n.t('adv_csv.alert_no_data_rows'));
            return;
        }

        const state = AdvancedTable.getState(ctx.realTableId);
        const existingCols = state ? (state.columns || []) : [];
        const totalCols = Math.max(headers.length, ...dataRows.map(r => r.length));

        const colMappings = [];
        const usedExistingIds = new Set();
        const usedSchemaIndices = new Set();

        for (let idx = 0; idx < totalCols; idx++) {
            const srcHeader = headers[idx] || I18n.t('table_csv.default_column_name', { index: idx + 1 });
            let schemaCol = null;

            // Matching Schema JSON prioritario per nome intestazione (A16), fallback su posizione solo senza intestazioni
            if (ctx.schemaObj && Array.isArray(ctx.schemaObj.columns)) {
                if (effectiveHasHeaders) {
                    const lowerSrc = srcHeader.trim().toLowerCase();
                    const sIdx = ctx.schemaObj.columns.findIndex((sc, si) => !usedSchemaIndices.has(si) && (sc.name || '').trim().toLowerCase() === lowerSrc);
                    if (sIdx !== -1) {
                        usedSchemaIndices.add(sIdx);
                        schemaCol = ctx.schemaObj.columns[sIdx];
                    }
                } else if (ctx.schemaObj.columns[idx] && !usedSchemaIndices.has(idx)) {
                    usedSchemaIndices.add(idx);
                    schemaCol = ctx.schemaObj.columns[idx];
                }
            }

            const samples = [];
            for (let r = 0; r < dataRows.length && samples.length < 2; r++) {
                const val = (dataRows[r][idx] || '').trim();
                if (val) samples.push(val);
            }

            let destMode = 'new';
            let targetName = schemaCol ? (schemaCol.name || srcHeader) : srcHeader;
            let targetType = schemaCol ? (schemaCol.type || 'text') : AdvancedTable._inferColumnTypeFromRows(dataRows, idx);
            let targetRelDbId = '';

            // Matching automatico su colonna esistente
            let matchedExisting = null;
            if (effectiveHasHeaders || schemaCol) {
                const lookupName = targetName.toLowerCase();
                matchedExisting = existingCols.find(c => !usedExistingIds.has(c.id) && (c.name || '').trim().toLowerCase() === lookupName);
            } else if (existingCols[idx] && !usedExistingIds.has(existingCols[idx].id)) {
                matchedExisting = existingCols[idx];
            }

            if (matchedExisting) {
                usedExistingIds.add(matchedExisting.id);
                destMode = `existing:${matchedExisting.id}`;
                targetName = matchedExisting.name;
                targetType = schemaCol ? (schemaCol.type || matchedExisting.type) : matchedExisting.type;
                if (matchedExisting.type === 'relation' && matchedExisting.targetTableId) {
                    targetRelDbId = matchedExisting.targetTableId;
                }
            }

            if (targetType === 'relation' && !targetRelDbId && schemaCol) {
                const resolved = AdvancedTable._resolveTargetDbForSchemaCol(schemaCol);
                targetRelDbId = resolved.targetTableId;
            }

            colMappings.push({
                index: idx,
                sourceHeader: srcHeader,
                samples,
                schemaCol,
                destMode,
                targetName,
                targetType,
                targetRelDbId
            });
        }

        ctx.headers = headers;
        ctx.parsedRows = dataRows;
        ctx.colMappings = colMappings;
        ctx.replaceSchemaWithMapping = (ctx.importMode === 'replace' && !!ctx.schemaObj);

        AdvancedTable._renderImportStep2();
    },

    _renderImportStep2: () => {
        const ctx = AdvancedTable._pendingCsvImport;
        if (!ctx) return;

        const state = AdvancedTable.getState(ctx.realTableId);
        const existingCols = state ? (state.columns || []) : [];

        const availableRelDbs = [];
        if (AppState.databases && typeof AppState.getRelationalDatabaseIds === 'function') {
            AppState.getRelationalDatabaseIds().forEach(dbId => {
                const s = AppState.databases[dbId];
                if (s && !s.isPivot && !s.isLinkedView && dbId !== 'SYS_PROPERTIES_DB') {
                    availableRelDbs.push({ id: dbId, title: s.title || I18n.t('editor.database') });
                }
            });
        }

        const typeOptionsList = [
            { val: 'text', label: I18n.t('adv_col_menu.type_text') },
            { val: 'number', label: I18n.t('adv_col_menu.type_number') },
            { val: 'select', label: I18n.t('adv_col_menu.type_select') },
            { val: 'multi-select', label: I18n.t('adv_col_menu.type_multi_select') },
            { val: 'date', label: I18n.t('adv_col_menu.type_date') },
            { val: 'datetime', label: I18n.t('adv_col_menu.type_datetime') },
            { val: 'time', label: I18n.t('adv_col_menu.type_time') },
            { val: 'checkbox', label: I18n.t('adv_col_menu.type_checkbox') },
            { val: 'url', label: I18n.t('adv_col_menu.type_url') },
            { val: 'relation', label: I18n.t('adv_col_menu.type_relation') },
            { val: 'note_link', label: I18n.t('adv_col_menu.type_note_link') },
            { val: 'record_note', label: I18n.t('adv_col_menu.type_record_note') },
            { val: 'autoincrement', label: I18n.t('adv_col_menu.type_autoincrement') },
            { val: 'formula', label: I18n.t('adv_col_menu.type_formula') },
            { val: 'rollup', label: I18n.t('adv_col_menu.type_rollup') },
            { val: 'created_time', label: I18n.t('adv_col_menu.type_created_time') },
            { val: 'last_edited_time', label: I18n.t('adv_col_menu.type_last_edited_time') },
            { val: 'button', label: I18n.t('adv_col_menu.type_button') },
            { val: 'relation_backlink', label: 'Backlink' }
        ];

        const modeBadge = ctx.importMode === 'replace'
            ? `<span class="adv-select-pill hl-c10">${I18n.t('adv_csv.mode_replace')}</span>`
            : `<span class="adv-select-pill hl-c6">${I18n.t('adv_csv.mode_append')}</span>`;

        const schemaMismatchWarningHtml = (ctx.schemaObj && ctx.schemaObj.columns.length !== ctx.colMappings.length)
            ? `<div style="padding:8px 10px; border-radius:6px; background:rgba(234, 179, 8, 0.12); border:1px solid rgba(234, 179, 8, 0.4); font-size:0.78rem; color:var(--text-primary); flex-shrink:0;">
                    ${I18n.t('adv_csv.schema_col_mismatch_warn', { csvCols: ctx.colMappings.length, schemaCols: ctx.schemaObj.columns.length })}
               </div>`
            : '';

        const replaceSchemaOptionHTML = ctx.importMode === 'replace' ? `
            <label style="display:flex; align-items:center; gap:8px; font-size:0.82rem; cursor:pointer; padding:8px 10px; border-radius:6px; border:1px dashed var(--border-color); background:var(--bg-color);">
                <input type="checkbox" ${ctx.replaceSchemaWithMapping ? 'checked' : ''} onchange="AdvancedTable._pendingCsvImport.replaceSchemaWithMapping = this.checked;">
                <span>${I18n.t('adv_csv.replace_schema_checkbox')}</span>
            </label>
        ` : '';

        let cardsHTML = '';
        ctx.colMappings.forEach((m, idx) => {
            const isIgnored = m.destMode === 'ignore';

            let destOptionsHtml = `
                <option value="ignore" ${m.destMode === 'ignore' ? 'selected' : ''}>${I18n.t('adv_csv.map_ignore')}</option>
                <option value="new" ${m.destMode === 'new' ? 'selected' : ''}>${I18n.t('adv_csv.map_create_new')}</option>
            `;
            if (existingCols.length > 0) {
                destOptionsHtml += `<optgroup label="${UI.escapeHTML(I18n.t('adv_csv.map_existing_group'))}">`;
                existingCols.forEach(ec => {
                    const val = `existing:${ec.id}`;
                    destOptionsHtml += `<option value="${val}" ${m.destMode === val ? 'selected' : ''}>${UI.escapeHTML(ec.name)} (${ec.type})</option>`;
                });
                destOptionsHtml += `</optgroup>`;
            }

            let typeOptionsHtml = '';
            typeOptionsList.forEach(t => {
                if (t.val === 'relation_backlink' && m.targetType !== 'relation_backlink') return;
                typeOptionsHtml += `<option value="${t.val}" ${m.targetType === t.val ? 'selected' : ''}>${UI.escapeHTML(t.label)}</option>`;
            });

            let relationTargetHtml = '';
            if (!isIgnored && m.targetType === 'relation') {
                let relOpts = `<option value="">${I18n.t('adv_actions.select_db_placeholder')}</option>`;
                availableRelDbs.forEach(db => {
                    relOpts += `<option value="${db.id}" ${m.targetRelDbId === db.id ? 'selected' : ''}>${UI.escapeHTML(db.title)}</option>`;
                });
                relationTargetHtml = `
                    <div style="margin-top:8px;">
                        <label style="font-size:0.72rem; color:var(--text-secondary); display:block; margin-bottom:3px;">${I18n.t('adv_csv.map_rel_target_db')}</label>
                        <select class="modern-input" style="width:100%; padding:5px; font-size:0.8rem;" onchange="AdvancedTable._updateImportMapping(${idx}, 'targetRelDbId', this.value)">
                            ${relOpts}
                        </select>
                    </div>
                `;
            }

            const samplesText = m.samples.length > 0
                ? m.samples.map(s => `"${UI.escapeHTML(s.length > 35 ? s.slice(0, 32) + '...' : s)}"`).join(', ')
                : `<span style="font-style:italic; opacity:0.6;">${I18n.t('common.empty')}</span>`;

            const isComputedTarget = !isIgnored && ['formula', 'rollup', 'relation_backlink'].includes(m.targetType);
            const computedWarningHtml = isComputedTarget
                ? `<div style="margin-top:6px; font-size:0.72rem; color:#b45309;">ℹ️ ${I18n.t('adv_csv.computed_col_note')}</div>`
                : '';

            const fieldsRowStyle = isIgnored ? 'display:none;' : 'display:grid; grid-template-columns: 1fr 1fr; gap:8px;';

            cardsHTML += `
                <div style="border:1px solid var(--border-color); border-radius:6px; padding:10px 12px; background:var(--bg-color); ${isIgnored ? 'opacity:0.55;' : ''}">
                    <div style="display:flex; justify-content:space-between; align-items:baseline; gap:8px; margin-bottom:6px;">
                        <span style="font-weight:bold; font-size:0.85rem; color:var(--accent-color); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">
                            #${idx + 1}: ${UI.escapeHTML(m.sourceHeader)}
                        </span>
                        ${m.schemaCol ? `<span class="adv-select-pill default-color" style="font-size:0.68rem; padding:1px 6px;">JSON: ${UI.escapeHTML(m.schemaCol.type)}</span>` : ''}
                    </div>
                    <div style="font-size:0.75rem; color:var(--text-secondary); margin-bottom:8px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">
                        ${I18n.t('adv_csv.sample_values_label')} ${samplesText}
                    </div>

                    <div style="display:grid; grid-template-columns: 1fr; gap:6px;">
                        <div>
                            <label style="font-size:0.72rem; color:var(--text-secondary); display:block; margin-bottom:2px;">${I18n.t('adv_csv.map_dest_label')}</label>
                            <select class="modern-input" style="width:100%; padding:5px; font-size:0.8rem;" onchange="AdvancedTable._updateImportMapping(${idx}, 'destMode', this.value)">
                                ${destOptionsHtml}
                            </select>
                        </div>
                        <div style="${fieldsRowStyle}">
                            <div>
                                <label style="font-size:0.72rem; color:var(--text-secondary); display:block; margin-bottom:2px;">${I18n.t('adv_csv.map_col_name_label')}</label>
                                <input type="text" class="modern-input" style="width:100%; padding:5px; font-size:0.8rem;" value="${UI.escapeHTML(m.targetName)}" oninput="AdvancedTable._pendingCsvImport.colMappings[${idx}].targetName = this.value">
                            </div>
                            <div>
                                <label style="font-size:0.72rem; color:var(--text-secondary); display:block; margin-bottom:2px;">${I18n.t('adv_csv.map_col_type_label')}</label>
                                <select class="modern-input" style="width:100%; padding:5px; font-size:0.8rem;" onchange="AdvancedTable._updateImportMapping(${idx}, 'targetType', this.value)">
                                    ${typeOptionsHtml}
                                </select>
                            </div>
                        </div>
                    </div>
                    ${relationTargetHtml}
                    ${computedWarningHtml}
                </div>
            `;
        });

        const bodyHTML = `
            <div style="display:flex; flex-direction:column; gap:12px; height:100%; min-height:0;">
                <div style="background:var(--accent-soft-bg); padding:10px 12px; border-radius:6px; border:1px solid var(--accent-soft-border); flex-shrink:0;">
                    <div style="display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; margin-bottom:4px;">
                        <span style="font-size:0.84rem; font-weight:bold; color:var(--text-primary);">${UI.escapeHTML(ctx.csvFileName)} (${ctx.parsedRows.length} ${I18n.t('tree_db.records').toLowerCase()})</span>
                        ${modeBadge}
                    </div>
                    <div style="font-size:0.78rem; color:var(--text-secondary);">
                        ${I18n.t('adv_csv.step2_desc')}
                    </div>
                </div>

                ${schemaMismatchWarningHtml}
                ${replaceSchemaOptionHTML}

                <div class="adv-scroll-container" style="flex:1; min-height:0; overflow-y:auto; display:flex; flex-direction:column; gap:10px; padding-right:4px;">
                    ${cardsHTML}
                </div>
            </div>
        `;

        const footerHTML = `
            <button class="btn" onclick="AdvancedTable._renderImportStep1()">${I18n.t('adv_csv.btn_back_step1')}</button>
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="AdvancedTable._executeImport()">
                <span style="display:inline-flex; align-items:center; gap:5px;">${typeof Icons !== 'undefined' ? Icons.import : '📥'} ${I18n.t('adv_csv.btn_confirm_import', { count: ctx.parsedRows.length })}</span>
            </button>
        `;

        UI.openDrawer(I18n.t('adv_csv.drawer_step2_title'), bodyHTML, footerHTML);
    },

    _updateImportMapping: (idx, field, value) => {
        const ctx = AdvancedTable._pendingCsvImport;
        if (!ctx || !ctx.colMappings[idx]) return;
        const m = ctx.colMappings[idx];

        if (field === 'destMode') {
            m.destMode = value;
            if (value.startsWith('existing:')) {
                const colId = value.slice('existing:'.length);
                const state = AdvancedTable.getState(ctx.realTableId);
                const existing = state && state.columns ? state.columns.find(c => c.id === colId) : null;
                if (existing) {
                    m.targetName = existing.name;
                    m.targetType = existing.type;
                    m.targetRelDbId = existing.targetTableId || '';
                }
            } else if (value === 'new') {
                m.targetName = m.schemaCol ? (m.schemaCol.name || m.sourceHeader) : m.sourceHeader;
                m.targetType = m.schemaCol ? (m.schemaCol.type || 'text') : AdvancedTable._inferColumnTypeFromRows(ctx.parsedRows, idx);
                if (m.targetType === 'relation' && m.schemaCol) {
                    m.targetRelDbId = AdvancedTable._resolveTargetDbForSchemaCol(m.schemaCol).targetTableId;
                }
            }
            AdvancedTable._renderImportStep2();
        } else if (field === 'targetType') {
            m.targetType = value;
            if (value === 'relation' && !m.targetRelDbId && m.schemaCol) {
                m.targetRelDbId = AdvancedTable._resolveTargetDbForSchemaCol(m.schemaCol).targetTableId;
            }
            AdvancedTable._renderImportStep2();
        } else {
            m[field] = value;
        }
    },

    _parseImportedDateString: (rawStr, isDateTime) => {
        if (!rawStr) return '';
        let s = String(rawStr).trim();
        if (!s) return '';

        // Converte DD/MM/YYYY[, HH:mm] -> YYYY-MM-DD[THH:mm]
        const euMatch = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:(?:\s*,?\s+)(\d{1,2}):(\d{2}))?/);
        if (euMatch) {
            const dd = euMatch[1].padStart(2, '0');
            const mm = euMatch[2].padStart(2, '0');
            const yyyy = euMatch[3];
            if (isDateTime) {
                const hh = (euMatch[4] || '00').padStart(2, '0');
                const min = (euMatch[5] || '00').padStart(2, '0');
                return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
            }
            return `${yyyy}-${mm}-${dd}`;
        }

        // ISO YYYY-MM-DD[ HH:mm | THH:mm]
        const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{1,2}):(\d{2}))?/);
        if (isoMatch) {
            if (isDateTime) {
                const hh = (isoMatch[4] || '00').padStart(2, '0');
                const min = (isoMatch[5] || '00').padStart(2, '0');
                return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}T${hh}:${min}`;
            }
            return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
        }

        return s;
    },

    _buildRelationNameLookup: (col) => {
        const lookup = new Map(); // lowercaseName -> Array<rowId>
        if (!col || !col.targetTableId) return lookup;

        const targetState = AdvancedTable.getTableState(col.targetTableId);
        if (!targetState || !Array.isArray(targetState.rows)) return lookup;

        const displayColId = col.targetColId || (targetState.columns && targetState.columns[0] ? targetState.columns[0].id : null);
        if (!displayColId) return lookup;

        const displayColDef = (targetState.columns || []).find(c => c.id === displayColId);
        const renderCache = {};

        targetState.rows.forEach(tRow => {
            if (!tRow || !tRow.id) return;
            let rawVal;
            if (displayColDef && ['formula', 'rollup', 'relation_backlink'].includes(displayColDef.type)) {
                const vRow = AdvancedTable.buildVirtualRow(col.targetTableId, tRow, targetState, renderCache);
                rawVal = vRow.virtualCells[displayColId];
            } else {
                rawVal = (tRow.cells || {})[displayColId];
            }

            const displayStr = displayColDef
                ? AdvancedTable.getFormatDisplayValue(displayColDef, rawVal, renderCache)
                : String(rawVal || '');

            const cleanKey = String(displayStr || '').trim().toLowerCase();
            if (cleanKey) {
                if (!lookup.has(cleanKey)) lookup.set(cleanKey, []);
                lookup.get(cleanKey).push(tRow.id);
            }
        });

        return lookup;
    },

    _executeImport: () => {
        const ctx = AdvancedTable._pendingCsvImport;
        if (!ctx) return;

        const activeMappings = ctx.colMappings.filter(m => m.destMode !== 'ignore');
        if (activeMappings.length === 0) {
            alert(I18n.t('adv_csv.alert_no_mapped_cols'));
            return;
        }

        // Verifica assenza di collisioni su colonne esistenti mappate più volte
        const seenExisting = new Set();
        for (const m of activeMappings) {
            if (m.destMode.startsWith('existing:')) {
                if (seenExisting.has(m.destMode)) {
                    alert(I18n.t('adv_csv.alert_duplicate_target_col', { name: m.targetName }));
                    return;
                }
                seenExisting.add(m.destMode);
            }
        }

        let state = AdvancedTable.getState(ctx.realTableId);
        if (!state) return;

        // Conferma esplicita prima di spostare nel Cestino eventuali record_note esistenti in modalità Sostituisci (A17)
        if (ctx.importMode === 'replace') {
            let linkedNotesToTrash = 0;
            const recCols = (state.columns || []).filter(c => c.type === 'record_note');
            if (recCols.length > 0 && typeof Store !== 'undefined') {
                (state.rows || []).forEach(r => {
                    recCols.forEach(c => {
                        const noteId = r.cells ? r.cells[c.id] : null;
                        if (noteId && Store.getNote(noteId)) linkedNotesToTrash++;
                    });
                });
            }
            if (linkedNotesToTrash > 0) {
                const proceed = confirm(`Attenzione: sostituendo i dati del database, ${linkedNotesToTrash} pagine collegate (record_note) verranno spostate nel Cestino e non saranno ripristinate automaticamente dal CSV.\n\nVuoi procedere comunque?`);
                if (!proceed) return;
            }
        }

        if (typeof Editor !== 'undefined' && typeof Editor.saveSnapshot === 'function') {
            Editor.saveSnapshot();
        }

        if (!state.selectOptions) state.selectOptions = {};
        if (!state.selectColors) state.selectColors = {};

        // 1. Gestione modalità Sostituisci (Replace)
        if (ctx.importMode === 'replace') {
            const nowTime = Date.now();
            const deletedIdsSet = new Set();

            (state.rows || []).forEach(r => {
                deletedIdsSet.add(r.id);
                (state.columns || []).filter(c => c.type === 'record_note').forEach(c => {
                    const noteId = r.cells ? r.cells[c.id] : null;
                    if (noteId && typeof Store !== 'undefined') {
                        const linkedNote = Store.getNote(noteId);
                        if (linkedNote) {
                            linkedNote.deletedAt = nowTime;
                            linkedNote._isDirty = true;
                        }
                    }
                });
            });

            if (deletedIdsSet.size > 0 && typeof AdvancedTable._cascadeDeleteRecordReferences === 'function') {
                AdvancedTable._cascadeDeleteRecordReferences(ctx.realTableId, deletedIdsSet);
            }

            state.rows = [];
            state.selectedRows = [];
            state.autoIncrementCounter = 1;

            if (ctx.replaceSchemaWithMapping) {
                const keptColIds = new Set(
                    activeMappings
                        .filter(m => m.destMode.startsWith('existing:'))
                        .map(m => m.destMode.slice('existing:'.length))
                );

                // Rimuove eventuali backlink collegati dalle tabelle target per le colonne rimosse
                (state.columns || []).forEach(c => {
                    if (!keptColIds.has(c.id)) {
                        if (c.type === 'relation' && c.showBacklink && c.backlinkColId && c.targetTableId) {
                            if (c.targetTableId === ctx.realTableId) {
                                keptColIds.delete(c.backlinkColId);
                            } else {
                                const targetState = AdvancedTable.getTableState(c.targetTableId);
                                if (targetState && Array.isArray(targetState.columns)) {
                                    targetState.columns = targetState.columns.filter(tc => tc.id !== c.backlinkColId);
                                    AdvancedTable.setState(c.targetTableId, targetState);
                                    AdvancedTable.updateDependentViews(c.targetTableId);
                                }
                            }
                        }
                        if (state.selectOptions && state.selectOptions[c.id]) delete state.selectOptions[c.id];
                        if (state.selectColors && state.selectColors[c.id]) delete state.selectColors[c.id];
                    }
                });

                state.columns = (state.columns || []).filter(c => keptColIds.has(c.id));
            }
        }

        // 2. Creazione / Aggiornamento Colonne e Costruzione Mappa Finale
        const colIdRemap = {}; // Vecchio ID da Schema JSON -> Nuovo ID effettivo nel DB
        const resolvedBindings = [];
        const updatedBacklinkTargets = new Set();

        activeMappings.forEach(m => {
            const finalName = (m.targetName || '').trim() || m.sourceHeader;
            const finalType = m.targetType || 'text';
            let targetCol = null;
            let prevTargetTableId = '';
            let prevBacklinkColId = '';
            let prevShowBacklink = false;
            let prevType = '';

            if (m.destMode.startsWith('existing:')) {
                const colId = m.destMode.slice('existing:'.length);
                targetCol = state.columns.find(c => c.id === colId);
                if (targetCol) {
                    prevType = targetCol.type;
                    prevTargetTableId = targetCol.targetTableId || '';
                    prevBacklinkColId = targetCol.backlinkColId || '';
                    prevShowBacklink = !!targetCol.showBacklink;
                    targetCol.name = finalName;
                    targetCol.type = finalType;
                }
            }

            if (!targetCol) {
                const newColId = 'c_' + Store.generateId();
                targetCol = {
                    id: newColId,
                    name: finalName,
                    type: finalType,
                    width: (m.schemaCol && m.schemaCol.width) ? m.schemaCol.width : 150
                };
                state.columns.push(targetCol);

                // In append, inizializza la cella vuota sulle righe già esistenti
                if (ctx.importMode === 'append' && Array.isArray(state.rows)) {
                    const defaultVal = finalType === 'checkbox' ? false : (['multi-select', 'relation'].includes(finalType) ? [] : '');
                    state.rows.forEach(r => {
                        if (!r.cells) r.cells = {};
                        r.cells[newColId] = Array.isArray(defaultVal) ? [] : defaultVal;
                    });
                }
            }

            if (m.schemaCol) {
                if (m.schemaCol.id) colIdRemap[m.schemaCol.id] = targetCol.id;
                if (m.schemaCol.comment && !targetCol.comment) targetCol.comment = m.schemaCol.comment;
                if (m.schemaCol.decimals !== undefined && targetCol.decimals === undefined) targetCol.decimals = m.schemaCol.decimals;
                if (m.schemaCol.numberUnit && !targetCol.numberUnit) targetCol.numberUnit = m.schemaCol.numberUnit;
                if (m.schemaCol.hasEndDate) targetCol.hasEndDate = true;

                if (finalType === 'autoincrement') {
                    if (m.schemaCol.prefix !== undefined) targetCol.prefix = m.schemaCol.prefix;
                    if (m.schemaCol.digits !== undefined) targetCol.digits = m.schemaCol.digits;
                }
                if (finalType === 'formula' && m.schemaCol.formula && (ctx.importMode === 'replace' || !targetCol.formula)) {
                    targetCol.formula = m.schemaCol.formula;
                }
                if (finalType === 'button') {
                    if (m.schemaCol.buttonLabel !== undefined && (ctx.importMode === 'replace' || targetCol.buttonLabel === undefined)) targetCol.buttonLabel = m.schemaCol.buttonLabel;
                    if (m.schemaCol.buttonColor && (ctx.importMode === 'replace' || !targetCol.buttonColor)) targetCol.buttonColor = m.schemaCol.buttonColor;
                    if (m.schemaCol.buttonComment && !targetCol.buttonComment) targetCol.buttonComment = m.schemaCol.buttonComment;
                    if (m.schemaCol.requireConfirm) targetCol.requireConfirm = true;
                    if (Array.isArray(m.schemaCol.actionBlocks) && (ctx.importMode === 'replace' || !targetCol.actionBlocks)) {
                        targetCol.actionBlocks = JSON.parse(JSON.stringify(m.schemaCol.actionBlocks));
                    }
                }
                if (finalType === 'select' || finalType === 'multi-select') {
                    if (!state.selectOptions[targetCol.id]) state.selectOptions[targetCol.id] = [];
                    if (!state.selectColors[targetCol.id]) state.selectColors[targetCol.id] = {};
                    (m.schemaCol.selectOptions || []).forEach(opt => {
                        if (!state.selectOptions[targetCol.id].includes(opt)) {
                            state.selectOptions[targetCol.id].push(opt);
                        }
                    });
                    if (m.schemaCol.selectColors) {
                        Object.entries(m.schemaCol.selectColors).forEach(([optName, clr]) => {
                            if (clr && (ctx.importMode === 'replace' || !state.selectColors[targetCol.id][optName] || state.selectColors[targetCol.id][optName] === 'default-color')) {
                                state.selectColors[targetCol.id][optName] = clr;
                            }
                        });
                    }
                }
            }

            if (finalType === 'autoincrement') {
                if (targetCol.prefix === undefined) targetCol.prefix = '@';
                if (targetCol.digits === undefined) targetCol.digits = 0;
            }
            if (finalType === 'formula' && !targetCol.formula) {
                targetCol.formula = '""';
            }
            if (finalType === 'button') {
                if (targetCol.buttonLabel === undefined) targetCol.buttonLabel = I18n.t('adv_data.default_button_run');
                if (!targetCol.buttonColor) targetCol.buttonColor = '#2563eb';
                if (!targetCol.actionBlocks) targetCol.actionBlocks = [];
            }

            if (finalType === 'relation') {
                const chosenTargetId = m.targetRelDbId || targetCol.targetTableId || '';

                if (prevType === 'relation' && prevShowBacklink && prevBacklinkColId && prevTargetTableId && prevTargetTableId !== chosenTargetId) {
                    const isSelfOld = prevTargetTableId === ctx.realTableId;
                    const oldTargetState = isSelfOld ? state : AdvancedTable.getTableState(prevTargetTableId);
                    if (oldTargetState && Array.isArray(oldTargetState.columns)) {
                        oldTargetState.columns = oldTargetState.columns.filter(tc => tc.id !== prevBacklinkColId);
                        if (!isSelfOld) {
                            AdvancedTable.setState(prevTargetTableId, oldTargetState);
                            updatedBacklinkTargets.add(prevTargetTableId);
                        }
                    }
                    delete targetCol.backlinkColId;
                }

                if (chosenTargetId) {
                    if (prevTargetTableId && prevTargetTableId !== chosenTargetId) {
                        delete targetCol.targetColId;
                    }
                    targetCol.targetTableId = chosenTargetId;
                    const tState = chosenTargetId === ctx.realTableId ? state : AdvancedTable.getTableState(chosenTargetId);
                    if (tState && Array.isArray(tState.columns)) {
                        let resolvedTargetColId = targetCol.targetColId;
                        if (!resolvedTargetColId && m.schemaCol) {
                            const byId = m.schemaCol.targetColId ? tState.columns.find(tc => tc.id === m.schemaCol.targetColId) : null;
                            const byName = (!byId && m.schemaCol.targetColName) ? tState.columns.find(tc => tc.name === m.schemaCol.targetColName) : null;
                            resolvedTargetColId = (byId || byName || tState.columns[0])?.id || '';
                        }
                        if (!resolvedTargetColId && tState.columns[0]) resolvedTargetColId = tState.columns[0].id;
                        targetCol.targetColId = resolvedTargetColId;
                    }
                }
                if (m.schemaCol && m.schemaCol.singleRecord) targetCol.singleRecord = true;
                if (m.schemaCol && m.schemaCol.treeDirection) targetCol.treeDirection = m.schemaCol.treeDirection;
                if (m.schemaCol && m.schemaCol.showBacklink) targetCol.showBacklink = true;
            } else if (prevType === 'relation' && prevShowBacklink && prevBacklinkColId && prevTargetTableId) {
                const isSelfOld = prevTargetTableId === ctx.realTableId;
                const oldTargetState = isSelfOld ? state : AdvancedTable.getTableState(prevTargetTableId);
                if (oldTargetState && Array.isArray(oldTargetState.columns)) {
                    oldTargetState.columns = oldTargetState.columns.filter(tc => tc.id !== prevBacklinkColId);
                    if (!isSelfOld) {
                        AdvancedTable.setState(prevTargetTableId, oldTargetState);
                        updatedBacklinkTargets.add(prevTargetTableId);
                    }
                }
                delete targetCol.showBacklink;
                delete targetCol.backlinkColId;
                delete targetCol.targetTableId;
                delete targetCol.targetColId;
            }

            const relLookup = finalType === 'relation' ? AdvancedTable._buildRelationNameLookup(targetCol) : null;

            resolvedBindings.push({
                csvIndex: m.index,
                col: targetCol,
                relLookup
            });
        });

        // Ripristina la configurazione delle colonne Rollup da Schema JSON con rimappatura di relationColId (A16)
        activeMappings.forEach((m, idx) => {
            const binding = resolvedBindings[idx];
            if (!binding || !m.schemaCol || binding.col.type !== 'rollup') return;
            const col = binding.col;
            const sc = m.schemaCol;
            if (sc.rollupDirection) col.rollupDirection = sc.rollupDirection;
            if (sc.targetTableId) col.targetTableId = sc.targetTableId;
            if (sc.targetColId) col.targetColId = sc.targetColId;
            if (sc.foreignRelColId) col.foreignRelColId = sc.foreignRelColId;
            if (sc.relationColId) {
                col.relationColId = colIdRemap[sc.relationColId] || sc.relationColId;
            }
        });

        // Rimappa eventuali vecchi ID colonna presenti nelle formule importate da Schema JSON
        Object.keys(colIdRemap).forEach(oldId => {
            const newId = colIdRemap[oldId];
            if (!oldId || !newId || oldId === newId) return;
            const escapedOld = oldId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const idRegex = new RegExp(`(["'])${escapedOld}\\1`, 'g');
            state.columns.forEach(c => {
                if (c.type === 'formula' && c.formula) {
                    c.formula = c.formula.replace(idRegex, `"${newId}"`);
                }
            });
        });

        // Crea o sincronizza le colonne relation_backlink dedicate sul DB di destinazione
        activeMappings.forEach((m, idx) => {
            const binding = resolvedBindings[idx];
            if (!binding) return;
            const col = binding.col;
            if (col.type !== 'relation' || !col.showBacklink || !col.targetTableId) return;

            const isSelfTarget = col.targetTableId === ctx.realTableId;
            const targetState = isSelfTarget ? state : AdvancedTable.getTableState(col.targetTableId);
            if (!targetState || !Array.isArray(targetState.columns)) return;

            const blColId = col.backlinkColId || ('bl_' + ctx.realTableId + '_' + col.id);
            col.backlinkColId = blColId;

            let existingBl = targetState.columns.find(tc => tc.id === blColId);
            if (existingBl && existingBl.linkedTableId && existingBl.linkedTableId !== ctx.realTableId) {
                col.backlinkColId = 'bl_' + ctx.realTableId + '_' + col.id + '_' + Store.generateId();
                existingBl = null;
            }

            if (!existingBl) {
                const dbDisplayTitle = state.title || I18n.t('editor.database');
                const blDef = {
                    id: col.backlinkColId,
                    name: `Collegati da: ${dbDisplayTitle}`,
                    type: 'relation_backlink',
                    linkedTableId: ctx.realTableId,
                    linkedColId: col.id,
                    backlinkDisplay: (m.schemaCol && m.schemaCol.backlinkDisplay) ? m.schemaCol.backlinkDisplay : 'list',
                    backlinkDistinct: (m.schemaCol && m.schemaCol.backlinkDistinct !== undefined) ? m.schemaCol.backlinkDistinct : true,
                    backlinkAggType: (m.schemaCol && m.schemaCol.backlinkAggType) ? m.schemaCol.backlinkAggType : 'list',
                    comment: `Colonna generata automaticamente.\nMostra i record del database "${dbDisplayTitle}" che puntano a questa riga.`,
                    width: 150
                };

                if (blDef.backlinkDisplay === 'property' && m.schemaCol) {
                    let mappedPropId = '';
                    if (m.schemaCol.backlinkPropertyId && colIdRemap[m.schemaCol.backlinkPropertyId]) {
                        mappedPropId = colIdRemap[m.schemaCol.backlinkPropertyId];
                    } else if (m.schemaCol.backlinkPropertyName) {
                        const foundProp = state.columns.find(sc => sc.name === m.schemaCol.backlinkPropertyName);
                        if (foundProp) mappedPropId = foundProp.id;
                    }
                    if (mappedPropId) {
                        blDef.backlinkPropertyId = mappedPropId;
                    } else {
                        blDef.backlinkDisplay = 'list';
                    }
                }

                targetState.columns.push(blDef);
                if (!isSelfTarget) {
                    AdvancedTable.setState(col.targetTableId, targetState);
                    updatedBacklinkTargets.add(col.targetTableId);
                }
            } else {
                existingBl.linkedTableId = ctx.realTableId;
                existingBl.linkedColId = col.id;
                if (!isSelfTarget) {
                    AdvancedTable.setState(col.targetTableId, targetState);
                    updatedBacklinkTargets.add(col.targetTableId);
                }
            }
        });

        // Ripulitura di configurazioni viste, filtri e ordinamenti verso colonne rimosse in replaceSchemaWithMapping
        if (ctx.importMode === 'replace' && ctx.replaceSchemaWithMapping) {
            const validColIds = new Set(state.columns.map(c => c.id));
            if (state.filters) {
                Object.keys(state.filters).forEach(cId => {
                    if (!validColIds.has(cId)) delete state.filters[cId];
                });
            }
            if (Array.isArray(state.sorts)) {
                state.sorts = state.sorts.filter(s => validColIds.has(s.colId));
            }
            if (state.viewConfig) {
                Object.keys(state.viewConfig).forEach(vKey => {
                    if (state.viewConfig[vKey] && Array.isArray(state.viewConfig[vKey].hiddenCols)) {
                        state.viewConfig[vKey].hiddenCols = state.viewConfig[vKey].hiddenCols.filter(id => validColIds.has(id));
                    }
                });
            }

            if (ctx.schemaObj && Array.isArray(ctx.schemaObj.conditionalColors)) {
                state.conditionalColors = ctx.schemaObj.conditionalColors.map(rule => {
                    const cloned = JSON.parse(JSON.stringify(rule));
                    if (cloned.targetColId && colIdRemap[cloned.targetColId]) cloned.targetColId = colIdRemap[cloned.targetColId];
                    if (Array.isArray(cloned.conditions)) {
                        cloned.conditions.forEach(c => {
                            if (c.colId && colIdRemap[c.colId]) c.colId = colIdRemap[c.colId];
                        });
                    }
                    return cloned;
                });
            }
        }

        // Prepara mappa note attive (con array per rilevare titoli omonimi - A17)
        const notesTitleMap = new Map();
        if (AppState.notes) {
            AppState.notes.forEach(n => {
                if (n && !n.deletedAt && n.title) {
                    const key = n.title.trim().toLowerCase();
                    if (!notesTitleMap.has(key)) notesTitleMap.set(key, []);
                    notesTitleMap.get(key).push(n);
                }
            });
        }

        const unresolvedRelations = new Set();
        const ambiguousRelations = new Set();
        const unresolvedNoteLinks = new Set();
        const ambiguousNoteLinks = new Set();

        // 3. Costruzione e Iniezione Righe
        const baseNow = Date.now();
        ctx.parsedRows.forEach((rowArr, rIdx) => {
            const newRow = {
                id: 'r_' + Store.generateId() + '_' + rIdx,
                createdAt: baseNow,
                updatedAt: baseNow,
                cells: {}
            };

            state.columns.forEach(c => {
                if (c.type === 'checkbox') newRow.cells[c.id] = false;
                else if (c.type === 'multi-select' || c.type === 'relation') newRow.cells[c.id] = [];
                else newRow.cells[c.id] = '';
            });

            resolvedBindings.forEach(b => {
                const col = b.col;
                const rawTextVal = (rowArr[b.csvIndex] !== undefined && rowArr[b.csvIndex] !== null)
                    ? String(rowArr[b.csvIndex])
                    : '';
                const rawVal = rawTextVal.trim();

                if (['formula', 'rollup', 'relation_backlink', 'button', 'record_note'].includes(col.type)) {
                    return;
                }

                if (col.type === 'created_time' || col.type === 'last_edited_time') {
                    if (rawVal) {
                        const isoStr = AdvancedTable._parseImportedDateString(rawVal, true);
                        const ms = Date.parse(isoStr);
                        if (!isNaN(ms)) {
                            if (col.type === 'created_time') newRow.createdAt = ms;
                            else newRow.updatedAt = ms;
                        }
                    }
                    return;
                }

                if (col.type === 'autoincrement') {
                    if (rawVal) {
                        newRow.cells[col.id] = rawVal;
                        const digitsMatch = rawVal.match(/\d+/g);
                        if (digitsMatch) {
                            const parsedNum = parseInt(digitsMatch[digitsMatch.length - 1], 10);
                            if (!isNaN(parsedNum) && (!state.autoIncrementCounter || parsedNum >= state.autoIncrementCounter)) {
                                state.autoIncrementCounter = parsedNum + 1;
                            }
                        }
                    } else {
                        newRow.cells[col.id] = AdvancedTable.generateAutoIncrementValue(col, state);
                    }
                    return;
                }

                if (col.type === 'checkbox') {
                    const lower = rawVal.toLowerCase();
                    newRow.cells[col.id] = ['sì', 'si', 'yes', 'true', '1', 'v', '☑ sì'].includes(lower);
                } else if (col.type === 'number') {
                    const n = AdvancedTable._parseImportedNumber(rawVal);
                    newRow.cells[col.id] = isNaN(n) ? '' : n;
                } else if (col.type === 'date' || col.type === 'datetime') {
                    const isDateTime = col.type === 'datetime';
                    if (rawVal.includes('->') || rawVal.includes('➔')) {
                        const parts = rawVal.split(/->|➔/);
                        const start = AdvancedTable._parseImportedDateString(parts[0], isDateTime);
                        const end = AdvancedTable._parseImportedDateString(parts[1], isDateTime);
                        col.hasEndDate = true;
                        newRow.cells[col.id] = { start, end };
                    } else if (col.hasEndDate) {
                        newRow.cells[col.id] = { start: AdvancedTable._parseImportedDateString(rawVal, isDateTime), end: '' };
                    } else {
                        newRow.cells[col.id] = AdvancedTable._parseImportedDateString(rawVal, isDateTime);
                    }
                } else if (col.type === 'time') {
                    const tMatch = rawVal.match(/(\d{1,2}:\d{2})/);
                    newRow.cells[col.id] = tMatch ? tMatch[1].padStart(5, '0') : '';
                } else if (col.type === 'multi-select') {
                    if (!state.selectOptions[col.id]) state.selectOptions[col.id] = [];
                    let parts = [];
                    if (rawVal) {
                        if (rawVal.includes(' | ')) {
                            parts = rawVal.split(' | ').map(s => s.trim()).filter(Boolean);
                        } else if (state.selectOptions[col.id].some(opt => opt.toLowerCase() === rawVal.toLowerCase())) {
                            parts = [rawVal];
                        } else {
                            parts = rawVal.split(',').map(s => s.trim()).filter(Boolean);
                        }
                    }
                    newRow.cells[col.id] = parts;
                    parts.forEach(p => {
                        if (!state.selectOptions[col.id].includes(p)) state.selectOptions[col.id].push(p);
                    });
                } else if (col.type === 'select') {
                    newRow.cells[col.id] = rawVal;
                    if (rawVal) {
                        if (!state.selectOptions[col.id]) state.selectOptions[col.id] = [];
                        if (!state.selectOptions[col.id].includes(rawVal)) state.selectOptions[col.id].push(rawVal);
                    }
                } else if (col.type === 'relation') {
                    if (!rawVal || !b.relLookup || b.relLookup.size === 0) {
                        if (rawVal) unresolvedRelations.add(`${col.name}: ${rawVal}`);
                        newRow.cells[col.id] = [];
                    } else {
                        const exactMatches = b.relLookup.get(rawVal.toLowerCase());
                        if (exactMatches && exactMatches.length > 0) {
                            if (exactMatches.length > 1) ambiguousRelations.add(`${col.name}: ${rawVal}`);
                            newRow.cells[col.id] = [exactMatches[0]];
                        } else {
                            const tokens = (rawVal.includes(' | ') ? rawVal.split(' | ') : rawVal.split(','))
                                .map(s => s.trim())
                                .filter(Boolean);
                            const matchedIds = [];
                            tokens.forEach(tok => {
                                const matches = b.relLookup.get(tok.toLowerCase());
                                if (matches && matches.length > 0) {
                                    if (matches.length > 1) ambiguousRelations.add(`${col.name}: ${tok}`);
                                    if (!matchedIds.includes(matches[0])) matchedIds.push(matches[0]);
                                } else {
                                    unresolvedRelations.add(`${col.name}: ${tok}`);
                                }
                            });
                            newRow.cells[col.id] = col.singleRecord && matchedIds.length > 1 ? [matchedIds[0]] : matchedIds;
                        }
                    }
                } else if (col.type === 'note_link') {
                    if (rawVal) {
                        const matches = notesTitleMap.get(rawVal.toLowerCase());
                        if (matches && matches.length > 0) {
                            if (matches.length > 1) ambiguousNoteLinks.add(`${col.name}: ${rawVal}`);
                            const matchedNote = matches[0];
                            newRow.cells[col.id] = { noteId: matchedNote.id, title: matchedNote.title, anchor: null, refId: null };
                        } else {
                            unresolvedNoteLinks.add(`${col.name}: ${rawVal}`);
                            newRow.cells[col.id] = null;
                        }
                    } else {
                        newRow.cells[col.id] = null;
                    }
                } else {
                    newRow.cells[col.id] = rawTextVal;
                }
            });

            state.rows.push(newRow);
        });

        // Scudo prestazioni su import massivi
        if (state.rows.length > 100 && (!state.pageSize || state.pageSize > 25)) {
            state.pageSize = 25;
            state.currentPage = 1;
        }

        if (typeof AdvancedTable.invalidateRowIndex === 'function') {
            AdvancedTable.invalidateRowIndex(ctx.realTableId);
        }

        AdvancedTable.setState(ctx.realTableId, state);
        AdvancedTable.updateDependentViews(ctx.realTableId);
        updatedBacklinkTargets.forEach(tId => {
            if (tId !== ctx.realTableId) {
                AdvancedTable.updateDependentViews(tId);
            }
        });
        if (typeof AdvancedPivot !== 'undefined') AdvancedPivot.updateDependent(ctx.realTableId);
        Store.triggerAutoSave();

        const importedCount = ctx.parsedRows.length;
        AdvancedTable._pendingCsvImport = null;
        UI.closeDrawer();

        if (typeof UI !== 'undefined' && UI.showToast) {
            UI.showToast(I18n.t('adv_csv.import_success_toast', { count: importedCount }), "success");
        }

        const warnings = [];
        if (ambiguousRelations.size > 0) {
            const list = Array.from(ambiguousRelations);
            console.warn('[AdvancedTableCSV] Relazioni ambigue (più record omonimi):', list);
            warnings.push(`Relazioni ambigue (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
        }
        if (unresolvedRelations.size > 0) {
            const list = Array.from(unresolvedRelations);
            console.warn('[AdvancedTableCSV] Relazioni non risolte:', list);
            warnings.push(`Relazioni non risolte (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
        }
        if (ambiguousNoteLinks.size > 0) {
            const list = Array.from(ambiguousNoteLinks);
            console.warn('[AdvancedTableCSV] Link a nota ambigui (più note omonime):', list);
            warnings.push(`Link a nota ambigui (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
        }
        if (unresolvedNoteLinks.size > 0) {
            const list = Array.from(unresolvedNoteLinks);
            console.warn('[AdvancedTableCSV] Link a nota non trovati:', list);
            warnings.push(`Link a nota non trovati (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
        }
        if (warnings.length > 0) {
            alert(`Importazione completata con avvisi:\n\n${warnings.join('\n\n')}`);
        }
    }
});