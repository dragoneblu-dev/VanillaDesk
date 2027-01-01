/**
 * ui-notes-utils.js
 * Sottomodulo di UI.
 * Funzioni di supporto, formattazione, Breadcrumb e segnalibri della Nota (Utilities).
 * Integrazione del badge Cestino nel breadcrumb per le note eliminate e marcatura dirty su toggle preferiti.
 * Aggiunta voce "Modifica Sorgente HTML..." nel menu contestuale della nota.
 * Calcolo e rendering pillole [N] per Proprietà (🏷️) e Backlinks (ℹ️).
 * Voci di menu contestuali per mostrare/nascondere le proprietà in cima alla pagina.
 * Gestione e sincronizzazione del controllo ortografico (spellcheck) attivabile/disattivabile per singola nota.
 * Menu contestuale rapido sul click destro dei nodi nota nella sidebar (openTreeNoteMenu), con voce "Vai al segnalibro corrente" se presente.
 * FIX FALSE POSITIVE BOOKMARK CHECK: openTreeNoteMenu() usa Editor.hasBookmarkInHTML() al posto di includes('adv-bookmark-marker') sulle note non aperte.
 */

Object.assign(UI, {

    focusAndPulseElement: (targetEl, { duration = 800, behavior = 'smooth', block = 'center', spread = 30, trackLast = false } = {}) => {
        if (!targetEl) return;

        if (trackLast && UI._lastHighlightedWidget && UI._lastHighlightedWidget !== targetEl && document.body.contains(UI._lastHighlightedWidget)) {
            UI._lastHighlightedWidget.style.boxShadow = '';
            UI._lastHighlightedWidget.style.transition = '';
        }

        let curr = targetEl.parentElement;
        while (curr && curr.id !== 'noteContent') {
            if (curr.classList && curr.classList.contains('collapsed')) {
                curr.classList.remove('collapsed');
            }
            curr = curr.parentElement;
        }

        targetEl.scrollIntoView({ behavior, block });

        const fadeMs = duration >= 1000 ? 400 : 600;
        targetEl.style.transition = `box-shadow ${fadeMs / 1000}s ease`;
        targetEl.style.boxShadow = `0 0 0 4px var(--marked-border), 0 0 ${spread}px var(--marked-border)`;

        if (trackLast) {
            UI._lastHighlightedWidget = targetEl;
        }

        setTimeout(() => {
            if (!document.body.contains(targetEl)) return;
            if (trackLast && UI._lastHighlightedWidget !== targetEl) return;
            targetEl.style.boxShadow = '';
            if (trackLast) UI._lastHighlightedWidget = null;
            setTimeout(() => {
                if (document.body.contains(targetEl)) targetEl.style.transition = '';
            }, fadeMs);
        }, duration);
    },

    applyNoteSpellcheck: (note) => {
        const contentEl = document.getElementById('noteContent');
        const titleInput = document.getElementById('noteTitle');
        const isSpellcheckDisabled = note ? note.disableSpellcheck === true : false;
        const val = isSpellcheckDisabled ? 'false' : 'true';
        if (contentEl) contentEl.setAttribute('spellcheck', val);
        if (titleInput) titleInput.setAttribute('spellcheck', val);
    },

    checkAndUpdatePropertiesIcon: (noteId) => {
        const btn = document.getElementById('btnNoteProperties');
        if (!btn) return;
        
        const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
        let count = 0;
        
        if (propsDb && propsDb.rows && noteId) {
            const sysRow = propsDb.rows.find(r => r.cells && r.cells['sys_c_note'] === noteId);
            if (sysRow && propsDb.columns) {
                for (const col of propsDb.columns) {
                    if (col.id === 'sys_c_note') continue;
                    const val = sysRow.cells[col.id];
                    
                    if (val === true) count++;
                    else if (Array.isArray(val) && val.length > 0) count++;
                    else if (typeof val === 'string' && val.trim() !== '') count++;
                    else if (typeof val === 'number') count++;
                    else if (typeof val === 'object' && val !== null && (val.start || val.end)) count++;
                }
            }
        }

        // Rimuove eventuale vecchio badge residuo
        const oldBadge = btn.querySelector('.header-counter-badge');
        if (oldBadge) oldBadge.remove();

        if (count > 0) {
            btn.classList.add('active');
            btn.title = I18n.t('toolbar.page_properties_count', { count });
            const badge = document.createElement('span');
            badge.className = 'header-counter-badge';
            badge.textContent = count;
            btn.appendChild(badge);
        } else {
            btn.classList.remove('active');
            btn.title = I18n.t('toolbar.page_properties');
        }
    },

    updateNoteInfoIcon: (noteId) => {
        const btn = document.getElementById('btnNoteInfo');
        if (!btn) return;

        // Rimuove eventuale badge precedente
        const oldBadge = btn.querySelector('.header-counter-badge');
        if (oldBadge) oldBadge.remove();

        if (!noteId || !AppState.notes) {
            btn.classList.remove('active');
            btn.title = I18n.t('toolbar.page_info');
            return;
        }

        // Calcolo rapido eseguito solo all'apertura della nota (zero carico durante la digitazione)
        const noteIdStr = `data-note-id="${noteId}"`;
        const refNoteStr = `data-ref-note="${noteId}"`;
        let backlinkCount = 0;

        for (let i = 0; i < AppState.notes.length; i++) {
            const n = AppState.notes[i];
            if (n.deletedAt || n.id === noteId) continue;
            if (n.content && (n.content.includes(noteIdStr) || n.content.includes(refNoteStr))) {
                backlinkCount++;
            }
        }

        if (backlinkCount > 0) {
            btn.classList.add('active');
            btn.title = I18n.t('toolbar.page_info_count', { count: backlinkCount });
            const badge = document.createElement('span');
            badge.className = 'header-counter-badge';
            badge.textContent = backlinkCount;
            btn.appendChild(badge);
        } else {
            btn.classList.remove('active');
            btn.title = I18n.t('toolbar.page_info');
        }
    },

    openTreeNoteMenu: (e, anchorId, noteId) => {
        if (e) {
            e.preventDefault();
            e.stopPropagation();
        }
        const note = Store.getNote(noteId);
        if (!note || note.deletedAt) return;

        const liveEditor = note.id === AppState.currentNoteId ? document.getElementById('noteContent') : null;
        const hasBookmark = liveEditor
            ? !!liveEditor.querySelector('.adv-bookmark-marker')
            : ((typeof Editor !== 'undefined' && typeof Editor.hasBookmarkInHTML === 'function')
                ? Editor.hasBookmarkInHTML(note.content)
                : !!(note.content && /<span\b[^>]*\bclass=["'](?:[^"']*\s)?adv-bookmark-marker(?:\s[^"']*)?["']/i.test(note.content)));

        const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';
        const items = [
            {
                icon: Icons.plus || '+',
                label: I18n.t('editor_alerts.tree_add_subnote'),
                onClick: () => {
                    note.expanded = true;
                    UI.addNote(note.id);
                }
            },
            ...(hasBookmark ? [{
                icon: Icons.bookmark,
                label: I18n.t('bookmarks.menu_go_to_bookmark'),
                onClick: () => {
                    if (AppState.currentNoteId === note.id) {
                        UI._scrollToNoteBookmark(document.getElementById('noteContent'), true);
                    } else {
                        UI._pendingGoToBookmarkNoteId = note.id;
                        UI.selectNote(note.id);
                    }
                }
            }] : []),
            {
                icon: note.isMarked ? Icons.starFilled : Icons.starEmpty,
                label: I18n.t('toolbar.favorite') + (note.isMarked ? chk : ''),
                onClick: () => UI.toggleMark(note.id)
            },
            {
                icon: Icons.tag,
                label: I18n.t('toolbar.page_properties'),
                onClick: () => {
                    if (typeof AdvancedTable !== 'undefined') {
                        AdvancedTable.openRecordView('SYS_PROPERTIES_DB', 'sys_r_' + note.id);
                    }
                }
            },
            {
                icon: Icons.info,
                label: I18n.t('toolbar.page_info'),
                onClick: () => UI.openNoteInfoPanel(note.id)
            },
            { type: 'divider' },
            {
                icon: Icons.trash,
                label: I18n.t('notes_utils.menu_move_trash'),
                danger: true,
                onClick: () => UI.deleteNote(note.id)
            }
        ];

        const targetAnchor = (e && typeof e.clientX === 'number' && typeof e.clientY === 'number')
            ? { x: e.clientX, y: e.clientY }
            : anchorId;
        UI.Menu.buildContextMenu(targetAnchor, items);
    },

    openNoteOptionsMenu: (e, anchorId) => {
        if(e) e.stopPropagation();
        
        const currentNote = Store.getNote(AppState.currentNoteId);
        const isTrashed = currentNote && currentNote.deletedAt;

        const items = [];

        if (isTrashed) {
            items.push({
                icon: Icons.restore,
                label: I18n.t('notes_utils.menu_restore_trash'),
                onClick: () => UI.restoreNoteFromBanner(AppState.currentNoteId)
            });
            items.push({ type: 'divider' });
            items.push({
                icon: Icons.trash,
                label: I18n.t('notes_utils.menu_hard_delete'),
                danger: true,
                onClick: () => {
                    if (confirm(I18n.t('notes_utils.confirm_hard_delete'))) {
                        UI.Trash.hardDelete(AppState.currentNoteId, true);
                        UI.goHome();
                    }
                }
            });
        } else {
            // GESTIONE INDIPENDENTE DEI DUE SET DI PROPRIETÀ IN CIMA ALLA PAGINA
            if (currentNote && currentNote.isRecordNote && currentNote.linkedTableId) {
                const realTableId = typeof AdvancedTable !== 'undefined' ? AdvancedTable._resolveSourceId(currentNote.linkedTableId) : currentNote.linkedTableId;
                const dbState = typeof AdvancedTable !== 'undefined' ? AdvancedTable.getState(realTableId) : null;
                
                const isRecordFieldsEnabled = dbState ? dbState.showHeaderRecordFields !== false : true;
                const chkRecord = isRecordFieldsEnabled ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '';

                const isPagePropsEnabled = dbState ? dbState.showHeaderPageProps === true : false;
                const chkProps = isPagePropsEnabled ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '';

                const labelRecordFields = I18n.t('notes_utils.menu_header_record_fields');
                const labelPageProps = I18n.t('notes_utils.menu_header_page_props');

                items.push({
                    icon: Icons.tableDatabase,
                    label: labelRecordFields + chkRecord,
                    onClick: () => {
                        if (dbState) {
                            dbState.showHeaderRecordFields = !isRecordFieldsEnabled;
                            AdvancedTable.setState(realTableId, dbState);
                            Store.triggerAutoSave();
                            if (typeof UI.renderPageHeaderProperties === 'function') {
                                UI.renderPageHeaderProperties(currentNote);
                            }
                        }
                    }
                });

                items.push({
                    icon: Icons.tag,
                    label: labelPageProps + chkProps,
                    onClick: () => {
                        if (dbState) {
                            dbState.showHeaderPageProps = !isPagePropsEnabled;
                            AdvancedTable.setState(realTableId, dbState);
                            Store.triggerAutoSave();
                            if (typeof UI.renderPageHeaderProperties === 'function') {
                                UI.renderPageHeaderProperties(currentNote);
                            }
                        }
                    }
                });

                items.push({ type: 'divider' });
            } else if (currentNote) {
                // Per le note libere standard
                const propsDb = AppState.databases && AppState.databases['SYS_PROPERTIES_DB'];
                const isPropsEnabled = propsDb ? propsDb.showHeaderOnNotes === true : false;
                const chk = isPropsEnabled ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '';
                const labelPageProps = I18n.t('notes_utils.menu_header_page_props');

                items.push({
                    icon: Icons.tag,
                    label: labelPageProps + chk,
                    onClick: () => {
                        if (propsDb) {
                            propsDb.showHeaderOnNotes = !isPropsEnabled;
                            AdvancedTable.setState('SYS_PROPERTIES_DB', propsDb);
                            Store.triggerAutoSave();
                            if (typeof UI.renderPageHeaderProperties === 'function') {
                                UI.renderPageHeaderProperties(currentNote);
                            }
                        }
                    }
                });

                items.push({ type: 'divider' });
            }

            // CONTROLLO ORTOGRAFICO (SPELLCHECK) PER LA NOTA CORRENTE
            const isSpellcheckActive = currentNote ? currentNote.disableSpellcheck !== true : true;
            const chkSpellcheck = isSpellcheckActive ? ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>' : '';
            const labelSpellcheck = I18n.t('notes_utils.menu_spellcheck');

            items.push({
                icon: '<span style="font-family:sans-serif; font-weight:bold; font-size:0.80rem; text-decoration:underline wavy var(--accent-color); display:inline-flex; align-items:center;">Ab</span>',
                label: labelSpellcheck + chkSpellcheck,
                onClick: () => {
                    if (currentNote) {
                        currentNote.disableSpellcheck = isSpellcheckActive;
                        currentNote._isDirty = true;
                        UI.applyNoteSpellcheck(currentNote);
                        Store.triggerAutoSave();
                    }
                }
            });

            items.push({ type: 'divider' });

            items.push({ icon: Icons.save, label: I18n.t('notes_utils.menu_save_template'), onClick: () => TemplateManager.saveCurrentNoteAsTemplate() });
            items.push({ icon: Icons.tableSimple, label: I18n.t('notes_utils.menu_manage_templates'), onClick: () => TemplateManager.openManager() });
            items.push({ type: 'divider' });
            items.push({
                icon: typeof Icons !== 'undefined' ? Icons.code : '</>',
                label: I18n.t('notes_utils.menu_raw_html'),
                onClick: () => {
                    if (typeof Editor !== 'undefined' && typeof Editor.openRawHtmlEditor === 'function') {
                        Editor.openRawHtmlEditor();
                    }
                }
            });
            items.push({ type: 'divider' });
            items.push({ icon: Icons.download, label: I18n.t('notes_utils.menu_export_modpack'), onClick: () => PackageManager.exportNoteAsModpack(AppState.currentNoteId) });
            items.push({ type: 'divider' });
            items.push({ icon: Icons.trash, label: I18n.t('notes_utils.menu_move_trash'), danger: true, onClick: () => UI.deleteCurrentNote() });
        }

        UI.Menu.buildContextMenu(anchorId, items);
    },

    toggleMark: (targetNoteId = null) => {
        const id = targetNoteId || AppState.currentNoteId;
        if (!id) return;
        const note = Store.getNote(id);
        if (!note || note.deletedAt) return;

        note.isMarked = !note.isMarked;
        note._isDirty = true;
        
        if (id === AppState.currentNoteId) {
            UI.updateMarkBtn(note.isMarked);
        }
        if (typeof UI.renderTree !== 'undefined') UI.renderTree();
        if (typeof Store !== 'undefined') Store.triggerAutoSave();
    },

    updateMarkBtn: (active) => {
        const btn = document.getElementById('markBtn');
        if (!btn) return;
        btn.innerHTML = active ? Icons.starFilled : Icons.starEmpty;
        if (active) {
            btn.classList.add('active');
        } else {
            btn.classList.remove('active');
        }
    },

    updateBreadcrumb: (note) => {
        const bc = document.getElementById('breadcrumb');
        if (!bc) return;

        const pathItems = [];
        const visitedNotes = new Set();
        const visitedDbs = new Set();

        let curr = note;
        let isFirst = true;

        while (curr) {
            if (!isFirst) {
                pathItems.unshift({
                    kind: 'note',
                    id: curr.id,
                    title: curr.title || I18n.t('editor.untitled'),
                    deletedAt: !!curr.deletedAt
                });
            }
            isFirst = false;

            if (curr.isRecordNote && curr.linkedTableId && curr.linkedTableId !== 'SYS_PROPERTIES_DB') {
                const rawDbId = curr.linkedTableId;
                const realDbId = (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable._resolveSourceId === 'function')
                    ? AdvancedTable._resolveSourceId(rawDbId)
                    : rawDbId.split('_cited_')[0];

                if (visitedDbs.has(realDbId)) break;
                visitedDbs.add(realDbId);

                const dbState = AppState.databases ? (AppState.databases[rawDbId] || AppState.databases[realDbId]) : null;
                const dbTitle = (dbState && dbState.title) ? dbState.title : I18n.t('editor.database');

                pathItems.unshift({
                    kind: 'db',
                    id: rawDbId,
                    rowId: curr.linkedRowId || '',
                    title: dbTitle
                });

                const hostRegex = new RegExp(`\\sid=["']${realDbId}["']`);
                const hostNote = (AppState.notes || []).find(n =>
                    !n.deletedAt && !visitedNotes.has(n.id) && n.content && n.content.includes(realDbId) && hostRegex.test(n.content)
                );

                if (hostNote) {
                    visitedNotes.add(hostNote.id);
                    curr = hostNote;
                    continue;
                }
                break;
            }

            if (curr.parentId && !visitedNotes.has(curr.parentId)) {
                visitedNotes.add(curr.parentId);
                curr = Store.getNote(curr.parentId);
            } else {
                curr = null;
            }
        }

        const segments = [];

        if (note && note.deletedAt) {
            segments.push(`<span style="background: rgba(239, 68, 68, 0.1); color: var(--danger-color); padding: 1px 6px; border-radius: 4px; font-weight: bold; font-size: 0.75rem; display: inline-flex; align-items: center; gap: 4px;">${Icons.trash} ${I18n.t('notes_utils.breadcrumb_trash')}</span>`);
        }

        const MAX_SEGMENT_LEN = 30;
        pathItems.forEach(item => {
            const fullTitle = item.title;
            const isTruncated = fullTitle.length > MAX_SEGMENT_LEN;
            const displayTitle = isTruncated ? fullTitle.slice(0, MAX_SEGMENT_LEN) + '...' : fullTitle;
            const safeDisplay = UI.escapeHTML(displayTitle);
            const tooltipAttr = isTruncated ? ` data-tooltip="${UI.escapeHTML(fullTitle)}"` : '';

            if (item.kind === 'db') {
                const safeDbId = UI.escapeHTML(item.id);
                const safeRowId = UI.escapeHTML(item.rowId);
                segments.push(`<span style="cursor:pointer; color:var(--accent-color); display:inline-flex; align-items:center; gap:3px;"${tooltipAttr} onclick="UI.jumpToWidget('${safeDbId}', '${safeRowId}')"><span style="display:inline-flex; opacity:0.85;">${Icons.tableDatabase}</span><span>${safeDisplay}</span></span>`);
            } else {
                const safeNoteId = UI.escapeHTML(item.id);
                const colorStyle = item.deletedAt ? 'color: var(--danger-color);' : 'color: var(--text-secondary);';
                segments.push(`<span style="cursor:pointer; ${colorStyle}"${tooltipAttr} onclick="UI.selectNote('${safeNoteId}')">${safeDisplay}</span>`);
            }
        });

        bc.innerHTML = segments.join('<span style="opacity:0.5;"> / </span>');
    }
});