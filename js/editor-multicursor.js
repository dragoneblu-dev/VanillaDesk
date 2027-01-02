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
 * protezione beforeinput su master (con controllo offset sicuro sia su TextNode sia su Element), toolbar contestuale
 * in-place dentro #editorToolbar (#adv-multicursor-badge, stile nativo .toolbar button / .active-format / .separator)
 * con contatore live, toggle Parola intera (toggleMultiCursorWordBoundary) e Case sensitive (toggleMultiCursorCaseSensitive)
 * con ricalcolo immediato e preservazione del case originale nei cloni, Salta (skipCurrentMultiCursor) e Tutte
 * (selectAllMultiCursor / Ctrl+Shift+L, limite 200), supporto a Invio sincronizzato su tutte le occorrenze
 * (handleMultiCursorEnter + _normalizeRangeIntoMaster + _syncClonesFromMaster con preservazione di <br>),
 * pulizia selettiva di \u200B e re-highlight differito su CodeManager.
 * FEAT FORMATTAZIONE IN MULTI-CURSORE: Espone getMultiCursorTargets() e _suspendMultiCursorSync e mantiene visibili
 * i comandi B/I/U/S, Maiusc./Minusc., colori e font nella toolbar quando il multi-cursore è fuori da pre.code-content.
 * FEAT SPOSTAMENTO & ESPANSIONE MULTI-CURSORE: Supporto ad ArrowLeft/ArrowRight (collasso e spostamento sincronizzato
 * di tutti i cursori), Shift+ArrowLeft/ArrowRight (espansione/riduzione selezione) e Backspace/Delete su cursori
 * collassati, con blocco sicuro sui confini di tag inline/blocchi/widget, tooltip di avviso e inibizione di nuovi Ctrl+D.
 * FEAT CARET VISIVO CLONI: Cursore fittizio verticale (--accent-color) tramite ::after su cloni collassati (data-collapsed="true").
 */

