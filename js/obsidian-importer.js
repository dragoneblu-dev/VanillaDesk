/**
 * js/obsidian-importer.js
 * Modulo di importazione nativa per Vault di Obsidian in VanillaDesk.
 * - Scansione ricorsiva cartelle e file (.md, immagini, audio).
 * - Copia fisica degli asset nella cartella assets/ del Workspace o in IndexedDB.
 * - Two-Pass Resolver per wikilinks ([[Nota]], [[Nota|Alias]], [[Nota#Capitolo]]) con disambiguazione
 *   per percorso esatto -> relativo alla cartella corrente -> basename (con segnalazione ambiguità).
 * - Estrazione completa delle proprietà Frontmatter YAML (BOM-safe, EOF-safe) con inferenza aggregata
 *   dei tipi su tutte le note del Vault prima della scrittura in SYS_PROPERTIES_DB.
 * - Risoluzione automatica dei wikilinks inseriti nelle proprietà Frontmatter nel tipo nativo 'note_link'.
 * - Estrazione completa dei tag da Frontmatter YAML e inline hashtag (#tag) con salvataggio in SYS_PROPERTIES_DB.
 * - Ottimizzazione salvataggio tag riciclando la procedura nativa senza verifiche ridondanti.
 * - Conversione marker Obsidian %%commento%% negli appunti nascosti inline di VanillaDesk.
 * - Conversione evidenziatore ==testo== e tag <mark> negli span con classe highlighter (.hl-c5).
 * - Feedback visivo dinamico e calcolato durante la scrittura fisica dei file JSON su disco o in IDB.
 * - Normalizzazione canonica preventiva dei contenuti HTML con Editor.minifyHTMLForStorage e inizializzazione expanded: true.
 * - FIX A02/A03/A04/A06/A07/A09: Risoluzione asset e note anti-collisione, aggancio diretto data-image-ref/data-audio-ref
 *   senza onerror inline né src relativo morto, elenco embed non supportati, rollback atomico su errore in RAM/DB/asset.
 * - FIX A07b: Verifica esplicita dell'esito di Store.saveToFile per attivare il rollback in caso di errori di scrittura su disco.
 * - FIX A01 NODO ASSETS VUOTO: Escluse da dirEntries le directory prive di note Markdown nel proprio sotto-albero (es. assets/).
 * CLEAN I18N CALLS: Chiamate dirette a I18n.t() senza stringhe di fallback duplicate o testi hardcoded.
 */

