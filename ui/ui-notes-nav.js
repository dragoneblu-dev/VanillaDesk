/**
 * ui-notes-nav.js
 * Sottomodulo di UI.
 * Gestione della navigazione: Cronologia di navigazione lineare (History Stack),
 * transizione verso la Dashboard (goHome) e risoluzione salti verso i widget (jumpToWidget).
 * Sincronizzazione automatica del titolo nell'header su due righe al ritorno alla Dashboard.
 * FEEDFORWARD TOOLTIPS: Mostra nel tooltip delle frecce Indietro/Avanti il titolo esatto della nota di destinazione.
 * RETURNING RECORD ANCHOR: Evidenziazione visiva temporanea (pulse di 1.2s) confinata alla riga/card di partenza
 * con scroll condizionale solo se il record risultasse fuori dall'area visibile (stili in css/advanced-table.css).
 * HISTORY & HIERARCHY CONTEXT MENU: Pressione prolungata (con drag-and-release) e tasto destro su Indietro,
 * Avanti e Livello Superiore per saltare direttamente a qualsiasi nota nella cronologia o nella gerarchia,
 * con riquadro di anteprima proporzionale al rapporto reale di #editorScrollContent (altezza adattata alla larghezza
 * effettiva in px di --page-max-width o 100%, con fallback su #mainArea dalla Home Dashboard),
 * espandibile fino al doppio (2x) su hover mantenendo le proporzioni reali, scorrevole con la rotella e cliccabile per confermare l'apertura della nota.
 * Deduplicazione delle note nel menu a tendina di cronologia (openNavHistoryMenu) con piccolo segnaposto a lineetta per i doppioni omessi, mantenendo lineare lo stack Indietro/Avanti.
 * Preservazione dello storico Undo/Redo della nota corrente in LRU al ritorno alla Dashboard (goHome) e tutela di _lastScroll durante isSwitchingNote.
 * FEAT LOCAL NOTE SEARCH: Ripristino automatico di AppState.searchCurrentNoteOnly = false e aggiornamento pillole ricerca su goHome() quando nessuna nota resta aperta.
 * FIX HISTORY CHAPTER RESTORE: Fallback su entry.chapter in navHistoryBack, navHistoryForward e jumpToNavHistoryIndex quando note._lastScroll non è valorizzato, allineando l'apertura alla posizione mostrata dall'anteprima.
 * FIX GO UP ORPHAN/TRASHED PARENT: Risalita oltre genitori cestinati o mancanti tramite _findValidAncestorNote in updateNavHistoryUI, goUpOneLevel e openGoUpMenu, con fallback a Home.
 */

