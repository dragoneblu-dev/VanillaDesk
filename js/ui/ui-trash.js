/**
 * ui-trash.js
 * Modulo dedicato alla gestione del Cestino e alla Garbage Collection.
 * Impostazione del flag _isDirty su ripristino per consentire a saveToFile di propagare la rimozione di deletedAt.
 * Elaborazione atomica in batch per svuotamento massivo (2000+ note) senza deadlock di I/O su File System Access API.
 * FEAT PHYSICAL DELETION PROGRESS: Notifica all'utente della cancellazione fisica da disco tramite UI.ProgressModal.
 * FEAT HARD DELETE BRANCH WARNING (4A): Quantificazione esatta delle sotto-note rimosse definitivamente.
 * FEAT ORPHAN ATTACHMENTS AUDITING & PURGE: Rilevamento trasparente degli allegati orfani (immagini/audio rimossi dalle note)
 * con calcolo dimensione risparmiabile, lista espandibile dei file individuati e pulsante dedicato per la pulizia selettiva dal disco o da IndexedDB (idb_assets).
 * CLEAN I18N CALLS: Chiamate dirette a I18n.t() senza controlli ternari o stringhe di fallback duplicate.
 * FIX ESCAPE TITOLO: n.title escapato con UI.escapeHTML() nel rendering della lista cestino.
 * FIX CONTRASTO SVUOTA CESTINO: Utilizzo della classe .btn-danger per testo bianco su sfondo rosso.
 * FEAT NOTE DEPENDENCIES PREVIEW: Elenco espandibile per ogni nota cestinata con sola icona e nome degli oggetti non referenziati in altre note né da altri widget attivi (viste, pivot, relazioni, macro, automazioni).
 * FIX DATA SAFETY (#8, #9): restore ricollega automaticamente la record_note alla cella del database se ancora vuota; empty delega la pulizia allegati alla GC unificata per preservare l'Undo Stack.
 */

