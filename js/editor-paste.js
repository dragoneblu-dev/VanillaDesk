/**
 * editor-paste.js
 * Modulo orchestratore per la gestione dell'evento Incolla (Paste) nell'Editor.
 * Sottomodulo di Editor (i parser e la sanificazione HTML sono in 'editor-paste-parser.js' ed 'editor-paste-html.js').
 * - Smistamento per input nativi, tabelle Excel/Google Sheets, screenshot/immagini pure (singole o multiple), URL web/YouTube e widget protetti.
 * - Smart Link Wrap su selezione testuale prima dell'ancoraggio asincrono.
 * - Riuso diretto delle immagini interne di VanillaDesk (via data-image-ref o blob presente in Editor.imageCache) senza duplicare file su disco.
 * - Supporto completo incolla immagini e HTML dentro blocchi Colonne (.col-box e .adv-columns-continuous) e singole immagini in celle di tabella semplice.
 * - Posizionamento intelligente delle immagini incollate: inline se altezza <= 150px, in blocco <p> o separato da <br> se > 150px (coerente con lo spostamento via mouse).
 * - Incolla testo piano con preservazione dello spazio finale precedente al cursore (senza collasso Blink su execCommand).
 * - Intercettore diretto in fase di cattura su #inlineNoteInput e #bookmarkCommentInput con preservazione dell'Undo nativo.
 */

