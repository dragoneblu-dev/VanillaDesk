/**
 * editor-bookmarks.js
 * Sottomodulo di Editor.
 * Inserimento e manipolazione dei segnalibri nel testo,
 * cronjob globale in background per la notifica dei timer scaduti,
 * gestione resiliente dello Snooze e aggiornamento dinamico della sidebar.
 * Gestione note e commenti sui segnalibri con apertura Drawer dedicato,
 * supporto per a capo nel tooltip dinamico e riempimento automatico dell'icona (Icons.bookmarkFilled) se il segnalibro contiene una nota.
 * Modale stile Esporta con anteprima della nota del segnalibro e 3 opzioni su sostituzione (Copia su nuovo segnalibro, Crea nuova nota, Annulla)
 * e conferma su eliminazione di un segnalibro commentato.
 * FEAT FULL HEIGHT DRAWER: Layout a tutta altezza (height: 100%, flex: 1) per consentire all'area
 * di testo di occupare l'intero spazio verticale disponibile nel Drawer laterale.
 * FEAT CARET RESUME: Al salvataggio dell'appunto sul segnalibro, il cursore viene riposizionato istantaneamente
 * subito dopo il marker per riprendere la scrittura rapida nell'editor.
 * CLEAN I18N CALLS: Chiamate dirette a I18n.t() senza controlli ternari o stringhe di fallback duplicate.
 * FIX TREE SYNC ON INSERT: Sincronizzazione immediata di note.content prima di UI.renderTree() in insertBookmark() per aggiornare subito icona nota e simbolo "#" del capitolo.
 * FIX SNOOZE RETURN & CRON CLONES: snoozeBookmark restituisce esito booleano; initBookmarkCron limita il controllo DOM a #noteContent escludendo .block-citation.
 * FIX C2 PRESERVAZIONE SELEZIONE: _commitInsertBookmark collassa la selezione invece di cancellarla con deleteContents().
 */

