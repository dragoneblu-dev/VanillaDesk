/**
 * editor-keyboard.js
 * Sottomodulo di Editor.
 * Responsabilità: Intercettazione della digitazione pura (Auto-Close Brackets), 
 * Motore per le Scorciatoie Markdown (Markdown Shortcuts Engine) e Helper per i range.
 * Previene l'inserimento accidentale di Segnalibri nei Blocchi Codice.
 * Gestore Smart Home per i blocchi di codice (handleHomeKey).
 * Intercettazione della digitazione "[[" per LinkManager.openInternalModal() e "![[" per CitationManager.openModal().
 * Supporto ai trigger ```, ''' e --- anche all'interno degli elenchi e dopo <br> (Shift+Invio).
 * Auto-close dell'apice singolo (') limitato esclusivamente ai blocchi di codice e formule.
 * Calcolo offset tramite _getCodeOffset/_setCodeOffset nei blocchi <pre> per evitare sfasamenti su <br>.
 */

Object.assign(Editor, {

    // Analizza la sola riga corrente delimitata da <br> all'interno di un blocco
    _getCurrentLineBounds: (block, range) => {
        const brs = Array.from(block.querySelectorAll('br')).filter(br => br.closest('p, div, h1, h2, h3, li') === block);
        let lastBrBefore = null;
        let firstBrAfter = null;

        for (const br of brs) {
            const rBr = document.createRange();
            rBr.setStartAfter(br);
            rBr.collapse(true);
            if (rBr.compareBoundaryPoints(Range.START_TO_START, range) <= 0) {
                lastBrBefore = br;
            } else if (!firstBrAfter) {
                firstBrAfter = br;
            }
        }

        const preRange = range.cloneRange();
        if (lastBrBefore) preRange.setStartAfter(lastBrBefore);
        else preRange.selectNodeContents(block);
        preRange.setEnd(range.startContainer, range.startOffset);

        const postRange = range.cloneRange();
        if (firstBrAfter) {
            postRange.setStart(range.endContainer, range.endOffset);
            postRange.setEndBefore(firstBrAfter);
        } else {
            postRange.selectNodeContents(block);
            postRange.setStart(range.endContainer, range.endOffset);
        }

        return {
            lastBrBefore,
            firstBrAfter,
            textBefore: preRange.toString().replace(/[\u200B\uFEFF]/g, '').replace(/\u00A0/g, ' '),
            textAfter: postRange.toString().replace(/[\u200B\uFEFF]/g, '').replace(/\u00A0/g, ' ')
        };
    },

    // MOTORE SMART HOME: Alterna il cursore tra inizio riga e primo carattere valido
    handleHomeKey: (e) => {
        // Disabilitato se c'è Shift per preservare la selezione multipla nativa
        if (e.shiftKey) return false;

        const sel = window.getSelection();
        if (!sel.rangeCount) return false;

        let node = sel.anchorNode;
        if (node.nodeType === 3) node = node.parentNode;

        // Esegue lo Smart Home ESCLUSIVAMENTE nei blocchi di codice, 
        // lasciando intatta la navigazione visiva del browser per il testo normale
        const preNode = node.closest('pre.code-content');
        if (preNode) {
            e.preventDefault();
            const currentPos = Editor._getCodeOffset(preNode, sel.anchorNode, sel.anchorOffset);
            
            // Estrazione del testo puro per calcolare la griglia
            let text = '';
            const walker = document.createTreeWalker(preNode, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, null, false);
            let wNode;
            while ((wNode = walker.nextNode())) {
                if (wNode.nodeType === 3) text += wNode.nodeValue;
                else if (wNode.nodeName === 'BR') text += '\n';
            }

            // Identificazione dei limiti matematici della riga corrente
            const lineStart = text.lastIndexOf('\n', currentPos - 1) + 1;
            let nextNewline = text.indexOf('\n', currentPos);
            const lineEnd = nextNewline !== -1 ? nextNewline : text.length;
            
            const lineText = text.substring(lineStart, lineEnd);
            
            // Cerca il primo carattere che NON sia spazio, tab o spazio unificatore
            const firstNonSpaceMatch = lineText.match(/[^\s\u00A0\u200B]/);
            const firstNonSpaceIdx = firstNonSpaceMatch ? firstNonSpaceMatch.index : -1;
            
            let targetPos;
            
            if (firstNonSpaceIdx === -1) {
                // Riga vuota o solo spazi: vai a colonna 0
                targetPos = lineStart;
            } else {
                const textStartPos = lineStart + firstNonSpaceIdx;
                
                // IL TOGGLE: Se sono sull'inizio del testo, salto alla colonna 0. 
                // Altrimenti salto all'inizio del testo.
                if (currentPos === textStartPos) {
                    targetPos = lineStart;
                } else {
                    targetPos = textStartPos;
                }
            }

            Editor._setCodeOffset(preNode, targetPos, targetPos);
            return true;
        }
        
        return false;
    },

    handleBracketAutoClose: (e) => {
        // GUARDIA DIFENSIVA: Se l'evento proviene da un input nativo (es. titolo nota, ricerca) o elemento non contenteditable, esci immediatamente
        if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT' || e.target.isContentEditable === false)) {
            return;
        }

        const openPairs = { '(': ')', '{': '}', '"': '"', "'": "'" };
        const closeChars = [')', '}', '"', "'"];
        const quoteChars = ['"', "'"];

        const getBlockCaretPos = (block, range) => {
            const isCodePre = block.tagName === 'PRE' || (block.classList && block.classList.contains('code-content'));
            if (isCodePre && typeof Editor._getCodeOffset === 'function') {
                return Editor._getCodeOffset(block, range.startContainer, range.startOffset);
            }
            return Editor._getAbsoluteCaretPosition(block, true);
        };

        const setBlockCaretPos = (block, pos) => {
            const isCodePre = block.tagName === 'PRE' || (block.classList && block.classList.contains('code-content'));
            if (isCodePre && typeof Editor._setCodeOffset === 'function') {
                Editor._setCodeOffset(block, pos, pos);
            } else {
                Editor._setAbsoluteCaretPosition(block, pos, pos);
            }
        };

        // ==============================================================
        // INNESCO MAGICO: COLLEGAMENTI ("[[") E CITAZIONI LIVE ("![[")
        // ==============================================================
        if (e.key === '[') {
            const sel = window.getSelection();
            if (!sel.rangeCount) return;

            if (sel.isCollapsed) {
                const range = sel.getRangeAt(0);
                const node = range.startContainer;
                
                // Mai innescare l'UI se siamo nel codice (es. array JavaScript)
                if (!node.parentNode.closest('.code-content')) {
                    if (node.nodeType === 3 && range.startOffset > 0) {
                        const textBefore = node.textContent.substring(0, range.startOffset);

                        const isLiveCitationTrigger = textBefore.endsWith('![');
                        const isInternalLinkTrigger = !isLiveCitationTrigger && textBefore.endsWith('[');

                        if (isLiveCitationTrigger || isInternalLinkTrigger) {
                            e.preventDefault();
                            
                            const charsToRemove = isLiveCitationTrigger ? 2 : 1; // Rimuove "![" oppure "["
                            const startOffset = range.startOffset - charsToRemove;
                            let endOffset = range.startOffset;
                            
                            // Se la prima '[' aveva inserito una ']' automatica, la includiamo nella cancellazione
                            if (node.textContent.charAt(range.startOffset) === ']') {
                                endOffset += 1;
                            }
                            
                            const cleanRange = document.createRange();
                            cleanRange.setStart(node, startOffset);
                            cleanRange.setEnd(node, endOffset);
                            cleanRange.deleteContents();
                            cleanRange.collapse(true);

                            // Se il nodo di testo è rimasto vuoto ed è l'unico figlio del blocco, proteggiamo il layout con <br>
                            if (node.nodeType === Node.TEXT_NODE && node.nodeValue === '') {
                                const parent = node.parentNode;
                                if (parent && parent.childNodes.length === 1 && parent.id !== 'noteContent' && ['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(parent.tagName)) {
                                    parent.innerHTML = '<br>';
                                    cleanRange.setStart(parent, 0);
                                    cleanRange.collapse(true);
                                }
                            }

                            sel.removeAllRanges();
                            sel.addRange(cleanRange);
                            
                            Editor.saveSelection();
                            if (typeof UI !== 'undefined') UI.closeDrawer();

                            // DISPATCHER IN BASE AL TRIGGER DIGITATO
                            if (isLiveCitationTrigger) {
                                // "![[" -> Citazione Live Transclusion
                                if (typeof CitationManager !== 'undefined') {
                                    CitationManager.openModal(false);
                                }
                            } else {
                                // "[[" -> Collegamento Ipertestuale Interno
                                if (typeof LinkManager !== 'undefined') {
                                    LinkManager.isEditingMode = false;
                                    LinkManager.editingLink = null;
                                    LinkManager.openInternalModal();
                                }
                            }
                            return;
                        }
                    }
                }
            }
            // Auto-Close per le quadre singole (o wrapping se c'è selezione)
            const range = sel.getRangeAt(0);
            let targetNode = range.commonAncestorContainer;
            if (targetNode.nodeType === 3) targetNode = targetNode.parentNode;
            
            if (!WidgetManager.isProtectedBlock(targetNode) || WidgetManager.isInsideEditableWidgetArea(targetNode)) {
                const block = targetNode.closest('p, div, pre, li, h1, h2, h3, td, th') || document.getElementById('noteContent');
                if (block) {
                    e.preventDefault();
                    Editor.saveSnapshot();
                    if (!range.collapsed) {
                        const textContent = range.toString();
                        if (textContent) {
                            document.execCommand('insertText', false, '[' + textContent + ']');
                            const curSel = window.getSelection();
                            if (curSel.rangeCount > 0) {
                                const newRange = curSel.getRangeAt(0);
                                if (newRange.startContainer.nodeType === Node.TEXT_NODE) {
                                    const txtNode = newRange.startContainer;
                                    const endPos = newRange.startOffset - 1;
                                    const startPos = endPos - textContent.length;
                                    if (startPos >= 0 && endPos <= txtNode.nodeValue.length) {
                                        const wordRange = document.createRange();
                                        wordRange.setStart(txtNode, startPos);
                                        wordRange.setEnd(txtNode, endPos);
                                        curSel.removeAllRanges();
                                        curSel.addRange(wordRange);
                                    }
                                }
                            }
                            if (typeof Store !== 'undefined' && Store.triggerAutoSave) Store.triggerAutoSave();
                            return;
                        }
                    }
                    const currentPos = getBlockCaretPos(block, range);
                    document.execCommand('insertText', false, '[]');
                    setBlockCaretPos(block, currentPos + 1);
                }
            }
            return;
        }
        if (e.key === ']') {
            const sel = window.getSelection();
            if (sel.rangeCount && sel.isCollapsed) {
                const range = sel.getRangeAt(0);
                let targetNode = range.commonAncestorContainer;
                if (targetNode.nodeType === 3) targetNode = targetNode.parentNode;
                
                const block = targetNode.closest('p, div, pre, li, h1, h2, h3, td, th') || document.getElementById('noteContent');
                if (block) {
                    const postRange = range.cloneRange();
                    postRange.selectNodeContents(block);
                    postRange.setStart(range.endContainer, range.endOffset);
                    const charAfter = postRange.toString().replace(/\u200B/g, '').charAt(0);
                    
                    if (charAfter === ']') {
                        e.preventDefault();
                        const currentPos = getBlockCaretPos(block, range);
                        setBlockCaretPos(block, currentPos + 1);
                        return;
                    }
                }
            }
            return;
        }

        // ==============================================================
        // INNESCO RAPIDO BLOCCO DI CODICE (``` e ''')
        // Gestisce la digitazione del 3° carattere posizionando in-place il widget
        // ==============================================================
        if (e.key === '`' || e.key === "'") {
            const sel = window.getSelection();
            if (sel.rangeCount && sel.isCollapsed) {
                const range = sel.getRangeAt(0);
                let targetNode = range.commonAncestorContainer;
                if (targetNode.nodeType === 3) targetNode = targetNode.parentNode;

                // Non scattare se ci troviamo già all'interno di un blocco codice
                const isInsideCode = !!targetNode.closest('pre.code-content, .widget-type-code');

                if (!isInsideCode && (!WidgetManager.isProtectedBlock(targetNode) || WidgetManager.isInsideEditableWidgetArea(targetNode))) {
                    const block = targetNode.closest('p, div, h1, h2, h3, li') || document.getElementById('noteContent');
                    if (block && block.id !== 'noteContent') {
                        const lineInfo = Editor._getCurrentLineBounds(block, range);
                        const targetPair = e.key === '`' ? '``' : "''";

                        // Rileva se all'inizio della riga corrente sono già presenti esattamente due caratteri identici
                        if (lineInfo.textBefore.trim() === targetPair && lineInfo.textAfter.trim() === '') {
                            e.preventDefault();
                            Editor.saveSnapshot();

                            const resetRange = document.createRange();
                            if (lineInfo.lastBrBefore) {
                                const delRange = document.createRange();
                                delRange.setStartAfter(lineInfo.lastBrBefore);
                                delRange.setEnd(range.endContainer, range.endOffset);
                                delRange.deleteContents();
                                resetRange.setStartAfter(lineInfo.lastBrBefore);
                            } else {
                                block.innerHTML = '<br>';
                                resetRange.setStart(block, 0);
                            }
                            resetRange.collapse(true);
                            sel.removeAllRanges();
                            sel.addRange(resetRange);

                            // Sincronizza esplicitamente la selezione salvata per impedire salti all'inizio della nota
                            Editor.savedRange = resetRange.cloneRange();

                            // Inserisce il blocco di codice esattamente nella posizione del cursore
                            Editor.insertCodeBlock();
                            return;
                        }
                    }
                }
            }
        }
        
        if (!openPairs[e.key] && !closeChars.includes(e.key) && !quoteChars.includes(e.key)) return;

        const selection = window.getSelection();
        if (!selection.rangeCount) return;

        const range = selection.getRangeAt(0);
        let node = range.commonAncestorContainer;
        if (node.nodeType === 3) node = node.parentNode;

        // Auto-close dell'apice singolo (') limitato esclusivamente ai blocchi di codice e formule
        const isCodeOrFormula = !!node.closest('pre.code-content, .formula-editor-area');
        if (e.key === "'" && !isCodeOrFormula && range.collapsed) return;

        if (WidgetManager.isProtectedBlock(node) && !WidgetManager.isInsideEditableWidgetArea(node)) return;

        // WRAPPING DETERMINISTICO DI TESTO SELEZIONATO (PARENTESI E VIRGOLETTE)
        if (!range.collapsed && openPairs[e.key]) {
            e.preventDefault();
            
            // 1. Estrazione immediata del testo selezionato prima di qualsiasi mutazione
            const textContent = range.toString();
            if (!textContent) return;

            const openChar = e.key;
            const closeChar = openPairs[e.key];
            Editor.saveSnapshot();

            // 2. Sostituisce la sola selezione con il testo racchiuso
            document.execCommand('insertText', false, openChar + textContent + closeChar);

            // 3. Riposiziona la selezione esattamente sul testo interno escludendo i delimitatori
            const sel = window.getSelection();
            if (sel.rangeCount > 0) {
                const newRange = sel.getRangeAt(0);
                if (newRange.startContainer.nodeType === Node.TEXT_NODE) {
                    const txtNode = newRange.startContainer;
                    const endPos = newRange.startOffset - 1; 
                    const startPos = endPos - textContent.length; 
                    
                    if (startPos >= 0 && endPos <= txtNode.nodeValue.length) {
                        const wordRange = document.createRange();
                        wordRange.setStart(txtNode, startPos);
                        wordRange.setEnd(txtNode, endPos);
                        sel.removeAllRanges();
                        sel.addRange(wordRange);
                    }
                }
            }
            if (typeof Store !== 'undefined' && Store.triggerAutoSave) Store.triggerAutoSave();
            return;
        }

        const block = node.closest('p, div, pre, li, h1, h2, h3, td, th') || document.getElementById('noteContent');
        if (!block) return;

        const preRange = range.cloneRange();
        preRange.selectNodeContents(block);
        preRange.setEnd(range.startContainer, range.startOffset);
        const textBefore = preRange.toString().replace(/\u200B/g, '');
        const charBefore = textBefore.slice(-1);

        const postRange = range.cloneRange();
        postRange.selectNodeContents(block);
        postRange.setStart(range.endContainer, range.endOffset);
        const textAfter = postRange.toString().replace(/\u200B/g, '');
        const charAfter = textAfter.charAt(0);

        if (closeChars.includes(e.key) || quoteChars.includes(e.key)) {
            if (charAfter === e.key) {
                e.preventDefault();
                const currentPos = getBlockCaretPos(block, range);
                setBlockCaretPos(block, currentPos + 1);
                return;
            }
        }

        if (range.collapsed && openPairs[e.key]) {
            const isAlphanumericAfter = /[a-zA-Z0-9À-ÿ_]/.test(charAfter);
            if (isAlphanumericAfter) return; 

            // Se il carattere precedente è identico (es. stiamo digitando '' consecutivi),
            // non generare una nuova coppia di chiusura automatica ma lascia scorrere il singolo carattere
            if (quoteChars.includes(e.key)) {
                const isAlphanumericBefore = /[a-zA-Z0-9À-ÿ_]/.test(charBefore);
                if (isAlphanumericBefore || charBefore === e.key) return; 
            }

            e.preventDefault();
            Editor.saveSnapshot();
            
            const closeChar = openPairs[e.key];
            const currentPos = getBlockCaretPos(block, range);
            
            document.execCommand('insertText', false, e.key + closeChar);
            setBlockCaretPos(block, currentPos + 1);
            return;
        }
    },

    handleMarkdownShortcuts: () => {
        if (!AppState.isEditMode) return;
        
        // --- COLLEGAMENTO AL MENU INLINE (Cerca il testo digitato dopo le `[[`) ---
        if (typeof UI !== 'undefined' && UI.DocumentBrowser && UI.DocumentBrowser._inlineModeActive) {
            UI.DocumentBrowser.handleInlineTyping();
            return; 
        }

        const sel = window.getSelection();
        if (!sel.rangeCount || !sel.isCollapsed) return;

        const range = sel.getRangeAt(0);
        let node = range.startContainer;
        if (node.nodeType === 3) node = node.parentNode;
        
        const block = node.closest('p, div, h1, h2, h3, li');
        if (!block || block.id === 'noteContent') return;
        
        if (WidgetManager.isProtectedBlock(block)) return;

        const isListElement = block.tagName === 'LI';
        const lineInfo = Editor._getCurrentLineBounds(block, range);
        if (lineInfo.textAfter.trim() !== '') return;
        const textRaw = lineInfo.textBefore;

        const clearCurrentLine = () => {
            const newRange = document.createRange();
            if (lineInfo.lastBrBefore) {
                const delRange = document.createRange();
                delRange.setStartAfter(lineInfo.lastBrBefore);
                delRange.setEnd(range.endContainer, range.endOffset);
                delRange.deleteContents();
                newRange.setStartAfter(lineInfo.lastBrBefore);
            } else {
                block.innerHTML = '<br>';
                newRange.setStart(block, 0);
            }
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
            return newRange;
        };

        const rules = [
            {
                trigger: /^---$/,
                execute: () => {
                    const hr = document.createElement('hr');
                    if (lineInfo.lastBrBefore) {
                        const curRange = clearCurrentLine();
                        curRange.insertNode(hr);
                        const afterRange = document.createRange();
                        afterRange.setStartAfter(hr);
                        afterRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(afterRange);
                    } else {
                        const p = document.createElement('p');
                        p.innerHTML = '<br>';
                        block.parentNode.insertBefore(hr, block);
                        block.parentNode.replaceChild(p, block);

                        const newRange = document.createRange();
                        newRange.setStart(p, 0);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }
                }
            },
            {
                trigger: /^(```|''')\s?$/,
                execute: () => {
                    const newRange = clearCurrentLine();
                    Editor.savedRange = newRange.cloneRange();
                    Editor.insertCodeBlock();
                }
            },
            {
                trigger: /^[-*]\s$/,
                skipInSameList: (li) => !!li.closest('ul:not(.adv-checklist)'),
                execute: () => {
                    clearCurrentLine();
                    document.execCommand('insertUnorderedList', false, null);
                }
            },
            {
                trigger: /^(\d+)\.\s$/,
                execute: (match) => {
                    const startNum = match[1];
                    clearCurrentLine();
                    document.execCommand('insertOrderedList', false, null);

                    const currSel = window.getSelection();
                    if (currSel.rangeCount > 0) {
                        let currNode = currSel.anchorNode;
                        if (currNode.nodeType === 3) currNode = currNode.parentNode;
                        const ol = currNode.closest('ol');
                        if (ol && startNum !== "1") {
                            ol.setAttribute('start', startNum);
                        }
                    }
                }
            },
            {
                trigger: /^\[\]\s$/,
                execute: () => {
                    clearCurrentLine();
                    Editor.saveSelection();
                    Editor.insertChecklist();
                }
            }
        ];

        for (let rule of rules) {
            if (isListElement && rule.skipInSameList && rule.skipInSameList(block)) continue;

            const match = textRaw.match(rule.trigger);
            if (match) {
                Editor.saveSnapshot();
                rule.execute(match);
                if (typeof Store !== 'undefined') Store.triggerAutoSave();
                break; 
            }
        }
    },

    getSelectedBlocks: (range) => {
        const editor = document.getElementById('noteContent');
        let startNode = range.startContainer;
        let endNode = range.endContainer;
        
        while (startNode && startNode.parentNode !== editor && startNode !== editor) {
            if (Editor.isBlockElement(startNode)) break;
            startNode = startNode.parentNode;
        }
        while (endNode && endNode.parentNode !== editor && endNode !== editor) {
            if (Editor.isBlockElement(endNode)) break;
            endNode = endNode.parentNode;
        }
        
        if (startNode === editor) startNode = range.startContainer.nodeType === 3 ? range.startContainer : range.startContainer.childNodes[range.startOffset];
        if (endNode === editor) endNode = range.endContainer.nodeType === 3 ? range.endContainer : range.endContainer.childNodes[range.endOffset];
        
        const blocks = [];
        let current = startNode;
        while (current) {
            if (Editor.isBlockElement(current)) blocks.push(current);
            if (current === endNode || current.contains(endNode)) break;
            if (current.nextSibling) current = current.nextSibling;
            else {
                let parent = current.parentNode;
                while (parent && !parent.nextSibling && parent !== editor) parent = parent.parentNode;
                current = parent ? parent.nextSibling : null;
            }
        }
        return [...new Set(blocks)].filter(b => b);
    },

    isBlockElement: (node) => node && node.nodeType === 1 && ['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'PRE', 'BLOCKQUOTE'].includes(node.nodeName)
});

document.addEventListener('DOMContentLoaded', () => {
    const editorEl = document.getElementById('noteContent');
    if (editorEl) {
        editorEl.addEventListener('keydown', (e) => {
            const isCtrlOrCmd = e.ctrlKey || e.metaKey;
            const key = e.key.toLowerCase();
            
            if (isCtrlOrCmd && AppState.isEditMode) {
                if (e.shiftKey && key === 'b') {
                    e.preventDefault();
                    
                    // Prevenzione inserimento segnalibro nei blocchi di codice
                    const sel = window.getSelection();
                    if (sel.rangeCount > 0) {
                        const node = sel.anchorNode;
                        if (node && node.nodeType === 3) {
                            if (node.parentNode.closest('.code-content')) {
                                if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(I18n.t('editor_alerts.bookmark_code_blocked'), "warning");
                                return;
                            }
                        } else if (node && node.closest('.code-content')) {
                            if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(I18n.t('editor_alerts.bookmark_code_blocked'), "warning");
                            return;
                        }
                    }

                    Editor.saveSelection(); 
                    Editor.insertBookmark();
                    if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
                    return;
                }
            }

            // MOTORE INTERCETTAZIONE TASTO HOME (Inizio Riga per Blocchi Codice; Home/End su testo sono gestiti in EventsGlobal)
            if (e.key === 'Home') {
                if (AppState.isEditMode && Editor.handleHomeKey(e)) {
                    return;
                }
            }
        });
    }
});