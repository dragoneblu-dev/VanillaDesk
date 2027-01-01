/**
 * AdvancedTableRecord.js
 * Crea il Drawer a scorrimento laterale per visualizzare o editare un singolo Record.
 * Supporto al ricaricamento del DOM post Back-Navigation.
 * MULTI-SELECT: I valori (Tag) vengono ora sempre visualizzati in ordine alfabetico crescente.
 * La cella "Number" ora invia il dato in formato Float e non String.
 * Risoluzione corretta tramite il metodo del Core.
 * Rendering e navigazione della colonna 'note_link' (Collegamento a Nota).
 * Utilizzo universale di AdvancedTable.getFormatDisplayValue.
 * DUPLICATE RECORD (CLONE ROW): Pulsante icona 'Duplica Record' nel footer del drawer.
 * CONTEXT HEADER & BANNER: Intestazione drawer arricchita con il Titolo del Database di appartenenza
 * e banner informativo esplicito quando si visualizza un record collegato proveniente da un'altra tabella.
 * RECORD BUTTON MACRO: Rendering nativo del pulsante interattivo eseguibile per colonne di tipo 'button'.
 * COLUMN COMMENT ICON: Visualizzazione dell'icona info con tooltip esplicativo del solo commento (senza ripetere il nome del campo).
 * isReadOnlyForced scatta unicamente se si consulta un record esterno da altra tabella;
 * il footer delle azioni relazionali (Scollega Record) rimane sempre accessibile in Edit Mode.
 * DEFAULT COLOR: Allineamento colore pulsanti macro su #2563eb per coerenza con la palette selezionabile.
 * EMPTY BUTTON LABEL: Supporto per pulsanti senza testo (solo icona) se buttonLabel è vuoto.
 * Delega completa alle classi di layout in advanced-table.css.
 * SMART SPARSE PROPERTIES (SYS_PROPERTIES_DB): Nelle proprietà di pagina, mostra in cima i soli campi valorizzati
 * (+ i Tag) e raccoglie tutti i campi non compilati nell'accordion ripiegabile in fondo.
 * SHIFT+ENTER CONVERSION: Shift+Invio su campo monoriga converte al volo in textarea multilinea inserendo \n
 * con disinnesco del blur-race. Ctrl+Invio delegato in modo centralizzato al Drawer globale.
 * CHECKBOX ICON ONLY: Rimossa la dicitura 'Sì' / 'No' in modalità sola visualizzazione.
 * AUTOINCREMENT: Visualizzazione non editabile per colonna autoincrement.
 * L'attributo id="drawer-prop-${col.id}" rimane sempre presente sulla label
 * sia in modalità modifica che in sola lettura, condizionando unicamente gli handler interattivi (onclick e title).
 * SIMBOLO/UNITÀ NUMERICA: Visualizzazione del simbolo (%, €, $) anche nel Dettaglio Record in modalità modifica.
 * FEAT BUTTON COMMENT: Tooltip custom unificato con commento utente e azione tra parentesi quadre.
 * FIX TOOLTIP CONTRAST: Utilizzo di var(--tooltip-text-secondary) nel tooltip dei commenti colonna.
 * FEAT ADAPTIVE DATE RANGE: Range date/datetime in wrapper .adv-date-range-wrap (1 riga con ➔ se c'è spazio, 2 righe da:/a: se stretto) sia in modifica che in sola lettura, preservando stile compatto su .modern-input.
 * FIX TEXTAREA HEIGHT & INSTANT MULTILINE PROMOTION: Conservazione delle altezze manuali delle textarea fino alla
 * chiusura del drawer (_recordTextareaHeights) e promozione immediata in-place da <input> a <textarea> su
 * overflow orizzontale, >50 caratteri o \n (_recordPromotedTextKeys).
 */