const ObsidianImporter = {

    openModal: () => {
        if (!AppState.workspaceHandle && AppState.storageMode !== 'idb') {
            alert(I18n.t('obsidian_importer.alert_no_workspace'));
            return;
        }

        const bodyHTML = `
            <div style="background: color-mix(in srgb, var(--accent-color) 8%, transparent); border: 1px solid color-mix(in srgb, var(--accent-color) 25%, transparent); padding: 15px; border-radius: 6px; font-size: 0.85rem; color: var(--text-primary); line-height: 1.5; margin-bottom: 20px;">
                <p style="margin-top:0;">
                    ${I18n.t('obsidian_importer.banner_desc')}
                </p>
                <ul style="padding-left: 20px; margin-bottom: 0; color: var(--text-secondary);">
                    <li>${I18n.t('obsidian_importer.feature_folders')}</li>
                    <li>${I18n.t('obsidian_importer.feature_links')}</li>
                    <li>${I18n.t('obsidian_importer.feature_assets')}</li>
                    <li>${I18n.t('obsidian_importer.feature_tags')}</li>
                </ul>
            </div>

            <div style="display: flex; flex-direction: column; gap: 15px;">
                <label style="display: flex; align-items: center; gap: 10px; font-size: 0.85rem; cursor: pointer; color: var(--text-primary);">
                    <input type="checkbox" id="obsidianWrapInRoot" checked style="transform: scale(1.15);">
                    <span>${I18n.t('obsidian_importer.opt_wrap_root')}</span>
                </label>
                
                <div id="obsidianProgressArea" style="display: none; background: var(--bg-color); border: 1px solid var(--border-color); border-radius: 6px; padding: 15px;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom: 8px;">
                        <span id="obsidianProgressStatus" style="font-weight: bold; font-size: 0.85rem; color: var(--accent-color);">${I18n.t('obsidian_importer.initializing')}</span>
                        <span id="obsidianProgressPercent" style="font-family: monospace; font-size: 0.85rem; color: var(--text-secondary);">0%</span>
                    </div>
                    <div style="width: 100%; height: 8px; background: rgba(0,0,0,0.06); border-radius: 4px; overflow: hidden;">
                        <div id="obsidianProgressBar" style="width: 0%; height: 100%; background: var(--accent-color); transition: width 0.2s ease;"></div>
                    </div>
                </div>
            </div>
        `;

        const footerHTML = `
            <button class="btn" id="btnCancelObsidianImport" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" id="btnStartObsidianImport" onclick="ObsidianImporter.startImport()">
                <span style="display:inline-flex; align-items:center; gap:6px;">
                    ${typeof Icons !== 'undefined' ? Icons.folderOpen : '📁'} ${I18n.t('obsidian_importer.btn_select_and_import')}
                </span>
            </button>
        `;

        UI.openDrawer(
            `<span style="display:inline-flex; align-items:center; gap:8px;">${typeof Icons !== 'undefined' ? Icons.import : '📥'} ${I18n.t('obsidian_importer.drawer_title')}</span>`,
            bodyHTML,
            footerHTML
        );
    },

    startImport: async () => {
        const addedNoteIds = new Set();
        const savedAssets = [];
        const hadPropsDb = !!(AppState.databases && AppState.databases['SYS_PROPERTIES_DB']);
        const prevPropsDbSnapshot = hadPropsDb ? JSON.parse(JSON.stringify(AppState.databases['SYS_PROPERTIES_DB'])) : null;
        const prevIsDirty = Store.isDirty;

        try {
            // 1. Selezione della cartella del Vault tramite File System Access API
            const vaultDirHandle = await window.showDirectoryPicker({ mode: 'read' });
            if (!vaultDirHandle) return;

            const wrapInRoot = document.getElementById('obsidianWrapInRoot')?.checked ?? true;

            const progressArea = document.getElementById('obsidianProgressArea');
            const progressStatus = document.getElementById('obsidianProgressStatus');
            const progressPercent = document.getElementById('obsidianProgressPercent');
            const progressBar = document.getElementById('obsidianProgressBar');
            const btnStart = document.getElementById('btnStartObsidianImport');
            const btnCancel = document.getElementById('btnCancelObsidianImport');

            if (progressArea) progressArea.style.display = 'block';
            if (btnStart) btnStart.disabled = true;
            if (btnCancel) btnCancel.disabled = true;

            const updateProgress = (text, current, total) => {
                if (progressStatus) progressStatus.innerText = text;
                const pct = total > 0 ? Math.round((current / total) * 100) : 0;
                if (progressPercent) progressPercent.innerText = `${pct}%`;
                if (progressBar) progressBar.style.width = `${pct}%`;
            };

            updateProgress(I18n.t('obsidian_importer.scanning'), 0, 100);

            // 2. Mappature di stato per risoluzione anti-collisione e asset
            const fileEntries = [];
            const assetEntries = [];
            const dirEntries = [];
            const noteMap = new Map(); // Compatibilità saveNotePropertiesToSystemDB (chiave lowercase -> noteId)
            const notePathMap = new Map(); // pathRelativo senza .md (lowercase) -> noteId
            const noteBaseListMap = new Map(); // basename (lowercase) -> Array<{ id, parentPath, path }>
            const assetPathMap = new Map(); // pathRelativo (lowercase) -> savedFileName
            const assetBaseListMap = new Map(); // basename (lowercase) -> Array<{ ref, parentPath, path }>
            const extractedPropertiesMap = new Map();
            const extractedTagsMap = new Map();
            const ambiguousLinks = new Set();
            const ambiguousAssets = new Set();
            const unsupportedAssets = new Set();

            const normalizeRelPath = (baseParent, rawTarget) => {
                let target = String(rawTarget || '').trim().replace(/\\/g, '/');
                try { target = decodeURIComponent(target); } catch (_) {}
                target = target.replace(/^\.\//, '');
                if (!baseParent || target.startsWith('/')) {
                    return target.replace(/^\/+/, '');
                }
                const parts = `${baseParent}/${target}`.split('/');
                const stack = [];
                for (const p of parts) {
                    if (!p || p === '.') continue;
                    if (p === '..') stack.pop();
                    else stack.push(p);
                }
                return stack.join('/');
            };

            const resolveFromMaps = (rawTarget, currentParentPath, pathMap, baseListMap, stripMdExt, ambiguousSet, getValue) => {
                if (!rawTarget) return null;
                let normalized = String(rawTarget).trim().replace(/\\/g, '/');
                try { normalized = decodeURIComponent(normalized); } catch (_) {}
                normalized = normalized.replace(/^\.\//, '');
                if (stripMdExt) normalized = normalized.replace(/\.md$/i, '');
                const lowerDirect = normalized.toLowerCase();

                if (pathMap.has(lowerDirect)) return pathMap.get(lowerDirect);

                const resolvedRel = normalizeRelPath(currentParentPath || '', normalized).toLowerCase();
                if (resolvedRel && pathMap.has(resolvedRel)) return pathMap.get(resolvedRel);

                const baseName = lowerDirect.split('/').pop();
                const candidates = baseName ? baseListMap.get(baseName) : null;
                if (!candidates || candidates.length === 0) return null;
                if (candidates.length === 1) return getValue(candidates[0]);

                const lowerParent = (currentParentPath || '').toLowerCase();
                const sameDir = candidates.filter(c => c.parentPath === lowerParent);
                if (sameDir.length === 1) return getValue(sameDir[0]);

                if (ambiguousSet) ambiguousSet.add(rawTarget.trim());
                return getValue(candidates[0]);
            };

            const resolveNoteId = (rawTarget, currentParentPath = '') =>
                resolveFromMaps(rawTarget, currentParentPath, notePathMap, noteBaseListMap, true, ambiguousLinks, c => c.id);

            const resolveAssetRef = (rawTarget, currentParentPath = '') =>
                resolveFromMaps(rawTarget, currentParentPath, assetPathMap, assetBaseListMap, false, ambiguousAssets, c => c.ref);

            const buildAssetHtml = (assetRef, altText) => {
                if (assetRef.startsWith('img_')) {
                    const safeAlt = UI.escapeHTML((altText || '').trim());
                    return `<img data-image-ref="${assetRef}" alt="${safeAlt}">`;
                }
                if (assetRef.startsWith('aud_')) {
                    return `<audio controls data-audio-ref="${assetRef}"></audio>`;
                }
                return null;
            };

            // Cartelle da ignorare tassativamente
            const ignoredDirs = new Set(['.obsidian', '.trash', '.git', '.smart-env']);

            // Scansione ricorsiva della directory
            const scanDir = async (dirHandle, relPath = '') => {
                for await (const entry of dirHandle.values()) {
                    if (entry.kind === 'directory') {
                        if (ignoredDirs.has(entry.name)) continue;
                        const subRelPath = relPath ? `${relPath}/${entry.name}` : entry.name;
                        dirEntries.push({ handle: entry, path: subRelPath, name: entry.name, parentPath: relPath });
                        await scanDir(entry, subRelPath);
                    } else if (entry.kind === 'file') {
                        const subRelPath = relPath ? `${relPath}/${entry.name}` : entry.name;
                        const lowerName = entry.name.toLowerCase();
                        if (lowerName.endsWith('.md')) {
                            fileEntries.push({ handle: entry, path: subRelPath, name: entry.name, parentPath: relPath });
                        } else if (/\.(png|jpe?g|gif|webp|svg|bmp|mp3|wav|ogg|m4a|aac)$/i.test(lowerName)) {
                            assetEntries.push({ handle: entry, path: subRelPath, name: entry.name, parentPath: relPath });
                        }
                    }
                }
            };

            await scanDir(vaultDirHandle);

            // 3. Creazione eventuale cartella radice Vault contenitore
            let vaultRootNoteId = null;
            if (wrapInRoot) {
                vaultRootNoteId = Store.generateId();
                const now = new Date().toISOString();
                addedNoteIds.add(vaultRootNoteId);
                AppState.notes.push({
                    id: vaultRootNoteId,
                    parentId: null,
                    title: I18n.t('obsidian_importer.vault_root_title', { name: vaultDirHandle.name }),
                    content: `<p>${I18n.t('obsidian_importer.vault_root_desc', { notes: fileEntries.length, assets: assetEntries.length })}</p>`,
                    isMarked: false,
                    expanded: true,
                    createdAt: now,
                    updatedAt: now,
                    revId: Store.generateId(),
                    _baseRevId: Store.generateId(),
                    _isDraft: false,
                    _isDirty: true
                });
            }

            // 4. Copia fisica degli Asset nella cartella assets/ o in IndexedDB (0% - 20%)
            const totalAssets = assetEntries.length;
            let processedAssets = 0;

            for (const asset of assetEntries) {
                try {
                    const file = await asset.handle.getFile();
                    const isImg = /\.(png|jpe?g|gif|webp|svg|bmp)$/i.test(asset.name);
                    const prefix = isImg ? 'img' : 'aud';
                    
                    const savedFileName = await Store.saveAsset(file, prefix);
                    if (savedFileName) {
                        savedAssets.push({ name: savedFileName, type: prefix });
                        const lowerName = asset.name.toLowerCase();
                        const lowerPath = asset.path.toLowerCase();
                        const lowerParent = (asset.parentPath || '').toLowerCase();
                        assetPathMap.set(lowerPath, savedFileName);
                        if (!assetBaseListMap.has(lowerName)) assetBaseListMap.set(lowerName, []);
                        assetBaseListMap.get(lowerName).push({ ref: savedFileName, parentPath: lowerParent, path: lowerPath });
                    }
                } catch (err) {
                    console.warn(`[ObsidianImporter] Impossibile copiare asset ${asset.name}:`, err);
                }
                processedAssets++;
                const assetPct = Math.round((processedAssets / (totalAssets || 1)) * 20);
                updateProgress(I18n.t('obsidian_importer.copying_assets', { current: processedAssets, total: totalAssets }), assetPct, 100);
            }

            // 5. Creazione nodi cartella come note genitore in VanillaDesk (solo directory che contengono note .md nel sotto-albero)
            const dirsWithMarkdown = new Set();
            for (const f of fileEntries) {
                let p = f.parentPath;
                while (p) {
                    dirsWithMarkdown.add(p);
                    const slashIdx = p.lastIndexOf('/');
                    p = slashIdx > -1 ? p.slice(0, slashIdx) : '';
                }
            }
            const foldersToCreate = dirEntries.filter(d => dirsWithMarkdown.has(d.path));

            const folderNoteMap = new Map();
            foldersToCreate.sort((a, b) => a.path.split('/').length - b.path.split('/').length);

            for (const dir of foldersToCreate) {
                const folderNoteId = Store.generateId();
                const parentFolderId = dir.parentPath ? folderNoteMap.get(dir.parentPath) : vaultRootNoteId;
                const now = new Date().toISOString();
                addedNoteIds.add(folderNoteId);

                AppState.notes.push({
                    id: folderNoteId,
                    parentId: parentFolderId,
                    title: dir.name,
                    content: '<p><br></p>',
                    isMarked: false,
                    expanded: true,
                    createdAt: now,
                    updatedAt: now,
                    revId: Store.generateId(),
                    _baseRevId: Store.generateId(),
                    _isDraft: false,
                    _isDirty: true
                });

                folderNoteMap.set(dir.path, folderNoteId);
            }

            // 6. PASSAGGIO 1: Creazione note e popolazione indice dei nomi (20% - 35%)
            const totalFiles = fileEntries.length;
            const rawNotesData = [];

            for (let i = 0; i < totalFiles; i++) {
                const entry = fileEntries[i];
                const file = await entry.handle.getFile();
                const rawMarkdown = await file.text();

                const noteId = Store.generateId();
                const parentNoteId = entry.parentPath ? folderNoteMap.get(entry.parentPath) : vaultRootNoteId;
                const noteTitle = entry.name.replace(/\.md$/i, '');

                const now = new Date(file.lastModified || Date.now()).toISOString();

                const baseKey = noteTitle.toLowerCase();
                const pathKey = entry.path.replace(/\.md$/i, '').toLowerCase();
                const lowerParent = (entry.parentPath || '').toLowerCase();

                notePathMap.set(pathKey, noteId);
                if (!noteMap.has(baseKey)) noteMap.set(baseKey, noteId);
                noteMap.set(pathKey, noteId);

                if (!noteBaseListMap.has(baseKey)) noteBaseListMap.set(baseKey, []);
                noteBaseListMap.get(baseKey).push({ id: noteId, parentPath: lowerParent, path: pathKey });

                rawNotesData.push({
                    id: noteId,
                    parentId: parentNoteId,
                    parentPath: entry.parentPath || '',
                    title: noteTitle,
                    rawMarkdown: rawMarkdown,
                    createdAt: now,
                    updatedAt: now
                });

                const indexPct = 20 + Math.round(((i + 1) / totalFiles) * 15);
                updateProgress(I18n.t('obsidian_importer.indexing_notes', { current: i + 1, total: totalFiles }), indexPct, 100);
            }

            // 7. PASSAGGIO 2: Parsing del contenuto, risoluzione Wikilinks ed estrazione Proprietà/Tag (35% - 60%)
            const frontmatterRegex = /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/;

            for (let i = 0; i < rawNotesData.length; i++) {
                const item = rawNotesData[i];
                let md = item.rawMarkdown.replace(/^\uFEFF/, '');

                // Estrazione di tutte le proprietà dal Frontmatter YAML (BOM-safe ed EOF-safe)
                const yamlMatch = md.match(frontmatterRegex);
                if (yamlMatch) {
                    const parsedProps = ExportManager.parseYamlFrontmatter(yamlMatch[1]);
                    if (Object.keys(parsedProps).length > 0) {
                        extractedPropertiesMap.set(item.id, parsedProps);
                    }
                }

                // Estrazione dei tag (sia da YAML che da hashtag nel corpo)
                const allTags = ExportManager.extractTagsFromMarkdown(md);
                if (allTags.length > 0) {
                    extractedTagsMap.set(item.id, allTags);
                }

                md = md.replace(frontmatterRegex, '');

                md = md.replace(/!\[\[\s*([^\]|#]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\s*\]\]/g, (match, target, heading, label) => {
                    const assetRef = resolveAssetRef(target, item.parentPath);

                    if (assetRef) {
                        const assetHtml = buildAssetHtml(assetRef, label || target);
                        if (assetHtml) return assetHtml;
                    }
                    if (/\.[a-z0-9]{1,8}$/i.test(target.trim())) {
                        unsupportedAssets.add(target.trim());
                    }
                    return I18n.t('obsidian_importer.asset_not_found', { target });
                });

                md = md.replace(/!\[([^\]]*)\]\(([^)\n]+)\)/g, (match, alt, rawPath) => {
                    const trimmedPath = rawPath.trim().replace(/^<|>$/g, '');
                    if (/^(https?:|data:|blob:)/i.test(trimmedPath)) return match;

                    const assetRef = resolveAssetRef(trimmedPath, item.parentPath);
                    if (assetRef) {
                        const assetHtml = buildAssetHtml(assetRef, alt || trimmedPath.split(/[\\/]/).pop());
                        if (assetHtml) return assetHtml;
                    }
                    unsupportedAssets.add(trimmedPath);
                    return match;
                });

                md = md.replace(/\[\[\s*([^\]|#]+?)(?:#([^\]|]+?))?(?:\|([^\]]+?))?\s*\]\]/g, (match, target, heading, label) => {
                    const targetNoteId = resolveNoteId(target, item.parentPath);
                    const displayLabel = label ? label.trim() : (heading ? `${target.trim()} > ${heading.trim()}` : target.trim());

                    if (targetNoteId) {
                        const anchorAttr = heading ? ` data-anchor="${UI.escapeHTML(heading.trim())}"` : '';
                        return `<a href="#" class="internal-link" data-note-id="${targetNoteId}"${anchorAttr}>${UI.escapeHTML(displayLabel)}</a>`;
                    }
                    return I18n.t('obsidian_importer.link_unresolved', { label: displayLabel });
                });

                md = md.replace(/^>\s*\[!([a-zA-Z]+)\]\s*(.*)$/gm, (match, type, title) => {
                    return `> **[${type.toUpperCase()}] ${title}**\n>`;
                });

                let htmlContent = ExportManager.parseMarkdownToHTML(md);

                // Normalizzazione canonica preventiva: evita divergenze con l'editor che innescano autosave spurio
                if (typeof Editor !== 'undefined' && typeof Editor.minifyHTMLForStorage === 'function') {
                    htmlContent = Editor.minifyHTMLForStorage(htmlContent);
                }

                const finalRevId = Store.generateId();
                addedNoteIds.add(item.id);
                AppState.notes.push({
                    id: item.id,
                    parentId: item.parentId,
                    title: item.title,
                    content: htmlContent,
                    isMarked: false,
                    expanded: true,
                    createdAt: item.createdAt,
                    updatedAt: item.updatedAt,
                    revId: finalRevId,
                    _baseRevId: finalRevId,
                    _isDraft: false,
                    _isDirty: true
                });

                const parsePct = 35 + Math.round(((i + 1) / totalFiles) * 25);
                updateProgress(I18n.t('obsidian_importer.converting_notes', { current: i + 1, total: totalFiles }), parsePct, 100);
            }

            // 8. Sincronizzazione atomica di tutte le Proprietà Frontmatter e Tag in SYS_PROPERTIES_DB
            // Inferenza aggregata del tipo colonna su tutte le note del Vault (evita deformazioni dalla 1ª nota)
            const inferredTypesMap = new Map();
            if (extractedPropertiesMap.size > 0 && typeof ExportManager._inferYamlColumnType === 'function') {
                const keyTypes = new Map();
                extractedPropertiesMap.forEach((propsObj) => {
                    Object.entries(propsObj).forEach(([rawKey, rawVal]) => {
                        const lowerKey = rawKey.trim().toLowerCase();
                        if (!lowerKey || ['tags', 'tag', 'id', 'sys_c_note', 'title', 'created', 'updated', 'favorite'].includes(lowerKey)) return;
                        const t = ExportManager._inferYamlColumnType(rawVal);
                        if (!t) return;
                        if (!keyTypes.has(lowerKey)) keyTypes.set(lowerKey, new Set());
                        keyTypes.get(lowerKey).add(t);
                    });
                });
                keyTypes.forEach((typesSet, lowerKey) => {
                    if (typesSet.size === 1) {
                        inferredTypesMap.set(lowerKey, Array.from(typesSet)[0]);
                    } else if (typesSet.size === 2 && typesSet.has('date') && typesSet.has('datetime')) {
                        inferredTypesMap.set(lowerKey, 'datetime');
                    } else {
                        inferredTypesMap.set(lowerKey, 'text');
                    }
                });
            }

            if (typeof AdvancedTable !== 'undefined') {
                AdvancedTable.ensureSystemPropertiesDB();
            }

            if (extractedPropertiesMap.size > 0) {
                extractedPropertiesMap.forEach((propsObj, noteId) => {
                    ExportManager.saveNotePropertiesToSystemDB(noteId, propsObj, noteMap, true, inferredTypesMap);
                });
            }

            if (extractedTagsMap.size > 0) {
                extractedTagsMap.forEach((tags, noteId) => {
                    ExportManager.saveNoteTagsToSystemDB(noteId, tags, true);
                });
            }

            // 9. Scrittura fisica su disco o IndexedDB con indicatore di progresso in tempo reale (60% - 100%)
            if (typeof UI !== 'undefined' && typeof UI.renderTree === 'function') {
                UI.renderTree();
            }

            Store.isDirty = true;
            const saveOk = await Store.saveToFile((p) => {
                let savePct = 60;
                if (p.phase === 'databases') {
                    savePct = 60 + Math.round((p.current / (p.total || 1)) * 15);
                } else if (p.phase === 'notes') {
                    savePct = 75 + Math.round((p.current / (p.total || 1)) * 25);
                } else if (p.phase === 'complete') {
                    savePct = 100;
                }
                updateProgress(p.message, savePct, 100);
            });

            if (saveOk === false) {
                throw new Error(I18n.t('common.error'));
            }

            UI.closeDrawer();

            const toastMsg = I18n.t('obsidian_importer.toast_success', { 
                notes: totalFiles, 
                folders: foldersToCreate.length, 
                assets: savedAssets.length 
            });

            if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
                UI.showToast(toastMsg, "success");
            }

            const warnings = [];
            if (ambiguousLinks.size > 0) {
                const list = Array.from(ambiguousLinks);
                console.warn('[ObsidianImporter] Wikilink ambigui (più note con lo stesso nome):', list);
                warnings.push(`Link ambigui (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
            }
            if (ambiguousAssets.size > 0) {
                const list = Array.from(ambiguousAssets);
                console.warn('[ObsidianImporter] Allegati ambigui (più file con lo stesso nome):', list);
                warnings.push(`Allegati ambigui (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
            }
            if (unsupportedAssets.size > 0) {
                const list = Array.from(unsupportedAssets);
                console.warn('[ObsidianImporter] Allegati non supportati o non trovati:', list);
                warnings.push(`Allegati non supportati o mancanti (${list.length}): ${list.slice(0, 10).join(', ')}${list.length > 10 ? ', ...' : ''}`);
            }
            if (warnings.length > 0) {
                alert(`Importazione completata con avvisi:\n\n${warnings.join('\n\n')}`);
            }

            if (rawNotesData.length > 0) {
                UI.selectNote(rawNotesData[0].id);
            }

        } catch (err) {
            if (err.name !== 'AbortError') {
                console.error("Errore importazione Vault Obsidian:", err);
            }

            // Rollback atomico di note, database proprietà e asset creati durante questo tentativo
            if (addedNoteIds.size > 0) {
                AppState.notes = AppState.notes.filter(n => !addedNoteIds.has(n.id));
            }
            if (AppState.databases) {
                if (hadPropsDb && prevPropsDbSnapshot) {
                    AppState.databases['SYS_PROPERTIES_DB'] = prevPropsDbSnapshot;
                } else if (!hadPropsDb && AppState.databases['SYS_PROPERTIES_DB']) {
                    delete AppState.databases['SYS_PROPERTIES_DB'];
                }
            }
            if (savedAssets.length > 0 && typeof Store.deleteOrphanedAssets === 'function') {
                try { await Store.deleteOrphanedAssets(savedAssets); } catch (_) {}
            }
            Store.isDirty = prevIsDirty;
            if (typeof UI !== 'undefined' && typeof UI.renderTree === 'function') {
                UI.renderTree();
            }

            if (err.name !== 'AbortError') {
                alert(I18n.t('obsidian_importer.import_error_prefix') + err.message);
            }
            const btnStart = document.getElementById('btnStartObsidianImport');
            const btnCancel = document.getElementById('btnCancelObsidianImport');
            if (btnStart) btnStart.disabled = false;
            if (btnCancel) btnCancel.disabled = false;
        }
    }
};