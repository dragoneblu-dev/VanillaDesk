/**
 * AdvancedTableAutomations-Core.js
 * ENGINE LOGICO: Valutazione delle regole (evaluate), parsing date, esecuzione massiva.
 * Valutazione indipendente dall'interfaccia per i Database di Sistema.
 * Supporto per Opacità Dinamica nell'azione color_row.
 * Isolamento tra azioni globali (scatto singolo) e azioni a riga nel Cron Engine.
 * FEAT RECORD NOTE PROPS: Valutazione condizioni e mutazione azioni per tutte le proprietà
 * e i tag associati alla nota (SYS_PROPERTIES_DB) tramite identificatori {colId}_PROP_{propColId}.
 * FIX SYS_PROPERTIES SYNC: Risolto bug di sovrascrittura stato su mutazioni interne a SYS_PROPERTIES_DB.
 * FEAT TRIGGER FROM PROPERTY CHANGE: Propagazione bidirezionale automatica dei cambi tag/proprietà 
 * delle note verso qualsiasi database collegato tramite triggerFromPropertyChange.
 * FIX GLOBAL WINDOW EXPORT: Esposizione esplicita dell'istanza su window.AdvancedAutomations per interoperabilità e test.
 * REFACTOR TYPE GUARDS: Sfrutta AppState.getRelationalDatabaseIds() eliminando iterazioni su widget non-tabellari.
 * REFACTOR I18N: Sostituzione integrale di alert, messaggi di validazione, toast e conferme con chiavi multilingua I18n.t().
 * FIX CORE AUTOMATIONS: Prevenuta la moltiplicazione Nx delle azioni globali in Cron/CrossDB, corretto salvataggio record_note
 * (_isDirty + rowChanged + esclusione cestino), lettura virtualCells per oldRowContext su formula/rollup, propagazione
 * locale in ricorsione (crossDbTriggerId = null + snapshot pre-regola), validazione DB eliminati e blocco salvataggio
 * regole invalide, supporto autoincrement e selezione colonna testuale target in insert_row.
 * FIX ASYNC PERSISTENCE: Aggiunto Store.triggerAutoSave() in startCronEngine, triggerOnLoad, triggerFromNoteChange e triggerFromPropertyChange a valle delle mutazioni.
 * FIX CRON CATCH-UP & PRUNING: Check ogni 30s con catch-up sicuro (24h su exact_date/datetime, giornaliero su ricorrenti
 * senza sparo retroattivo su saveAutomation) e pruning automatico delle chiavi obsolete in auto._firedDates.
 * FIX LOOP, ON-LOAD & STOP_EXECUTION: Blocco cicli insert_row/cross-DB tramite callChain per-catena; guard anti-burst ed esclusione _cited_ in triggerOnLoad; break immediato su stop_execution.
 */