Object.assign(Editor, {
    activeBookmark: null,
    _bookmarkInterval: null,
    _lastTreeMinute: null,

    getBookmarkComment: (marker) => {
        if (!marker) return '';
        const dataSpan = marker.querySelector('.bookmark-comment-data');
        if (dataSpan) return dataSpan.innerHTML.trim();
        return marker.getAttribute('data-comment') || '';
    },

    hasBookmarkComment: (marker) => {
        const raw = Editor.getBookmarkComment(marker);
        if (!raw) return false;
        const temp = document.createElement('div');
        temp.innerHTML = raw;
        return temp.textContent.replace(/[\u200B\n\r]/g, '').trim().length > 0;
    },

    hasBookmarkInHTML: (htmlContent) => {
        if (!htmlContent || !htmlContent.includes('adv-bookmark-marker')) return false;
        if (typeof DOMParser !== 'undefined') {
            const doc = new DOMParser().parseFromString(htmlContent, 'text/html');
            return !!doc.querySelector('.adv-bookmark-marker');
        }
        return /<span\b[^>]*\bclass=["'](?:[^"']*\s)?adv-bookmark-marker(?:\s[^"']*)?["']/i.test(htmlContent);
    },

    syncBookmarkIcons: (container = document) => {
        if (!container || !container.querySelectorAll || typeof Icons === 'undefined') return;
        container.querySelectorAll('.adv-bookmark-marker').forEach(marker => {
            const iconSpan = marker.querySelector('.bookmark-icon');
            if (!iconSpan) return;
            const hasNote = Editor.hasBookmarkComment(marker);
            const targetSvg = hasNote ? (Icons.bookmarkFilled || Icons.bookmark) : Icons.bookmark;
            if (iconSpan.innerHTML !== targetSvg) {
                iconSpan.innerHTML = targetSvg;
            }
        });
    },

    _buildBookmarkTooltip: (htmlContent) => {
        if (!htmlContent) return '';
        const temp = document.createElement('div');
        // Converte i <br> e i tag di blocco in ritorni a capo testuali espliciti prima di estrarre il testo
        temp.innerHTML = htmlContent.replace(/<br\s*[\/]?>/gi, '\n')
                                    .replace(/<\/p>/gi, '\n')
                                    .replace(/<\/li>/gi, '\n');
        
        const rawLines = temp.textContent.replace(/\u200B/g, '').split('\n')
            .map(l => l.trim())
            .filter(l => l.length > 0);

        if (rawLines.length === 0) return '';
        
        const safeLines = rawLines.map(l => UI.escapeHTML(l));
        return `${safeLines.join('<br>')}`;
    },

    _openBookmarkNoteModal: ({ title, desc, noteHtml, buttons }) => {
        const prevOverlay = document.getElementById('bookmarkNoteConfirmOverlay');
        if (prevOverlay) prevOverlay.remove();

        const safeNoteHtml = typeof Editor.sanitizeMiniText === 'function'
            ? Editor.sanitizeMiniText(noteHtml)
            : noteHtml;

        const overlay = document.createElement('div');
        overlay.id = 'bookmarkNoteConfirmOverlay';
        overlay.className = 'link-modal-overlay';
        overlay.style.zIndex = '10002';

        const modalIcon = (typeof Icons !== 'undefined' && (Icons.bookmarkFilled || Icons.bookmark)) || '🔖';
        const closeIcon = (typeof Icons !== 'undefined' && Icons.close) || '✕';

        overlay.innerHTML = `
            <div class="link-modal modal-animate" style="width: 580px; max-width: 95vw; max-height: 85vh;">
                <div class="link-modal-header">
                    <div class="link-modal-title">
                        <span style="display:flex; align-items:center; gap:8px;">
                            <span style="display:inline-flex; color:var(--tx-c4);">${modalIcon}</span>
                            <span>${UI.escapeHTML(title)}</span>
                        </span>
                        <button class="close-modal-btn" id="bkmModalCloseBtn">${closeIcon}</button>
                    </div>
                </div>
                <div class="link-modal-list adv-scroll-container" style="padding: 20px; display:flex; flex-direction:column; gap:12px;">
                    <div style="font-size:0.88rem; color:var(--text-secondary); line-height:1.45;">
                        ${UI.escapeHTML(desc)}
                    </div>
                    <div class="editor-content adv-scroll-container" style="background:var(--bg-color); border:1px solid var(--border-color); border-radius:6px; padding:12px 14px; max-height:220px; min-height:48px; overflow-y:auto; font-size:0.9rem; line-height:1.5; color:var(--text-primary); width:100%; box-sizing:border-box;">
                        ${safeNoteHtml}
                    </div>
                </div>
                <div id="bkmModalFooter" style="padding: 15px 20px; border-top: 1px solid var(--border-color); display:flex; justify-content:flex-end; flex-wrap:wrap; gap:10px; background:var(--sidebar-bg); border-radius: 0 0 8px 8px; flex-shrink: 0;"></div>
            </div>
        `;

        document.body.appendChild(overlay);

        const cleanup = () => {
            document.removeEventListener('keydown', onEsc, true);
            if (overlay.parentNode) overlay.remove();
        };

        const onEsc = (e) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                cleanup();
            }
        };
        document.addEventListener('keydown', onEsc, true);

        const closeBtn = overlay.querySelector('#bkmModalCloseBtn');
        if (closeBtn) closeBtn.onclick = cleanup;

        overlay.addEventListener('click', (e) => {
            if (e.target === overlay) cleanup();
        });

        const footer = overlay.querySelector('#bkmModalFooter');
        buttons.forEach(btnDef => {
            const btn = document.createElement('button');
            btn.className = btnDef.className || 'btn';
            if (btnDef.style) btn.style.cssText = btnDef.style;
            btn.textContent = btnDef.label;
            btn.onclick = () => {
                cleanup();
                if (typeof btnDef.onClick === 'function') btnDef.onClick();
            };
            footer.appendChild(btn);
        });
    },

    _commitInsertBookmark: (targetRange, existingBookmarks, importExistingComment, oldCommentHTML) => {
        const editor = document.getElementById('noteContent');
        if (!editor) return;

        if (targetRange && document.body.contains(targetRange.startContainer)) {
            editor.focus({ preventScroll: true });
            const sel = window.getSelection();
            if (sel) {
                sel.removeAllRanges();
                sel.addRange(targetRange);
            }
            Editor.savedRange = targetRange.cloneRange();
        } else {
            Editor.restoreSelection();
        }

        Editor.saveSnapshot();

        existingBookmarks.forEach(el => {
            if (document.body.contains(el)) el.remove();
        });

        const marker = document.createElement('span');
        marker.className = 'adv-bookmark-marker adv-inline-shell';
        marker.setAttribute('contenteditable', 'false');
        marker.id = 'bkm_' + Store.generateId();

        const now = new Date();
        const dateStr = now.toLocaleDateString('it-IT') + ' ' + now.toLocaleTimeString('it-IT', {hour: '2-digit', minute: '2-digit'});

        const finalCommentHTML = importExistingComment ? oldCommentHTML : '';
        const hasComment = Boolean(importExistingComment && finalCommentHTML);
        const bookmarkIcon = hasComment ? (Icons.bookmarkFilled || Icons.bookmark) : Icons.bookmark;
        marker.innerHTML = `<span class="bookmark-icon">${bookmarkIcon}</span><span class="bookmark-comment-data" style="display:none;">${finalCommentHTML}</span>`;
        marker.setAttribute('data-date', dateStr);

        if (hasComment) {
            const tooltipStr = Editor._buildBookmarkTooltip(finalCommentHTML);
            if (tooltipStr) {
                marker.setAttribute('data-tooltip', tooltipStr);
            }
        }

        const sel = window.getSelection();

        if (sel && sel.rangeCount > 0) {
            const range = sel.getRangeAt(0);
            if (!range.collapsed) {
                range.collapse(true);
            }
            
            // Cuscinetti simmetrici conformi prima e dopo l'inline shell
            const zwsBefore = document.createTextNode('\u200B');
            const zwsAfter = document.createTextNode('\u200B');
            
            range.insertNode(zwsAfter);
            range.insertNode(marker);
            range.insertNode(zwsBefore);
            
            const newRange = document.createRange();
            newRange.setStart(zwsAfter, zwsAfter.length);
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);

            // Reset esplicito di comandi ereditati dal contesto per evitare grassetto involontario
            if (document.queryCommandState('bold')) {
                try { document.execCommand('bold', false, null); } catch (err) {}
            }
        } else {
            editor.appendChild(marker);
        }

        Editor.syncCurrentNoteFromDOM({ forceDirty: true });
        Store.triggerAutoSave();
        if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree(); 

        Editor.initBookmarkCron();
    },

    insertBookmark: () => {
        const editor = document.getElementById('noteContent');
        if (!editor) return;

        // Ripristina la selezione prima di controllare/salvare il range per la creazione
        Editor.restoreSelection();
        const sel = window.getSelection();
        const savedBookmarkRange = (sel && sel.rangeCount > 0 && editor.contains(sel.anchorNode))
            ? sel.getRangeAt(0).cloneRange()
            : null;

        // Individua eventuali segnalibri già presenti nella pagina
        const existingBookmarks = Array.from(editor.querySelectorAll('.adv-bookmark-marker'));
        let oldCommentHTML = '';
        let hasCommentedExisting = false;

        for (const b of existingBookmarks) {
            if (Editor.hasBookmarkComment(b)) {
                hasCommentedExisting = true;
                oldCommentHTML = Editor.getBookmarkComment(b);
                break;
            }
        }

        if (!hasCommentedExisting) {
            Editor._commitInsertBookmark(savedBookmarkRange, existingBookmarks, false, '');
            return;
        }

        Editor._openBookmarkNoteModal({
            title: I18n.t('bookmarks.modal_replace_title'),
            desc: I18n.t('bookmarks.modal_replace_desc'),
            noteHtml: oldCommentHTML,
            buttons: [
                {
                    label: I18n.t('common.cancel'),
                    className: 'btn'
                },
                {
                    label: I18n.t('bookmarks.modal_btn_new_empty'),
                    className: 'btn',
                    onClick: () => Editor._commitInsertBookmark(savedBookmarkRange, existingBookmarks, false, '')
                },
                {
                    label: I18n.t('bookmarks.modal_btn_copy_note'),
                    className: 'btn btn-primary',
                    onClick: () => Editor._commitInsertBookmark(savedBookmarkRange, existingBookmarks, true, oldCommentHTML)
                }
            ]
        });
    },

    addBookmarkTimer: (id) => {
        const marker = document.getElementById(id);
        if (!marker) return;
        
        let currentExpire = parseInt(marker.getAttribute('data-timer-expire')) || 0;
        const now = Date.now();
        
        // Aggiunge 15 minuti (900.000 ms)
        if (currentExpire > now) {
            currentExpire += 900000;
        } else {
            currentExpire = now + 900000;
        }
        
        marker.setAttribute('data-timer-expire', currentExpire.toString());

        // Sincronizza immediatamente il content della nota attiva per allineare l'albero
        Editor.syncCurrentNoteFromDOM({ forceDirty: true });

        Store.triggerAutoSave();
        Editor.updateBookmarkMenuDisplay(marker);
        if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree();
        Editor.initBookmarkCron();
    },

    clearBookmarkTimer: (id) => {
        const marker = document.getElementById(id);
        if (!marker) return;
        marker.removeAttribute('data-timer-expire');

        // Sincronizza immediatamente la rimozione dell'attributo nel content della nota attiva
        Editor.syncCurrentNoteFromDOM({ forceDirty: true });

        Store.triggerAutoSave();
        Editor.updateBookmarkMenuDisplay(marker);
        if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree();
    },

    snoozeBookmark: (noteId, bookmarkId, minutes) => {
        if (!noteId) return false;
        const newExpire = Date.now() + (minutes * 60 * 1000);
        let updated = false;

        // 1. Gestione nota attiva a video
        if (AppState.currentNoteId === noteId) {
            const marker = (bookmarkId ? document.getElementById(bookmarkId) : null) || 
                           document.querySelector('#noteContent .adv-bookmark-marker');
            
            if (marker) {
                if (!marker.id) marker.id = bookmarkId || ('bkm_' + Store.generateId());
                marker.setAttribute('data-timer-expire', newExpire.toString());
                
                if (Editor.activeBookmark === marker) {
                    Editor.updateBookmarkMenuDisplay(marker);
                }
                
                if (Editor.syncCurrentNoteFromDOM({ noteId, forceDirty: true })) {
                    updated = true;
                } else if (document.getElementById('noteContent') && Store.getNote(noteId)) {
                    updated = true;
                }
            }
        }

        // 2. Gestione nota in background
        if (!updated) {
            const note = Store.getNote(noteId);
            if (note && note.content) {
                let regex = bookmarkId ? new RegExp(`(<span[^>]*id=["']${bookmarkId}["'][^>]*)(>)`, 'i') : null;
                
                if (!regex || !regex.test(note.content)) {
                    regex = /(<span[^>]*class=["'][^"']*adv-bookmark-marker[^"']*["'][^>]*)(>)/i;
                }

                if (regex.test(note.content)) {
                    let tagContent = note.content.match(regex)[1];
                    tagContent = tagContent.replace(/\s*data-timer-expire=["']\d+["']/gi, '');
                    if (!tagContent.includes('id=')) {
                        tagContent += ` id="${bookmarkId || ('bkm_' + Store.generateId())}"`;
                    }
                    tagContent += ` data-timer-expire="${newExpire}"`;
                    note.content = note.content.replace(regex, `${tagContent}>`);
                    note._isDirty = true;
                    note.updatedAt = new Date().toISOString();
                    updated = true;
                }
            }
        }

        if (updated) {
            Store.triggerAutoSave();
            if (typeof UI !== 'undefined') {
                if (UI.renderTree) UI.renderTree();
                if (UI.showToast) UI.showToast(I18n.t('bookmarks.toast_snoozed', { minutes: minutes }), "info");
            }
        }

        return updated;
    },

    updateBookmarkMenuDisplay: (marker) => {
        const popover = document.getElementById('adv-bookmark-popover');
        if (!popover || Editor.activeBookmark !== marker) return;
        
        const displaySpan = document.getElementById('bkm-timer-display');
        const clearBtn = document.getElementById('bkm-timer-clear');
        
        const expire = parseInt(marker.getAttribute('data-timer-expire')) || 0;
        const now = Date.now();
        
        if (expire > now) {
            const diffSec = Math.round((expire - now) / 1000);
            const mins = Math.floor(diffSec / 60);
            const secs = diffSec % 60;
            if (displaySpan) displaySpan.innerHTML = `&nbsp;[${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}]`;
            if (clearBtn) clearBtn.style.display = 'inline-flex';
        } else {
            if (displaySpan) displaySpan.innerHTML = '';
            if (clearBtn) clearBtn.style.display = 'none';
        }
    },

    showBookmarkMenu: (marker) => {
        Editor.hideBookmarkMenu();
        Editor.activeBookmark = marker;
        const dateStr = marker.getAttribute('data-date') || I18n.t('bookmarks.date_unknown');
        
        if (!marker.id) {
            marker.id = 'bkm_' + Store.generateId();
            Store.triggerAutoSave();
        }

        const hasComment = Editor.hasBookmarkComment(marker);
        const commentColor = hasComment ? 'color:var(--accent-color);' : 'color:var(--text-secondary);';
        const commentTitle = hasComment ? I18n.t('bookmarks.comment_edit_title') : I18n.t('bookmarks.comment_add_title');

        const popover = document.createElement('div');
        popover.id = 'adv-bookmark-popover';
        popover.className = 'adv-floating-popover';
        
        popover.innerHTML = `
            <button class="adv-icon-btn" style="padding: 2px 6px; margin: 0; color:var(--text-primary); font-size:0.75rem; font-weight:bold;" onclick="Editor.addBookmarkTimer('${marker.id}')" title="${I18n.t('bookmarks.btn_add_15m')}">
                <span style="display:inline-flex; align-items:center; gap:4px; color:var(--accent-color);">${Icons.time}</span>
                <span id="bkm-timer-display" style="font-family:monospace;"></span>
            </button>
            <button id="bkm-timer-clear" class="adv-icon-btn danger" style="padding: 2px 4px; margin: 0; display:none;" onclick="Editor.clearBookmarkTimer('${marker.id}')" title="${I18n.t('bookmarks.btn_clear_timer')}">${Icons.close}</button>
            
            <button id="bkm-comment-btn" class="adv-icon-btn" style="padding: 2px 6px; margin: 0; ${commentColor} font-size:0.75rem;" onclick="Editor.openBookmarkCommentDrawer('${marker.id}')" title="${commentTitle}">
                <span style="display:inline-flex; align-items:center; gap:4px;">${Icons.noteInline}</span>
            </button>

            <div style="width:1px; height:16px; background:var(--border-color); margin: 0 4px;"></div>
            <span style="font-size: 0.75rem; color: var(--text-secondary); font-weight: bold; margin: 0 6px; white-space: nowrap;">${I18n.t('bookmarks.label_placed_on', { date: dateStr })}</span>
            <div style="width:1px; height:16px; background:var(--border-color); margin: 0 2px;"></div>
            <button class="adv-icon-btn danger" style="padding: 2px 4px; margin: 0;" onclick="Editor.deleteBookmark()" title="${I18n.t('bookmarks.btn_delete')}">${Icons.trash}</button>
        `;
        
        document.body.appendChild(popover);
        Editor.updateBookmarkMenuDisplay(marker);

        const rect = marker.getBoundingClientRect();
        let top = rect.bottom + window.scrollY + 5;
        let left = rect.left + window.scrollX - (popover.offsetWidth / 2) + (rect.width / 2);

        if (left < 10) left = 10;
        if (left + popover.offsetWidth > window.innerWidth - 10) left = window.innerWidth - popover.offsetWidth - 10;
        if (top + popover.offsetHeight > window.innerHeight + window.scrollY) top = rect.top + window.scrollY - popover.offsetHeight - 5;

        popover.style.top = top + 'px';
        popover.style.left = left + 'px';

        popover.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
        popover.addEventListener('click', e => e.stopPropagation());
    },

    openBookmarkCommentDrawer: (markerId) => {
        if (!AppState.isEditMode) return;

        const marker = document.getElementById(markerId);
        if (!marker) return;

        Editor.hideBookmarkMenu();
        Editor.activeBookmark = marker;

        const currentHTML = Editor.getBookmarkComment(marker);

        const bodyHTML = `
            <div style="display:flex; flex-direction:column; height:100%; gap:10px;">
                <div style="background: rgba(0,0,0,0.02); border: 1px solid var(--border-color); border-radius: 6px; padding: 10px; display:flex; flex-direction:column; flex:1; min-height:0;">
                    <div class="toolbar" style="margin-bottom: 10px; padding: 0; border: none; background: transparent; flex-shrink:0;">
                        <button class="adv-icon-btn" onclick="document.execCommand('bold', false, null)" title="${I18n.t('toolbar.bold')}"><b>B</b></button>
                        <button class="adv-icon-btn" onclick="document.execCommand('italic', false, null)" title="${I18n.t('toolbar.italic')}"><i>I</i></button>
                        <button class="adv-icon-btn" onclick="document.execCommand('underline', false, null)" title="${I18n.t('toolbar.underline')}"><u>U</u></button>
                        <div style="width:1px; height:15px; background:var(--border-color); margin:0 5px;"></div>
                        <button class="adv-icon-btn" onclick="document.execCommand('insertUnorderedList', false, null)" title="${I18n.t('format_lists.bullet_list')}"><b>•</b></button>
                    </div>
                    <div id="bookmarkCommentInput" class="editor-content adv-scroll-container" contenteditable="true" style="outline: none; flex:1; min-height:0; background:var(--bg-color); border:1px solid var(--border-color); padding:12px; border-radius:4px; overflow-y:auto; line-height:1.5;">${currentHTML}</div>
                </div>
            </div>
        `;

        const footerHTML = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="Editor.saveBookmarkComment('${markerId}')" style="gap:1px">${I18n.t('bookmarks.btn_save_comment')} (Ctrl +<span style="display:inline-flex; vertical-align:middle;">${Icons.returnKey}</span>)</button>
        `;

        UI.openDrawer(I18n.t('bookmarks.drawer_comment_title'), bodyHTML, footerHTML);

        setTimeout(() => {
            const input = document.getElementById('bookmarkCommentInput');
            if (input) {
                input.focus();
                input.addEventListener('keydown', (e) => {
                    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                        e.preventDefault();
                        Editor.saveBookmarkComment(markerId);
                    }
                });
            }
        }, 50);
    },

    saveBookmarkComment: (markerId) => {
        const input = document.getElementById('bookmarkCommentInput');
        const marker = document.getElementById(markerId);
        if (!input || !marker) return;

        // Pulizia tramite la procedura unica centralizzata in Editor.sanitizeMiniText
        const newHTML = typeof Editor.sanitizeMiniText === 'function' 
            ? Editor.sanitizeMiniText(input.innerHTML) 
            : input.innerHTML.trim();

        Editor.saveSnapshot();

        let dataSpan = marker.querySelector('.bookmark-comment-data');
        if (!dataSpan) {
            dataSpan = document.createElement('span');
            dataSpan.className = 'bookmark-comment-data';
            dataSpan.style.display = 'none';
            marker.appendChild(dataSpan);
        }
        dataSpan.innerHTML = newHTML;

        const iconSpan = marker.querySelector('.bookmark-icon');
        if (iconSpan && typeof Icons !== 'undefined') {
            iconSpan.innerHTML = Editor.hasBookmarkComment(marker)
                ? (Icons.bookmarkFilled || Icons.bookmark)
                : Icons.bookmark;
        }

        // Imposta o rimuove il tooltip dinamico per l'hover testuale preservando le righe multiple (<br>)
        const tooltipStr = Editor._buildBookmarkTooltip(newHTML);
        if (tooltipStr) {
            marker.setAttribute('data-tooltip', tooltipStr);
        } else {
            marker.removeAttribute('data-tooltip');
        }

        // Sincronizza nel content della nota corrente impostando _isDirty a true
        Editor.syncCurrentNoteFromDOM({ forceDirty: true });

        Store.triggerAutoSave();
        if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree();
        UI.closeDrawer();

        // Riposiziona il cursore subito dopo il segnalibro per riprendere a scrivere immediatamente
        if (typeof Editor.setCaretAfterInlineElement === 'function' && marker) {
            Editor.setCaretAfterInlineElement(marker);
        }
    },

    hideBookmarkMenu: () => {
        const existing = document.getElementById('adv-bookmark-popover');
        if (existing) existing.remove();
        Editor.activeBookmark = null;
    },

    deleteBookmark: () => {
        const targetBookmark = Editor.activeBookmark;
        if (!targetBookmark) {
            Editor.hideBookmarkMenu();
            return;
        }

        const commitDelete = () => {
            if (!document.body.contains(targetBookmark)) return;
            Editor.saveSnapshot();
            targetBookmark.remove();
            Editor.syncCurrentNoteFromDOM({ forceDirty: true });
            Store.triggerAutoSave();
            if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree();
        };

        if (!Editor.hasBookmarkComment(targetBookmark)) {
            commitDelete();
            Editor.hideBookmarkMenu();
            return;
        }

        const noteHtml = Editor.getBookmarkComment(targetBookmark);
        Editor.hideBookmarkMenu();

        Editor._openBookmarkNoteModal({
            title: I18n.t('bookmarks.modal_delete_title'),
            desc: I18n.t('bookmarks.modal_delete_desc'),
            noteHtml,
            buttons: [
                {
                    label: I18n.t('common.cancel'),
                    className: 'btn'
                },
                {
                    label: I18n.t('bookmarks.btn_delete'),
                    className: 'btn',
                    style: 'background:var(--danger-color); border-color:var(--danger-color); color:#fff;',
                    onClick: commitDelete
                }
            ]
        });
    },

    initBookmarkCron: () => {
        if (!Editor._bookmarkInterval) {
            Editor._bookmarkInterval = setInterval(() => {
                const now = Date.now();
                let needsSave = false;

                // 1. Controllo nel DOM Visibile (Nota Corrente, esclusi cloni in minimappa/anteprime/citazioni)
                const editorEl = document.getElementById('noteContent');
                const visibleMarkers = editorEl
                    ? Array.from(editorEl.querySelectorAll('.adv-bookmark-marker[data-timer-expire]')).filter(m => !m.closest('.block-citation'))
                    : [];
                visibleMarkers.forEach(m => {
                    const exp = parseInt(m.getAttribute('data-timer-expire'));
                    if (now >= exp) {
                        const bkmId = m.id || ('bkm_' + Store.generateId());
                        m.id = bkmId;

                        m.removeAttribute('data-timer-expire');

                        // Sincronizza subito il content della nota corrente prima dell'attivazione dell'allarme
                        Editor.syncCurrentNoteFromDOM({ forceDirty: true });

                        needsSave = true;

                        if (typeof UI !== 'undefined' && UI.Alarm) {
                            UI.Alarm.trigger(I18n.t('bookmarks.timer_expired_current'), {
                                noteId: AppState.currentNoteId,
                                bookmarkId: bkmId
                            });
                        }
                        
                        if (Editor.activeBookmark === m) {
                            Editor.updateBookmarkMenuDisplay(m);
                        }
                    } else if (Editor.activeBookmark === m) {
                        Editor.updateBookmarkMenuDisplay(m);
                    }
                });

                // 2. Controllo Globale in Background (su AppState.notes)
                if (AppState.notes) {
                    AppState.notes.forEach(note => {
                        if (!note.content) return;
                        
                        const regex = /<span[^>]*class=["'][^"']*adv-bookmark-marker[^"']*["'][^>]*data-timer-expire=["'](\d+)["'][^>]*>/gi;
                        let match;
                        let noteModified = false;
                        
                        while ((match = regex.exec(note.content)) !== null) {
                            const expTime = parseInt(match[1]);
                            if (now >= expTime) {
                                const originalTag = match[0];
                                
                                let tagWithId = originalTag;
                                let idMatch = originalTag.match(/id=["'](bkm_[^"']+)["']/i);
                                let bkmId = idMatch ? idMatch[1] : ('bkm_' + Store.generateId());
                                if (!idMatch) {
                                    tagWithId = originalTag.replace('<span', `<span id="${bkmId}"`);
                                }

                                const cleanedTag = tagWithId.replace(/\s*data-timer-expire=["']\d+["']/, '');
                                note.content = note.content.replace(originalTag, cleanedTag);
                                note._isDirty = true;
                                noteModified = true;
                                needsSave = true;

                                if (typeof UI !== 'undefined' && UI.Alarm && note.id !== AppState.currentNoteId) {
                                    const safeTitle = (note.title || I18n.t('editor.untitled')).replace(/'/g, "\\'");
                                    
                                    const actionHtml = `
                                        <div style="margin-top: 5px;">
                                            <button class="btn" style="padding: 4px 8px; font-size: 0.8rem; border-color: var(--border-color); color: var(--text-primary);" onclick="UI.Alarm.stop(this.closest('.toast-msg').id); UI.selectNote('${note.id}')">
                                                <span style="display:inline-flex; align-items:center; gap:5px;">${Icons.arrowRightUp} ${I18n.t('bookmarks.open_note_action', { title: safeTitle })}</span>
                                            </button>
                                        </div>
                                    `;
                                    UI.Alarm.trigger(I18n.t('bookmarks.timer_expired_background', { actionHtml }), {
                                        noteId: note.id,
                                        bookmarkId: bkmId
                                    });
                                }
                            }
                        }
                        if (noteModified) note.updatedAt = new Date().toISOString();
                    });
                }

                // 3. Aggiornamento periodico della vista Segnalibri nella Sidebar (ogni 60 secondi)
                const currentMinute = Math.floor(now / 60000);
                if (Editor._lastTreeMinute !== currentMinute) {
                    Editor._lastTreeMinute = currentMinute;
                    if (AppState.showBookmarksInTree && typeof UI !== 'undefined' && UI.renderTree) {
                        UI.renderTree();
                    }
                }

                if (needsSave && typeof Store !== 'undefined') {
                    Store.triggerAutoSave();
                    if (typeof UI !== 'undefined' && UI.renderTree) UI.renderTree();
                }

            }, 1000);
        }
    }
});

document.addEventListener('DOMContentLoaded', () => {
    setTimeout(Editor.initBookmarkCron, 1000);
});