Object.assign(AdvancedTable, {
    activeRecordId: null,
    activeTableId: null,
    _recordTextareaHeights: {},
    _recordPromotedTextKeys: new Set(),

    _promoteRecordInputToTextarea: (inputEl, tableId, rowId, colId, overrideVal = null, caretStart = null, caretEnd = null) => {
        if (!inputEl || !inputEl.parentNode) return null;

        const val = overrideVal !== null ? overrideVal : (inputEl.value || '');
        const start = caretStart !== null ? caretStart : (inputEl.selectionStart !== null ? inputEl.selectionStart : val.length);
        const end = caretEnd !== null ? caretEnd : (inputEl.selectionEnd !== null ? inputEl.selectionEnd : start);

        const taKey = `${tableId}_${rowId}_${colId}`;
        const taId = `rec_ta_${taKey}`;
        const isVeryLong = val.length > 250 || (val.match(/\n/g) || []).length > 4;
        const targetHeight = isVeryLong ? '160px' : '90px';
        const savedHeight = AdvancedTable._recordTextareaHeights && AdvancedTable._recordTextareaHeights[taKey];

        // Disinnesca onblur dell'input per evitare salvataggi doppi o sovrascritture durante la sostituzione DOM
        inputEl._skipBlur = true;
        if (AdvancedTable._recordPromotedTextKeys) {
            AdvancedTable._recordPromotedTextKeys.add(taKey);
        }

        const ta = document.createElement('textarea');
        ta.className = 'modern-input';
        ta.id = taId;
        ta.style.margin = '0';
        ta.style.width = '100%';
        ta.style.boxSizing = 'border-box';
        ta.style.textAlign = 'left';
        ta.style.resize = 'vertical';
        if (savedHeight) {
            ta.style.height = savedHeight;
            ta.style.minHeight = '60px';
        } else {
            ta.style.minHeight = targetHeight;
        }
        ta.value = val;
        ta.onblur = function() {
            if (!this._skipBlur) {
                AdvancedTable.updateData(tableId, rowId, colId, this.value);
            }
        };

        const rowLayout = inputEl.closest('.adv-cell-layout');
        if (rowLayout) {
            rowLayout.classList.add('adv-cell-layout-long');
        }

        inputEl.parentNode.replaceChild(ta, inputEl);
        ta.focus();
        try {
            ta.setSelectionRange(start, end);
        } catch (_) {}
        return ta;
    },

    handleRecordTextInputPromote: (inputEl, tableId, rowId, colId) => {
        if (!inputEl || inputEl._skipBlur) return;
        const val = inputEl.value || '';
        const shouldPromote = val.length > 50 || val.includes('\n') || (inputEl.clientWidth > 0 && inputEl.scrollWidth > inputEl.clientWidth + 2);
        if (shouldPromote) {
            AdvancedTable._promoteRecordInputToTextarea(inputEl, tableId, rowId, colId);
        }
    },

    handleRecordTextInputKeydown: async (e, tableId, rowId, colId, inputEl, relationCtx = null) => {
        // SHIFT + INVIO: Converte istantaneamente da campo monoriga a textarea multilinea inserendo \n
        if (e.shiftKey && e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();

            const start = inputEl.selectionStart !== null ? inputEl.selectionStart : inputEl.value.length;
            const end = inputEl.selectionEnd !== null ? inputEl.selectionEnd : start;
            const curVal = inputEl.value || '';
            const newText = curVal.substring(0, start) + '\n' + curVal.substring(end);
            const newPos = start + 1;

            AdvancedTable._promoteRecordInputToTextarea(inputEl, tableId, rowId, colId, newText, newPos, newPos);
            return;
        }

        // INVIO SEMPLICE: Conferma il valore togliendo il focus (scatena onblur)
        if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey) {
            e.preventDefault();
            inputEl.blur();
        }
    },

    openRecordView: (tableId, rowId, relationCtx = null, isClonedCopy = false) => {
        let state = null;
        let isReadOnlyForced = false;
        
        const isSysDB = tableId === 'SYS_PROPERTIES_DB';
        const isWorkflowStudio = typeof WorkflowApp !== 'undefined' && WorkflowApp.currentDbId === tableId;

        const wrapper = document.getElementById(tableId);
        if (wrapper) {
            state = AdvancedTable.getState(tableId);
        } else if (isWorkflowStudio) {
            state = AdvancedTable.getState(tableId) || WorkflowApp.currentDbState;
            if (WorkflowApp.layout && WorkflowApp.layout.locked) {
                isReadOnlyForced = true;
            }
        } else {
            state = AdvancedTable.getTableState(tableId);
            // Forza la sola lettura dei campi unicamente se si sta consultando un record esterno proveniente da un'altra tabella
            if (!isSysDB && relationCtx && relationCtx.srcTable && relationCtx.srcTable !== tableId) {
                isReadOnlyForced = true;
            }
        }

        if (!state && AppState.databases) {
            const realId = AdvancedTable._resolveSourceId(tableId);
            state = AppState.databases[realId] || AppState.databases[tableId];
        }

        if (!state) {
            alert(I18n.t('adv_col_menu.target_db_missing'));
            return;
        }

        // Calcolo reale dei campi nascosti nella VISTA corrente 
        let viewId = 'table';
        if (state.viewType === 'board') viewId = 'board_' + state.boardGroupBy;
        else if (state.viewType === 'calendar') viewId = 'calendar_' + state.calendarDateCol;
        else if (state.viewType === 'timeline') viewId = 'timeline_' + state.timelineDateCol;
        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols : [];

        let row = state.rows.find(r => r.id === rowId);
        if (!row && state.isPivot) {
            const srcState = AdvancedTable.getTableState(state.sourceTableId);
            if (srcState) row = srcState.rows.find(r => r.id === rowId);
        }
        if (!row && state.isLinkedView) {
            const srcState = AdvancedTable.getTableState(state.sourceTableId);
            if (srcState) row = srcState.rows.find(r => r.id === rowId);
        }
        
        if (!row) {
            console.error(`[DEBUG] Il record ${rowId} non esiste all'interno del database ${tableId}.`);
            return;
        }

        // Conservazione delle altezze manuali delle textarea finché il drawer resta aperto; reset alla riapertura
        const drawerEl = document.getElementById('advGlobalDrawer');
        const isDrawerOpen = !!(drawerEl && drawerEl.classList.contains('open'));
        if (!isDrawerOpen) {
            AdvancedTable._recordTextareaHeights = {};
            AdvancedTable._recordPromotedTextKeys = new Set();
        } else {
            const drawerBodyEl = document.getElementById('advDrawerBody');
            if (drawerBodyEl) {
                drawerBodyEl.querySelectorAll('textarea[id^="rec_ta_"]').forEach(ta => {
                    if (ta.style && ta.style.height) {
                        const key = ta.id.slice('rec_ta_'.length);
                        AdvancedTable._recordTextareaHeights[key] = ta.style.height;
                    }
                });
            }
        }

        // Memoria dello stato dell'accordion prima del ridisegno
        const existingAccordion = document.querySelector('.adv-hidden-fields-details');
        const wasAccordionOpen = existingAccordion ? existingAccordion.hasAttribute('open') : false;

        AdvancedTable.activeRecordId = rowId;
        AdvancedTable.activeTableId = tableId;

        let vRow = AdvancedTable.buildVirtualRow(tableId, row, state);
        const isEdit = isWorkflowStudio
            ? (!WorkflowApp.layout.locked && !state.isPivot)
            : (AppState.isEditMode && !isReadOnlyForced && !state.isPivot);
        const pointerEvent = !isEdit ? 'pointer-events: auto; cursor: pointer;' : '';

        let html = '<div style="display:flex; flex-direction:column; gap:10px; width:100%;">';

        // BANNER CONTESTUALE QUANDO IL RECORD PROVIENE DA UN ALTRO DATABASE COLLEGATO
        if (relationCtx && relationCtx.srcTable && relationCtx.srcTable !== tableId) {
            const realSrcId = AdvancedTable._resolveSourceId(relationCtx.srcTable);
            const srcDbState = AdvancedTable.getState(realSrcId);
            const srcDbName = srcDbState ? srcDbState.title : I18n.t('editor.database');
            const targetDbName = state.title || I18n.t('editor.database');

            const bannerText = I18n.t('adv_record.external_nav_banner', { targetDb: UI.escapeHTML(targetDbName), srcDb: UI.escapeHTML(srcDbName) });

            html += `
                <div style="background: var(--accent-soft-bg); border: 1px solid var(--accent-soft-border); border-radius: 6px; padding: 10px 14px; margin-bottom: 5px; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <div style="font-size: 0.82rem; color: var(--text-primary); line-height: 1.45;">
                        <span style="color: var(--accent-color); font-weight: bold; margin-right: 4px;">🔗</span>
                        ${bannerText}
                    </div>
                    <button class="btn" style="padding: 3px 8px; font-size: 0.75rem; flex-shrink: 0;" onclick="UI.closeDrawer(); setTimeout(() => UI.jumpToWidget('${tableId}'), 100);" title="Vai a questo database">
                        Vai a DB ↗
                    </button>
                </div>
            `;
        }

        // BANNER CONTESTUALE DI CONFERMA CLONAZIONE
        if (isClonedCopy) {
            html += `
                <div style="background: var(--accent-soft-bg); border: 1px solid var(--accent-color); border-radius: 6px; padding: 10px 14px; margin-bottom: 5px; display: flex; align-items: center; justify-content: space-between; gap: 8px;">
                    <div style="display: flex; align-items: center; gap: 8px; font-size: 0.85rem; color: var(--accent-color); font-weight: bold;">
                        <span style="display: inline-flex;">${typeof Icons !== 'undefined' ? Icons.checkCircle : '✓'}</span>
                        <span>Record duplicato con successo! Stai visualizzando la copia creata.</span>
                    </div>
                </div>
            `;
        }

        // Helper per verificare se un valore è vuoto o non valorizzato
        const isValueEmpty = (v) => {
            if (v === '' || v === null || v === undefined) return true;
            if (Array.isArray(v)) return v.length === 0;
            if (typeof v === 'object') {
                if (v.start || v.end) return false;
                if (v.noteId || v.title) return false;
                return Object.keys(v).length === 0;
            }
            return false;
        };

        // Funzione helper isolata per renderizzare una singola riga di campo sfruttando le classi CSS
        const renderFieldRowHTML = (col, isSecondaryGroup) => {
            const isBacklink = col.type === 'relation_backlink';
            const isSysNoteLink = isSysDB && col.id === 'sys_c_note';
            const isAutoincrement = col.type === 'autoincrement';
            
            let val = vRow.virtualCells[col.id];
            let displayVal = '';

            const isCellEdit = isEdit && !isBacklink && !isSysNoteLink && !isAutoincrement;
            const taKey = `${tableId}_${rowId}_${col.id}`;
            const isPromotedText = col.type === 'text' && AdvancedTable._recordPromotedTextKeys && AdvancedTable._recordPromotedTextKeys.has(taKey);

            // GESTIONE CAMPO ID AUTO-INCREMENTALE
            if (isAutoincrement) {
                const safeVal = UI.escapeHTML(String(val || ''));
                displayVal = `<div style="text-align:right; font-family:var(--font-mono, monospace); font-weight:bold; color:var(--text-primary); opacity:0.85;">${safeVal}</div>`;
            }
            // GESTIONE CAMPO PULSANTE MACRO
            else if (col.type === 'button') {
                const hasCustomLabel = col.buttonLabel !== undefined && col.buttonLabel !== null;
                const btnLabel = (hasCustomLabel ? col.buttonLabel : (col.name || '')).replace(/"/g, '&quot;');
                const btnColor = col.buttonColor || '#2563eb';
                const btnIcon = col.buttonIcon || Icons.play;
                const rawComment = (col.buttonComment || '').trim();
                const safeActionLabel = UI.escapeHTML(I18n.t('adv_cell.execute_action'));
                const tooltipAttr = rawComment
                    ? `data-tooltip="${UI.escapeHTML(rawComment).replace(/\n/g, '<br>')}<span style='opacity:0.6; font-size:0.75rem; margin-top:4px; display:block;'>[ ${safeActionLabel} ]</span>"`
                    : `title="${safeActionLabel}"`;
                const actionCall = `onclick="event.stopPropagation(); AdvancedTable.runCellMacro('${tableId}', '${rowId}', '${col.id}');"`;

                displayVal = `
                    <div style="display:flex; justify-content:flex-end; width:100%;">
                        <button class="btn action-btn-run" style="background-color:${btnColor}; border-color:${btnColor}; color:white; padding:6px 14px; font-size:0.85rem; font-weight:500; cursor:pointer; display:inline-flex; align-items:center; gap:6px; box-shadow:0 2px 4px rgba(0,0,0,0.1); transition: transform 0.1s, filter 0.1s;" ${actionCall} ${tooltipAttr} onmousedown="this.style.transform='scale(0.95)'" onmouseup="this.style.transform='scale(1)'" onmouseleave="this.style.transform='scale(1)'">
                            <span style="display:inline-flex; flex-shrink:0; pointer-events:none;">${btnIcon}</span>
                            ${btnLabel ? `<span>${btnLabel}</span>` : ''}
                        </button>
                    </div>
                `;
            } else if (isCellEdit) {
                if (col.type === 'created_time') {
                    displayVal = `<span style="opacity:0.6; font-family:monospace; font-size:0.9rem;">${AdvancedTable.formatTime(row.createdAt)}</span>`;
                }
                else if (col.type === 'last_edited_time') {
                    displayVal = `<span style="opacity:0.6; font-family:monospace; font-size:0.9rem;">${AdvancedTable.formatTime(row.updatedAt)}</span>`;
                }
                else if (col.type === 'formula' || col.type === 'rollup') {
                    let displayValToUse = AdvancedTable.getFormatDisplayValue(col, val);
                    displayVal = `<span style="opacity:0.6; font-family:monospace; font-size:0.9rem;">${displayValToUse || '-'}</span>`;
                }
                else if (col.type === 'checkbox') {
                    displayVal = `<input type="checkbox" ${val ? 'checked' : ''} style="transform: scale(1.2); cursor:pointer;" onchange="AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', this.checked); AdvancedTable.openRecordView('${tableId}', '${rowId}', ${relationCtx ? JSON.stringify(relationCtx) : 'null'});">`;
                }
                else if (col.type === 'date' || col.type === 'datetime' || col.type === 'time') {
                    const inputType = col.type === 'datetime' ? 'datetime-local' : col.type === 'date' ? 'date' : 'time';

                    if (col.hasEndDate && col.type !== 'time') {
                        let startVal = val && typeof val === 'object' ? val.start : (val || '');
                        let endVal = val && typeof val === 'object' ? val.end : '';
                        
                        if (inputType === 'datetime-local') {
                            if (startVal && startVal.length === 10) startVal += 'T00:00';
                            if (endVal && endVal.length === 10) endVal += 'T00:00';
                        }
                        
                        displayVal = `
                            <div class="adv-date-range-wrap is-${col.type} is-edit">
                                <div class="adv-date-range-inner">
                                    <div class="adv-date-ro-row adv-date-edit-row">
                                        <span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_from')}</span>
                                        <input type="${inputType}" value="${startVal}" class="modern-input adv-range-input" style="flex:1; padding:2px; font-size:0.8rem; background:rgba(0,0,0,0.02); min-width:0;" onkeydown="if(event.key==='Enter' && !event.ctrlKey && !event.metaKey){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateDateRange('${tableId}', '${row.id}', '${col.id}', this.value, 'start')">
                                    </div>
                                    <span class="adv-date-range-arrow">➔</span>
                                    <div class="adv-date-ro-row adv-date-edit-row">
                                        <span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_to')}</span>
                                        <input type="${inputType}" value="${endVal}" class="modern-input adv-range-input" style="flex:1; padding:2px; font-size:0.8rem; background:rgba(0,0,0,0.02); min-width:0;" onkeydown="if(event.key==='Enter' && !event.ctrlKey && !event.metaKey){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateDateRange('${tableId}', '${row.id}', '${col.id}', this.value, 'end')">
                                    </div>
                                </div>
                            </div>
                        `;
                    } else {
                        let singleVal = val && typeof val === 'object' ? val.start : (val || '');
                        if (inputType === 'datetime-local' && singleVal && singleVal.length === 10) singleVal += 'T00:00';
                        displayVal = `<input type="${inputType}" value="${singleVal}" class="modern-input" style="margin:0; text-align:right;" onkeydown="if(event.key==='Enter' && !event.ctrlKey && !event.metaKey){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', this.value)">`;
                    }
                }
                else if (col.type === 'number') {
                    const rawVal = val !== null && val !== undefined ? val : '';
                    const formattedVal = AdvancedTable.formatDecimal(rawVal, col.decimals);
                    const hasVal = formattedVal !== '' && formattedVal !== null && formattedVal !== undefined;
                    const decAttr = col.decimals !== undefined ? col.decimals : 'default';
                    const unitSymbol = col.numberUnit || '';
                    const unitClass = unitSymbol === '%' ? 'adv-number-unit is-compact' : 'adv-number-unit';
                    const unitSpan = unitSymbol
                        ? `<span class="${unitClass} ${hasVal ? '' : 'is-empty'}">${unitSymbol}</span>`
                        : '';
                    
                    const blurScript = `let v = this.value.trim(); let n = v === '' ? '' : parseFloat(v.replace(',', '.')); n = isNaN(n) ? '' : n; this.setAttribute('data-raw-value', n); this.type='text'; this.value=AdvancedTable.formatDecimal(n, this.getAttribute('data-decimals')); const u=this.parentElement.querySelector('.adv-number-unit'); if(u){ if(this.value!=='') u.classList.remove('is-empty'); else u.classList.add('is-empty'); } AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', n);`;

                    displayVal = `
                        <div class="adv-cell-number">
                            <input type="text" 
                                   value="${formattedVal}" 
                                   data-raw-value="${rawVal}" 
                                   data-decimals="${decAttr}" 
                                   class="modern-input adv-number-input" 
                                   style="margin:0; text-align:right;" 
                                   onfocus="if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true); this.type='number'; this.value=this.getAttribute('data-raw-value');" 
                                   onkeydown="if(event.key==='Enter' && !event.ctrlKey && !event.metaKey){event.preventDefault(); this.blur();}"
                                   onblur="${blurScript}">
                            ${unitSpan}
                        </div>
                    `;
                }
                else if (col.type === 'select' || col.type === 'multi-select') {
                    let content = '';
                    let vals = Array.isArray(val) ? [...val] : (val ? [val] : []);
                    
                    if (col.type === 'multi-select' && vals.length > 0) {
                        vals.sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'}));
                    }

                    if (vals.length > 0) {
                        vals.forEach(v => {
                            let colorClass = state.selectColors && state.selectColors[col.id] && state.selectColors[col.id][v] ? state.selectColors[col.id][v] : '';
                            content += `<span class="adv-select-pill ${colorClass}" style="margin-right:4px;">${v}</span>`;
                        });
                    } else {
                        content = `<span class="adv-select-empty" style="color:var(--text-secondary);">${I18n.t('adv_record.click_to_select')}</span>`;
                    }
                    const cellId = `adv-sel-rec-${tableId}-${rowId}-${col.id}`;
                    displayVal = `<div id="${cellId}" class="adv-select-container" style="justify-content:flex-end; padding:6px; border:1px dashed var(--border-color); border-radius:4px; min-width:150px; cursor:pointer;" onclick="AdvancedTable.openSelectMenu(event, '${tableId}', '${rowId}', '${col.id}')">${content}</div>`;
                }
                else if (col.type === 'note_link') {
                    let linkObj = null;
                    if (val && typeof val === 'object') linkObj = val;
                    else if (val && typeof val === 'string') {
                        try { linkObj = JSON.parse(val); } catch(e) { linkObj = { noteId: val }; }
                    }

                    let noteTitle = '';
                    let targetNote = null;
                    if (linkObj && linkObj.noteId) {
                        targetNote = typeof Store !== 'undefined' ? Store.getNote(linkObj.noteId) : null;
                        if (targetNote && !targetNote.deletedAt) {
                            noteTitle = linkObj.anchor ? `${targetNote.title} > ${linkObj.anchor}` : (targetNote.title || I18n.t('editor.untitled'));
                        } else if (targetNote && targetNote.deletedAt) {
                            noteTitle = 'Nota nel Cestino';
                        } else {
                            noteTitle = linkObj.title || 'Nota Mancante';
                        }
                    }

                    if (noteTitle) {
                        const safeTitle = UI.escapeHTML(noteTitle);
                        const clickNav = `onclick="event.stopPropagation(); UI.closeDrawer(); setTimeout(() => UI.selectNote('${linkObj.noteId}', ${linkObj.anchor ? `'${linkObj.anchor.replace(/'/g, "\\'")}'` : 'null'}, ${linkObj.refId ? `'${linkObj.refId}'` : 'null'}), 100);"`;
                        displayVal = `
                            <div style="display:flex; align-items:center; gap:6px; justify-content:flex-end; width:100%;">
                                <a class="internal-link" style="cursor:pointer;" ${clickNav}>${safeTitle}</a>
                                <button class="btn" style="padding:2px 8px; font-size:0.75rem;" onclick="event.stopPropagation(); AdvancedTable.openNoteLinkSelector(event, '${tableId}', '${rowId}', '${col.id}')">${Icons.edit} ${I18n.t('adv_record.change_link')}</button>
                                <button class="adv-icon-btn danger" style="padding:2px 6px;" title="${I18n.t('common.delete')}" onclick="event.stopPropagation(); AdvancedTable.clearNoteLink(event, '${tableId}', '${rowId}', '${col.id}')">${Icons.close}</button>
                            </div>
                        `;
                    } else {
                        displayVal = `
                            <button class="btn" style="padding:4px 10px; font-size:0.8rem; border:1px dashed var(--accent-color); color:var(--accent-color);" onclick="event.stopPropagation(); AdvancedTable.openNoteLinkSelector(event, '${tableId}', '${rowId}', '${col.id}')">
                                <span style="display:inline-flex; align-items:center; gap:4px;">${Icons.link} ${I18n.t('adv_record.select_note_btn')}</span>
                            </button>
                        `;
                    }
                }
                else if (col.type === 'relation') {
                    const targetDbId = col.targetTableId;
                    const details = AdvancedTable.resolveRelationDetails(col, val, state._renderCache || {});
                    let pills = '';
                    
                    if (details.length > 0) {
                        const ctxStr = `{srcTable: '${tableId}', srcRow: '${rowId}', srcCol: '${col.id}', isBacklink: false}`;
                        details.forEach(rel => {
                            if (rel.name === 'Orfano') {
                                pills += `<span class="adv-select-pill hl-c10">${I18n.t('adv_record.orphan_badge')}</span>`;
                            } else {
                                pills += `<span class="adv-select-pill default-color" style="margin-right:4px;" onclick="event.stopPropagation(); UI.closeDrawer(); setTimeout(() => AdvancedTable.openRecordView('${targetDbId}', '${rel.id}', ${ctxStr}), 100)">${UI.escapeHTML(rel.name)} <span style="margin-left:4px;">${Icons.recordView}</span></span>`;
                            }
                        });
                    } else {
                        pills = `<span class="adv-select-empty" style="color:var(--text-secondary);">${I18n.t('adv_record.click_to_select')}</span>`;
                    }
                    
                    const clickEvent = `onclick="AdvancedTable.openRelationSelector(event, '${tableId}', '${rowId}', '${col.id}')"`;
                    displayVal = `<div class="adv-select-container" style="justify-content:flex-end; padding:6px; border:1px dashed var(--border-color); border-radius:4px; min-width:150px; cursor:pointer;" ${clickEvent}>${pills}</div>`;
                }
                else if (col.type === 'record_note') {
                    const hasNote = val && val.trim() !== '';
                    let noteObj = hasNote ? Store.getNote(val) : null;
                    if (noteObj && noteObj.deletedAt) noteObj = null;
                    
                    const isAttached = !!noteObj;
                    const noteTitle = isAttached ? (noteObj.title || I18n.t('editor.untitled')) : I18n.t('adv_record.no_page');
                    const btnStyle = isAttached ? 'color: var(--record-color, #10b981); font-weight: bold; background: var(--record-bg, rgba(16, 185, 129, 0.1)); border-color: var(--record-color, #10b981);' : 'color: var(--text-secondary); opacity: 0.7;';
                    displayVal = `<button class="btn" style="padding: 4px 10px; border: 1px solid var(--border-color); width: 100%; justify-content: flex-end; ${btnStyle}" onclick="UI.closeDrawer(); setTimeout(() => AdvancedTable.openRecordNote('${tableId}', '${row.id}', '${col.id}'), 50);">
                                    <span style="display:inline-flex; align-items:center; gap:5px;">${Icons.recordPage} ${noteTitle}</span>
                                  </button>`;
                }
                else if (col.type === 'url') {
                    const safeVal = (val || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    displayVal = `<input type="text" value="${safeVal}" class="modern-input" style="margin:0; text-align:right;" onkeydown="if(event.key==='Enter' && !event.ctrlKey && !event.metaKey){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', this.value)">`;
                }
                else if (col.type === 'text') {
                    const isMultiline = (val && (val.length > 50 || val.includes('\n'))) || isPromotedText;
                    
                    if (isMultiline) {
                        const isVeryLong = val && (val.length > 250 || (val.match(/\n/g) || []).length > 4);
                        const targetHeight = isVeryLong ? '160px' : '90px';
                        const savedHeight = AdvancedTable._recordTextareaHeights && AdvancedTable._recordTextareaHeights[taKey];
                        const heightStyle = savedHeight
                            ? `height:${savedHeight}; min-height:60px;`
                            : `min-height:${targetHeight};`;
                        const safeVal = (val || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                        const taId = `rec_ta_${taKey}`;

                        displayVal = `
                            <textarea class="modern-input" id="${taId}" 
                                      style="margin:0; width:100%; box-sizing:border-box; ${heightStyle} text-align:left; resize:vertical;" 
                                      onblur="if(!this._skipBlur) { AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', this.value); }">${safeVal}</textarea>
                        `;
                    } else {
                        const safeVal = (val || '').replace(/"/g, '&quot;');
                        const ctxParam = relationCtx ? JSON.stringify(relationCtx).replace(/"/g, '&quot;') : 'null';

                        displayVal = `
                            <input type="text" value="${safeVal}" class="modern-input" style="margin:0; text-align:right;" 
                                   oninput="AdvancedTable.handleRecordTextInputPromote(this, '${tableId}', '${rowId}', '${col.id}')"
                                   onkeydown="AdvancedTable.handleRecordTextInputKeydown(event, '${tableId}', '${rowId}', '${col.id}', this, ${ctxParam})" 
                                   onblur="if(!this._skipBlur) { AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', this.value); }">
                        `;
                    }
                }
                else {
                    const safeVal = (val || '').replace(/"/g, '&quot;');
                    displayVal = `<input type="text" value="${safeVal}" class="modern-input" style="margin:0; text-align:right;" onkeydown="if(event.key==='Enter' && !event.ctrlKey && !event.metaKey){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateData('${tableId}', '${rowId}', '${col.id}', this.value)">`;
                }
            } else {
                
                if (isBacklink) {
                    const readOnlyTip = `title="Valore calcolato in automatico. Modificabile solo dal database origine." style="cursor:help;"`;
                    
                    if (col.backlinkDisplay === 'count') {
                        displayVal = `<div class="adv-select-container" style="justify-content:flex-end;" ${readOnlyTip}>
                                    <span class="adv-select-pill default-color" style="font-family:monospace; padding:2px 8px;">${val || 0}</span>
                                </div>`;
                    } else if (col.backlinkDisplay === 'property') {
                        displayVal = `<div style="text-align:right; white-space:pre-wrap; word-break:break-word; width:100%; box-sizing:border-box; font-size:0.9em;" ${readOnlyTip}>${val || `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`}</div>`;
                    } else {
                        const targetDbId = col.linkedTableId;
                        const details = AdvancedTable.resolveRelationDetails(col, val, state._renderCache || {});
                        
                        if (details.length > 0) {
                            displayVal = `<div style="display:flex; gap:4px; justify-content:flex-end; flex-wrap:wrap;" ${readOnlyTip}>`;
                            const ctxStr = `{srcTable: '${tableId}', srcRow: '${rowId}', srcCol: '${col.id}', isBacklink: true}`;

                            details.forEach(rel => {
                                if (rel.name === 'Orfano') {
                                    displayVal += `<span class="adv-select-pill hl-c10">${I18n.t('adv_record.orphan_badge')}</span>`;
                                } else {
                                    displayVal += `<span class="adv-select-pill default-color" style="margin:0; pointer-events:auto; cursor:pointer;" onclick="event.stopPropagation(); UI.closeDrawer(); setTimeout(() => AdvancedTable.openRecordView('${targetDbId}', '${rel.id}', ${ctxStr}), 100)">${UI.escapeHTML(rel.name)} <span style="margin-left:4px;">${Icons.recordView}</span></span>`;
                                }
                            });
                            displayVal += `</div>`;
                        } else {
                            displayVal = `<span class="adv-select-empty" style="float:right;" ${readOnlyTip}>${I18n.t('adv_record.empty_placeholder')}</span>`;
                        }
                    }
                } 
                else if (col.type === 'note_link') {
                    let linkObj = null;
                    if (val && typeof val === 'object') linkObj = val;
                    else if (val && typeof val === 'string') {
                        try { linkObj = JSON.parse(val); } catch(e) { linkObj = { noteId: val }; }
                    }

                    let noteTitle = '';
                    let targetNote = null;
                    if (linkObj && linkObj.noteId) {
                        targetNote = typeof Store !== 'undefined' ? Store.getNote(linkObj.noteId) : null;
                        if (targetNote && !targetNote.deletedAt) {
                            noteTitle = linkObj.anchor ? `${targetNote.title} > ${linkObj.anchor}` : (targetNote.title || I18n.t('editor.untitled'));
                        } else if (targetNote && targetNote.deletedAt) {
                            noteTitle = 'Nota nel Cestino';
                        } else {
                            noteTitle = linkObj.title || 'Nota Mancante';
                        }
                    }

                    if (noteTitle) {
                        const safeTitle = UI.escapeHTML(noteTitle);
                        const clickNav = `onclick="event.stopPropagation(); UI.closeDrawer(); setTimeout(() => UI.selectNote('${linkObj.noteId}', ${linkObj.anchor ? `'${linkObj.anchor.replace(/'/g, "\\'")}'` : 'null'}, ${linkObj.refId ? `'${linkObj.refId}'` : 'null'}), 100);"`;
                        displayVal = `<div style="display:flex; justify-content:flex-end;"><a class="internal-link" style="cursor:pointer; ${pointerEvent}" ${clickNav}>${safeTitle}</a></div>`;
                    } else {
                        displayVal = `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`;
                    }
                }
                else if (col.type === 'relation') {
                    const targetDbId = col.targetTableId;
                    const details = AdvancedTable.resolveRelationDetails(col, val, state._renderCache || {});
                    
                    if (details.length > 0) {
                        displayVal = `<div style="display:flex; gap:4px; justify-content:flex-end; flex-wrap:wrap;">`;
                        const ctxStr = `{srcTable: '${tableId}', srcRow: '${rowId}', srcCol: '${col.id}', isBacklink: false}`;

                        details.forEach(rel => {
                            if (rel.name === 'Orfano') {
                                displayVal += `<span class="adv-select-pill hl-c10">${I18n.t('adv_record.orphan_badge')}</span>`;
                            } else {
                                displayVal += `<span class="adv-select-pill default-color" style="margin:0; pointer-events:auto; cursor:pointer;" onclick="event.stopPropagation(); UI.closeDrawer(); setTimeout(() => AdvancedTable.openRecordView('${targetDbId}', '${rel.id}', ${ctxStr}), 100)">${UI.escapeHTML(rel.name)} <span style="margin-left:4px;">${Icons.recordView}</span></span>`;
                            }
                        });
                        displayVal += `</div>`;
                    } else {
                        displayVal = `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`;
                    }
                }
                else if (col.type === 'record_note') {
                    const hasNote = val && val.trim() !== '';
                    let noteObj = hasNote ? Store.getNote(val) : null;
                    if (noteObj && noteObj.deletedAt) noteObj = null;
                    
                    const isAttached = !!noteObj;
                    const noteTitle = isAttached ? (noteObj.title || I18n.t('editor.untitled')) : I18n.t('adv_record.no_page');
                    
                    const jumpAction = isSysDB ? '' : `setTimeout(() => UI.jumpToWidget('${tableId}'), 50);`;
                    
                    if (isAttached) {
                        displayVal = `<span style="color:var(--record-color, #10b981); font-weight:bold; ${pointerEvent}" onclick="event.stopPropagation(); UI.closeDrawer(); ${jumpAction} setTimeout(() => UI.selectNote('${val}'), 100);"><span style="display:inline-flex; vertical-align:middle; gap:5px; margin-right:5px;">${Icons.recordPage}</span>${noteTitle}</span>`;
                    } else {
                        displayVal = `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.no_page')}</span>`;
                    }
                } 
                else {
                    if (col.type === 'created_time') displayVal = `<div style="text-align:right;">${AdvancedTable.formatTime(row.createdAt)}</div>`;
                    else if (col.type === 'last_edited_time') displayVal = `<div style="text-align:right;">${AdvancedTable.formatTime(row.updatedAt)}</div>`;
                    else if (col.type === 'checkbox') {
                        // In sola lettura: solo icona verde se spuntato, solo icona grigia se vuoto (senza scritta Sì/No)
                        displayVal = `<div style="text-align:right; display:flex; justify-content:flex-end;">${val ? `<span style="display:inline-flex; align-items:center; color:var(--accent-color);">${Icons.checkSquare}</span>` : `<span style="display:inline-flex; align-items:center; color:var(--text-secondary);">${Icons.square}</span>`}</div>`;
                    }
                    else if (col.type === 'date' || col.type === 'datetime') {
                        if (col.hasEndDate && val && typeof val === 'object') {
                            let sDisp = val.start || '?'; let eDisp = val.end || '?';
                            if (val.start && col.type === 'datetime') sDisp = val.start.replace('T', ' ');
                            if (val.end && col.type === 'datetime') eDisp = val.end.replace('T', ' ');
                            displayVal = `<div class="adv-date-range-wrap is-${col.type} is-ro">
                                            <div class="adv-date-range-inner">
                                                <div class="adv-date-ro-row"><span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_from')}</span><span>${sDisp}</span></div>
                                                <span class="adv-date-range-arrow">➔</span>
                                                <div class="adv-date-ro-row"><span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_to')}</span><span>${eDisp}</span></div>
                                            </div>
                                          </div>`;
                        } else {
                            displayVal = `<div style="text-align:right;">${val && typeof val === 'object' ? val.start : (val || '')}</div>`;
                        }
                    }
                    else if (col.type === 'select' || col.type === 'multi-select') {
                        let vals = Array.isArray(val) ? [...val] : (val ? [val] :[]);
                        if (col.type === 'multi-select' && vals.length > 0) {
                            vals.sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'}));
                        }
                        
                        if (vals.length > 0) {
                            displayVal = `<div style="display:flex; gap:4px; justify-content:flex-end;">`;
                            vals.forEach(v => {
                                let colorClass = state.selectColors && state.selectColors[col.id] && state.selectColors[col.id][v] ? state.selectColors[col.id][v] : '';
                                displayVal += `<span class="adv-select-pill ${colorClass}" style="margin:0;">${v}</span>`;
                            });
                            displayVal += `</div>`;
                        } else {
                            displayVal = `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`;
                        }
                    } 
                    else if (col.type === 'formula' || col.type === 'rollup' || col.type === 'number') {
                        let displayValToUse = AdvancedTable.getFormatDisplayValue(col, val);
                        displayVal = `<div style="text-align:right;">${displayValToUse !== '' && displayValToUse !== null ? displayValToUse : `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`}</div>`;
                    }
                    else if (col.type === 'url') {
                        if (val) {
                            let href = val.trim();
                            let isLocal = href.match(/^[a-zA-Z]:[\\/]/) || href.startsWith('\\\\');
                            if (isLocal) {
                                href = 'file:///' + href.replace(/\\/g, '/');
                                displayVal = `<div style="display:flex; align-items:center; justify-content:flex-end; gap:5px; word-break:break-all;"><a href="${href}" target="_blank" style="color:var(--accent-color); text-decoration:underline; ${pointerEvent}">${val}</a> <button class="adv-icon-btn" style="${pointerEvent}" onclick="event.stopPropagation(); navigator.clipboard.writeText('${val.replace(/\\/g, '\\\\')}'); if (typeof UI !== 'undefined' && UI.showToast) UI.showToast('${I18n.t('adv_record.copy_path_alert')}', 'success');" title="Copia percorso locale">${Icons.clipboard}</button></div>`;
                            } else {
                                if (!href.startsWith('http://') && !href.startsWith('https://') && !href.startsWith('file:///')) href = 'https://' + href;
                                displayVal = `<div style="text-align:right;"><a href="${href}" target="_blank" style="color:var(--accent-color); text-decoration:underline; word-break:break-all; ${pointerEvent}">${val}</a></div>`;
                            }
                        } else {
                            displayVal = `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`;
                        }
                    }
                    else if (col.type === 'text') {
                        const isVeryLong = val && val.includes('\n');
                        displayVal = `<div style="text-align:${isVeryLong ? 'left' : 'right'}; white-space:pre-wrap; word-break:break-word; width:100%; box-sizing:border-box; font-size:0.9em;">${val || `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`}</div>`;
                    }
                    else displayVal = `<div style="text-align:right;">${val || `<span class="adv-select-empty" style="float:right;">${I18n.t('adv_record.empty_placeholder')}</span>`}</div>`;
                }
            }

            const isLongText = (col.type === 'text' && ((val && (val.length > 50 || val.includes('\n'))) || isPromotedText)) || (col.type === 'relation_backlink' && col.backlinkDisplay === 'property');

            // GESTIONE ICONA COMMENTO COLONNA CON TOOLTIP DEDICATO
            let commentIcon = '';
            if (col.comment) {
                const safeComment = col.comment.replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>');
                const tooltipHTML = `<span style='color:var(--tooltip-text-secondary);'>${safeComment}</span>`;
                commentIcon = `<span style="opacity:0.5; margin-left:4px; display:inline-flex; align-items:center; cursor:help; vertical-align:middle;" data-tooltip="${tooltipHTML}" title="" onclick="event.stopPropagation();">${Icons.info}</span>`;
            }

            const labelId = `drawer-prop-${col.id}`;
            const clickMenu = isEdit && !isSysNoteLink ? `onclick="AdvancedTableColumnMenus.openColMenu(event, '${tableId}', '${col.id}')"` : '';
            const labelTitleAttr = isEdit && !isSysNoteLink ? `title="Rinomina / Opzioni Proprietà"` : '';
            const labelEditableClass = isEdit && !isSysNoteLink ? 'adv-cell-label-editable' : '';

            const layoutClass = isLongText ? 'adv-cell-layout adv-cell-layout-long' : 'adv-cell-layout';

            return `
                <div class="${layoutClass}">
                    <div class="adv-cell-label-wrap">
                        <div id="${labelId}" class="adv-cell-label ${labelEditableClass}" ${labelTitleAttr} ${clickMenu}>${col.name} ${commentIcon}</div>
                    </div>
                    <div class="adv-cell-value-wrap">${displayVal}</div>
                </div>
            `;
        };

        // 1. PARTIZIONAMENTO INTELLIGENTE DELLE COLONNE
        const primaryCols = [];
        const secondaryCols = [];

        if (isSysDB) {
            // NELLE PROPRIETÀ DI PAGINA (SYS_PROPERTIES_DB):
            // In cima mostriamo solo le colonne valorizzate (+ i Tag 'sys_c_tags' che sono sempre primari).
            // Tutte le altre colonne censite ma vuote finiscono nell'accordion ripiegabile in fondo.
            state.columns.forEach(col => {
                if (col.id === 'sys_c_note') return; // Riferimento interno nota gestito a parte
                const val = vRow.virtualCells[col.id];
                const hasValue = !isValueEmpty(val);

                if (col.id === 'sys_c_tags' || hasValue) {
                    primaryCols.push(col);
                } else {
                    secondaryCols.push(col);
                }
            });
        } else {
            // NEI DATABASE NORMALI:
            // Lo schema è omogeneo e strutturato. I campi non valorizzati rimangono normalmente visibili
            // per permetterne l'immediata compilazione senza dover aprire accordion ogni volta.
            // Nell'accordion finiscono solo i campi esplicitamente nascosti dalla vista tramite 'Nascondi campo'.
            state.columns.forEach(col => {
                const isColCurrentlyHidden = hiddenList.includes(col.id) || col.hidden;
                if (isColCurrentlyHidden) {
                    secondaryCols.push(col);
                } else {
                    primaryCols.push(col);
                }
            });
        }

        // 2. Rendering dei campi primari
        primaryCols.forEach(col => {
            html += renderFieldRowHTML(col, false);
        });

        // 3. Rendering dei campi secondari racchiusi nell'Accordion pieghevole in fondo
        if (secondaryCols.length > 0) {
            let secondaryColsHtml = '';
            secondaryCols.forEach(col => {
                secondaryColsHtml += renderFieldRowHTML(col, true);
            });

            let accordionTitle = '';
            if (isSysDB) {
                accordionTitle = (typeof I18n !== 'undefined' && typeof I18n.t === 'function' && I18n.t('adv_record.unvalued_properties_count', { count: secondaryCols.length }) !== 'adv_record.unvalued_properties_count')
                    ? I18n.t('adv_record.unvalued_properties_count', { count: secondaryCols.length })
                    : `Altre proprietà disponibili (${secondaryCols.length} non valorizzate)`;
            } else {
                accordionTitle = (typeof I18n !== 'undefined' && typeof I18n.t === 'function' && I18n.t('adv_record.hidden_fields_count', { count: secondaryCols.length }) !== 'adv_record.hidden_fields_count')
                    ? I18n.t('adv_record.hidden_fields_count', { count: secondaryCols.length })
                    : `Campi nascosti in questa vista (${secondaryCols.length})`;
            }

            html += `
                <details class="adv-hidden-fields-details" ${wasAccordionOpen ? 'open' : ''}>
                    <summary class="adv-hidden-fields-summary">
                        <span class="adv-hidden-fields-title">
                            <span style="display:inline-flex; opacity:0.7;">${typeof Icons !== 'undefined' ? Icons.eyeOff : '👁‍🗨'}</span>
                            <span>${accordionTitle}</span>
                        </span>
                        <span class="adv-hidden-fields-arrow">▼</span>
                    </summary>
                    <div class="adv-hidden-fields-content">
                        ${secondaryColsHtml}
                    </div>
                </details>
            `;
        }

        // Le azioni del footer sono disponibili quando l'applicazione è in modalità modifica
        const canShowFooterActions = isWorkflowStudio
            ? (!WorkflowApp.layout.locked && !state.isPivot)
            : (AppState.isEditMode && !state.isPivot);

        if (canShowFooterActions) {
            html += `<div style="margin-top: 20px; padding-top: 15px; border-top: 1px dashed var(--border-color); display: flex; justify-content: space-between; align-items:center; flex-wrap:wrap; gap:10px;">`;
            
            if (isSysDB) {
                const activeAutos = (state.automations || []).filter(a => a.active).length;
                html += `
                    <div style="display:flex; gap:10px; flex-wrap:wrap;">
                        <button class="adv-add-btn" id="btn_sys_add_prop" style="border: 1px solid var(--border-color); background: var(--bg-color);" onclick="AdvancedTableColumnMenus.openAddColumnMenu(event, '${tableId}')">
                            <span style="margin-right:5px; display:inline-flex;">${Icons.plus}</span> ${I18n.t('adv_record.new_property')}
                        </button>
                        <button class="adv-add-btn" style="border: 1px solid var(--border-color); background: var(--bg-color); color: var(--accent-color);" onclick="AdvancedAutomations.openPanel(event, '${tableId}')">
                            <span style="margin-right:5px; display:inline-flex;">${Icons.lightning}</span> ${I18n.t('adv_record.automations_count', { count: activeAutos })}
                        </button>
                    </div>
                `;
            } else {
                html += `<div style="display:flex; gap:10px; align-items:center; flex-wrap:wrap;">`;
                
                // Bottone icona Duplica Record (Clone Row) - solo se non stiamo consultando un record esterno in sola lettura
                if (!isReadOnlyForced) {
                    const dupIcon = (typeof Icons !== 'undefined' && Icons.duplicate) ? Icons.duplicate : Icons.clipboard;
                    html += `
                        <button class="adv-add-btn" style="border: 1px solid var(--border-color); background: var(--bg-color); padding: 6px 8px;" title="${I18n.t('adv_record.duplica_record')}" onclick="AdvancedTable.duplicateRecord('${tableId}', '${rowId}')">
                            <span style="display:inline-flex; align-items:center;">${dupIcon}</span>
                        </button>
                    `;
                }

                // Se il record viene aperto a partire da una Relazione in un'altra riga,
                // offriamo il bottone "Scollega Record" invece del pericoloso "Elimina Definitivamente".
                if (relationCtx) {
                    const ctxStr = `'${relationCtx.srcTable}', '${relationCtx.srcRow}', '${relationCtx.srcCol}', '${rowId}', ${relationCtx.isBacklink}`;
                    html += `
                        <button class="adv-add-btn" style="border: 1px solid var(--border-color); background: var(--bg-color);" onclick="AdvancedTable.unlinkRelation(${ctxStr})">
                            <span style="margin-right:5px; display:inline-flex;">${Icons.close}</span> ${I18n.t('adv_record.unlink_record')}
                        </button>
                    `;
                }
                html += `</div>`;

                if (!relationCtx && !isReadOnlyForced) {
                    html += `
                        <button class="adv-add-btn danger" style="border: 1px solid var(--danger-color); background: rgba(239, 68, 68, 0.05);" onclick="AdvancedTable.deleteRecord('${tableId}', '${rowId}')">
                            <span style="margin-right:5px; display:inline-flex;">${Icons.trash}</span> ${I18n.t('adv_record.delete_permanently')}
                        </button>
                    `;
                }
            }
            html += `</div>`;
        }

        html += '</div>';

        // TITOLO DRAWER DINAMICO CON SPECIFICA DEL DATABASE
        const dbTitleName = state.title || I18n.t('editor.database');
        const titlePrefix = isSysDB 
            ? I18n.t('adv_record.title_system') 
            : I18n.t('adv_record.title_record_db', { dbTitle: UI.escapeHTML(dbTitleName) });

        UI.openDrawer(titlePrefix, html, null);

        setTimeout(() => {
            // SCORRIMENTO FORZATO IN CIMA AL DRAWER SE SI TRATTA DI UNA COPIA DUPLICATA
            if (isClonedCopy) {
                const drawerBody = document.getElementById('advDrawerBody');
                if (drawerBody) {
                    drawerBody.scrollTop = 0;
                }
            }

            const el = document.getElementById(tableId);
            if (el && typeof AdvancedTable.renderTable === 'function') {
                AdvancedTable.renderTable(tableId);
            } else if (isWorkflowStudio && typeof WorkflowApp.onDatabaseModified === 'function') {
                WorkflowApp.onDatabaseModified(tableId);
            }
        }, 50);
    }
});

// Listener Evento BACK di ritorno da un Sottomenu del Drawer
document.addEventListener('drawer-restored', (e) => {
    const titleText = e.detail.titleText || '';
    if (titleText.includes('Record') || titleText.includes('Proprietà') || titleText.includes('Eigenschaften') || titleText.includes('Propiedades')) {
        if (AdvancedTable.activeTableId && AdvancedTable.activeRecordId) {
            AdvancedTable.openRecordView(AdvancedTable.activeTableId, AdvancedTable.activeRecordId);
        }
    }
});