/**
 * AdvancedTableCell.js
 * Genera il markup HTML di ogni singola cella del database in base al Tipo.
 * Se il dato fa parte di una relazione, viene passato il context sorgente (relationCtx)
 * al drawer per generare i pulsanti di "Scollegamento" anziché eliminazione distruttiva.
 * MULTI-SELECT: I valori (Tag) vengono ora sempre visualizzati in ordine alfabetico crescente.
 * La risoluzione di Pagine e Relazioni per le Viste del DB di sistema è gestita con fallback sicuro.
 * Utilizzo nativo e pulito dell'engine centrale 'resolveRelationDetails' senza codice duplicato.
 * Rendering e navigazione interattiva per la tipologia 'note_link' (Collegamento a Nota).
 * Rollup, Formule e Backlink lunghi mostrano solo 'Apri Testo Completo' in sola lettura.
 * TRANSPARENT FORMULA ERROR: Rilevamento token di errore (ERROR: ...) con generazione del badge semantico
 * '⚠️ #VALORE!' con corretto escaping degli attributi data-tooltip per eliminare la rottura del DOM.
 * Rimozione del padding superfluo e del margin-left di 10px in modalità sola lettura,
 * garantendo che le pillole relazionali scorrano compatte a filo senza contenitori gonfiati.
 * Intercettazione inline di Ctrl+A / Cmd+A sui campi input (numero e url)
 * per circoscrivere la selezione alla sola cella attiva senza selezionare la pagina intera.
 * CHECKBOX ICON ONLY: Rimossa la dicitura 'Sì' / 'No' in modalità sola visualizzazione.
 * AUTOINCREMENT: Rendering cella read-only monospace per la nuova tipologia 'autoincrement'.
 * SIMBOLO/UNITÀ NUMERICA: Rendering del simbolo opzionale (%, €, $) subito fuori dall'input numerico.
 * FEAT BUTTON COMMENT: Rendering di data-tooltip sui pulsanti macro di colonna quando configurato.
 * FEAT ADAPTIVE DATE RANGE: Range date/datetime in wrapper .adv-date-range-wrap (1 riga con ➔ se c'è spazio, 2 righe da:/a: se stretto) sia in modifica che in sola lettura.
 * FEAT CELL OVERFLOW OVERLAY: Le celle di testo troncate usano data-adv-cell-overflow al posto del tooltip globale per mostrare la sovrimpressione in posizione.
 * FIX URL SECURITY & ESCAPING: Allowlist http/https/file per le celle URL ed escaping completo tramite UI.escapeHTML() e attributi data-*.
 */

