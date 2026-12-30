/**
 * js/export-markdown.js
 * Sottomodulo di ExportManager dedicato all'Esportazione Markdown e Vault Obsidian.
 * - Genera il Frontmatter YAML per Obsidian (buildNoteFrontmatter) estraendo le proprietà da SYS_PROPERTIES_DB,
 *   evitando la duplicazione di chiavi canoniche (title, created, updated, favorite, tags).
 * - Converte il DOM vivo in Markdown fedele (htmlToMarkdown) con supporto nativo alla sintassi Obsidian:
 *   * Wikilinks bidirezionali ([[Nota]], [[Nota|Alias]], [[Nota#Capitolo|Alias]]).
 *   * Commenti inline Obsidian (%% testo %%).
 *   * Preservazione integrale multi-riga per blockquote, callout e citazioni live (> line).
 *   * Esportazione fedele dell'allineamento colonne nelle tabelle (:---, :---:, ---:).
 *   * Conservazione alt reale e descrizione (data-tooltip) delle immagini, esportazione tracce audio (data-audio-ref)
 *     e soppressione di sorgenti blob: effimere.
 *   * Decodifica singola e tokenizzazione protetta per liste, tabelle e blockquote per evitare double-escaping (&gt;, &lt;, &amp;) e preservare <tag> letterali nel testo.
 * - Esporta la singola nota o il documento cumulativo (generateMarkdownDocument) preservando nomi file e ancore TOC Unicode (deduplicate).
 * - Esporta l'intero Workspace come Vault fisico nativo su disco tramite File System Access API (exportObsidianVault),
 *   gestendo collisioni su file/cartelle omonimi con suffisso univoco e copiando solo gli asset referenziati dalle note attive.
 * CLEAN I18N CALLS: Chiamate dirette a I18n.t() senza controlli ternari o stringhe di fallback duplicate.
 */

