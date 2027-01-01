/**
 * js/AdvancedTable/advanced-table-context.js
 * Sottomodulo di AdvancedTable.
 * Motore "Virtual Cells" per la risoluzione dei Rollup, 
 * delle Relazioni (Decodifica Nomi) e Formule Matematiche topologiche.
 * Supporto per la risoluzione e visualizzazione del campo 'note_link'.
 * Inserimento automatico di created_time e last_edited_time in virtualCells.
 * Conversione automatica in Number dei valori numerici letti da formule concatenate,
 * prevenendo la concatenazione testuale ("10" + 10 = "1010").
 * getFormatDisplayValue allineato con renderCell nel restituire 'Nota nel Cestino'
 * se la nota referenziata possiede l'attributo deletedAt.
 * formatTime reso completamente idempotente per evitare generazioni di "Invalid Date".
 * Contratto canonico di getFormatDisplayValue per date singole (stringa inalterata)
 * e range temporali (start ➔ end in formato ISO), garantendo la conformità con l'interscambio dati.
 * Risoluzione di rollup sia su relazioni uscenti che su relazioni entranti/inverse da altri DB.
 * Presidi O(1) con Set su renderCache per arrestare loop infiniti e stack overflow tra relazioni e rollup incrociati bidirezionali.
 * _buildTabellaContext risolve in modo lazy e protetto le virtualCells dei campi calcolati esterni,
 * intercettando cicli cross-tabella con guardie set 'renderCache._resolvingCrossDB'.
 * _buildTabellaContext, _buildRigaContext e i record risolvono indifferentemente
 * tramite ID Immutabile (es. adv_tbl_*, c_*) o Titolo/Nome colonna, rendendo le query immuni a qualsiasi rinomina.
 * Calcolo dinamico in tempo reale dei Backlink (relation_backlink) con normalizzazione
 * a sempre-array dei valori sorgente e invalidazione sistematica della cache su mutazioni.
 * PERF INVERTED INDEX O(1): Risoluzione istantanea relazioni e rollup tramite AdvancedTable.getRow().
 * AUTOINCREMENT: Riconoscimento valore stringa in getFormatDisplayValue.
 * Sostituzione delle stringhe di fallback (Orfano, Senza Nome, Senza Titolo, Riferimento Circolare) con I18n.t().
 * SIMBOLO/UNITÀ NUMERICA: Supporto opzionale numberUnit (%, €, $) in getFormatDisplayValue.
 * FIX SELF-REF & MISSING DB: Rilevazione esplicita di auto-riferimento formula in buildVirtualRow (inclusi backtick)
 * ed errore ReferenceError esplicito in _buildTabellaContext per database inesistenti/typo.
 * FIX CIRCULAR FORMULA PROPAGATION: Propagazione di circularCols in resolveFormula per impedire la sovrascrittura del warning nei cicli indiretti.
 */

