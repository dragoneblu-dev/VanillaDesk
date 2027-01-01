/**
 * package-manager.js
 * Modulo di Interscambio: Permette l'esportazione dell'ambiente vivo in formato Modpack
 * e l'installazione di moduli JSON con Re-Idratazione e Mappatura ID Intelligente.
 * Tracciamento del dirty state volatile (_isDirty, _isDraft) all'importazione di una nuova nota da modpack.
 * FEAT GUIDE: Presentazione della finestra modale informativa (UI.promptModpackGuide) prima della selezione file.
 * FIX A09/A18/A19: Inclusione/ripristino degli asset binari (img_/aud_) in modpack.assets con rimappatura anti-collisione,
 * sanificazione HTML su import (ExportManager.sanitizeImportedHTML), validazione difensiva di manifest/schema,
 * remapping strutturale DOM/JS di ID e titoli (sicuro verso virgolette/backslash/$) e avvisi su link interni/sotto-note esclusi.
 * Localizzazione dinamica con supporto multilingua I18n.
 * CLEAN I18N CALLS: Chiamate dirette a I18n.t() senza controlli ternari o stringhe di fallback duplicate.
 */

const PackageManager = {
    
    // =========================================================================
    // 1. ESPORTAZIONE (Da Nota Attiva a Modpack)
    // =========================================================================
    exportNoteAsModpack: async (noteId) => {
        const note = Store.getNote(noteId);
        if (!note || !note.content) return;

        if (typeof Editor !== 'undefined') Editor.sanitizeContent();
        let html = note.content;

        const requiredDbs = new Set();
        const explicitWidgetRegex = /id=["'](adv_[a-z]+_[a-zA-Z0-9]+)["']/g;
        let match;
        while ((match = explicitWidgetRegex.exec(html)) !== null) {
            requiredDbs.add(match[1].split('_cited_')[0]);
        }

        let addedNew = true;
        while (addedNew) {
            addedNew = false;
            for (let dbId of Array.from(requiredDbs)) {
                const state = AppState.databases[dbId];
                if (!state) continue;

                if (state.sourceTableId && !requiredDbs.has(state.sourceTableId)) {
                    requiredDbs.add(state.sourceTableId);
                    addedNew = true;
                }
                if (state.columns) {
                    state.columns.forEach(c => {
                        if (c.targetTableId && !requiredDbs.has(c.targetTableId)) { requiredDbs.add(c.targetTableId); addedNew = true; }
                        if (c.linkedTableId && !requiredDbs.has(c.linkedTableId)) { requiredDbs.add(c.linkedTableId); addedNew = true; }
                    });
                }
                if (state.buttons) {
                    state.buttons.forEach(b => {
                        if (b.actionBlocks) {
                            b.actionBlocks.forEach(blk => {
                                if (blk.targetDbId && blk.targetDbId !== 'THIS_ROW' && !requiredDbs.has(blk.targetDbId)) { 
                                    requiredDbs.add(blk.targetDbId); addedNew = true; 
                                }
                                if (blk.sourceDbId && !requiredDbs.has(blk.sourceDbId)) { 
                                    requiredDbs.add(blk.sourceDbId); addedNew = true; 
                                }
                            });
                        }
                    });
                }
            }
        }

        const exportDbs = {};
        requiredDbs.forEach(id => {
            if (AppState.databases[id]) {
                exportDbs[id] = JSON.parse(JSON.stringify(AppState.databases[id]));
            }
        });

        // Raccolta asset multimediali referenziati nella nota e nei widget esportati (A18)
        const referencedAssetNames = new Set();
        const extractAssetRefs = (str) => {
            if (!str || typeof str !== 'string') return;
            const refRegex = /data-(?:image|audio)-ref=["']([^"']+)["']/g;
            let m;
            while ((m = refRegex.exec(str)) !== null) referencedAssetNames.add(m[1]);
        };
        extractAssetRefs(html);
        Object.values(exportDbs).forEach(st => {
            if (Array.isArray(st.rows)) {
                st.rows.forEach(r => {
                    if (r && r.cells) Object.values(r.cells).forEach(v => { if (typeof v === 'string') extractAssetRefs(v); });
                });
            }
            if (Array.isArray(st.entries)) st.entries.forEach(e => { if (e && typeof e.content === 'string') extractAssetRefs(e.content); });
            if (Array.isArray(st.contents)) st.contents.forEach(c => { if (typeof c === 'string') extractAssetRefs(c); });
        });

        const exportAssets = {};
        const missingExportAssets = [];
        const blobToDataUrl = (blob) => new Promise(r => {
            const reader = new FileReader();
            reader.onload = () => r(reader.result);
            reader.onerror = () => r(null);
            reader.readAsDataURL(blob);
        });

        for (const assetName of referencedAssetNames) {
            try {
                let blob = null;
                if (AppState.storageMode === 'idb' && AppState.workspaceId && typeof Store.idbGetAsset === 'function') {
                    const rec = await Store.idbGetAsset(AppState.workspaceId, assetName);
                    if (rec && rec.blob) blob = rec.blob;
                } else if (AppState.assetsHandle) {
                    const fileHandle = await AppState.assetsHandle.getFileHandle(assetName, { create: false });
                    blob = await fileHandle.getFile();
                }
                if (blob) {
                    const dataUrl = await blobToDataUrl(blob);
                    if (dataUrl) exportAssets[assetName] = dataUrl;
                    else missingExportAssets.push(assetName);
                } else {
                    missingExportAssets.push(assetName);
                }
            } catch (_) {
                missingExportAssets.push(assetName);
            }
        }

        const subnotesCount = typeof Store.getChildren === 'function' ? Store.getChildren(noteId).length : 0;
        const internalLinkCount = (html.match(/class=["'][^"']*internal-link[^"']*["']/g) || []).length;

        const notices = [];
        if (subnotesCount > 0) notices.push(`${subnotesCount} sotto-note non incluse nel Modpack`);
        if (internalLinkCount > 0) notices.push(`${internalLinkCount} link interni potrebbero non essere risolti nel workspace di destinazione`);
        if (missingExportAssets.length > 0) notices.push(`${missingExportAssets.length} allegati non trovati o illeggibili`);

        const noticeHtml = notices.length > 0
            ? `<div style="margin-top:8px; padding:8px 10px; border-radius:6px; background:rgba(234, 179, 8, 0.12); border:1px solid rgba(234, 179, 8, 0.4); font-size:0.78rem; color:var(--text-primary);">⚠️ ${notices.join(' • ')}</div>`
            : '';

        const bodyHTML = `
            <div style="background: color-mix(in srgb, var(--accent-color) 8%, transparent); border: 1px solid color-mix(in srgb, var(--accent-color) 25%, transparent); padding: 15px; border-radius: 6px; font-size: 0.85rem; color: var(--text-secondary); margin-bottom: 20px;">
                ${I18n.t('pkg_manager.export_banner', { count: requiredDbs.size })}
                ${Object.keys(exportAssets).length > 0 ? `<div style="margin-top:6px; font-size:0.78rem; color:var(--accent-color);">Allegati inclusi: <b>${Object.keys(exportAssets).length}</b></div>` : ''}
                ${noticeHtml}
            </div>
            <div style="display:flex; flex-direction:column; gap:15px;">
                <div>
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('pkg_manager.pack_name_label')}</label>
                    <input type="text" id="exportMpName" class="modern-input" value="${UI.escapeHTML(note.title || I18n.t('pkg_manager.default_module_title'))}">
                </div>
                <div>
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('pkg_manager.version_label')}</label>
                    <input type="text" id="exportMpVersion" class="modern-input" value="1.0">
                </div>
                <div>
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('pkg_manager.desc_label')}</label>
                    <textarea id="exportMpDesc" class="modern-input" rows="3" style="resize:vertical; width:100%; font-size:0.85rem;" placeholder="${I18n.t('pkg_manager.desc_placeholder')}"></textarea>
                </div>
            </div>
        `;
        const footerHTML = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="PackageManager._finalizeExport('${noteId}')"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.download} ${I18n.t('pkg_manager.generate_download_btn')}</span></button>
        `;

        UI.openDrawer(`<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.export} ${I18n.t('pkg_manager.export_title')}</span>`, bodyHTML, footerHTML);

        PackageManager._tempExportData = { html: html, databases: exportDbs, assets: exportAssets };
    },

    _finalizeExport: (noteId) => {
        const name = document.getElementById('exportMpName').value.trim() || I18n.t('pkg_manager.default_pack_name');
        const version = document.getElementById('exportMpVersion').value.trim() || '1.0';
        const desc = document.getElementById('exportMpDesc').value.trim() || '';

        const modpack = {
            type: "vanilladesk_modpack_v2",
            manifest: {
                name: name,
                version: version,
                description: desc
            },
            html: PackageManager._tempExportData.html,
            databases: PackageManager._tempExportData.databases
        };

        if (PackageManager._tempExportData.assets && Object.keys(PackageManager._tempExportData.assets).length > 0) {
            modpack.assets = PackageManager._tempExportData.assets;
        }

        const blob = new Blob([JSON.stringify(modpack, null, modpack.assets ? 0 : 4)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = url;
        
        const cleanTitle = name.replace(/[\\/:*?"<>|\x00-\x1F\s]+/g, '_').replace(/[. ]+$/g, '').toLowerCase() || 'modpack';
        a.download = `${cleanTitle}_v${version}.json`;
        
        document.body.appendChild(a);
        a.click();
        
        setTimeout(() => {
            if (a.parentNode) document.body.removeChild(a);
            window.URL.revokeObjectURL(url);
        }, 400);

        PackageManager._tempExportData = null;
        UI.closeDrawer();
        if (typeof UI.showToast !== 'undefined') UI.showToast(I18n.t('pkg_manager.export_success_toast'), "success");
    },

    // =========================================================================
    // 2. IMPORTAZIONE (Re-Idratazione e Deep ID Mapping Strutturale)
    // =========================================================================
    importModpack: async () => {
        try {
            if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
            
            // Presentazione della finestra modale guidata sui Modpack
            if (typeof UI !== 'undefined' && typeof UI.promptModpackGuide === 'function') {
                const proceed = await UI.promptModpackGuide();
                if (!proceed) return;
            }

            let text = "";
            if (window.showOpenFilePicker) {
                const [fileHandle] = await window.showOpenFilePicker({
                    types: [{ description: 'Modpack JSON', accept: { 'application/json': ['.json'] } }],
                });
                const file = await fileHandle.getFile();
                text = await file.text();
            } else {
                text = await new Promise((resolve, reject) => {
                    const input = document.createElement('input');
                    input.type = 'file';
                    input.accept = '.json';
                    input.onchange = (e) => {
                        const file = e.target.files[0];
                        if (!file) return resolve(null);
                        const reader = new FileReader();
                        reader.onload = (event) => resolve(event.target.result);
                        reader.onerror = (err) => reject(err);
                        reader.readAsText(file);
                    };
                    input.click();
                });
            }

            if (!text) return;
            
            let modpack;
            try {
                modpack = JSON.parse(text.replace(/^\uFEFF/, ''));
            } catch (e) {
                alert(I18n.t('pkg_manager.invalid_json'));
                return;
            }

            if (!modpack || modpack.type !== 'vanilladesk_modpack_v2' || typeof modpack.html !== 'string' || !modpack.databases || typeof modpack.databases !== 'object' || Array.isArray(modpack.databases)) {
                alert(I18n.t('pkg_manager.invalid_modpack'));
                return;
            }

            const manifest = (modpack.manifest && typeof modpack.manifest === 'object') ? modpack.manifest : {};
            const packName = manifest.name || I18n.t('pkg_manager.imported_module_title');
            const packVersion = manifest.version || '1.0';
            const packDesc = manifest.description || '';

            if (confirm(I18n.t('pkg_manager.confirm_install', { name: packName, version: packVersion, desc: packDesc }))) {
                await PackageManager._executeV2Transaction(modpack);
            }

        } catch (err) {
            if (err.name !== 'AbortError') alert(I18n.t('pkg_manager.error_read_file', { error: err.message }));
        }
    },

    _executeV2Transaction: async (modpack) => {
        try {
            const idMap = {};
            const titleMap = {};
            const assetIdMap = {};
            const missingAssets = [];
            const unresolvedInternalLinks = [];
            const existingDbs = AppState.databases || {};

            // 1. Generazione mappa ID univoci e nomi DB univoci (senza manipolare stringhe JSON)
            Object.keys(modpack.databases).forEach(oldId => {
                let prefix = 'adv_tbl_';
                if (oldId.includes('adv_journal_')) prefix = 'adv_journal_';
                else if (oldId.includes('adv_code_')) prefix = 'adv_code_';
                else if (oldId.includes('adv_btnbar_')) prefix = 'adv_btnbar_';
                else if (oldId.includes('adv_pivot_')) prefix = 'adv_pivot_';
                else if (oldId.includes('adv_cols_')) prefix = 'adv_cols_';

                idMap[oldId] = prefix + Store.generateId();

                const state = modpack.databases[oldId];
                if (state && state.title && prefix === 'adv_tbl_' && !state.isPivot && !state.isLinkedView) {
                    let baseTitle = state.title;
                    let counter = 1;
                    let finalTitle = baseTitle;
                    const existingNames = Object.values(existingDbs).map(db => db && db.title);
                    
                    while (existingNames.includes(finalTitle) || Object.values(titleMap).includes(finalTitle)) {
                        finalTitle = `${baseTitle} (${counter})`;
                        counter++;
                    }
                    if (baseTitle !== finalTitle) {
                        titleMap[baseTitle] = finalTitle;
                    }
                }
            });

            // 2. Importazione sicura degli eventuali asset inclusi in modpack.assets (A18)
            if (modpack.assets && typeof modpack.assets === 'object' && (AppState.assetsHandle || AppState.storageMode === 'idb')) {
                for (const [oldAssetName, dataUrl] of Object.entries(modpack.assets)) {
                    if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:')) {
                        missingAssets.push(oldAssetName);
                        continue;
                    }
                    try {
                        const res = await fetch(dataUrl);
                        const blob = await res.blob();
                        const prefix = oldAssetName.startsWith('aud_') ? 'aud' : 'img';
                        const ext = oldAssetName.includes('.') ? oldAssetName.split('.').pop() : (prefix === 'aud' ? 'mp3' : 'png');
                        const fileObj = new File([blob], `${oldAssetName.replace(/\.[^.]+$/, '')}.${ext}`, { type: blob.type || undefined });
                        const savedName = await Store.saveAsset(fileObj, prefix);
                        if (savedName) assetIdMap[oldAssetName] = savedName;
                        else missingAssets.push(oldAssetName);
                    } catch (_) {
                        missingAssets.push(oldAssetName);
                    }
                }
            }

            const escapeRegExp = (string) => string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const replaceAssetRefsInHtml = (rawHtml) => {
                if (!rawHtml || typeof rawHtml !== 'string') return rawHtml;
                return rawHtml.replace(/(data-(?:image|audio)-ref=["'])([^"']+)(["'])/g, (m, pre, ref, post) => {
                    if (assetIdMap[ref]) return `${pre}${assetIdMap[ref]}${post}`;
                    missingAssets.push(ref);
                    return m;
                });
            };

            const remapFormulaTitles = (str) => {
                let out = str;
                Object.keys(titleMap).forEach(oldTitle => {
                    const newTitle = titleMap[oldTitle];
                    const escOld = escapeRegExp(oldTitle);
                    const escapedDouble = newTitle.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
                    const escapedSingle = newTitle.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
                    out = out.replace(new RegExp(`tabella\\["${escOld}"\\]`, 'g'), () => `tabella["${escapedDouble}"]`);
                    out = out.replace(new RegExp(`tabella\\['${escOld}'\\]`, 'g'), () => `tabella['${escapedSingle}']`);
                });
                return out;
            };

            const remapStringId = (val) => {
                if (idMap[val]) return idMap[val];
                if (val.includes('_cited_')) {
                    const base = val.split('_cited_')[0];
                    if (idMap[base]) return val.replace(base, () => idMap[base]);
                }
                if (val.startsWith('bl_')) {
                    let res = val;
                    Object.keys(idMap).forEach(oldId => {
                        if (res.includes(oldId)) res = res.replace(oldId, () => idMap[oldId]);
                    });
                    return res;
                }
                return val;
            };

            // 3. Remapping strutturale dell'albero JS dei database (A19: zero regex su JSON serializzato)
            const remapNode = (node, keyName = '', isTopLevelDb = false) => {
                if (node === null || node === undefined) return node;
                if (typeof node === 'string') {
                    if (node.includes('data-image-ref') || node.includes('data-audio-ref')) {
                        return replaceAssetRefsInHtml(node);
                    }
                    if (keyName === 'formula' || node.includes('tabella[')) {
                        return remapFormulaTitles(node);
                    }
                    return remapStringId(node);
                }
                if (Array.isArray(node)) {
                    return node.map(item => remapNode(item, keyName, false));
                }
                if (typeof node === 'object') {
                    const cloned = {};
                    Object.keys(node).forEach(k => {
                        const v = node[k];
                        if (isTopLevelDb && k === 'title' && typeof v === 'string' && !node.isPivot && !node.isLinkedView && titleMap[v]) {
                            cloned[k] = titleMap[v];
                        } else {
                            cloned[k] = remapNode(v, k, false);
                        }
                    });
                    return cloned;
                }
                return node;
            };

            const rehydratedDatabases = {};
            Object.entries(modpack.databases).forEach(([oldId, rawState]) => {
                const newId = idMap[oldId] || oldId;
                rehydratedDatabases[newId] = remapNode(JSON.parse(JSON.stringify(rawState)), '', true);
            });

            // 4. Remapping strutturale DOM e sanificazione HTML (A09 + A19)
            let safeHtml = modpack.html;
            if (typeof ExportManager !== 'undefined' && typeof ExportManager.sanitizeImportedHTML === 'function') {
                safeHtml = ExportManager.sanitizeImportedHTML(safeHtml);
            }

            const tempDiv = document.createElement('div');
            tempDiv.innerHTML = safeHtml;

            tempDiv.querySelectorAll('[id]').forEach(el => {
                const curId = el.getAttribute('id');
                if (curId) el.setAttribute('id', remapStringId(curId));
            });
            tempDiv.querySelectorAll('[data-ref-id]').forEach(el => {
                const refId = el.getAttribute('data-ref-id');
                if (refId) el.setAttribute('data-ref-id', remapStringId(refId));
            });
            tempDiv.querySelectorAll('[data-table-id]').forEach(el => {
                const tblId = el.getAttribute('data-table-id');
                if (tblId) el.setAttribute('data-table-id', remapStringId(tblId));
            });
            tempDiv.querySelectorAll('img[data-image-ref], audio[data-audio-ref]').forEach(el => {
                const attr = el.hasAttribute('data-image-ref') ? 'data-image-ref' : 'data-audio-ref';
                const ref = el.getAttribute(attr);
                if (ref && assetIdMap[ref]) {
                    el.setAttribute(attr, assetIdMap[ref]);
                } else if (ref) {
                    missingAssets.push(ref);
                }
            });
            tempDiv.querySelectorAll('a.internal-link').forEach(a => {
                const noteId = a.getAttribute('data-note-id');
                if (noteId && typeof Store !== 'undefined' && !Store.getNote(noteId)) {
                    unresolvedInternalLinks.push(a.textContent.trim() || noteId);
                }
            });

            const finalHtmlStr = tempDiv.innerHTML;

            if (!AppState.databases) AppState.databases = {};
            Object.assign(AppState.databases, rehydratedDatabases);

            const manifest = (modpack.manifest && typeof modpack.manifest === 'object') ? modpack.manifest : {};
            const newNoteId = Store.generateId();
            const now = new Date().toISOString();
            const newNote = {
                id: newNoteId,
                parentId: null,
                title: manifest.name || I18n.t('pkg_manager.imported_module_title'),
                content: finalHtmlStr,
                isMarked: false,
                expanded: true,
                createdAt: now,
                updatedAt: now,
                _isDraft: true,
                _isDirty: true
            };

            AppState.notes.push(newNote);

            if (typeof AdvancedTable !== 'undefined') {
                AdvancedTable.syncSystemPropertiesRow(newNoteId);
            }

            if (typeof UI.renderTree !== 'undefined') UI.renderTree();
            UI.selectNote(newNoteId);

            Store.triggerAutoSave(true);
            if (typeof UI.showToast !== 'undefined') UI.showToast(I18n.t('pkg_manager.install_success_toast', { title: newNote.title }), "success");

            const warnings = [];
            if (missingAssets.length > 0) {
                const uniq = Array.from(new Set(missingAssets));
                console.warn('[PackageManager] Allegati mancanti nel Modpack:', uniq);
                warnings.push(`Allegati mancanti (${uniq.length}): ${uniq.slice(0, 10).join(', ')}${uniq.length > 10 ? ', ...' : ''}`);
            }
            if (unresolvedInternalLinks.length > 0) {
                const uniq = Array.from(new Set(unresolvedInternalLinks));
                console.warn('[PackageManager] Link interni verso note assenti:', uniq);
                warnings.push(`Link interni non risolti (${uniq.length}): ${uniq.slice(0, 10).join(', ')}${uniq.length > 10 ? ', ...' : ''}`);
            }
            if (warnings.length > 0) {
                alert(`Modpack installato con avvisi:\n\n${warnings.join('\n\n')}`);
            }

        } catch (err) {
            console.error("Errore transazione V2 Modpack:", err);
            alert(I18n.t('pkg_manager.error_install', { error: err.message }));
        }
    }
};