Object.assign(Editor, {

    // Inserisce un frammento HTML inline nel Range collassando il cursore all'esatta fine del contenuto
    _insertInlineHTMLAndCollapse: (htmlString, range, selection) => {
        if (!range || !selection) return;

        range.deleteContents();
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = htmlString;
        const frag = document.createDocumentFragment();
        while (tempDiv.firstChild) frag.appendChild(tempDiv.firstChild);

        const lastChild = frag.lastChild;
        range.insertNode(frag);

        if (lastChild) {
            const newRange = document.createRange();
            if (lastChild.nodeType === Node.TEXT_NODE) {
                newRange.setStart(lastChild, lastChild.nodeValue.length);
            } else {
                newRange.setStartAfter(lastChild);
            }
            newRange.collapse(true);
            selection.removeAllRanges();
            selection.addRange(newRange);
            if (typeof Editor !== 'undefined') {
                Editor.savedRange = newRange.cloneRange();
            }
        }
    },

    _getEffectiveImageHeight: async (imgEl) => {
        if (!imgEl) return 0;
        const explicitH = parseFloat(imgEl.style && imgEl.style.height);
        if (explicitH > 0) return explicitH;

        let natW = imgEl.naturalWidth || 0;
        let natH = imgEl.naturalHeight || 0;

        if (!natH && imgEl.src) {
            const dims = await new Promise((resolve) => {
                const probe = new Image();
                probe.onload = () => resolve({ w: probe.naturalWidth || 0, h: probe.naturalHeight || 0 });
                probe.onerror = () => resolve({ w: 0, h: 0 });
                probe.src = imgEl.src;
            });
            natW = dims.w;
            natH = dims.h;
        }

        if (!natH) return 0;
        const maxW = parseFloat(imgEl.style && imgEl.style.maxWidth);
        if (maxW > 0 && natW > 0 && maxW < natW) {
            return Math.round(natH * (maxW / natW));
        }
        return natH;
    },

    _hasVisibleInRange: (r) => {
        if (!r) return false;
        if (r.toString().replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) return true;
        const frag = r.cloneContents();
        return !!(frag && frag.querySelector && frag.querySelector('img, audio, video, iframe, svg, .adv-inline-shell'));
    },

    _hasVisibleInlineSide: (imgNode, dir, host) => {
        let curr = imgNode;
        while (curr && curr !== host) {
            let sib = dir === 'prev' ? curr.previousSibling : curr.nextSibling;
            while (sib) {
                if (sib.nodeType === 1 && (sib.tagName === 'BR' || ['P', 'DIV', 'UL', 'OL', 'TABLE', 'BLOCKQUOTE', 'PRE'].includes(sib.tagName))) {
                    return false;
                }
                if (sib.nodeType === 3 && sib.nodeValue.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) return true;
                if (sib.nodeType === 1) {
                    if (sib.matches('img, audio, video, iframe, svg, .adv-inline-shell')) return true;
                    if (sib.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) return true;
                    if (sib.querySelector('img, audio, video, iframe, svg, .adv-inline-shell')) return true;
                }
                sib = dir === 'prev' ? sib.previousSibling : sib.nextSibling;
            }
            curr = curr.parentNode;
        }
        return false;
    },

    // Inserisce una singola immagine: inline se <= 150px di altezza, come blocco <p> o separata da <br> se > 150px
    _insertPastedImageNode: (imgNode, insertRange, imageHeight, editorRootEl) => {
        if (!imgNode || !insertRange) return null;

        const isTall = imageHeight > 150;
        let startEl = insertRange.startContainer.nodeType === 3
            ? insertRange.startContainer.parentNode
            : insertRange.startContainer;
        if (!startEl) return null;

        const colArea = startEl.closest ? startEl.closest('.col-box, .adv-columns-continuous') : null;
        if (colArea && typeof EventsGlobal !== 'undefined' && typeof EventsGlobal._cleanFloatStylesForColumn === 'function') {
            EventsGlobal._cleanFloatStylesForColumn(imgNode);
        }

        const blockHost = startEl.closest ? startEl.closest('p, h1, h2, h3, h4, h5, h6') : null;
        const inlineHost = startEl.closest ? startEl.closest('td, th, li, blockquote') : null;
        const hasNestedBlock = !!(blockHost && (!inlineHost || inlineHost.contains(blockHost)));
        const isInlineContainer = !hasNestedBlock && !!(inlineHost || (colArea && colArea.classList.contains('adv-columns-continuous')));

        const nextRange = document.createRange();

        // A. Contenitori a singola linea con <br> (td, th, li, blockquote senza <p>, testo nudo in colonne continue)
        if (isInlineContainer) {
            let host = inlineHost || colArea;
            if (host.classList && host.classList.contains('adv-checklist-item')) {
                host = host.querySelector(':scope > .checklist-text') || host;
            }
            const hostCleanText = (host.textContent || '').replace(/[\u200B\uFEFF\u00A0\s]/g, '');
            const hostHasMedia = !!host.querySelector('img, audio, video, iframe, svg, .adv-inline-shell');
            if (!hostCleanText && !hostHasMedia) {
                Array.from(host.children).forEach(ch => { if (ch.tagName === 'BR') ch.remove(); });
            }

            if (isTall && colArea && colArea.classList.contains('adv-columns-continuous') && !inlineHost && !hostCleanText && !hostHasMedia) {
                const imgP = document.createElement('p');
                imgP.appendChild(imgNode);
                host.innerHTML = '';
                host.appendChild(imgP);
                const pAfter = document.createElement('p');
                pAfter.innerHTML = '<br>';
                host.appendChild(pAfter);
                nextRange.setStart(pAfter, 0);
                nextRange.collapse(true);
                return nextRange;
            }

            insertRange.insertNode(imgNode);
            if (isTall) {
                if (Editor._hasVisibleInlineSide(imgNode, 'prev', host)) {
                    imgNode.parentNode.insertBefore(document.createElement('br'), imgNode);
                }
                if (Editor._hasVisibleInlineSide(imgNode, 'next', host)) {
                    imgNode.parentNode.insertBefore(document.createElement('br'), imgNode.nextSibling);
                }
            }
            nextRange.setStartAfter(imgNode);
            nextRange.collapse(true);
            return nextRange;
        }

        // B. Paragrafo o Intestazione (<p>, <h1>..<h6>)
        if (blockHost && blockHost.id !== 'noteContent') {
            if (!isTall) {
                const hasVisible = Editor._hasVisibleInRange((() => {
                    const r = document.createRange(); r.selectNodeContents(blockHost); return r;
                })());
                if (!hasVisible) {
                    Array.from(blockHost.children).forEach(ch => { if (ch.tagName === 'BR') ch.remove(); });
                }
                insertRange.insertNode(imgNode);
                nextRange.setStartAfter(imgNode);
                nextRange.collapse(true);
                return nextRange;
            }

            const headR = document.createRange();
            headR.setStart(blockHost, 0);
            headR.setEnd(insertRange.startContainer, insertRange.startOffset);
            const hasHead = Editor._hasVisibleInRange(headR);

            const tailR = document.createRange();
            tailR.setStart(insertRange.endContainer, insertRange.endOffset);
            tailR.setEnd(blockHost, blockHost.childNodes.length);
            const tailFrag = tailR.extractContents();
            const tailCheckR = document.createRange();
            tailCheckR.selectNodeContents(tailFrag);
            const hasTail = Editor._hasVisibleInRange(tailCheckR);

            if (!hasHead && !hasTail) {
                let imgP = blockHost;
                if (blockHost.tagName === 'P') {
                    blockHost.innerHTML = '';
                    blockHost.appendChild(imgNode);
                } else {
                    imgP = document.createElement('p');
                    imgP.appendChild(imgNode);
                    blockHost.parentNode.replaceChild(imgP, blockHost);
                }
                if (!imgP.nextElementSibling) {
                    const pAfter = document.createElement('p');
                    pAfter.innerHTML = '<br>';
                    imgP.parentNode.insertBefore(pAfter, imgP.nextSibling);
                    nextRange.setStart(pAfter, 0);
                } else {
                    nextRange.setStartAfter(imgNode);
                }
                nextRange.collapse(true);
                return nextRange;
            }

            const imgP = document.createElement('p');
            imgP.appendChild(imgNode);
            if (hasHead) {
                blockHost.parentNode.insertBefore(imgP, blockHost.nextSibling);
            } else {
                blockHost.parentNode.replaceChild(imgP, blockHost);
            }

            if (hasTail) {
                const tailTag = blockHost.tagName === 'P' ? 'p' : blockHost.tagName.toLowerCase();
                const tailP = document.createElement(tailTag);
                tailP.appendChild(tailFrag);
                imgP.parentNode.insertBefore(tailP, imgP.nextSibling);
                nextRange.setStart(tailP, 0);
            } else if (!imgP.nextElementSibling) {
                const pAfter = document.createElement('p');
                pAfter.innerHTML = '<br>';
                imgP.parentNode.insertBefore(pAfter, imgP.nextSibling);
                nextRange.setStart(pAfter, 0);
            } else {
                nextRange.setStartAfter(imgNode);
            }
            nextRange.collapse(true);
            return nextRange;
        }

        // C. Direttamente in #noteContent o .col-box
        const imgWrapperP = document.createElement('p');
        imgWrapperP.appendChild(imgNode);
        insertRange.insertNode(imgWrapperP);

        if (isTall && !imgWrapperP.nextElementSibling) {
            const pAfter = document.createElement('p');
            pAfter.innerHTML = '<br>';
            imgWrapperP.parentNode.insertBefore(pAfter, imgWrapperP.nextSibling);
            nextRange.setStart(pAfter, 0);
        } else {
            nextRange.setStartAfter(imgNode);
        }
        nextRange.collapse(true);
        return nextRange;
    },

    handlePaste: (e) => {
        const clipboardData = (e.clipboardData || window.clipboardData);
        if (!clipboardData) return;

        // ISOLAMENTO RIGOROSO CONTROLLI NATIVI:
        // Se l'incolla avviene all'interno di un tag INPUT o TEXTAREA, lasciamo che sia il browser a gestire l'operazione
        const target = e.target;
        if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA')) {
            if (target.classList && target.classList.contains('adv-number-input')) {
                const text = clipboardData.getData('text/plain');
                if (text && (text.includes(',') || /^\s+|\s+$/.test(text))) {
                    e.preventDefault();
                    document.execCommand('insertText', false, text.trim().replace(',', '.'));
                    return;
                }
            }
            return;
        }

        const pastedText = clipboardData.getData('text/plain');
        const pastedHTML = clipboardData.getData('text/html');
        const pastedRTF = clipboardData.getData('text/rtf') || '';

        const sel = window.getSelection();
        if (!sel.rangeCount) return;
        
        let targetNode = sel.anchorNode;
        if (targetNode.nodeType === 3) targetNode = targetNode.parentNode;

        // Controllo contesti protetti ed editor dedicati (Note Inline e Commenti Segnalibri)
        const isInsideWidget = WidgetManager.isProtectedBlock(targetNode) || WidgetManager.isProtectedInline(targetNode);
        const columnArea = targetNode.closest('.widget-type-columns .col-box, .widget-type-columns .adv-columns-continuous');
        const isInsideProtectedWidget = isInsideWidget && !columnArea;
        const titleNode = targetNode.closest('.widget-title, .adv-table-title');
        const codePreNode = targetNode.closest('pre.code-content');
        const codeWrapper = codePreNode ? targetNode.closest('[data-widget-type="code"]') : null;
        const snippetText = targetNode.closest('.snippet-text');

        // =========================================================================
        // PRIORITÀ TABELLE EXCEL / GOOGLE SHEETS ISOLATE:
        // Riconosce ed estrae tabelle pure di fogli di calcolo SOLO SE non si tratta di un intero documento Word/Docs
        // =========================================================================
        const isSpreadsheetData = !isInsideWidget && Editor._isExcelOrSpreadsheetPaste(pastedHTML, pastedText);

        if (isSpreadsheetData) {
            const tableHTML = Editor._createSimpleTableFromExcel(pastedHTML, pastedText);
            if (tableHTML) {
                e.preventDefault();
                Editor.saveSnapshot(true);

                if (sel.rangeCount > 0 && !sel.isCollapsed) {
                    sel.getRangeAt(0).deleteContents();
                }

                const currentRange = sel.getRangeAt(0);
                let blockUnderCursor = currentRange.startContainer.nodeType === 3 ? currentRange.startContainer.parentNode : currentRange.startContainer;
                blockUnderCursor = blockUnderCursor.closest ? blockUnderCursor.closest('p, div, h1, h2, h3, h4, h5, h6') : null;

                if (Editor.isEmptyBlock(blockUnderCursor) && blockUnderCursor.parentNode && blockUnderCursor.parentNode.contains(blockUnderCursor)) {
                    currentRange.setStartBefore(blockUnderCursor);
                    currentRange.collapse(true);
                    blockUnderCursor.remove();
                    sel.removeAllRanges();
                    sel.addRange(currentRange);
                }

                const tempDiv = document.createElement('div');
                tempDiv.innerHTML = tableHTML;

                if (typeof Editor.cleanDOMTree === 'function') {
                    Editor.cleanDOMTree(tempDiv);
                }

                const frag = document.createDocumentFragment();
                while (tempDiv.firstChild) frag.appendChild(tempDiv.firstChild);

                const lastNode = frag.lastChild;
                currentRange.deleteContents();
                currentRange.insertNode(frag);

                if (lastNode) {
                    const newRange = document.createRange();
                    newRange.setStartAfter(lastNode);
                    newRange.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(newRange);
                }

                Editor._ensureLastLineBreak(document.getElementById('noteContent'));

                if (typeof WidgetManager !== 'undefined') {
                    WidgetManager.mountAll();
                }
                if (typeof Store !== 'undefined') {
                    Store.triggerAutoSave();
                }
                return;
            }
        }

        // =========================================================================
        // RICONOSCIMENTO PAYLOAD EXCEL / OFFICE (Neutralizza immagine raster screenshot)
        // =========================================================================
        const isFromOfficeOrExcel = isSpreadsheetData || (pastedHTML && (
            pastedHTML.includes('excel') || 
            pastedHTML.includes('schemas-microsoft-com') || 
            pastedHTML.includes('office') ||
            pastedHTML.includes('data-sheets-')
        )) || (pastedText && pastedText.includes('\t'));

        const items = Array.from((clipboardData || e.originalEvent.clipboardData).items || []);
        const imageFiles = [];
        for (const item of items) {
            if (item.kind === 'file' && item.type && item.type.includes('image/')) {
                const fileObj = item.getAsFile();
                if (fileObj) imageFiles.push(fileObj);
            }
        }
        if (imageFiles.length === 0 && clipboardData.files && clipboardData.files.length > 0) {
            for (const fileObj of Array.from(clipboardData.files)) {
                if (fileObj && fileObj.type && fileObj.type.includes('image/')) {
                    imageFiles.push(fileObj);
                }
            }
        }

        // Verifica se l'HTML negli appunti contiene già un riferimento interno di VanillaDesk (data-image-ref o blob in imageCache)
        const hasInternalImageRef = !!(pastedHTML && /\bdata-image-ref=["'][^"']+["']/i.test(pastedHTML));
        let hasCachedBlobImage = false;
        if (!hasInternalImageRef && pastedHTML && typeof Editor !== 'undefined' && Editor.imageCache) {
            const blobMatch = pastedHTML.match(/<img\b[^>]*\bsrc=["'](blob:[^"']+)["']/i);
            if (blobMatch && blobMatch[1]) {
                hasCachedBlobImage = Object.values(Editor.imageCache).includes(blobMatch[1]);
            }
        }

        // 1. GESTIONE SCREENSHOT O FILE IMMAGINE PURI (Singoli o Multipli senza testo di contorno)
        const hasTextContent = (pastedText && pastedText.trim().length > 0) || (pastedHTML && pastedHTML.replace(/<[^>]*>/g, '').trim().length > 0);
        const rawPlainTrimmed = (pastedText || '').trim();
        const isFileNamesOnlyText = !pastedHTML && imageFiles.length > 0 && rawPlainTrimmed.length > 0 &&
            rawPlainTrimmed.split(/\r\n|\n|\r/).every(line => {
                const cleanLine = line.trim();
                if (!cleanLine) return true;
                let decodedLine = cleanLine;
                try { decodedLine = decodeURIComponent(cleanLine); } catch (_) {}
                return imageFiles.some(f =>
                    decodedLine === f.name ||
                    decodedLine.endsWith('/' + f.name) ||
                    decodedLine.endsWith('\\' + f.name)
                );
            });

        if (!isSpreadsheetData && !isFromOfficeOrExcel && !hasInternalImageRef && !hasCachedBlobImage && imageFiles.length > 0 && (!hasTextContent || isFileNamesOnlyText)) {
            const isBlockedTarget = (isInsideWidget && !targetNode.closest('.simple-table-wrapper td, .simple-table-wrapper th, .widget-type-columns .col-box, .widget-type-columns .adv-columns-continuous')) ||
                                    !!targetNode.closest('.code-content');
            if (isBlockedTarget) {
                e.preventDefault();
                if (typeof UI !== 'undefined' && UI.showToast) {
                    UI.showToast(I18n.t('events_drag.toast_image_in_widget_blocked'), "warning");
                }
                return;
            }

            if (!sel.isCollapsed && typeof Editor.handleBulkWidgetDeletion === 'function') {
                if (!Editor.handleBulkWidgetDeletion()) {
                    e.preventDefault();
                    return;
                }
            }

            e.preventDefault();
            Editor.saveSnapshot(true);

            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(typeof I18n !== 'undefined' && typeof I18n.t === 'function' ? I18n.t('editor_core.toast_saving_image') : "Salvataggio immagine in corso...", "info");
            }

            let insertRange = sel.getRangeAt(0).cloneRange();
            const noteIdAtStart = typeof AppState !== 'undefined' ? AppState.currentNoteId : null;
            const colShell = columnArea ? columnArea.closest('.widget-type-columns') : null;
            const editorRootEl = document.getElementById('noteContent');

            (async () => {
                let insertedAny = false;

                for (const fileOrBlob of imageFiles) {
                    const saved = await Editor.saveImageSource(fileOrBlob);
                    if (!saved) continue;
                    if (typeof AppState !== 'undefined' && AppState.currentNoteId !== noteIdAtStart) return;

                    if (!insertedAny) insertRange.deleteContents();

                    const imgNode = document.createElement('img');
                    imgNode.src = saved.blobUrl;
                    imgNode.setAttribute('data-image-ref', saved.fileName);
                    imgNode.setAttribute('alt', fileOrBlob.name || 'Immagine');
                    imgNode.setAttribute('onerror', 'Editor.handleImageError(this)');

                    const updatedRange = Editor._insertPastedImageNode(imgNode, insertRange, saved.height || 0, editorRootEl);
                    if (updatedRange) insertRange = updatedRange;
                    insertedAny = true;
                }

                if (!insertedAny) return;

                sel.removeAllRanges();
                sel.addRange(insertRange);
                if (typeof Editor !== 'undefined') {
                    Editor.savedRange = insertRange.cloneRange();
                    if (typeof Editor._ensureLastLineBreak === 'function') {
                        Editor._ensureLastLineBreak(editorRootEl);
                    }
                }

                if (colShell && document.body.contains(colShell) && typeof ColumnManager !== 'undefined') {
                    ColumnManager.syncStateFromDOM(colShell.id);
                }

                if (typeof AppState !== 'undefined' && AppState.currentNoteId) {
                    const curNote = Store.getNote(AppState.currentNoteId);
                    if (curNote && typeof Editor.getCleanHTML === 'function') {
                        curNote.content = Editor.getCleanHTML();
                        curNote._isDirty = true;
                        curNote.updatedAt = new Date().toISOString();
                    }
                }

                if (typeof TemplateManager !== 'undefined' && typeof TemplateManager.toggleEmptyOverlay === 'function') {
                    TemplateManager.toggleEmptyOverlay();
                }
                if (typeof Store !== 'undefined') {
                    Store.triggerAutoSave();
                }
            })();

            return;
        }
        
        // Muro di Sicurezza Anti-Zombie su selezione multipla
        if (!sel.isCollapsed) {
            if (typeof Editor !== 'undefined' && Editor.handleBulkWidgetDeletion) {
                if (!Editor.handleBulkWidgetDeletion()) {
                    e.preventDefault();
                    return;
                }
            }
        }

        const isHeavyLoad = pastedText.length > 15000 || (pastedHTML && pastedHTML.length > 30000);
        e.preventDefault();

        // Salvataggio preventivo dello snapshot PRIMA di qualsiasi alterazione del DOM (selezione o marker)
        Editor.saveSnapshot(true);

        const rawPastedText = (pastedText || '').trim();
        const hasImagesInHTML = pastedHTML && /<img\b/i.test(pastedHTML);
        // Non trattare come URL web se l'HTML veicola immagini (es. Google Immagini che fornisce l'URL in text/plain)
        const isSingleWebUrl = !hasImagesInHTML && /^https?:\/\/[^\s]+$/i.test(rawPastedText);
        const isCodeContext = targetNode.closest && !!targetNode.closest('.code-content, [data-widget-type="code"]');

        // SMART LINK WRAP: Se c'è testo selezionato e si incolla un URL, avvolge direttamente il testo prima di rimuoverlo
        if (!isInsideProtectedWidget && !isCodeContext && !snippetText && isSingleWebUrl && !sel.isCollapsed && sel.rangeCount > 0) {
            const wrapRange = sel.getRangeAt(0);
            const selectedText = wrapRange.toString();
            if (selectedText.trim().length > 0) {
                const link = document.createElement('a');
                link.href = rawPastedText;
                link.target = '_blank';
                link.textContent = selectedText;

                wrapRange.deleteContents();
                wrapRange.insertNode(link);

                const newRange = document.createRange();
                newRange.setStartAfter(link);
                newRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(newRange);
                if (typeof Editor !== 'undefined') Editor.savedRange = newRange.cloneRange();

                Store.triggerAutoSave();
                return;
            }
        }

        // =========================================================================
        // ANCORAGGIO PREVENTIVO NEL DOM VIVO (Previene perdita del range su await)
        // =========================================================================
        const editorRootEl = document.getElementById('noteContent');
        let preAsyncAnchorMarker = null;

        if (!isInsideProtectedWidget && sel.rangeCount > 0 && editorRootEl && editorRootEl.contains(sel.anchorNode)) {
            const rawRange = sel.getRangeAt(0);
            preAsyncAnchorMarker = document.createElement('span');
            preAsyncAnchorMarker.id = 'paste-anchor-temp-' + Date.now();
            preAsyncAnchorMarker.style.display = 'none';

            if (!rawRange.collapsed) {
                const getBlockHost = (n) => {
                    const el = n.nodeType === 3 ? n.parentNode : n;
                    const blk = el && el.closest ? el.closest('p, div, li, h1, h2, h3, h4, h5, h6, blockquote') : null;
                    if (!blk || blk.id === 'noteContent' || blk.classList.contains('col-box') || blk.classList.contains('adv-columns-continuous')) return null;
                    if (blk.closest('.adv-widget-shell, .simple-table-wrapper') && !blk.closest('.col-box, .adv-columns-continuous')) return null;
                    return editorRootEl.contains(blk) ? blk : null;
                };
                const startBlock = getBlockHost(rawRange.startContainer);
                const endBlock = getBlockHost(rawRange.endContainer);

                rawRange.deleteContents();

                // Se la selezione attraversava due blocchi distinti, deleteContents() lascia i due blocchi separati
                // e collassa il range nell'antenato comune: li fondiamo subito in startBlock con il marker al punto di giunzione.
                if (startBlock && endBlock && startBlock !== endBlock &&
                    document.body.contains(startBlock) && document.body.contains(endBlock)) {

                    if (startBlock.lastChild && startBlock.lastChild.nodeName === 'BR') {
                        startBlock.lastChild.remove();
                    }
                    startBlock.appendChild(preAsyncAnchorMarker);

                    const endHasBrOnly = endBlock.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim() === '' &&
                                         !endBlock.querySelector('img, audio, iframe, input, svg, .adv-widget-shell, .adv-inline-shell');
                    if (!endHasBrOnly) {
                        while (endBlock.firstChild) {
                            startBlock.appendChild(endBlock.firstChild);
                        }
                    }
                    endBlock.remove();
                } else {
                    rawRange.insertNode(preAsyncAnchorMarker);
                }
            } else {
                rawRange.insertNode(preAsyncAnchorMarker);
            }
        }

        const processPaste = async () => {
            try {
                // Gestione incolla link web su cursore collassato
                if (!isInsideProtectedWidget && !isCodeContext && !snippetText && isSingleWebUrl) {
                    if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
                        const restoreRange = document.createRange();
                        restoreRange.setStartBefore(preAsyncAnchorMarker);
                        restoreRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(restoreRange);
                        preAsyncAnchorMarker.remove();
                        preAsyncAnchorMarker = null;
                    }

                    const currentRange = sel.getRangeAt(0);
                    const link = document.createElement('a');
                    link.href = rawPastedText;
                    link.target = "_blank";
                    
                    const displayText = (typeof LinkManager !== 'undefined' && typeof LinkManager._truncateUrl === 'function')
                        ? LinkManager._truncateUrl(rawPastedText, 60)
                        : rawPastedText;
                    link.textContent = displayText;

                    if (typeof LinkManager !== 'undefined' && typeof LinkManager.insertNodeAtSelection === 'function') {
                        LinkManager.insertNodeAtSelection(link);
                    } else {
                        currentRange.deleteContents();
                        currentRange.insertNode(link);
                        const newRange = document.createRange();
                        newRange.setStartAfter(link);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);
                    }

                    // Se è un URL di YouTube, recupera in background il titolo del video per sostituire l'indirizzo grezzo
                    const ytMatch = rawPastedText.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i);
                    if (ytMatch && ytMatch[1]) {
                        const ytId = ytMatch[1];
                        const applyYtTitle = (ytTitle) => {
                            if (!ytTitle || !document.body.contains(link)) return;
                            link.textContent = ytTitle;
                            if (AppState.currentNoteId) {
                                const curNote = Store.getNote(AppState.currentNoteId);
                                if (curNote && typeof Editor.getCleanHTML === 'function') {
                                    curNote.content = Editor.getCleanHTML();
                                    curNote._isDirty = true;
                                    curNote.updatedAt = new Date().toISOString();
                                }
                            }
                            if (typeof Store !== 'undefined') Store.triggerAutoSave();
                        };

                        if (typeof WidgetManager !== 'undefined' && WidgetManager._ytMetaCache && WidgetManager._ytMetaCache[ytId] && WidgetManager._ytMetaCache[ytId].title) {
                            applyYtTitle(WidgetManager._ytMetaCache[ytId].title);
                        } else if (typeof fetch === 'function') {
                            const watchUrl = `https://www.youtube.com/watch?v=${ytId}`;
                            fetch(`https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl)}&format=json`)
                                .then(res => res.ok ? res.json() : null)
                                .then(data => {
                                    if (data && data.title) {
                                        if (typeof WidgetManager !== 'undefined' && WidgetManager._ytMetaCache) {
                                            WidgetManager._ytMetaCache[ytId] = { title: data.title, author_name: data.author_name || '' };
                                        }
                                        applyYtTitle(data.title);
                                    }
                                })
                                .catch(() => {});
                        }
                    }

                    Store.triggerAutoSave();
                    return;
                }

                if (isInsideProtectedWidget) {
                    if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
                        preAsyncAnchorMarker.remove();
                        preAsyncAnchorMarker = null;
                    }

                    const isEditable = WidgetManager.isInsideEditableWidgetArea(targetNode) || !!targetNode.closest('.simple-table-wrapper td, .simple-table-wrapper th');
                    
                    if (!isEditable) {
                        alert(I18n.t('editor_alerts.paste_invalid_area'));
                        return;
                    }

                    // Incolla su titolo del widget (es. blocco di codice, database, diario):
                    // inserisce testo piano monoriga mantenendo il cursore esattamente nel titolo
                    if (titleNode) {
                        const cleanTitleText = pastedText.replace(/[\r\n]+/g, ' ');
                        const range = sel.getRangeAt(0);
                        range.deleteContents();
                        const textNode = document.createTextNode(cleanTitleText);
                        range.insertNode(textNode);

                        const newRange = document.createRange();
                        newRange.setStart(textNode, textNode.nodeValue.length);
                        newRange.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(newRange);

                        Store.triggerAutoSave();
                        return;
                    }

                    const simpleCell = targetNode.closest('.simple-table-wrapper td, .simple-table-wrapper th');
                    if (simpleCell && pastedHTML && hasImagesInHTML && !pastedText.trim()) {
                        const cellHTML = await Editor._sanitizePastedHTML(pastedHTML, pastedText, items, pastedRTF);
                        const tmp = document.createElement('div');
                        tmp.innerHTML = cellHTML;
                        const imgs = tmp.querySelectorAll('img');
                        if (imgs.length === 1 && !tmp.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '') && !tmp.querySelector('a')) {
                            const imgEl = imgs[0];
                            const effH = await Editor._getEffectiveImageHeight(imgEl);
                            const freshSel = window.getSelection();
                            if (freshSel && freshSel.rangeCount > 0) {
                                const r = freshSel.getRangeAt(0);
                                r.deleteContents();
                                const nextR = Editor._insertPastedImageNode(imgEl, r, effH, editorRootEl);
                                if (nextR) {
                                    freshSel.removeAllRanges();
                                    freshSel.addRange(nextR);
                                }
                                Store.triggerAutoSave();
                                return;
                            }
                        }
                    }

                    if (snippetText || simpleCell) {
                        const inlineHtml = Editor._formatTextToInlineHTML(pastedText);
                        Editor._insertInlineHTMLAndCollapse(inlineHtml, sel.getRangeAt(0), sel);
                        Store.triggerAutoSave();
                        return;
                    }

                    let cleanText = pastedText.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
                    
                    if (codeWrapper && codePreNode) {
                        const preNode = codePreNode;
                        if (preNode.innerHTML === '<br>') preNode.innerHTML = '';
                        
                        const selection = window.getSelection();
                        let targetCaretPos = 0;
                        
                        if (selection.rangeCount > 0 && typeof Editor._getCodeOffset === 'function') {
                            const startPos = Editor._getCodeOffset(preNode, selection.anchorNode, selection.anchorOffset);
                            const focusPos = Editor._getCodeOffset(preNode, selection.focusNode, selection.focusOffset);
                            const minPos = Math.min(startPos, focusPos);
                            
                            targetCaretPos = minPos + cleanText.length;
                            const range = selection.getRangeAt(0);
                            range.deleteContents(); 
                            const textNode = document.createTextNode(cleanText);
                            range.insertNode(textNode);
                        } else {
                            preNode.appendChild(document.createTextNode(cleanText));
                            targetCaretPos = preNode.innerText.length;
                        }
                        
                        if (typeof CodeManager !== 'undefined') CodeManager.highlightBlock(preNode, true);
                        if (typeof Editor._setCodeOffset === 'function') Editor._setCodeOffset(preNode, targetCaretPos, targetCaretPos);
                    } else {
                        document.execCommand('insertText', false, cleanText);
                    }
                    Store.triggerAutoSave();
                    return;
                }

                const freshSel = window.getSelection();
                let currentTargetNode = (freshSel && freshSel.rangeCount > 0) ? freshSel.anchorNode : null;
                if (currentTargetNode && currentTargetNode.nodeType === 3) currentTargetNode = currentTargetNode.parentNode;

                let finalHTML = '';

                // Ripristina il range dentro il nodo di testo adiacente quando presente (previene collasso spazi)
                const restoreAndRemoveMarker = () => {
                    if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
                        const r = document.createRange();
                        const prev = preAsyncAnchorMarker.previousSibling;
                        if (prev && prev.nodeType === Node.TEXT_NODE) {
                            r.setStart(prev, prev.nodeValue.length);
                        } else {
                            r.setStartBefore(preAsyncAnchorMarker);
                        }
                        r.collapse(true);
                        freshSel.removeAllRanges();
                        freshSel.addRange(r);
                        preAsyncAnchorMarker.remove();
                        preAsyncAnchorMarker = null;
                    }
                };

                // GESTIONE INCOLLA TESTO PIATTO
                if (!pastedHTML) {
                    const isCellOrList = !!(currentTargetNode && currentTargetNode.closest('td, th, li'));
                    const isInsidePre = !!(currentTargetNode && currentTargetNode.closest('pre'));

                    if (!isInsidePre && (isCellOrList || !pastedText.includes('\n'))) {
                        restoreAndRemoveMarker();
                        if (freshSel && freshSel.rangeCount > 0) {
                            const inlineHtml = Editor._formatTextToInlineHTML(pastedText);
                            Editor._insertInlineHTMLAndCollapse(inlineHtml, freshSel.getRangeAt(0), freshSel);
                        }
                        if (columnArea && typeof ColumnManager !== 'undefined') {
                            const colShell = columnArea.closest('.widget-type-columns');
                            if (colShell) ColumnManager.syncStateFromDOM(colShell.id);
                        }
                        if (typeof UI !== 'undefined' && typeof UI.handleEditorInput === 'function') {
                            UI.handleEditorInput();
                        } else {
                            Store.triggerAutoSave();
                        }
                        return;
                    } else if (!isInsidePre && !isCellOrList) {
                        // Mantiene preAsyncAnchorMarker intatto per lo split e merge preciso nel Caso B
                        finalHTML = Editor._formatPlainTextForHTML(pastedText);
                    } else {
                        restoreAndRemoveMarker();
                        document.execCommand('insertText', false, pastedText);
                        Store.triggerAutoSave();
                        return;
                    }
                } else {
                    finalHTML = await Editor._sanitizePastedHTML(pastedHTML, pastedText, items, pastedRTF);

                    // Singola immagine pura da HTML (es. Ctrl+C su immagine VanillaDesk o "Copia immagine"):
                    // applica la stessa regola dimensionale (<= 150px inline, > 150px in <p> o <br>)
                    const checkDiv = document.createElement('div');
                    checkDiv.innerHTML = finalHTML;
                    const imgs = checkDiv.querySelectorAll('img');
                    const hasOnlySingleImg = imgs.length === 1 &&
                        checkDiv.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '') === '' &&
                        !checkDiv.querySelector('a, table, ul, ol, audio, video, iframe, .adv-widget-shell, .adv-inline-shell');

                    if (hasOnlySingleImg && preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
                        const singleImgEl = imgs[0];
                        const effHeight = await Editor._getEffectiveImageHeight(singleImgEl);
                        const colShell = preAsyncAnchorMarker.parentNode.closest ? preAsyncAnchorMarker.parentNode.closest('.widget-type-columns') : null;

                        restoreAndRemoveMarker();
                        if (freshSel && freshSel.rangeCount > 0) {
                            const updatedRange = Editor._insertPastedImageNode(singleImgEl, freshSel.getRangeAt(0), effHeight, editorRootEl);
                            if (updatedRange) {
                                freshSel.removeAllRanges();
                                freshSel.addRange(updatedRange);
                                Editor.savedRange = updatedRange.cloneRange();
                            }
                        }

                        if (editorRootEl && typeof Editor._ensureLastLineBreak === 'function') {
                            Editor._ensureLastLineBreak(editorRootEl);
                        }
                        if (colShell && document.body.contains(colShell) && typeof ColumnManager !== 'undefined') {
                            ColumnManager.syncStateFromDOM(colShell.id);
                        }
                        Editor.syncCurrentNoteFromDOM({ useCleanHTML: true, forceDirty: true });
                        if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                        if (typeof Store !== 'undefined') Store.triggerAutoSave();
                        return;
                    }
                }

                Editor._insertCleanedHTML(finalHTML, sel, editorRootEl, preAsyncAnchorMarker);
                preAsyncAnchorMarker = null;

            } catch (err) {
                console.error('[Editor.handlePaste] Errore durante processPaste:', err);
            } finally {
                if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
                    preAsyncAnchorMarker.remove();
                }
            }
        };

        if (isHeavyLoad) {
            if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(I18n.t('editor_alerts.paste_heavy_load'), "warning");
            setTimeout(processPaste, 50); 
        } else {
            processPaste();
        }
    }
});