Object.assign(AdvancedTable, {

    formatTime: (ts) => {
        if (!ts && ts !== 0) return '';
        
        // 1. Se è un oggetto con intervallo (start / end)
        if (typeof ts === 'object' && ts !== null) {
            if (ts.start && ts.end) {
                return `${AdvancedTable.formatTime(ts.start)} ➔ ${AdvancedTable.formatTime(ts.end)}`;
            }
            if (ts.start) return AdvancedTable.formatTime(ts.start);
            return '';
        }

        // 2. Se è già una stringa formattata con freccia di intervallo o formato italiano DD/MM/YYYY
        if (typeof ts === 'string') {
            ts = ts.trim();
            if (ts.includes('➔')) {
                return ts;
            }
            if (/^\d{1,2}\/\d{1,2}\/\d{4}/.test(ts)) {
                return ts;
            }
            // Normalizzazione se contiene slashes DD/MM/YYYY
            if (ts.includes('/')) {
                const parts = ts.split(' ');
                const dParts = parts[0].split('/');
                if (dParts.length === 3) {
                    const iso = `${dParts[2]}-${dParts[1]}-${dParts[0]}` + (parts[1] ? `T${parts[1]}` : '');
                    const dIso = new Date(iso);
                    if (!isNaN(dIso.getTime())) {
                        const dd = String(dIso.getDate()).padStart(2, '0');
                        const mm = String(dIso.getMonth() + 1).padStart(2, '0');
                        const yyyy = dIso.getFullYear();
                        const timePart = parts[1] ? ` ${String(dIso.getHours()).padStart(2, '0')}:${String(dIso.getMinutes()).padStart(2, '0')}` : '';
                        return `${dd}/${mm}/${yyyy}${timePart}`;
                    }
                }
            }
        }

        // 3. Gestione timestamp numerico o stringa numerica
        let d;
        if (typeof ts === 'number' || (typeof ts === 'string' && /^\d+$/.test(ts.trim()))) {
            d = new Date(Number(ts));
        } else {
            d = new Date(ts);
        }

        // 4. Protezione contro date non valide
        if (isNaN(d.getTime())) {
            return typeof ts === 'string' ? ts : '';
        }

        // 5. Se è una data pura ISO (senza orario es: 2026-09-18), formatta solo come data
        if (typeof ts === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ts)) {
            const parts = ts.split('-');
            return `${parts[2]}/${parts[1]}/${parts[0]}`;
        }

        // 6. Formattazione rapida deterministica DD/MM/YYYY HH:mm
        const dd = String(d.getDate()).padStart(2, '0');
        const mm = String(d.getMonth() + 1).padStart(2, '0');
        const yyyy = d.getFullYear();
        const hh = String(d.getHours()).padStart(2, '0');
        const min = String(d.getMinutes()).padStart(2, '0');
        return `${dd}/${mm}/${yyyy} ${hh}:${min}`;
    },

    formatDecimal: (val, decimals) => {
        if (decimals === undefined || decimals === 'default' || val === '' || val === null) return val;
        let numStr = String(val).replace(',', '.');
        const n = parseFloat(numStr);
        if (isNaN(n)) return val;
        return n.toFixed(parseInt(decimals, 10));
    },

    _getLocalISO: (ts) => {
        if (!ts) return "";
        const d = new Date(ts);
        if (isNaN(d.getTime())) return "";
        d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
        return d.toISOString().slice(0, 16);
    },

    resolveRelationDetails: (colDef, rawValues, renderCache = {}) => {
        const vals = Array.isArray(rawValues) ? rawValues : (rawValues ? [rawValues] : []);
        if (vals.length === 0) return [];

        const targetDbId = colDef.type === 'relation' ? colDef.targetTableId : colDef.linkedTableId;
        const orphanLabel = I18n.t('adv_record.orphan_badge');
        if (!targetDbId) return vals.map(id => ({ id: id, name: orphanLabel }));

        const targetState = AdvancedTable.getTableState(targetDbId);
        if (!targetState) return vals.map(id => ({ id: id, name: orphanLabel }));

        // Per relation_backlink il displayColId è la prima colonna del DB target (es. ID_Attività o Nome Attività)
        const displayColId = (colDef.type === 'relation' && colDef.targetColId) 
            ? colDef.targetColId 
            : (targetState.columns && targetState.columns[0] ? targetState.columns[0].id : null);
            
        const displayColDef = (targetState.columns || []).find(c => c.id === displayColId);

        // FAST-PATH: Se la colonna bersaglio non è un campo calcolato, leggiamo direttamente dalle celle
        const isCalculatedCol = displayColDef && ['formula', 'rollup', 'relation_backlink'].includes(displayColDef.type);

        return vals.map(tId => {
            // LOOKUP O(1) TRAMITE INDICE INVERTITO IN MEMORIA
            const tRow = AdvancedTable.getRow(targetDbId, tId) || (targetState.rows || []).find(r => r.id === tId);
            if (!tRow) return { id: tId, name: orphanLabel };
            
            let val;
            if (isCalculatedCol) {
                // GUARDIA RICORSIVA: Intercetta cicli di risoluzione incrociata tra righe e colonne calcolate
                if (!renderCache._resolvingRows) renderCache._resolvingRows = new Set();
                const cycleKey = `${targetDbId}_${tRow.id}_${displayColId}`;

                if (renderCache._resolvingRows.has(cycleKey)) {
                    val = (tRow.cells || {})[displayColId] || '...';
                } else {
                    renderCache._resolvingRows.add(cycleKey);
                    try {
                        const vRow = AdvancedTable.buildVirtualRow(targetDbId, tRow, targetState, renderCache);
                        val = vRow.virtualCells[displayColId];
                    } finally {
                        renderCache._resolvingRows.delete(cycleKey);
                    }
                }
            } else {
                val = (tRow.cells || {})[displayColId];
            }
            
            // Se la colonna target è a sua volta una "Pagina", risolve il titolo reale della nota
            if (displayColDef && displayColDef.type === 'record_note' && val) {
                const note = typeof Store !== 'undefined' ? Store.getNote(val) : null;
                return { id: tId, name: note ? (note.title || I18n.t('editor.untitled')) : I18n.t('adv_context.orphan_page') };
            }
            
            // Appiattimento di sicurezza nel caso di array nidificati
            if (Array.isArray(val)) val = val.join(', ');
            
            return { 
                id: tId, 
                name: val !== undefined && val !== null && val !== '' ? String(val) : I18n.t('adv_context.unnamed') 
            };
        });
    },

    _resolveRelationNames: (colDef, rawValues, renderCache = {}) => {
        return AdvancedTable.resolveRelationDetails(colDef, rawValues, renderCache).map(rel => rel.name);
    },

    getFormatDisplayValue: (colDef, rawValue, renderCache = {}) => {
        if (!colDef) return String(rawValue || '');
        if (rawValue === undefined || rawValue === null || rawValue === '') return '';

        if (colDef.type === 'autoincrement') {
            return String(rawValue);
        }

        if (colDef.type === 'record_note') {
            const note = typeof Store !== 'undefined' ? Store.getNote(rawValue) : null;
            return note ? (note.title || I18n.t('editor.untitled')) : I18n.t('adv_context.orphan_page');
        }

        if (colDef.type === 'note_link') {
            let linkObj = null;
            if (rawValue && typeof rawValue === 'object') linkObj = rawValue;
            else if (rawValue && typeof rawValue === 'string') {
                try { linkObj = JSON.parse(rawValue); } catch(e) { linkObj = { noteId: rawValue }; }
            }
            if (linkObj && linkObj.noteId) {
                const note = typeof Store !== 'undefined' ? Store.getNote(linkObj.noteId) : null;
                if (note && !note.deletedAt) {
                    return linkObj.anchor ? `${note.title} > ${linkObj.anchor}` : (note.title || I18n.t('editor.untitled'));
                } else if (note && note.deletedAt) {
                    return I18n.t('adv_cell.trashed_note');
                }
                return linkObj.title || I18n.t('adv_cell.missing_note');
            }
            return '';
        }
        
        if (colDef.type === 'relation' || colDef.type === 'relation_backlink') {
            const details = AdvancedTable.resolveRelationDetails(colDef, rawValue, renderCache);
            let resolvedNames = details.map(d => d.name);
            resolvedNames.sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'}));
            return resolvedNames.join(', ');
        }

        if (colDef.type === 'multi-select') {
            const vals = Array.isArray(rawValue) ? [...rawValue] : [rawValue];
            vals.sort((a, b) => String(a).localeCompare(String(b), undefined, {numeric: true, sensitivity: 'base'}));
            return vals.join(', ');
        }

        // Supporto per date, datetime e oggetti intervallo temporale generati anche da formule
        // CONTRATTO CANONICO: gli oggetti intervallo restituiscono start ➔ end, mentre i singoli rimangono inalterati
        if (colDef.type === 'date' || colDef.type === 'datetime' || (typeof rawValue === 'object' && rawValue !== null && (rawValue.start !== undefined || rawValue.end !== undefined))) {
             if (typeof rawValue === 'object' && rawValue !== null) {
                 return (rawValue.start || '') + (rawValue.end ? ' ➔ ' + rawValue.end : '');
             }
             if (typeof rawValue === 'number' || (typeof rawValue === 'string' && /^\d+$/.test(rawValue.trim()))) {
                 const d = new Date(Number(rawValue));
                 if (!isNaN(d.getTime())) {
                     d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
                     return colDef.type === 'datetime' ? d.toISOString().slice(0, 16) : d.toISOString().split('T')[0];
                 }
             }
             return String(rawValue);
        }

        if (colDef.type === 'created_time' || colDef.type === 'last_edited_time') {
             if (typeof rawValue === 'string' && /^\d{1,2}\/\d{1,2}\/\d{4}/.test(rawValue.trim())) {
                 return rawValue.trim();
             }
             return AdvancedTable.formatTime(rawValue);
        }

        if (colDef.type === 'checkbox') {
             return rawValue ? '☑ Sì' : '☐ No';
        }

        if (Array.isArray(rawValue)) {
             return rawValue.join(', ');
        }

        if (colDef.type === 'number' || colDef.type === 'formula' || colDef.type === 'rollup') {
            const formatted = AdvancedTable.formatDecimal(rawValue, colDef.decimals);
            if (formatted !== '' && formatted !== null && formatted !== undefined) {
                const unitSymbol = colDef.numberUnit || '';
                if (unitSymbol) {
                    const numCheck = String(rawValue).trim().replace(',', '.');
                    if (numCheck !== '' && !isNaN(Number(numCheck))) {
                        const unitSuffix = unitSymbol === '%' ? '%' : ` ${unitSymbol}`;
                        return String(formatted) + unitSuffix;
                    }
                }
                return String(formatted);
            }
            return '';
        }

        return String(rawValue);
    },

    _buildTabellaContext: (renderCache = null) => {
        if (renderCache && renderCache.tabellaContext) {
            return renderCache.tabellaContext;
        }

        const safeCache = renderCache || {};

        const proxy = new Proxy({}, {
            get: function(target, prop) {
                if (prop in target) return target[prop];
                if (typeof prop === 'symbol' || prop === 'then' || prop === 'toJSON') return undefined;

                let foundState = null;
                let foundId = null;
                
                if (AppState.databases) {
                    // 1. Risoluzione prioritaria tramite ID Immutabile (es. adv_tbl_...)
                    const cleanPropId = typeof prop === 'string' ? prop.split('_cited_')[0] : prop;
                    if (AppState.isRelationalTable(cleanPropId) && !AppState.databases[cleanPropId].isPivot) {
                        foundState = AppState.databases[cleanPropId];
                        foundId = cleanPropId;
                    }

                    // 2. Risoluzione tramite Titolo per retrocompatibilità e usabilità
                    if (!foundState) {
                        for (const id of AppState.getRelationalDatabaseIds()) {
                            const s = AppState.databases[id];
                            if (s && !s.isPivot && s.title === prop) {
                                foundState = s;
                                foundId = id;
                                break;
                            }
                        }
                    }
                }

                if (!foundState) {
                    throw new ReferenceError(`Database "${String(prop)}" non trovato`);
                }

                const mappedRows = (foundState.rows || []).map(row => {
                    return new Proxy({}, {
                        get: function(rowTarget, colName) {
                            if (colName in rowTarget) return rowTarget[colName];

                            // Risoluzione colonna sia per Nome ('Prezzo') che per ID Immutabile ('c_12345')
                            const c = (foundState.columns || []).find(col => col.name === colName || col.id === colName);
                            if (!c) return undefined;

                            let val;
                            if (c.type === 'created_time') {
                                val = AdvancedTable._getLocalISO(row.createdAt);
                            } else if (c.type === 'last_edited_time') {
                                val = AdvancedTable._getLocalISO(row.updatedAt);
                            } else if (c.type === 'relation' || c.type === 'relation_backlink') {
                                const details = AdvancedTable.resolveRelationDetails(c, (row.cells || {})[c.id], safeCache);
                                val = details.map(d => d.name);
                            } else if (c.type === 'note_link') {
                                val = AdvancedTable.getFormatDisplayValue(c, (row.cells || {})[c.id], safeCache);
                            } else if (c.type === 'formula' || c.type === 'rollup') {
                                // RISOLUZIONE DINAMICA E PROTETTA DEI CAMPI CALCOLATI CROSS-DB
                                if (!safeCache._resolvingCrossDB) safeCache._resolvingCrossDB = new Set();
                                const crossCycleKey = `${foundId}.${row.id}.${c.id}`;

                                if (safeCache._resolvingCrossDB.has(crossCycleKey)) {
                                    val = I18n.t('adv_context.circular_ref_warning');
                                } else {
                                    safeCache._resolvingCrossDB.add(crossCycleKey);
                                    try {
                                        if (row.virtualCells && row.virtualCells[c.id] !== undefined) {
                                            val = row.virtualCells[c.id];
                                        } else {
                                            const vRow = AdvancedTable.buildVirtualRow(foundId, row, foundState, safeCache);
                                            val = vRow.virtualCells[c.id];
                                        }
                                    } finally {
                                        safeCache._resolvingCrossDB.delete(crossCycleKey);
                                    }
                                }
                            } else {
                                val = (row.cells || {})[c.id];
                            }

                            // Cast automatico numerico se colonna numerica
                            if (c.type === 'number' && typeof val === 'string' && val.trim() !== '' && !isNaN(Number(val))) {
                                val = Number(val);
                            }

                            rowTarget[colName] = val;
                            return val;
                        }
                    });
                });

                target[prop] = mappedRows;
                return mappedRows;
            }
        });

        if (renderCache) renderCache.tabellaContext = proxy;
        return proxy;
    },

    _buildRigaContext: (row, columns, virtualCells = null, renderCache = {}, tableId = null) => {
        const rigaContext = {};
        
        let noteId = null;
        if (row && row.cells && row.cells['sys_c_note']) {
            noteId = row.cells['sys_c_note']; 
        } else {
            // Risoluzione gerarchica della nota contenitore per sbloccare NOTA_CORRENTE()
            if (tableId && typeof AppState !== 'undefined' && AppState.notes) {
                const trueId = (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable._resolveSourceId === 'function')
                    ? AdvancedTable._resolveSourceId(tableId)
                    : tableId.split('_cited_')[0];
                for (const n of AppState.notes) {
                    if (n.content && (n.content.includes(tableId) || n.content.includes(trueId))) {
                        noteId = n.id;
                        break;
                    }
                }
            }
            if (!noteId && typeof AppState !== 'undefined' && AppState.currentNoteId) {
                noteId = AppState.currentNoteId;
            }
            if (!noteId && columns) {
                const rnCol = (columns || []).find(c => c.type === 'record_note');
                if (rnCol) {
                    noteId = virtualCells ? virtualCells[rnCol.id] : (row && row.cells ? row.cells[rnCol.id] : null);
                }
            }
        }
        rigaContext["_sys_note_id"] = noteId || null; 
        
        return new Proxy(rigaContext, {
            get: function(target, propName) {
                if (propName in target) return target[propName];

                // Risoluzione colonna sia per Nome ('Prezzo') che per ID Immutabile ('c_12345')
                const c = (columns || []).find(col => col.name === propName || col.id === propName);
                if (!c) return undefined;

                let cellVal = virtualCells ? virtualCells[c.id] : (row && row.cells ? row.cells[c.id] : undefined);
                let val;

                if (c.type === 'created_time') {
                    val = AdvancedTable._getLocalISO(row ? row.createdAt : null);
                } else if (c.type === 'last_edited_time') {
                    val = AdvancedTable._getLocalISO(row ? row.updatedAt : null);
                } else if (c.type === 'relation' || c.type === 'relation_backlink') {
                    const details = AdvancedTable.resolveRelationDetails(c, cellVal, renderCache);
                    val = details.map(d => d.name);
                } else if (c.type === 'note_link') {
                    val = AdvancedTable.getFormatDisplayValue(c, cellVal, renderCache);
                } else if (c.type !== 'formula') {
                    val = cellVal;
                    // Se una colonna numerica contiene un valore numerico stringa, esegui cast a Number
                    if (c.type === 'number' && typeof val === 'string' && val.trim() !== '' && !isNaN(Number(val))) {
                        val = Number(val);
                    }
                } else if (virtualCells && virtualCells[c.id] !== undefined) {
                    val = virtualCells[c.id];
                    // Se il risultato virtuale è un numero salvato come stringa, restituiscilo come Number nativo
                    if (typeof val === 'string' && val.trim() !== '' && !isNaN(Number(val))) {
                        val = Number(val);
                    }
                }

                target[propName] = val;
                return val;
            }
        });
    },

    buildVirtualRow: (tableId, row, state, renderCache = {}) => {
        // GUARDIA RICORSIVA: Intercetta rientri multipli sulla stessa riga durante il ciclo di calcolo virtuale
        if (!renderCache._resolvingVRows) renderCache._resolvingVRows = new Set();
        const vRowKey = `${tableId}_${row.id}`;
        if (renderCache._resolvingVRows.has(vRowKey)) {
            return { ...row, virtualCells: { ...(row.virtualCells || row.cells || {}) } };
        }
        renderCache._resolvingVRows.add(vRowKey);

        let vRow;
        try {
            vRow = { ...row, virtualCells: { ...(row.cells || {}) } };

            // Inizializzazione protettiva per garantire che i record non abbiano timestamp indefiniti
            const rowCreated = row.createdAt || (row.createdAt = Date.now());
            const rowUpdated = row.updatedAt || (row.updatedAt = rowCreated);

            (state.columns || []).forEach(col => {
                // Popolamento unificato e coerente dei timestamp di sistema
                if (col.type === 'created_time') {
                    vRow.virtualCells[col.id] = rowCreated ? AdvancedTable.formatTime(rowCreated) : '';
                    return;
                }
                if (col.type === 'last_edited_time') {
                    vRow.virtualCells[col.id] = rowUpdated ? AdvancedTable.formatTime(rowUpdated) : '';
                    return;
                }

                // =========================================================================
                // CALCOLO IN TEMPO REALE DEI BACKLINK (RELATION_BACKLINK)
                // =========================================================================
                if (col.type === 'relation_backlink' && col.linkedTableId && col.linkedColId) {
                    if (!renderCache.backlinks) renderCache.backlinks = {};
                    if (!renderCache.backlinks[col.id]) {
                        renderCache.backlinks[col.id] = {};
                        const sourceDbId = AdvancedTable._resolveSourceId(col.linkedTableId);
                        const sourceState = AdvancedTable.getTableState(sourceDbId);
                        
                        if (sourceState && Array.isArray(sourceState.rows)) {
                            sourceState.rows.forEach(srcRow => {
                                let rawVals = (srcRow.cells || {})[col.linkedColId];
                                // Normalizzazione rigorosa: sia array che singolo valore stringa diventano un array
                                let vals = Array.isArray(rawVals) ? rawVals : (rawVals ? [rawVals] : []);
                                
                                vals.forEach(targetId => {
                                    if (targetId) {
                                        if (!renderCache.backlinks[col.id][targetId]) {
                                            renderCache.backlinks[col.id][targetId] = [];
                                        }
                                        renderCache.backlinks[col.id][targetId].push(srcRow);
                                    }
                                });
                            });
                        }
                    }

                    let backlinks = renderCache.backlinks[col.id][row.id] || [];

                    if (col.backlinkDisplay === 'property' && col.backlinkPropertyId) {
                        let props = backlinks.map(r => (r.cells || {})[col.backlinkPropertyId]).filter(v => v !== '' && v !== null && v !== undefined);
                        props = props.flat(); 
                        
                        if (col.backlinkDistinct) {
                            props = [...new Set(props.map(String))];
                        }
                        
                        if (col.backlinkAggType === 'count') {
                            vRow.virtualCells[col.id] = props.length;
                        } else if (col.backlinkAggType === 'sum') {
                            const nums = props.map(v => parseFloat(v)).filter(n => !isNaN(n));
                            vRow.virtualCells[col.id] = nums.reduce((a, b) => a + b, 0);
                        } else {
                            vRow.virtualCells[col.id] = props.join(', ');
                        }
                    } else if (col.backlinkDisplay === 'count') {
                        vRow.virtualCells[col.id] = backlinks.length;
                    } else {
                        vRow.virtualCells[col.id] = backlinks.map(r => r.id);
                    }
                    return;
                }

                // RISOLUZIONE ROLLUP (Sia uscenti che entranti/inversi da altri database)
                if (col.type === 'rollup' && col.relationColId && col.targetColId) {
                    let targetTableId = col.targetTableId;
                    let targetRows = [];

                    const isIncoming = (col.rollupDirection === 'incoming') || String(col.relationColId).startsWith('INCOMING:');

                    if (isIncoming) {
                        const parts = String(col.relationColId).startsWith('INCOMING:') ? col.relationColId.split(':') : [];
                        targetTableId = targetTableId || parts[1];
                        const foreignColId = col.foreignRelColId || parts[2];

                        if (!targetTableId || !foreignColId) {
                            vRow.virtualCells[col.id] = '';
                            return;
                        }

                        // Utilizziamo la cache per lookup O(1) velocissimo
                        if (!renderCache.backlinks) renderCache.backlinks = {};
                        const cacheKey = `rollup_${targetTableId}_${foreignColId}`;
                        if (!renderCache.backlinks[cacheKey]) {
                            renderCache.backlinks[cacheKey] = {};
                            const sourceDbState = AdvancedTable.getTableState(targetTableId);
                            if (sourceDbState && Array.isArray(sourceDbState.rows)) {
                                sourceDbState.rows.forEach(srcRow => {
                                    let foreignVals = (srcRow.cells || {})[foreignColId];
                                    if (!Array.isArray(foreignVals)) foreignVals = foreignVals ? [foreignVals] : [];
                                    foreignVals.forEach(v => {
                                        if (v) {
                                            if (!renderCache.backlinks[cacheKey][v]) renderCache.backlinks[cacheKey][v] = [];
                                            renderCache.backlinks[cacheKey][v].push(srcRow);
                                        }
                                    });
                                });
                            }
                        }

                        targetRows = renderCache.backlinks[cacheKey][row.id] || [];
                    } else {
                        const relColDef = (state.columns || []).find(c => c.id === col.relationColId);
                        if (!relColDef) {
                            vRow.virtualCells[col.id] = '';
                            return;
                        }

                        // Se è un backlink locale già presente nella tabella
                        if (relColDef.type === 'relation_backlink') {
                            targetTableId = relColDef.linkedTableId;
                            const foreignColId = relColDef.linkedColId;

                            if (!targetTableId || !foreignColId) {
                                vRow.virtualCells[col.id] = '';
                                return;
                            }

                            if (!renderCache.backlinks) renderCache.backlinks = {};
                            const cacheKey = `rollup_${targetTableId}_${foreignColId}`;
                            if (!renderCache.backlinks[cacheKey]) {
                                renderCache.backlinks[cacheKey] = {};
                                const sourceDbState = AdvancedTable.getTableState(targetTableId);
                                if (sourceDbState && Array.isArray(sourceDbState.rows)) {
                                    sourceDbState.rows.forEach(srcRow => {
                                        let foreignVals = (srcRow.cells || {})[foreignColId];
                                        if (!Array.isArray(foreignVals)) foreignVals = foreignVals ? [foreignVals] : [];
                                        foreignVals.forEach(v => {
                                            if (v) {
                                                if (!renderCache.backlinks[cacheKey][v]) renderCache.backlinks[cacheKey][v] = [];
                                                renderCache.backlinks[cacheKey][v].push(srcRow);
                                            }
                                        });
                                    });
                                }
                            }
                            targetRows = renderCache.backlinks[cacheKey][row.id] || [];
                        } else {
                            // Relazione uscente classica: LOOKUP O(1) TRAMITE INDICE INVERTITO IN MEMORIA
                            targetTableId = relColDef.targetTableId;
                            let relationVals = (row.cells || {})[col.relationColId];
                            if (!Array.isArray(relationVals)) relationVals = relationVals ? [relationVals] : [];
                            if (relationVals.length === 0) {
                                vRow.virtualCells[col.id] = '';
                                return;
                            }

                            relationVals.forEach(tId => {
                                const tRow = AdvancedTable.getRow(targetTableId, tId);
                                if (tRow) {
                                    targetRows.push(tRow);
                                }
                            });
                        }
                    }

                    if (targetRows.length === 0 || !targetTableId) {
                        vRow.virtualCells[col.id] = '';
                        return;
                    }

                    const targetState = AdvancedTable.getTableState(targetTableId);
                    if (!targetState) {
                        vRow.virtualCells[col.id] = '';
                        return;
                    }

                    const targetColDef = (targetState.columns || []).find(c => c.id === col.targetColId);
                    if (!targetColDef) {
                        vRow.virtualCells[col.id] = '';
                        return;
                    }

                    let rolled = [];
                    targetRows.forEach(tRow => {
                        let val;
                        if (targetColDef.type === 'created_time') val = AdvancedTable.formatTime(tRow.createdAt);
                        else if (targetColDef.type === 'last_edited_time') val = AdvancedTable.formatTime(tRow.updatedAt);
                        else if (targetColDef.type === 'formula' && typeof AdvancedTable.evaluateFormula === 'function') {
                            let tVirtualCells = {};
                            (targetState.columns || []).forEach(tc => {
                                if (tc.type === 'created_time') tVirtualCells[tc.id] = AdvancedTable.formatTime(tRow.createdAt);
                                else if (tc.type === 'last_edited_time') tVirtualCells[tc.id] = AdvancedTable.formatTime(tRow.updatedAt);
                                else tVirtualCells[tc.id] = (tRow.cells || {})[tc.id];
                            });
                            try {
                                val = AdvancedTable.evaluateFormula(targetColDef.formula, {cells: tVirtualCells, createdAt: tRow.createdAt, updatedAt: tRow.updatedAt}, targetState.columns, targetTableId, targetState.title, tVirtualCells, renderCache);
                            } catch(e) { val = ''; }
                        }
                        else if (targetColDef.type === 'rollup' || targetColDef.type === 'relation_backlink') {
                            const vTargetRow = AdvancedTable.buildVirtualRow(targetTableId, tRow, targetState, renderCache);
                            val = vTargetRow.virtualCells[col.targetColId];
                        }
                        else val = (tRow.cells || {})[col.targetColId];

                        if (val !== undefined && val !== null && val !== '') {
                            if (targetColDef.type === 'relation' || targetColDef.type === 'relation_backlink') {
                                const details = AdvancedTable.resolveRelationDetails(targetColDef, val, renderCache);
                                val = details.map(d => d.name).filter(n => n && n !== I18n.t('adv_record.orphan_badge'));
                            }
                            if (typeof val === 'object' && !Array.isArray(val)) {
                                if (val.start && val.end) val = `${val.start} ➔ ${val.end}`;
                                else if (val.start) val = val.start;
                                else val = JSON.stringify(val);
                            }
                            if (Array.isArray(val)) rolled.push(...val);
                            else rolled.push(val);
                        }
                    });

                    vRow.virtualCells[col.id] = [...new Set(rolled)].join(', ');
                }
            });

            // ORDINAMENTO TOPOLOGICO FORMULE
            const formulaCols = (state.columns || []).filter(c => c.type === 'formula');
            if (formulaCols.length > 0) {
                const resolved = new Set();
                const resolving = new Set();
                const circularCols = new Set();

                const buildColRefRegex = (targetCol) => {
                    const escapedName = targetCol.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const escapedId = targetCol.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
                    const isIdent = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(targetCol.name);
                    return new RegExp(`\\briga\\s*\\[\\s*(["'\`])(?:${escapedName}|${escapedId})\\1\\s*\\]` + (isIdent ? `|\\briga\\.${escapedName}\\b` : ''));
                };

                const resolveFormula = (col) => {
                    if (resolved.has(col.id)) return circularCols.has(col.id);
                    
                    // Prevenzione Paradossi / Loop Infiniti
                    if (resolving.has(col.id)) {
                        vRow.virtualCells[col.id] = I18n.t('adv_context.circular_ref_warning');
                        circularCols.add(col.id);
                        resolved.add(col.id);
                        return true;
                    }
                    
                    resolving.add(col.id);

                    // Rilevazione esplicita di auto-riferimento diretto (evita lettura di valori stale da row.cells)
                    if (col.formula && buildColRefRegex(col).test(col.formula)) {
                        vRow.virtualCells[col.id] = I18n.t('adv_context.circular_ref_warning');
                        circularCols.add(col.id);
                        resolving.delete(col.id);
                        resolved.add(col.id);
                        return true;
                    }

                    // Cerca dipendenze incrociate analizzando il codice sorgente della formula (sia per nome che per ID)
                    let hasCircularDep = false;
                    formulaCols.forEach(otherCol => {
                        if (otherCol.id !== col.id && col.formula) {
                            if (buildColRefRegex(otherCol).test(col.formula)) {
                                if (resolveFormula(otherCol)) {
                                    hasCircularDep = true;
                                }
                            }
                        }
                    });

                    if (hasCircularDep || circularCols.has(col.id)) {
                        vRow.virtualCells[col.id] = I18n.t('adv_context.circular_ref_warning');
                        circularCols.add(col.id);
                        resolving.delete(col.id);
                        resolved.add(col.id);
                        return true;
                    }

                    // Valuta in sicurezza sapendo che le dipendenze a sinistra o destra sono già calcolate in vRow.virtualCells
                    vRow.virtualCells[col.id] = (typeof AdvancedTable.evaluateFormula === 'function') ? 
                        AdvancedTable.evaluateFormula(col.formula, vRow, state.columns, tableId, state.title, vRow.virtualCells, renderCache) : '';
                    
                    resolving.delete(col.id);
                    resolved.add(col.id);
                    return false;
                };

                formulaCols.forEach(col => resolveFormula(col));
            }
        } finally {
            renderCache._resolvingVRows.delete(vRowKey);
        }

        return vRow;
    }
});