const AdvancedAutomations = {
    _tempAuto: null,
    _toastTimer: null,
    _cronTimer: null,
    _autoToastTimer: null, 
    _onLoadGuard: new Map(),

    _notifyFired: () => {
        clearTimeout(AdvancedAutomations._autoToastTimer);
        AdvancedAutomations._autoToastTimer = setTimeout(() => {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('adv_auto_core.toast_executed'), "auto");
            }
        }, 800); 
    },

    startCronEngine: () => {
        if (AdvancedAutomations._cronTimer) clearInterval(AdvancedAutomations._cronTimer);
        const CATCH_UP_MS = 24 * 60 * 60 * 1000;
        const STALE_DATETIME_MS = 48 * 60 * 60 * 1000;
        
        AdvancedAutomations._cronTimer = setInterval(async () => {
            if (!AppState.databases) return;

            const now = new Date();
            const nowMs = now.getTime();
            const currentDay = now.getDay(); 
            const mm = String(now.getMonth() + 1).padStart(2, '0');
            const dd = String(now.getDate()).padStart(2, '0');
            const currentHourMinute = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');
            const currentMinuteStr = `${now.getFullYear()}-${mm}-${dd} ${currentHourMinute}`;
            const todayStr = `${now.getFullYear()}-${mm}-${dd}`;
            let anyDbPersisted = false;

            for (const tId of AppState.getRelationalDatabaseIds()) {
                const state = AppState.databases[tId];
                if (!state || !state.automations || state.isPivot || state.isLinkedView) continue;

                const validRowIds = new Set((state.rows || []).map(r => r.id));

                for (const auto of state.automations) {
                    if (!auto.active || !auto.isValid) continue;

                    const timerTrigger = auto.triggers.find(t => t.colId === 'SYS_TIMER');
                    if (!timerTrigger) continue;

                    let isTimeTriggerFired = false;
                    let fireForSpecificRows = [];
                    let didPruneFiredDates = false;

                    if (timerTrigger.operator === 'col_reference') {
                        const dateColId = timerTrigger.value;
                        const colDef = state.columns.find(c => c.id === dateColId);
                        const offsetMins = parseInt(timerTrigger.dateShift) || 0;

                        if (auto._firedDates && typeof auto._firedDates === 'object') {
                            Object.keys(auto._firedDates).forEach(key => {
                                const firedVal = auto._firedDates[key];
                                if (!validRowIds.has(key)) {
                                    delete auto._firedDates[key];
                                    didPruneFiredDates = true;
                                } else if (colDef && colDef.type === 'date' && firedVal !== todayStr) {
                                    delete auto._firedDates[key];
                                    didPruneFiredDates = true;
                                } else if (colDef && colDef.type !== 'date' && typeof firedVal === 'string') {
                                    const parsedFiredMs = AdvancedAutomations._parseDateFuzzy(firedVal.replace(' ', 'T'));
                                    if (isNaN(parsedFiredMs) || (nowMs - parsedFiredMs) > STALE_DATETIME_MS) {
                                        delete auto._firedDates[key];
                                        didPruneFiredDates = true;
                                    }
                                }
                            });
                        }
                        
                        if (state.rows && colDef) {
                            state.rows.forEach(row => {
                                // Mappa in virtual row per leggere eventuali rollup di date
                                const vRow = AdvancedTable.buildVirtualRow(tId, row, state);
                                const cellVal = vRow.virtualCells[dateColId] !== undefined ? vRow.virtualCells[dateColId] : row.cells[dateColId];
                                
                                if (cellVal) {
                                    const targetMs = AdvancedAutomations._parseDateFuzzy(typeof cellVal === 'object' ? cellVal.start : cellVal);
                                    if (!isNaN(targetMs)) {
                                        const triggerTimeMs = targetMs + (offsetMins * 60000);
                                        const triggerDate = new Date(triggerTimeMs);
                                        
                                        const t_mm = String(triggerDate.getMonth() + 1).padStart(2, '0');
                                        const t_dd = String(triggerDate.getDate()).padStart(2, '0');

                                        if (colDef.type === 'date') {
                                            const triggerDateStr = `${triggerDate.getFullYear()}-${t_mm}-${t_dd}`;
                                            
                                            if (triggerDateStr === todayStr) {
                                                auto._firedDates = auto._firedDates || {};
                                                if (auto._firedDates[row.id] !== todayStr) {
                                                    auto._firedDates[row.id] = todayStr;
                                                    fireForSpecificRows.push(row.id);
                                                }
                                            }
                                        } else {
                                            const triggerStr = `${triggerDate.getFullYear()}-${t_mm}-${t_dd} ${String(triggerDate.getHours()).padStart(2, '0')}:${String(triggerDate.getMinutes()).padStart(2, '0')}`;
                                            
                                            if (nowMs >= triggerTimeMs && (nowMs - triggerTimeMs) <= CATCH_UP_MS) {
                                                auto._firedDates = auto._firedDates || {};
                                                if (auto._firedDates[row.id] !== triggerStr) {
                                                    auto._firedDates[row.id] = triggerStr;
                                                    auto._lastFired = currentMinuteStr;
                                                    fireForSpecificRows.push(row.id);
                                                }
                                            }
                                        }
                                    }
                                }
                            });
                        }
                    } else if (timerTrigger.operator === 'exact_date') {
                        const targetDate = new Date(timerTrigger.value);
                        if (!isNaN(targetDate.getTime())) {
                            const targetMs = targetDate.getTime();
                            const t_mm = String(targetDate.getMonth() + 1).padStart(2, '0');
                            const t_dd = String(targetDate.getDate()).padStart(2, '0');
                            const t_hh = String(targetDate.getHours()).padStart(2, '0');
                            const t_min = String(targetDate.getMinutes()).padStart(2, '0');
                            const targetStr = `${targetDate.getFullYear()}-${t_mm}-${t_dd} ${t_hh}:${t_min}`;
                            
                            if (nowMs >= targetMs && (nowMs - targetMs) <= CATCH_UP_MS && auto._lastFired !== targetStr) {
                                auto._lastFired = targetStr;
                                isTimeTriggerFired = true;
                            }
                        }
                    } else if (timerTrigger.operator === 'formula') {
                        if (auto._firedDates && typeof auto._firedDates === 'object') {
                            const currentSuffix = `_${currentMinuteStr}`;
                            Object.keys(auto._firedDates).forEach(key => {
                                if (!key.endsWith(currentSuffix)) {
                                    delete auto._firedDates[key];
                                    didPruneFiredDates = true;
                                }
                            });
                        }

                        if (state.rows) {
                            for (const row of state.rows) {
                                const vRow = AdvancedTable.buildVirtualRow(tId, row, state);
                                try {
                                    const isTrue = await AdvancedTable.executeAsyncScript(timerTrigger.value, row, state.columns, tId, state.title, vRow.virtualCells);
                                    if (isTrue === true || String(isTrue).toLowerCase() === 'true') {
                                        auto._firedDates = auto._firedDates || {};
                                        const fireKey = `${row.id}_${currentMinuteStr}`;
                                        if (auto._firedDates[fireKey] !== true) {
                                            auto._firedDates[fireKey] = true;
                                            fireForSpecificRows.push(row.id);
                                        }
                                    }
                                } catch(e) {}
                            }
                        }
                    } else {
                        let dayMatch = false;
                        if (timerTrigger.operator === 'every_day') {
                            dayMatch = true;
                        } else {
                            const activeDays = timerTrigger.operator.split(',');
                            if (activeDays.includes(String(currentDay))) dayMatch = true;
                        }

                        if (dayMatch && timerTrigger.value && currentHourMinute >= timerTrigger.value && auto._lastFiredDate !== todayStr) {
                            auto._lastFiredDate = todayStr;
                            auto._lastFired = currentMinuteStr;
                            isTimeTriggerFired = true;
                        }
                    }

                    if (didPruneFiredDates) {
                        AdvancedTable.setState(tId, state);
                        anyDbPersisted = true;
                    }

                    // Esecuzione controllata: separazione tra azioni globali (scatto singolo) e aggiornamento righe
                    if (isTimeTriggerFired) {
                        if (!auto._lastFired) auto._lastFired = currentMinuteStr;
                        AdvancedTable.setState(tId, state);
                        anyDbPersisted = true;

                        const hasRowUpdates = auto.actions.some(a => a.colId !== 'SYS_ACTION' || a.type === 'color_row');
                        const hasSystemActions = auto.actions.some(a => a.colId === 'SYS_ACTION' && a.type !== 'color_row');

                        let tableUpdated = false;

                        // 1. Azioni di sistema scattano una sola volta (sulla prima riga che soddisfa le condizioni, o mockRow se vuota)
                        if (hasSystemActions) {
                            const sysExecutedSet = new Set();
                            const rowsToCheck = (state.rows && state.rows.length > 0)
                                ? state.rows
                                : [{ id: 'sys_cron_mock', createdAt: Date.now(), updatedAt: Date.now(), cells: {} }];

                            for (const row of rowsToCheck) {
                                const changed = await AdvancedAutomations.evaluate(tId, row.id, false, null, null, true, null, auto.id, false, 0, true, sysExecutedSet);
                                if (changed) tableUpdated = true;
                                if (sysExecutedSet.has(auto.id)) break;
                            }
                        }

                        // 2. Modifiche a colonne di riga vengono iterate sulle righe reali della tabella senza rieseguire le azioni globali
                        if (hasRowUpdates && state.rows && state.rows.length > 0) {
                            for (const row of state.rows) {
                                const changed = await AdvancedAutomations.evaluate(tId, row.id, false, null, null, true, null, auto.id, false, 0, false, null, hasSystemActions);
                                if (changed) tableUpdated = true;
                            }
                        }

                        if (tableUpdated && document.getElementById(tId)) {
                            AdvancedTable.renderTable(tId);
                        }
                    } else if (fireForSpecificRows.length > 0) {
                        AdvancedTable.setState(tId, state);
                        anyDbPersisted = true;
                        let timerChanged = false;
                        for (const rowId of fireForSpecificRows) {
                            const changed = await AdvancedAutomations.evaluate(tId, rowId, false, null, null, true, null, auto.id, false, 0);
                            if (changed) timerChanged = true;
                        }
                        if (timerChanged && document.getElementById(tId)) {
                            AdvancedTable.renderTable(tId);
                        }
                    }
                }
            }

            if (anyDbPersisted && typeof Store !== 'undefined' && typeof Store.triggerAutoSave === 'function') {
                Store.triggerAutoSave();
            }
        }, 30000); 
    },

    triggerOnLoad: async (tableId) => {
        if (!tableId || String(tableId).includes('_cited_')) return;
        const realTableId = (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable._resolveSourceId === 'function')
            ? AdvancedTable._resolveSourceId(tableId)
            : tableId;
        const nowMs = Date.now();
        const lastRun = AdvancedAutomations._onLoadGuard.get(realTableId) || 0;
        if ((nowMs - lastRun) < 1500) return;
        AdvancedAutomations._onLoadGuard.set(realTableId, nowMs);

        let state = AdvancedTable.getState(realTableId);
        if (!state || !state.automations) return;
        
        let hasFired = false;
        for (const auto of state.automations) {
            if (!auto.active || !auto.isValid) continue;
            
            const hasOnLoad = auto.triggers.some(t => t.colId === 'SYS_ON_LOAD');
            if (hasOnLoad && state.rows) {
                for (const r of state.rows) {
                    const changed = await AdvancedAutomations.evaluate(realTableId, r.id, false, null, null, false, null, auto.id, true, 0);
                    if (changed) hasFired = true;
                }
            }
        }
        
        if (hasFired) {
            if (document.getElementById(tableId)) {
                AdvancedTable.renderTable(tableId);
            }
            if (realTableId !== tableId && document.getElementById(realTableId)) {
                AdvancedTable.renderTable(realTableId);
            }
            if (typeof Store !== 'undefined' && typeof Store.triggerAutoSave === 'function') {
                Store.triggerAutoSave();
            }
        }
    },

    triggerCrossDB: async (sourceTableId, recursionDepth = 0, callChain = null) => {
        if (!AppState.databases) return;
        
        for (const tId of AppState.getRelationalDatabaseIds()) {
            if (tId === sourceTableId) continue;
            const state = AppState.databases[tId];
            if (!state || !state.automations) continue;
            
            const crossAutos = state.automations.filter(a => a.active && a.triggers.some(t => t.colId === 'SYS_CROSS_DB' && t.value === sourceTableId));
            
            for (const auto of crossAutos) {
                const chainKey = `${tId}:${auto.id}`;
                if (callChain && callChain.has(chainKey)) {
                    console.warn(`⚠️ CICLO CROSS-DB BLOCCATO su ${chainKey}`);
                    continue;
                }

                const hasRowCondition = auto.triggers.some(t => !t.colId.startsWith('SYS_') || t.colId === 'SYS_JS_FORMULA');
                const hasRowUpdates = auto.actions.some(a => a.colId !== 'SYS_ACTION' || a.type === 'color_row');
                const hasSystemActions = auto.actions.some(a => a.colId === 'SYS_ACTION' && a.type !== 'color_row');

                if (!hasRowCondition && hasSystemActions) {
                    const mockOrFirstId = (state.rows && state.rows.length > 0) ? state.rows[0].id : 'sys_cross_mock';
                    await AdvancedAutomations.evaluate(tId, mockOrFirstId, false, null, sourceTableId, false, null, auto.id, false, recursionDepth + 1, true, null, false, callChain);
                    if (hasRowUpdates && state.rows) {
                        for (const r of state.rows) {
                            await AdvancedAutomations.evaluate(tId, r.id, false, null, sourceTableId, false, null, auto.id, false, recursionDepth + 1, false, null, true, callChain);
                        }
                    }
                } else if (state.rows) {
                    for (const r of state.rows) {
                        await AdvancedAutomations.evaluate(tId, r.id, false, null, sourceTableId, false, null, auto.id, false, recursionDepth + 1, false, null, false, callChain);
                    }
                }
            }
        }
    },

    triggerFromNoteChange: async (tableId, rowId, fieldColId, oldVal, newVal) => {
        const override = {
            colId: fieldColId,
            oldVal: oldVal,
            newVal: newVal
        };
        const changed = await AdvancedAutomations.evaluate(tableId, rowId, false, null, null, false, override, null, false, 0);
        if (changed && typeof Store !== 'undefined' && typeof Store.triggerAutoSave === 'function') {
            Store.triggerAutoSave();
        }
    },

    // Innesca le automazioni su qualsiasi tabella collegata quando un tag o proprietà di una nota viene modificato
    triggerFromPropertyChange: async (noteId, propColId, oldVal, newVal, recursionDepth = 0) => {
        if (!AppState.databases || !noteId) return;

        for (const tId of AppState.getRelationalDatabaseIds()) {
            if (tId === 'SYS_PROPERTIES_DB') continue;
            const state = AppState.databases[tId];
            if (!state || !state.automations || state.isPivot || state.isLinkedView) continue;

            // Trova se questo database ha colonne di tipo record_note
            const recordNoteCols = state.columns.filter(c => c.type === 'record_note');
            if (recordNoteCols.length === 0) continue;

            // Trova se ci sono automazioni attive che ascoltano ${col.id}_PROP_${propColId}
            const relevantAutos = state.automations.filter(a => 
                a.active && a.isValid && a.triggers.some(t => {
                    if (!t.colId.includes('_PROP_')) return false;
                    const parts = t.colId.split('_PROP_');
                    return recordNoteCols.some(rc => rc.id === parts[0]) && parts[1] === propColId;
                })
            );

            if (relevantAutos.length === 0) continue;

            // Trova tutte le righe di questo database che puntano a noteId
            const matchingRows = state.rows.filter(r => 
                recordNoteCols.some(rc => r.cells[rc.id] === noteId)
            );

            let tableChanged = false;
            for (const r of matchingRows) {
                for (const auto of relevantAutos) {
                    const changed = await AdvancedAutomations.evaluate(tId, r.id, false, null, null, false, null, auto.id, false, recursionDepth + 1);
                    if (changed) tableChanged = true;
                }
            }

            if (tableChanged) {
                if (document.getElementById(tId)) {
                    AdvancedTable.renderTable(tId);
                }
                if (typeof Store !== 'undefined' && typeof Store.triggerAutoSave === 'function') {
                    Store.triggerAutoSave();
                }
            }
        }
    },

    _validateAutomation: (auto, state) => {
        let errors = [];
        const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
        const isSysDb = !!(state && (state.isSystemDB || state.id === 'SYS_PROPERTIES_DB' || state.title === 'Proprietà e Tag di Pagina'));

        auto.triggers.forEach((t, i) => {
            if (t.colId === 'SYS_CROSS_DB') {
                if (!t.value || !AppState.databases || !AppState.databases[t.value]) {
                    errors.push(I18n.t('adv_auto_core.err_cond_db_deleted', { num: i + 1 }));
                }
                return;
            }
            if (t.colId.startsWith('SYS_')) return;
            
            if (t.colId.includes('_PROP_')) {
                const parts = t.colId.split('_PROP_');
                const baseCol = isSysDb ? state.columns.find(col => col.id === parts[1]) : state.columns.find(col => col.id === parts[0]);
                if (!baseCol) {
                    errors.push(I18n.t('adv_auto_core.err_cond_page_col_deleted', { num: i + 1 }));
                } else if (!propsDb || !propsDb.columns.some(c => c.id === parts[1])) {
                    errors.push(I18n.t('adv_auto_core.err_cond_prop_deleted', { num: i + 1 }));
                }
                return;
            }

            let actualColId = t.colId;
            if (actualColId.endsWith('_TITLE')) actualColId = actualColId.replace('_TITLE', '');
            if (actualColId.endsWith('_CONTENT')) actualColId = actualColId.replace('_CONTENT', '');

            let c = state.columns.find(col => col.id === actualColId);
            if (!c) {
                errors.push(I18n.t('adv_auto_core.err_cond_col_deleted', { num: i + 1 }));
            } else if (c.type === 'date' || c.type === 'datetime') {
                if (t.operator.startsWith('range_') && !c.hasEndDate) errors.push(I18n.t('adv_auto_core.err_cond_no_end_date', { num: i + 1, name: c.name }));
                if (!t.operator.startsWith('range_') && t.operator !== 'empty' && t.operator !== 'not_empty' && t.operator !== 'changed' && c.hasEndDate) errors.push(I18n.t('adv_auto_core.err_cond_requires_range', { num: i + 1, name: c.name }));
            }
        });

        auto.actions.forEach((a, i) => {
            if (a.colId === 'SYS_ACTION') {
                if (a.type === 'insert_row' && (!a.value || !AppState.databases || !AppState.databases[a.value])) {
                    errors.push(I18n.t('adv_auto_core.err_act_db_deleted', { num: i + 1 }));
                }
                return;
            }

            if (a.colId.includes('_PROP_')) {
                const parts = a.colId.split('_PROP_');
                const baseCol = isSysDb ? state.columns.find(col => col.id === parts[1]) : state.columns.find(col => col.id === parts[0]);
                if (!baseCol) {
                    errors.push(I18n.t('adv_auto_core.err_act_page_col_deleted', { num: i + 1 }));
                } else if (!propsDb || !propsDb.columns.some(c => c.id === parts[1])) {
                    errors.push(I18n.t('adv_auto_core.err_act_prop_deleted', { num: i + 1 }));
                }
                return;
            }

            let c = state.columns.find(col => col.id === a.colId);
            if (!c) {
                errors.push(I18n.t('adv_auto_core.err_act_col_deleted', { num: i + 1 }));
            } else if (c.type === 'date' || c.type === 'datetime') {
                if (a.type.includes('_start') || a.type.includes('_end')) {
                    if (!c.hasEndDate) errors.push(I18n.t('adv_auto_core.err_act_no_end_date', { num: i + 1, name: c.name }));
                }
            }
        });

        return errors;
    },

    saveAutomation: (e, tableId) => {
        if (e) e.stopPropagation();
        let state = AdvancedTable.getState(tableId);
        if (!state.automations) state.automations = [];

        const auto = AdvancedAutomations._tempAuto;
        if (auto.actions.length === 0 || auto.actions.some(a => !a.colId)) {
            alert(I18n.t('adv_auto_core.alert_action_required'));
            return;
        }
        if (auto.triggers.some(t => !t.colId)) {
            alert(I18n.t('adv_auto_core.alert_empty_triggers'));
            return;
        }

        const validationErrors = AdvancedAutomations._validateAutomation(auto, state);
        if (validationErrors.length > 0) {
            alert(I18n.t('adv_automations.config_error') + '\n' + validationErrors.join('\n'));
            return;
        }
        auto.isValid = true;

        // Evita che un timer ricorrente o una data esatta già passata scatti retroattivamente appena salvati
        const timerTrigger = auto.triggers.find(t => t.colId === 'SYS_TIMER');
        if (timerTrigger) {
            const now = new Date();
            const mm = String(now.getMonth() + 1).padStart(2, '0');
            const dd = String(now.getDate()).padStart(2, '0');
            const todayStr = `${now.getFullYear()}-${mm}-${dd}`;
            const currentHourMinute = String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0');

            if (timerTrigger.operator === 'exact_date') {
                const targetDate = new Date(timerTrigger.value);
                if (!isNaN(targetDate.getTime()) && (now.getTime() - targetDate.getTime()) > 60000) {
                    const t_mm = String(targetDate.getMonth() + 1).padStart(2, '0');
                    const t_dd = String(targetDate.getDate()).padStart(2, '0');
                    const t_hh = String(targetDate.getHours()).padStart(2, '0');
                    const t_min = String(targetDate.getMinutes()).padStart(2, '0');
                    auto._lastFired = `${targetDate.getFullYear()}-${t_mm}-${t_dd} ${t_hh}:${t_min}`;
                }
            } else if (!['col_reference', 'formula'].includes(timerTrigger.operator) && timerTrigger.value && timerTrigger.value < currentHourMinute) {
                auto._lastFiredDate = todayStr;
            }
        }

        if (!auto.name || auto.name.trim() === '') {
            let tName = I18n.t('adv_auto_core.default_trigger_name');
            let aName = I18n.t('adv_auto_core.default_action_name');

            if (auto.triggers.length > 0) {
                const t = auto.triggers[0];
                if (t.colId === 'SYS_NEW_ROW') tName = I18n.t('adv_automations.evt_new_row');
                else if (t.colId === 'SYS_ANY_CHANGE') tName = I18n.t('adv_automations.evt_any_change');
                else if (t.colId === 'SYS_TIMER') tName = I18n.t('adv_auto_core.trigger_timer');
                else if (t.colId === 'SYS_CROSS_DB') tName = I18n.t('adv_automations.evt_cross_db');
                else if (t.colId === 'SYS_ON_LOAD') tName = I18n.t('adv_automations.evt_on_load');
                else if (t.colId === 'SYS_JS_FORMULA') tName = I18n.t('adv_automations.timer_mode_formula');
                else if (t.colId.includes('_PROP_')) {
                    const parts = t.colId.split('_PROP_');
                    const c = state.columns.find(col => col.id === parts[0]);
                    const pDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
                    const pCol = pDb ? pDb.columns.find(col => col.id === parts[1]) : null;
                    tName = `${c ? c.name : I18n.t('adv_auto_core.label_page')} ➔ ${pCol ? pCol.name : I18n.t('adv_auto_core.label_property')}`;
                } else {
                    let actualColId = t.colId;
                    if (actualColId.endsWith('_TITLE')) actualColId = actualColId.replace('_TITLE', '');
                    if (actualColId.endsWith('_CONTENT')) actualColId = actualColId.replace('_CONTENT', '');
                    const c = state.columns.find(col => col.id === actualColId);
                    if (c) tName = c.name;
                }
            }

            if (auto.actions.length > 0) {
                const a = auto.actions[0];
                if (a.colId === 'SYS_ACTION') {
                    if (a.type === 'alarm') aName = I18n.t('adv_automations.act_alarm');
                    else aName = I18n.t('adv_auto_core.label_system');
                } else if (a.colId.includes('_PROP_')) {
                    const parts = a.colId.split('_PROP_');
                    const c = state.columns.find(col => col.id === parts[0]);
                    const pDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
                    const pCol = pDb ? pDb.columns.find(col => col.id === parts[1]) : null;
                    aName = `${c ? c.name : I18n.t('adv_auto_core.label_page')} ➔ ${pCol ? pCol.name : I18n.t('adv_auto_core.label_property')}`;
                } else {
                    const c = state.columns.find(col => col.id === a.colId);
                    if (c) aName = c.name;
                }
            }

            auto.name = I18n.t('adv_auto_core.generated_name', { trigger: tName, action: aName });
        }

        const existingIdx = state.automations.findIndex(a => a.id === auto.id);
        if (existingIdx > -1) {
            state.automations[existingIdx] = auto;
        } else {
            state.automations.push(auto);
        }

        AdvancedTable.setState(tableId, state);
        Store.triggerAutoSave();
        if (typeof AdvancedAutomations.openPanel !== 'undefined') AdvancedAutomations.openPanel(null, tableId);
        AdvancedTable.renderTable(tableId);
    },

    runMassiveAutomation: async (e, tableId, autoId) => {
        if (e) e.stopPropagation();
        
        let state = AdvancedTable.getState(tableId);
        const auto = state.automations.find(a => a.id === autoId);
        
        if (!auto || !auto.isValid) {
            alert(I18n.t('adv_auto_core.alert_invalid_automation'));
            return;
        }

        const confirmMsg = I18n.t('adv_auto_core.confirm_run_massive', { name: auto.name, count: state.rows.length });
        if (!confirm(confirmMsg)) {
            return;
        }

        let originalAutomations = JSON.parse(JSON.stringify(state.automations));
        state.automations = [auto];
        AdvancedTable.setState(tableId, state);

        let rowsUpdated = 0;

        try {
            for (const r of state.rows) {
                let oldUpdated = r.updatedAt;
                const changed = await AdvancedAutomations.evaluate(tableId, r.id, true, null, null, false, null, null, false, 0);
                
                const updatedRow = state.rows.find(rx => rx.id === r.id);
                if (updatedRow && updatedRow.updatedAt !== oldUpdated) {
                    rowsUpdated++;
                } else if (changed) {
                    rowsUpdated++;
                }
            }

            state = AdvancedTable.getState(tableId);
            state.automations = originalAutomations;
            AdvancedTable.setState(tableId, state);

            AdvancedTable.renderTable(tableId);
            Store.triggerAutoSave();
            
            alert(I18n.t('adv_auto_core.alert_massive_completed', { updated: rowsUpdated, total: state.rows.length }));

        } catch(err) {
            console.error(err);
            state = AdvancedTable.getState(tableId);
            state.automations = originalAutomations;
            AdvancedTable.setState(tableId, state);
            alert(I18n.t('adv_auto_core.alert_massive_error'));
        }
    },

    _parseDateFuzzy: (dateStr) => {
        if (!dateStr) return NaN;
        if (dateStr.includes('/')) {
            const p = dateStr.split(' ')[0].split('/');
            if (p.length === 3) return new Date(`${p[2]}-${p[1]}-${p[0]}`).getTime();
        }
        return new Date(dateStr).getTime();
    },

    evaluate: async (tableId, rowId, isNewRow = false, oldRowContext = null, crossDbTriggerId = null, isTimerEvent = false, noteChangeOverride = null, targetAutoId = null, isOnLoadEvent = false, recursionDepth = 0, isSystemActionOnly = false, executedAutoIds = null, skipGlobalSystemActions = false, callChain = null) => {
        
        // Controllo del loop dipendente dalla profondità di ricorsione
        if (recursionDepth > 10) {
            console.warn(`⚠️ LOOP INFINITO BLOCCATO al livello di ricorsione ${recursionDepth}. L'automazione A sta chiamando B che chiama A ripetutamente.`);
            return false;
        }

        let state = AdvancedTable.getState(tableId);
        if (!state.automations || state.automations.length === 0) return false;

        let row = state.rows ? state.rows.find(r => r.id === rowId) : null;
        if (!row && !isSystemActionOnly) return false;
        if (!row) {
            row = { id: rowId, createdAt: Date.now(), updatedAt: Date.now(), cells: {} };
        }

        let rowChanged = false;
        let visualChanged = false;
        
        // Tracciamento delle regole già eseguite per la stessa riga in questa catena
        if (!executedAutoIds) {
            executedAutoIds = new Set();
        }

        const isSysPropertiesContext = (tableId === 'SYS_PROPERTIES_DB' || (state && (state.isSystemDB || state.title === "Proprietà e Tag di Pagina")));
        const propsDb = isSysPropertiesContext ? state : (AppState.databases && AppState.databases['SYS_PROPERTIES_DB']);
        
        try {
            let stopAllExecution = false;
            let vRow = AdvancedTable.buildVirtualRow(tableId, row, state);
            const preEvalRowContext = {
                ...row,
                cells: JSON.parse(JSON.stringify(row.cells || {})),
                virtualCells: JSON.parse(JSON.stringify(vRow.virtualCells || {}))
            };

            for (const auto of state.automations) {
                if (stopAllExecution) break;
                if (targetAutoId && auto.id !== targetAutoId) continue;
                if (!auto.active || !auto.isValid) continue;
                if (auto.actions.length === 0) continue;

                // Evita di rieseguire la stessa identica regola nella stessa catena di eventi o ciclo insert_row/cross-DB
                if (executedAutoIds.has(auto.id)) continue;
                const chainKey = `${tableId}:${auto.id}`;
                if (callChain && callChain.has(chainKey)) continue;

                const isTimerTriggered = auto.triggers.some(t => t.colId === 'SYS_TIMER');
                const isOnLoadTriggered = auto.triggers.some(t => t.colId === 'SYS_ON_LOAD');

                if (isTimerEvent && !isTimerTriggered) continue;
                if (isOnLoadEvent && !isOnLoadTriggered) continue;
                if (!isTimerEvent && !isOnLoadEvent && (isTimerTriggered || isOnLoadTriggered)) continue;

                if (crossDbTriggerId) {
                    const listensToThisDB = auto.triggers.some(t => t.colId === 'SYS_CROSS_DB' && t.value === crossDbTriggerId);
                    if (!listensToThisDB) continue;
                } else {
                    const isPureCrossDB = auto.triggers.some(t => t.colId === 'SYS_CROSS_DB');
                    if (isPureCrossDB) continue;
                }

                let allMatch = true;

                if (auto.triggers.length === 0 && isNewRow) {
                    allMatch = false;
                }

                for (let i = 0; i < auto.triggers.length; i++) {
                    const t = auto.triggers[i];
                    if (!allMatch) break; 

                    if (t.colId === 'SYS_NEW_ROW' || t.colId === 'SYS_ANY_CHANGE' || t.colId === 'SYS_TIMER' || t.colId === 'SYS_CROSS_DB' || t.colId === 'SYS_ON_LOAD') {
                        if (t.colId === 'SYS_NEW_ROW' && !isNewRow) allMatch = false;
                        continue;
                    }

                    // --- VALUTAZIONE CONDIZIONE SU PROPRIETA' DELLA NOTA (record_note ➔ SYS_PROPERTIES_DB) ---
                    if (t.colId.includes('_PROP_')) {
                        const parts = t.colId.split('_PROP_');
                        const baseColId = parts[0];
                        const propColId = parts[1];

                        const propColDef = propsDb ? propsDb.columns.find(c => c.id === propColId) : null;
                        if (!propColDef) { allMatch = false; break; }

                        let propCellVal = undefined;
                        let oldPropCellVal = undefined;

                        if (isSysPropertiesContext) {
                            propCellVal = row.cells[propColId];
                            oldPropCellVal = oldRowContext ? oldRowContext.cells[propColId] : propCellVal;
                        } else {
                            const noteId = row.cells[baseColId];
                            if (noteId && propsDb && propsDb.rows) {
                                const sysRow = propsDb.rows.find(r => r.cells['sys_c_note'] === noteId);
                                propCellVal = sysRow ? sysRow.cells[propColId] : undefined;
                            }

                            if (oldRowContext) {
                                const oldNoteId = oldRowContext.cells[baseColId];
                                if (oldNoteId && propsDb && propsDb.rows) {
                                    const oldSysRow = propsDb.rows.find(r => r.cells['sys_c_note'] === oldNoteId);
                                    oldPropCellVal = oldSysRow ? oldSysRow.cells[propColId] : undefined;
                                }
                            } else {
                                oldPropCellVal = propCellVal;
                            }
                        }

                        const dateOpts = { mode: t.dateMode, shift: t.dateShift };
                        const match = LogicEngine.evaluateCondition(t.operator, t.value, propCellVal, oldPropCellVal, propColDef, dateOpts, vRow, state);
                        if (!match) allMatch = false;
                        continue;
                    }

                    let isNoteField = false;
                    let realColId = t.colId;
                    let noteFieldType = '';

                    if (t.colId.endsWith('_TITLE')) { isNoteField = true; realColId = t.colId.replace('_TITLE', ''); noteFieldType = 'title'; }
                    if (t.colId.endsWith('_CONTENT')) { isNoteField = true; realColId = t.colId.replace('_CONTENT', ''); noteFieldType = 'content'; }

                    let colDef = null;
                    if (realColId === 'SYS_JS_FORMULA') {
                        colDef = { id: 'SYS_JS_FORMULA', type: 'special' };
                    } else {
                        colDef = state.columns.find(c => c.id === realColId);
                    }

                    if (!colDef) { allMatch = false; break; }

                    let cellValRaw = vRow.virtualCells[realColId] !== undefined ? vRow.virtualCells[realColId] : row.cells[realColId];
                    let oldCellValRaw = oldRowContext
                        ? (oldRowContext.virtualCells && oldRowContext.virtualCells[realColId] !== undefined
                            ? oldRowContext.virtualCells[realColId]
                            : oldRowContext.cells[realColId])
                        : null;

                    if (isNoteField) {
                        if (noteChangeOverride && noteChangeOverride.colId === t.colId) {
                            cellValRaw = noteChangeOverride.newVal;
                            oldCellValRaw = noteChangeOverride.oldVal;
                        } else {
                            const linkedNote = Store.getNote(cellValRaw);
                            if (linkedNote) {
                                cellValRaw = noteFieldType === 'title' ? linkedNote.title : UI.extractSearchableText(linkedNote.content);
                            } else {
                                cellValRaw = '';
                            }

                            if (oldRowContext) {
                                const oldLinkedNoteId = oldRowContext.cells[realColId];
                                if (oldLinkedNoteId) {
                                    const oldNote = Store.getNote(oldLinkedNoteId);
                                    oldCellValRaw = oldNote ? (noteFieldType === 'title' ? oldNote.title : UI.extractSearchableText(oldNote.content)) : '';
                                }
                            } else {
                                oldCellValRaw = cellValRaw; 
                            }
                        }
                    }

                    const dateOpts = { mode: t.dateMode, shift: t.dateShift };
                    const match = LogicEngine.evaluateCondition(t.operator, t.value, cellValRaw, oldCellValRaw, colDef, dateOpts, vRow, state);

                    if (!match) allMatch = false;
                }

                if (allMatch) {
                    executedAutoIds.add(auto.id);

                    for (const act of auto.actions) {
                        let actType = act.type || 'set_fixed';

                        if (act.colId === 'SYS_ACTION') {
                            if (actType === 'stop_execution') {
                                stopAllExecution = true;
                                break;
                            }
                            else if ((actType === 'show_toast' || actType === 'alarm') && !skipGlobalSystemActions) {
                                let msg = act.value || '';
                                if (msg.startsWith('=')) {
                                    msg = await AdvancedTable.executeAsyncScript(msg.substring(1), row, state.columns, tableId, state.title, vRow.virtualCells);
                                }
                                
                                if (actType === 'show_toast') {
                                    if (typeof UI !== 'undefined' && UI.showToast && !isOnLoadEvent) {
                                        clearTimeout(AdvancedAutomations._toastTimer);
                                        AdvancedAutomations._toastTimer = setTimeout(() => UI.showToast(msg, 'auto'), 100);
                                    }
                                } else if (actType === 'alarm') {
                                    if (typeof UI !== 'undefined' && UI.Alarm && !isOnLoadEvent) {
                                        UI.Alarm.trigger(msg);
                                    }
                                }
                            }
                            else if (actType === 'insert_row' && !skipGlobalSystemActions) {
                                if (callChain && callChain.has(chainKey)) {
                                    console.warn(`⚠️ CICLO INSERT_ROW BLOCCATO su ${chainKey}`);
                                    continue;
                                }
                                const targetDbId = act.value;
                                if (targetDbId) {
                                    const targetState = AdvancedTable.getState(targetDbId);
                                    if (targetState && !targetState.isPivot && targetState.columns.length > 0) {
                                        const nextChain = new Set(callChain || []);
                                        nextChain.add(chainKey);

                                        let newTitle = act.value2 || I18n.t('adv_auto_core.default_record_title');
                                        if (newTitle.startsWith('=')) {
                                            newTitle = await AdvancedTable.executeAsyncScript(newTitle.substring(1), row, state.columns, tableId, state.title, vRow.virtualCells);
                                        }
                                        const nRow = { id: 'r' + Date.now() + Math.random().toString(36).substr(2, 5), createdAt: Date.now(), updatedAt: Date.now(), cells: {} };
                                        targetState.columns.forEach(c => {
                                            if (c.type === 'autoincrement') nRow.cells[c.id] = AdvancedTable.generateAutoIncrementValue(c, targetState);
                                            else if (c.type === 'checkbox') nRow.cells[c.id] = false;
                                            else if (['multi-select', 'relation'].includes(c.type)) nRow.cells[c.id] = [];
                                            else if (['date', 'datetime'].includes(c.type)) nRow.cells[c.id] = c.hasEndDate ? { start: '', end: '' } : '';
                                            else nRow.cells[c.id] = '';
                                        });
                                        const titleTargetCol = targetState.columns.find(c => c.type === 'text')
                                            || targetState.columns.find(c => !['autoincrement', 'created_time', 'last_edited_time', 'formula', 'rollup', 'relation_backlink', 'button', 'record_note', 'checkbox', 'date', 'datetime', 'time'].includes(c.type));
                                        if (titleTargetCol) {
                                            nRow.cells[titleTargetCol.id] = newTitle;
                                        }
                                        targetState.rows.push(nRow);
                                        if (typeof AdvancedTable.invalidateRowIndex === 'function') {
                                            AdvancedTable.invalidateRowIndex(targetDbId);
                                        }
                                        
                                        AdvancedTable.setState(targetDbId, targetState);
                                        AdvancedTable.renderTable(targetDbId);
                                        AdvancedTable.updateDependentViews(targetDbId);

                                        // Persistenza automatica della nuova riga creata
                                        if (typeof Store !== 'undefined') {
                                            Store.triggerAutoSave();
                                        }

                                        // Passaggio della profondità ricorsiva e callChain per inibizione Loop
                                        await AdvancedAutomations.evaluate(targetDbId, nRow.id, true, null, null, false, null, null, false, recursionDepth + 1, false, null, false, nextChain);
                                        await AdvancedAutomations.triggerCrossDB(targetDbId, recursionDepth + 1, nextChain);
                                        
                                        if (!isTimerEvent && !isOnLoadEvent) AdvancedAutomations._notifyFired();
                                    }
                                }
                            }
                            else if (actType === 'color_row' && !isSystemActionOnly) {
                                let opVal = act.value2 !== undefined && act.value2 !== '' ? act.value2 : '100';
                                if (String(opVal).startsWith('=')) {
                                    opVal = await AdvancedTable.executeAsyncScript(opVal.substring(1), row, state.columns, tableId, state.title, vRow.virtualCells);
                                }
                                
                                if (row.color !== act.value || row.opacity !== String(opVal)) {
                                    row.color = act.value;
                                    row.opacity = String(opVal);
                                    visualChanged = true;
                                }
                            }
                            continue; 
                        }

                        if (isSystemActionOnly) continue;

                        // --- ESECUZIONE AZIONE SU PROPRIETA' DELLA NOTA (record_note ➔ SYS_PROPERTIES_DB) ---
                        if (act.colId.includes('_PROP_')) {
                            const parts = act.colId.split('_PROP_');
                            const baseColId = parts[0];
                            const propColId = parts[1];

                            let noteId = isSysPropertiesContext ? row.cells['sys_c_note'] : row.cells[baseColId];

                            // Se la riga non ha ancora una pagina collegata, la creiamo al volo per poterle associare la proprietà
                            if (!noteId || !Store.getNote(noteId)) {
                                if (!isSysPropertiesContext) {
                                    const newNoteId = Store.generateId();
                                    const nowStr = new Date().toISOString();
                                    const initialRevId = Store.generateId();
                                    const newNote = {
                                        id: newNoteId,
                                        parentId: AppState.currentNoteId || null,
                                        title: I18n.t('adv_data.dedicated_record_title'),
                                        content: `<p><br></p>`,
                                        isMarked: false,
                                        expanded: true,
                                        createdAt: nowStr,
                                        updatedAt: nowStr,
                                        revId: initialRevId,
                                        _baseRevId: initialRevId,
                                        _isDraft: true,
                                        _isDirty: true,
                                        isRecordNote: true,
                                        linkedTableId: AdvancedTable._resolveSourceId(tableId),
                                        linkedRowId: row.id
                                    };
                                    AppState.notes.push(newNote);
                                    if (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable.syncSystemPropertiesRow === 'function') {
                                        AdvancedTable.syncSystemPropertiesRow(newNoteId);
                                    }
                                    row.cells[baseColId] = newNoteId;
                                    vRow.virtualCells[baseColId] = newNoteId;
                                    noteId = newNoteId;
                                    rowChanged = true;
                                    if (typeof UI !== 'undefined' && UI.renderTree) setTimeout(() => UI.renderTree(), 10);
                                }
                            }

                            if (noteId && propsDb) {
                                let sysRow = isSysPropertiesContext ? row : (propsDb.rows ? propsDb.rows.find(r => r.cells['sys_c_note'] === noteId) : null);
                                if (!sysRow && !isSysPropertiesContext && propsDb.rows) {
                                    sysRow = {
                                        id: 'sys_r_' + noteId,
                                        createdAt: Date.now(),
                                        updatedAt: Date.now(),
                                        cells: { 'sys_c_note': noteId, 'sys_c_tags': [] }
                                    };
                                    propsDb.rows.push(sysRow);
                                }

                                const propColDef = propsDb.columns ? propsDb.columns.find(c => c.id === propColId) : null;
                                if (propColDef && sysRow) {
                                    const curPropVal = sysRow.cells[propColId];
                                    const newPropVal = await LogicEngine.calculateNewValue(actType, act.value, act.value2, curPropVal, propColDef, sysRow, propsDb);

                                    if (['select', 'multi-select'].includes(propColDef.type)) {
                                        const valArray = Array.isArray(newPropVal) ? newPropVal : (newPropVal ? [newPropVal] : []);
                                        valArray.forEach(strVal => {
                                            if (String(strVal).trim() !== '') {
                                                let opts = propsDb.selectOptions[propColId] || [];
                                                if (!opts.includes(strVal)) propsDb.selectOptions[propColId] = [...opts, strVal];
                                            }
                                        });
                                    }

                                    if (JSON.stringify(curPropVal) !== JSON.stringify(newPropVal)) {
                                        sysRow.cells[propColId] = newPropVal;
                                        sysRow.updatedAt = Date.now();
                                        rowChanged = true;

                                        if (isSysPropertiesContext) {
                                            row.cells[propColId] = newPropVal;
                                            vRow.virtualCells[propColId] = newPropVal;
                                        }

                                        AdvancedTable.setState('SYS_PROPERTIES_DB', propsDb);
                                        if (typeof UI !== 'undefined' && typeof UI.checkAndUpdatePropertiesIcon === 'function') {
                                            UI.checkAndUpdatePropertiesIcon(noteId);
                                        }
                                    }
                                }
                            }
                            continue;
                        }

                        let targetColDef = state.columns.find(c => c.id === act.colId);
                        if (!targetColDef) continue;

                        let currentVal = row.cells[act.colId];
                        let newVal = currentVal;

                        if (targetColDef.type === 'record_note') {
                            if (actType === 'set_empty') {
                                const noteToDelete = currentVal;
                                newVal = '';
                                
                                // Consolidamento preventivo della cella nel database per garantire coerenza
                                row.cells[act.colId] = '';
                                vRow.virtualCells[act.colId] = '';
                                rowChanged = true;
                                AdvancedTable.setState(tableId, state);

                                if (noteToDelete && typeof UI !== 'undefined' && UI.Trash) {
                                    UI.Trash.forceHardDeleteRecursive(noteToDelete);
                                }

                                // Riafferma lo stato del database post-eliminazione nota
                                AdvancedTable.setState(tableId, state);
                            } else {
                                let titleToSet = act.value;
                                if (actType === 'set_formula') {
                                    titleToSet = await AdvancedTable.executeAsyncScript(act.value, row, state.columns, tableId, state.title, vRow.virtualCells);
                                } else if (actType === 'set_today') {
                                    titleToSet = new Date().toISOString().split('T')[0];
                                } else if (actType === 'set_now') {
                                    let d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
                                    titleToSet = d.toISOString().slice(0, 16);
                                }
                                
                                titleToSet = String(titleToSet || I18n.t('adv_auto_core.default_record_title')).trim();

                                const existingNote = currentVal ? Store.getNote(currentVal) : null;
                                if (existingNote && !existingNote.deletedAt) {
                                    if (existingNote.title !== titleToSet) {
                                        existingNote.title = titleToSet;
                                        existingNote.updatedAt = new Date().toISOString();
                                        existingNote._isDirty = true;
                                        rowChanged = true;

                                        if (typeof AppState !== 'undefined' && AppState.currentNoteId === existingNote.id) {
                                            const titleInput = document.getElementById('noteTitle');
                                            if (titleInput && titleInput.value !== titleToSet) {
                                                titleInput.value = titleToSet;
                                            }
                                            if (typeof UI !== 'undefined' && typeof UI.updateHeaderTitles === 'function') {
                                                UI.updateHeaderTitles(AppState.fileName, titleToSet);
                                            }
                                        }

                                        if (typeof UI !== 'undefined' && UI.renderTree) {
                                            setTimeout(() => UI.renderTree(), 10);
                                        }
                                        if (typeof Store !== 'undefined' && typeof Store.triggerAutoSave === 'function') {
                                            Store.triggerAutoSave();
                                        }
                                    }
                                } else {
                                    const newNoteId = Store.generateId();
                                    const nowStr = new Date().toISOString();
                                    const initialRevId = Store.generateId();
                                    
                                    const newNote = {
                                        id: newNoteId,
                                        parentId: AppState.currentNoteId, 
                                        title: titleToSet, 
                                        content: `<p><br></p>`,
                                        isMarked: false,
                                        expanded: true,
                                        createdAt: nowStr,
                                        updatedAt: nowStr,
                                        revId: initialRevId,
                                        _baseRevId: initialRevId,
                                        _isDraft: true,
                                        _isDirty: true,
                                        isRecordNote: true, 
                                        linkedTableId: AdvancedTable._resolveSourceId(tableId),
                                        linkedRowId: row.id
                                    };
                                    AppState.notes.push(newNote);
                                    if (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable.syncSystemPropertiesRow === 'function') {
                                        AdvancedTable.syncSystemPropertiesRow(newNoteId);
                                    }
                                    newVal = newNoteId;
                                    
                                    if (typeof UI !== 'undefined' && UI.renderTree) {
                                        setTimeout(() => UI.renderTree(), 10);
                                    }
                                }
                            }
                        }
                        else {
                            newVal = await LogicEngine.calculateNewValue(actType, act.value, act.value2, currentVal, targetColDef, row, state);

                            if (['select', 'multi-select'].includes(targetColDef.type)) {
                                const valArray = Array.isArray(newVal) ? newVal : (newVal ? [newVal] : []);
                                valArray.forEach(strVal => {
                                    if (String(strVal).trim() !== '') {
                                        let opts = state.selectOptions[act.colId] || [];
                                        if (!opts.includes(strVal)) state.selectOptions[act.colId] = [...opts, strVal];
                                    }
                                });
                            }
                        }

                        if (JSON.stringify(currentVal) !== JSON.stringify(newVal)) {
                            row.cells[act.colId] = newVal;
                            vRow.virtualCells[act.colId] = newVal;
                            rowChanged = true;
                        }
                    }
                }
            }

            if (rowChanged || visualChanged) {
                if (rowChanged) {
                    row.updatedAt = Date.now();
                }
                
                AdvancedTable.setState(tableId, state);
                AdvancedTable.updateDependentViews(tableId);

                // Se stiamo aggiornando un database di sistema (Proprietà) 
                // e questo record corrisponde alla nota correntemente aperta, forziamo l'aggiornamento grafico
                if (isSysPropertiesContext) {
                    if (typeof UI !== 'undefined' && typeof UI.checkAndUpdatePropertiesIcon === 'function') {
                        UI.checkAndUpdatePropertiesIcon(row.cells['sys_c_note']);
                    }
                    const drawer = document.getElementById('advGlobalDrawer');
                    if (drawer && drawer.classList.contains('open') && AdvancedTable.activeRecordId === rowId) {
                        AdvancedTable.openRecordView(tableId, rowId);
                    }
                }

                // Inibisce la propagazione ricorsiva se stop_execution è intervenuto; riparte dai trigger locali con snapshot pre-regola
                if (!isTimerEvent && !isOnLoadEvent && !stopAllExecution) {
                    if (rowChanged) {
                        AdvancedAutomations._notifyFired();
                        await AdvancedAutomations.evaluate(tableId, rowId, false, preEvalRowContext, null, false, null, null, false, recursionDepth + 1, false, executedAutoIds, false, callChain);
                    }
                }
            }
            return (rowChanged || visualChanged);
        } catch (e) {
            console.error("Errore di valutazione automazione:", e);
            return false;
        }
    }
};

// Esposizione globale trasparente per garantire interoperabilità e test
if (typeof window !== 'undefined') {
    window.AdvancedAutomations = AdvancedAutomations;
}