// INTERCETTORE DIRETTO INCOLLA PER NOTE INLINE E SEGNALIBRI
document.addEventListener('paste', (e) => {
    let target = e.target;
    if (target && target.nodeType === 3) target = target.parentNode;
    if (!target || !target.closest) return;

    const miniEditor = target.closest('#inlineNoteInput, #bookmarkCommentInput');
    if (!miniEditor) return;

    e.preventDefault();
    e.stopPropagation();

    const clipboardData = (e.clipboardData || window.clipboardData);
    if (!clipboardData) return;

    const pastedHTML = clipboardData.getData('text/html');
    const pastedText = clipboardData.getData('text/plain') || '';

    let cleanHTML = '';
    if (pastedHTML) {
        cleanHTML = typeof Editor.sanitizeMiniText === 'function'
            ? Editor.sanitizeMiniText(pastedHTML)
            : pastedHTML;
    } else {
        cleanHTML = Editor._formatTextToInlineHTML(pastedText);
    }

    // execCommand('insertHTML') preserva nativamente lo stack Undo/Redo del contenteditable
    if (cleanHTML) {
        let inserted = false;
        try {
            inserted = document.execCommand('insertHTML', false, cleanHTML);
        } catch (_) {}
        if (!inserted) {
            const sel = window.getSelection();
            if (sel && sel.rangeCount > 0) {
                Editor._insertInlineHTMLAndCollapse(cleanHTML, sel.getRangeAt(0), sel);
            }
        }
    } else {
        document.execCommand('delete', false, null);
    }
}, true);