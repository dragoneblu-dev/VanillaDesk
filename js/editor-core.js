/**
 * editor-core.js
 * Inizializzazione editor, ciclo di vita e gestione dei contesti.
 * Modulo snello: Caret Engine estratto in 'editor-caret.js', Sanitizer/Storage estratto in 'editor-sanitizer.js'.
 * Include:
 * - Media hydration e placeholder per immagini non trovate (loadAssetOnDemand, hydrateMedia, getBrokenImagePlaceholder).
 * - Modalità avanzata Raw HTML Source Editor a tutto schermo (openRawHtmlEditor, applyRawHtml, copyRawHtmlToClipboard).
 * - Boundary enforcement, selezione widget e smart escape dai blocchi (enforceBoundaries, handleSmartClickEscape).
 * - Ispezione del contesto di selezione per la toolbar (checkContext, editContextElement, toggleAdvancedToolbar con esclusione di #btnUndo e #btnRedo indipendente dalla lingua).
 * - Compattazione progressiva della toolbar (updateToolbarOverflow, scrollToolbarOverflow): nasconde prima le etichette di Inserisci/Blocchi e mostra "»" solo se ancora in overflow.
 * - Disattivazione del marcatore rotto se l'immagine possiede data-image-ref ed è in corso il recupero da IDB/disco.
 * - Supporto alla lettura asincrona di Blob fisici da IndexedDB in modalità Browser.
 * - FIX TOC IN COLONNE: getChapterHeaders include i titoli (h1-h3) dentro .widget-type-columns mantenendo esclusi .block-citation e gli altri widget.
 */

