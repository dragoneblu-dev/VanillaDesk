/**
 * EditorMultiCursor.js
 * Modulo dedicato alla gestione dei cursori multipli (Stile VS Code Ctrl+D).
 * Estende l'oggetto Editor.
 * FIX: Risolto warning "addRange: range isn't in document" controllando la presenza del nodo.
 * FIX SELEZIONE MANCANTE: L'algoritmo non usa più il fallibile TreeWalker in modo relativo, 
 * ma mappa in modo assoluto i nodi di testo, garantendo l'aggancio infallibile alle parole successive.
 * FIX CANCELLAZIONE TOTALE (Backspace): Se il nodo Master viene distrutto nativamente dal browser,
 * l'Observer ripulisce il DOM da tutte le tracce clonate ripristinando il normale flusso di editing senza crash.
 * HARDENING MULTI-CURSORE: Blacklist nodi nascosti/inline protetti, scope automatico per contesto
 * (singolo pre.code-content, .col-box/.adv-columns-continuous, .simple-table-wrapper o testo libero),
 * smart word-boundary Unicode (solo su soli caratteri di parola), tracking _lastAddedMark per wrap-around stabile,
 * protezione beforeinput su master (con controllo offset sicuro sia su TextNode sia su Element), contatore live
 * (#adv-multicursor-badge), supporto a Invio sincronizzato su tutte le occorrenze (handleMultiCursorEnter +
 * _normalizeRangeIntoMaster per cursore sul bordo esterno di master + _syncClonesFromMaster con preservazione di <br>),
 * pulizia selettiva di \u200B e re-highlight differito su CodeManager.
 */

