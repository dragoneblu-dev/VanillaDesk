/**
 * js/export-markdown-import.js
 * Sottomodulo di ExportManager dedicato all'Importazione e Parsing di file Markdown.
 * - Estrae i tag e le proprietà di pagina per l'integrazione con SYS_PROPERTIES_DB (getNoteTags, saveNoteTagsToSystemDB).
 * - Parser deterministico Frontmatter YAML Obsidian (parseYamlFrontmatter) BOM-safe, EOF-safe, chiavi Unicode,
 *   block scalar (| / >) e preservazione delle strutture annidate senza promuoverle a colonne radice.
 * - Sincronizzazione automatica delle proprietà Frontmatter in SYS_PROPERTIES_DB (saveNotePropertiesToSystemDB)
 *   con mappatura delle chiavi canoniche (title/created/updated/favorite) e protezione contro perdita dati su conflitto di tipo.
 * - Estrazione integrata di tag YAML ed hashtag nel corpo (extractTagsFromMarkdown).
 * - Interfaccia di apertura file e pipeline transazionale di creazione nota (importMarkdown, processMarkdownImport)
 *   con risoluzione dei wikilink [[...]] verso le note esistenti e avviso per immagini locali non copiabili.
 * - Parser completo da Markdown a HTML (parseMarkdownToHTML, _parseMarkdownCellText) con sanificazione XSS locale
 *   (sanitizeImportedHTML) contro script, handler on* e schemi pericolosi (javascript:, vbscript:, data:text/html).
 * CLEAN I18N CALLS: Chiamate dirette a I18n.t() senza controlli ternari o stringhe di fallback duplicate.
 */