const Editor = {
    currentContext: null,
    selectedWidget: null,

    audioCache: {}, 
    imageCache: {},
    _pendingAssetPromises: new Map(),

    syncCurrentNoteFromDOM: ({ noteId = null, useCleanHTML = false, forceDirty = false, updateTimestamp = true } = {}) => {
        const targetId = noteId || (typeof AppState !== 'undefined' ? AppState.currentNoteId : null);
        if (!targetId || typeof Store === 'undefined') return false;
        const note = Store.getNote(targetId);
        const editorEl = document.getElementById('noteContent');
        if (!note || !editorEl) return false;

        const nextHtml = (useCleanHTML && typeof Editor.getCleanHTML === 'function')
            ? Editor.getCleanHTML()
            : Editor.minifyHTMLForStorage(editorEl.innerHTML);

        const changed = Boolean(nextHtml && nextHtml !== note.content);
        if (changed || forceDirty) {
            note.content = nextHtml;
            note._isDirty = true;
            if (updateTimestamp) {
                note.updatedAt = new Date().toISOString();
            }
        }
        return changed;
    },

    isEmptyBlock: (el) => {
        if (!el || el.id === 'noteContent') return false;
        if (el.querySelector && el.querySelector('.adv-widget-shell, .adv-inline-shell, img, audio, iframe, table')) {
            return false;
        }
        return (el.textContent || '').replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim() === '';
    },

    getChapterHeaders: (root) => {
        if (!root || !root.querySelectorAll) return [];
        return Array.from(root.querySelectorAll('h1, h2, h3')).filter(h => {
            if (h.closest('.block-citation')) return false;
            const shell = h.closest('.adv-widget-shell');
            return !shell || shell.classList.contains('widget-type-columns');
        });
    },

    updateToolbarOverflow: () => {
        const tb = document.getElementById('editorToolbar');
        const btn = document.getElementById('btnToolbarOverflow');
        if (!tb || !btn) return;

        if (tb.classList.contains('hidden') || tb.clientWidth === 0) {
            tb.classList.remove('compact-labels');
            btn.classList.add('hidden');
            return;
        }

        tb.classList.remove('compact-labels');
        if (tb.scrollWidth > tb.clientWidth + 2) {
            tb.classList.add('compact-labels');
        }

        const hasOverflow = tb.scrollWidth > tb.clientWidth + 2;
        if (!hasOverflow) {
            btn.classList.add('hidden');
            return;
        }

        btn.classList.remove('hidden');
        const atEnd = tb.scrollLeft + tb.clientWidth >= tb.scrollWidth - 4;
        btn.textContent = atEnd ? '«' : '»';
    },

    scrollToolbarOverflow: () => {
        const tb = document.getElementById('editorToolbar');
        if (!tb) return;

        const atEnd = tb.scrollLeft + tb.clientWidth >= tb.scrollWidth - 4;
        if (atEnd) {
            tb.scrollTo({ left: 0, behavior: 'smooth' });
        } else {
            tb.scrollBy({ left: 180, behavior: 'smooth' });
        }
    },

    // Genera un Data-URI SVG per mostrare chiaramente a schermo un'immagine
    getBrokenImagePlaceholder: (ref = '') => {
        const cleanRef = (ref || I18n.t('editor_core.missing_image'))
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;');

        const isWorkspaceDisconnected = !AppState.assetsHandle && AppState.storageMode !== 'idb';

        if (isWorkspaceDisconnected) {
            const titleText = I18n.t('editor_core.waiting_workspace_title');
            const descText = I18n.t('editor_core.waiting_workspace_desc');

            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="110" viewBox="0 0 380 110">
                <rect x="2" y="2" width="376" height="106" rx="8" fill="#f0f9ff" stroke="#38bdf8" stroke-width="2" stroke-dasharray="6,4"/>
                <g transform="translate(16, 28)">
                    <rect x="0" y="0" width="48" height="48" rx="8" fill="#e0f2fe" stroke="#38bdf8" stroke-width="1.5"/>
                    <path d="M10 16 L22 16 L26 20 L38 20 A2 2 0 0 1 40 22 L40 34 A2 2 0 0 1 38 36 L10 36 A2 2 0 0 1 8 34 L8 18 A2 2 0 0 1 10 16 Z" fill="#0284c7" opacity="0.75"/>
                </g>
                <text x="76" y="42" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="13" font-weight="bold" fill="#0369a1">${titleText}</text>
                <text x="76" y="62" font-family="monospace" font-size="11" fill="#0284c7">${cleanRef.length > 34 ? cleanRef.slice(0, 31) + '...' : cleanRef}</text>
                <text x="76" y="80" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="10.5" fill="#0c4a6e" opacity="0.85">${descText}</text>
            </svg>`;
            return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
        }
        
        // Segnaposto standard per file effettivamente mancante da disco
        const brokenTitle = I18n.t('editor_core.broken_image_title');
        const brokenDesc = I18n.t('editor_core.broken_image_desc');
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="340" height="110" viewBox="0 0 340 110">
            <rect x="2" y="2" width="336" height="106" rx="8" fill="#fff5f5" stroke="#ef4444" stroke-width="2" stroke-dasharray="6,4"/>
            <g transform="translate(16, 28)">
                <rect x="0" y="0" width="48" height="48" rx="8" fill="#fee2e2" stroke="#f87171" stroke-width="1.5"/>
                <path d="M14 34 L22 22 L28 30 L34 20 L40 34 Z" fill="#ef4444" opacity="0.6"/>
                <circle cx="18" cy="14" r="4" fill="#ef4444" opacity="0.6"/>
                <line x1="6" y1="42" x2="42" y2="6" stroke="#dc2626" stroke-width="3" stroke-linecap="round"/>
            </g>
            <text x="76" y="42" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="14" font-weight="bold" fill="#991b1b">${brokenTitle}</text>
            <text x="76" y="62" font-family="monospace" font-size="11" fill="#b91c1c">${cleanRef.length > 32 ? cleanRef.slice(0, 29) + '...' : cleanRef}</text>
            <text x="76" y="80" font-family="-apple-system, BlinkMacSystemFont, Segoe UI, Roboto, sans-serif" font-size="11" fill="#7f1d1d" opacity="0.8">${brokenDesc}</text>
        </svg>`;
        return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    },

    markImageBroken: (img, ref = '') => {
        if (!img) return;
        img.classList.add('broken-image');
        img.removeAttribute('src');
        img.setAttribute('data-broken', 'true');
        img.src = Editor.getBrokenImagePlaceholder(ref);
        
        const isDisconnected = !AppState.assetsHandle && AppState.storageMode !== 'idb';
        const tooltip = isDisconnected 
            ? I18n.t('editor_core.waiting_workspace_tooltip')
            : I18n.t('editor_core.broken_image_tooltip', { ref });
        img.setAttribute('title', tooltip);
    },

    handleImageError: (img) => {
        if (!img || img.getAttribute('data-broken') === 'true') return;
        const ref = img.getAttribute('data-image-ref');

        // Se l'immagine possiede un riferimento fisico valido ed è in corso o in attesa di caricamento asincrono, non bloccarla subito
        if (ref && (!img.hasAttribute('src') || img.getAttribute('src') === '')) {
            return;
        }

        const fallbackRef = ref || img.getAttribute('alt') || I18n.t('editor_core.image_label');
        Editor.markImageBroken(img, fallbackRef);
    },

    // Caricamento asincrono on-demand (JIT) di singoli asset da disco (FSAA) o IndexedDB
    loadAssetOnDemand: async (ref, type) => {
        if (!ref) return null;
        if (type === 'img' && Editor.imageCache[ref]) return Editor.imageCache[ref];
        if (type === 'aud' && Editor.audioCache[ref]) return Editor.audioCache[ref];

        const cacheKey = `${type}:${ref}`;
        if (Editor._pendingAssetPromises.has(cacheKey)) {
            return Editor._pendingAssetPromises.get(cacheKey);
        }

        const promise = (async () => {
            try {
                // 1. CARICAMENTO DA INDEXEDDB (Modalità Browser)
                if (AppState.storageMode === 'idb' && AppState.workspaceId && typeof Store.idbGetAsset === 'function') {
                    console.log(`[Asset Loader] Richiesta asset "${ref}" (${type}) per workspace IDB: ${AppState.workspaceId}...`);
                    const record = await Store.idbGetAsset(AppState.workspaceId, ref);
                    if (record && record.blob) {
                        const url = URL.createObjectURL(record.blob);
                        if (type === 'img') Editor.imageCache[ref] = url;
                        if (type === 'aud') Editor.audioCache[ref] = url;
                        console.log(`[Asset Loader] Asset "${ref}" caricato con successo da IndexedDB (${record.blob.size} bytes).`);
                        return url;
                    } else {
                        console.warn(`[Asset Loader] Record per asset "${ref}" non trovato in idb_assets.`);
                        return null;
                    }
                }

                // 2. CARICAMENTO DA FILE SYSTEM ACCESS API (Cartella PC)
                if (AppState.assetsHandle) {
                    const fileHandle = await AppState.assetsHandle.getFileHandle(ref, { create: false });
                    const file = await fileHandle.getFile();
                    const url = URL.createObjectURL(file);

                    if (type === 'img') Editor.imageCache[ref] = url;
                    if (type === 'aud') Editor.audioCache[ref] = url;

                    return url;
                }

                return null;
            } catch (err) {
                console.warn(`[LAZY ASSET] Asset "${ref}" non reperibile:`, err);
                return null;
            } finally {
                Editor._pendingAssetPromises.delete(cacheKey);
            }
        })();

        Editor._pendingAssetPromises.set(cacheKey, promise);
        return promise;
    },

    hydrateMedia: (container) => {
        if (!container) return;

        const imgElements = container.querySelectorAll('img[data-image-ref]');
        const audElements = container.querySelectorAll('audio[data-audio-ref]');

        // FAST-PATH: Se la nota non contiene immagini o audio con riferimenti, esce istantaneamente senza mutare il DOM
        if (imgElements.length === 0 && audElements.length === 0) {
            return;
        }

        imgElements.forEach(img => {
            const ref = img.getAttribute('data-image-ref');
            if (!ref) return;

            // Se l'asset è già presente nella cache volatile della sessione, assegna subito l'URL
            if (Editor.imageCache && Editor.imageCache[ref]) {
                img.setAttribute('src', Editor.imageCache[ref]);
                img.classList.remove('broken-image');
                img.removeAttribute('data-broken');
                img.removeAttribute('title');
            } else {
                // Caricamento on-demand asincrono dal disco (solo per questa immagine)
                Editor.loadAssetOnDemand(ref, 'img').then(url => {
                    if (url) {
                        if (document.body.contains(img)) {
                            img.setAttribute('src', url);
                            img.classList.remove('broken-image');
                            img.removeAttribute('data-broken');
                            img.removeAttribute('title');
                        }
                    } else {
                        Editor.markImageBroken(img, ref);
                    }
                });
            }
        });

        // Controlla immagini esterne o senza data-image-ref con src mancante
        container.querySelectorAll('img:not([data-image-ref])').forEach(img => {
            const src = img.getAttribute('src');
            if (!src || src.trim() === '') {
                Editor.markImageBroken(img, img.getAttribute('alt') || I18n.t('editor_core.external_image'));
            }
        });

        audElements.forEach(aud => {
            const ref = aud.getAttribute('data-audio-ref');
            if (!ref) return;

            if (Editor.audioCache && Editor.audioCache[ref]) {
                aud.setAttribute('src', Editor.audioCache[ref]);
            } else {
                // Caricamento on-demand asincrono dal disco (solo per questa traccia audio)
                Editor.loadAssetOnDemand(ref, 'aud').then(url => {
                    if (url && document.body.contains(aud)) {
                        aud.setAttribute('src', url);
                    }
                });
            }
        });
    },

    clearWidgetSelection: () => {
        if (Editor.selectedWidget) {
            Editor.selectedWidget.classList.remove('adv-widget-selected');
            Editor.selectedWidget = null;
        }
        document.querySelectorAll('.adv-widget-selected').forEach(el => el.classList.remove('adv-widget-selected'));
    },

    handleImageUpload: async (input) => {
        if (!input.files || !input.files[0]) return;
        
        if (!AppState.assetsHandle && AppState.storageMode !== 'idb') {
            alert(I18n.t('editor_core.alert_no_workspace_upload'));
            input.value = '';
            return;
        }

        Editor.saveSnapshot();
        const file = input.files[0];
        
        if (typeof UI !== 'undefined' && UI.showToast) {
            UI.showToast(I18n.t('editor_core.toast_saving_image'), "info");
        }
        
        const fileName = await Store.saveAsset(file, 'img');
        
        if (fileName) {
            const blobUrl = Editor.imageCache[fileName];
            const safeName = (file.name || fileName).replace(/"/g, '&quot;');
            
            Editor.restoreSelection();
            document.execCommand('insertHTML', false, `<img src="${blobUrl}" data-image-ref="${fileName}" alt="${safeName}" onerror="Editor.handleImageError(this)"><p><br></p>`);
            Store.triggerAutoSave();
        }
        
        input.value = '';
    },

    enforceBoundaries: () => {
        const editor = document.getElementById('noteContent');
        if (!editor) return;

        const protectedBlocks = editor.querySelectorAll(WidgetManager.blockSelector + ', ' + WidgetManager.inlineSelector);
        protectedBlocks.forEach(el => {
            if (el.getAttribute('contenteditable') !== 'false') {
                el.setAttribute('contenteditable', 'false');
            }
        });
        Editor._ensureLastLineBreak(editor);
    },
    
    _ensureLastLineBreak: (editorEl) => {
        if (!editorEl) return;
        const lastChild = editorEl.lastElementChild;
        if (lastChild && (WidgetManager.isProtectedBlock(lastChild) || ['H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'IMG'].includes(lastChild.tagName))) {
            const p = document.createElement('p');
            p.innerHTML = '<br>';
            editorEl.appendChild(p);
        }
    },

    handleSmartClickEscape: (e) => {
        if (!AppState.isEditMode) return;
        
        let target = e.target;
        if (target && target.nodeType === 3) target = target.parentNode;
        if (!target || !target.closest) return;

        // Non impedire il click nativo su campi di input o textarea
        if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA') return;

        const shell = target.closest('.adv-widget-shell, .adv-inline-shell');
        if (!shell) return;

        Editor.clearWidgetSelection();

        if (typeof WidgetManager !== 'undefined') {
            if (WidgetManager.isInsideEditableWidgetArea(target)) {
                return;
            }
        }

        // Whitelist per permettere l'interazione HTML5 Drag e Click su controlli di modulo
        if (target.closest('th, td, .widget-drag-handle, .widget-options-btn, .adv-tool-btn, .adv-add-btn, .adv-icon-btn, .adv-table-header, .btn, .action-btn-run, .adv-btn-icon-trigger, .snippet-copy-btn, .inline-note-marker, .adv-board-card, .adv-cal-event-std, .adv-cal-event-abs')) {
            return;
        }

        const rect = shell.getBoundingClientRect();
        const isInline = shell.classList.contains('adv-inline-shell');
        
        const isBottomOrRightHalf = isInline 
            ? e.clientX > rect.left + (rect.width / 2) 
            : e.clientY > rect.top + (rect.height / 2);

        let targetNode = isBottomOrRightHalf ? shell.nextSibling : shell.previousSibling;
        const editorEl = document.getElementById('noteContent');
        
        if (targetNode && targetNode.nodeType === 3) {
            if (editorEl) editorEl.focus({ preventScroll: true });
            const sel = window.getSelection();
            const range = document.createRange();
            range.setStart(targetNode, isBottomOrRightHalf ? 0 : targetNode.length);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            e.preventDefault();
            e.stopPropagation();
        } else if (targetNode && targetNode.nodeType === 1 && !WidgetManager.isProtectedBlock(targetNode)) {
            if (editorEl) editorEl.focus({ preventScroll: true });
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(targetNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            e.preventDefault();
            e.stopPropagation();
        }
    },

    // MODALITA' AVANZATA: MODIFICA DIRETTA CODICE SORGENTE HTML (LIOFILIZZATO)
    openRawHtmlEditor: () => {
        if (!AppState.currentNoteId) return;
        const note = Store.getNote(AppState.currentNoteId);
        if (!note || note.deletedAt) return;

        if (typeof Editor.sanitizeContent === 'function') {
            Editor.sanitizeContent();
        }

        const rawMinifiedHtml = Editor.getCleanHTML();
        const safeTitle = UI.escapeHTML(note.title || I18n.t('editor.untitled'));

        const bodyHTML = `
            <div style="display:flex; flex-direction:column; gap:10px; height:100%;">
                <div style="background: rgba(239, 68, 68, 0.08); border-left: 4px solid var(--danger-color); padding: 12px; border-radius: 4px; font-size: 0.85rem; line-height: 1.5;">
                    <div style="color:var(--danger-color); font-weight:bold; margin-bottom:4px; display:flex; align-items:center; gap:6px;">
                        <span>${typeof Icons !== 'undefined' ? Icons.alertTriangle : '⚠️'}</span> ${I18n.t('notes_utils.raw_html_warning_title')}
                    </div>
                    <div style="color:var(--text-secondary);">
                        ${I18n.t('notes_utils.raw_html_warning_desc')}
                    </div>
                </div>

                <div style="display:flex; justify-content:space-between; align-items:center;">
                    <span style="font-size:0.75rem; color:var(--text-secondary); text-transform:uppercase; font-weight:bold;">${I18n.t('editor_core.raw_html_label')}</span>
                    <button class="btn" style="padding:4px 8px; font-size:0.75rem;" onclick="Editor.copyRawHtmlToClipboard()">
                        <span style="display:inline-flex; align-items:center; gap:4px;">${typeof Icons !== 'undefined' ? Icons.clipboard : '📋'} ${I18n.t('editor_core.raw_html_copy_btn')}</span>
                    </button>
                </div>

                <textarea id="advRawHtmlTextarea" class="modern-input" spellcheck="false" style="flex:1; width:100%; min-height:350px; font-family:'Menlo','Consolas','Monaco',monospace; font-size:0.85rem; line-height:1.5; padding:12px; background:var(--code-bg); color:var(--code-text); border:1px solid var(--border-color); border-radius:6px; resize:none; white-space:pre-wrap; box-sizing:border-box;">${UI.escapeHTML(rawMinifiedHtml)}</textarea>
            </div>
        `;

        const footerHTML = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="Editor.applyRawHtml()">
                <span style="display:inline-flex; align-items:center; gap:5px;">${typeof Icons !== 'undefined' ? Icons.checkCircle : '✓'} ${I18n.t('editor_core.raw_html_apply_btn')}</span>
            </button>
        `;

        const drawerTitle = I18n.t('editor_core.raw_html_drawer_title', { title: safeTitle });
        UI.openDrawer(`<span style="display:inline-flex; align-items:center; gap:6px;">${typeof Icons !== 'undefined' ? Icons.code : '</>'} ${drawerTitle}</span>`, bodyHTML, footerHTML);

        setTimeout(() => {
            const ta = document.getElementById('advRawHtmlTextarea');
            if (ta) {
                ta.value = rawMinifiedHtml;
                ta.focus();
            }
        }, 50);
    },

    copyRawHtmlToClipboard: () => {
        const ta = document.getElementById('advRawHtmlTextarea');
        if (!ta) return;
        navigator.clipboard.writeText(ta.value).then(() => {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('editor_core.raw_html_copied_toast'), "success");
            }
        });
    },

    applyRawHtml: () => {
        if (!AppState.currentNoteId) return;
        const note = Store.getNote(AppState.currentNoteId);
        if (!note || note.deletedAt) return;

        const ta = document.getElementById('advRawHtmlTextarea');
        if (!ta) return;

        const newRawHtml = ta.value;

        // Salva uno snapshot prima della mutazione: se l'utente sbaglia, potrà annullare con Ctrl+Z!
        Editor.saveSnapshot();

        const editorEl = document.getElementById('noteContent');
        if (!editorEl) return;

        // Minificazione preventiva per sicurezza
        const minified = Editor.minifyHTMLForStorage(newRawHtml);
        note.content = minified;
        note.updatedAt = new Date().toISOString();
        note._isDirty = true;

        // Iniezione nel DOM dell'editor attivo
        editorEl.innerHTML = minified;

        // Reidratazione a catena di tutti i componenti e media
        Editor.hydrateMedia(editorEl);
        if (typeof WidgetManager !== 'undefined') {
            WidgetManager.mountAll(editorEl);
        }
        if (typeof CitationManager !== 'undefined') {
            CitationManager.renderLiveCitations();
        }
        if (typeof Editor.ensureInlineWidgetBuffers === 'function') {
            Editor.ensureInlineWidgetBuffers(editorEl);
        }
        UI.renderInlineFootnotes();
        if (typeof TemplateManager !== 'undefined') {
            TemplateManager.toggleEmptyOverlay();
        }

        Store.triggerAutoSave();
        UI.closeDrawer();

        if (typeof UI !== 'undefined' && UI.showToast) {
            UI.showToast(I18n.t('editor_core.raw_html_success_toast'), "success");
        }
    },

    checkContext: () => {
        if (!AppState.isEditMode) return;

        // DISATTIVAZIONE INTEGRALE TOOLBAR SE IL FOCUS È SUL TITOLO DELLA NOTA
        const activeEl = document.activeElement;
        if (activeEl && (activeEl.id === 'noteTitle' || activeEl.classList.contains('title-input'))) {
            Editor.currentContext = null;
            Editor.toggleAdvancedToolbar(false);
            return;
        }

        Editor.updateToolbarFormatting();
        Editor.enforceBoundaries();

        const selection = window.getSelection();
        if (selection.rangeCount === 0) {
            Editor.currentContext = null;
            return;
        }

        let node = selection.anchorNode;
        let parent = (node.nodeType === 3) ? node.parentNode : node;

        const isInsideColumn = parent.closest('.widget-type-columns') ? true : false;
        const isInsideSimpleTable = parent.closest('.simple-table-wrapper') ? true : false;
        
        const isInsideDB = WidgetManager.isProtectedBlock(parent) && !isInsideColumn && !isInsideSimpleTable;
        
        Editor.toggleAdvancedToolbar(!isInsideDB);

        let targetElement = null;
        if (parent.closest('table')) targetElement = parent.closest('table');
        else if (parent.closest('ul, ol')) targetElement = parent.closest('ul, ol');

        Editor.currentContext = targetElement;
    },

    editContextElement: () => {
        if (!Editor.currentContext) return;
        const el = Editor.currentContext;
        if (el.tagName === 'TABLE') {
            TableManager.editCurrentTable(el);
        } else if (el.tagName === 'UL' || el.tagName === 'OL') {
            if (typeof UI !== 'undefined' && UI.Menu) {
                const btn = document.getElementById('btnListMenu');
                if (btn) Editor.openListMenu(null, 'btnListMenu');
            }
        }
    },

    toggleAdvancedToolbar: (enable) => {
        const tb = document.getElementById('editorToolbar');
        if (!tb) return;
        
        // I pulsanti Undo/Redo vengono gestiti in esclusiva da Editor.updateUndoRedoUI() in history
        const buttons = tb.querySelectorAll('button:not(#btnUndo):not(#btnRedo)');
        const dropdowns = tb.querySelectorAll('.color-picker-group');

        buttons.forEach(btn => btn.disabled = !enable);
        dropdowns.forEach(grp => {
            if (!enable) grp.classList.add('disabled-tool');
            else grp.classList.remove('disabled-tool');
        });
        Editor.updateToolbarOverflow();
    }
};

document.addEventListener('DOMContentLoaded', () => {
    const tb = document.getElementById('editorToolbar');
    if (!tb) return;
    tb.addEventListener('scroll', Editor.updateToolbarOverflow, { passive: true });
    if (typeof ResizeObserver !== 'undefined') {
        const ro = new ResizeObserver(() => Editor.updateToolbarOverflow());
        ro.observe(tb);
    } else {
        window.addEventListener('resize', Editor.updateToolbarOverflow);
    }
});