Object.assign(Editor, {
    multiSelectActive: false,
    multiSelectTerm: '',
    _multiCursorObserver: null,
    _multiCursorScope: null,
    _multiCursorCodePre: null,
    _multiCursorWordBoundary: false,
    _multiCursorCaseSensitive: true,
    _lastAddedMark: null,
    _multiCursorTotalMatches: 0,
    _toolbarHiddenChildren: null,
    _suspendMultiCursorSync: false,
    _multiCursorMoved: false,
    _multiCursorAnchorEdge: 'left',
    _multiCursorTipTimer: null,
    MAX_MULTI_CURSOR_MATCHES: 200,

    _ensureMultiCursorCaretStyle: () => {
        if (document.getElementById('adv-multicursor-caret-style')) return;
        const st = document.createElement('style');
        st.id = 'adv-multicursor-caret-style';
        st.textContent = `
            mark.adv-multi-cursor:not(.master)[data-collapsed="true"] {
                position: relative;
                background: transparent !important;
            }
            mark.adv-multi-cursor:not(.master)[data-collapsed="true"]::after {
                content: "";
                display: inline-block;
                width: 2px;
                height: 1.4em;
                background-color: var(--accent-color);
                vertical-align: text-bottom;
                margin-left: -1px;
                margin-right: -1px;
                pointer-events: none;
                animation: adv-mc-caret-blink 1s step-end infinite;
            }
            @keyframes adv-mc-caret-blink {
                0%, 100% { opacity: 1; }
                50% { opacity: 0; }
            }
        `;
        document.head.appendChild(st);
    },

    getMultiCursorTargets: () => {
        if (!Editor.multiSelectActive || Editor._multiCursorCodePre) return null;
        const scope = Editor._multiCursorScope || document.getElementById('noteContent');
        if (!scope) return null;
        const marks = Array.from(scope.querySelectorAll('.adv-multi-cursor'));
        return marks.length > 0 ? marks : null;
    },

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
        const isCollapsed = cleanText.length === 0 && !hasNewline;

        document.querySelectorAll('.adv-multi-cursor:not(.master)').forEach(el => {
            if (isCollapsed) el.setAttribute('data-collapsed', 'true');
            else el.removeAttribute('data-collapsed');

            if (hasNewline) {
                if (el.innerHTML !== htmlVal) el.innerHTML = htmlVal;
            } else if (isCollapsed) {
                if (el.textContent !== '\u200B') el.textContent = '\u200B';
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

    _showMultiCursorBoundaryTooltip: (master) => {
        const msg = I18n.t('editor_alerts.multicursor_boundary_blocked');
        if (typeof UI !== 'undefined' && typeof UI.showCustomTooltipNow === 'function' && master && document.body.contains(master)) {
            clearTimeout(Editor._multiCursorTipTimer);
            UI.showCustomTooltipNow(master, msg);
            Editor._multiCursorTipTimer = setTimeout(() => {
                if (typeof UI.hideCustomTooltip === 'function') UI.hideCustomTooltip();
            }, 2400);
        } else if (typeof UI !== 'undefined' && typeof UI.showToast === 'function') {
            UI.showToast(msg, 'info');
        }
    },

    _getAdjacentTextChar: (mark, dir) => {
        if (!mark) return null;
        const sib = dir === 'right' ? mark.nextSibling : mark.previousSibling;
        if (!sib || sib.nodeType !== 3 || !sib.nodeValue || sib.nodeValue.length === 0) {
            return null;
        }
        const ch = dir === 'right'
            ? sib.nodeValue.charAt(0)
            : sib.nodeValue.charAt(sib.nodeValue.length - 1);
        if (ch === '\u200B' || ch === '\uFEFF') {
            return null;
        }
        return { node: sib, char: ch };
    },

    _insertTextOutsideMark: (mark, dir, text) => {
        if (!mark || !mark.parentNode || !text) return;
        const sib = dir === 'left' ? mark.previousSibling : mark.nextSibling;
        if (sib && sib.nodeType === 3) {
            sib.nodeValue = dir === 'left' ? (sib.nodeValue + text) : (text + sib.nodeValue);
        } else {
            const tn = document.createTextNode(text);
            mark.parentNode.insertBefore(tn, dir === 'left' ? mark : mark.nextSibling);
        }
    },

    _collapseAllMarks: (marks, master, edgeDir) => {
        marks.forEach(m => {
            const txt = (m.textContent || '').replace(/\u200B/g, '');
            if (txt.length > 0) {
                Editor._insertTextOutsideMark(m, edgeDir === 'right' ? 'left' : 'right', txt);
                m.textContent = '\u200B';
            } else if (m.textContent !== '\u200B') {
                m.textContent = '\u200B';
            }
            m.setAttribute('data-collapsed', 'true');
            if (m.parentNode) m.parentNode.normalize();
        });
        Editor._placeCaretInMaster(master, true);
    },

    _selectMasterContents: (master, sel) => {
        if (!master || !sel) return;
        const clean = (master.textContent || '').replace(/\u200B/g, '');
        if (clean === '') {
            Editor._placeCaretInMaster(master, true);
            return;
        }
        const r = document.createRange();
        r.selectNodeContents(master);
        sel.removeAllRanges();
        sel.addRange(r);
    },

    handleMultiCursorArrow: (e) => {
        if (!Editor.multiSelectActive || e.ctrlKey || e.metaKey || e.altKey) return false;
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return false;

        Editor._ensureMultiCursorCaretStyle();

        const master = document.querySelector('.adv-multi-cursor.master');
        const scopeRoot = Editor._multiCursorScope || document.getElementById('noteContent');
        const sel = window.getSelection();
        if (!master || !scopeRoot || !sel || !sel.rangeCount) {
            Editor.clearMultiCursor();
            return false;
        }

        const range = Editor._normalizeRangeIntoMaster(master, sel);
        if (!range) {
            Editor.clearMultiCursor();
            return false;
        }

        const marks = Array.from(scopeRoot.querySelectorAll('.adv-multi-cursor'));
        if (marks.length === 0) {
            Editor.clearMultiCursor();
            return false;
        }

        // Non interferire con le righe multilinea interne create da Invio
        if (marks.some(m => m.querySelector('br'))) {
            return false;
        }

        const dir = e.key === 'ArrowRight' ? 'right' : 'left';
        const masterText = (master.textContent || '').replace(/\u200B/g, '');
        const hasAnyText = marks.some(m => (m.textContent || '').replace(/\u200B/g, '').length > 0);

        e.preventDefault();
        e.stopPropagation();

        const prevSuspend = Editor._suspendMultiCursorSync;
        Editor._suspendMultiCursorSync = true;
        try {
            if (!e.shiftKey) {
                // SPOSTAMENTO SENZA SHIFT:
                // 1. Se la selezione in master non è collassata o contiene testo, collassa tutti i cursori al bordo scelto
                if (!sel.isCollapsed || masterText.length > 0 || hasAnyText) {
                    Editor._collapseAllMarks(marks, master, dir);
                    Editor._multiCursorMoved = true;
                    Editor._updateMultiCursorBadge(marks.length, marks.length);
                    return true;
                }

                // 2. I cursori sono già collassati (\u200B): sposta tutti di 1 carattere se nessun bordo è bloccato
                const adjList = marks.map(m => Editor._getAdjacentTextChar(m, dir));
                if (adjList.some(a => !a)) {
                    Editor._showMultiCursorBoundaryTooltip(master);
                    return true;
                }

                marks.forEach((m, idx) => {
                    const adj = adjList[idx];
                    if (dir === 'right') {
                        adj.node.nodeValue = adj.node.nodeValue.slice(1);
                        if (adj.node.nodeValue === '') adj.node.remove();
                        Editor._insertTextOutsideMark(m, 'left', adj.char);
                    } else {
                        adj.node.nodeValue = adj.node.nodeValue.slice(0, -1);
                        if (adj.node.nodeValue === '') adj.node.remove();
                        Editor._insertTextOutsideMark(m, 'right', adj.char);
                    }
                    m.setAttribute('data-collapsed', 'true');
                    if (m.parentNode) m.parentNode.normalize();
                });

                Editor._placeCaretInMaster(master, true);
                Editor._multiCursorMoved = true;
                Editor._updateMultiCursorBadge(marks.length, marks.length);
                return true;
            }

            // ESPANSIONE / RIDUZIONE CON SHIFT:
            if (masterText.length === 0 && !hasAnyText) {
                Editor._multiCursorAnchorEdge = dir === 'right' ? 'left' : 'right';
            }

            const isExpanding = (dir === 'right' && Editor._multiCursorAnchorEdge === 'left') ||
                                (dir === 'left' && Editor._multiCursorAnchorEdge === 'right');

            if (isExpanding) {
                const adjList = marks.map(m => Editor._getAdjacentTextChar(m, dir));
                if (adjList.some(a => !a)) {
                    Editor._showMultiCursorBoundaryTooltip(master);
                    return true;
                }

                marks.forEach((m, idx) => {
                    const adj = adjList[idx];
                    const cleanM = (m.textContent || '').replace(/\u200B/g, '');
                    if (dir === 'right') {
                        adj.node.nodeValue = adj.node.nodeValue.slice(1);
                        if (adj.node.nodeValue === '') adj.node.remove();
                        m.textContent = cleanM + adj.char;
                    } else {
                        adj.node.nodeValue = adj.node.nodeValue.slice(0, -1);
                        if (adj.node.nodeValue === '') adj.node.remove();
                        m.textContent = adj.char + cleanM;
                    }
                    m.removeAttribute('data-collapsed');
                });
            } else {
                // Riduzione della selezione verso l'ancora
                marks.forEach(m => {
                    const cleanM = (m.textContent || '').replace(/\u200B/g, '');
                    if (cleanM.length === 0) return;
                    if (Editor._multiCursorAnchorEdge === 'left') {
                        const popped = cleanM.charAt(cleanM.length - 1);
                        const rem = cleanM.slice(0, -1);
                        Editor._insertTextOutsideMark(m, 'right', popped);
                        m.textContent = rem.length > 0 ? rem : '\u200B';
                        if (rem.length === 0) m.setAttribute('data-collapsed', 'true');
                        else m.removeAttribute('data-collapsed');
                    } else {
                        const popped = cleanM.charAt(0);
                        const rem = cleanM.slice(1);
                        Editor._insertTextOutsideMark(m, 'left', popped);
                        m.textContent = rem.length > 0 ? rem : '\u200B';
                        if (rem.length === 0) m.setAttribute('data-collapsed', 'true');
                        else m.removeAttribute('data-collapsed');
                    }
                    if (m.parentNode) m.parentNode.normalize();
                });
            }

            Editor._selectMasterContents(master, sel);
            Editor._multiCursorMoved = true;
            Editor._updateMultiCursorBadge(marks.length, marks.length);
            return true;
        } finally {
            Editor._suspendMultiCursorSync = prevSuspend;
        }
    },

    handleMultiCursorDelete: (e) => {
        if (!Editor.multiSelectActive || e.ctrlKey || e.metaKey || e.altKey) return false;
        if (e.key !== 'Backspace' && e.key !== 'Delete') return false;

        Editor._ensureMultiCursorCaretStyle();

        const master = document.querySelector('.adv-multi-cursor.master');
        const scopeRoot = Editor._multiCursorScope || document.getElementById('noteContent');
        const sel = window.getSelection();
        if (!master || !scopeRoot || !sel || !sel.rangeCount) {
            Editor.clearMultiCursor();
            return false;
        }

        const range = Editor._normalizeRangeIntoMaster(master, sel);
        if (!range) {
            Editor.clearMultiCursor();
            return false;
        }

        const marks = Array.from(scopeRoot.querySelectorAll('.adv-multi-cursor'));
        if (marks.length === 0) {
            Editor.clearMultiCursor();
            return false;
        }

        if (marks.some(m => m.querySelector('br'))) {
            return false;
        }

        const cleanMaster = (master.textContent || '').replace(/\u200B/g, '');
        const dir = e.key === 'Backspace' ? 'left' : 'right';

        // Se c'è selezione piena o testo parziale selezionato dentro master, svuota tutti i mark a cursore collassato
        if (!sel.isCollapsed) {
            e.preventDefault();
            e.stopPropagation();
            const prevSuspend = Editor._suspendMultiCursorSync;
            Editor._suspendMultiCursorSync = true;
            try {
                marks.forEach(m => {
                    m.textContent = '\u200B';
                    m.setAttribute('data-collapsed', 'true');
                });
                Editor._placeCaretInMaster(master, true);
                Editor._multiCursorMoved = true;
                Editor._updateMultiCursorBadge(marks.length, marks.length);
            } finally {
                Editor._suspendMultiCursorSync = prevSuspend;
            }
            return true;
        }

        // Se master contiene testo e non è collassato, lascia alla gestione nativa/beforeinput
        if (cleanMaster.length > 0) {
            return false;
        }

        // Master e cloni sono collassati (\u200B): cancella 1 carattere adiacente su tutte le occorrenze
        e.preventDefault();
        e.stopPropagation();

        const prevSuspend = Editor._suspendMultiCursorSync;
        Editor._suspendMultiCursorSync = true;
        try {
            const adjList = marks.map(m => Editor._getAdjacentTextChar(m, dir));
            if (adjList.some(a => !a)) {
                Editor._showMultiCursorBoundaryTooltip(master);
                return true;
            }

            marks.forEach((m, idx) => {
                const adj = adjList[idx];
                if (dir === 'left') {
                    adj.node.nodeValue = adj.node.nodeValue.slice(0, -1);
                } else {
                    adj.node.nodeValue = adj.node.nodeValue.slice(1);
                }
                if (adj.node.nodeValue === '') adj.node.remove();
            });

            Editor._placeCaretInMaster(master, true);
            Editor._multiCursorMoved = true;
            Editor._updateMultiCursorBadge(marks.length, marks.length);
            return true;
        } finally {
            Editor._suspendMultiCursorSync = prevSuspend;
        }
    },

    _findTermInText: (text, term, fromIndex = 0, wordBoundary = false, caseSensitive = true) => {
        if (!text || !term) return -1;
        const haystack = caseSensitive ? text : text.toLowerCase();
        const needle = caseSensitive ? term : term.toLowerCase();
        let idx = haystack.indexOf(needle, fromIndex);
        if (!wordBoundary) return idx;

        while (idx !== -1) {
            const before = idx > 0 ? text.charAt(idx - 1) : '';
            const afterIdx = idx + needle.length;
            const after = afterIdx < text.length ? text.charAt(afterIdx) : '';
            if (!Editor._isWordChar(before) && !Editor._isWordChar(after)) {
                return idx;
            }
            idx = haystack.indexOf(needle, idx + 1);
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

    _countMatchesInScope: (scopeRoot, term, isCodeScope, wordBoundary, caseSensitive = true) => {
        if (!scopeRoot || !term) return 0;
        let count = 0;
        const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT, null, false);
        let txt;
        while ((txt = walker.nextNode())) {
            if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
            const val = txt.nodeValue || '';
            let pos = 0;
            while (pos <= val.length - term.length) {
                const found = Editor._findTermInText(val, term, pos, wordBoundary, caseSensitive);
                if (found === -1) break;
                count++;
                pos = found + term.length;
            }
        }
        return count;
    },

    _findNextOccurrence: (scopeRoot, isCodeScope, term, wordBoundary, refMark, caseSensitive = true) => {
        const textNodes = [];
        const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT, null, false);
        while (walker.nextNode()) {
            textNodes.push(walker.currentNode);
        }

        let startIndex = 0;
        if (refMark && refMark.firstChild) {
            const refIdx = textNodes.indexOf(refMark.firstChild);
            if (refIdx !== -1) startIndex = refIdx + 1;
        }

        for (let i = startIndex; i < textNodes.length; i++) {
            const txt = textNodes[i];
            if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
            const idx = Editor._findTermInText(txt.nodeValue, term, 0, wordBoundary, caseSensitive);
            if (idx !== -1) return { node: txt, offset: idx };
        }

        // Wrap-around: ricomincia dall'inizio dello scope se non trova nulla in avanti
        for (let i = 0; i < startIndex; i++) {
            const txt = textNodes[i];
            if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
            const idx = Editor._findTermInText(txt.nodeValue, term, 0, wordBoundary, caseSensitive);
            if (idx !== -1) return { node: txt, offset: idx };
        }

        return null;
    },

    _initMasterFromSelection: () => {
        const sel = window.getSelection();
        if (!sel || !sel.rangeCount) return false;

        const editor = document.getElementById('noteContent');
        if (!editor || !editor.contains(sel.anchorNode)) return false;

        const ctx = Editor._resolveMultiCursorContext(sel.anchorNode);
        if (!ctx) {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('editor_alerts.multicursor_no_widget'), "warning");
            }
            return false;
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
            return false;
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
        Editor._multiCursorCaseSensitive = true;
        Editor._multiCursorMoved = false;
        Editor._multiCursorAnchorEdge = 'left';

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

        const remaining = Editor._countMatchesInScope(ctx.scopeRoot, Editor.multiSelectTerm, ctx.isCode, useWordBoundary, Editor._multiCursorCaseSensitive);
        Editor._multiCursorTotalMatches = 1 + remaining;

        const newRange = document.createRange();
        newRange.selectNodeContents(mark);
        sel.removeAllRanges();
        sel.addRange(newRange);

        Editor._updateMultiCursorBadge(1, Editor._multiCursorTotalMatches);
        return true;
    },

    _restoreToolbarFromMultiCursor: () => {
        const badge = document.getElementById('adv-multicursor-badge');
        if (badge) badge.remove();

        if (Array.isArray(Editor._toolbarHiddenChildren)) {
            Editor._toolbarHiddenChildren.forEach(({ el, display }) => {
                if (el && el.style) el.style.display = display;
            });
            Editor._toolbarHiddenChildren = null;
        }

        if (typeof Editor.updateToolbarOverflow === 'function') {
            Editor.updateToolbarOverflow();
        }
    },

    _updateMultiCursorBadge: (selectedCount, totalCount) => {
        if (!Editor.multiSelectActive || selectedCount <= 0) {
            Editor._restoreToolbarFromMultiCursor();
            return;
        }

        const toolbar = document.getElementById('editorToolbar');
        if (!toolbar) return;

        const allowFormatting = !Editor._multiCursorCodePre;
        const isFormattingControl = (el) => {
            if (!el || !el.tagName) return false;
            if (['btnFormatB', 'btnFormatI', 'btnFormatU', 'btnFormatS', 'btnToggleCase'].includes(el.id)) return true;
            if (el.classList && el.classList.contains('color-picker-group')) {
                return !!el.querySelector('#btnColorHlMain, #btnColorTxMain, #btnFormatTMenu');
            }
            return false;
        };

        let badge = document.getElementById('adv-multicursor-badge');
        if (!badge) {
            // Mantiene visibili i comandi di formattazione fuori dai blocchi codice; nasconde il resto per compattare la barra
            Editor._toolbarHiddenChildren = [];
            Array.from(toolbar.children).forEach(child => {
                if (allowFormatting && isFormattingControl(child)) return;
                Editor._toolbarHiddenChildren.push({ el: child, display: child.style.display });
                child.style.display = 'none';
            });

            if (!allowFormatting) {
                const overflowBtn = document.getElementById('btnToolbarOverflow');
                if (overflowBtn) {
                    Editor._toolbarHiddenChildren.push({ el: overflowBtn, display: overflowBtn.style.display });
                    overflowBtn.style.display = 'none';
                }
            }

            badge = document.createElement('div');
            badge.id = 'adv-multicursor-badge';
            badge.style.cssText = allowFormatting
                ? 'flex:1; min-width:fit-content; height:100%; display:flex; align-items:center; justify-content:space-between; gap:4px; color:var(--text-primary); font-size:0.85rem; user-select:none;'
                : 'width:100%; height:100%; display:flex; align-items:center; justify-content:space-between; gap:4px; color:var(--text-primary); font-size:0.85rem; user-select:none;';
            badge.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
            badge.onclick = (e) => { e.stopPropagation(); };
            toolbar.appendChild(badge);
        }

        const isLockedByMove = !!Editor._multiCursorMoved;
        const total = isLockedByMove ? selectedCount : Math.max(selectedCount, totalCount || selectedCount);
        const master = document.querySelector('.adv-multi-cursor.master');
        const canToggleWord = !isLockedByMove && !!Editor.multiSelectTerm && Array.from(Editor.multiSelectTerm).every(ch => Editor._isWordChar(ch));
        const isWordOn = !!Editor._multiCursorWordBoundary;
        const isCaseOn = !!Editor._multiCursorCaseSensitive;
        const canSkip = !isLockedByMove && !!(selectedCount < total && Editor._lastAddedMark && master && Editor._lastAddedMark !== master && document.body.contains(Editor._lastAddedMark));
        const canSelectAll = !isLockedByMove && selectedCount < total && selectedCount < Editor.MAX_MULTI_CURSOR_MATCHES;

        const wordLabel = I18n.t('editor_alerts.multicursor_whole_word');
        const wordTitle = I18n.t('editor_alerts.multicursor_whole_word_title');
        const caseLabel = I18n.t('editor_alerts.multicursor_case_sensitive');
        const caseTitle = I18n.t('editor_alerts.multicursor_case_sensitive_title');
        const skipLabel = I18n.t('editor_alerts.multicursor_skip');
        const allLabel = I18n.t('editor_alerts.multicursor_all');
        const allTitle = I18n.t('editor_alerts.multicursor_all_title');
        const closeTitle = I18n.t('common.close') + ' (Esc)';

        const counterStyle = 'background:var(--accent-soft-bg); color:var(--accent-color); border:1px solid var(--accent-soft-border); font-weight:600; font-family:monospace; font-size:0.78rem; height:24px; padding:0 8px; border-radius:4px; display:inline-flex; align-items:center; flex-shrink:0;';
        const tbBtnStyle = 'padding:0 8px; font-size:0.82rem; font-weight:500;';

        badge.innerHTML = `
            <div style="display:flex; align-items:center; gap:4px;">
                ${allowFormatting ? `<div class="separator"></div>` : ''}
                <span style="${counterStyle}">${selectedCount} / ${total}</span>
                ${!isLockedByMove ? `<div class="separator"></div>` : ''}
                ${canToggleWord ? `<button type="button" class="${isWordOn ? 'active-format' : ''}" aria-pressed="${isWordOn ? 'true' : 'false'}" style="${tbBtnStyle}${isWordOn ? ' font-weight:600;' : ''}" title="${wordTitle}" onclick="Editor.toggleMultiCursorWordBoundary()">${wordLabel}</button>` : ''}
                ${!isLockedByMove ? `<button type="button" class="${isCaseOn ? 'active-format' : ''}" aria-pressed="${isCaseOn ? 'true' : 'false'}" style="${tbBtnStyle}${isCaseOn ? ' font-weight:600;' : ''}" title="${caseTitle}" onclick="Editor.toggleMultiCursorCaseSensitive()"><span style="font-family:serif; font-weight:700; margin-right:4px;">Aa</span>${caseLabel}</button>` : ''}
                ${(canSkip || canSelectAll) ? `<div class="separator"></div>` : ''}
                ${canSkip ? `<button type="button" style="${tbBtnStyle}" onclick="Editor.skipCurrentMultiCursor()">${skipLabel}</button>` : ''}
                ${canSelectAll ? `<button type="button" style="${tbBtnStyle} color:var(--accent-color); font-weight:600;" title="${allTitle}" onclick="Editor.selectAllMultiCursor()">${allLabel}</button>` : ''}
            </div>
            <button type="button" style="padding:0 8px; font-size:0.85rem;" title="${closeTitle}" onclick="Editor.clearMultiCursor()">✕</button>
        `;

        if (allowFormatting && typeof Editor.updateToolbarOverflow === 'function') {
            Editor.updateToolbarOverflow();
        }
    },

    _refreshMultiCursorState: (scopeRoot, isCodeScope) => {
        const allMarks = Array.from(scopeRoot.querySelectorAll('.adv-multi-cursor'));
        Editor._lastAddedMark = allMarks.length > 0 ? allMarks[allMarks.length - 1] : null;

        const remaining = Editor._countMatchesInScope(
            scopeRoot,
            Editor.multiSelectTerm,
            isCodeScope,
            !!Editor._multiCursorWordBoundary,
            !!Editor._multiCursorCaseSensitive
        );
        Editor._multiCursorTotalMatches = allMarks.length + remaining;

        const masterMark = document.querySelector('.adv-multi-cursor.master');
        const sel = window.getSelection();
        if (masterMark && sel && document.body.contains(masterMark)) {
            const selRange = document.createRange();
            selRange.selectNodeContents(masterMark);
            sel.removeAllRanges();
            sel.addRange(selRange);
        }

        Editor._updateMultiCursorBadge(allMarks.length, Editor._multiCursorTotalMatches);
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
        Editor._ensureMultiCursorCaretStyle();

        Editor._multiCursorObserver = new MutationObserver(() => {
            if (!Editor.multiSelectActive || Editor._suspendMultiCursorSync) return;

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
                Editor._multiCursorCaseSensitive = true;
                Editor._multiCursorMoved = false;
                Editor._multiCursorAnchorEdge = 'left';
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
            if (!Editor._initMasterFromSelection()) return;
        } else if (Editor._multiCursorMoved) {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('editor_alerts.multicursor_moved_locked'), "info");
            }
            return;
        }

        const term = Editor.multiSelectTerm;
        const scopeRoot = Editor._multiCursorScope || editor;
        const isCodeScope = !!Editor._multiCursorCodePre;
        const wordBoundary = !!Editor._multiCursorWordBoundary;
        const caseSensitive = !!Editor._multiCursorCaseSensitive;

        if (!document.body.contains(scopeRoot)) {
            Editor.clearMultiCursor();
            return;
        }

        const refMark = (Editor._lastAddedMark && document.body.contains(Editor._lastAddedMark))
            ? Editor._lastAddedMark
            : document.querySelector('.adv-multi-cursor.master');

        const found = Editor._findNextOccurrence(scopeRoot, isCodeScope, term, wordBoundary, refMark, caseSensitive);

        if (found) {
            const range = document.createRange();
            range.setStart(found.node, found.offset);
            range.setEnd(found.node, found.offset + term.length);

            const mark = document.createElement('mark');
            mark.className = 'adv-multi-cursor';
            mark.textContent = range.toString();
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

    skipCurrentMultiCursor: () => {
        if (!Editor.multiSelectActive || Editor._multiCursorMoved) return;
        const master = document.querySelector('.adv-multi-cursor.master');
        const markToSkip = Editor._lastAddedMark;
        const scopeRoot = Editor._multiCursorScope || document.getElementById('noteContent');
        if (!master || !markToSkip || markToSkip === master || !scopeRoot || !document.body.contains(markToSkip)) return;

        const isCodeScope = !!Editor._multiCursorCodePre;
        const found = Editor._findNextOccurrence(scopeRoot, isCodeScope, Editor.multiSelectTerm, !!Editor._multiCursorWordBoundary, markToSkip, !!Editor._multiCursorCaseSensitive);
        if (!found) {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('editor_alerts.multicursor_no_more'), "info");
            }
            return;
        }

        const range = document.createRange();
        range.setStart(found.node, found.offset);
        range.setEnd(found.node, found.offset + Editor.multiSelectTerm.length);

        const newMark = document.createElement('mark');
        newMark.className = 'adv-multi-cursor';
        newMark.textContent = range.toString();
        range.deleteContents();
        range.insertNode(newMark);

        const skipParent = markToSkip.parentNode;
        if (skipParent) {
            while (markToSkip.firstChild) skipParent.insertBefore(markToSkip.firstChild, markToSkip);
            skipParent.removeChild(markToSkip);
            skipParent.normalize();
        }

        Editor._lastAddedMark = newMark;
        newMark.scrollIntoView({ behavior: 'smooth', block: 'nearest' });

        const sel = window.getSelection();
        if (sel && document.body.contains(master)) {
            const selRange = document.createRange();
            selRange.selectNodeContents(master);
            sel.removeAllRanges();
            sel.addRange(selRange);
        }

        const selectedCount = scopeRoot.querySelectorAll('.adv-multi-cursor').length;
        Editor._updateMultiCursorBadge(selectedCount, Editor._multiCursorTotalMatches);
    },

    selectAllMultiCursor: () => {
        if (!Editor.multiSelectActive) {
            if (!Editor._initMasterFromSelection()) return;
        } else if (Editor._multiCursorMoved) {
            return;
        }

        const scopeRoot = Editor._multiCursorScope || document.getElementById('noteContent');
        if (!scopeRoot || !document.body.contains(scopeRoot)) {
            Editor.clearMultiCursor();
            return;
        }

        const isCodeScope = !!Editor._multiCursorCodePre;
        const term = Editor.multiSelectTerm;
        const wordBoundary = !!Editor._multiCursorWordBoundary;
        const caseSensitive = !!Editor._multiCursorCaseSensitive;
        const existingCount = scopeRoot.querySelectorAll('.adv-multi-cursor').length;
        const maxToAdd = Math.max(0, Editor.MAX_MULTI_CURSOR_MATCHES - existingCount);

        const matches = [];
        let truncated = false;
        const walker = document.createTreeWalker(scopeRoot, NodeFilter.SHOW_TEXT, null, false);
        let txt;
        while ((txt = walker.nextNode())) {
            if (!Editor._isNodeSafeForMultiCursor(txt, scopeRoot, isCodeScope)) continue;
            const val = txt.nodeValue || '';
            let pos = 0;
            while (pos <= val.length - term.length) {
                const found = Editor._findTermInText(val, term, pos, wordBoundary, caseSensitive);
                if (found === -1) break;
                if (matches.length >= maxToAdd) {
                    truncated = true;
                    break;
                }
                matches.push({ node: txt, offset: found });
                pos = found + term.length;
            }
            if (truncated) break;
        }

        // Inserisce dal fondo verso l'inizio per non invalidare gli offset dei nodi di testo condivisi
        for (let i = matches.length - 1; i >= 0; i--) {
            const m = matches[i];
            const range = document.createRange();
            range.setStart(m.node, m.offset);
            range.setEnd(m.node, m.offset + term.length);
            const mark = document.createElement('mark');
            mark.className = 'adv-multi-cursor';
            mark.textContent = range.toString();
            range.deleteContents();
            range.insertNode(mark);
        }

        const allMarks = scopeRoot.querySelectorAll('.adv-multi-cursor');
        if (allMarks.length > 0) {
            Editor._lastAddedMark = allMarks[allMarks.length - 1];
        }

        const masterMark = document.querySelector('.adv-multi-cursor.master');
        const sel = window.getSelection();
        if (masterMark && sel) {
            const selRange = document.createRange();
            selRange.selectNodeContents(masterMark);
            sel.removeAllRanges();
            sel.addRange(selRange);
        }

        Editor._updateMultiCursorBadge(allMarks.length, Editor._multiCursorTotalMatches);

        if (truncated && typeof UI !== 'undefined' && UI.showToast) {
            UI.showToast(I18n.t('editor_alerts.multicursor_limit_toast', { max: Editor.MAX_MULTI_CURSOR_MATCHES }), "warning");
        }
    },

    toggleMultiCursorWordBoundary: () => {
        if (!Editor.multiSelectActive || Editor._multiCursorMoved) return;
        if (!Editor.multiSelectTerm || !Array.from(Editor.multiSelectTerm).every(ch => Editor._isWordChar(ch))) return;

        const scopeRoot = Editor._multiCursorScope || document.getElementById('noteContent');
        if (!scopeRoot || !document.body.contains(scopeRoot)) {
            Editor.clearMultiCursor();
            return;
        }

        const isCodeScope = !!Editor._multiCursorCodePre;
        Editor._multiCursorWordBoundary = !Editor._multiCursorWordBoundary;

        if (Editor._multiCursorWordBoundary) {
            const getEdgeChar = (el, side) => {
                let sib = side === 'prev' ? el.previousSibling : el.nextSibling;
                while (sib) {
                    const txt = sib.nodeType === 3 ? (sib.nodeValue || '') : (sib.textContent || '');
                    if (txt.length > 0) return side === 'prev' ? txt.charAt(txt.length - 1) : txt.charAt(0);
                    sib = side === 'prev' ? sib.previousSibling : sib.nextSibling;
                }
                return '';
            };

            let unwrapped = false;
            scopeRoot.querySelectorAll('.adv-multi-cursor:not(.master)').forEach(c => {
                const before = getEdgeChar(c, 'prev');
                const after = getEdgeChar(c, 'next');
                if (Editor._isWordChar(before) || Editor._isWordChar(after)) {
                    const parent = c.parentNode;
                    if (!parent) return;
                    while (c.firstChild) parent.insertBefore(c.firstChild, c);
                    parent.removeChild(c);
                    unwrapped = true;
                }
            });
            if (unwrapped) {
                scopeRoot.normalize();
            }
        }

        Editor._refreshMultiCursorState(scopeRoot, isCodeScope);
    },

    toggleMultiCursorCaseSensitive: () => {
        if (!Editor.multiSelectActive || Editor._multiCursorMoved) return;
        const scopeRoot = Editor._multiCursorScope || document.getElementById('noteContent');
        if (!scopeRoot || !document.body.contains(scopeRoot)) {
            Editor.clearMultiCursor();
            return;
        }

        const isCodeScope = !!Editor._multiCursorCodePre;
        Editor._multiCursorCaseSensitive = !Editor._multiCursorCaseSensitive;

        if (Editor._multiCursorCaseSensitive) {
            const masterMark = document.querySelector('.adv-multi-cursor.master');
            const masterMatchesTerm = !masterMark || masterMark.textContent.replace(/\u200B/g, '') === Editor.multiSelectTerm;

            if (masterMatchesTerm) {
                let unwrapped = false;
                scopeRoot.querySelectorAll('.adv-multi-cursor:not(.master)').forEach(c => {
                    if (c.textContent !== Editor.multiSelectTerm) {
                        const parent = c.parentNode;
                        if (!parent) return;
                        while (c.firstChild) parent.insertBefore(c.firstChild, c);
                        parent.removeChild(c);
                        unwrapped = true;
                    }
                });
                if (unwrapped) {
                    scopeRoot.normalize();
                }
            }
        }

        Editor._refreshMultiCursorState(scopeRoot, isCodeScope);
    },

    clearMultiCursor: () => {
        if (!Editor.multiSelectActive) return;

        clearTimeout(Editor._multiCursorTipTimer);
        if (typeof UI !== 'undefined' && typeof UI.hideCustomTooltip === 'function') {
            UI.hideCustomTooltip();
        }

        Editor.multiSelectActive = false;
        Editor._suspendMultiCursorSync = false;
        Editor.multiSelectTerm = '';
        const codePreToRehighlight = Editor._multiCursorCodePre;
        Editor._multiCursorScope = null;
        Editor._multiCursorCodePre = null;
        Editor._multiCursorWordBoundary = false;
        Editor._multiCursorCaseSensitive = true;
        Editor._multiCursorMoved = false;
        Editor._multiCursorAnchorEdge = 'left';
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
                if (c !== master) {
                    const cTw = document.createTreeWalker(c, NodeFilter.SHOW_TEXT, null, false);
                    let cTn;
                    while ((cTn = cTw.nextNode())) {
                        if (cTn.nodeValue && cTn.nodeValue.includes('\u200B')) {
                            cTn.nodeValue = cTn.nodeValue.replace(/\u200B/g, '');
                        }
                    }
                }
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