Object.assign(Editor, {
    multiSelectActive: false,
    multiSelectTerm: '',
    _multiCursorObserver: null,
    _multiCursorScope: null,
    _multiCursorCodePre: null,
    _multiCursorWordBoundary: false,
    _lastAddedMark: null,
    _multiCursorTotalMatches: 0,

    _isWordChar: (ch) => !!ch && /[a-zA-Z0-9À-ÿ_]/.test(ch),

    _escapeForClone: (str) => str.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;'),

    _syncClonesFromMaster: (master) => {
        if (!master) return;
        const raw = typeof Editor._getRawText === 'function'
            ? Editor._getRawText(master)
            : (master.textContent || '');
        const cleanText = raw.replace(/\u200B/g, '');
        const hasNewline = cleanText.includes('\n');
        const htmlVal = hasNewline ? Editor._escapeForClone(cleanText).replace(/\n/g, '<br>') : null;

        document.querySelectorAll('.adv-multi-cursor:not(.master)').forEach(el => {
            if (hasNewline) {
                if (el.innerHTML !== htmlVal) el.innerHTML = htmlVal;
            } else {
                if (el.textContent !== cleanText) el.textContent = cleanText;
            }
        });
    },

    _normalizeRangeIntoMaster: (master, sel) => {
        if (!master || !sel || !sel.rangeCount) return null;
        if (master.contains(sel.anchorNode) && master.contains(sel.focusNode)) {
            return sel.getRangeAt(0);
        }
        if (!sel.isCollapsed) return null;

        const node = sel.anchorNode;
        const off = sel.anchorOffset;
        const parent = master.parentNode;

        // Cursore collassato sul bordo sinistro esterno di master (es. dopo ArrowLeft davanti alla prima lettera)
        const isAtBefore =
            (node === master.previousSibling && node.nodeType === 3 && off === node.nodeValue.length) ||
            (node === parent && parent.childNodes[off] === master);

        if (isAtBefore) {
            const r = document.createRange();
            r.setStart(master, 0);
            r.collapse(true);
            sel.removeAllRanges();
            sel.addRange(r);
            return r;
        }

        // Cursore collassato sul bordo destro esterno di master (es. dopo ArrowRight)
        const isAtAfter =
            (node === master.nextSibling && node.nodeType === 3 && off === 0) ||
            (node === parent && off > 0 && parent.childNodes[off - 1] === master);

        if (isAtAfter) {
            const r = document.createRange();
            r.selectNodeContents(master);
            r.collapse(false);
            sel.removeAllRanges();
            sel.addRange(r);
            return r;
        }

        return null;
    },

    handleMultiCursorEnter: (e) => {
        const master = document.querySelector('.adv-multi-cursor.master');
        const sel = window.getSelection();
        const range = Editor._normalizeRangeIntoMaster(master, sel);
        if (!master || !sel || !range) {
            Editor.clearMultiCursor();
            return;
        }

        e.preventDefault();
        e.stopPropagation();

        if (!range.collapsed) {
            range.deleteContents();
        }

        const br = document.createElement('br');
        range.insertNode(br);

        // Garantisce un nodo testo dopo <br> se siamo a fine master per posizionare il cursore sulla nuova riga
        let nextNode = br.nextSibling;
        if (!nextNode || nextNode.nodeType !== 3) {
            const zws = document.createTextNode('\u200B');
            master.insertBefore(zws, nextNode);
            nextNode = zws;
        }

        const newRange = document.createRange();
        const targetOffset = nextNode.nodeValue.startsWith('\u200B') ? 1 : 0;
        newRange.setStart(nextNode, Math.min(targetOffset, nextNode.nodeValue.length));
        newRange.collapse(true);
        sel.removeAllRanges();
        sel.addRange(newRange);

        Editor._syncClonesFromMaster(master);
    },

    _findTermInText: (text, term, fromIndex = 0, wordBoundary = false) => {
        if (!text || !term) return -1;
        let idx = text.indexOf(term, fromIndex);
        if (!wordBoundary) return idx;

        while (idx !== -1) {
            const before = idx > 0 ? text.charAt(idx - 1) : '';
            const afterIdx = idx + term.length;
            const after = afterIdx < text.length ? text.charAt(afterIdx) : '';
            if (!Editor._isWordChar(before) && !Editor._isWordChar(after)) {
                return idx;
            }
            idx = text.indexOf(term, idx + 1);
        }
        return -1;
    },

    _resolveMultiCursorContext: (node) => {
        const editor = document.getElementById('noteContent');
        if (!editor || !node) return null;
        const el = node.nodeType === 3 ? node.parentNode : node;
        if (!el || !editor.contains(el)) return null;

        // Esclude nodi nascosti o shell inline protette (snippet, note inline, segnalibri)
        if (el.closest && el.closest('.inline-note-data, .bookmark-comment-data, .snippet-masked, .adv-inline-shell, .inline-note-wrapper, .adv-bookmark-marker, .snippet-copy-btn')) {
            return null;
        }

        const codePre = el.closest ? el.closest('pre.code-content') : null;
        if (codePre) {
            return { scopeRoot: codePre, codePre, isCode: true };
        }

        const colBox = el.closest ? el.closest('.col-box, .adv-columns-continuous') : null;
        if (colBox) {
            return { scopeRoot: colBox, codePre: null, isCode: false };
        }

        const simpleTable = el.closest ? el.closest('.simple-table-wrapper') : null;
        if (simpleTable) {
            return { scopeRoot: simpleTable, codePre: null, isCode: false };
        }

        if (typeof WidgetManager !== 'undefined' && WidgetManager.isProtectedBlock(el)) {
            return null;
        }

        return { scopeRoot: editor, codePre: null, isCode: false };
    },

    _isNodeSafeForMultiCursor: (textNode, scopeRoot, isCodeScope) => {
        if (!textNode || !textNode.parentNode) return false;
        const parent = textNode.parentNode;

        if (parent.classList && parent.classList.contains('adv-multi-cursor')) return false;
        if (parent.style && parent.style.display === 'none') return false;
        if (parent.closest && parent.closest('.inline-note-data, .bookmark-comment-data, .snippet-masked, .adv-inline-shell, .inline-note-wrapper, .adv-bookmark-marker, .snippet-copy-btn')) {
            return false;
        }

        if (isCodeScope) {
            return !!(scopeRoot && scopeRoot.contains(textNode));
        }

        if (parent.closest && parent.closest('pre.code-content, .code-wrapper, [data-widget-type="code"]')) {
            return false;
        }

        const editor = document.getElementById('noteContent');
        if (scopeRoot === editor) {
            if (typeof WidgetManager !== 'undefined' && WidgetManager.isProtectedBlock(parent)) {
                return false;
            }
        } else if (!scopeRoot || !scopeRoot.contains(textNode)) {
            return false;
        }

        return true;
    },

    _countMatchesInScope: (scopeRoot, term, isCodeScope, wordBoundary) => {
        if (!scopeRoot || !term) return 0;
        let count = 0;
        const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT, null, false);
        let txt;
        while ((txt = walker.nextNode())) {
            if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
            const val = txt.nodeValue || '';
            let pos = 0;
            while (pos <= val.length - term.length) {
                const found = Editor._findTermInText(val, term, pos, wordBoundary);
                if (found === -1) break;
                count++;
                pos = found + term.length;
            }
        }
        return count;
    },

    _updateMultiCursorBadge: (selectedCount, totalCount) => {
        let badge = document.getElementById('adv-multicursor-badge');
        if (!Editor.multiSelectActive || selectedCount <= 0) {
            if (badge) badge.remove();
            return;
        }
        if (!badge) {
            badge = document.createElement('div');
            badge.id = 'adv-multicursor-badge';
            badge.style.cssText = 'position:fixed; bottom:18px; right:24px; z-index:9999; background:var(--accent-color); color:var(--accent-color-tx, #fff); font-size:0.75rem; font-weight:bold; font-family:monospace; padding:4px 10px; border-radius:12px; box-shadow:0 4px 12px rgba(0,0,0,0.22); pointer-events:none; user-select:none;';
            document.body.appendChild(badge);
        }
        const total = Math.max(selectedCount, totalCount || selectedCount);
        badge.textContent = `${selectedCount} / ${total}`;
    },

    _placeCaretInMaster: (master, atEnd = true) => {
        if (!master || !document.body.contains(master)) return;
        if (!master.firstChild) master.appendChild(document.createTextNode('\u200B'));
        const sel = window.getSelection();
        if (!sel) return;
        const range = document.createRange();
        const textNode = master.firstChild;
        const offset = atEnd ? (textNode.nodeType === 3 ? textNode.nodeValue.length : master.childNodes.length) : 0;
        range.setStart(textNode, offset);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
    },

    initMultiCursor: (editorEl) => {
        Editor._multiCursorObserver = new MutationObserver(() => {
            if (!Editor.multiSelectActive) return;

            const master = document.querySelector('.adv-multi-cursor.master');

            // FIX CANCELLAZIONE TOTALE: Se l'utente distrugge il nodo master esternamente,
            // rimuove le tracce clonate ripristinando il normale flusso di editing senza crash.
            if (!master) {
                document.querySelectorAll('.adv-multi-cursor').forEach(el => {
                    const parent = el.parentNode;
                    while (el.firstChild) parent.insertBefore(el.firstChild, el);
                    parent.removeChild(el);
                });
                Editor.multiSelectActive = false;
                Editor.multiSelectTerm = '';
                Editor._multiCursorScope = null;
                Editor._multiCursorCodePre = null;
                Editor._multiCursorWordBoundary = false;
                Editor._lastAddedMark = null;
                Editor._multiCursorTotalMatches = 0;
                Editor._updateMultiCursorBadge(0, 0);
                return;
            }

            // Sincronizzazione visiva Live per i cloni (preservando eventuali <br> e rimuovendo \u200B)
            Editor._syncClonesFromMaster(master);
        });

        Editor._multiCursorObserver.observe(editorEl, { childList: true, characterData: true, subtree: true });

        // Protezione beforeinput: impedisce che sovrascrittura totale o svuotamento del master distruggano il tag <mark>
        editorEl.addEventListener('beforeinput', (e) => {
            if (!Editor.multiSelectActive) return;
            const master = document.querySelector('.adv-multi-cursor.master');
            if (!master) return;

            const sel = window.getSelection();
            if (!sel || !sel.rangeCount || !master.contains(sel.anchorNode) || !master.contains(sel.focusNode)) return;

            const curText = master.textContent || '';
            const cleanText = curText.replace(/\u200B/g, '');
            const hasBr = !!master.querySelector('br');

            if (e.inputType === 'insertText' && typeof e.data === 'string') {
                const isFullSelected = !sel.isCollapsed && sel.toString().replace(/\u200B/g, '') === cleanText && cleanText.length > 0;
                if (isFullSelected || (!hasBr && curText === '\u200B')) {
                    e.preventDefault();
                    master.textContent = e.data;
                    Editor._placeCaretInMaster(master, true);
                }
            } else if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') {
                const isFullSelected = !sel.isCollapsed && sel.toString().replace(/\u200B/g, '') === cleanText;
                const isBackward = e.inputType === 'deleteContentBackward';
                const nodeLen = sel.anchorNode === master
                    ? master.childNodes.length
                    : (sel.anchorNode.nodeType === 3 ? (sel.anchorNode.nodeValue || '').length : sel.anchorNode.childNodes.length);
                const caretAtEdge = sel.isCollapsed && (isBackward ? sel.anchorOffset === 0 : sel.anchorOffset >= nodeLen);

                if (!hasBr && (curText === '\u200B' || caretAtEdge)) {
                    e.preventDefault();
                    return;
                }
                if (!hasBr && (isFullSelected || cleanText.length <= 1)) {
                    e.preventDefault();
                    master.textContent = '\u200B';
                    Editor._placeCaretInMaster(master, true);
                }
            }
        });
    },

    triggerMultiCursor: () => {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return;

        const editor = document.getElementById('noteContent');
        if (!editor || !editor.contains(sel.anchorNode)) return;

        if (!Editor.multiSelectActive) {
            const ctx = Editor._resolveMultiCursorContext(sel.anchorNode);
            if (!ctx) {
                if (typeof UI !== 'undefined' && UI.showToast) {
                    UI.showToast(I18n.t('editor_alerts.multicursor_no_widget'), "warning");
                }
                return;
            }

            let wasCollapsed = false;
            if (sel.isCollapsed) {
                sel.modify("move", "backward", "word");
                sel.modify("extend", "forward", "word");
                wasCollapsed = true;
            }

            const selectedTerm = sel.toString();
            if (!selectedTerm || !selectedTerm.trim()) {
                sel.collapseToEnd();
                return;
            }

            let useWordBoundary = false;
            const allWordChars = Array.from(selectedTerm).every(ch => Editor._isWordChar(ch));
            const range = sel.getRangeAt(0);
            if (allWordChars && wasCollapsed) {
                useWordBoundary = true;
            } else if (allWordChars && range.startContainer === range.endContainer && range.startContainer.nodeType === 3) {
                const fullVal = range.startContainer.nodeValue || '';
                const beforeCh = range.startOffset > 0 ? fullVal.charAt(range.startOffset - 1) : '';
                const afterCh = range.endOffset < fullVal.length ? fullVal.charAt(range.endOffset) : '';
                if (!Editor._isWordChar(beforeCh) && !Editor._isWordChar(afterCh)) {
                    useWordBoundary = true;
                }
            }

            Editor.multiSelectTerm = selectedTerm;
            Editor._multiCursorScope = ctx.scopeRoot;
            Editor._multiCursorCodePre = ctx.codePre;
            Editor._multiCursorWordBoundary = useWordBoundary;

            if (ctx.isCode && typeof CodeManager !== 'undefined' && CodeManager._typingTimer) {
                clearTimeout(CodeManager._typingTimer);
            }

            Editor.saveSnapshot();

            const mark = document.createElement('mark');
            mark.className = 'adv-multi-cursor master';
            mark.textContent = Editor.multiSelectTerm;
            range.deleteContents();
            range.insertNode(mark);

            Editor.multiSelectActive = true;
            Editor._lastAddedMark = mark;

            const remaining = Editor._countMatchesInScope(ctx.scopeRoot, Editor.multiSelectTerm, ctx.isCode, useWordBoundary);
            Editor._multiCursorTotalMatches = 1 + remaining;

            const newRange = document.createRange();
            newRange.selectNodeContents(mark);
            sel.removeAllRanges();
            sel.addRange(newRange);

            Editor._updateMultiCursorBadge(1, Editor._multiCursorTotalMatches);
        }

        const term = Editor.multiSelectTerm;
        const scopeRoot = Editor._multiCursorScope || editor;
        const isCodeScope = !!Editor._multiCursorCodePre;
        const wordBoundary = !!Editor._multiCursorWordBoundary;

        if (!document.body.contains(scopeRoot)) {
            Editor.clearMultiCursor();
            return;
        }

        // Mappatura lineare assoluta dei soli Text Node sicuri nello scope corrente
        const textNodes = [];
        const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT, null, false);
        while (walker.nextNode()) {
            textNodes.push(walker.currentNode);
        }

        const refMark = (Editor._lastAddedMark && document.body.contains(Editor._lastAddedMark))
            ? Editor._lastAddedMark
            : document.querySelector('.adv-multi-cursor.master');

        let startIndex = 0;
        if (refMark && refMark.firstChild) {
            const refIdx = textNodes.indexOf(refMark.firstChild);
            if (refIdx !== -1) startIndex = refIdx + 1;
        }

        let foundNode = null;
        let foundOffset = -1;

        for (let i = startIndex; i < textNodes.length; i++) {
            const txt = textNodes[i];
            if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
            const idx = Editor._findTermInText(txt.nodeValue, term, 0, wordBoundary);
            if (idx !== -1) {
                foundNode = txt;
                foundOffset = idx;
                break;
            }
        }

        // Wrap-around: ricomincia dall'inizio dello scope se non trova nulla in avanti
        if (!foundNode) {
            for (let i = 0; i < startIndex; i++) {
                const txt = textNodes[i];
                if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
                const idx = Editor._findTermInText(txt.nodeValue, term, 0, wordBoundary);
                if (idx !== -1) {
                    foundNode = txt;
                    foundOffset = idx;
                    break;
                }
            }
        }

        if (foundNode) {
            const range = document.createRange();
            range.setStart(foundNode, foundOffset);
            range.setEnd(foundNode, foundOffset + term.length);

            const mark = document.createElement('mark');
            mark.className = 'adv-multi-cursor';
            mark.textContent = term;
            range.deleteContents();
            range.insertNode(mark);

            Editor._lastAddedMark = mark;
            mark.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

            const masterMark = document.querySelector('.adv-multi-cursor.master');
            if (masterMark) {
                const selRange = document.createRange();
                selRange.selectNodeContents(masterMark);
                sel.removeAllRanges();
                sel.addRange(selRange);
            }

            const selectedCount = scopeRoot.querySelectorAll('.adv-multi-cursor').length;
            Editor._updateMultiCursorBadge(selectedCount, Editor._multiCursorTotalMatches);
        } else {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('editor_alerts.multicursor_no_more'), "info");
            }
        }
    },

    clearMultiCursor: () => {
        if (!Editor.multiSelectActive) return;

        Editor.multiSelectActive = false;
        Editor.multiSelectTerm = '';
        const codePreToRehighlight = Editor._multiCursorCodePre;
        Editor._multiCursorScope = null;
        Editor._multiCursorCodePre = null;
        Editor._multiCursorWordBoundary = false;
        Editor._lastAddedMark = null;
        Editor._multiCursorTotalMatches = 0;
        Editor._updateMultiCursorBadge(0, 0);

        const editor = document.getElementById('noteContent');
        if (!editor) return;

        const cursors = editor.querySelectorAll('.adv-multi-cursor');
        const master = document.querySelector('.adv-multi-cursor.master');
        const sel = window.getSelection();

        let codeCaretPos = null;
        let blockHost = null;
        let absCaretOffset = null;

        if (master) {
            const zwsNodes = [];
            const tw = document.createTreeWalker(master, NodeFilter.SHOW_TEXT, null, false);
            let tn;
            while ((tn = tw.nextNode())) {
                if (tn.nodeValue && tn.nodeValue.includes('\u200B')) zwsNodes.push(tn);
            }

            let zwsBeforeCaret = 0;
            if (zwsNodes.length > 0 && sel && sel.rangeCount > 0 && master.contains(sel.anchorNode)) {
                for (const zn of zwsNodes) {
                    if (zn === sel.anchorNode) {
                        zwsBeforeCaret += (zn.nodeValue.slice(0, sel.anchorOffset).split('\u200B').length - 1);
                        break;
                    } else if (zn.compareDocumentPosition(sel.anchorNode) & Node.DOCUMENT_POSITION_FOLLOWING) {
                        zwsBeforeCaret += (zn.nodeValue.split('\u200B').length - 1);
                    }
                }
            }

            // Calcola gli offset PRIMA di rimuovere eventuali \u200B dal DOM per non invalidare la Selection
            if (codePreToRehighlight && document.body.contains(codePreToRehighlight) && typeof Editor._getCodeOffset === 'function') {
                if (sel && sel.rangeCount > 0 && codePreToRehighlight.contains(sel.anchorNode)) {
                    codeCaretPos = Math.max(0, Editor._getCodeOffset(codePreToRehighlight, sel.anchorNode, sel.anchorOffset) - zwsBeforeCaret);
                }
            } else if (sel && sel.rangeCount > 0 && master.contains(sel.anchorNode)) {
                blockHost = master.closest('p, div, li, h1, h2, h3, h4, h5, h6, td, th, .col-box, .adv-columns-continuous') || editor;
                if (typeof Editor._getAbsoluteCaretPosition === 'function') {
                    absCaretOffset = Math.max(0, Editor._getAbsoluteCaretPosition(blockHost, true) - zwsBeforeCaret);
                }
            }

            // Rimuove gli \u200B solo dai TextNode senza distruggere eventuali <br>
            zwsNodes.forEach(n => {
                n.nodeValue = n.nodeValue.replace(/\u200B/g, '');
            });
        }

        if (cursors.length > 0) {
            cursors.forEach(c => {
                const parent = c.parentNode;
                if (!parent) return;
                while (c.firstChild) parent.insertBefore(c.firstChild, c);
                parent.removeChild(c);
            });
            editor.normalize();
            Store.triggerAutoSave();
        }

        if (codePreToRehighlight && document.body.contains(codePreToRehighlight)) {
            if (typeof CodeManager !== 'undefined') {
                clearTimeout(CodeManager._typingTimer);
                CodeManager.highlightBlock(codePreToRehighlight, true);
                if (typeof CodeManager.forceSyncAll === 'function') {
                    CodeManager.forceSyncAll();
                }
            }
            if (codeCaretPos !== null && typeof Editor._setCodeOffset === 'function') {
                Editor._setCodeOffset(codePreToRehighlight, codeCaretPos, codeCaretPos);
            }
        } else if (blockHost && absCaretOffset !== null && document.body.contains(blockHost) && typeof Editor._setAbsoluteCaretPosition === 'function') {
            try {
                Editor._setAbsoluteCaretPosition(blockHost, absCaretOffset, absCaretOffset);
            } catch (e) {}
        }
    }
});