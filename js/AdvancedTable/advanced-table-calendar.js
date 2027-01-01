/**
 * AdvancedTableCalendar.js
 * Modulo per la Vista Calendario dei Database.
 * FIX COLONNE NASCOSTE: L'etichetta dell'evento è ora dinamicamente assegnata alla PRIMA COLONNA VISIBILE e non hardcodata.
 * FEAT UX: Nomi dei mesi cliccabili nella Vista Annuale per navigare rapidamente alla Vista Mensile corrispondente.
 * FIX ALLINEAMENTO: Risolto bug delle Regex in _cleanFormulaRendering che lasciava Select e Pulsanti disallineati a sinistra nelle Card temporali.
 * FEAT QUICK SEARCH: Integrata la ricerca rapida universale 'Cerca in tutti i campi' con riuso atomico delle virtualCells.
 * FIX LAYOUT CARD & SCROLLBARS: Rimozione del pulsante di espansione testo nelle card, layout verticale per testi lunghi,
 * troncamento a 200 caratteri in vista settimanale, scroll automatico al mese corrente in vista Anno, rimozione limite 800px
 * e padding 5px in vista Giorno, scrollbar coerenti col tema e isolamento Drag & Drop su date con intervallo.
 * FEAT CHRONO & DAY JUMP: Ordinamento cronologico rigoroso per ora in tutte le viste, apertura del giorno al click su
 * etichetta/header in vista Mensile e Settimanale, e auto-scroll intelligente sugli orari degli eventi in vista Settimanale e Giornaliera.
 * FEAT WORKWEEK & DATE JUMP & NOW LINE: Aggiunta vista Settimana Lavorativa (Lun-Ven), salto rapido contestuale
 * (Anno / Mese / Settimana ISO / Giorno) cliccando sul titolo del periodo e linea dell'ora corrente ("Adesso").
 * FEAT COLOR PICKER & SYSTEM DATES: Selettore compatto nella toolbar superiore per scegliere quale colonna Select colora gli eventi
 * (delegando i filtri ai controlli standard) e supporto alle colonne automatiche Data Creazione / Ultima Modifica.
 * REFACTOR SHARED HELPERS: Delega di openColorMenu, setColorCol, tooltip e risoluzione colori Select ai metodi centralizzati su AdvancedTable.
 * FEAT RESIZE INIZIO/FINE & ZEBRA & CLUSTER LAYOUT: Maniglie span compatte (4-5px, esenti da .editor-content div) su inizio/fine,
 * riempimento zebrato per date incomplete, rimozione orario ridondante nei blocchi orari e layout a cluster per estendere al 100% gli eventi non in conflitto.
 * FEAT ADAPTIVE COMPACT PROPS: Impilamento verticale adattivo (label sopra, valore al 100% sotto a sinistra) per date range, relazioni, multi-select e valori lunghi su card affiancate.
 * FEAT VIEW BUTTON LABEL: Il pulsante Vista mostra il nome del campo data selezionato abbinato all'icona Calendario.
 * FEAT HOURLY DROP LINE: Linea guida orizzontale con badge orario snappato a 15m durante il drag & drop su griglia oraria (Settimana / Sett. Lav. / Giorno).
 * FIX NAV CLAMP, CALC DATES & AUTOMATIONS: Clamp giorno su navigazione mese/anno; ricalcolo virtualCells se dateCol o le proprietà visibili dell'evento sono calcolate; trigger automazioni e cross-DB su drag/resize effettivi.
 */