Object.assign(ExportManager, {

    _frontmatterRegex: /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/,

    _inferYamlColumnType: (val) => {
        if (typeof val === 'boolean') return 'checkbox';
        if (Array.isArray(val)) return 'multi-select';
        if (typeof val === 'number') return 'number';

        const str = String(val).trim();
        if (!str) return null;
        if (str.toLowerCase() === 'true' || str.toLowerCase() === 'false') return 'checkbox';
        if (/^\[\[\s*[^\]|#]+?(?:#[^\]|]+?)?(?:\|[^\]]+?)?\s*\]\]$/.test(str)) return 'note_link';
        if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return 'date';
        if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(str)) return 'datetime';
        if (/^-?\d+(\.\d+)?$/.test(str)) return 'number';
        return 'text';
    },

    // Sanificazione difensiva dell'HTML grezzo importato da Markdown di terze parti
    sanitizeImportedHTML: (html) => {
        if (!html || typeof html !== 'string') return '';
        const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
        const root = doc.body.firstElementChild;
        if (!root) return '';

        root.querySelectorAll('script, style, object, embed, applet, form, meta, link, base, noscript, iframe, foreignObject').forEach(el => {
            el.remove();
        });

        root.querySelectorAll('*').forEach(el => {
            const tag = el.tagName.toUpperCase();
            Array.from(el.attributes).forEach(attr => {
                const name = attr.name.toLowerCase();
                const val = (attr.value || '').trim();
                const compactVal = val.replace(/[\s\u0000-\u001F]+/g, '').toLowerCase();

                if (name.startsWith('on')) {
                    el.removeAttribute(attr.name);
                    return;
                }

                if (['href', 'xlink:href', 'action', 'formaction'].includes(name)) {
                    if (/^(javascript:|vbscript:|data:)/i.test(compactVal)) {
                        el.removeAttribute(attr.name);
                    }
                    return;
                }

                if (name === 'src') {
                    const isDangerousScheme = /^(javascript:|vbscript:)/i.test(compactVal) ||
                        (compactVal.startsWith('data:') && !((tag === 'IMG' && compactVal.startsWith('data:image/')) || (tag === 'AUDIO' && compactVal.startsWith('data:audio/'))));
                    if (isDangerousScheme) {
                        el.removeAttribute(attr.name);
                    }
                }
            });
        });

        return root.innerHTML;
    },

    // Recupera i tag di una specifica nota da SYS_PROPERTIES_DB
    getNoteTags: (noteId) => {
        if (!noteId || !AppState.databases) return [];
        const propsDb = AppState.databases['SYS_PROPERTIES_DB'];
        if (!propsDb || !Array.isArray(propsDb.rows)) return [];
        const sysRow = propsDb.rows.find(r => r.cells && r.cells['sys_c_note'] === noteId);
        if (!sysRow || !Array.isArray(sysRow.cells['sys_c_tags'])) return [];
        return sysRow.cells['sys_c_tags'].filter(t => t && String(t).trim() !== '');
    },

    // Salva i tag estratti da un testo Markdown direttamente in SYS_PROPERTIES_DB con parametro opzionale skipEnsure
    saveNoteTagsToSystemDB: (noteId, tagsArray, skipEnsure = false) => {
        if (!noteId || !tagsArray || tagsArray.length === 0) return;
        if (!skipEnsure && typeof AdvancedTable !== 'undefined') {
            AdvancedTable.ensureSystemPropertiesDB();
        }
        const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
        if (!propsDb || !Array.isArray(propsDb.rows)) return;

        let sysRow = propsDb.rows.find(r => r.cells && r.cells['sys_c_note'] === noteId);
        if (!sysRow) {
            sysRow = {
                id: 'sys_r_' + noteId,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                cells: { 'sys_c_note': noteId, 'sys_c_tags': [] }
            };
            propsDb.rows.push(sysRow);
        }

        if (!Array.isArray(sysRow.cells['sys_c_tags'])) {
            sysRow.cells['sys_c_tags'] = [];
        }

        if (!propsDb.selectOptions) propsDb.selectOptions = {};
        if (!Array.isArray(propsDb.selectOptions['sys_c_tags'])) {
            propsDb.selectOptions['sys_c_tags'] = [];
        }

        tagsArray.forEach(t => {
            // Pulizia difensiva: rimuove trattini residui, cancelletti, spazi e apici
            const cleanTag = String(t)
                .replace(/^[-#\s]+/, '')
                .replace(/["']/g, '')
                .trim();

            if (cleanTag) {
                if (!sysRow.cells['sys_c_tags'].includes(cleanTag)) {
                    sysRow.cells['sys_c_tags'].push(cleanTag);
                }
                if (!propsDb.selectOptions['sys_c_tags'].includes(cleanTag)) {
                    propsDb.selectOptions['sys_c_tags'].push(cleanTag);
                }
            }
        });
        sysRow.updatedAt = Date.now();
    },

    // =========================================================================
    // PARSER DETERMINISTICO FRONTMATTER YAML OBSIDIAN
    // Estrae tutte le proprietà scalari, chiavi Unicode, liste, block scalar e strutture annidate
    // =========================================================================
    parseYamlFrontmatter: (yamlText) => {
        if (!yamlText || typeof yamlText !== 'string') return {};
        const lines = yamlText.replace(/^\uFEFF/, '').split(/\r?\n/);
        const result = {};
        let currentKey = null;
        let currentMode = null; // 'pending' | 'list' | 'block' | 'nested'
        let blockFold = false;
        let bufferLines = [];

        const stripOuterQuotes = (str) => {
            const s = str.trim();
            if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
                return s.slice(1, -1).trim();
            }
            return s;
        };

        const flushPending = () => {
            if (!currentKey) return;
            if (currentMode === 'pending') {
                result[currentKey] = '';
            } else if (currentMode === 'block') {
                const minIndent = bufferLines.reduce((min, l) => {
                    if (!l.trim()) return min;
                    const m = l.match(/^(\s*)/);
                    return Math.min(min, m ? m[1].length : 0);
                }, Infinity);
                const stripped = bufferLines.map(l => minIndent === Infinity ? l.trim() : l.slice(minIndent));
                result[currentKey] = blockFold
                    ? stripped.map(l => l.trim()).join(' ').trim()
                    : stripped.join('\n').trimEnd();
            } else if (currentMode === 'nested') {
                const minIndent = bufferLines.reduce((min, l) => {
                    if (!l.trim()) return min;
                    const m = l.match(/^(\s*)/);
                    return Math.min(min, m ? m[1].length : 0);
                }, Infinity);
                result[currentKey] = bufferLines.map(l => minIndent === Infinity ? l.trim() : l.slice(minIndent)).join('\n').trimEnd();
            }
            currentKey = null;
            currentMode = null;
            blockFold = false;
            bufferLines = [];
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            const trimmed = line.trim();
            if (!trimmed && currentMode !== 'block') continue;
            if (trimmed.startsWith('#') && currentMode !== 'block') continue;

            const isIndented = /^\s+/.test(line);

            if (currentKey && (currentMode === 'block' || currentMode === 'nested')) {
                if (isIndented || !trimmed) {
                    bufferLines.push(line);
                    continue;
                }
                flushPending();
            }

            // Rileva elemento di lista YAML: "  - valore" o "- valore" (solo dopo una chiave)
            const listMatch = line.match(/^\s*-\s+(.*)$/);
            if (listMatch && currentKey && (currentMode === 'pending' || currentMode === 'list')) {
                const itemVal = stripOuterQuotes(listMatch[1]);
                if (currentMode === 'pending') {
                    result[currentKey] = [itemVal];
                    currentMode = 'list';
                } else {
                    result[currentKey].push(itemVal);
                }
                continue;
            }

            // Righe indentate non-lista sotto una chiave vuota: trattate come blocco/sotto-mappa annidata
            if (isIndented && currentKey && currentMode === 'pending') {
                currentMode = 'nested';
                bufferLines = [line];
                continue;
            }

            // Rileva solo coppie chiave: valore top-level (supporto chiavi Unicode)
            if (!isIndented) {
                const keyValMatch = line.match(/^([^:\r\n#][^:\r\n]*?):(?:\s(.*))?$/);
                if (keyValMatch) {
                    flushPending();
                    currentKey = keyValMatch[1].trim();
                    const rawVal = (keyValMatch[2] || '').trim();

                    if (!rawVal) {
                        currentMode = 'pending';
                    } else if (/^[|>][+-]?$/.test(rawVal)) {
                        currentMode = 'block';
                        blockFold = rawVal.startsWith('>');
                        bufferLines = [];
                    } else if (rawVal.startsWith('[') && rawVal.endsWith(']')) {
                        // Array inline: [item1, item2, ...] con parsing sicuro di virgolette e wikilinks
                        const inner = rawVal.slice(1, -1).trim();
                        if (!inner) {
                            result[currentKey] = [];
                        } else {
                            const items = [];
                            let buffer = '';
                            let inQuotes = false;
                            let quoteChar = '';
                            let inWiki = false;

                            for (let c = 0; c < inner.length; c++) {
                                const ch = inner[c];
                                if (!inQuotes && (ch === '"' || ch === "'")) {
                                    inQuotes = true;
                                    quoteChar = ch;
                                } else if (inQuotes && ch === quoteChar) {
                                    inQuotes = false;
                                } else if (!inQuotes && ch === '[' && inner[c + 1] === '[') {
                                    inWiki = true;
                                    buffer += ch;
                                    continue;
                                } else if (!inQuotes && ch === ']' && inner[c - 1] === ']') {
                                    inWiki = false;
                                    buffer += ch;
                                    continue;
                                } else if (!inQuotes && !inWiki && ch === ',') {
                                    const cleanItem = stripOuterQuotes(buffer);
                                    if (cleanItem) items.push(cleanItem);
                                    buffer = '';
                                    continue;
                                }
                                buffer += ch;
                            }
                            if (buffer.trim()) {
                                const cleanItem = stripOuterQuotes(buffer);
                                if (cleanItem) items.push(cleanItem);
                            }
                            result[currentKey] = items;
                        }
                        currentKey = null;
                        currentMode = null;
                    } else {
                        result[currentKey] = stripOuterQuotes(rawVal);
                        currentKey = null;
                        currentMode = null;
                    }
                }
            }
        }

        flushPending();
        return result;
    },

    // Salva tutte le proprietà estratte dal Frontmatter YAML in SYS_PROPERTIES_DB creando dinamicamente le colonne
    saveNotePropertiesToSystemDB: (noteId, propertiesObj, noteMap = null, skipEnsure = false, inferredTypesMap = null) => {
        if (!noteId || !propertiesObj || typeof propertiesObj !== 'object') return;
        if (!skipEnsure && typeof AdvancedTable !== 'undefined') {
            AdvancedTable.ensureSystemPropertiesDB();
        }

        const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
        if (!propsDb || !Array.isArray(propsDb.rows) || !Array.isArray(propsDb.columns)) return;

        let sysRow = propsDb.rows.find(r => r.cells && r.cells['sys_c_note'] === noteId);
        if (!sysRow) {
            sysRow = {
                id: 'sys_r_' + noteId,
                createdAt: Date.now(),
                updatedAt: Date.now(),
                cells: { 'sys_c_note': noteId, 'sys_c_tags': [] }
            };
            propsDb.rows.push(sysRow);
        }

        if (!propsDb.selectOptions) propsDb.selectOptions = {};
        if (!propsDb.selectColors) propsDb.selectColors = {};

        const targetNoteObj = typeof Store !== 'undefined' ? Store.getNote(noteId) : null;

        for (const [rawKey, rawVal] of Object.entries(propertiesObj)) {
            const cleanKey = rawKey.trim();
            if (!cleanKey) continue;

            const lowerKey = cleanKey.toLowerCase();

            // 1. Gestione Tag / Tags: indirizzati alla colonna nativa sys_c_tags
            if (lowerKey === 'tags' || lowerKey === 'tag') {
                const tagList = Array.isArray(rawVal) ? rawVal : [rawVal];
                ExportManager.saveNoteTagsToSystemDB(noteId, tagList, true);
                continue;
            }

            // Chiavi canoniche di nota: non creare colonne duplicate in SYS_PROPERTIES_DB
            if (lowerKey === 'title') continue;
            if (lowerKey === 'favorite') {
                if (targetNoteObj) {
                    targetNoteObj.isMarked = (rawVal === true || String(rawVal).toLowerCase() === 'true' || String(rawVal).toLowerCase() === 'yes');
                    targetNoteObj._isDirty = true;
                }
                continue;
            }
            if (lowerKey === 'created' || lowerKey === 'updated') {
                if (targetNoteObj && rawVal) {
                    const parsedDate = new Date(String(rawVal));
                    if (!isNaN(parsedDate.getTime())) {
                        if (lowerKey === 'created') targetNoteObj.createdAt = parsedDate.toISOString();
                        else targetNoteObj.updatedAt = parsedDate.toISOString();
                        targetNoteObj._isDirty = true;
                    }
                }
                continue;
            }

            // Esclude chiavi di sistema interne
            if (lowerKey === 'id' || lowerKey === 'sys_c_note') continue;

            // 2. Controllo o creazione della colonna in SYS_PROPERTIES_DB
            let colDef = propsDb.columns.find(c => c.name.toLowerCase() === lowerKey || c.id.toLowerCase() === `prop_${lowerKey}`);
            
            const inferredType = (inferredTypesMap && inferredTypesMap.get(lowerKey)) ||
                ExportManager._inferYamlColumnType(rawVal) ||
                'text';

            if (!colDef) {
                const newColId = 'prop_' + Store.generateId();
                colDef = {
                    id: newColId,
                    name: cleanKey,
                    type: inferredType,
                    width: inferredType === 'note_link' ? 220 : 180,
                    hidden: false
                };
                propsDb.columns.push(colDef);
            }

            // 3. Normalizzazione e assegnazione del valore nella cella (senza perdita silenziosa su conflitti tipo)
            if (colDef.type === 'note_link') {
                const rawStr = String(rawVal).trim();
                const wikiMatch = rawStr.match(/^\[\[\s*([^\]|#]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\s*\]\]$/);
                
                let targetNoteTitle = rawStr;
                let anchor = null;
                let label = null;

                if (wikiMatch) {
                    targetNoteTitle = wikiMatch[1].trim();
                    anchor = wikiMatch[2] ? wikiMatch[2].trim() : null;
                    label = wikiMatch[3] ? wikiMatch[3].trim() : null;
                }

                let targetNoteId = null;
                if (noteMap && typeof noteMap.get === 'function') {
                    targetNoteId = noteMap.get(targetNoteTitle.toLowerCase()) || null;
                }
                if (!targetNoteId && AppState.notes) {
                    const found = AppState.notes.find(n => !n.deletedAt && (n.title || '').trim().toLowerCase() === targetNoteTitle.toLowerCase());
                    if (found) targetNoteId = found.id;
                }

                sysRow.cells[colDef.id] = {
                    noteId: targetNoteId,
                    title: label || targetNoteTitle,
                    anchor: anchor,
                    refId: null
                };
            } else if (colDef.type === 'checkbox') {
                const lowerBool = String(rawVal).trim().toLowerCase();
                if (rawVal === true || lowerBool === 'true' || lowerBool === 'yes') {
                    sysRow.cells[colDef.id] = true;
                } else if (rawVal === false || lowerBool === 'false' || lowerBool === 'no' || lowerBool === '') {
                    sysRow.cells[colDef.id] = false;
                } else {
                    console.warn(`[ExportManager] Valore non booleano conservato per la proprietà "${cleanKey}":`, rawVal);
                    sysRow.cells[colDef.id] = String(rawVal);
                }
            } else if (colDef.type === 'number') {
                const strVal = String(rawVal).trim();
                const n = parseFloat(strVal.replace(',', '.'));
                if (!strVal) {
                    sysRow.cells[colDef.id] = '';
                } else if (isNaN(n)) {
                    console.warn(`[ExportManager] Valore non numerico conservato come testo per la proprietà "${cleanKey}":`, rawVal);
                    sysRow.cells[colDef.id] = strVal;
                } else {
                    sysRow.cells[colDef.id] = n;
                }
            } else if (colDef.type === 'multi-select') {
                const arr = Array.isArray(rawVal) ? rawVal.map(String) : [String(rawVal)];
                sysRow.cells[colDef.id] = arr;

                if (!propsDb.selectOptions[colDef.id]) propsDb.selectOptions[colDef.id] = [];
                arr.forEach(optVal => {
                    const cleanOpt = optVal.trim();
                    if (cleanOpt && !propsDb.selectOptions[colDef.id].includes(cleanOpt)) {
                        propsDb.selectOptions[colDef.id].push(cleanOpt);
                    }
                });
            } else {
                sysRow.cells[colDef.id] = Array.isArray(rawVal) ? rawVal.join(', ') : String(rawVal);
            }
        }

        sysRow.updatedAt = Date.now();
    },

    // Estrae i tag sia da Frontmatter YAML (inline o multilinea) che da hashtag nel corpo (#tag, #famiglia/figli)
    extractTagsFromMarkdown: (markdownText) => {
        const tags = new Set();
        if (!markdownText || typeof markdownText !== 'string') return [];

        // 1. Estrazione tramite il parser deterministico YAML (BOM-safe ed EOF-safe)
        const yamlMatch = markdownText.match(ExportManager._frontmatterRegex);
        if (yamlMatch) {
            const parsedProps = ExportManager.parseYamlFrontmatter(yamlMatch[1]);
            for (const [key, val] of Object.entries(parsedProps)) {
                if (key.toLowerCase() === 'tags' || key.toLowerCase() === 'tag') {
                    const tagArray = Array.isArray(val) ? val : [val];
                    tagArray.forEach(t => {
                        const clean = String(t).replace(/^[-#\s]+/, '').replace(/["']/g, '').trim();
                        if (clean) tags.add(clean);
                    });
                }
            }
        }

        // 2. Estrazione da Hashtag nel corpo del testo (#progetto, #fase/1, #family/wife)
        const cleanNoCode = markdownText
            .replace(/```[\s\S]*?```/g, '')
            .replace(/`[^`]*`/g, '')
            .replace(/<[^>]+>/g, '');

        const tagRegex = /(?:^|\s)#([a-zA-ZÀ-ÿ][a-zA-ZÀ-ÿ0-9_\-\/]*)/g;
        let match;
        while ((match = tagRegex.exec(cleanNoCode)) !== null) {
            const tagVal = match[1].trim();
            if (tagVal && !/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(tagVal)) {
                tags.add(tagVal);
            }
        }

        return Array.from(tags);
    },

    importMarkdown: async () => {
        try {
            if (window.showOpenFilePicker) {
                const [fileHandle] = await window.showOpenFilePicker({
                    types: [{ description: 'Markdown Files', accept: { 'text/markdown': ['.md', '.markdown', '.txt'] } }],
                });
                const file = await fileHandle.getFile();
                const mdText = await file.text();
                
                const title = file.name.replace(/\.(md|markdown|txt)$/i, '');
                ExportManager.processMarkdownImport(mdText, title);
            } else {
                const input = document.createElement('input');
                input.type = 'file';
                input.accept = '.md,.markdown,.txt';
                input.onchange = (e) => {
                    const file = e.target.files[0];
                    if (!file) return;
                    
                    const title = file.name.replace(/\.(md|markdown|txt)$/i, '');
                    const reader = new FileReader();
                    reader.onload = (event) => ExportManager.processMarkdownImport(event.target.result, title);
                    reader.readAsText(file);
                };
                input.click();
            }
        } catch (err) {
            if (err.name !== 'AbortError') alert(I18n.t('export_import.alert_open_md_error', { error: err.message }));
        }
    },

    processMarkdownImport: (mdText, title) => {
        if (!mdText) return;

        // Estrazione di tutte le proprietà dal Frontmatter YAML (BOM-safe ed EOF-safe) e di tutti i tag
        const normalizedMd = mdText.replace(/^\uFEFF/, '');
        const yamlMatch = normalizedMd.match(ExportManager._frontmatterRegex);
        const yamlProperties = yamlMatch ? ExportManager.parseYamlFrontmatter(yamlMatch[1]) : {};
        const extractedTags = ExportManager.extractTagsFromMarkdown(normalizedMd);

        // Rimozione del Frontmatter prima di convertire l'HTML per non mostrare testo grezzo
        let cleanMd = normalizedMd.replace(ExportManager._frontmatterRegex, '');

        // Mappa note esistenti per risolvere wikilink [[...]] anche nell'import singolo
        const noteMap = new Map();
        (AppState.notes || []).forEach(n => {
            if (!n.deletedAt && n.title) {
                const key = n.title.trim().toLowerCase();
                if (!noteMap.has(key)) noteMap.set(key, n.id);
            }
        });

        const localAssetsSkipped = new Set();

        cleanMd = cleanMd.replace(/!\[\[\s*([^\]|#]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\s*\]\]/g, (match, target) => {
            localAssetsSkipped.add(target.trim());
            return I18n.t('obsidian_importer.asset_not_found', { target: target.trim() });
        });

        cleanMd = cleanMd.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (match, alt, rawPath) => {
            const trimmedPath = rawPath.trim().replace(/^<|>$/g, '');
            if (!/^(https?:|data:|blob:)/i.test(trimmedPath)) {
                localAssetsSkipped.add(trimmedPath);
            }
            return match;
        });

        cleanMd = cleanMd.replace(/\[\[\s*([^\]|#]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\s*\]\]/g, (match, target, heading, label) => {
            const targetClean = target.trim().toLowerCase();
            const targetNoteId = noteMap.get(targetClean);
            const displayLabel = label ? label.trim() : (heading ? `${target.trim()} > ${heading.trim()}` : target.trim());
            if (targetNoteId) {
                const anchorAttr = heading ? ` data-anchor="${UI.escapeHTML(heading.trim())}"` : '';
                return `<a href="#" class="internal-link" data-note-id="${targetNoteId}"${anchorAttr}>${UI.escapeHTML(displayLabel)}</a>`;
            }
            return I18n.t('obsidian_importer.link_unresolved', { label: displayLabel });
        });

        let htmlContent = ExportManager.parseMarkdownToHTML(cleanMd);
        if (typeof Editor !== 'undefined' && typeof Editor.minifyHTMLForStorage === 'function') {
            htmlContent = Editor.minifyHTMLForStorage(htmlContent);
        }

        const noteId = Store.generateId();
        const now = new Date().toISOString();
        
        const newNote = {
            id: noteId,
            parentId: AppState.currentNoteId || null, 
            title: title || I18n.t('export_import.default_imported_note_title'),
            content: htmlContent,
            isMarked: false,
            expanded: true,
            createdAt: now,
            updatedAt: now,
            revId: Store.generateId(),
            _baseRevId: Store.generateId(),
            _isDraft: false,
            _isDirty: true
        };
        
        AppState.notes.push(newNote);
        
        // Sincronizzazione atomica di tutte le proprietà Frontmatter e dei tag in SYS_PROPERTIES_DB
        if (typeof AdvancedTable !== 'undefined') {
            AdvancedTable.ensureSystemPropertiesDB();
        }

        if (Object.keys(yamlProperties).length > 0) {
            ExportManager.saveNotePropertiesToSystemDB(noteId, yamlProperties, noteMap, true);
        }

        if (extractedTags.length > 0) {
            ExportManager.saveNoteTagsToSystemDB(noteId, extractedTags, true);
        } else if (Object.keys(yamlProperties).length === 0 && typeof AdvancedTable !== 'undefined') {
            AdvancedTable.syncSystemPropertiesRow(noteId);
        }

        if (typeof UI !== 'undefined') {
            if (typeof UI.renderTree === 'function') UI.renderTree();
            if (typeof UI.selectNote === 'function') UI.selectNote(noteId);
            if (typeof UI.showToast === 'function') UI.showToast(I18n.t('export_import.toast_md_imported', { title }), 'success');
        }

        if (localAssetsSkipped.size > 0) {
            const list = Array.from(localAssetsSkipped);
            console.warn('[ExportManager] Immagini/allegati locali non copiabili da import singolo:', list);
            alert(`Nota importata con allegati locali non copiati (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}\n\nPer importare automaticamente anche gli allegati locali, usa "Importa Vault Obsidian...".`);
        }
        
        if (typeof Store !== 'undefined' && typeof Store.triggerAutoSave === 'function') {
            Store.triggerAutoSave(true);
        }
    },

    _parseMarkdownCellText: (cellText) => {
        if (!cellText || cellText.trim() === '') return '<br>';
        let t = cellText.trim();
        t = t.replace(/<br\s*[\/]?>/gi, '<br>');
        
        // Conversione evidenziazione in stile VanillaDesk
        t = t.replace(/==(.*?)==/g, '<span class="hl-c5">$1</span>');
        t = t.replace(/<mark(?![^>]*class=["'][^"']*(?:search-highlight|active-highlight)[^"']*["'])[^>]*>(.*?)<\/mark>/gi, '<span class="hl-c5">$1</span>');

        const protectedUrls = [];
        t = t.replace(/(\[[^\]\n]*\]\()([^)\n]+)(\))/g, (m, pre, url, post) => {
            protectedUrls.push(url);
            return `${pre}\uE000VDURL:${protectedUrls.length - 1}\uE001${post}`;
        });

        const protectedTags = [];
        t = t.replace(/<[^>]+>/g, (tag) => {
            protectedTags.push(tag);
            return `\uE000VDTAG:${protectedTags.length - 1}\uE001`;
        });

        t = t.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
        t = t.replace(/\*(.*?)\*/g, '<i>$1</i>');
        t = t.replace(/(?<![a-zA-Z0-9])__([^_\n]+?)__(?![a-zA-Z0-9])/g, '<b>$1</b>');
        t = t.replace(/(?<![a-zA-Z0-9])_([^_\n]+?)_(?![a-zA-Z0-9])/g, '<i>$1</i>');
        t = t.replace(/~~(.*?)~~/g, '<s>$1</s>');
        t = t.replace(/`([^`]+)`/g, '<code>$1</code>');

        t = t.replace(/\uE000VDTAG:(\d+)\uE001/g, (m, idx) => protectedTags[parseInt(idx, 10)] ?? m);
        t = t.replace(/\uE000VDURL:(\d+)\uE001/g, (m, idx) => protectedUrls[parseInt(idx, 10)] ?? m);

        t = t.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank">$1</a>');
        return t || '<br>';
    },

    parseMarkdownToHTML: (md, _isNested = false) => {
        let html = md.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        // 1. TOKENIZZAZIONE DEI BLOCCHI DI CODICE FENCED (```...```)
        const codeBlocks = [];
        html = html.replace(/```([\w-]*)[^\n]*\n([\s\S]*?)```/gm, (match, lang, code) => {
            const blockId = 'adv_code_' + Store.generateId();
            const cleanLang = lang || 'none';
            
            if (!AppState.databases) AppState.databases = {};
            AppState.databases[blockId] = { title: I18n.t('export_import.default_imported_code_title'), language: cleanLang, content: code };

            const shell = `<div id="${blockId}" class="adv-widget-shell widget-type-code code-wrapper" data-widget-type="code" contenteditable="false"></div>`;
            
            codeBlocks.push(shell);
            return `\n\n<vd-code-token id="${codeBlocks.length - 1}"></vd-code-token>\n\n`;
        });

        // 2. PARSING OBSIDIAN COMMENTS %%testo%% ED INLINE FOOTNOTES ^[testo] -> APPUNTI NASCOSTI VANILLADESK
        const inlineNoteIcon = typeof Icons !== 'undefined' ? Icons.noteInline : '💬';
        const buildInlineNoteHtml = (commentText) => {
            const clean = commentText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r\n|\n|\r/g, '<br>').trim();
            return `\u200B<span class="inline-note-wrapper adv-inline-shell" data-widget-type="inline-note" contenteditable="false"><span class="inline-note-marker" contenteditable="false">${inlineNoteIcon}</span><span class="inline-note-data" style="display: none;">${clean}</span></span>\u200B`;
        };

        html = html.replace(/%%([\s\S]*?)%%/g, (match, text) => buildInlineNoteHtml(text));
        html = html.replace(/\^\[([\s\S]*?)\]/g, (match, text) => buildInlineNoteHtml(text));

        // 3. TOKENIZZAZIONE DEI BLOCKQUOTE CONTINUI E OBSIDIAN CALLOUTS (> [!TYPE])
        // Eseguita PRIMA della tokenizzazione del codice inline del documento padre,
        // garantendo che le variabili tecniche (`maintenance_work_mem`) siano risolte
        // all'interno del proprio contesto ricorsivo senza collisioni di indici token.
        const quoteBlocks = [];
        html = html.replace(/(?:^[ \t]*>[ \t]?[^\n]*(?:\n|$))+/gm, (blockMatch) => {
            const rawLines = blockMatch.split('\n');
            const cleanLines = [];
            for (let i = 0; i < rawLines.length; i++) {
                if (/^[ \t]*>/.test(rawLines[i])) {
                    cleanLines.push(rawLines[i].replace(/^[ \t]*>[ \t]?/, ''));
                } else if (rawLines[i].trim() !== '') {
                    cleanLines.push(rawLines[i]);
                }
            }

            while (cleanLines.length > 0 && cleanLines[cleanLines.length - 1].trim() === '') cleanLines.pop();
            while (cleanLines.length > 0 && cleanLines[0].trim() === '') cleanLines.shift();

            if (cleanLines.length === 0) return '';

            // Gestione Obsidian Callout sulla prima riga: [!TYPE] Titolo Opzionale
            const calloutMatch = cleanLines[0].match(/^\[!([a-zA-Z]+)\]\s*(.*)$/);
            if (calloutMatch) {
                const calloutType = calloutMatch[1].toUpperCase();
                const calloutTitle = calloutMatch[2].trim();
                cleanLines[0] = calloutTitle ? `**[${calloutType}] ${calloutTitle}**` : `**[${calloutType}]**`;
            }

            const innerMd = cleanLines.join('\n');
            const innerHtml = ExportManager.parseMarkdownToHTML(innerMd, true);

            quoteBlocks.push(`<blockquote>${innerHtml}</blockquote>`);
            return `\n\n<vd-quote-token id="${quoteBlocks.length - 1}"></vd-quote-token>\n\n`;
        });

        // 4. TOKENIZZAZIONE DELLE TABELLE MARKDOWN (Pipe Tables)
        // Estrae l'allineamento delle colonne (:---, :---:, ---:) e lo applica alle celle HTML generate
        const tableBlocks = [];
        const lines = html.split('\n');
        const outputLines = [];
        let inTable = false;
        let tableBuffer = [];

        const isTableLine = (l) => {
            const trimmed = l.trim();
            return trimmed.includes('|') && (trimmed.startsWith('|') || trimmed.endsWith('|') || trimmed.split('|').length >= 3);
        };

        const isDelimiterLine = (l) => {
            const trimmed = l.trim().replace(/^\|/, '').replace(/\|$/, '');
            const parts = trimmed.split('|').map(p => p.trim());
            return parts.length > 0 && parts.every(p => /^:?-+:?$/.test(p));
        };

        const flushTableBuffer = () => {
            if (tableBuffer.length >= 2 && isDelimiterLine(tableBuffer[1])) {
                const headerLine = tableBuffer[0].trim().replace(/^\|/, '').replace(/\|$/, '');
                const headers = headerLine.split('|').map(h => h.trim());
                
                // Estrazione allineamento colonne dalla riga delimitatore (es. :---, :---:, ---:)
                const delimiterLine = tableBuffer[1].trim().replace(/^\|/, '').replace(/\|$/, '');
                const delimiterParts = delimiterLine.split('|').map(p => p.trim());
                const colAlignments = headers.map((_, idx) => {
                    const part = delimiterParts[idx] || '';
                    const hasLeftColon = part.startsWith(':');
                    const hasRightColon = part.endsWith(':');
                    if (hasLeftColon && hasRightColon) return 'center';
                    if (hasRightColon) return 'right';
                    if (hasLeftColon) return 'left';
                    return 'left';
                });

                const dataLines = tableBuffer.slice(2);
                const stblId = 'stbl_' + Store.generateId();
                
                let tblHTML = `<div class="adv-widget-shell simple-table-wrapper" data-widget-type="simple-table" id="${stblId}" contenteditable="false">`;
                tblHTML += `<table class="table-striped" style="width:100%; table-layout:auto;"><tbody>`;
                
                // Intestazione con rispetto allineamento
                tblHTML += `<tr>`;
                headers.forEach((h, c) => {
                    const align = colAlignments[c];
                    const alignStyle = (align && align !== 'left') ? ` style="text-align: ${align};"` : '';
                    tblHTML += `<th contenteditable="true"${alignStyle}>${ExportManager._parseMarkdownCellText(h)}</th>`;
                });
                tblHTML += `</tr>`;
                
                // Righe di dati con rispetto allineamento
                dataLines.forEach(dLine => {
                    const cleanDLine = dLine.trim().replace(/^\|/, '').replace(/\|$/, '');
                    const cells = cleanDLine.split('|').map(c => c.trim());
                    
                    tblHTML += `<tr>`;
                    for (let c = 0; c < headers.length; c++) {
                        const cellContent = cells[c] !== undefined ? cells[c] : '';
                        const align = colAlignments[c];
                        const alignStyle = (align && align !== 'left') ? ` style="text-align: ${align};"` : '';
                        tblHTML += `<td contenteditable="true"${alignStyle}>${ExportManager._parseMarkdownCellText(cellContent)}</td>`;
                    }
                    tblHTML += `</tr>`;
                });
                
                tblHTML += `</tbody></table></div>`;
                
                tableBlocks.push(tblHTML);
                outputLines.push(`\n\n<vd-table-token id="${tableBlocks.length - 1}"></vd-table-token>\n\n`);
            } else {
                tableBuffer.forEach(tblLine => outputLines.push(tblLine));
            }
            tableBuffer = [];
            inTable = false;
        };

        for (let i = 0; i < lines.length; i++) {
            const line = lines[i];
            if (isTableLine(line)) {
                inTable = true;
                tableBuffer.push(line);
            } else {
                if (inTable) flushTableBuffer();
                outputLines.push(line);
            }
        }
        if (inTable) flushTableBuffer();

        html = outputLines.join('\n');

        // 5. TOKENIZZAZIONE DEL CODICE INLINE (`...`)
        // Protegge variabili e parametri tecnici (es. maintenance_work_mem) prima del parser del corsivo
        const inlineCodes = [];
        html = html.replace(/`([^`\n]+)`/g, (match, codeText) => {
            const safeCode = codeText.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
            inlineCodes.push(`<code>${safeCode}</code>`);
            return `<vd-inline-code id="${inlineCodes.length - 1}"></vd-inline-code>`;
        });

        // 6. PARSING DELLE INTESTAZIONI CON ISOLAMENTO A BLOCCO RIGIDO (\n\n)
        html = html.replace(/^###### (.*?)$/gm, '\n\n<h6>$1</h6>\n\n');
        html = html.replace(/^##### (.*?)$/gm, '\n\n<h5>$1</h5>\n\n');
        html = html.replace(/^#### (.*?)$/gm, '\n\n<h4>$1</h4>\n\n');
        html = html.replace(/^### (.*?)$/gm, '\n\n<h3>$1</h3>\n\n');
        html = html.replace(/^## (.*?)$/gm, '\n\n<h2>$1</h2>\n\n');
        html = html.replace(/^# (.*?)$/gm, '\n\n<h1>$1</h1>\n\n');

        html = html.replace(/^---$/gm, '\n\n<hr>\n\n');

        // CONVERSIONE EVIDENZIAZIONI (Obsidian ==testo== e tag <mark>) IN STILE VANILLADESK
        html = html.replace(/==(.*?)==/g, '<span class="hl-c5">$1</span>');
        html = html.replace(/<mark(?![^>]*class=["'][^"']*(?:search-highlight|active-highlight)[^"']*["'])[^>]*>(.*?)<\/mark>/gi, '<span class="hl-c5">$1</span>');

        // Protegge URL di immagini/link Markdown e attributi dei tag HTML già presenti
        // per impedire che percorsi con underscore (es. assets/img_123_abc.png) o attributi vengano alterati da _(...)_
        const protectedUrls = [];
        html = html.replace(/(!?\[[^\]\n]*\]\()([^)\n]+)(\))/g, (m, pre, url, post) => {
            protectedUrls.push(url);
            return `${pre}\uE000VDURL:${protectedUrls.length - 1}\uE001${post}`;
        });

        const protectedHtmlTags = [];
        html = html.replace(/<[^>]+>/g, (tag) => {
            protectedHtmlTags.push(tag);
            return `\uE000VDTAG:${protectedHtmlTags.length - 1}\uE001`;
        });

        html = html.replace(/\*\*(.*?)\*\*/g, '<b>$1</b>');
        html = html.replace(/\*(.*?)\*/g, '<i>$1</i>');
        html = html.replace(/(?<![a-zA-Z0-9])__([^_\n]+?)__(?![a-zA-Z0-9])/g, '<b>$1</b>');
        html = html.replace(/(?<![a-zA-Z0-9])_([^_\n]+?)_(?![a-zA-Z0-9])/g, '<i>$1</i>');
        html = html.replace(/~~(.*?)~~/g, '<s>$1</s>');

        html = html.replace(/\uE000VDTAG:(\d+)\uE001/g, (m, idx) => protectedHtmlTags[parseInt(idx, 10)] ?? m);
        html = html.replace(/\uE000VDURL:(\d+)\uE001/g, (m, idx) => protectedUrls[parseInt(idx, 10)] ?? m);

        html = html.replace(/!\[(.*?)\]\((.*?)\)/g, '<img src="$2" alt="$1">');
        html = html.replace(/\[(.*?)\]\((.*?)\)/g, '<a href="$2" target="_blank">$1</a>');

        // 7. PARSER DI LISTE GERARCHICO AD ALBERO (Supporto annidamento reale sotto il LI genitore)
        const rawLines = html.split('\n');
        const processedLines = [];

        const calculateIndentDepth = (rawIndent) => {
            if (!rawIndent) return 0;
            let depth = 0;
            for (let i = 0; i < rawIndent.length; i++) {
                if (rawIndent[i] === '\t') {
                    depth++;
                } else if (rawIndent[i] === ' ') {
                    let spaces = 1;
                    while (i + 1 < rawIndent.length && rawIndent[i + 1] === ' ') {
                        spaces++;
                        i++;
                    }
                    depth += Math.max(1, Math.floor(spaces / 2));
                }
            }
            return depth;
        };

        // Renderizza ricorsivamente un gruppo di nodi lista fratelli nidificando i figli dentro il rispettivo <li>
        const renderListChildren = (children, isNested = false) => {
            if (!children || children.length === 0) return '';
            let out = '';

            let i = 0;
            while (i < children.length) {
                const currentType = children[i].type;
                const startNum = children[i].startNum;
                const siblingGroup = [];

                while (i < children.length && children[i].type === currentType) {
                    siblingGroup.push(children[i]);
                    i++;
                }

                const listStyleAttr = isNested ? ' style="width: 100%;"' : '';

                if (currentType === 'checklist') {
                    out += `<ul class="adv-checklist"${listStyleAttr}>`;
                    siblingGroup.forEach(node => {
                        const checkedAttr = node.checked ? ' checked' : '';
                        const hasChildren = node.children && node.children.length > 0;
                        const liStyleAttr = hasChildren ? ' style="flex-wrap: wrap;"' : '';
                        out += `<li class="adv-checklist-item"${liStyleAttr}><input type="checkbox" class="adv-checklist-cb"${checkedAttr}><span class="checklist-text" contenteditable="true">${node.content}</span>`;
                        if (hasChildren) {
                            out += renderListChildren(node.children, true);
                        }
                        out += '</li>';
                    });
                    out += '</ul>';
                } else if (currentType === 'ol') {
                    const startAttr = startNum !== 1 ? ` start="${startNum}"` : '';
                    out += `<ol${startAttr}${listStyleAttr}>`;
                    siblingGroup.forEach(node => {
                        out += `<li>${node.content}`;
                        if (node.children && node.children.length > 0) {
                            out += renderListChildren(node.children, true);
                        }
                        out += '</li>';
                    });
                    out += '</ol>';
                } else {
                    out += `<ul${listStyleAttr}>`;
                    siblingGroup.forEach(node => {
                        out += `<li>${node.content}`;
                        if (node.children && node.children.length > 0) {
                            out += renderListChildren(node.children, true);
                        }
                        out += '</li>';
                    });
                    out += '</ul>';
                }
            }

            return out;
        };

        let currentListBuffer = [];

        const flushCurrentListBuffer = () => {
            if (currentListBuffer.length === 0) return;

            // Costruzione dell'albero gerarchico dei nodi di lista
            const virtualRoot = { depth: -1, children: [] };
            const nodeStack = [virtualRoot];

            currentListBuffer.forEach(item => {
                while (nodeStack.length > 1 && nodeStack[nodeStack.length - 1].depth >= item.depth) {
                    nodeStack.pop();
                }

                const parentNode = nodeStack[nodeStack.length - 1];
                const newNode = {
                    depth: item.depth,
                    type: item.type,
                    checked: item.checked,
                    startNum: item.startNum,
                    content: item.content,
                    children: []
                };

                parentNode.children.push(newNode);
                nodeStack.push(newNode);
            });

            // Generazione dell'HTML completo con corretta annidazione nei <li> padri
            const renderedHtml = renderListChildren(virtualRoot.children, false);
            processedLines.push('\n\n' + renderedHtml + '\n\n');
            currentListBuffer = [];
        };

        for (let i = 0; i < rawLines.length; i++) {
            const line = rawLines[i];
            const trimmed = line.trim();

            if (!trimmed) {
                flushCurrentListBuffer();
                processedLines.push('');
                continue;
            }

            // Pattern Checklist: es. "- [x] Testo" o "\t- [ ] Testo"
            const checklistMatch = line.match(/^(\s*)[-*]\s+\[([ xX])\]\s*(.*)$/);
            // Pattern Elenco Puntato: es. "- Testo" o "* Testo"
            const bulletMatch = !checklistMatch ? line.match(/^(\s*)[-*]\s+(.*)$/) : null;
            // Pattern Elenco Ordinato: es. "1. Testo" o "1) Testo"
            const orderedMatch = !checklistMatch && !bulletMatch ? line.match(/^(\s*)(\d+)[\.\)]\s+(.*)$/) : null;

            if (checklistMatch || bulletMatch || orderedMatch) {
                let rawIndent = '';
                let itemType = '';
                let itemContent = '';
                let isChecked = false;
                let startNum = 1;

                if (checklistMatch) {
                    rawIndent = checklistMatch[1];
                    itemType = 'checklist';
                    isChecked = checklistMatch[2].toLowerCase() === 'x';
                    itemContent = checklistMatch[3];
                } else if (bulletMatch) {
                    rawIndent = bulletMatch[1];
                    itemType = 'ul';
                    itemContent = bulletMatch[2];
                } else if (orderedMatch) {
                    rawIndent = orderedMatch[1];
                    itemType = 'ol';
                    startNum = parseInt(orderedMatch[2], 10) || 1;
                    itemContent = orderedMatch[3];
                }

                const lineDepth = calculateIndentDepth(rawIndent);
                currentListBuffer.push({
                    depth: lineDepth,
                    type: itemType,
                    checked: isChecked,
                    startNum: startNum,
                    content: itemContent
                });
            } else {
                flushCurrentListBuffer();
                processedLines.push(line);
            }
        }
        flushCurrentListBuffer();

        html = processedLines.join('\n');

        // 8. ISOLAMENTO DEI BLOCCHI E PACKAGING IN <P>
        const blocks = html.split(/\n{2,}/);
        html = blocks.map(block => {
            const t = block.trim();
            if (!t) return '';

            // Se è già un blocco strutturale HTML o un token, NON avvolgere in <p> e NON sostituire \n con <br>
            if (/^<(ul|ol|h[1-6]|blockquote|hr|vd-code-token|vd-table-token|vd-quote-token)/i.test(t)) {
                return t.replace(/>\s*\n\s*</g, '><');
            }

            return `<p>${t.replace(/\n/g, '<br>')}</p>`;
        }).join('');

        // 9. RE-INIEZIONE DETERMINISTICA DEI TOKEN
        // Garantisce che nessun token venga sostituito da stringa vuota se appartiene a uno scope genitore
        html = html.replace(/<vd-quote-token id="(\d+)"><\/vd-quote-token>/gi, (match, idx) => {
            const i = parseInt(idx, 10);
            return quoteBlocks[i] !== undefined ? quoteBlocks[i] : match;
        });

        html = html.replace(/<vd-code-token id="(\d+)"><\/vd-code-token>/gi, (match, idx) => {
            const i = parseInt(idx, 10);
            return codeBlocks[i] !== undefined ? codeBlocks[i] : match;
        });

        html = html.replace(/<vd-table-token id="(\d+)"><\/vd-table-token>/gi, (match, idx) => {
            const i = parseInt(idx, 10);
            return tableBlocks[i] !== undefined ? tableBlocks[i] : match;
        });

        html = html.replace(/<vd-inline-code id="(\d+)"><\/vd-inline-code>/gi, (match, idx) => {
            const i = parseInt(idx, 10);
            return inlineCodes[i] !== undefined ? inlineCodes[i] : match;
        });

        if (!_isNested) {
            html = ExportManager.sanitizeImportedHTML(html);
        }

        return html;
    }
});