Object.assign(UI, {
    // Cronologia di Navigazione Note e Dashboard (History Stack): array di { id, chapter }
    _navHistory: [],
    _navHistoryIndex: -1,
    _lastLeavingRecord: null,
    _navPreviewTimer: null,
    _navPreviewHideTimer: null,

    _getNavHistoryId: (entry) => (entry && typeof entry === 'object') ? entry.id : entry,
    _getNavHistoryChapter: (entry) => (entry && typeof entry === 'object') ? (entry.chapter || null) : null,

    _findValidAncestorNote: (startNote) => {
        const visited = new Set();
        if (startNote && startNote.id) visited.add(startNote.id);
        let currId = startNote ? startNote.parentId : null;
        while (currId && !visited.has(currId)) {
            visited.add(currId);
            const parentNote = Store.getNote(currId);
            if (!parentNote) break;
            if (!parentNote.deletedAt) return parentNote;
            currId = parentNote.parentId;
        }
        return null;
    },

    getCurrentActiveChapterTitle: () => {
        const editor = document.getElementById('noteContent');
        const scrollArea = document.getElementById('editorScrollContent') || document.querySelector('.editor-scroll-content');
        if (!editor || !scrollArea) return null;

        const headers = (typeof Editor !== 'undefined' && typeof Editor.getChapterHeaders === 'function')
            ? Editor.getChapterHeaders(editor)
            : Array.from(editor.querySelectorAll('h1, h2, h3')).filter(h => !h.closest('.adv-widget-shell'));
        if (headers.length === 0) return null;

        const areaRect = scrollArea.getBoundingClientRect();
        const triggerLine = areaRect.top + (areaRect.height * 0.25);

        let activeHeader = null;
        for (let i = headers.length - 1; i >= 0; i--) {
            if (headers[i].getBoundingClientRect().top <= triggerLine) {
                activeHeader = headers[i];
                break;
            }
        }
        const text = activeHeader ? activeHeader.innerText.trim() : '';
        return text || null;
    },

    _captureCurrentHistoryChapter: () => {
        if (!AppState.currentNoteId || UI._navHistoryIndex < 0 || UI._navHistoryIndex >= UI._navHistory.length) return;
        const entry = UI._navHistory[UI._navHistoryIndex];
        if (UI._getNavHistoryId(entry) !== AppState.currentNoteId) return;

        const chapter = UI.getCurrentActiveChapterTitle();
        if (typeof entry === 'object' && entry !== null) {
            entry.chapter = chapter;
        } else {
            UI._navHistory[UI._navHistoryIndex] = { id: entry, chapter };
        }
    },

    // Helper leggero per identificare la nota valida di destinazione senza mutare la cronologia
    _peekNavHistoryTarget: (direction) => {
        let idx = UI._navHistoryIndex + direction;
        while (idx >= 0 && idx < UI._navHistory.length) {
            const entry = UI._navHistory[idx];
            const id = UI._getNavHistoryId(entry);
            if (id === null) return { id: null, title: I18n.t('home_dashboard.title'), chapter: null };
            const note = Store.getNote(id);
            if (note && !note.deletedAt) return note;
            idx += direction;
        }
        return null;
    },

    updateNavHistoryUI: () => {
        const btnBack = document.getElementById('navBackBtn');
        const btnForward = document.getElementById('navForwardBtn');
        const btnUp = document.getElementById('goUpBtn');

        const canGoBack = UI._navHistoryIndex > 0;
        const canGoForward = UI._navHistoryIndex >= 0 && UI._navHistoryIndex < UI._navHistory.length - 1;

        if (btnBack) {
            btnBack.disabled = !canGoBack;
            btnBack.style.opacity = canGoBack ? '1' : '0.3';
            btnBack.style.cursor = canGoBack ? 'pointer' : 'default';

            if (canGoBack) {
                const prev = UI._peekNavHistoryTarget(-1);
                const prevTitle = prev ? (prev.title || I18n.t('editor.untitled')) : I18n.t('home_dashboard.title');
                btnBack.title = `${I18n.t('toolbar.nav_back')}\n[${prevTitle}]`;
            } else {
                btnBack.title = I18n.t('toolbar.nav_back');
            }
        }

        if (btnForward) {
            btnForward.disabled = !canGoForward;
            btnForward.style.opacity = canGoForward ? '1' : '0.3';
            btnForward.style.cursor = canGoForward ? 'pointer' : 'default';

            if (canGoForward) {
                const next = UI._peekNavHistoryTarget(1);
                const nextTitle = next ? (next.title || I18n.t('editor.untitled')) : I18n.t('home_dashboard.title');
                btnForward.title = `${I18n.t('toolbar.nav_forward')}\n[${nextTitle}]`;
            } else {
                btnForward.title = I18n.t('toolbar.nav_forward');
            }
        }

        if (btnUp) {
            if (AppState.currentNoteId) {
                const currentNote = Store.getNote(AppState.currentNoteId);
                const canGoUp = currentNote && ((currentNote.isRecordNote && currentNote.linkedTableId) || !!UI._findValidAncestorNote(currentNote));
                btnUp.disabled = !canGoUp;
                btnUp.style.opacity = canGoUp ? '1' : '0.3';
                btnUp.style.cursor = canGoUp ? 'pointer' : 'default';
            } else {
                btnUp.disabled = true;
                btnUp.style.opacity = '0.3';
                btnUp.style.cursor = 'default';
            }
        }
    },

    jumpToNavHistoryIndex: (targetIdx) => {
        if (targetIdx < 0 || targetIdx >= UI._navHistory.length) return;
        UI._captureCurrentHistoryChapter();
        UI._navHistoryIndex = targetIdx;
        const entry = UI._navHistory[targetIdx];
        const targetId = UI._getNavHistoryId(entry);
        if (targetId === null) UI.goHome(true);
        else {
            const note = Store.getNote(targetId);
            const chapter = UI._getNavHistoryChapter(entry);
            const useChapter = (chapter && (!note || !note._lastScroll)) ? chapter : null;
            UI.selectNote(targetId, useChapter, null, false, true);
        }
    },

    _cancelHideNavHistoryPreview: () => {
        clearTimeout(UI._navPreviewHideTimer);
        UI._navPreviewHideTimer = null;
    },

    _scheduleHideNavHistoryPreview: (delay = 220) => {
        clearTimeout(UI._navPreviewHideTimer);
        UI._navPreviewHideTimer = setTimeout(() => {
            UI._navPreviewHideTimer = null;
            const box = document.getElementById('navHistoryPreviewBox');
            if (box && box.matches(':hover')) return;
            const hoveredMenu = document.querySelector('.adv-dropdown:hover');
            if (hoveredMenu && hoveredMenu.querySelector('.adv-menu-item:hover')) return;
            UI.hideNavHistoryPreview();
        }, delay);
    },

    hideNavHistoryPreview: () => {
        clearTimeout(UI._navPreviewTimer);
        UI._navPreviewTimer = null;
        UI._cancelHideNavHistoryPreview();
        const box = document.getElementById('navHistoryPreviewBox');
        if (box) {
            if (typeof AdvancedTableCharts !== 'undefined' && typeof AdvancedTableCharts._clearInstances === 'function') {
                box.querySelectorAll('[id*="_cited_"]').forEach(el => AdvancedTableCharts._clearInstances(el.id));
            }
            box._previewCtx = null;
            box.style.display = 'none';
            box.innerHTML = '';
        }
    },

    _applyNavHistoryPreviewLayout: (box, expanded) => {
        const ctx = box && box._previewCtx;
        if (!ctx) return;

        let targetW = ctx.baseWidth;
        let targetH = ctx.baseHeight;
        let targetLeft = ctx.baseLeft;

        if (expanded) {
            const aspectRatio = ctx.aspectRatio || (ctx.baseHeight / ctx.baseWidth);
            const maxH = Math.max(120, window.innerHeight - 20);
            let desiredW = Math.round(ctx.baseWidth * 2);
            let desiredH = Math.round(desiredW * aspectRatio);
            if (desiredH > maxH) {
                desiredH = maxH;
                desiredW = Math.round(desiredH / aspectRatio);
            }
            if (ctx.maxSideWidth < desiredW) {
                desiredW = Math.floor(ctx.maxSideWidth);
                desiredH = Math.round(desiredW * aspectRatio);
            }
            if (desiredW > ctx.baseWidth) {
                targetW = desiredW;
                targetH = desiredH;
                targetLeft = ctx.side === 'left'
                    ? Math.max(10, ctx.menuLeft - targetW - 8)
                    : Math.min(window.innerWidth - targetW - 10, ctx.menuRight + 8);
            } else {
                expanded = false;
            }
        }

        const scale = targetW / ctx.realWidth;
        const maxScroll = Math.max(0, ctx.inner.scrollHeight - (targetH / scale));
        ctx.scrollY = Math.max(0, Math.min(ctx.scrollY, maxScroll));

        const targetTop = Math.max(10, Math.min(window.innerHeight - targetH - 10, ctx.anchorTop));

        box.style.width = targetW + 'px';
        box.style.height = targetH + 'px';
        box.style.left = Math.round(targetLeft) + 'px';
        box.style.top = Math.round(targetTop) + 'px';
        box.style.borderColor = expanded ? 'var(--accent-color)' : 'var(--border-color)';
        ctx.inner.style.transform = `scale(${scale}) translateY(${-ctx.scrollY}px)`;
    },

    showNavHistoryPreview: (noteId, chapter, anchorEl, targetIdx = null) => {
        UI._cancelHideNavHistoryPreview();
        clearTimeout(UI._navPreviewTimer);
        if (noteId === null || !anchorEl) {
            UI.hideNavHistoryPreview();
            return;
        }
        UI._navPreviewTimer = setTimeout(() => {
            UI._navPreviewTimer = null;
            if (!document.body.contains(anchorEl)) return;
            const note = Store.getNote(noteId);
            if (!note || note.deletedAt) {
                UI.hideNavHistoryPreview();
                return;
            }

            const itemRect = anchorEl.getBoundingClientRect();
            const menuEl = anchorEl.closest('.adv-dropdown');
            const menuRect = menuEl ? menuEl.getBoundingClientRect() : itemRect;

            const realScroll = document.getElementById('editorScrollContent');
            const mainArea = document.getElementById('mainArea');
            const realContent = document.getElementById('noteContent');
            const scrollClientW = (realScroll && realScroll.clientWidth > 0)
                ? realScroll.clientWidth
                : ((mainArea && mainArea.clientWidth > 0) ? mainArea.clientWidth : 900);
            const realHeight = (realScroll && realScroll.clientHeight > 0)
                ? realScroll.clientHeight
                : ((mainArea && mainArea.clientHeight > 0) ? mainArea.clientHeight : Math.max(400, window.innerHeight - 60));
            const pageMaxWidthRaw = getComputedStyle(document.documentElement).getPropertyValue('--page-max-width').trim();
            const parsedMaxW = /^\d+(?:\.\d+)?px$/i.test(pageMaxWidthRaw) ? parseFloat(pageMaxWidthRaw) : NaN;
            const scrollPad = realScroll ? window.getComputedStyle(realScroll) : null;
            const horizPad = scrollPad ? ((parseFloat(scrollPad.paddingLeft) || 0) + (parseFloat(scrollPad.paddingRight) || 0)) : 0;
            const realWidth = (!isNaN(parsedMaxW) && parsedMaxW > 0)
                ? Math.min(scrollClientW, parsedMaxW + horizPad)
                : scrollClientW;

            const aspectRatio = realHeight / realWidth;
            const hasAmpleLeftSpace = menuRect.left > (window.innerWidth / 2) && (menuRect.left - 18) >= 300;
            const maxBaseWidth = hasAmpleLeftSpace ? Math.min(320, menuRect.left - 18) : 250;
            const maxPreviewHeight = Math.max(120, window.innerHeight - 20);

            let previewWidth = maxBaseWidth;
            let previewHeight = Math.round(previewWidth * aspectRatio);
            if (previewHeight > maxPreviewHeight) {
                previewHeight = maxPreviewHeight;
                previewWidth = Math.max(120, Math.round(previewHeight / aspectRatio));
            }

            let box = document.getElementById('navHistoryPreviewBox');
            if (!box) {
                box = document.createElement('div');
                box.id = 'navHistoryPreviewBox';
                box.style.cssText = 'position:fixed; overflow:hidden; pointer-events:auto; cursor:pointer; z-index:10010; background:var(--bg-color); color:var(--text-primary); border:1px solid var(--border-color); border-radius:8px; box-shadow:0 8px 24px rgba(0,0,0,0.28); box-sizing:border-box; transition:width 0.14s ease, height 0.14s ease, left 0.14s ease, top 0.14s ease, border-color 0.14s ease;';
                document.body.appendChild(box);

                box.addEventListener('mouseenter', () => {
                    UI._cancelHideNavHistoryPreview();
                    clearTimeout(UI._navPreviewTimer);
                    UI._navPreviewTimer = null;
                    UI._applyNavHistoryPreviewLayout(box, true);
                });

                box.addEventListener('mouseleave', (ev) => {
                    if (ev.relatedTarget && box.contains(ev.relatedTarget)) return;
                    UI._applyNavHistoryPreviewLayout(box, false);
                    UI._scheduleHideNavHistoryPreview(220);
                });

                box.addEventListener('wheel', (ev) => {
                    const ctx = box._previewCtx;
                    if (!ctx) return;
                    ev.preventDefault();
                    ev.stopPropagation();

                    const delta = ev.deltaY !== 0 ? ev.deltaY : ev.deltaX;
                    if (!delta) return;

                    const curW = parseFloat(box.style.width) || ctx.baseWidth;
                    const curH = parseFloat(box.style.height) || ctx.baseHeight;
                    const scale = curW / ctx.realWidth;
                    const maxScroll = Math.max(0, ctx.inner.scrollHeight - (curH / scale));
                    const nextScroll = Math.max(0, Math.min(maxScroll, ctx.scrollY + (delta / scale)));

                    if (nextScroll !== ctx.scrollY) {
                        ctx.scrollY = nextScroll;
                        ctx.userScrolled = true;
                        ctx.inner.style.transform = `scale(${scale}) translateY(${-ctx.scrollY}px)`;
                    }
                }, { passive: false });

                box.addEventListener('mousedown', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                });

                box.addEventListener('click', (ev) => {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const ctx = box._previewCtx;
                    if (!ctx || typeof ctx.targetIdx !== 'number') return;

                    const targetNoteId = ctx.noteId;
                    const idxToOpen = ctx.targetIdx;
                    const hasUserScrolled = ctx.userScrolled;
                    const scrollTargetY = Math.round(ctx.scrollY);

                    if (hasUserScrolled) {
                        const targetNote = Store.getNote(targetNoteId);
                        if (targetNote) targetNote._lastScroll = scrollTargetY;
                    }

                    if (typeof UI.Menu !== 'undefined' && typeof UI.Menu.closeAll === 'function') {
                        UI.Menu.closeAll(true);
                    } else {
                        UI.hideNavHistoryPreview();
                    }

                    if (AppState.currentNoteId === targetNoteId && hasUserScrolled) {
                        const scrollArea = document.querySelector('.editor-scroll-content');
                        if (scrollArea) scrollArea.scrollTop = scrollTargetY;
                    }
                    UI.jumpToNavHistoryIndex(idxToOpen);
                });
            } else if (typeof AdvancedTableCharts !== 'undefined' && typeof AdvancedTableCharts._clearInstances === 'function') {
                box.querySelectorAll('[id*="_cited_"]').forEach(el => AdvancedTableCharts._clearInstances(el.id));
            }
            box.style.width = previewWidth + 'px';
            box.style.height = previewHeight + 'px';

            const inner = document.createElement('div');
            inner.style.cssText = `width:${realWidth}px; display:flex; flex-direction:column; box-sizing:border-box; transform-origin:top left; pointer-events:none;`;
            if (scrollPad) inner.style.padding = scrollPad.padding;

            const titleDiv = document.createElement('div');
            titleDiv.className = 'title-input';
            titleDiv.style.pointerEvents = 'none';
            titleDiv.textContent = note.title || I18n.t('editor.untitled');

            const bodyDiv = document.createElement('div');
            bodyDiv.className = realContent ? realContent.className : 'editor-content monospace';
            bodyDiv.style.pointerEvents = 'none';
            bodyDiv.innerHTML = note.content || '<p><br></p>';

            bodyDiv.querySelectorAll('script, style').forEach(el => el.remove());
            bodyDiv.querySelectorAll('[contenteditable="true"]').forEach(el => el.setAttribute('contenteditable', 'false'));

            const widgetSel = typeof WidgetManager !== 'undefined' ? WidgetManager.blockSelector : '.adv-widget-shell';
            bodyDiv.querySelectorAll('[id]').forEach(el => {
                if (el.matches(widgetSel)) {
                    const trueId = el.id;
                    if (trueId && !trueId.includes('_cited_')) {
                        el.id = trueId + '_cited_' + Store.generateId();
                    }
                } else {
                    el.removeAttribute('id');
                }
            });

            inner.appendChild(titleDiv);
            inner.appendChild(bodyDiv);

            box.innerHTML = '';
            box.style.visibility = 'hidden';
            box.style.display = 'block';
            box.appendChild(inner);

            if (typeof Editor !== 'undefined' && typeof Editor.hydrateMedia === 'function') {
                Editor.hydrateMedia(bodyDiv);
            }
            if (typeof WidgetManager !== 'undefined') {
                const tempEdit = AppState.isEditMode;
                try {
                    AppState.isEditMode = false;
                    WidgetManager.mountAll(bodyDiv);
                } finally {
                    AppState.isEditMode = tempEdit;
                }
            }
            if (typeof CitationManager !== 'undefined' && typeof CitationManager.renderLiveCitations === 'function') {
                CitationManager.renderLiveCitations(bodyDiv);
            }

            let scrollY = typeof note._lastScroll === 'number' ? note._lastScroll : 0;
            if (!scrollY && chapter) {
                const h = Array.from(bodyDiv.querySelectorAll('h1, h2, h3')).find(x => x.textContent.trim() === chapter);
                if (h) scrollY = Math.max(0, h.offsetTop - 24);
            }

            let side = 'left';
            let left = menuRect.left - (previewWidth + 8);
            if (left < 10) {
                side = 'right';
                left = menuRect.right + 8;
            }
            left = Math.max(10, Math.min(window.innerWidth - (previewWidth + 10), left));
            const maxSideWidth = side === 'left'
                ? (menuRect.left - 18)
                : (window.innerWidth - menuRect.right - 18);

            box._previewCtx = {
                noteId,
                targetIdx,
                inner,
                realWidth,
                aspectRatio,
                baseWidth: previewWidth,
                baseHeight: previewHeight,
                baseLeft: left,
                anchorTop: itemRect.top,
                menuLeft: menuRect.left,
                menuRight: menuRect.right,
                side,
                maxSideWidth,
                scrollY,
                userScrolled: false
            };

            UI._applyNavHistoryPreviewLayout(box, false);
            box.style.visibility = 'visible';
        }, 120);
    },

    openNavHistoryMenu: (anchorId, direction) => {
        const items = [];
        const seenIds = new Set();
        let visibleCount = 0;
        let pendingDuplicateGap = false;
        const dupPlaceholderHtml = `<div style="height:2px; width:14px; margin:0 0 0 26px; border-radius:1px; background:var(--text-secondary); opacity:0.4; pointer-events:none;"></div>`;

        let idx = UI._navHistoryIndex + direction;
        while (idx >= 0 && idx < UI._navHistory.length && visibleCount < 15) {
            const targetIdx = idx;
            const entry = UI._navHistory[targetIdx];
            const id = UI._getNavHistoryId(entry);
            const chapter = UI._getNavHistoryChapter(entry);
            const note = id !== null ? Store.getNote(id) : null;
            if (id === null || (note && !note.deletedAt)) {
                const dedupKey = id === null ? '__HOME__' : id;
                if (seenIds.has(dedupKey)) {
                    pendingDuplicateGap = true;
                    idx += direction;
                    continue;
                }
                seenIds.add(dedupKey);

                if (pendingDuplicateGap && items.length > 0) {
                    items.push({ type: 'custom', html: dupPlaceholderHtml });
                }
                pendingDuplicateGap = false;

                const rawTitle = id === null ? I18n.t('home_dashboard.title') : (note.title || I18n.t('editor.untitled'));
                const label = rawTitle.length > 45 ? rawTitle.slice(0, 42) + '...' : rawTitle;
                const icon = id === null ? (Icons.book || Icons.file) : (note.isRecordNote ? Icons.recordPage : Icons.file);

                let labelHtml = UI.escapeHTML(label);
                if (chapter) {
                    const chLabel = chapter.length > 45 ? chapter.slice(0, 42) + '...' : chapter;
                    labelHtml = `<div style="display:flex; flex-direction:column; line-height:1.25; overflow:hidden;"><span style="overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${UI.escapeHTML(label)}</span><span style="font-size:0.74em; color:var(--text-secondary); opacity:0.85; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;"># ${UI.escapeHTML(chLabel)}</span></div>`;
                }

                items.push({
                    icon,
                    label: labelHtml,
                    onHover: (ev, el) => UI.showNavHistoryPreview(id, chapter, el, targetIdx),
                    onLeave: (ev) => {
                        if (ev.relatedTarget && ev.relatedTarget.closest && (ev.relatedTarget.closest('#navHistoryPreviewBox') || ev.relatedTarget.closest('.adv-menu-item'))) {
                            return;
                        }
                        UI._scheduleHideNavHistoryPreview(220);
                    },
                    onClick: () => UI.jumpToNavHistoryIndex(targetIdx)
                });
                visibleCount++;
            }
            idx += direction;
        }
        if (pendingDuplicateGap && items.length > 0) {
            items.push({ type: 'custom', html: dupPlaceholderHtml });
        }
        if (items.length > 0 && typeof UI.Menu !== 'undefined') {
            UI.Menu.buildContextMenu(anchorId, items);
        }
    },

    openGoUpMenu: (anchorId) => {
        if (!AppState.currentNoteId) return;
        const startNote = Store.getNote(AppState.currentNoteId);
        if (!startNote) return;

        const items = [];
        const visited = new Set([startNote.id]);
        let curr = startNote;

        while (curr && items.length < 15) {
            if (curr.isRecordNote && curr.linkedTableId) {
                const dbId = curr.linkedTableId;
                const rowId = curr.linkedRowId;
                const realDbId = (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable._resolveSourceId === 'function')
                    ? AdvancedTable._resolveSourceId(dbId)
                    : dbId.split('_cited_')[0];
                const dbState = AppState.databases ? (AppState.databases[dbId] || AppState.databases[realDbId]) : null;
                const rawDbTitle = (dbState && dbState.title) ? dbState.title : I18n.t('editor.database');
                const dbLabel = rawDbTitle.length > 45 ? rawDbTitle.slice(0, 42) + '...' : rawDbTitle;

                items.push({
                    icon: Icons.tableDatabase || Icons.file,
                    label: UI.escapeHTML(dbLabel),
                    onClick: () => UI.jumpToWidget(dbId, rowId)
                });

                const hostRegex = new RegExp(`\\sid=["']${dbId.split('_cited_')[0]}["']`);
                const hostNote = (AppState.notes || []).find(n =>
                    !n.deletedAt && !visited.has(n.id) && n.content && hostRegex.test(n.content)
                );
                if (hostNote) {
                    visited.add(hostNote.id);
                    const hostTitle = hostNote.title || I18n.t('editor.untitled');
                    const hostLabel = hostTitle.length > 45 ? hostTitle.slice(0, 42) + '...' : hostTitle;
                    items.push({
                        icon: hostNote.isRecordNote ? Icons.recordPage : Icons.file,
                        label: UI.escapeHTML(hostLabel),
                        onClick: () => UI.selectNote(hostNote.id)
                    });
                    curr = hostNote;
                    continue;
                }
                break;
            }

            if (curr.parentId && !visited.has(curr.parentId)) {
                const parentNote = Store.getNote(curr.parentId);
                if (parentNote) {
                    visited.add(parentNote.id);
                    if (!parentNote.deletedAt) {
                        const pTitle = parentNote.title || I18n.t('editor.untitled');
                        const pLabel = pTitle.length > 45 ? pTitle.slice(0, 42) + '...' : pTitle;
                        items.push({
                            icon: parentNote.isRecordNote ? Icons.recordPage : Icons.file,
                            label: UI.escapeHTML(pLabel),
                            onClick: () => UI.selectNote(parentNote.id)
                        });
                    }
                    curr = parentNote;
                    continue;
                }
            }
            break;
        }

        if (items.length > 0 || startNote.parentId || (startNote.isRecordNote && startNote.linkedTableId)) {
            if (items.length > 0) items.push({ type: 'divider' });
            items.push({
                icon: Icons.book || Icons.file,
                label: UI.escapeHTML(I18n.t('home_dashboard.title')),
                onClick: () => UI.goHome()
            });
            if (typeof UI.Menu !== 'undefined') {
                UI.Menu.buildContextMenu(anchorId, items);
            }
        }
    },

    navHistoryBack: () => {
        if (UI._navHistoryIndex <= 0) return;
        UI._captureCurrentHistoryChapter();

        // Scorre a ritroso ignorando eventuali note eliminate nel frattempo
        while (UI._navHistoryIndex > 0) {
            UI._navHistoryIndex--;
            const entry = UI._navHistory[UI._navHistoryIndex];
            const candidateId = UI._getNavHistoryId(entry);

            // Se lo stato nella cronologia è la Dashboard (null)
            if (candidateId === null) {
                UI.goHome(true);
                return;
            }

            const note = Store.getNote(candidateId);
            if (note && !note.deletedAt) {
                const chapter = UI._getNavHistoryChapter(entry);
                const useChapter = (chapter && !note._lastScroll) ? chapter : null;
                UI.selectNote(candidateId, useChapter, null, false, true);
                return;
            }
        }

        // Se tutte le note precedenti sono state rimosse, porta alla Home
        UI.goHome(true);
    },

    navHistoryForward: () => {
        if (UI._navHistoryIndex < 0 || UI._navHistoryIndex >= UI._navHistory.length - 1) return;
        UI._captureCurrentHistoryChapter();

        // Scorre in avanti ignorando eventuali note eliminate nel frattempo
        while (UI._navHistoryIndex < UI._navHistory.length - 1) {
            UI._navHistoryIndex++;
            const entry = UI._navHistory[UI._navHistoryIndex];
            const candidateId = UI._getNavHistoryId(entry);

            // Se lo stato successivo è la Dashboard (null)
            if (candidateId === null) {
                UI.goHome(true);
                return;
            }

            const note = Store.getNote(candidateId);
            if (note && !note.deletedAt) {
                const chapter = UI._getNavHistoryChapter(entry);
                const useChapter = (chapter && !note._lastScroll) ? chapter : null;
                UI.selectNote(candidateId, useChapter, null, false, true);
                return;
            }
        }

        UI.updateNavHistoryUI();
    },

    goUpOneLevel: () => {
        if (!AppState.currentNoteId) return;
        const note = Store.getNote(AppState.currentNoteId);
        if (!note) return;

        if (note.isRecordNote && note.linkedTableId) {
            UI.jumpToWidget(note.linkedTableId, note.linkedRowId);
            return;
        }

        if (note.parentId) {
            const validParent = UI._findValidAncestorNote(note);
            if (validParent) {
                UI.selectNote(validParent.id);
                return;
            }
        }

        UI.goHome();
    },

    goHome: (isHistoryNavigation = false) => {
        if (!isHistoryNavigation) {
            UI._captureCurrentHistoryChapter();
        }
        const wasSwitchingNote = AppState.isSwitchingNote;
        AppState.isSwitchingNote = true;
        if (typeof UI.updateCurrentNoteTimer !== 'undefined') clearTimeout(UI.updateCurrentNoteTimer);

        const tc = document.getElementById('treeContainer');
        if (tc) tc.classList.remove('drag-over-root');

        if (AppState.currentNoteId) {
            const scrollArea = document.querySelector('.editor-scroll-content');
            const currentNote = Store.getNote(AppState.currentNoteId);
            
            if (currentNote) {
                if (scrollArea && !wasSwitchingNote) currentNote._lastScroll = scrollArea.scrollTop;
                
                if (typeof Editor !== 'undefined' && AppState.isEditMode && typeof Editor.syncCurrentNoteFromDOM === 'function') {
                    Editor.syncCurrentNoteFromDOM();
                }
            }
            if (typeof Editor !== 'undefined') {
                if (typeof Editor.switchNoteHistory === 'function') {
                    Editor.switchNoteHistory(AppState.currentNoteId, null);
                } else {
                    Editor.clearHistory();
                }
            }
            if (typeof Store !== 'undefined' && currentNote && (currentNote._isDirty || Store.isDirty)) {
                Store.triggerAutoSave(true);
            }
        }

        // GESTIONE CRONOLOGIA DI NAVIGAZIONE VERSO LA DASHBOARD (null)
        if (!isHistoryNavigation) {
            if (UI._navHistoryIndex < UI._navHistory.length - 1) {
                UI._navHistory = UI._navHistory.slice(0, UI._navHistoryIndex + 1);
            }
            const lastId = UI._navHistory.length > 0 ? UI._getNavHistoryId(UI._navHistory[UI._navHistory.length - 1]) : undefined;
            if (UI._navHistory.length === 0 || lastId !== null) {
                UI._navHistory.push({ id: null, chapter: null });
                if (UI._navHistory.length > 80) UI._navHistory.shift();
                UI._navHistoryIndex = UI._navHistory.length - 1;
            }
        }

        UI.closeDrawer();
        if (typeof UI.Menu !== 'undefined') UI.Menu.closeAll(true);
        if (typeof TableManager !== 'undefined') {
            TableManager.hideTriggers();
            TableManager.hideMenus();
        }

        AppState.currentNoteId = null;
        AppState.isEditMode = false;

        if (AppState.searchCurrentNoteOnly) {
            AppState.searchCurrentNoteOnly = false;
            if (typeof UI.renderTree === 'function') UI.renderTree();
        }
        if (typeof SidebarManager !== 'undefined' && SidebarManager.SearchAutocomplete && typeof SidebarManager.SearchAutocomplete.renderPills === 'function') {
            SidebarManager.SearchAutocomplete.renderPills();
        }

        document.querySelectorAll('.node-content').forEach(el => el.classList.remove('active'));

        // Allinea la seconda riga dell'header indicando chiaramente che si è tornati sulla Dashboard
        UI.updateHeaderTitles(AppState.fileName, null);

        // Reset badge, proprietà e stato cronologia
        UI.checkAndUpdatePropertiesIcon(null);
        UI.updateNoteInfoIcon(null);
        UI.updateNavHistoryUI();

        if (typeof UI.renderPageHeaderProperties === 'function') {
            UI.renderPageHeaderProperties(null);
        }

        UI._updateTrashedNoteUI(null);
        UI.showEditor(false);

        if (typeof UI.Minimap !== 'undefined') UI.Minimap.sync(); 
        
        setTimeout(() => {
            AppState.isSwitchingNote = false;
        }, 150);
    },

    // MOTORE DI ANCORAGGIO VISIVO SUL RECORD DI PROVENIENZA
    highlightReturningRecord: (tableId, rowId) => {
        if (!tableId || !rowId) return;

        const realTableId = (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable._resolveSourceId === 'function')
            ? AdvancedTable._resolveSourceId(tableId)
            : tableId.split('_cited_')[0];

        // 1. Allineamento automatico paginazione se il record risiede in un'altra pagina
        const dbState = typeof AdvancedTable !== 'undefined' ? AdvancedTable.getState(realTableId) : null;
        if (dbState && Array.isArray(dbState.rows) && dbState.pageSize) {
            const rowIdx = dbState.rows.findIndex(r => r.id === rowId);
            if (rowIdx !== -1) {
                const targetPage = Math.floor(rowIdx / dbState.pageSize) + 1;
                if (dbState.currentPage !== targetPage) {
                    dbState.currentPage = targetPage;
                    AdvancedTable.setState(tableId, dbState);
                    AdvancedTable.renderTable(tableId);
                }
            }
        }

        // 2. Ricerca dell'elemento visivo nella vista corrente (tabella, bacheca kanban, timeline)
        const applyHighlight = () => {
            const tableWrap = document.getElementById(tableId) || document.querySelector(`[id^="${tableId}_cited_"]`);
            if (!tableWrap) return;

            const targetEl = tableWrap.querySelector(`tr[data-row-id="${rowId}"], .adv-board-card[data-row-id="${rowId}"], #bar-${rowId}, [data-row-id="${rowId}"]`);
            if (!targetEl) return;

            const scrollArea = document.getElementById('editorScrollContent') || document.querySelector('.editor-scroll-content');
            const targetRect = targetEl.getBoundingClientRect();
            const margin = 4;

            let isVerticallyVisible = false;
            if (scrollArea) {
                const areaRect = scrollArea.getBoundingClientRect();
                if (targetRect.height >= areaRect.height) {
                    isVerticallyVisible = targetRect.bottom > (areaRect.top + margin) && targetRect.top < (areaRect.bottom - margin);
                } else {
                    isVerticallyVisible = targetRect.top >= (areaRect.top + margin) && targetRect.bottom <= (areaRect.bottom - margin);
                }
            } else {
                isVerticallyVisible = targetRect.top >= margin && targetRect.bottom <= (window.innerHeight - margin);
            }

            let isInnerVisible = true;
            const innerScrollV = targetEl.closest('.adv-kanban-col, .adv-scroll-container');
            if (innerScrollV && innerScrollV.scrollHeight > innerScrollV.clientHeight + 2) {
                const vRect = innerScrollV.getBoundingClientRect();
                if (targetRect.top < vRect.top + margin || targetRect.bottom > vRect.bottom - margin) {
                    isInnerVisible = false;
                }
            }
            if (isInnerVisible && targetEl.tagName !== 'TR') {
                const innerScrollH = targetEl.closest('.adv-scroll-container');
                if (innerScrollH && innerScrollH.scrollWidth > innerScrollH.clientWidth + 2) {
                    const hRect = innerScrollH.getBoundingClientRect();
                    if (targetRect.left < hRect.left + margin || targetRect.right > hRect.right - margin) {
                        isInnerVisible = false;
                    }
                }
            }

            if (!isVerticallyVisible || !isInnerVisible) {
                targetEl.scrollIntoView({ behavior: 'smooth', block: 'center', inline: 'nearest' });
            }

            targetEl.classList.remove('adv-row-returning-pulse');
            void targetEl.offsetWidth; // Trigger reflow per riavviare l'animazione
            targetEl.classList.add('adv-row-returning-pulse');

            setTimeout(() => {
                if (document.body.contains(targetEl)) {
                    targetEl.classList.remove('adv-row-returning-pulse');
                }
            }, 1300);
        };

        setTimeout(applyHighlight, 80);
    },

    jumpToWidget: (widgetId, targetRowId = null) => {
        if (!AppState.notes) return;

        // Auto-rilevamento difensivo: se targetRowId non è stato passato esplicitamente ma stiamo lasciando una record-note di questo DB
        if (!targetRowId && AppState.currentNoteId) {
            const currentNote = Store.getNote(AppState.currentNoteId);
            if (currentNote && currentNote.isRecordNote && currentNote.linkedRowId) {
                const cleanCurrentDb = (currentNote.linkedTableId || '').split('_cited_')[0];
                const cleanTargetDb = widgetId.split('_cited_')[0];
                if (cleanCurrentDb === cleanTargetDb) {
                    targetRowId = currentNote.linkedRowId;
                }
            }
        }

        let targetNoteId = null;
        let targetNoteInstance = null;

        // Se l'elemento è già presente nel DOM dell'editor attivo, targetNoteId è la nota corrente
        const editorContent = document.getElementById('noteContent');
        if (editorContent && (editorContent.querySelector(`#${widgetId}`) || editorContent.querySelector(`[id^="${widgetId}_cited_"]`))) {
            targetNoteId = AppState.currentNoteId;
            targetNoteInstance = Store.getNote(AppState.currentNoteId);
        } else {
            const widgetRegex = new RegExp(`id=["']${widgetId}(_cited_[^"']*)?["']`);
            for (let i = 0; i < AppState.notes.length; i++) {
                const note = AppState.notes[i];
                if (!note.content) continue;
                if (widgetRegex.test(note.content)) {
                    targetNoteId = note.id;
                    targetNoteInstance = note;
                    break;
                }
            }
        }

        const handleResolution = () => {
            const trueId = widgetId.split('_cited_')[0];
            if (trueId === 'SYS_PROPERTIES_DB') {
                alert(I18n.t('notes_nav.alert_system_properties_info'));
                return;
            }

            // Se è specificato un record target (es. ritorno da una record note), focalizza esclusivamente la riga esatta
            if (targetRowId) {
                if (UI._lastHighlightedWidget && document.body.contains(UI._lastHighlightedWidget)) {
                    UI._lastHighlightedWidget.style.boxShadow = '';
                    UI._lastHighlightedWidget.style.transition = '';
                    UI._lastHighlightedWidget = null;
                }
                UI.highlightReturningRecord(widgetId, targetRowId);
                return;
            }

            let el = document.getElementById(widgetId) || document.querySelector(`[id^="${widgetId}_cited_"]`);
            
            if (el && (el.classList.contains('adv-widget-shell') || el.classList.contains('adv-table-wrapper') || el.classList.contains('simple-table-wrapper'))) {
                if (typeof UI.focusAndPulseElement === 'function') {
                    UI.focusAndPulseElement(el, { trackLast: true });
                }
                return;
            }

            const orphanState = AppState.databases ? AppState.databases[widgetId] : null;
            
            if (orphanState) {
                const targetInjectionNoteId = targetNoteId || AppState.currentNoteId;
                if (!targetInjectionNoteId) {
                    if (typeof UI.showToast !== 'undefined') UI.showToast(I18n.t('notes_nav.toast_create_empty_note_first'), "warning");
                    return;
                }

                let type = 'database';
                if (widgetId.includes('adv_journal_')) type = 'journal';
                else if (widgetId.includes('adv_code_')) type = 'code';
                else if (widgetId.includes('adv_btnbar_')) type = 'buttonbar';
                else if (orphanState.isPivot) type = 'pivot';

                let shellNode = null;
                if (typeof WidgetManager !== 'undefined') {
                    shellNode = WidgetManager.createShell(type, widgetId);
                } else {
                    shellNode = document.createElement('div');
                    shellNode.id = widgetId;
                    shellNode.className = 'adv-widget-shell adv-table-wrapper';
                    shellNode.setAttribute('data-widget-type', type);
                }

                const targetNoteToCure = Store.getNote(targetInjectionNoteId);
                
                if (targetNoteToCure.content) {
                    const regex = new RegExp(widgetId, 'g');
                    targetNoteToCure.content = targetNoteToCure.content.replace(regex, `${widgetId}_broken`);
                }

                targetNoteToCure.content = (targetNoteToCure.content || '') + '<p><br></p>' + shellNode.outerHTML + '<p><br></p>';
                targetNoteToCure.updatedAt = new Date().toISOString();

                if (targetInjectionNoteId === AppState.currentNoteId) {
                    const editorEl = document.getElementById('noteContent');
                    if (editorEl) {
                        editorEl.innerHTML = targetNoteToCure.content;
                        if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll(editorEl);
                        
                        setTimeout(() => {
                            const newEl = document.getElementById(widgetId);
                            if (newEl) newEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }, 100);
                    }
                }

                Store.triggerAutoSave();
                if (typeof UI.showToast !== 'undefined') UI.showToast(I18n.t('notes_nav.toast_orphan_recovered', { title: orphanState.title || type }), "success");
                
            } else {
                if (targetNoteInstance) {
                    const regex = new RegExp(widgetId, 'g');
                    targetNoteInstance.content = targetNoteInstance.content.replace(regex, `zombie_purged_${Date.now()}`);
                    targetNoteInstance.updatedAt = new Date().toISOString();
                    
                    if (AppState.databases && AppState.databases[widgetId]) delete AppState.databases[widgetId];
                    
                    Store.triggerAutoSave();
                    
                    if (typeof UI.showToast !== 'undefined') UI.showToast(I18n.t('notes_nav.toast_element_purged'), "info");
                    UI.renderTree(); 
                } else {
                    if (typeof UI.showToast !== 'undefined') UI.showToast(I18n.t('notes_nav.toast_element_not_found'), "error");
                }
            }
        };

        // Sincronizza l'albero laterale evidenziando l'elemento cliccato
        if (typeof UI.highlightTreeNode === 'function') {
            UI.highlightTreeNode(widgetId);
        }

        if (targetNoteId && AppState.currentNoteId !== targetNoteId) {
            // Se targetRowId è presente, non trasmettiamo widgetId a selectNote per non attivare l'alone dell'intero database
            UI.selectNote(targetNoteId, null, targetRowId ? null : widgetId);
            setTimeout(handleResolution, 250); 
        } else if (targetNoteId) {
            handleResolution();
        } else {
            handleResolution();
        }
    }
});