const AdvancedCalendar = {
    resizeState: null,
    _dragMeta: null,
    touchStartX: 0,
    touchStartY: 0,
    _resetScrollOnNextRender: false,

    _hideDropLine: () => {
        const line = document.getElementById('adv-cal-drop-line');
        if (line && line.parentNode) line.remove();
    },

    changeMode: (e, tableId, mode) => {
        if (e) e.stopPropagation();
        let state = AdvancedTable.getState(tableId);
        state.calendarMode = mode;
        AdvancedCalendar._resetScrollOnNextRender = true;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
    },

    navigate: (e, tableId, direction) => {
        if (e) e.stopPropagation();
        let state = AdvancedTable.getState(tableId);
        const currentMs = state.calendarFocusDate ? Number(state.calendarFocusDate) : Date.now();
        let focusDate = new Date(currentMs);
        const mode = state.calendarMode || 'month';

        if (direction === 0) {
            focusDate = new Date();
        } else if (mode === 'month') {
            const origDay = focusDate.getDate();
            focusDate.setDate(1);
            focusDate.setMonth(focusDate.getMonth() + direction);
            const maxDay = new Date(focusDate.getFullYear(), focusDate.getMonth() + 1, 0).getDate();
            focusDate.setDate(Math.min(origDay, maxDay));
        } else if (mode === 'week' || mode === 'workweek') {
            focusDate.setDate(focusDate.getDate() + (direction * 7));
        } else if (mode === 'day') {
            focusDate.setDate(focusDate.getDate() + direction);
        } else if (mode === 'year') {
            const origDay = focusDate.getDate();
            focusDate.setDate(1);
            focusDate.setFullYear(focusDate.getFullYear() + direction);
            const maxDay = new Date(focusDate.getFullYear(), focusDate.getMonth() + 1, 0).getDate();
            focusDate.setDate(Math.min(origDay, maxDay));
        }

        state.calendarFocusDate = focusDate.getTime();
        AdvancedCalendar._resetScrollOnNextRender = true;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
    },

    openDatePicker: (e, tableId) => {
        if (e) e.stopPropagation();
        const state = AdvancedTable.getState(tableId);
        if (!state) return;

        const mode = state.calendarMode || 'month';
        if (mode === 'year') {
            const currentMs = state.calendarFocusDate ? Number(state.calendarFocusDate) : Date.now();
            const curYear = new Date(currentMs).getFullYear();
            const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right; margin-left:10px;">✓</span>';
            const items = [];
            for (let y = curYear - 5; y <= curYear + 5; y++) {
                items.push({
                    label: String(y) + (y === curYear ? chk : ''),
                    onClick: () => {
                        const s = AdvancedTable.getState(tableId);
                        if (!s) return;
                        s.calendarFocusDate = new Date(y, 0, 1).getTime();
                        AdvancedCalendar._resetScrollOnNextRender = true;
                        AdvancedTable.setState(tableId, s);
                        AdvancedTable.renderTable(tableId);
                    }
                });
            }
            const anchor = e && e.currentTarget && e.currentTarget.id ? e.currentTarget.id : `adv-cal-title-btn-${tableId}`;
            if (typeof UI !== 'undefined' && UI.Menu) {
                UI.Menu.buildContextMenu(anchor, items);
            }
            return;
        }

        const input = document.getElementById(`adv-cal-date-picker-${tableId}`);
        if (!input) return;

        if (typeof input.showPicker === 'function') {
            try {
                input.showPicker();
            } catch (_) {
                input.focus();
                input.click();
            }
        } else {
            input.focus();
            input.click();
        }
    },

    jumpToDate: (e, tableId, rawStr) => {
        if (e) e.stopPropagation();
        if (!rawStr) return;

        let targetMs = NaN;
        const monthMatch = rawStr.match(/^(\d{4})-(\d{2})$/);
        const weekMatch = rawStr.match(/^(\d{4})-W(\d{2})$/);
        const dateMatch = rawStr.match(/^(\d{4})-(\d{2})-(\d{2})$/);

        if (monthMatch) {
            targetMs = new Date(parseInt(monthMatch[1], 10), parseInt(monthMatch[2], 10) - 1, 1).getTime();
        } else if (weekMatch) {
            const year = parseInt(weekMatch[1], 10);
            const week = parseInt(weekMatch[2], 10);
            const jan4 = new Date(year, 0, 4);
            const jan4Day = jan4.getDay() || 7;
            targetMs = new Date(year, 0, 4 - (jan4Day - 1) + (week - 1) * 7).getTime();
        } else if (dateMatch) {
            targetMs = new Date(parseInt(dateMatch[1], 10), parseInt(dateMatch[2], 10) - 1, parseInt(dateMatch[3], 10)).getTime();
        }

        if (isNaN(targetMs)) return;

        let state = AdvancedTable.getState(tableId);
        if (!state) return;

        state.calendarFocusDate = targetMs;
        AdvancedCalendar._resetScrollOnNextRender = true;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
    },

    openColorMenu: (e, tableId) => {
        AdvancedTable.openViewColorMenu(e, tableId, 'calendarColorCol', 'adv-cal-color-btn');
    },

    setColorCol: (tableId, colId) => {
        AdvancedTable.setViewColorCol(tableId, 'calendarColorCol', colId);
    },

    handlePointerDown: (e) => {
        if (e.target.closest('.adv-cal-event-std, .adv-cal-event-abs, button, .adv-add-btn, .adv-cal-more-btn, .adv-select-pill, .adv-quick-search-wrapper')) return;
        AdvancedCalendar.touchStartX = e.clientX;
        AdvancedCalendar.touchStartY = e.clientY;
    },

    handlePointerUp: (e, tableId) => {
        if (!AdvancedCalendar.touchStartX && !AdvancedCalendar.touchStartY) return;

        let touchEndX = e.clientX;
        let touchEndY = e.clientY;
        let diffX = touchEndX - AdvancedCalendar.touchStartX;
        let diffY = touchEndY - AdvancedCalendar.touchStartY;
        
        AdvancedCalendar.touchStartX = 0;
        AdvancedCalendar.touchStartY = 0;
        
        if (Math.abs(diffX) > 50 && Math.abs(diffY) < 60) {
            if (diffX < 0) AdvancedCalendar.navigate(null, tableId, 1);
            if (diffX > 0) AdvancedCalendar.navigate(null, tableId, -1);
        }
    },

    expandDayView: (e, tableId, ms) => {
        if (e) e.stopPropagation();
        let state = AdvancedTable.getState(tableId);
        state.calendarMode = 'day';
        state.calendarFocusDate = ms;
        AdvancedCalendar._resetScrollOnNextRender = true;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
    },

    expandMonthView: (e, tableId, ms) => {
        if (e) e.stopPropagation();
        let state = AdvancedTable.getState(tableId);
        state.calendarMode = 'month';
        state.calendarFocusDate = ms;
        AdvancedCalendar._resetScrollOnNextRender = true;
        AdvancedTable.setState(tableId, state);
        AdvancedTable.renderTable(tableId);
    },

    changeZoom: (e, tableId, delta) => {
        if (e) e.stopPropagation();
        
        let state = AdvancedTable.getState(tableId);
        let currentZoom = state.calendarZoom || 40;

        let step = 10;
        if (currentZoom >= 100) step = 20;

        currentZoom += (delta > 0 ? step : -step);

        if (currentZoom < 20) currentZoom = 20;
        if (currentZoom > 200) currentZoom = 200;

        state.calendarZoom = currentZoom;
        AdvancedTable.setState(tableId, state);
        
        AdvancedTable.renderTable(tableId);
    },

    createRecord: (e, tableId, baseTimeMs, pxPerHour = null) => {
        if (!AppState.isEditMode) return;
        if (e.target.closest('.adv-cal-event-std, .adv-cal-event-abs, .adv-cal-more-btn, .adv-cal-day-label, .adv-quick-search-wrapper')) return;
        
        let finalMs = Number(baseTimeMs);
        if (pxPerHour) {
            const rect = e.currentTarget.getBoundingClientRect();
            const clickY = e.clientY - rect.top;
            const hours = clickY / pxPerHour;
            finalMs += hours * 3600000;
        }
        
        finalMs = Math.round(finalMs / (15*60000)) * (15*60000);
        AdvancedTable.createRecordAtDate(tableId, finalMs);
    },

    onDragStart: (e, tableId, rowId) => {
        if (!AppState.isEditMode) return;
        e.stopPropagation();

        const rect = e.currentTarget.getBoundingClientRect();
        const isUnscheduled = e.currentTarget.classList && e.currentTarget.classList.contains('adv-cal-unscheduled-item');
        const offsetY = isUnscheduled ? 0 : (e.clientY - rect.top);

        const viewState = AdvancedTable.getState(tableId);
        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const sourceState = AdvancedTable.getState(realTableId);
        const dateCol = (sourceState && viewState) ? sourceState.columns.find(c => c.id === viewState.calendarDateCol) : null;
        const viewMode = viewState ? (viewState.calendarMode || 'month') : 'month';

        AdvancedCalendar._dragMeta = {
            tableId,
            rowId,
            offsetY,
            isHourlyGrid: !!(dateCol && dateCol.type === 'datetime' && viewMode !== 'month' && viewMode !== 'year'),
            pxPerHour: (viewState && viewState.calendarZoom) || 40
        };

        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', JSON.stringify({ tableId, rowId, offsetY }));
        e.currentTarget.style.opacity = '0.5';
    },

    onDragEnd: (e) => {
        AdvancedCalendar._dragMeta = null;
        AdvancedCalendar._hideDropLine();
        if (e && e.currentTarget) e.currentTarget.style.opacity = '1';
        document.querySelectorAll('.adv-cal-droppable').forEach(el => {
            el.style.boxShadow = 'none';
        });
    },

    onDragOver: (e) => {
        e.preventDefault();
        e.stopPropagation();
        const colEl = e.currentTarget;
        if (!colEl.classList.contains('adv-cal-droppable')) return;

        const meta = AdvancedCalendar._dragMeta;
        if (meta && meta.isHourlyGrid) {
            colEl.style.boxShadow = 'none';
            const rect = colEl.getBoundingClientRect();
            const dropY = e.clientY - rect.top;
            const targetTopY = dropY - (meta.offsetY || 0);
            const snappedHourFloat = Math.max(0, Math.min(23.75, Math.round((targetTopY / meta.pxPerHour) * 4) / 4));
            const snappedTopPx = snappedHourFloat * meta.pxPerHour;

            const h = Math.floor(snappedHourFloat);
            const m = Math.round((snappedHourFloat - h) * 60);
            const timeStr = `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;

            let line = document.getElementById('adv-cal-drop-line');
            if (!line) {
                line = document.createElement('div');
                line.id = 'adv-cal-drop-line';
                line.className = 'adv-cal-drop-line';
                line.innerHTML = '<span class="adv-cal-drop-line-badge"></span>';
            }
            if (line.parentNode !== colEl) {
                colEl.appendChild(line);
            }
            line.style.top = snappedTopPx + 'px';
            const badge = line.querySelector('.adv-cal-drop-line-badge');
            if (badge) {
                badge.textContent = timeStr;
                badge.style.top = snappedTopPx < 12 ? '2px' : '-9px';
            }
        } else {
            colEl.style.boxShadow = 'inset 0 0 0 2px var(--accent-color)';
        }
    },

    onDragLeave: (e) => {
        if (e.relatedTarget && e.currentTarget.contains(e.relatedTarget)) return;
        if (e.currentTarget.classList.contains('adv-cal-droppable')) {
            e.currentTarget.style.boxShadow = 'none';
            const line = document.getElementById('adv-cal-drop-line');
            if (line && line.parentNode === e.currentTarget) {
                line.remove();
            }
        }
    },

    onDrop: (e, targetTableId, timestampMs) => {
        e.preventDefault();
        e.stopPropagation();
        AdvancedCalendar._dragMeta = null;
        AdvancedCalendar._hideDropLine();
        if (e.currentTarget.classList.contains('adv-cal-droppable')) {
            e.currentTarget.style.boxShadow = 'none';
        }

        try {
            const rawData = e.dataTransfer.getData('text/plain');
            if (!rawData) return;
            const data = JSON.parse(rawData);
            if (!data || data.tableId !== targetTableId) return;

            const realTableId = AdvancedTable._resolveSourceId(targetTableId);
            const state = AdvancedTable.getState(realTableId);
            const viewState = AdvancedTable.getState(targetTableId);
            if (!state || !viewState) return;

            const row = state.rows.find(r => r.id === data.rowId);
            if (!row) return;

            const dateCol = state.columns.find(c => c.id === viewState.calendarDateCol);
            if (!dateCol || ['created_time', 'last_edited_time'].includes(dateCol.type)) return;

            const oldRowContext = {
                ...row,
                cells: JSON.parse(JSON.stringify(row.cells || {})),
                virtualCells: JSON.parse(JSON.stringify(row.virtualCells || {}))
            };

            const parseLocalMs = (val) => {
                if (!val) return null;
                const str = String(val).trim();
                const m = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
                if (m) {
                    return new Date(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10)).getTime();
                }
                const t = new Date(str).getTime();
                return isNaN(t) ? null : t;
            };

            const formatDateValue = (dObj, colType) => {
                if (colType === 'datetime') {
                    const c = new Date(dObj.getTime());
                    c.setMinutes(c.getMinutes() - c.getTimezoneOffset());
                    return c.toISOString().slice(0, 16);
                }
                const yyyy = dObj.getFullYear();
                const mm = String(dObj.getMonth() + 1).padStart(2, '0');
                const dd = String(dObj.getDate()).padStart(2, '0');
                return `${yyyy}-${mm}-${dd}`;
            };

            const newDate = new Date(Number(timestampMs));
            const viewMode = viewState.calendarMode || 'month';

            let oldStartMs = null;
            let oldEndMs = null;
            const currentCell = row.cells[dateCol.id];

            if (currentCell && typeof currentCell === 'object') {
                if (currentCell.start) oldStartMs = parseLocalMs(currentCell.start);
                if (currentCell.end) oldEndMs = parseLocalMs(currentCell.end);
            } else if (currentCell) {
                oldStartMs = parseLocalMs(currentCell);
            }

            let deltaMs = 0;

            if (dateCol.type === 'datetime' && viewMode !== 'month' && viewMode !== 'year') {
                const pxPerHour = viewState.calendarZoom || 40;
                const rect = e.currentTarget.getBoundingClientRect();
                const dropY = e.clientY - rect.top;

                const targetTopY = dropY - (data.offsetY || 0);
                const droppedHourFloat = targetTopY / pxPerHour;
                const snappedHourFloat = Math.max(0, Math.min(23.75, Math.round(droppedHourFloat * 4) / 4));

                const dropHours = Math.floor(snappedHourFloat);
                const dropMinutes = Math.round((snappedHourFloat - dropHours) * 60);

                newDate.setHours(dropHours, dropMinutes, 0, 0);
            }
            else if (dateCol.type === 'datetime') {
                const oldDateObj = oldStartMs ? new Date(oldStartMs) : new Date();
                newDate.setHours(oldDateObj.getHours(), oldDateObj.getMinutes(), 0, 0);
            }

            if (oldStartMs !== null) {
                deltaMs = newDate.getTime() - oldStartMs;
            }

            const formattedStart = formatDateValue(newDate, dateCol.type);

            if (!currentCell || typeof currentCell !== 'object') {
                if (dateCol.hasEndDate) {
                    row.cells[dateCol.id] = { start: formattedStart, end: formattedStart };
                } else {
                    row.cells[dateCol.id] = formattedStart;
                }
            } else {
                row.cells[dateCol.id].start = formattedStart;
                if (oldEndMs !== null && dateCol.hasEndDate) {
                    if (dateCol.type === 'date') {
                        const daysDiff = Math.round(deltaMs / 86400000);
                        const newEnd = new Date(oldEndMs);
                        newEnd.setDate(newEnd.getDate() + daysDiff);
                        row.cells[dateCol.id].end = formatDateValue(newEnd, 'date');
                    } else {
                        const newEnd = new Date(oldEndMs + deltaMs);
                        row.cells[dateCol.id].end = formatDateValue(newEnd, 'datetime');
                    }
                }
            }

            const didChange = JSON.stringify(oldRowContext.cells[dateCol.id]) !== JSON.stringify(row.cells[dateCol.id]);
            if (didChange) {
                row.updatedAt = Date.now();
            }
            if (typeof AdvancedTable.buildVirtualRow === 'function') {
                const freshVRow = AdvancedTable.buildVirtualRow(realTableId, row, state);
                row.virtualCells = freshVRow.virtualCells;
            }

            AdvancedTable.setState(realTableId, state);
            AdvancedTable.updateDependentViews(realTableId);
            Store.triggerAutoSave();
            AdvancedTable.renderTable(targetTableId);

            if (didChange && typeof AdvancedAutomations !== 'undefined') {
                AdvancedAutomations.evaluate(realTableId, row.id, false, oldRowContext)
                    .then(() => AdvancedAutomations.triggerCrossDB(realTableId));
            }

        } catch (err) {
            console.error("Errore drag & drop calendario:", err);
        }
    },

    startResize: (e, tableId, rowId, action = 'end') => {
        if (!AppState.isEditMode) return;
        e.preventDefault();
        e.stopPropagation();

        const realTableId = AdvancedTable._resolveSourceId(tableId);
        const state = AdvancedTable.getState(realTableId);
        const viewState = AdvancedTable.getState(tableId);
        if (!state || !viewState) return;

        const row = state.rows.find(r => r.id === rowId);
        const dateCol = state.columns.find(c => c.id === viewState.calendarDateCol);
        if (!row || !dateCol) return;

        let startMs = null;
        let endMs = null;
        const val = row.cells[dateCol.id];

        if (val && typeof val === 'object') {
            startMs = val.start ? new Date(val.start).getTime() : null;
            endMs = val.end ? new Date(val.end).getTime() : null;
        } else if (val) {
            startMs = new Date(val).getTime();
        }

        if (startMs === null || isNaN(startMs)) startMs = (endMs !== null && !isNaN(endMs)) ? endMs : Date.now();
        if (endMs === null || isNaN(endMs)) endMs = startMs;

        const el = e.currentTarget.closest('.adv-cal-event-abs');

        AdvancedCalendar.resizeState = {
            tableId: tableId,
            realTableId: realTableId,
            rowId: rowId,
            action: action,
            startY: e.pageY,
            originalStartMs: startMs,
            originalEndMs: endMs,
            originalTop: el ? parseFloat(el.style.top) || 0 : 0,
            originalHeight: el ? (parseFloat(el.getAttribute('data-base-height')) || parseFloat(el.style.height) || 20) : 20,
            pxPerHour: viewState.calendarZoom || 40,
            el: el
        };

        document.addEventListener('mousemove', AdvancedCalendar.onResizeMove);
        document.addEventListener('mouseup', AdvancedCalendar.onResizeEnd);
    },

    onResizeMove: (e) => {
        if (!AdvancedCalendar.resizeState) return;
        const rs = AdvancedCalendar.resizeState;

        const deltaY = e.pageY - rs.startY;
        const snapPx = rs.pxPerHour / 4;
        const snappedDeltaY = Math.round(deltaY / snapPx) * snapPx;

        if (rs.el) {
            if (rs.action === 'start') {
                let newTop = rs.originalTop + snappedDeltaY;
                let newHeight = rs.originalHeight - snappedDeltaY;
                if (newHeight < snapPx) {
                    newTop = rs.originalTop + rs.originalHeight - snapPx;
                    newHeight = snapPx;
                }
                rs.el.style.top = newTop + 'px';
                rs.el.style.height = newHeight + 'px';
            } else {
                let newHeight = rs.originalHeight + snappedDeltaY;
                if (newHeight < snapPx) newHeight = snapPx;
                rs.el.style.height = newHeight + 'px';
            }
            rs.el.style.opacity = '0.8';
            rs.el.style.zIndex = '50';
        }
    },

    onResizeEnd: (e) => {
        document.removeEventListener('mousemove', AdvancedCalendar.onResizeMove);
        document.removeEventListener('mouseup', AdvancedCalendar.onResizeEnd);

        if (!AdvancedCalendar.resizeState) return;
        const rs = AdvancedCalendar.resizeState;
        AdvancedCalendar.resizeState = null;

        const deltaY = e.pageY - rs.startY;
        const snapPx = rs.pxPerHour / 4;
        const snappedDeltaY = Math.round(deltaY / snapPx) * snapPx;
        const deltaMs = (snappedDeltaY / rs.pxPerHour) * 60 * 60 * 1000;

        if (deltaMs === 0) {
            if (rs.el) {
                rs.el.style.top = rs.originalTop + 'px';
                rs.el.style.height = rs.originalHeight + 'px';
                rs.el.style.opacity = '1';
                rs.el.style.zIndex = '';
            }
            return;
        }

        const state = AdvancedTable.getState(rs.realTableId);
        const viewState = AdvancedTable.getState(rs.tableId);
        if (!state || !viewState) return;

        const row = state.rows.find(r => r.id === rs.rowId);
        const dateCol = state.columns.find(c => c.id === viewState.calendarDateCol);
        if (!row || !dateCol) return;

        const oldRowContext = {
            ...row,
            cells: JSON.parse(JSON.stringify(row.cells || {})),
            virtualCells: JSON.parse(JSON.stringify(row.virtualCells || {}))
        };

        const formatMs = (ms) => {
            const d = new Date(ms);
            d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
            return dateCol.type === 'datetime' ? d.toISOString().slice(0, 16) : d.toISOString().split('T')[0];
        };

        const minDurationMs = 15 * 60000;
        let finalStartMs = rs.originalStartMs;
        let finalEndMs = rs.originalEndMs;

        if (rs.action === 'start') {
            finalStartMs = rs.originalStartMs + deltaMs;
            if (finalEndMs > rs.originalStartMs && finalStartMs > finalEndMs - minDurationMs) {
                finalStartMs = finalEndMs - minDurationMs;
            }
        } else {
            finalEndMs = rs.originalEndMs + deltaMs;
            if (finalEndMs < finalStartMs + minDurationMs) {
                finalEndMs = finalStartMs + minDurationMs;
            }
        }

        const formattedStart = formatMs(finalStartMs);
        const formattedEnd = formatMs(finalEndMs);

        if (!row.cells[dateCol.id] || typeof row.cells[dateCol.id] !== 'object') {
            row.cells[dateCol.id] = { start: formattedStart, end: formattedEnd };
        } else {
            if (rs.action === 'start') {
                row.cells[dateCol.id].start = formattedStart;
                if (!row.cells[dateCol.id].end) row.cells[dateCol.id].end = formattedEnd;
            } else {
                row.cells[dateCol.id].end = formattedEnd;
                if (!row.cells[dateCol.id].start) row.cells[dateCol.id].start = formattedStart;
            }
        }

        const didChange = JSON.stringify(oldRowContext.cells[dateCol.id]) !== JSON.stringify(row.cells[dateCol.id]);
        if (didChange) {
            row.updatedAt = Date.now();
        }
        if (typeof AdvancedTable.buildVirtualRow === 'function') {
            const freshVRow = AdvancedTable.buildVirtualRow(rs.realTableId, row, state);
            row.virtualCells = freshVRow.virtualCells;
        }

        AdvancedTable.setState(rs.realTableId, state);
        AdvancedTable.updateDependentViews(rs.realTableId);
        Store.triggerAutoSave();
        AdvancedTable.renderTable(rs.tableId);

        if (didChange && typeof AdvancedAutomations !== 'undefined') {
            AdvancedAutomations.evaluate(rs.realTableId, row.id, false, oldRowContext)
                .then(() => AdvancedAutomations.triggerCrossDB(rs.realTableId));
        }
    },

    _buildTooltipHTML: (title, timeLabelText, r, propCols) => {
        return AdvancedTable.buildEventTooltipHTML(title, timeLabelText, r, propCols);
    },

    /**
     * CLEAN FORMULA RENDERING (CSS Injection & Action Cleanup)
     * Riscrive l'HTML generato da renderCell() per adattarlo alle card temporali:
     * rimuove il pulsante di espansione testo lungo, rimuove il line-clamp e gestisce l'allineamento.
     */
    _cleanFormulaRendering: (htmlStr, alignLeft = false) => {
        let cleaned = htmlStr;

        // 1. Rimuove il pulsante di espansione testo lungo (ridondante nella card calendario)
        cleaned = cleaned.replace(/<button[^>]*openLongTextModal[^>]*>[\s\S]*?<\/button>/gi, '');

        // 2. Rimuove il troncamento forzato (-webkit-line-clamp) per permettere la lettura del contenuto
        cleaned = cleaned.replace(/-webkit-line-clamp\s*:\s*[^;]+;?/gi, '');
        cleaned = cleaned.replace(/-webkit-box-orient\s*:\s*[^;]+;?/gi, '');
        cleaned = cleaned.replace(/display\s*:\s*-webkit-box;?/gi, 'display: block;');

        // 3. Gestione allineamento (a sinistra per testi lunghi/card strette impilati sotto la label, a destra per valori compatti)
        if (alignLeft) {
            cleaned = cleaned.replace(/justify-content:\s*flex-end/gi, 'justify-content: flex-start');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-select-container\b[^"']*)["']/g, 'class="$1" style="justify-content:flex-start; flex-wrap:wrap; width:100%; margin:0;"');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-relation-container\b[^"']*)["']/g, 'class="$1" style="justify-content:flex-start; flex-wrap:wrap; width:100%; padding:0; margin:0;"');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-cell-text\b[^"']*)["']/g, 'class="$1" style="text-align:left; width:100%; margin:0; white-space:pre-wrap; word-break:break-word;"');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-cell-number\b[^"']*)["']/g, 'class="$1" style="text-align:left; width:100%; margin:0;"');
        } else {
            cleaned = cleaned.replace(/justify-content:\s*flex-start/gi, 'justify-content: flex-end');
            cleaned = cleaned.replace(/justify-content:\s*center/gi, 'justify-content: flex-end');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-select-container\b[^"']*)["']/g, 'class="$1" style="justify-content:flex-end; width:100%; margin:0;"');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-cell-text\b[^"']*)["']/g, 'class="$1" style="text-align:right; width:100%; margin:0;"');
            cleaned = cleaned.replace(/class=["']([^"']*?\badv-cell-number\b[^"']*)["']/g, 'class="$1" style="text-align:right; width:100%; margin:0;"');
        }

        // 4. Pulisce eventuali sfondi ereditati dalla griglia ReadOnly
        cleaned = cleaned.replace(/background:\s*rgba\(0,\s*0,\s*0,\s*0\.02\);?/gi, '');
        cleaned = cleaned.replace(/adv-cell-readonly/g, '');
        return cleaned;
    },

    _renderPropRowsHtml: (tableId, r, propCols, state, mode, colCount = 1) => {
        if (!propCols || propCols.length === 0) return '';
        let rowsHtml = '';
        const isNarrowCard = (mode === 'week' || mode === 'workweek') && colCount >= 2;

        propCols.forEach(pCol => {
            let pVal = r.virtualCells[pCol.id];
            if (pVal === '' || pVal === null || pVal === undefined || (Array.isArray(pVal) && pVal.length === 0)) return;

            const displayStr = AdvancedTable.getFormatDisplayValue(pCol, pVal) || '';
            const isErrorToken = typeof pVal === 'string' && pVal.startsWith('ERROR:');
            const isTextualType = ['text', 'url', 'formula', 'rollup'].includes(pCol.type);
            const isMultiPillType = ['relation', 'relation_backlink', 'multi-select'].includes(pCol.type);
            const isRangeOrLongDate = ['date', 'datetime'].includes(pCol.type) && (pCol.hasEndDate || displayStr.length > 10);

            const useVerticalLayout = !isErrorToken && (
                (isTextualType && (displayStr.length > 50 || displayStr.includes('\n'))) ||
                (isNarrowCard ? (displayStr.length > 10 || isMultiPillType || isRangeOrLongDate) : (displayStr.length > 22 || isRangeOrLongDate))
            );

            // Nella visualizzazione settimanale tronca i testi oltre 200 caratteri (il testo integrale resta in tooltip e pannello record)
            let cellValToRender = pVal;
            let cellColToRender = pCol;
            if ((mode === 'week' || mode === 'workweek') && isTextualType && !isErrorToken && displayStr.length > 200) {
                cellValToRender = displayStr.slice(0, 200).trimEnd() + '...';
                if (pCol.type === 'url') {
                    cellColToRender = { ...pCol, type: 'text' };
                }
            }

            let rendered = AdvancedTable.renderCell(tableId, r, cellColToRender, cellValToRender, state, false);
            rendered = AdvancedCalendar._cleanFormulaRendering(rendered, useVerticalLayout);

            const safePColName = String(pCol.name || '').replace(/</g, '&lt;').replace(/>/g, '&gt;');

            if (useVerticalLayout) {
                rowsHtml += `
                    <div class="adv-cal-prop-row-long">
                        <span class="adv-cal-prop-label">${safePColName}</span>
                        <div class="adv-cal-prop-val-long">${rendered}</div>
                    </div>
                `;
            } else {
                rowsHtml += `
                    <div class="adv-cal-prop-row">
                        <span class="adv-cal-prop-label">${safePColName}</span>
                        <div class="adv-cal-prop-val">${rendered}</div>
                    </div>
                `;
            }
        });

        return rowsHtml;
    },

    render: (tableId, wrapper, state) => {
        const dateColId = state.calendarDateCol;
        const dateCol = state.columns.find(c => c.id === dateColId);

        if (!dateCol || !['date', 'datetime', 'created_time', 'last_edited_time'].includes(dateCol.type)) {
            state.viewType = 'table';
            AdvancedTable.setState(tableId, state);
            return AdvancedTable._renderAsTable(wrapper, state, tableId);
        }

        const currentLocale = (typeof I18n !== 'undefined' && I18n.currentLang) ? I18n.currentLang : 'it';
        const isCited = tableId.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;
        const isReadOnlyDateCol = ['created_time', 'last_edited_time'].includes(dateCol.type);
        const canDrag = isEdit && !isReadOnlyDateCol;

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
        if (AdvancedCalendar._resetScrollOnNextRender) {
            AdvancedCalendar._resetScrollOnNextRender = false;
        } else {
            const existingScroll = bodyContainer.querySelector('.adv-scroll-container, .adv-cal-week-container');
            if (existingScroll) {
                prevScrollX = existingScroll.scrollLeft;
                prevScrollY = existingScroll.scrollTop;
            }
        }

        const mode = state.calendarMode || 'month';
        const currentMs = state.calendarFocusDate ? Number(state.calendarFocusDate) : Date.now();
        const focusDate = new Date(currentMs);
        const isTimeCol = ['datetime', 'created_time', 'last_edited_time'].includes(dateCol.type);

        // Valore e tipo dell'input selettore adattati alla vista attiva (Mese / Settimana ISO / Giorno)
        const focusYear = focusDate.getFullYear();
        const focusMonthStr = String(focusDate.getMonth() + 1).padStart(2, '0');
        const focusDayStr = String(focusDate.getDate()).padStart(2, '0');
        let pickerInputType = 'date';
        let pickerInputValue = `${focusYear}-${focusMonthStr}-${focusDayStr}`;
        if (mode === 'month') {
            pickerInputType = 'month';
            pickerInputValue = `${focusYear}-${focusMonthStr}`;
        } else if (mode === 'week' || mode === 'workweek') {
            pickerInputType = 'week';
            const tmp = new Date(focusYear, focusDate.getMonth(), focusDate.getDate());
            const dayNr = (tmp.getDay() + 6) % 7;
            tmp.setDate(tmp.getDate() - dayNr + 3);
            const isoYear = tmp.getFullYear();
            const firstThursday = tmp.valueOf();
            tmp.setMonth(0, 1);
            if (tmp.getDay() !== 4) {
                tmp.setMonth(0, 1 + ((4 - tmp.getDay()) + 7) % 7);
            }
            const weekNo = 1 + Math.ceil((firstThursday - tmp) / 604800000);
            pickerInputValue = `${isoYear}-W${String(weekNo).padStart(2, '0')}`;
        }

        // Risoluzione colonna Select per la colorazione degli eventi tramite helper centralizzato
        const selectCols = state.columns.filter(c => c.type === 'select');
        const selectCol = AdvancedTable.getColorSelectCol(state, 'calendarColorCol');

        const hasFilter = state.filters && Object.keys(state.filters).some(k => state.filters[k].trim() !== '');
        const hasSort = state.sorts && state.sorts.length > 0;
        let hasActiveAuto = state.automations && state.automations.some(a => a.active);

        if (typeof WidgetManager !== 'undefined') {
            const tools = [];
            const safeDateColName = UI.escapeHTML(dateCol.name);
            tools.push({ id: `adv-view-btn-${tableId}`, icon: Icons.viewCalendar, title: `${I18n.t('adv_board.select_view_title')} (${I18n.t('adv_board.calendar_view')}: ${dateCol.name})`, label: `<span style="max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeDateColName}</span>`, onClick: AdvancedBoard.openViewMenu });

            // Controllo compatto per la colorazione Select nella riga superiore (tra Calendario e Automazioni)
            tools.push(AdvancedTable.buildViewColorTool(tableId, state, selectCol, selectCols, 'calendarColorCol', 'adv-cal-color-btn'));

            if (!state.isLinkedView) {
                tools.push({ icon: Icons.lightning, active: hasActiveAuto, editOnly: true, title: I18n.t('table.automations'), onClick: AdvancedAutomations.openPanel });
            }

            // TOOL: RICERCA RAPIDA UNIVERSALE (FULL-TEXT OR)
            tools.push({ 
                id: `adv-search-btn-${tableId}`, 
                icon: Icons.search, 
                title: I18n.t('adv_search.title'), 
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

            // Attenuazione visiva del tasto Colori quando non esistono colonne Select
            if (selectCols.length === 0) {
                const colorToolBtn = document.getElementById(`adv-cal-color-btn-${tableId}`);
                if (colorToolBtn) {
                    colorToolBtn.style.opacity = '0.45';
                }
            }
        }

        let html = '';

        // Iniezione barra di ricerca rapida a scomparsa
        html += AdvancedTable.renderQuickSearchBar(tableId, state);

        const parseCalendarDateMs = (val) => {
            if (val === undefined || val === null || val === '') return NaN;
            if (typeof val === 'number') return val;
            const str = String(val).trim();
            if (/^\d{11,}$/.test(str)) return Number(str);
            const dateOnly = str.match(/^(\d{4})-(\d{2})-(\d{2})$/);
            if (dateOnly) {
                return new Date(parseInt(dateOnly[1], 10), parseInt(dateOnly[2], 10) - 1, parseInt(dateOnly[3], 10)).getTime();
            }
            return new Date(str).getTime();
        };

        let viewRows = [];
        const renderCache = {};
        const mustRebuildDateVRow = ['formula', 'rollup', 'relation_backlink'].includes(dateCol.type);
        state.rows.forEach(r => {
            let vRow = (!mustRebuildDateVRow && r.virtualCells) ? r : AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);
            r.virtualCells = vRow.virtualCells;

            let rawDate = vRow.virtualCells[dateColId];
            if (dateCol.type === 'created_time') rawDate = vRow.createdAt || r.createdAt;
            else if (dateCol.type === 'last_edited_time') rawDate = vRow.updatedAt || r.updatedAt;

            let rawStartMs = null, rawEndMs = null;

            if (rawDate && typeof rawDate === 'object') {
                if (rawDate.start) {
                    const p = parseCalendarDateMs(rawDate.start);
                    if (!isNaN(p)) rawStartMs = p;
                }
                if (rawDate.end) {
                    const p = parseCalendarDateMs(rawDate.end);
                    if (!isNaN(p)) rawEndMs = p;
                }
            } else if (rawDate !== undefined && rawDate !== null && rawDate !== '') {
                const p = parseCalendarDateMs(rawDate);
                if (!isNaN(p)) rawStartMs = p;
            }

            const hasStart = rawStartMs !== null;
            const hasEnd = rawEndMs !== null;
            const parsedStart = hasStart ? rawStartMs : rawEndMs;
            const parsedEnd = hasEnd ? rawEndMs : rawStartMs;

            if (parsedStart !== null && !isNaN(parsedStart)) {
                vRow._timeStart = parsedStart;
                vRow._timeEnd = (parsedEnd !== null && !isNaN(parsedEnd)) ? parsedEnd : parsedStart;
                vRow._isIncompleteDate = !!(dateCol.hasEndDate && (hasStart !== hasEnd));
                if (vRow._timeEnd < vRow._timeStart) {
                    let temp = vRow._timeStart; vRow._timeStart = vRow._timeEnd; vRow._timeEnd = temp;
                }
            }
            viewRows.push(vRow);
        });

        viewRows = AdvancedTable.filterRows(viewRows, state);
        viewRows = AdvancedTable.sortRows(viewRows, state);

        const eventsByDate = {};
        let unscheduledRows = [];

        viewRows.forEach(r => {
            if (!r._timeStart) {
                unscheduledRows.push(r);
            } else {
                let startDay = new Date(r._timeStart).setHours(0, 0, 0, 0);
                let endDay = new Date(r._timeEnd).setHours(0, 0, 0, 0);
                let iter = new Date(startDay);
                while (iter.getTime() <= endDay) {
                    let t = iter.getTime();
                    if (!eventsByDate[t]) eventsByDate[t] = [];
                    eventsByDate[t].push(r);
                    iter.setDate(iter.getDate() + 1);
                }
            }
        });

        // Ordinamento cronologico garantito per orario di inizio in ogni giornata (per tutte le viste)
        Object.keys(eventsByDate).forEach(dayKey => {
            eventsByDate[dayKey].sort((a, b) => a._timeStart - b._timeStart || a._timeEnd - b._timeEnd);
        });

        let monthName = focusDate.toLocaleString(currentLocale, { month: 'long', year: 'numeric' }).toUpperCase();
        if (mode === 'year') {
            monthName = I18n.t('calendar_view.year_header', { year: focusDate.getFullYear() });
        } else if (mode === 'week' || mode === 'workweek') {
            const startOfWeek = new Date(focusDate);
            const day = startOfWeek.getDay();
            const diff = startOfWeek.getDate() - day + (day === 0 ? -6 : 1);
            startOfWeek.setDate(diff);
            const endOfWeek = new Date(startOfWeek);
            endOfWeek.setDate(startOfWeek.getDate() + (mode === 'workweek' ? 4 : 6));
            monthName = `${startOfWeek.getDate()} ${startOfWeek.toLocaleString(currentLocale, { month: 'short' })} - ${endOfWeek.getDate()} ${endOfWeek.toLocaleString(currentLocale, { month: 'short', year: 'numeric' })}`;
        } else if (mode === 'day') {
            monthName = focusDate.toLocaleString(currentLocale, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }).toUpperCase();
        }

        let zoomControls = '';
        if ((mode === 'week' || mode === 'workweek' || mode === 'day') && isTimeCol) {
            zoomControls = `
                <button class="adv-add-btn adv-cal-zoom-btn" onclick="AdvancedCalendar.changeZoom(event, '${tableId}', -10)" title="${I18n.t('calendar_view.zoom_out_hours')}">${Icons.zoomOut}</button>
                <button class="adv-add-btn adv-cal-zoom-btn" onclick="AdvancedCalendar.changeZoom(event, '${tableId}', 10)" title="${I18n.t('calendar_view.zoom_in_hours')}">${Icons.zoomIn}</button>
            `;
        }

        html += `<div class="adv-cal-nav-bar">
            <div class="adv-cal-nav-group">
                <button class="adv-add-btn adv-cal-nav-btn" onclick="AdvancedCalendar.navigate(event, '${tableId}', -1)">${Icons.chevronLeft}</button>
                <button class="adv-add-btn adv-cal-today-btn" onclick="AdvancedCalendar.navigate(event, '${tableId}', 0)">${I18n.t('calendar_view.today')}</button>
                <button class="adv-add-btn adv-cal-nav-btn" onclick="AdvancedCalendar.navigate(event, '${tableId}', 1)">${Icons.chevronRight}</button>
                <span class="adv-cal-title-wrap">
                    <button type="button" id="adv-cal-title-btn-${tableId}" class="adv-cal-title-btn"
                            onclick="AdvancedCalendar.openDatePicker(event, '${tableId}')"
                            title="${I18n.t('calendar_view.jump_to_date')}">${monthName}</button>
                    ${mode !== 'year' ? `<input type="${pickerInputType}" id="adv-cal-date-picker-${tableId}" class="adv-cal-date-picker-hidden" value="${pickerInputValue}"
                           onchange="AdvancedCalendar.jumpToDate(event, '${tableId}', this.value)">` : ''}
                </span>
            </div>
            <div class="adv-cal-view-group">
                ${zoomControls}
                <button class="adv-add-btn adv-cal-mode-btn ${mode === 'year' ? 'active' : ''}" onclick="AdvancedCalendar.changeMode(event, '${tableId}', 'year')">${I18n.t('calendar_view.year')}</button>
                <button class="adv-add-btn adv-cal-mode-btn ${mode === 'month' ? 'active' : ''}" onclick="AdvancedCalendar.changeMode(event, '${tableId}', 'month')">${I18n.t('calendar_view.month')}</button>
                <button class="adv-add-btn adv-cal-mode-btn ${mode === 'week' ? 'active' : ''}" onclick="AdvancedCalendar.changeMode(event, '${tableId}', 'week')">${I18n.t('calendar_view.week')}</button>
                <button class="adv-add-btn adv-cal-mode-btn ${mode === 'workweek' ? 'active' : ''}" onclick="AdvancedCalendar.changeMode(event, '${tableId}', 'workweek')">${I18n.t('calendar_view.workweek')}</button>
                <button class="adv-add-btn adv-cal-mode-btn ${mode === 'day' ? 'active' : ''}" onclick="AdvancedCalendar.changeMode(event, '${tableId}', 'day')">${I18n.t('calendar_view.day')}</button>
            </div>
        </div>`;

        html += `<div class="adv-cal-wrapper" onpointerdown="AdvancedCalendar.handlePointerDown(event)" onpointerup="AdvancedCalendar.handlePointerUp(event, '${tableId}')">`;

        // Calcolo delle colonne visibili
        const viewId = 'calendar_' + dateColId;
        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols : [];
        const visibleCols = state.columns.filter(c => !c.hidden && !hiddenList.includes(c.id));
        const titleCol = visibleCols.length > 0 ? visibleCols[0] : state.columns[0];
        const propCols = visibleCols.filter(c => c.id !== titleCol.id && c.id !== dateColId);
        const hasCalcVisibleProp = [titleCol, ...propCols].some(c => c && ['formula', 'rollup', 'relation_backlink'].includes(c.type));
        const refreshedEventIds = new Set();
        const ensureFreshVisibleRow = (r) => {
            if (!hasCalcVisibleProp || mustRebuildDateVRow || refreshedEventIds.has(r.id)) return r;
            const vRow = AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);
            r.virtualCells = vRow.virtualCells;
            refreshedEventIds.add(r.id);
            return r;
        };

        // --- VISTA ANNUALE ---
        if (mode === 'year') {
            const year = focusDate.getFullYear();
            const daysInitials = (I18n.dict[currentLocale]?.calendar_view?.days_initials) || ['L', 'M', 'M', 'G', 'V', 'S', 'D'];
            
            html += `<div class="adv-scroll-container adv-cal-year-grid">`;

            for (let m = 0; m < 12; m++) {
                const firstDay = new Date(year, m, 1);
                const monthDisplayTitle = firstDay.toLocaleString(currentLocale, { month: 'long' });
                const capitalMonthTitle = monthDisplayTitle.charAt(0).toUpperCase() + monthDisplayTitle.slice(1);
                const lastDay = new Date(year, m + 1, 0).getDate();
                let startOffset = firstDay.getDay() - 1;
                if (startOffset === -1) startOffset = 6;

                html += `<div data-cal-month="${m}" class="adv-cal-year-card">`;
                
                const targetMs = firstDay.getTime();
                html += `<div class="adv-cal-year-card-header" onclick="AdvancedCalendar.expandMonthView(event, '${tableId}', ${targetMs})" title="${I18n.t('calendar_view.switch_to_month')}">${capitalMonthTitle}</div>`;
                
                html += `<div class="adv-cal-year-weekdays">
                            ${daysInitials.map(di => `<div>${di}</div>`).join('')}
                         </div>`;
                html += `<div class="adv-cal-year-days">`;

                // Spazi vuoti per inizio mese
                for (let i = 0; i < startOffset; i++) {
                    html += `<div></div>`;
                }

                // Giorni
                for (let d = 1; d <= lastDay; d++) {
                    const currentGridDate = new Date(year, m, d).setHours(0,0,0,0);
                    const isToday = currentGridDate === new Date().setHours(0,0,0,0);
                    const events = eventsByDate[currentGridDate] || [];
                    const eventCount = events.length;

                    let dayClasses = 'adv-cal-year-day';
                    if (isToday) dayClasses += ' is-today';
                    if (eventCount > 0) dayClasses += ' has-events';

                    let heatmapBg = '';
                    if (eventCount > 6) heatmapBg = 'style="background:color-mix(in srgb, var(--accent-color) 30%, transparent);"';
                    else if (eventCount > 3) heatmapBg = 'style="background:color-mix(in srgb, var(--accent-color) 20%, transparent);"';
                    else if (eventCount > 0) heatmapBg = 'style="background:color-mix(in srgb, var(--accent-color) 10%, transparent);"';

                    const clickEvent = eventCount > 0 ? `onclick="AdvancedCalendar.expandDayView(event, '${tableId}', ${currentGridDate})"` : '';

                    html += `
                        <div class="${dayClasses}" ${heatmapBg} ${clickEvent}>
                            ${d}
                            ${eventCount > 0 ? `<div class="adv-cal-year-badge" style="padding: 1px 4px;">${eventCount}</div>` : ''}
                        </div>
                    `;
                }

                html += `</div></div>`;
            }

            html += `</div></div>`;
            bodyContainer.innerHTML = html;

            // Scorrimento automatico al mese corrente (o preservazione dello scroll manuale precedente)
            const yearScroll = bodyContainer.querySelector('.adv-cal-year-grid');
            if (yearScroll) {
                if (prevScrollY > 0) {
                    yearScroll.scrollTop = prevScrollY;
                } else {
                    const now = new Date();
                    if (year === now.getFullYear()) {
                        const currentMonthCard = yearScroll.querySelector(`[data-cal-month="${now.getMonth()}"]`);
                        if (currentMonthCard) {
                            yearScroll.scrollTop = Math.max(0, currentMonthCard.offsetTop - 15);
                        }
                    }
                }
            }
            return;
        }

        const renderEventStandard = (r) => {
            r = ensureFreshVisibleRow(r);
            let tVal = r.virtualCells[titleCol.id] || I18n.t('editor.untitled');
            if (titleCol.type === 'record_note') {
                const noteObj = typeof Store !== 'undefined' ? Store.getNote(tVal) : null;
                if (noteObj) tVal = noteObj.title || I18n.t('editor.untitled');
            }
            tVal = String(tVal).replace(/</g, '&lt;').replace(/>/g, '&gt;');
            
            const { barColor, barBg } = AdvancedTable.resolveSelectBarColors(state, selectCol, r, 'var(--accent-color)', 'rgba(37, 99, 235, 0.1)');
            const bgStyle = r._isIncompleteDate
                ? `background-color:${barBg}; background-image:repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(128,128,128,0.14) 5px, rgba(128,128,128,0.14) 10px); border:1px dashed ${barColor}; border-left:3px dashed ${barColor};`
                : `background:${barBg}; border-left:3px solid ${barColor};`;

            const dragAttrs = canDrag ? `draggable="true" ondragstart="AdvancedCalendar.onDragStart(event, '${tableId}', '${r.id}')" ondragend="AdvancedCalendar.onDragEnd(event)"` : '';
            const cursor = canDrag ? 'cursor:grab;' : 'cursor:pointer;';

            let timeLabelHtml = '';
            let timeLabelText = '';
            if (isTimeCol && r._timeStart) {
                const d = new Date(r._timeStart);
                timeLabelText = d.toLocaleTimeString(currentLocale, { hour: '2-digit', minute: '2-digit' });
                timeLabelHtml = `<span class="adv-cal-event-time-inline">${timeLabelText}</span>`;
            }

            const tooltipHtml = AdvancedTable.buildEventTooltipHTML(tVal, timeLabelText, r, propCols);

            let extraClasses = 'adv-cal-event-std';
            if (mode !== 'month') extraClasses += ' is-multiline';
            if (mode === 'day') extraClasses += ' is-day';

            let extraPropsHtml = '';
            if (mode !== 'month' && propCols.length > 0) {
                const rowsInner = AdvancedCalendar._renderPropRowsHtml(tableId, r, propCols, state, mode, 1);
                if (rowsInner) {
                    extraPropsHtml = `<div class="adv-cal-event-props">${rowsInner}</div>`;
                }
            }

            return `
                <div class="${extraClasses}" ${dragAttrs} style="${bgStyle} ${cursor}"
                     onclick="AdvancedTable.openRecordView('${tableId}', '${r.id}')" data-tooltip="${tooltipHtml}">
                    ${timeLabelHtml}${tVal}
                    ${extraPropsHtml}
                </div>
            `;
        };

        const renderEventAbsolute = (r, gridDateMs, pxPerHour, colIdx, colCount) => {
            r = ensureFreshVisibleRow(r);
            let tVal = r.virtualCells[titleCol.id] || I18n.t('editor.untitled');
            if (titleCol.type === 'record_note') {
                const noteObj = typeof Store !== 'undefined' ? Store.getNote(tVal) : null;
                if (noteObj) tVal = noteObj.title || I18n.t('editor.untitled');
            }
            tVal = String(tVal).replace(/</g, '&lt;').replace(/>/g, '&gt;');
            
            const { barColor, barBg } = AdvancedTable.resolveSelectBarColors(state, selectCol, r, 'var(--accent-color)', 'var(--accent-soft-border)');
            const textCol = 'var(--text-primary)';
            const boxStyle = r._isIncompleteDate
                ? `background-color:${barBg}; background-image:repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(128,128,128,0.14) 5px, rgba(128,128,128,0.14) 10px); border:1.5px dashed ${barColor};`
                : `background:${barBg}; border:1px solid ${barColor};`;

            let sMs = Math.max(r._timeStart, gridDateMs);
            let eMs = Math.min(r._timeEnd, gridDateMs + 86400000);

            let durationHours = (eMs - sMs) / 3600000;
            if (durationHours <= 0) durationHours = 0.5;

            let startHour = (sMs - gridDateMs) / 3600000;

            const topPx = startHour * pxPerHour;
            const heightPx = durationHours * pxPerHour;

            let widthPct = 100 / colCount;
            let leftPct = colIdx * widthPct;

            widthPct = `calc(${widthPct}% - 2px)`;
            leftPct = `calc(${leftPct}% + 1px)`;

            const dragAttrs = canDrag ? `draggable="true" ondragstart="AdvancedCalendar.onDragStart(event, '${tableId}', '${r.id}')" ondragend="AdvancedCalendar.onDragEnd(event)"` : '';
            const cursor = canDrag ? 'cursor:grab;' : 'cursor:pointer;';
            const dayClass = mode === 'day' ? ' is-day' : '';
            const handleH = heightPx < 28 ? 4 : 5;
            const handleBaseStyle = `position:absolute; left:0; right:0; height:${handleH}px; min-height:0; padding:0; margin:0; line-height:0; font-size:0; cursor:ns-resize; z-index:12; display:block;`;
            const topResizeHandle = (canDrag && dateCol.hasEndDate && sMs === r._timeStart) ?
                `<span style="top:0; ${handleBaseStyle}" onmousedown="AdvancedCalendar.startResize(event, '${tableId}', '${r.id}', 'start')"></span>` : '';
            const bottomResizeHandle = (canDrag && dateCol.hasEndDate && eMs === r._timeEnd) ?
                `<span style="bottom:0; ${handleBaseStyle}" onmousedown="AdvancedCalendar.startResize(event, '${tableId}', '${r.id}', 'end')"></span>` : '';

            const timeLabelText = new Date(sMs).toLocaleTimeString(currentLocale, { hour: '2-digit', minute: '2-digit' });

            let extraPropsHtml = '';
            if (propCols.length > 0) {
                const rowsInner = AdvancedCalendar._renderPropRowsHtml(tableId, r, propCols, state, mode, colCount);
                if (rowsInner) {
                    extraPropsHtml = `<div class="adv-cal-event-props">${rowsInner}</div>`;
                }
            }

            const tooltipHtml = AdvancedTable.buildEventTooltipHTML(tVal, timeLabelText, r, propCols);

            return `
                <div class="adv-cal-event-abs${dayClass}" ${dragAttrs} style="top:${topPx}px; left:${leftPct}; width:${widthPct}; height:${heightPx}px; ${boxStyle} color:${textCol}; ${cursor}"
                     data-base-height="${heightPx}"
                     onclick="AdvancedTable.openRecordView('${tableId}', '${r.id}')" data-tooltip="${tooltipHtml}">
                    ${topResizeHandle}
                    <div class="adv-cal-abs-title">${tVal}</div>
                    ${extraPropsHtml}
                    ${bottomResizeHandle}
                </div>
            `;
        };

        const layoutDayEvents = (events) => {
            if (events.length === 0) return [];
            const minVisualDurationMs = 30 * 60000;
            const getVisualEnd = (ev) => Math.max(ev._timeEnd, ev._timeStart + minVisualDurationMs);

            const sorted = [...events].sort((a, b) => a._timeStart - b._timeStart || getVisualEnd(b) - getVisualEnd(a));
            let formattedEvents = [];

            const flushCluster = (cluster) => {
                let columns = [];
                cluster.forEach(ev => {
                    let placed = false;
                    for (let i = 0; i < columns.length; i++) {
                        const colLastEvent = columns[i][columns[i].length - 1];
                        if (ev._timeStart >= getVisualEnd(colLastEvent)) {
                            columns[i].push(ev);
                            placed = true;
                            break;
                        }
                    }
                    if (!placed) columns.push([ev]);
                });

                const colCount = columns.length;
                columns.forEach((col, idx) => {
                    col.forEach(ev => {
                        formattedEvents.push({ record: ev, colIdx: idx, colCount: colCount });
                    });
                });
            };

            let cluster = [];
            let clusterMaxEnd = -Infinity;

            sorted.forEach(ev => {
                const evEnd = getVisualEnd(ev);
                if (cluster.length > 0 && ev._timeStart >= clusterMaxEnd) {
                    flushCluster(cluster);
                    cluster = [ev];
                    clusterMaxEnd = evEnd;
                } else {
                    cluster.push(ev);
                    if (evEnd > clusterMaxEnd) clusterMaxEnd = evEnd;
                }
            });

            if (cluster.length > 0) flushCluster(cluster);
            return formattedEvents;
        };

        const buildTimeGrid = (pxPerHour) => {
            let gridHtml = `<div class="adv-cal-time-grid">`;
            for (let h = 0; h < 24; h++) {
                gridHtml += `<div class="adv-cal-time-slot" style="height:${pxPerHour}px; min-height:${pxPerHour}px;"></div>`;
            }
            gridHtml += `</div>`;
            return gridHtml;
        };

        const buildTimeAxis = (pxPerHour) => {
            let axisHtml = `<div class="adv-cal-time-axis">`;
            for (let h = 0; h < 24; h++) {
                axisHtml += `<div class="adv-cal-time-axis-slot" style="height:${pxPerHour}px; min-height:${pxPerHour}px;">
                                <span class="adv-cal-time-axis-label">${h === 0 ? '' : h + ':00'}</span>
                             </div>`;
            }
            axisHtml += `</div>`;
            return axisHtml;
        };

        const nowObj = new Date();
        const todayMidnightMs = new Date(nowObj.getFullYear(), nowObj.getMonth(), nowObj.getDate()).getTime();
        const nowHourFloat = nowObj.getHours() + (nowObj.getMinutes() / 60);
        const buildNowIndicator = (dayMs, pxPerHour) => {
            if (!isTimeCol || dayMs !== todayMidnightMs) return '';
            const nowTopPx = nowHourFloat * pxPerHour;
            return `<div class="adv-cal-now-line" style="top:${nowTopPx}px;">
                        <div class="adv-cal-now-dot"></div>
                    </div>`;
        };

        const daysShort = (I18n.dict[currentLocale]?.calendar_view?.days_short) || ['LUN', 'MAR', 'MER', 'GIO', 'VEN', 'SAB', 'DOM'];

        // Intervallo orario complessivo degli eventi nel periodo visualizzato (per auto-scroll intelligente in week/workweek/day)
        let periodMinHour = Infinity;
        let periodMaxHour = -Infinity;
        const trackDayHourBounds = (dayEvents, dayStartMs) => {
            dayEvents.forEach(ev => {
                const sMs = Math.max(ev._timeStart, dayStartMs);
                const eMs = Math.min(ev._timeEnd, dayStartMs + 86400000);
                const sHour = (sMs - dayStartMs) / 3600000;
                const eHour = Math.max(sHour + 0.5, (eMs - dayStartMs) / 3600000);
                if (sHour < periodMinHour) periodMinHour = sHour;
                if (eHour > periodMaxHour) periodMaxHour = eHour;
            });
        };

        if (mode === 'month') {
            const year = focusDate.getFullYear();
            const month = focusDate.getMonth();
            const firstDay = new Date(year, month, 1);

            let startOffset = firstDay.getDay() - 1;
            if (startOffset === -1) startOffset = 6;

            const startDate = new Date(firstDay);
            startDate.setDate(startDate.getDate() - startOffset);

            html += `<div class="adv-cal-month-header">
                        ${daysShort.map(ds => `<div>${ds}</div>`).join('')}
                     </div>`;

            html += `<div class="adv-cal-month-grid">`;

            const MAX_MONTH_EVENTS = 3;

            for (let i = 0; i < 42; i++) {
                const currentGridDate = new Date(startDate);
                currentGridDate.setDate(startDate.getDate() + i);
                currentGridDate.setHours(0, 0, 0, 0);

                const isCurrentMonth = currentGridDate.getMonth() === month;
                const isToday = currentGridDate.getTime() === todayMidnightMs;
                const dayStr = `<span class="adv-cal-day-num${isToday ? ' is-today' : ''}">${currentGridDate.getDate()}</span>`;

                const events = eventsByDate[currentGridDate.getTime()] || [];
                
                const dblClick = (isEdit && !isReadOnlyDateCol) ? `ondblclick="AdvancedCalendar.createRecord(event, '${tableId}', '${currentGridDate.getTime()}')"` : '';
                const dropClass = canDrag ? ' adv-cal-droppable' : '';
                const dropHandlers = canDrag ? `ondragover="AdvancedCalendar.onDragOver(event)" ondragleave="AdvancedCalendar.onDragLeave(event)" ondrop="AdvancedCalendar.onDrop(event, '${tableId}', '${currentGridDate.getTime()}')"` : '';

                let eventsHtml = '';
                for(let k = 0; k < Math.min(events.length, MAX_MONTH_EVENTS); k++) {
                    eventsHtml += renderEventStandard(events[k]);
                }
                
                if (events.length > MAX_MONTH_EVENTS) {
                    eventsHtml += `<div class="adv-cal-more-btn" onclick="AdvancedCalendar.expandDayView(event, '${tableId}', ${currentGridDate.getTime()})">${I18n.t('calendar_view.more_events', { count: events.length - MAX_MONTH_EVENTS })}</div>`;
                }

                html += `<div class="adv-cal-day-cell ${isCurrentMonth ? 'is-current-month' : 'is-other-month'}${dropClass}" ${dropHandlers} ${dblClick}>
                            <div class="adv-cal-day-label${isCurrentMonth ? ' is-current-month' : ''}${isToday ? ' is-today' : ''}" onclick="AdvancedCalendar.expandDayView(event, '${tableId}', ${currentGridDate.getTime()})" title="${I18n.t('calendar_view.day')}">${dayStr}</div>
                            <div class="adv-cal-day-content adv-scroll-container">
                                ${eventsHtml}
                            </div>
                         </div>`;
            }
            html += `</div>`;
        }
        else if (mode === 'week' || mode === 'workweek') {
            const weekDaysCount = mode === 'workweek' ? 5 : 7;
            const pxPerHour = state.calendarZoom || 40;
            const startOfWeek = new Date(focusDate);
            const day = startOfWeek.getDay();
            const diff = startOfWeek.getDate() - day + (day === 0 ? -6 : 1);
            startOfWeek.setDate(diff);
            startOfWeek.setHours(0, 0, 0, 0);

            html += `<div class="adv-scroll-container adv-cal-week-container">`;

            html += `<div class="adv-cal-week-header">`;
            if (isTimeCol) html += `<div class="adv-cal-week-corner"></div>`;
            html += `<div class="adv-cal-week-days" style="grid-template-columns: repeat(${weekDaysCount}, 1fr);">`;

            const daysNames = (I18n.dict[currentLocale]?.calendar_view?.days_long) || ['Lunedì', 'Martedì', 'Mercoledì', 'Giovedì', 'Venerdì', 'Sabato', 'Domenica'];
            for (let i = 0; i < weekDaysCount; i++) {
                const currentGridDate = new Date(startOfWeek);
                currentGridDate.setDate(startOfWeek.getDate() + i);
                const isToday = currentGridDate.getTime() === todayMidnightMs;
                const dayStr = isToday ? `<span class="adv-cal-week-day-num-badge">${currentGridDate.getDate()}</span>` : currentGridDate.getDate();

                html += `<div class="adv-cal-week-day-head" onclick="AdvancedCalendar.expandDayView(event, '${tableId}', ${currentGridDate.getTime()})" title="${I18n.t('calendar_view.day')}">
                            <div class="adv-cal-week-day-name">${daysNames[i]}</div>
                            <div class="adv-cal-week-day-num${isToday ? ' is-today' : ''}">${dayStr}</div>
                         </div>`;
            }
            html += `</div></div>`;

            html += `<div class="adv-cal-week-scroll">`;
            if (isTimeCol) html += buildTimeAxis(pxPerHour);

            html += `<div class="adv-cal-week-body" style="grid-template-columns: repeat(${weekDaysCount}, 1fr); ${isTimeCol ? `height:${pxPerHour * 24}px;` : 'height:100%;'}">`;

            for (let i = 0; i < weekDaysCount; i++) {
                const currentGridDate = new Date(startOfWeek);
                currentGridDate.setDate(startOfWeek.getDate() + i);
                const dayMs = currentGridDate.getTime();
                const events = eventsByDate[dayMs] || [];
                if (isTimeCol && events.length > 0) trackDayHourBounds(events, dayMs);
                
                const dblClick = (isEdit && !isReadOnlyDateCol) ? `ondblclick="AdvancedCalendar.createRecord(event, '${tableId}', '${dayMs}', ${isTimeCol ? pxPerHour : 'null'})"` : '';
                const dropClass = canDrag ? ' adv-cal-droppable' : '';
                const dropHandlers = canDrag ? `ondragover="AdvancedCalendar.onDragOver(event)" ondragleave="AdvancedCalendar.onDragLeave(event)" ondrop="AdvancedCalendar.onDrop(event, '${tableId}', '${dayMs}')"` : '';

                html += `<div class="adv-cal-week-col${dropClass}" ${dropHandlers} ${dblClick}>`;
                if (isTimeCol) {
                    html += buildTimeGrid(pxPerHour);
                    html += buildNowIndicator(dayMs, pxPerHour);
                    const formattedEvents = layoutDayEvents(events);
                    html += `<div class="adv-cal-abs-layer">${formattedEvents.map(e => renderEventAbsolute(e.record, dayMs, pxPerHour, e.colIdx, e.colCount)).join('')}</div>`;
                } else {
                    html += `<div class="adv-scroll-container adv-cal-week-std-list">${events.map(e => renderEventStandard(e)).join('')}</div>`;
                }
                html += `</div>`;
            }
            html += `</div></div></div>`;
        }
        else if (mode === 'day') {
            const pxPerHour = state.calendarZoom || 40;
            const targetTime = new Date(focusDate).setHours(0, 0, 0, 0);
            const events = eventsByDate[targetTime] || [];
            if (isTimeCol && events.length > 0) trackDayHourBounds(events, targetTime);

            html += `<div class="adv-scroll-container adv-cal-day-scroll">`;

            if (isTimeCol) html += buildTimeAxis(pxPerHour);

            const dblClick = (isEdit && !isReadOnlyDateCol) ? `ondblclick="AdvancedCalendar.createRecord(event, '${tableId}', '${targetTime}', ${isTimeCol ? pxPerHour : 'null'})"` : '';
            const dropClass = canDrag ? ' adv-cal-droppable' : '';
            const dropHandlers = canDrag ? `ondragover="AdvancedCalendar.onDragOver(event)" ondragleave="AdvancedCalendar.onDragLeave(event)" ondrop="AdvancedCalendar.onDrop(event, '${tableId}', '${targetTime}')"` : '';

            html += `<div class="adv-cal-day-body${dropClass}" ${dblClick} ${dropHandlers}>`;

            if (isTimeCol) {
                html += buildTimeGrid(pxPerHour);
                html += buildNowIndicator(targetTime, pxPerHour);
                const formattedEvents = layoutDayEvents(events);
                html += `<div class="adv-cal-abs-layer" style="height:${pxPerHour * 24}px;">${formattedEvents.map(e => renderEventAbsolute(e.record, targetTime, pxPerHour, e.colIdx, e.colCount)).join('')}</div>`;
            } else {
                if (events.length === 0) {
                    html += `<div class="adv-cal-day-empty">${I18n.t('calendar_view.no_events_day')}</div>`;
                } else {
                    html += `<div class="adv-cal-day-events-std">${events.map(e => renderEventStandard(e)).join('')}</div>`;
                }
            }

            html += `</div></div>`;
        }

        html += `</div>`;

        if (unscheduledRows.length > 0) {
            html += `<div class="adv-cal-unscheduled">
                        <b class="adv-cal-unscheduled-title">${Icons.alertTriangle} ${I18n.t('calendar_view.unscheduled_records', { count: unscheduledRows.length })}</b> 
                        ${unscheduledRows.map(r => {
                            r = ensureFreshVisibleRow(r);
                            let tTitle = r.virtualCells[titleCol.id] || I18n.t('editor.untitled');
                            if (titleCol.type === 'record_note') {
                                const noteObj = typeof Store !== 'undefined' ? Store.getNote(tTitle) : null;
                                if (noteObj) tTitle = noteObj.title || I18n.t('editor.untitled');
                            }
                            tTitle = String(tTitle).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                            
                            return `<span class="adv-cal-unscheduled-item" draggable="${canDrag ? 'true' : 'false'}" 
                                  ${canDrag ? `ondragstart="AdvancedCalendar.onDragStart(event, '${tableId}', '${r.id}')" ondragend="AdvancedCalendar.onDragEnd(event)"` : ''}
                                  style="cursor:${canDrag ? 'grab' : 'pointer'};" 
                                  onclick="AdvancedTable.openRecordView('${tableId}', '${r.id}')">
                                ${tTitle}
                            </span>`;
                        }).join('')}
                     </div>`;
        }

        bodyContainer.innerHTML = html;

        const targetScroll = bodyContainer.querySelector('.adv-scroll-container, .adv-cal-week-container');
        if (targetScroll) {
            if (prevScrollX > 0 || prevScrollY > 0) {
                targetScroll.scrollLeft = prevScrollX;
                targetScroll.scrollTop = prevScrollY;
            } else if ((mode === 'week' || mode === 'workweek' || mode === 'day') && isTimeCol && periodMinHour < Infinity) {
                const pxPerHour = state.calendarZoom || 40;
                const viewHeight = targetScroll.clientHeight || 550;
                const visibleHours = viewHeight / pxPerHour;

                let idealTopHour = Math.max(0, periodMinHour - 0.5);
                if (periodMaxHour + 0.5 - idealTopHour > visibleHours && (periodMaxHour - periodMinHour + 1) <= visibleHours) {
                    idealTopHour = Math.max(0, periodMaxHour + 0.5 - visibleHours);
                }
                targetScroll.scrollTop = Math.round(idealTopHour * pxPerHour);
            }
        }
    }
};