Object.assign(UI, {
    Trash: {
        toggleOrphansList: () => {
            const listEl = document.getElementById('trashOrphansList');
            const arrowEl = document.getElementById('trashOrphansToggleArrow');
            if (!listEl) return;

            const isHidden = listEl.style.display === 'none';
            listEl.style.display = isHidden ? 'flex' : 'none';
            if (arrowEl) {
                arrowEl.style.transform = isHidden ? 'rotate(90deg)' : 'rotate(0deg)';
            }
        },

        toggleNoteDepsList: (headerEl) => {
            if (!headerEl) return;
            const listEl = headerEl.nextElementSibling;
            const arrowEl = headerEl.querySelector('.trash-deps-toggle-arrow');
            if (!listEl) return;

            const isHidden = listEl.style.display === 'none';
            listEl.style.display = isHidden ? 'flex' : 'none';
            if (arrowEl) {
                arrowEl.style.transform = isHidden ? 'rotate(90deg)' : 'rotate(0deg)';
            }
        },

        _collectNoteDependencies: (rootNote) => {
            if (!rootNote || !rootNote.id) return [];

            const branchIds = new Set();
            const subnotes = [];
            const traverse = (parentId, isRoot) => {
                if (branchIds.has(parentId)) return;
                branchIds.add(parentId);
                if (!isRoot) {
                    const n = Store.getNote(parentId);
                    if (n) subnotes.push(n);
                }
                AppState.notes.filter(c => c.parentId === parentId).forEach(c => traverse(c.id, false));
            };
            traverse(rootNote.id, true);

            const escapeRegExp = (str) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

            const isRefUsedOutsideBranch = (ref) => {
                for (let i = 0; i < AppState.notes.length; i++) {
                    const other = AppState.notes[i];
                    if (!other || branchIds.has(other.id) || !other.content) continue;
                    if (other.content.includes(ref)) return true;
                }
                return false;
            };

            const isWidgetUsedOutsideBranch = (trueId) => {
                const idRegex = new RegExp(`\\sid=["']${escapeRegExp(trueId)}["']`);
                for (let i = 0; i < AppState.notes.length; i++) {
                    const other = AppState.notes[i];
                    if (!other || branchIds.has(other.id) || !other.content) continue;
                    if (other.content.includes(trueId) && idRegex.test(other.content)) return true;
                }
                return false;
            };

            const isDbReferencedExternally = (trueId) => {
                if (!AppState.databases) return false;
                for (const [otherId, otherState] of Object.entries(AppState.databases)) {
                    if (!otherState || otherId === trueId) continue;

                    const refsTarget =
                        (otherState.sourceTableId && otherState.sourceTableId.split('_cited_')[0] === trueId) ||
                        (Array.isArray(otherState.columns) && otherState.columns.some(c =>
                            (c.targetTableId && c.targetTableId.split('_cited_')[0] === trueId) ||
                            (c.linkedTableId && c.linkedTableId.split('_cited_')[0] === trueId)
                        )) ||
                        (Array.isArray(otherState.buttons) && otherState.buttons.some(btn =>
                            Array.isArray(btn.actionBlocks) && btn.actionBlocks.some(blk =>
                                (blk.targetDbId && blk.targetDbId !== 'THIS_ROW' && blk.targetDbId.split('_cited_')[0] === trueId) ||
                                (blk.sourceDbId && blk.sourceDbId.split('_cited_')[0] === trueId)
                            )
                        )) ||
                        (Array.isArray(otherState.automations) && otherState.automations.some(auto =>
                            Array.isArray(auto.actions) && auto.actions.some(act =>
                                act.colId === 'SYS_ACTION' && act.type === 'insert_row' && act.value && act.value.split('_cited_')[0] === trueId
                            )
                        ));

                    if (refsTarget && isWidgetUsedOutsideBranch(otherId)) return true;
                }
                return false;
            };

            const deps = [];
            const seenWidgets = new Set();
            const seenAssets = new Set();
            const widgetSel = '.adv-widget-shell, .adv-table-wrapper, .adv-journal-wrapper, .code-wrapper, .adv-action-button-wrapper, [data-widget-type]';

            subnotes.forEach(sn => {
                deps.push({
                    icon: sn.isRecordNote ? Icons.recordPage : Icons.file,
                    label: sn.title || I18n.t('editor.untitled'),
                    tooltip: ''
                });
            });

            const extractMediaFromRoot = (rootEl) => {
                if (!rootEl || !rootEl.querySelectorAll) return;
                rootEl.querySelectorAll('img[data-image-ref], audio[data-audio-ref]').forEach(mediaEl => {
                    if (mediaEl.closest && mediaEl.closest('.block-citation')) return;
                    const isImg = mediaEl.tagName === 'IMG';
                    const ref = isImg ? mediaEl.getAttribute('data-image-ref') : mediaEl.getAttribute('data-audio-ref');
                    if (!ref || seenAssets.has(ref)) return;
                    seenAssets.add(ref);
                    if (isRefUsedOutsideBranch(ref)) return;

                    let label = ref;
                    if (isImg) {
                        const rawAlt = (mediaEl.getAttribute('alt') || '').trim();
                        const isGenericAlt = !rawAlt || /^image(\.[a-z0-9]+)?$/i.test(rawAlt) || rawAlt === I18n.t('editor_core.image_label');
                        if (!isGenericAlt) label = rawAlt;
                    } else {
                        const audWrap = mediaEl.closest ? mediaEl.closest('.widget-type-audio') : null;
                        const titleEl = audWrap ? audWrap.querySelector('.adv-table-title') : null;
                        const trackTitle = titleEl ? titleEl.textContent.trim() : '';
                        if (trackTitle) label = trackTitle;
                    }

                    deps.push({
                        icon: isImg ? Icons.image : Icons.play,
                        label: label,
                        tooltip: label !== ref ? ref : ''
                    });
                });
            };

            const allBranchNotes = [rootNote, ...subnotes];
            allBranchNotes.forEach(bn => {
                if (!bn || !bn.content) return;
                const temp = document.createElement('div');
                temp.innerHTML = bn.content;

                temp.querySelectorAll(widgetSel).forEach(el => {
                    if (el.closest && el.closest('.block-citation')) return;
                    if (!el.id || el.id.includes('_cited_')) return;

                    const trueId = el.id.split('_cited_')[0];
                    if (!trueId || trueId === 'SYS_PROPERTIES_DB' || seenWidgets.has(trueId)) return;

                    let wType = el.getAttribute('data-widget-type') || '';
                    if (!wType) {
                        if (el.classList.contains('adv-journal-wrapper') || trueId.includes('adv_journal_')) wType = 'journal';
                        else if (el.classList.contains('code-wrapper') || trueId.includes('adv_code_')) wType = 'code';
                        else if (el.classList.contains('adv-action-button-wrapper') || trueId.includes('adv_btnbar_')) wType = 'buttonbar';
                        else if (el.classList.contains('widget-type-columns') || trueId.includes('adv_cols_')) wType = 'columns';
                        else if (el.classList.contains('simple-table-wrapper')) wType = 'simple-table';
                        else if (el.classList.contains('widget-type-audio')) wType = 'audio';
                        else if (el.classList.contains('widget-type-video')) wType = 'video';
                        else if (el.classList.contains('block-citation')) wType = 'citation';
                        else if (el.classList.contains('adv-table-wrapper') || trueId.includes('adv_tbl_')) wType = 'database';
                    }

                    const state = AppState.databases ? AppState.databases[trueId] : null;

                    if (wType === 'columns') {
                        seenWidgets.add(trueId);
                        if (state && Array.isArray(state.contents)) {
                            const colTemp = document.createElement('div');
                            state.contents.forEach(cHtml => {
                                if (cHtml) {
                                    colTemp.innerHTML = cHtml;
                                    extractMediaFromRoot(colTemp);
                                }
                            });
                        }
                        return;
                    }

                    if (wType === 'simple-table' || wType === 'video' || wType === 'citation' || wType === 'audio') return;
                    if (!state) return;

                    seenWidgets.add(trueId);
                    if (isWidgetUsedOutsideBranch(trueId) || isDbReferencedExternally(trueId)) return;

                    if (wType === 'journal') {
                        deps.push({
                            icon: Icons.journal,
                            label: state.title || I18n.t('journal.default_title'),
                            tooltip: ''
                        });
                    } else if (wType === 'code') {
                        deps.push({
                            icon: Icons.code,
                            label: state.title || I18n.t('code_widget.default_title'),
                            tooltip: ''
                        });
                    } else if (wType === 'buttonbar') {
                        const btnLabels = Array.isArray(state.buttons)
                            ? state.buttons.map(b => b.label || I18n.t('template_preview.button')).filter(Boolean)
                            : [];
                        deps.push({
                            icon: Icons.lightning,
                            label: btnLabels.length > 0 ? btnLabels.join(', ') : I18n.t('tree_db.button_bar'),
                            tooltip: ''
                        });
                    } else if (state.isPivot) {
                        const isChart = !!(state.chartConfig && state.chartConfig.visible);
                        deps.push({
                            icon: Icons.tablePivot,
                            label: state.title || (isChart ? I18n.t('adv_pivot.chart_label') : I18n.t('tree_db.view_pivot')),
                            tooltip: ''
                        });
                    } else if (state.isLinkedView) {
                        deps.push({
                            icon: Icons.link,
                            label: state.title || I18n.t('tree_db.view_fallback'),
                            tooltip: ''
                        });
                    } else {
                        deps.push({
                            icon: Icons.tableDatabase,
                            label: state.title || I18n.t('editor.database'),
                            tooltip: ''
                        });
                    }
                });

                extractMediaFromRoot(temp);
            });

            return deps;
        },

        open: async () => {
            const deletedNotes = AppState.notes.filter(n => n.deletedAt).sort((a, b) => b.deletedAt - a.deletedAt);

            // Audit degli allegati orfani su disco (assets/) o in IndexedDB (idb_assets)
            let orphanStats = { count: 0, formattedSize: '0 Bytes', files: [] };
            if ((AppState.workspaceHandle || AppState.storageMode === 'idb') && typeof Store.getOrphanedAssets === 'function') {
                orphanStats = await Store.getOrphanedAssets();
            }

            let bodyHTML = `<div style="display:flex; flex-direction:column; height:100%; min-height:0;">`;

            bodyHTML += `
                <div class="ui-info-banner" style="flex-shrink:0;">
                    ${I18n.t('trash.banner_info')}
                </div>
            `;

            // Sezione dedicata agli allegati orfani presenti nella cartella assets/ o in idb_assets
            if (orphanStats.count > 0) {
                const titleOrphans = I18n.t('trash.orphans_title', { count: orphanStats.count });
                const descOrphans = I18n.t('trash.orphans_desc', { size: orphanStats.formattedSize });
                const btnOrphans = I18n.t('trash.btn_clean_orphans');

                let filesListHTML = '';
                (orphanStats.files || []).forEach(f => {
                    const fileIcon = f.type === 'aud' ? Icons.play : Icons.image;
                    const fileSize = typeof UI._formatBytes === 'function'
                        ? UI._formatBytes(f.size || 0)
                        : `${Math.round((f.size || 0) / 1024)} KB`;

                    filesListHTML += `
                        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; padding:4px 6px; border-radius:4px; background:var(--bg-color); border:1px solid var(--border-color); font-size:0.76rem;">
                            <div style="display:flex; align-items:center; gap:6px; min-width:0; flex:1;">
                                <span style="color:var(--accent-color); display:inline-flex; flex-shrink:0;">${fileIcon}</span>
                                <span style="font-family:monospace; color:var(--text-primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;" title="${UI.escapeHTML(f.name)}">${UI.escapeHTML(f.name)}</span>
                            </div>
                            <span style="color:var(--text-secondary); font-family:monospace; font-size:0.72rem; flex-shrink:0;">${fileSize}</span>
                        </div>
                    `;
                });

                bodyHTML += `
                    <div style="background: var(--accent-soft-bg); border: 1px solid var(--accent-soft-border); border-radius: 6px; margin-bottom: 15px; flex-shrink: 0; overflow: hidden; box-sizing: border-box;">
                        <div style="padding: 12px 14px; display: flex; justify-content: space-between; align-items: center; gap: 10px; cursor: pointer; user-select: none;" onclick="UI.Trash.toggleOrphansList()">
                            <div style="display: flex; align-items: center; gap: 8px; min-width: 0;">
                                <span id="trashOrphansToggleArrow" style="display: inline-flex; color: var(--text-secondary); transition: transform 0.2s ease; flex-shrink: 0;">${Icons.chevronRight}</span>
                                <div>
                                    <div style="font-weight: bold; font-size: 0.85rem; color: var(--text-primary); display: flex; align-items: center; gap: 6px;">
                                        <span>📦</span> <span>${titleOrphans}</span>
                                    </div>
                                    <div style="font-size: 0.78rem; color: var(--text-secondary); margin-top: 2px;">
                                        ${descOrphans}
                                    </div>
                                </div>
                            </div>
                            <button class="btn" style="padding: 5px 12px; font-size: 0.8rem; border-color: var(--border-color); color: var(--text-primary); cursor: pointer; flex-shrink: 0;" onclick="event.stopPropagation(); UI.Trash.cleanOrphanAttachments()">
                                ${btnOrphans}
                            </button>
                        </div>
                        <div id="trashOrphansList" class="adv-scroll-container" style="display: none; flex-direction: column; gap: 4px; max-height: 180px; overflow-y: auto; padding: 8px 14px 10px 14px; border-top: 1px dashed var(--accent-soft-border);">
                            ${filesListHTML}
                        </div>
                    </div>
                `;
            }

            if (deletedNotes.length === 0 && orphanStats.count === 0) {
                bodyHTML += `<div class="ui-empty-state" style="flex:1; display:flex; align-items:center; justify-content:center;">${I18n.t('trash.empty_state')}</div>`;
            } else if (deletedNotes.length === 0 && orphanStats.count > 0) {
                bodyHTML += `<div class="ui-empty-state" style="flex:1; display:flex; align-items:center; justify-content:center; padding: 20px; font-size: 0.85rem; color: var(--text-secondary);">${I18n.t('trash.empty_state')}</div>`;
            } else {
                bodyHTML += `<div class="ui-list-container adv-scroll-container" style="flex:1; min-height:0; max-height:none; overflow-y:auto;">`;
                deletedNotes.forEach(n => {
                    const dateStr = new Date(n.deletedAt).toLocaleDateString('it-IT') + ' ' + new Date(n.deletedAt).toLocaleTimeString('it-IT', {hour:'2-digit', minute:'2-digit'});
                    const deletedLabel = I18n.t('trash.deleted_at', { date: dateStr });
                    const deps = UI.Trash._collectNoteDependencies(n);

                    if (deps.length > 0) {
                        const depsSummary = deps.length === 1
                            ? I18n.t('trash.deps_summary_single')
                            : I18n.t('trash.deps_summary_plural', { count: deps.length });

                        let depsItemsHTML = '';
                        deps.forEach(d => {
                            const titleAttr = d.tooltip ? ` title="${UI.escapeHTML(d.tooltip)}"` : '';
                            depsItemsHTML += `
                                <div style="display:flex; align-items:center; gap:6px; padding:4px 6px; border-radius:4px; background:var(--bg-color); border:1px solid var(--border-color); font-size:0.76rem;">
                                    <span style="color:var(--accent-color); display:inline-flex; flex-shrink:0;">${d.icon}</span>
                                    <span style="color:var(--text-primary); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"${titleAttr}>${UI.escapeHTML(d.label)}</span>
                                </div>
                            `;
                        });

                        bodyHTML += `
                            <div class="ui-list-item" style="flex-direction:column; align-items:stretch; gap:8px;">
                                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; width:100%;">
                                    <div class="ui-list-item-content">
                                        <div class="ui-list-item-title">
                                            <span style="opacity:0.7; display:inline-flex;">${Icons.file}</span> ${UI.escapeHTML(n.title || I18n.t('editor.untitled'))}
                                        </div>
                                        <div class="ui-list-item-subtitle">${deletedLabel}</div>
                                    </div>
                                    <div class="ui-list-item-actions">
                                        <button class="btn" style="padding:4px 8px; font-size:0.8rem;" onclick="UI.Trash.restore('${n.id}')">
                                            <span style="margin-right:4px; display:inline-flex; align-items:center;">${Icons.restore}</span> ${I18n.t('trash.restore_btn')}
                                        </button>
                                        <button class="adv-icon-btn danger" style="padding:4px 8px; background:rgba(239,68,68,0.1);" onclick="UI.Trash.hardDelete('${n.id}')" data-tooltip="${I18n.t('trash.delete_forever_btn')}">${Icons.close}</button>
                                    </div>
                                </div>
                                <div style="background: var(--accent-soft-bg); border: 1px solid var(--accent-soft-border); border-radius: 6px; overflow: hidden;">
                                    <div style="padding: 5px 10px; display: flex; align-items: center; gap: 6px; cursor: pointer; user-select: none; font-size: 0.76rem; color: var(--text-secondary);" onclick="UI.Trash.toggleNoteDepsList(this)">
                                        <span class="trash-deps-toggle-arrow" style="display: inline-flex; color: var(--text-secondary); transition: transform 0.2s ease; flex-shrink: 0;">${Icons.chevronRight}</span>
                                        <span style="font-weight: 600; color: var(--text-primary);">${depsSummary}</span>
                                    </div>
                                    <div class="adv-scroll-container" style="display: none; flex-direction: column; gap: 4px; max-height: 160px; overflow-y: auto; padding: 6px 10px 8px 10px; border-top: 1px dashed var(--accent-soft-border);">
                                        ${depsItemsHTML}
                                    </div>
                                </div>
                            </div>
                        `;
                    } else {
                        bodyHTML += `
                            <div class="ui-list-item">
                                <div class="ui-list-item-content">
                                    <div class="ui-list-item-title">
                                        <span style="opacity:0.7; display:inline-flex;">${Icons.file}</span> ${UI.escapeHTML(n.title || I18n.t('editor.untitled'))}
                                    </div>
                                    <div class="ui-list-item-subtitle">${deletedLabel}</div>
                                </div>
                                <div class="ui-list-item-actions">
                                    <button class="btn" style="padding:4px 8px; font-size:0.8rem;" onclick="UI.Trash.restore('${n.id}')">
                                        <span style="margin-right:4px; display:inline-flex; align-items:center;">${Icons.restore}</span> ${I18n.t('trash.restore_btn')}
                                    </button>
                                    <button class="adv-icon-btn danger" style="padding:4px 8px; background:rgba(239,68,68,0.1);" onclick="UI.Trash.hardDelete('${n.id}')" data-tooltip="${I18n.t('trash.delete_forever_btn')}">${Icons.close}</button>
                                </div>
                            </div>
                        `;
                    }
                });
                bodyHTML += `</div>`;
            }

            bodyHTML += `</div>`;

            const canEmpty = deletedNotes.length > 0 || orphanStats.count > 0;
            const footerHTML = canEmpty ? `
                <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.close')}</button>
                <button class="btn btn-danger" onclick="UI.Trash.empty()"><span style="margin-right:5px; display:inline-flex; align-items:center;">${Icons.trash}</span> ${I18n.t('trash.empty_trash_btn')}</button>
            ` : `<button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.close')}</button>`;

            UI.openDrawer(`<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.trash} ${I18n.t('trash.title')}</span>`, bodyHTML, footerHTML);
        },

        cleanOrphanAttachments: async () => {
            const confirmMsg = I18n.t('trash.confirm_clean_orphans');
            if (!confirm(confirmMsg)) return;

            const deletedCount = await Store.deleteOrphanedAssets();
            if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
                const toastMsg = I18n.t('trash.toast_orphans_cleaned', { count: deletedCount });
                UI.showToast(toastMsg, "success");
            }
            UI.Trash.open();
        },

        restore: (id) => {
            const note = Store.getNote(id);
            if (!note) return;
            
            delete note.deletedAt;
            note._isDirty = true;
            
            const parent = Store.getNote(note.parentId);
            if (!parent || parent.deletedAt) {
                note.parentId = null;
            }

            if (note.isRecordNote && note.linkedTableId && note.linkedRowId && typeof AdvancedTable !== 'undefined') {
                const realTableId = AdvancedTable._resolveSourceId(note.linkedTableId);
                const dbState = AdvancedTable.getState(realTableId);
                if (dbState && Array.isArray(dbState.rows) && Array.isArray(dbState.columns)) {
                    const row = dbState.rows.find(r => r && r.id === note.linkedRowId);
                    if (row && row.cells) {
                        const targetCol = (note.linkedColId && dbState.columns.find(c => c.id === note.linkedColId && c.type === 'record_note'))
                            || dbState.columns.find(c => c.type === 'record_note' && !row.cells[c.id]);
                        if (targetCol && (!row.cells[targetCol.id] || row.cells[targetCol.id] === note.id)) {
                            row.cells[targetCol.id] = note.id;
                            AdvancedTable.setState(realTableId, dbState);
                            AdvancedTable.updateDependentViews(realTableId);
                        }
                    }
                }
                delete note.linkedColId;
            }

            if (typeof Store !== 'undefined') Store.triggerAutoSave();
            if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree();
            UI.Trash.open();
            UI.showToast(I18n.t('trash.restore_toast', { title: note.title || I18n.t('editor.untitled') }), "success");
        },

        hardDelete: async (id, force = false) => {
            const note = Store.getNote(id);
            const subnotes = [];
            const traverse = (pId) => {
                const ch = AppState.notes.filter(c => c.parentId === pId);
                ch.forEach(c => { subnotes.push(c); traverse(c.id); });
            };
            if (note) traverse(id);
            const count = subnotes.length;

            const msg = count > 0 
                ? I18n.t('trash.confirm_hard_delete_branch', { count: count + 1, subnotes: count })
                : I18n.t('trash.confirm_hard_delete');

            if (!force && !confirm(msg)) return;
            
            await UI.Trash.forceHardDeleteRecursive(id);
            if (!force) UI.Trash.open(); 
        },

        forceHardDeleteRecursive: async (id) => {
            if (!id) return;
            const toDelete = new Set();
            const traverse = (parentId) => {
                toDelete.add(parentId);
                AppState.notes.filter(c => c.parentId === parentId).forEach(c => traverse(c.id));
            };
            traverse(id);

            const count = toDelete.size;
            AppState.notes = AppState.notes.filter(n => !toDelete.has(n.id));
            
            if (typeof AdvancedTable !== 'undefined') {
                toDelete.forEach(noteId => AdvancedTable.deleteSystemPropertiesRow(noteId));
            }

            if (typeof Editor !== 'undefined' && Editor.cleanOrphanedCaches) {
                Editor.cleanOrphanedCaches();
            }

            // Segnalazione atomica per Garbage Collection fisica coordinata da saveToFile o saveToIndexedDB
            if (typeof Store !== 'undefined') {
                Store.markNeedsPhysicalGC();
                
                const showModal = count > 3 && AppState.workspaceHandle;
                if (showModal) {
                    UI.ProgressModal.show(
                        I18n.t('progress.deleting_files'),
                        I18n.t('progress.do_not_close'),
                        0,
                        count
                    );
                }

                try {
                    await Store.saveToFile((p) => {
                        if (showModal) {
                            UI.ProgressModal.update(p.message, p.current, p.total);
                        }
                    });
                } finally {
                    if (showModal) {
                        UI.ProgressModal.hide();
                    }
                }
            }
        },

        empty: async () => {
            if (!confirm(I18n.t('trash.confirm_empty'))) return;

            const trashedNotes = AppState.notes.filter(n => n.deletedAt);

            // 1. Raccoglie in un unico set atomico tutti gli ID di note da eliminare
            const toDelete = new Set();
            const traverse = (parentId) => {
                toDelete.add(parentId);
                AppState.notes.filter(c => c.parentId === parentId).forEach(c => traverse(c.id));
            };
            trashedNotes.forEach(n => traverse(n.id));

            const totalCount = toDelete.size;

            // 2. Eliminazione atomica in RAM delle note
            AppState.notes = AppState.notes.filter(n => !toDelete.has(n.id));

            // 3. Rimozione dei riferimenti dal database di sistema delle proprietà
            if (typeof AdvancedTable !== 'undefined') {
                toDelete.forEach(noteId => AdvancedTable.deleteSystemPropertiesRow(noteId));
            }

            // 4. Pulizia centralizzata delle cache RAM
            if (typeof Editor !== 'undefined' && Editor.cleanOrphanedCaches) {
                Editor.cleanOrphanedCaches();
            }

            // 5. Esecuzione coordinata della rimozione fisica (note, DB e allegati orfani) preservando l'Undo Stack
            if (typeof Store !== 'undefined') {
                Store.markNeedsPhysicalGC();
                
                const showModal = totalCount > 3 && AppState.workspaceHandle;
                if (showModal) {
                    UI.ProgressModal.show(
                        I18n.t('progress.deleting_files'),
                        I18n.t('progress.do_not_close'),
                        0,
                        totalCount
                    );
                }

                try {
                    await Store.saveToFile((p) => {
                        if (showModal) {
                            UI.ProgressModal.update(p.message, p.current, p.total);
                        }
                    });
                } finally {
                    if (showModal) {
                        UI.ProgressModal.hide();
                    }
                }
            }

            if (typeof UI.renderTree !== 'undefined') UI.renderTree();
            UI.Trash.open();
            
            if (typeof UI.showToast !== 'undefined') {
                UI.showToast(I18n.t('progress.completed'), "success");
            }
        }
    }
});