// Sincronizzazione atomica iniziale e binding menu cronologia/gerarchia (Long Press + Tasto Destro)
document.addEventListener('DOMContentLoaded', () => {
    if (typeof UI !== 'undefined' && typeof UI.updateNavHistoryUI === 'function') {
        UI.updateNavHistoryUI();
    }
    [
        ['navBackBtn', () => UI.openNavHistoryMenu('navBackBtn', -1)],
        ['navForwardBtn', () => UI.openNavHistoryMenu('navForwardBtn', 1)],
        ['goUpBtn', () => UI.openGoUpMenu('goUpBtn')]
    ].forEach(([id, openMenuFn]) => {
        const btn = document.getElementById(id);
        if (!btn) return;
        let timer = null, opened = false;
        btn.addEventListener('contextmenu', (e) => { if (!btn.disabled) { e.preventDefault(); openMenuFn(); } });
        btn.addEventListener('pointercancel', () => clearTimeout(timer));
        btn.addEventListener('click', (e) => { if (btn._skipClick) { btn._skipClick = false; e.preventDefault(); e.stopImmediatePropagation(); } }, true);
        btn.addEventListener('pointerdown', (e) => {
            if (e.button !== 0 || btn.disabled) return;
            opened = false;
            timer = setTimeout(() => {
                opened = true; btn._skipClick = true;
                if (UI.Menu) UI.Menu._preventClose = true;
                openMenuFn();
            }, 350);
            window.addEventListener('pointerup', (upEv) => {
                clearTimeout(timer);
                if (!opened) return;
                const item = upEv.target && upEv.target.closest ? upEv.target.closest('.adv-menu-item') : null;
                setTimeout(() => { btn._skipClick = false; if (UI.Menu) UI.Menu._preventClose = false; }, 0);
                if (item) { btn._skipClick = false; item.click(); }
            }, { once: true });
        });
    });
});