Object.assign(ExportManager, {

    _sanitizeExportName: (name, fallback = '') => {
        const cleaned = (name || '')
            .replace(/[\\/:*?"<>|\x00-\x1F]/g, '_')
            .replace(/[. ]+$/g, '')
            .trim();
        return cleaned || fallback || I18n.t('editor.untitled');
    },

    // Helper per rilevare l'allineamento CSS di una singola cella
    _getCellAlignment: (cell) => {
        if (!cell) return 'left';
        const style = (cell.getAttribute('style') || '').toLowerCase();
        if (style.includes('text-align: center') || style.includes('text-align:center') || cell.classList.contains('text-center')) {
            return 'center';
        }
        if (style.includes('text-align: right') || style.includes('text-align:right') || cell.classList.contains('text-right')) {
            return 'right';
        }
        if (style.includes('text-align: left') || style.includes('text-align:left') || cell.classList.contains('text-left')) {
            return 'left';
        }
        if (cell.style && cell.style.textAlign) {
            const ta = cell.style.textAlign.toLowerCase();
            if (ta === 'center' || ta === 'right' || ta === 'left') return ta;
        }
        return 'left';
    },

    // Ispeziona la tabella HTML per estrarre l'allineamento di ciascuna colonna
    _getTableColumnAlignments: (table) => {
        if (!table || !table.rows || table.rows.length === 0) return [];
        const numCols = table.rows[0].cells.length;
        const alignments = [];
        for (let c = 0; c < numCols; c++) {
            let foundAlign = 'left';
            for (let r = 0; r < Math.min(table.rows.length, 3); r++) {
                const cell = table.rows[r]?.cells[c];
                if (cell) {
                    const align = ExportManager._getCellAlignment(cell);
                    if (align !== 'left') {
                        foundAlign = align;
                        break;
                    }
                }
            }
            alignments.push(foundAlign);
        }
        return alignments;
    },

    // Converte una tabella HTML in sintassi Markdown preservando l'allineamento delle colonne
    _tableToMarkdown: (table) => {
        if (!table || !table.rows || table.rows.length === 0) return '';
        let mdTable = '\n';
        const alignments = ExportManager._getTableColumnAlignments(table);

        Array.from(table.rows).forEach((row, i) => {
            let rowData = Array.from(row.cells).map(cell => (cell.innerText || cell.textContent || '').replace(/\|/g, '\\|').replace(/\n/g, ' ').trim());
            mdTable += `| ${rowData.join(' | ')} |\n`;
            if (i === 0) {
                const delimiterRow = alignments.map(a => {
                    if (a === 'center') return ':---:';
                    if (a === 'right') return '---:';
                    return ':---';
                });
                mdTable += `| ${delimiterRow.join(' | ')} |\n`;
            }
        });
        return mdTable + '\n';
    },

    // Genera il blocco standard YAML Frontmatter completo per una nota estraendo i dati da SYS_PROPERTIES_DB
    // Il parametro includeTitle controlla se inserire o meno la chiave title (falso quando il nome file coincide con il titolo)
    buildNoteFrontmatter: (noteId, includeTitle = true) => {
        const note = typeof Store !== 'undefined' ? Store.getNote(noteId) : (AppState.notes ? AppState.notes.find(n => n.id === noteId) : null);
        if (!note) return "";

        const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
        const sysRow = (propsDb && Array.isArray(propsDb.rows)) ? propsDb.rows.find(r => r.cells && r.cells['sys_c_note'] === noteId) : null;

        const lines = ["---"];
        const emittedKeys = new Set(['tags', 'tag']);

        // 1. Proprietà canoniche di base della nota
        const escapeYamlString = (str) => String(str).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
        
        if (includeTitle && note.title) {
            lines.push(`title: "${escapeYamlString(note.title)}"`);
            emittedKeys.add('title');
        }
        if (note.createdAt) {
            lines.push(`created: "${note.createdAt}"`);
            emittedKeys.add('created');
        }
        if (note.updatedAt) {
            lines.push(`updated: "${note.updatedAt}"`);
            emittedKeys.add('updated');
        }
        if (note.isMarked) {
            lines.push(`favorite: true`);
            emittedKeys.add('favorite');
        }

        // 2. Tag (sys_c_tags)
        const tags = ExportManager.getNoteTags(noteId);
        if (tags.length > 0) {
            lines.push("tags:");
            tags.forEach(t => {
                const clean = String(t).replace(/^[-#\s]+/, '').replace(/["']/g, '').trim();
                if (clean) lines.push(`  - ${clean}`);
            });
        }

        // 3. Tutte le altre proprietà e colonne censite in SYS_PROPERTIES_DB
        if (propsDb && Array.isArray(propsDb.columns) && sysRow && sysRow.cells) {
            propsDb.columns.forEach(col => {
                if (col.id === 'sys_c_note' || col.id === 'sys_c_tags') return;

                const val = sysRow.cells[col.id];
                if (val === undefined || val === null || val === '') return;
                if (Array.isArray(val) && val.length === 0) return;

                const colKey = col.name.replace(/[:\n\r]/g, '_').trim();
                if (!colKey) return;
                const lowerKey = colKey.toLowerCase();
                if (emittedKeys.has(lowerKey)) return;
                emittedKeys.add(lowerKey);

                if (col.type === 'note_link') {
                    let targetTitle = '';
                    if (typeof val === 'object' && val !== null) {
                        targetTitle = val.title || '';
                        if (!targetTitle && val.noteId && typeof Store !== 'undefined') {
                            const tn = Store.getNote(val.noteId);
                            if (tn) targetTitle = tn.title;
                        }
                    } else {
                        targetTitle = String(val);
                    }

                    if (targetTitle) {
                        lines.push(`${colKey}: "[[${targetTitle.replace(/"/g, '')}]]"`);
                    }
                } else if (col.type === 'checkbox') {
                    lines.push(`${colKey}: ${val === true || String(val).toLowerCase() === 'true'}`);
                } else if (col.type === 'number') {
                    const num = Number(val);
                    lines.push(`${colKey}: ${isNaN(num) ? 0 : num}`);
                } else if (col.type === 'date' || col.type === 'datetime') {
                    if (typeof val === 'object' && val !== null) {
                        const s = val.start || '';
                        const e = val.end || '';
                        if (s && e) lines.push(`${colKey}: "${s} ➔ ${e}"`);
                        else if (s) lines.push(`${colKey}: "${s}"`);
                    } else {
                        lines.push(`${colKey}: "${val}"`);
                    }
                } else if (Array.isArray(val)) {
                    lines.push(`${colKey}:`);
                    val.forEach(item => {
                        lines.push(`  - "${escapeYamlString(item)}"`);
                    });
                } else {
                    const strVal = String(val).trim();
                    if (/^[0-9]+(\.[0-9]+)?$/.test(strVal) || strVal === 'true' || strVal === 'false') {
                        lines.push(`${colKey}: ${strVal}`);
                    } else {
                        lines.push(`${colKey}: "${escapeYamlString(strVal)}"`);
                    }
                }
            });
        }

        // Se non ci sono proprietà oltre a "---", non emette frontmatter vuoto
        if (lines.length <= 1) {
            return "";
        }

        lines.push("---\n\n");
        return lines.join("\n");
    },

    generateMarkdownDocument: (title, flatList, includeImages) => {
        let md = "";

        // Se esportiamo una singola nota, generiamo il Frontmatter YAML privo di titolo
        // e omettiamo il titolo nel corpo del documento (il nome file coinciderà con il titolo)
        if (flatList.length === 1) {
            const singleNote = flatList[0].note;
            md += ExportManager.buildNoteFrontmatter(singleNote.id, false);
            md += ExportManager.htmlToMarkdown(singleNote.content || '', includeImages, true) + `\n`;
        } else {
            md += `# ${title}\n\n*${I18n.t('export_doc.generated_on', { date: new Date().toLocaleString('it-IT') })}*\n\n---\n\n`;

            if (flatList.length > 1) {
                const usedAnchors = new Map();
                md += `## ${I18n.t('export_doc.toc_title')}\n`;
                flatList.forEach((item) => {
                    const indent = "  ".repeat(item.level);
                    const rawAnchor = (item.note.title || '')
                        .toLowerCase()
                        .replace(/[^\p{L}\p{N}]+/gu, '-')
                        .replace(/(^-|-$)/g, '') || 'sezione';
                    const seenCount = usedAnchors.get(rawAnchor) || 0;
                    usedAnchors.set(rawAnchor, seenCount + 1);
                    const anchor = seenCount === 0 ? rawAnchor : `${rawAnchor}-${seenCount + 1}`;
                    md += `${indent}- [${item.note.title}](#${anchor})\n`;
                });
                md += `\n---\n\n`;
            }

            flatList.forEach((item) => {
                const headingLevel = Math.min(item.level + 1, 6);
                const tags = ExportManager.getNoteTags(item.note.id);
                let tagBlock = "";
                if (tags.length > 0) {
                    tagBlock = `${tags.map(t => `#${t.replace(/\s+/g, '_')}`).join(' ')}\n\n`;
                }

                md += `${'#'.repeat(headingLevel)} ${item.note.title}\n\n`;
                if (tagBlock) md += tagBlock;
                md += ExportManager.htmlToMarkdown(item.note.content || '', includeImages, true) + `\n\n---\n\n`;
            });
        }

        // Normalizzazione globale caratteri non-breaking space prima del salvataggio
        md = md.replace(/\u00A0/g, ' ').replace(/\u200B/g, '');

        const safeFileName = ExportManager._sanitizeExportName(title, 'Export');
        const blob = new Blob(["\uFEFF" + md], { type: 'text/markdown;charset=utf-8;' });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.style.display = "none";
        link.setAttribute("href", url);
        link.setAttribute("download", `${safeFileName}.md`);
        document.body.appendChild(link);
        
        link.click();
        
        setTimeout(() => {
            document.body.removeChild(link);
            window.URL.revokeObjectURL(url);
        }, 300);
    },

    // =========================================================================
    // MOTORE DI ESPORTAZIONE VAULT OBSIDIAN FISICO
    // Ricrea l'albero delle directory con nomi univoci, file .md con Frontmatter e soli asset referenziati
    // =========================================================================
    exportObsidianVault: async () => {
        try {
            if (!window.showDirectoryPicker) {
                alert(I18n.t('export_doc.alert_fsaa_vault_unsupported'));
                return;
            }

            const targetDirHandle = await window.showDirectoryPicker({ mode: 'readwrite' });
            if (!targetDirHandle) return;

            const sanitizeFolderName = (name) => ExportManager._sanitizeExportName(name);

            const aliveNotes = AppState.notes.filter(n => !n.deletedAt);
            if (aliveNotes.length === 0) {
                alert(I18n.t('export_doc.alert_no_notes_to_export'));
                return;
            }

            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('export_doc.toast_vault_export_init'), "info");
            }

            // Gestione nomi univoci per cartelle e file nella stessa directory (evita sovrascritture silenziose)
            const usedNamesPerParent = new Map();
            const renamedCollisions = [];
            const getUniqueEntryName = (parentKey, rawName, ext = '') => {
                if (!usedNamesPerParent.has(parentKey)) usedNamesPerParent.set(parentKey, new Set());
                const usedSet = usedNamesPerParent.get(parentKey);
                const base = sanitizeFolderName(rawName);
                let candidate = `${base}${ext}`;
                let counter = 2;
                while (usedSet.has(candidate.toLowerCase())) {
                    candidate = `${base} (${counter})${ext}`;
                    counter++;
                }
                usedSet.add(candidate.toLowerCase());
                if (candidate !== `${base}${ext}`) {
                    renamedCollisions.push(`${base}${ext} -> ${candidate}`);
                }
                return candidate;
            };

            // 1. Mappa Note ID -> Directory Handle
            const dirHandleMap = new Map();
            dirHandleMap.set('root', targetDirHandle);

            // Costruisci le cartelle per le note che hanno figli
            const notesWithChildren = new Set();
            aliveNotes.forEach(n => {
                if (n.parentId) notesWithChildren.add(n.parentId);
            });

            // Calcola il percorso delle cartelle procedendo per profondità
            const createFolderHierarchy = async (parentId, currentHandle) => {
                const parentKey = parentId || 'root';
                const children = aliveNotes.filter(n => n.parentId === parentId);
                for (const child of children) {
                    if (notesWithChildren.has(child.id)) {
                        const folderName = getUniqueEntryName(parentKey, child.title, '');
                        const subDirHandle = await currentHandle.getDirectoryHandle(folderName, { create: true });
                        dirHandleMap.set(child.id, subDirHandle);
                        await createFolderHierarchy(child.id, subDirHandle);
                    }
                }
            };

            await createFolderHierarchy(null, targetDirHandle);

            // Helper per determinare se una nota contenitore è priva di contenuti propri
            const isNoteContentEmpty = (content) => {
                if (!content || typeof content !== 'string') return true;
                const temp = document.createElement('div');
                temp.innerHTML = content;
                if (temp.querySelector('img, audio, iframe, table, .adv-widget-shell, input, svg, pre, hr')) {
                    return false;
                }
                const text = temp.textContent.replace(/[\u200B\uFEFF\u00A0\s\n\r]/g, '');
                return text === '';
            };

            // 2. Scrittura dei file Markdown (.md) e raccolta asset effettivamente referenziati dalle note attive
            let exportedNotesCount = 0;
            const referencedAssetNames = new Set();
            const referencedDbIds = new Set();

            const extractAssetAndDbRefs = (htmlStr) => {
                if (!htmlStr || typeof htmlStr !== 'string') return;
                const refRegex = /data-(?:image|audio)-ref=["']([^"']+)["']/g;
                let m;
                while ((m = refRegex.exec(htmlStr)) !== null) referencedAssetNames.add(m[1]);
                const dbRegex = /id=["'](adv_(?:tbl|journal|cols|pivot|link|code|btnbar|audio|vid)_[^"']+)["']/g;
                while ((m = dbRegex.exec(htmlStr)) !== null) referencedDbIds.add(m[1].split('_cited_')[0]);
            };

            for (const note of aliveNotes) {
                // Se la nota è utilizzata unicamente come cartella (ha sotto-note) e non ha contenuti testuali o widget,
                // non creiamo un file .md ridondante: la cartella fisica nel filesystem è già stata creata.
                if (notesWithChildren.has(note.id) && isNoteContentEmpty(note.content)) {
                    continue;
                }

                extractAssetAndDbRefs(note.content);

                const parentKey = note.parentId && dirHandleMap.has(note.parentId) ? note.parentId : 'root';
                const parentHandle = dirHandleMap.get(parentKey) || targetDirHandle;
                const fileName = getUniqueEntryName(parentKey, note.title, '.md');

                // Genera Frontmatter YAML completo con proprietà di SYS_PROPERTIES_DB senza duplicare title nel corpo
                let mdContent = ExportManager.buildNoteFrontmatter(note.id, false);
                // forObsidian = true abilita wikilink [[...]], commenti %%...%% e callout multi-riga
                mdContent += ExportManager.htmlToMarkdown(note.content || '', true, true);

                // Normalizzazione globale caratteri non-breaking space prima della scrittura del file
                mdContent = mdContent.replace(/\u00A0/g, ' ').replace(/\u200B/g, '');

                const fileHandle = await parentHandle.getFileHandle(fileName, { create: true });
                const writable = await fileHandle.createWritable();
                await writable.write("\uFEFF" + mdContent);
                await writable.close();

                exportedNotesCount++;
            }

            // Include anche eventuali asset contenuti dentro celle Database, Diari o Colonne referenziati dalle note attive
            if (AppState.databases) {
                let added = true;
                while (added) {
                    added = false;
                    Array.from(referencedDbIds).forEach(dbId => {
                        const st = AppState.databases[dbId];
                        if (!st) return;
                        if (st.sourceTableId && !referencedDbIds.has(st.sourceTableId)) {
                            referencedDbIds.add(st.sourceTableId);
                            added = true;
                        }
                    });
                }
                referencedDbIds.forEach(dbId => {
                    const st = AppState.databases[dbId];
                    if (!st) return;
                    if (Array.isArray(st.rows)) {
                        st.rows.forEach(r => {
                            if (r && r.cells) {
                                Object.values(r.cells).forEach(v => {
                                    if (typeof v === 'string') extractAssetAndDbRefs(v);
                                });
                            }
                        });
                    }
                    if (Array.isArray(st.entries)) {
                        st.entries.forEach(e => { if (e && typeof e.content === 'string') extractAssetAndDbRefs(e.content); });
                    }
                    if (Array.isArray(st.contents)) {
                        st.contents.forEach(c => { if (typeof c === 'string') extractAssetAndDbRefs(c); });
                    }
                });
            }

            // 3. Copia fisica dei soli Asset referenziati nella cartella assets/ del Vault (Supporto FSAA e IndexedDB)
            let copiedAssetsCount = 0;
            
            if (referencedAssetNames.size > 0) {
                // Caso A: Cartella fisica di origine (FSAA)
                if (AppState.assetsHandle) {
                    try {
                        const vaultAssetsDir = await targetDirHandle.getDirectoryHandle('assets', { create: true });
                        for await (const entry of AppState.assetsHandle.values()) {
                            if (entry.kind === 'file' && referencedAssetNames.has(entry.name)) {
                                const file = await entry.getFile();
                                const targetFileHandle = await vaultAssetsDir.getFileHandle(entry.name, { create: true });
                                const writable = await targetFileHandle.createWritable();
                                await writable.write(file);
                                await writable.close();
                                copiedAssetsCount++;
                            }
                        }
                    } catch (assetErr) {
                        console.warn("[OBSIDIAN EXPORT] Copia asset non riuscita o cartella vuota:", assetErr);
                    }
                } 
                // Caso B: Origine da Memoria del Browser (IndexedDB store: idb_assets)
                else if (AppState.storageMode === 'idb' && AppState.workspaceId && typeof Store.initDB === 'function') {
                    try {
                        const vaultAssetsDir = await targetDirHandle.getDirectoryHandle('assets', { create: true });
                        const db = await Store.initDB();
                        const tx = db.transaction('idb_assets', 'readonly');
                        const store = tx.objectStore('idb_assets');
                        const index = store.index('by_workspace');
                        const req = index.getAll(AppState.workspaceId);

                        const assetRecords = await new Promise((res) => {
                            req.onsuccess = () => res(req.result || []);
                            req.onerror = () => res([]);
                        });

                        for (const asset of assetRecords) {
                            if (asset.name && asset.blob && referencedAssetNames.has(asset.name)) {
                                const targetFileHandle = await vaultAssetsDir.getFileHandle(asset.name, { create: true });
                                const writable = await targetFileHandle.createWritable();
                                await writable.write(asset.blob);
                                await writable.close();
                                copiedAssetsCount++;
                            }
                        }
                    } catch (assetErr) {
                        console.warn("[OBSIDIAN EXPORT] Errore copia asset da IDB:", assetErr);
                    }
                }
            }

            const successMsg = I18n.t('export_doc.vault_export_success', {
                notes: exportedNotesCount,
                assets: copiedAssetsCount,
                folder: targetDirHandle.name
            });

            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(successMsg, "success");
            } else {
                alert(successMsg);
            }

            if (renamedCollisions.length > 0) {
                console.warn('[OBSIDIAN EXPORT] Nomi duplicati rinominati per evitare sovrascritture:', renamedCollisions);
                alert(`Alcuni file o cartelle omonimi sono stati rinominati per evitare sovrascritture (${renamedCollisions.length}):\n\n${renamedCollisions.slice(0, 15).join('\n')}${renamedCollisions.length > 15 ? '\n...' : ''}`);
            }

        } catch (err) {
            if (err.name !== 'AbortError') {
                console.error("Errore esportazione Vault Obsidian:", err);
                alert(I18n.t('export_doc.alert_vault_export_error', { error: err.message }));
            }
        }
    },

    htmlToMarkdown: (html, includeImages = true, forObsidian = true) => {
        if (!html) return "";
        const temp = document.createElement('div');
        temp.innerHTML = html;

        const entityDecoder = document.createElement('textarea');
        const decodeEntities = (str) => {
            if (!str) return '';
            entityDecoder.innerHTML = str;
            return entityDecoder.value;
        };

        const imageNodeToMarkdown = (img) => {
            if (!includeImages) return '';
            const defaultLabel = I18n.t('editor_core.image_label');
            const rawAlt = (img.getAttribute('alt') || '').trim();
            const alt = (rawAlt || defaultLabel).replace(/[\[\]]/g, '');
            const ref = img.getAttribute('data-image-ref');
            const rawSrc = (img.getAttribute('src') || '').trim();
            const rawTooltip = img.getAttribute('data-tooltip') || '';
            const desc = rawTooltip
                ? decodeEntities(rawTooltip.replace(/<br\s*\/?>/gi, ' ')).replace(/\s+/g, ' ').trim()
                : '';

            let imgMd = '';
            if (ref) {
                imgMd = `![${alt}](assets/${ref})`;
            } else if (!rawSrc || /^blob:/i.test(rawSrc)) {
                imgMd = `*[${alt}]*`;
            } else {
                imgMd = `![${alt}](${rawSrc})`;
            }
            if (desc) {
                imgMd += `\n*${desc}*`;
            }
            return imgMd;
        };

        const audioNodeToMarkdown = (audioEl, containerEl = null) => {
            const titleEl = containerEl ? containerEl.querySelector('.adv-table-title') : null;
            const rawTitle = (titleEl ? titleEl.textContent : '') || I18n.t('audio.default_track_name');
            const title = rawTitle.trim().replace(/[\[\]]/g, '');
            const ref = audioEl ? audioEl.getAttribute('data-audio-ref') : null;
            const rawSrc = audioEl ? (audioEl.getAttribute('src') || '').trim() : '';

            if (ref) return `![${title}](assets/${ref})`;
            if (rawSrc && !/^blob:/i.test(rawSrc)) return `[${title}](${rawSrc})`;
            return `*[Audio: ${title}]*`;
        };

        ExportManager._hydrateCitationsForExport(temp);

        temp.querySelectorAll('.adv-bookmark-marker').forEach(marker => marker.remove());

        temp.querySelectorAll('.adv-copy-snippet').forEach(snippet => {
            const textNode = snippet.querySelector('.snippet-text');
            const text = textNode ? textNode.innerText : '';
            snippet.replaceWith(document.createTextNode(`\`${text}\``));
        });

        // Conversione semantica delle pillole hashtag in markdown hashtag naturale (#tag)
        temp.querySelectorAll('.tag-hash').forEach(span => {
            const raw = span.textContent.trim();
            span.replaceWith(document.createTextNode(raw));
        });

        // 1. CONVERSIONE LINK INTERNI E FILE LINK (Supporto nativo Wikilink per Obsidian)
        temp.querySelectorAll('a.internal-link').forEach(link => {
            const noteId = link.getAttribute('data-note-id');
            const targetNote = typeof Store !== 'undefined' ? Store.getNote(noteId) : null;
            const targetTitle = targetNote ? targetNote.title : link.textContent.trim();
            const anchor = link.getAttribute('data-anchor');
            const label = link.textContent.trim();

            let wiki = '';
            if (anchor) {
                if (label && label !== targetTitle && label !== `${targetTitle} > ${anchor}` && label !== anchor) {
                    wiki = `[[${targetTitle}#${anchor}|${label}]]`;
                } else {
                    wiki = `[[${targetTitle}#${anchor}]]`;
                }
            } else {
                if (label && label !== targetTitle) {
                    wiki = `[[${targetTitle}|${label}]]`;
                } else {
                    wiki = `[[${targetTitle}]]`;
                }
            }
            link.replaceWith(document.createTextNode(wiki));
        });

        temp.querySelectorAll('a.file-link').forEach(link => {
            const path = link.getAttribute('data-file-path') || '';
            const label = link.textContent.replace(/^📄\s*/, '').trim();
            link.replaceWith(document.createTextNode(`[${label}](${path})`));
        });

        // 2. CONVERSIONE NOTE INLINE (%% commento %% per Obsidian, ^[nota] per markdown generico)
        temp.querySelectorAll('.inline-note-wrapper').forEach(wrapper => {
            const dataSpan = wrapper.querySelector('.inline-note-data');
            let text = dataSpan ? decodeEntities(dataSpan.innerHTML.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')) : '';
            
            if (!text) {
                const marker = wrapper.querySelector('.inline-note-marker');
                text = marker ? decodeEntities((marker.getAttribute('data-tooltip') || '').replace(/<br\s*\/?>/gi, '\n')) : '';
            }
            const cleanText = text.trim();
            wrapper.replaceWith(document.createTextNode(forObsidian ? `%% ${cleanText} %%` : `^[${cleanText}]`));
        });

        temp.querySelectorAll('.inline-note-marker[data-tooltip]').forEach(marker => {
            const text = marker.getAttribute('data-tooltip') || '';
            const cleanText = decodeEntities(text.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
            marker.replaceWith(document.createTextNode(forObsidian ? `%% ${cleanText} %%` : `^[${cleanText}]`));
        });

        // TOKENIZZAZIONE PROTETTA DEI BLOCCHI DI CODICE E BLOCCHI MARKDOWN GIA' CONVERTITI
        const protectedCodeTokens = new Map();
        const protectedMdTokens = new Map();
        let codeTokenCounter = 0;
        let mdTokenCounter = 0;

        if (typeof WidgetManager !== 'undefined') {
            const widgets = Array.from(temp.querySelectorAll(WidgetManager.blockSelector)).reverse();
            
            widgets.forEach(wrapper => {
                let type = wrapper.getAttribute('data-widget-type');
                
                if (!type) {
                    if (wrapper.classList.contains('adv-journal-wrapper')) type = 'journal';
                    else if (wrapper.classList.contains('code-wrapper')) type = 'code';
                    else if (wrapper.classList.contains('adv-action-button-wrapper')) type = 'buttonbar';
                    else if (wrapper.classList.contains('block-citation')) type = 'citation';
                    else if (wrapper.classList.contains('widget-type-audio')) type = 'audio';
                    else type = 'database';
                }
                
                const trueId = wrapper.id.split('_cited_')[0];

                if (type === 'audio') {
                    const audioEl = wrapper.querySelector('audio');
                    const audioMd = audioNodeToMarkdown(audioEl, wrapper);
                    const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
                    protectedMdTokens.set(tokenKey, audioMd);
                    wrapper.replaceWith(document.createTextNode(`\n\n${tokenKey}\n\n`));
                } else if (type === 'buttonbar') {
                    try {
                        const state = AppState.databases[trueId] || {};
                        if (state && state.buttons) {
                            const labels = state.buttons.map(b => `[${b.label || I18n.t('template_preview.button')}]`).join(' ');
                            wrapper.outerHTML = `\n*[${I18n.t('export_doc.button_bar_prefix')}: ${labels}]*\n\n`;
                        } else {
                            wrapper.outerHTML = `\n*[${I18n.t('export_doc.button_bar_empty')}]*\n\n`;
                        }
                    } catch(e) { wrapper.outerHTML = `\n*[${I18n.t('export_doc.button_bar_removed')}]*\n`; }
                } else if (type === 'database' || type === 'pivot') {
                    try {
                        const state = AppState.databases[trueId];
                        if (!state || !AppState.isRelationalTable(state)) throw new Error();
                        
                        const originalDbState = state.isLinkedView || state.isPivot ? AppState.databases[state.sourceTableId] : null;
                        const originalTitle = originalDbState ? originalDbState.title : state.title;

                        if (state.isPivot && state.chartConfig && state.chartConfig.visible) {
                            wrapper.outerHTML = `\n*[${I18n.t('export_doc.chart_db_reference', { title: originalTitle || I18n.t('common.empty') })}]*\n\n`;
                            return;
                        }
                        
                        let viewRows = [];
                        const renderCache = {};
                        state.rows.forEach(r => viewRows.push(AdvancedTable.buildVirtualRow(trueId, r, state, renderCache)));
                        viewRows = AdvancedTable.filterRows(viewRows, state);
                        viewRows = AdvancedTable.sortRows(viewRows, state);
                        
                        let mdTable = `\n**${state.title || I18n.t('editor.database')}**\n\n`;
                        const visibleCols = state.columns.filter(c => !c.hidden);

                        mdTable += `| ${visibleCols.map(c => c.name.replace(/\|/g, '\\|')).join(' | ')} |\n`;
                        
                        // Generazione riga delimitatore con rispetto allineamento colonne
                        const dbDelimiters = visibleCols.map(c => {
                            const a = c.align || (c.type === 'number' ? 'right' : 'left');
                            if (a === 'center') return ':---:';
                            if (a === 'right') return '---:';
                            return ':---';
                        });
                        mdTable += `| ${dbDelimiters.join(' | ')} |\n`;

                        viewRows.forEach(r => {
                            const rowData = visibleCols.map(c => {
                                let val = r.virtualCells[c.id];
                                let displayVal = AdvancedTable.getFormatDisplayValue(c, val);
                                return String(displayVal || '').replace(/\|/g, '\\|').replace(/\n/g, '<br>');
                            });
                            mdTable += `| ${rowData.join(' | ')} |\n`;
                        });
                        const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
                        protectedMdTokens.set(tokenKey, mdTable.trim());
                        wrapper.replaceWith(document.createTextNode(`\n\n${tokenKey}\n\n`));
                    } catch(e) { wrapper.outerHTML = `\n*[${I18n.t('export_doc.db_not_exportable')}]*\n`; }
                } else if (type === 'journal') {
                    try {
                        const state = AppState.databases[trueId] || {};
                        const title = state.title || I18n.t('journal.default_title');
                        let mdJournal = `\n**${title}**\n\n`;

                        const sorted = [...(state.entries || [])].sort((a,b) => a.timestamp - b.timestamp);
                        let currentDate = '';
                        sorted.forEach(entry => {
                            if (entry.dateStr !== currentDate) {
                                mdJournal += `\n**${entry.dateStr}**\n`;
                                currentDate = entry.dateStr;
                            }
                            const check = entry.endTime ? '[x]' : '[ ]';
                            let text = decodeEntities(entry.content.replace(/<[^>]*>?/gm, '')).trim(); 
                            mdJournal += `- ${check} \`${entry.timeStr}\` ${text}\n`;
                        });
                        const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
                        protectedMdTokens.set(tokenKey, mdJournal.trim());
                        wrapper.replaceWith(document.createTextNode(`\n\n${tokenKey}\n\n`));
                    } catch(e) { wrapper.outerHTML = `\n*[${I18n.t('export_doc.journal_not_exportable')}]*\n`; }
                } else if (type === 'code') {
                    try {
                        const state = AppState.databases[trueId] || {};
                        const lang = state.language || '';
                        const codeText = state.content || '';
                        const title = state.title || '';

                        let codeBlockMd = `\`\`\`${lang === 'none' ? '' : lang}\n${codeText}\n\`\`\`\n`;
                        if (title && title !== I18n.t('code_widget.default_title')) {
                            codeBlockMd = `**${title}**\n` + codeBlockMd;
                        }

                        const tokenKey = `%%VD_PROTECTED_CODE_${codeTokenCounter++}%%`;
                        protectedCodeTokens.set(tokenKey, codeBlockMd);
                        wrapper.outerHTML = `\n\n${tokenKey}\n\n`;
                    } catch(e) { wrapper.outerHTML = `\n*[${I18n.t('export_doc.code_removed')}]*\n`; }
                } else if (type === 'citation') {
                    const body = wrapper.querySelector('.citation-body');
                    const titleNode = wrapper.querySelector('.adv-table-title');
                    const citTitle = titleNode ? titleNode.innerText : I18n.t('citation.reference');
                    
                    if (body) {
                        wrapper.outerHTML = `<blockquote><b>${I18n.t('citation.reference')}: ${citTitle}</b><br>${body.innerHTML}</blockquote>`;
                    } else {
                        wrapper.outerHTML = `<blockquote><b>${I18n.t('citation.reference')}: ${citTitle}</b><br>[${I18n.t('citation.missing_ref')}]</blockquote>`;
                    }
                }
            });
        }

        // Eventuali tag <audio> nudi rimasti fuori dai wrapper widget
        Array.from(temp.querySelectorAll('audio')).filter(a => !a.closest('blockquote')).forEach(audioEl => {
            const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
            protectedMdTokens.set(tokenKey, audioNodeToMarkdown(audioEl));
            audioEl.replaceWith(document.createTextNode(`\n\n${tokenKey}\n\n`));
        });

        // Tabelle HTML semplici (fuori dai blockquote)
        Array.from(temp.querySelectorAll('table:not(.adv-table)')).filter(t => !t.closest('blockquote')).forEach(table => {
            const mdTable = ExportManager._tableToMarkdown(table).trim();
            const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
            protectedMdTokens.set(tokenKey, mdTable);
            table.replaceWith(document.createTextNode(`\n\n${tokenKey}\n\n`));
        });

        // CONVERSIONE RICORSIVA DELLE LISTE E DELLE CHECKLIST NEL DOM
        const convertListElementToMarkdown = (listEl, depth = 0) => {
            let mdOutput = '';
            const indent = '\t'.repeat(depth);
            const isOrdered = listEl.tagName === 'OL';
            let orderIndex = parseInt(listEl.getAttribute('start'), 10) || 1;

            const children = Array.from(listEl.children);
            children.forEach(li => {
                if (li.tagName !== 'LI') return;

                const isChecklist = li.classList.contains('adv-checklist-item') || !!li.querySelector('.adv-checklist-cb');
                const cb = li.querySelector('.adv-checklist-cb, input[type="checkbox"]');
                const textSpan = li.querySelector('.checklist-text');

                let prefix = '';
                if (isChecklist) {
                    const isChecked = cb && (cb.checked || cb.hasAttribute('checked'));
                    prefix = isChecked ? '- [x] ' : '- [ ] ';
                } else if (isOrdered) {
                    prefix = `${orderIndex}. `;
                    orderIndex++;
                } else {
                    prefix = '- ';
                }

                let itemClone = li.cloneNode(true);
                itemClone.querySelectorAll('ul, ol, input[type="checkbox"]').forEach(nested => nested.remove());

                let itemHtml = textSpan ? textSpan.innerHTML : itemClone.innerHTML;
                itemHtml = itemHtml.replace(/<br\s*\/?>/gi, ' ');
                itemHtml = itemHtml.replace(/<span[^>]*class=["'][^"']*hl-c\d+[^"']*["'][^>]*>(.*?)<\/span>/gi, '==$1==');
                itemHtml = itemHtml.replace(/<mark(?![^>]*class=["'][^"']*(?:search-highlight|active-highlight)[^"']*["'])[^>]*>(.*?)<\/mark>/gi, '==$1==');
                itemHtml = itemHtml.replace(/<(b|strong)[^>]*>(.*?)<\/\1>/gi, '**$2**');
                itemHtml = itemHtml.replace(/<(i|em)[^>]*>(.*?)<\/\1>/gi, '*$2*');
                itemHtml = itemHtml.replace(/<(s|strike)[^>]*>(.*?)<\/\1>/gi, '~~$2~~');
                itemHtml = itemHtml.replace(/`([^`]+)`/g, '`$1`');
                itemHtml = itemHtml.replace(/<code[^>]*>(.*?)<\/code>/gi, '`$1`');
                itemHtml = itemHtml.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, '[$2]($1)');
                itemHtml = decodeEntities(itemHtml.replace(/<[^>]+>/g, '')).trim();

                mdOutput += `${indent}${prefix}${itemHtml}\n`;

                const nestedLists = Array.from(li.children).filter(child => child.tagName === 'UL' || child.tagName === 'OL');
                nestedLists.forEach(nestedList => {
                    mdOutput += convertListElementToMarkdown(nestedList, depth + 1);
                });
            });

            return mdOutput;
        };

        // Liste radice fuori dai blockquote (salvate in token protetti per prevenire double-escaping o stripping di <...>)
        const rootLists = Array.from(temp.querySelectorAll('ul, ol')).filter(l => !l.parentElement.closest('ul, ol, blockquote'));
        rootLists.forEach(rootList => {
            const listMd = convertListElementToMarkdown(rootList, 0).trimEnd();
            const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
            protectedMdTokens.set(tokenKey, listMd);
            const placeholder = document.createElement('div');
            placeholder.className = '__vd_list_md_placeholder__';
            placeholder.textContent = '\n' + tokenKey + '\n\n';
            rootList.parentNode.replaceChild(placeholder, rootList);
        });

        // 3. CONVERSIONE MULTI-RIGA DEI BLOCKQUOTE E CALLOUT
        // Garantisce che ogni singola riga interna mantenga il prefisso '> ' e che elenchi/paragrafi/tabelle non vengano schiacciati
        const convertBlockquoteToMarkdown = (bq) => {
            const header = bq.querySelector('.citation-header');
            if (header) header.remove();

            const clone = bq.cloneNode(true);

            // Risolvi tabelle interne al blockquote
            clone.querySelectorAll('table:not(.adv-table)').forEach(table => {
                const tablePlaceholder = document.createElement('div');
                tablePlaceholder.textContent = ExportManager._tableToMarkdown(table);
                table.parentNode.replaceChild(tablePlaceholder, table);
            });

            // Risolvi liste interne al blockquote
            const innerLists = Array.from(clone.querySelectorAll('ul, ol')).filter(l => !l.parentElement.closest('ul, ol'));
            innerLists.forEach(l => {
                const listMd = convertListElementToMarkdown(l, 0);
                const placeholder = document.createElement('div');
                placeholder.textContent = '\n' + listMd.trimEnd() + '\n';
                l.parentNode.replaceChild(placeholder, l);
            });

            // Risolvi tag di codice inline
            clone.querySelectorAll('code').forEach(c => {
                c.replaceWith(document.createTextNode('`' + c.textContent + '`'));
            });

            // Risolvi formattazione inline all'interno della citazione
            clone.querySelectorAll('.hl-c5, mark').forEach(m => { m.replaceWith(document.createTextNode(`==${m.textContent}==`)); });
            clone.querySelectorAll('b, strong').forEach(b => { b.replaceWith(document.createTextNode(`**${b.textContent}**`)); });
            clone.querySelectorAll('i, em').forEach(i => { i.replaceWith(document.createTextNode(`*${i.textContent}*`)); });
            clone.querySelectorAll('s, strike, del').forEach(s => { s.replaceWith(document.createTextNode(`~~${s.textContent}~~`)); });

            // Risolvi link esterni residui nel blockquote
            clone.querySelectorAll('a').forEach(a => {
                const href = a.getAttribute('href') || '';
                const txt = a.textContent.trim();
                a.replaceWith(document.createTextNode(`[${txt}](${href})`));
            });

            // Risolvi immagini e audio nel blockquote preservando alt, descrizione e rimuovendo blob:
            clone.querySelectorAll('img').forEach(img => {
                const imgMd = imageNodeToMarkdown(img);
                img.replaceWith(document.createTextNode(imgMd));
            });
            clone.querySelectorAll('audio').forEach(audioEl => {
                audioEl.replaceWith(document.createTextNode(audioNodeToMarkdown(audioEl)));
            });

            // Risolvi paragrafi e a capo
            clone.querySelectorAll('br').forEach(br => br.replaceWith('\n'));
            clone.querySelectorAll('p, div').forEach(p => {
                p.prepend('\n');
                p.append('\n');
            });

            // Estrazione del testo pulito multi-riga
            let rawText = clone.textContent || clone.innerText || '';
            rawText = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

            let lines = rawText.split('\n').map(l => l.trimEnd());
            while (lines.length > 0 && lines[0].trim() === '') lines.shift();
            while (lines.length > 0 && lines[lines.length - 1].trim() === '') lines.pop();

            if (lines.length === 0) return '\n> \n\n';

            // Preserva o ricostruisce la sintassi del Callout Obsidian se presente in testa
            if (forObsidian) {
                const calloutBoldMatch = lines[0].match(/^\*\*\[([a-zA-Z]+)\]\s*(.*?)\*\*$/);
                const calloutBracketMatch = !calloutBoldMatch ? lines[0].match(/^\[!([a-zA-Z]+)\]\s*(.*)$/) : null;
                const calloutPlainMatch = (!calloutBoldMatch && !calloutBracketMatch) ? lines[0].match(/^\[([a-zA-Z]+)\]\s*(.*)$/) : null;

                if (calloutBoldMatch) {
                    const type = calloutBoldMatch[1].toUpperCase();
                    const title = calloutBoldMatch[2].trim();
                    lines[0] = title ? `[!${type}] ${title}` : `[!${type}]`;
                } else if (calloutBracketMatch) {
                    const type = calloutBracketMatch[1].toUpperCase();
                    const title = calloutBracketMatch[2].trim();
                    lines[0] = title ? `[!${type}] ${title}` : `[!${type}]`;
                } else if (calloutPlainMatch) {
                    const type = calloutPlainMatch[1].toUpperCase();
                    const title = calloutPlainMatch[2].trim();
                    lines[0] = title ? `[!${type}] ${title}` : `[!${type}]`;
                }

                // Rimuove eventuale riga vuota immediatamente successiva all'header per mantenere compatto il callout
                if (lines.length > 2 && lines[1].trim() === '' && lines[0].startsWith('[!')) {
                    lines.splice(1, 1);
                }
            }

            // Applica il prefisso '> ' ad ogni singola riga
            const quotedLines = lines.map(line => {
                if (line.trim() === '') return '>';
                return `> ${line}`;
            });

            return quotedLines.join('\n');
        };

        Array.from(temp.querySelectorAll('blockquote')).filter(b => !b.parentElement.closest('blockquote')).forEach(bq => {
            const mdQuote = convertBlockquoteToMarkdown(bq).trim();
            const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
            protectedMdTokens.set(tokenKey, mdQuote);
            bq.replaceWith(document.createTextNode(`\n${tokenKey}\n\n`));
        });

        // Conversione DOM immagini residue fuori dai blockquote (preserva alt reale, data-tooltip e filtra blob:)
        Array.from(temp.querySelectorAll('img')).forEach(img => {
            const imgMd = imageNodeToMarkdown(img);
            if (!imgMd) {
                img.remove();
                return;
            }
            const tokenKey = `%%VD_PROTECTED_MD_${mdTokenCounter++}%%`;
            protectedMdTokens.set(tokenKey, imgMd);
            img.replaceWith(document.createTextNode(tokenKey));
        });

        let htmlStr = temp.innerHTML;
        htmlStr = htmlStr.replace(/<br\s*\/?>/gi, '\n');
        
        // Conversione evidenziazioni
        htmlStr = htmlStr.replace(/<span[^>]*class=["'][^"']*hl-c\d+[^"']*["'][^>]*>(.*?)<\/span>/gi, '==$1==');
        htmlStr = htmlStr.replace(/<mark(?![^>]*class=["'][^"']*(?:search-highlight|active-highlight)[^"']*["'])[^>]*>(.*?)<\/mark>/gi, '==$1==');

        htmlStr = htmlStr.replace(/<(b|strong)[^>]*>(.*?)<\/\1>/gi, '**$2**');
        htmlStr = htmlStr.replace(/<(i|em)[^>]*>(.*?)<\/\1>/gi, '*$2*');
        htmlStr = htmlStr.replace(/<(s|strike)[^>]*>(.*?)<\/\1>/gi, '~~$2~~');
        htmlStr = htmlStr.replace(/<code[^>]*>(.*?)<\/code>/gi, '`$1`');
        
        // Link web esterni residui
        htmlStr = htmlStr.replace(/<a[^>]*href=["']([^"']+)["'][^>]*>(.*?)<\/a>/gi, '[$2]($1)');

        for (let i = 1; i <= 6; i++) {
            const regex = new RegExp(`<h${i}[^>]*>(.*?)<\/h${i}>`, 'gi');
            htmlStr = htmlStr.replace(regex, `\n${'#'.repeat(i)} $1\n\n`);
        }

        htmlStr = htmlStr.replace(/<\/?(p|div)[^>]*>/gi, '\n');
        htmlStr = htmlStr.replace(/\n{3,}/g, '\n\n');
        
        // Strip dei tag HTML residui
        htmlStr = htmlStr.replace(/<[^>]+>/g, '');

        // Decodifica entità HTML del testo
        let finalMarkdown = decodeEntities(htmlStr).trim();

        // Re-iniezione blocchi codice e Markdown protetti (con callback per evitare interpretazioni di '$')
        protectedMdTokens.forEach((mdText, tokenKey) => {
            finalMarkdown = finalMarkdown.replace(tokenKey, () => mdText);
        });
        protectedCodeTokens.forEach((codeBlockText, tokenKey) => {
            finalMarkdown = finalMarkdown.replace(tokenKey, () => codeBlockText.trim());
        });

        finalMarkdown = finalMarkdown.replace(/\u00A0/g, ' ').replace(/\u200B/g, '');

        return finalMarkdown.trim();
    }
});