Object.assign(AdvancedTable, {
    renderCell: (tableId, row, col, val, state, isEdit) => {
        const isComputed = ['formula', 'rollup', 'relation_backlink', 'created_time', 'last_edited_time', 'autoincrement'].includes(col.type);
        const editable = (isEdit && !isComputed) ? 'true' : 'false';
        const readonly = (isEdit && !isComputed) ? '' : 'readonly';
        const disabled = (isEdit && !isComputed) ? '' : 'disabled';
        const clickEventSelect = (isEdit && !isComputed) ? `onclick="AdvancedTable.openSelectMenu(event, '${tableId}', '${row.id}', '${col.id}')"` : '';

        const isBacklink = col.type === 'relation_backlink';
        const pointerEvent = !isEdit ? 'pointer-events: auto; cursor: pointer;' : '';
        
        const clickEventRel = (isEdit && !isBacklink) ? `onclick="event.stopPropagation(); AdvancedTable.openRelationSelector(event, '${tableId}', '${row.id}', '${col.id}')"` : '';

        const clamp = state.textClamp !== undefined ? state.textClamp : 1;
        let clampStyle = '';
        if ((col.type === 'text' || col.type === 'url' || isComputed) && clamp !== 'auto') {
            clampStyle = `display: -webkit-box; -webkit-line-clamp: ${clamp}; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; word-break: break-word;`;
        }

        const readOnlyTip = isBacklink ? `title="${I18n.t('adv_cell.computed_field_tooltip')}" style="cursor:help;"` : '';

        // =========================================================================
        // FEEDBACK VISIVO TRASPARENTE PER ERRORI DELLE FORMULE (#VALORE!)
        // =========================================================================
        if (col.type === 'formula' && typeof val === 'string' && val.startsWith('ERROR:')) {
            const rawErrorMsg = val.replace(/^ERROR:\s*/, '').trim();
            const safeErrorText = UI.escapeHTML(rawErrorMsg);
            
            // Costruzione del tooltip sicura senza doppi apici annidati nell'attributo data-tooltip
            const tooltipContent = `<b>Errore Formula:</b><br><span style='color:var(--danger-color); font-family:monospace;'>${safeErrorText}</span>`;
            const safeTooltipAttr = tooltipContent.replace(/"/g, '&quot;');

            return `
                <div class="adv-cell-text adv-cell-readonly" style="background:rgba(239, 68, 68, 0.08); border-radius:4px; padding:2px 6px; cursor:help; display:inline-flex; align-items:center;" data-tooltip="${safeTooltipAttr}" contenteditable="false">
                    <span style="color:var(--danger-color); font-weight:bold; font-family:monospace; font-size:0.85rem; display:inline-flex; align-items:center; gap:4px; pointer-events:none;">
                        ${typeof Icons !== 'undefined' ? Icons.alertTriangle : '⚠️'} #VALORE!
                    </span>
                </div>
            `;
        }

        // =========================================================================
        // CAMPO ID AUTO-INCREMENTALE (READ-ONLY)
        // =========================================================================
        if (col.type === 'autoincrement') {
            const safeVal = UI.escapeHTML(String(val || ''));
            return `<div class="adv-cell-text adv-cell-readonly" contenteditable="false" style="font-family:var(--font-mono, monospace); font-weight:600; opacity:0.85; user-select:text;">${safeVal}</div>`;
        }

        if (isBacklink && (col.backlinkDisplay === 'count' || col.backlinkDisplay === 'property')) {
            if (col.backlinkDisplay === 'count') {
                return `<div class="adv-select-container" style="justify-content:flex-end;" ${readOnlyTip}>
                            <span class="adv-select-pill default-color" style="font-family:monospace; padding:2px 8px;">${val || 0}</span>
                        </div>`;
            } else {
                return `<div class="adv-cell-text adv-cell-readonly" style="background:rgba(0,0,0,0.02); ${clampStyle}" contenteditable="false" ${readOnlyTip}>${val || ''}</div>`;
            }
        }

        // --- COLLEGAMENTO A NOTA (note_link) ---
        if (col.type === 'note_link') {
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
                    noteTitle = I18n.t('adv_cell.trashed_note');
                } else {
                    noteTitle = linkObj.title || I18n.t('adv_cell.missing_note');
                }
            }

            if (noteTitle) {
                const safeTitle = UI.escapeHTML(noteTitle);
                const clickNav = `onclick="event.stopPropagation(); UI.selectNote('${linkObj.noteId}', ${linkObj.anchor ? `'${linkObj.anchor.replace(/'/g, "\\'")}'` : 'null'}, ${linkObj.refId ? `'${linkObj.refId}'` : 'null'})"`;
                const editBtn = isEdit ? `
                    <button class="adv-icon-btn" title="${I18n.t('adv_cell.change_link')}" style="padding:1px 3px; margin-left:4px; opacity:0.6;" onclick="event.stopPropagation(); AdvancedTable.openNoteLinkSelector(event, '${tableId}', '${row.id}', '${col.id}')">${Icons.edit}</button>
                    <button class="adv-icon-btn danger" title="${I18n.t('adv_cell.remove_link')}" style="padding:1px 3px; opacity:0.6;" onclick="event.stopPropagation(); AdvancedTable.clearNoteLink(event, '${tableId}', '${row.id}', '${col.id}')">${Icons.close}</button>
                ` : '';

                return `
                    <div class="adv-select-container" style="justify-content: flex-start; align-items: center; flex-wrap: nowrap; width: 100%;">
                        <a class="internal-link" style="cursor:pointer; max-width: calc(100% - 40px); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" ${clickNav} title="${I18n.t('adv_cell.go_to_note', { title: safeTitle })}">
                            ${safeTitle}
                        </a>
                        ${editBtn}
                    </div>
                `;
            } else {
                if (isEdit) {
                    return `
                        <div class="adv-select-container" style="justify-content: flex-start; cursor:pointer;" onclick="AdvancedTable.openNoteLinkSelector(event, '${tableId}', '${row.id}', '${col.id}')">
                            <span class="adv-select-empty" style="color:var(--accent-color); opacity:0.8; display:inline-flex; align-items:center; gap:4px;">
                                ${Icons.plus} ${I18n.t('adv_cell.link_note_placeholder')}
                            </span>
                        </div>
                    `;
                } else {
                    return `<span class="adv-select-empty">${I18n.t('common.empty')}</span>`;
                }
            }
        }

        if (col.type === 'button') {
            const hasCustomLabel = col.buttonLabel !== undefined && col.buttonLabel !== null;
            const btnLabel = (hasCustomLabel ? col.buttonLabel : (col.name || '')).replace(/"/g, '&quot;');
            const btnColor = col.buttonColor || '#2563eb';
            const btnIcon = col.buttonIcon || Icons.play;
            const rawComment = (col.buttonComment || '').trim();
            const tooltipAttr = rawComment
                ? `data-tooltip="${UI.escapeHTML(rawComment).replace(/\n/g, '<br>')}"`
                : `title="${I18n.t('adv_cell.execute_action')}"`;
            
            const btnStyle = `cursor:pointer; box-shadow: 0 2px 4px rgba(0,0,0,0.1); transition: transform 0.1s, filter 0.1s;`;
            const actionCall = `onclick="event.stopPropagation(); AdvancedTable.runCellMacro('${tableId}', '${row.id}', '${col.id}')"`;
            
            return `
                <div style="display:flex; justify-content:center; align-items:center; width:100%; height:100%; padding:2px;">
                    <button class="btn action-btn-run" style="width:100%; min-height:28px; background-color:${btnColor}; border-color:${btnColor}; color:white; padding:4px 8px; font-size:0.8rem; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; display:flex; align-items:center; justify-content:center; gap:5px; ${btnStyle}" ${actionCall} ${tooltipAttr} onmousedown="this.style.transform='scale(0.95)'" onmouseup="this.style.transform='scale(1)'" onmouseleave="this.style.transform='scale(1)'">
                        <span style="display:inline-flex; flex-shrink:0; pointer-events:none;">${btnIcon}</span> <span style="overflow:hidden; text-overflow:ellipsis; pointer-events:none;">${btnLabel}</span>
                    </button>
                </div>
            `;
        }

        if (col.type === 'record_note') {
            const hasNote = val && val.trim() !== '';
            let noteObj = hasNote && typeof Store !== 'undefined' ? Store.getNote(val) : null;
            if (noteObj && noteObj.deletedAt) noteObj = null;
            
            const isAttached = !!noteObj;
            const noteTitle = isAttached ? (noteObj.title || I18n.t('editor.untitled')) : I18n.t('adv_record.open_page');
            const btnStyle = isAttached 
                ? 'color: var(--record-color, #10b981); font-weight: bold; background: var(--record-bg, rgba(16, 185, 129, 0.1)); border-color: var(--record-color, #10b981);' 
                : 'color: var(--text-secondary); opacity: 0.7;';
            
            const action = isEdit || isAttached ? `onclick="event.stopPropagation(); AdvancedTable.openRecordNote('${tableId}', '${row.id}', '${col.id}')"` : '';

            return `<div class="adv-select-container" style="justify-content: flex-start; height: 100%;">
                        <button class="btn" style="padding: 4px 8px; font-size: 0.8rem; border: 1px solid var(--border-color); ${btnStyle} ${isAttached ? pointerEvent : ''}" ${action}>
                            <span style="display:inline-flex; align-items:center; gap:5px;">${Icons.recordPage} ${noteTitle}</span>
                        </button>
                    </div>`;
        }

        if (col.type === 'created_time') {
            return `<div class="adv-cell-text adv-cell-readonly" contenteditable="false">${AdvancedTable.formatTime(row.createdAt)}</div>`;
        } else if (col.type === 'last_edited_time') {
            return `<div class="adv-cell-text adv-cell-readonly" contenteditable="false">${AdvancedTable.formatTime(row.updatedAt)}</div>`;
        } else if (col.type === 'checkbox') {
            const checked = val === true ? 'checked' : '';
            if (isEdit) {
                return `<div class="adv-cell-checkbox"><input type="checkbox" data-row="${row.id}" data-col="${col.id}" ${checked} ${disabled}></div>`;
            } else {
                // Sola icona elegante e centrata (senza testo Sì/No)
                return `<div class="adv-cell-checkbox-ro">${val ? `<span style="display:inline-flex; align-items:center; color:var(--accent-color);">${Icons.checkSquare}</span>` : `<span style="display:inline-flex; align-items:center; color:var(--text-secondary);">${Icons.square}</span>`}</div>`;
            }
        } else if (col.type === 'date' || col.type === 'datetime') {
            const inputType = col.type === 'datetime' ? 'datetime-local' : 'date';

            if (col.hasEndDate) {
                let startVal = val && typeof val === 'object' ? val.start : (val || '');
                let endVal = val && typeof val === 'object' ? val.end : '';
                
                if (inputType === 'datetime-local') {
                    if (startVal && startVal.length === 10) startVal += 'T00:00';
                    if (endVal && endVal.length === 10) endVal += 'T00:00';
                }

                if (isEdit) {
                    return `
                        <div class="adv-date-range-wrap is-${col.type} is-edit">
                            <div class="adv-date-range-inner">
                                <div class="adv-date-ro-row adv-date-edit-row">
                                    <span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_from')}</span>
                                    <input type="${inputType}" value="${startVal}" class="adv-range-input" onkeydown="if(event.key==='Enter'){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateDateRange('${tableId}', '${row.id}', '${col.id}', this.value, 'start')" ${readonly}>
                                </div>
                                <span class="adv-date-range-arrow">➔</span>
                                <div class="adv-date-ro-row adv-date-edit-row">
                                    <span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_to')}</span>
                                    <input type="${inputType}" value="${endVal}" class="adv-range-input" onkeydown="if(event.key==='Enter'){event.preventDefault(); this.blur();}" onblur="AdvancedTable.updateDateRange('${tableId}', '${row.id}', '${col.id}', this.value, 'end')" ${readonly}>
                                </div>
                            </div>
                        </div>
                    `;
                } else {
                    let sDisp = startVal || '?';
                    let eDisp = endVal || '?';
                    if (startVal && col.type === 'datetime') sDisp = startVal.replace('T', ' ');
                    if (endVal && col.type === 'datetime') eDisp = endVal.replace('T', ' ');

                    return `<div class="adv-date-range-wrap is-${col.type} is-ro">
                                <div class="adv-date-range-inner">
                                    <div class="adv-date-ro-row"><span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_from')}</span><span>${sDisp}</span></div>
                                    <span class="adv-date-range-arrow">➔</span>
                                    <div class="adv-date-ro-row"><span class="adv-date-ro-label adv-date-stacked-only">${I18n.t('adv_cell.date_to')}</span><span>${eDisp}</span></div>
                                </div>
                            </div>`;
                }
            } else {
                let singleVal = val && typeof val === 'object' ? val.start : (val || '');
                if (inputType === 'datetime-local' && singleVal && singleVal.length === 10) singleVal += 'T00:00';

                if (!isEdit) {
                    let displayVal = singleVal;
                    if (displayVal && col.type === 'datetime') displayVal = displayVal.replace('T', ' ');
                    return `<div class="adv-cell-text adv-text-right">${displayVal}</div>`;
                }
                return `<div class="adv-cell-date"><input type="${inputType}" value="${singleVal}" data-row="${row.id}" data-col="${col.id}" onkeydown="if(event.key==='Enter'){event.preventDefault(); this.blur();}" ${readonly}></div>`;
            }
        } else if (col.type === 'time') {
            if (!isEdit) return `<div class="adv-cell-text adv-text-right">${val || ''}</div>`;
            return `<div class="adv-cell-date"><input type="time" value="${val}" data-row="${row.id}" data-col="${col.id}" onkeydown="if(event.key==='Enter'){event.preventDefault(); this.blur();}" ${readonly}></div>`;
        
        } else if (col.type === 'number') {
            const rawVal = val !== null && val !== undefined ? val : '';
            const formattedVal = AdvancedTable.formatDecimal(rawVal, col.decimals);
            const hasVal = formattedVal !== '' && formattedVal !== null && formattedVal !== undefined;
            const unitSymbol = col.numberUnit || '';
            const unitClass = unitSymbol === '%' ? 'adv-number-unit is-compact' : 'adv-number-unit';

            if (!isEdit) {
                if (!hasVal) return `<div class="adv-cell-text adv-text-right"></div>`;
                const unitHtml = unitSymbol ? `<span class="${unitClass}">${unitSymbol}</span>` : '';
                return `<div class="adv-cell-text adv-text-right">${formattedVal}${unitHtml}</div>`;
            }
            
            const decAttr = col.decimals !== undefined ? col.decimals : 'default';
            const unitSpan = unitSymbol
                ? `<span class="${unitClass} ${hasVal ? '' : 'is-empty'}">${unitSymbol}</span>`
                : '';

            return `
                <div class="adv-cell-number">
                    <input type="text" 
                           value="${formattedVal}" 
                           data-raw-value="${rawVal}" 
                           data-decimals="${decAttr}" 
                           data-row="${row.id}" 
                           data-col="${col.id}" 
                           placeholder="..." 
                           class="adv-input-right adv-number-input" 
                           onfocus="if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true); this.type='number'; this.value=this.getAttribute('data-raw-value');" 
                           onkeydown="if((event.ctrlKey||event.metaKey)&&(event.key==='a'||event.key==='A')){event.preventDefault();event.stopPropagation();this.select();return;}if(event.key==='Enter'){event.preventDefault(); this.blur();}"
                           onblur="this.setAttribute('data-raw-value', this.value); this.type='text'; this.value=AdvancedTable.formatDecimal(this.value, this.getAttribute('data-decimals')); const u=this.parentElement.querySelector('.adv-number-unit'); if(u){ if(this.value!=='') u.classList.remove('is-empty'); else u.classList.add('is-empty'); }" 
                           ${readonly}>
                    ${unitSpan}
                </div>`;
                
        } else if (col.type === 'select' || col.type === 'multi-select') {
            let content = '';
            let vals = Array.isArray(val) ? [...val] : (val ? [val] : []);
            
            if (col.type === 'multi-select' && vals.length > 0) {
                vals.sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'}));
            }

            if (vals.length > 0) {
                vals.forEach(v => {
                    let colorClass = state.selectColors && state.selectColors[col.id] && state.selectColors[col.id][v] ? state.selectColors[col.id][v] : '';
                    content += `<span class="adv-select-pill ${colorClass}" data-opt-name="${String(v).replace(/"/g, '&quot;')}">${v}</span>`;
                });
            } else {
                content = `<span class="adv-select-empty">${I18n.t('common.empty')}</span>`;
            }
            const cellId = `adv-sel-${tableId}-${row.id}-${col.id}`;
            return `<div id="${cellId}" class="adv-select-container ${isEdit ? 'adv-select-right' : ''}" ${clickEventSelect}>${content}</div>`;
        
        } else if (col.type === 'relation' || col.type === 'relation_backlink') {
            let content = '';
            const targetDbId = col.type === 'relation' ? col.targetTableId : col.linkedTableId;
            
            // Usiamo il core e ci godiamo i risultati pronti
            const details = AdvancedTable.resolveRelationDetails(col, val, state._renderCache || {});
            
            if (details.length > 0) {
                const ctxObjStr = `{srcTable: '${tableId}', srcRow: '${row.id}', srcCol: '${col.id}', isBacklink: ${isBacklink}}`;
                
                details.forEach(rel => {
                    if (rel.name === 'Orfano') {
                        content += `<span class="adv-select-pill hl-c10">${I18n.t('adv_record.orphan_badge')}</span>`;
                    } else {
                        // In sola lettura: rimosso margin-left: 10px artificiale per allineare a filo le pillole
                        const pillMargin = isEdit ? 'margin-right:4px; margin-left:6px;' : 'margin:1px 2px;';
                        content += `<span class="adv-select-pill default-color" style="${pillMargin} ${pointerEvent}" onclick="event.stopPropagation(); AdvancedTable.openRecordView('${targetDbId}', '${rel.id}', ${ctxObjStr})">
                                       ${UI.escapeHTML(rel.name)} 
                                       <span style="cursor:pointer; margin-left:4px; display:inline-flex; align-items:center;" title="${I18n.t('adv_cell.view_detail')}">${Icons.recordView}</span>
                                    </span>`;
                    }
                });
            } else {
                content = `<span class="adv-select-empty">${I18n.t('common.empty')}</span>`;
            }

            const cellId = `adv-rel-${tableId}-${row.id}-${col.id}`;
            const containerStyle = !isEdit ? 'style="padding:0; min-height:auto;"' : '';
            return `<div id="${cellId}" class="adv-relation-container" ${containerStyle} ${clickEventRel} ${readOnlyTip}>${content}</div>`;
            
        } else if (col.type === 'url') {
            const rawUrl = String(val || '').trim();
            const isLocalPath = /^([a-zA-Z]:[\\/]|\\\\)/i.test(rawUrl);
            let normalizedUrl = rawUrl.replace(/^https?:\/\/file:\/\/\//i, 'file:///');
            let isSafeUrl = false;

            if (isLocalPath) {
                normalizedUrl = 'file:///' + normalizedUrl.replace(/\\/g, '/');
                isSafeUrl = true;
            } else if (normalizedUrl) {
                const hasProtocol = /^[a-zA-Z0-9+-.]+:/i.test(normalizedUrl);
                if (!hasProtocol) {
                    normalizedUrl = 'https://' + normalizedUrl;
                    isSafeUrl = true;
                } else {
                    isSafeUrl = /^(https?|file):\/\//i.test(normalizedUrl);
                }
            }

            if (isEdit) {
                const safeVal = UI.escapeHTML(String(val || ''));
                const safeUrlAttr = UI.escapeHTML(normalizedUrl);
                const openBtnHTML = isSafeUrl
                    ? `<button class="adv-icon-btn" title="${I18n.t('adv_cell.open_external_link')}" data-url="${safeUrlAttr}" onclick="event.stopPropagation(); window.open(this.getAttribute('data-url'), '_blank')" style="flex-shrink:0; padding:2px; color:var(--text-secondary); margin-left:4px;">${Icons.globe}</button>`
                    : '';
                
                return `<div style="display:flex; align-items:center; width:100%;">
                            <div class="adv-cell-text adv-url-edit" style="${clampStyle}" contenteditable="true" data-row="${row.id}" data-col="${col.id}" placeholder="https://... o C:\\...">${safeVal}</div>
                            ${openBtnHTML}
                        </div>`;
            } else {
                if (rawUrl) {
                    const safeDisplayVal = UI.escapeHTML(rawUrl);
                    const safeHref = UI.escapeHTML(normalizedUrl);
                    if (!isSafeUrl) {
                        return `<div class="adv-cell-text adv-cell-readonly" style="${clampStyle}" contenteditable="false">${safeDisplayVal}</div>`;
                    }
                    if (isLocalPath) {
                        const safeCopyToast = UI.escapeHTML(I18n.t('adv_record.copy_path_alert'));
                        return `<div class="adv-url-ro">
                                    <div class="adv-url-ro-text" style="${clampStyle}; ${pointerEvent}">
                                        <a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-color); text-decoration:underline;">${safeDisplayVal}</a>
                                    </div>
                                    <button class="adv-icon-btn" style="${pointerEvent} padding:2px;" data-copy-path="${safeDisplayVal}" data-copy-toast="${safeCopyToast}" onclick="event.stopPropagation(); navigator.clipboard.writeText(this.getAttribute('data-copy-path')); if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(this.getAttribute('data-copy-toast'), 'success');" title="${I18n.t('adv_cell.copy_local_path')}">${Icons.clipboard}</button>
                                </div>`;
                    } else {
                        return `<div class="adv-url-ro-text" style="${clampStyle}; ${pointerEvent}"><a href="${safeHref}" target="_blank" rel="noopener noreferrer" style="color:var(--accent-color); text-decoration:underline;">${safeDisplayVal}</a></div>`;
                    }
                }
                return `<span class="adv-select-empty">${I18n.t('common.empty')}</span>`;
            }
        } else {
            let rawVal = val || '';
            if (isComputed) {
                rawVal = AdvancedTable.getFormatDisplayValue(col, val);
            }

            const readOnlyClass = isComputed ? 'adv-cell-readonly' : '';
            const readOnlyAttr = isComputed ? 'contenteditable="false"' : `contenteditable="${editable}"`;

            if (!rawVal) {
                return `<div class="adv-cell-text ${readOnlyClass}" style="${clampStyle}" ${readOnlyAttr} data-row="${row.id}" data-col="${col.id}"></div>`;
            }

            if (clamp === 'auto') {
                const safeText = String(rawVal).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                return `<div class="adv-cell-text ${readOnlyClass}" ${readOnlyAttr} data-row="${row.id}" data-col="${col.id}" style="white-space: pre-wrap; word-break: break-word;">${safeText}</div>`;
            } else {
                const safeText = String(rawVal).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                const hasMultipleLines = String(rawVal).trim().includes('\n');
                const estimatedMaxChars = Math.max(20, Math.floor((col.width) / 7)) * clamp;
                const isTooLong = String(rawVal).length > estimatedMaxChars || hasMultipleLines;

                const tooltipAttr = isTooLong ? `data-adv-cell-overflow="1"` : '';

                // Sui campi calcolati/derivati (rollup, formula, autoincrement) mostriamo SEMPRE E SOLO "Apri Testo Completo", mai "Modifica"
                const actionButtonHTML = isTooLong ? (
                    (isComputed || !isEdit)
                        ? `<button class="adv-icon-btn" title="${I18n.t('adv_cell.open_full_text')}" onclick="event.stopPropagation(); AdvancedTable.openLongTextModal('${tableId}', '${row.id}', '${col.id}')" style="flex-shrink:0; padding:2px; color:var(--text-secondary); margin-top:2px; pointer-events:auto; cursor:pointer;">${Icons.recordView}</button>`
                        : `<button class="adv-icon-btn" title="${I18n.t('adv_cell.edit_full_text')}" onclick="event.stopPropagation(); AdvancedTable.openLongTextModal('${tableId}', '${row.id}', '${col.id}')" style="flex-shrink:0; padding:2px; color:var(--text-secondary); margin-top:2px;">${Icons.editTbl}</button>`
                ) : '';

                return `
                    <div style="display:flex; justify-content:space-between; align-items:flex-start; gap:4px; width:100%;">
                        <div class="adv-cell-text ${readOnlyClass}" style="${clampStyle}" ${readOnlyAttr} data-row="${row.id}" data-col="${col.id}" ${tooltipAttr}>${safeText}</div>
                        ${actionButtonHTML}
                    </div>
                `;
            }
        }
    }
});