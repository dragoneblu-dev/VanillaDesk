/**
 * editor-copy.js
 * Modulo isolato per la gestione degli eventi di Copia (Copy) e Taglio (Cut).
 * Sottomodulo di Editor.
 * - Algoritmo lineare a blocchi leaf per estrazione plainText con corrispondenza 1:1 delle righe vuote e incapsulamento inline nei contenitori misti (liste annidate / testi diretti).
 * - Ricostruzione deterministica degli stili antenati (b, i, u, s, code, link e classi VanillaDesk) per selezioni parziali.
 * - Serializzazione tabulare TSV pulita per fogli di calcolo (inclusi frammenti con <tbody>/<tr> orfani).
 * - Riconoscimento blocchi di codice per esportazione pulita senza tag parassiti e ripristino esatto del cursore su taglio.
 * - Pulizia elementi di servizio, maniglie UI nel frammento clonato ed esclusione dei nodi nascosti (.inline-note-data, .bookmark-comment-data, icone/bottoni) dalla generazione di plainText.
 * - Blocco coerente del taglio (cut) anche da menu contestuale sui widget complessi protetti per prevenire perdite di dati in AppState.databases.
 * - Supporto a Copia/Taglio diretto su immagine singola (via ImageManager.activeImage o selezione di sola immagine) con scrittura dual-MIME (image/png + text/html con Data URI e data-image-ref) nella clipboard di sistema e fallback sincrono su file://.
 * - Conversione sincrona degli <img src="blob:..."> in Data URI PNG per selezioni miste testo + immagine, garantendo la portabilità verso app esterne e preservando data-image-ref in VanillaDesk.
 * - Protezione snippet riservati (.snippet-masked): impedisce la copia del contenuto segreto tramite Ctrl+C / Ctrl+X sia su selezione interamente interna che su selezioni miste estese.
 * - Numerazione locale per ciascun elenco ordinato (<ol>), preservazione di start nelle selezioni interne a <ol>, indentazione gerarchica (basata sugli antenati UL/OL), gestione <li> con <p> iniziale e supporto <pre> esterno in plainText.
 */

Object.assign(Editor, {

    _imageElementToDataUrl: (liveImg, mimeType = 'image/png', quality = 0.92) => {
        if (!liveImg || !liveImg.complete || !liveImg.naturalWidth || !liveImg.naturalHeight) return null;
        if (liveImg.getAttribute('data-broken') === 'true') return null;
        try {
            const canvas = document.createElement('canvas');
            canvas.width = liveImg.naturalWidth;
            canvas.height = liveImg.naturalHeight;
            const ctx = canvas.getContext('2d');
            if (!ctx) return null;
            ctx.drawImage(liveImg, 0, 0);
            return canvas.toDataURL(mimeType, quality);
        } catch (_) {
            return null;
        }
    },

    _dataUrlToBlob: (dataUrl) => {
        if (!dataUrl || !dataUrl.includes(',')) return null;
        try {
            const [header, base64] = dataUrl.split(',');
            const mimeMatch = header.match(/data:([^;]+);base64/i);
            const mime = mimeMatch ? mimeMatch[1] : 'image/png';
            const binary = atob(base64);
            const bytes = new Uint8Array(binary.length);
            for (let i = 0; i < binary.length; i++) {
                bytes[i] = binary.charCodeAt(i);
            }
            return new Blob([bytes], { type: mime });
        } catch (_) {
            return null;
        }
    },

    _writeImageToSystemClipboard: (pngDataUrl, htmlStr) => {
        if (!pngDataUrl || !window.isSecureContext || !navigator.clipboard || typeof navigator.clipboard.write !== 'function' || typeof ClipboardItem === 'undefined') {
            return;
        }
        const pngBlob = Editor._dataUrlToBlob(pngDataUrl);
        if (!pngBlob) return;

        (async () => {
            try {
                const payload = { 'image/png': pngBlob };
                if (htmlStr) {
                    payload['text/html'] = new Blob([htmlStr], { type: 'text/html' });
                }
                await navigator.clipboard.write([new ClipboardItem(payload)]);
            } catch (_) {
                try {
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
                } catch (__) {}
            }
        })();
    },

    initCopyInterceptor: () => {
        const handleCopyCut = (e) => {
            const editorEl = document.getElementById('noteContent');
            if (!editorEl) return;

            const sel = window.getSelection();

            // Copia/Taglio diretto di una singola immagine selezionata tramite ImageManager (preserva data-image-ref ed esporta PNG + Data URI)
            if (typeof ImageManager !== 'undefined' &&
                ImageManager.activeImage &&
                editorEl.contains(ImageManager.activeImage) &&
                (!sel || !sel.rangeCount || sel.isCollapsed)) {
                e.preventDefault();
                const liveImg = ImageManager.activeImage;
                const imgClone = liveImg.cloneNode(true);
                imgClone.classList.remove('broken-image');

                const pngDataUrl = Editor._imageElementToDataUrl(liveImg, 'image/png');
                if (pngDataUrl) {
                    imgClone.setAttribute('src', pngDataUrl);
                }

                const htmlStr = imgClone.outerHTML;
                e.clipboardData.setData('text/html', htmlStr);
                e.clipboardData.setData('text/plain', '');

                Editor._writeImageToSystemClipboard(pngDataUrl, htmlStr);

                if (e.type === 'cut' && (typeof AppState === 'undefined' || AppState.isEditMode)) {
                    ImageManager.deleteActiveImage();
                }
                return;
            }

            if (!sel || !sel.rangeCount || !editorEl.contains(sel.anchorNode)) return;
            if (sel.isCollapsed) return;

            const range = sel.getRangeAt(0);
            const anchorNode = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
            const commonNode = range.commonAncestorContainer.nodeType === 3 ? range.commonAncestorContainer.parentNode : range.commonAncestorContainer;
            const codeBlock = anchorNode.closest('.code-content');

            // Protezione coerente del taglio (anche da menu contestuale) su widget complessi non-simple-table
            if (e.type === 'cut' && !codeBlock && (typeof AppState === 'undefined' || AppState.isEditMode) && typeof WidgetManager !== 'undefined') {
                const container = range.commonAncestorContainer;
                const elementNode = container.nodeType === 3 ? container.parentNode : container;
                const isComplexWidget = (n) => n && !n.classList.contains('simple-table-wrapper') && n.getAttribute('data-widget-type') !== 'simple-table';
                const selectedProtectedNodes = elementNode.querySelectorAll ? elementNode.querySelectorAll(WidgetManager.blockSelector) : [];
                const intersectsProtected = Array.from(selectedProtectedNodes).some(node => isComplexWidget(node) && sel.containsNode(node, true));
                const isInsideProtected = WidgetManager.isProtectedBlock(elementNode) && !elementNode.closest('.simple-table-wrapper');

                if (intersectsProtected || (isInsideProtected && !WidgetManager.isInsideEditableWidgetArea(elementNode))) {
                    e.preventDefault();
                    alert(I18n.t('editor_alerts.cut_blocked_widgets'));
                    return;
                }
            }

            e.preventDefault();

            // Protezione snippet riservati: se la selezione è interamente dentro uno snippet mascherato, non copiare il contenuto
            if (commonNode.closest && commonNode.closest('.snippet-masked')) {
                e.clipboardData.setData('text/html', '');
                e.clipboardData.setData('text/plain', '');
                if (e.type === 'cut' && (typeof AppState === 'undefined' || AppState.isEditMode)) {
                    Editor.saveSnapshot();
                    document.execCommand('delete', false, null);
                    Store.triggerAutoSave();
                }
                return;
            }

            // Se sto copiando o tagliando dentro un blocco codice, 
            // formatto come testo puro ignorando gli spazi di formattazione HTML.
            if (codeBlock) {
                const tempDiv = document.createElement('div');
                tempDiv.appendChild(range.cloneContents());
                
                // Sostituiamo i <br> con gli a capo reali
                let plainText = tempDiv.innerHTML.replace(/<br\s*\/?>/gi, '\n');
                
                // Rimuoviamo gli Zero-Width Spaces e gli spazi unificatori usati dal DOM
                plainText = plainText.replace(/<[^>]+>/g, '')
                                     .replace(/&nbsp;/g, ' ')
                                     .replace(/\u00A0/g, ' ')
                                     .replace(/\u200B/g, '')
                                     .replace(/&lt;/g, '<')
                                     .replace(/&gt;/g, '>')
                                     .replace(/&amp;/g, '&');
                
                e.clipboardData.setData('text/plain', plainText);
                
                // Rimuoviamo fisicamente se stiamo "Tagliando" (Cut) in area editabile, preservando il cursore e la RAM
                if (e.type === 'cut' && (typeof AppState === 'undefined' || AppState.isEditMode) && codeBlock.isContentEditable) {
                    Editor.isTyping = false;
                    clearTimeout(Editor.typingTimer);
                    Editor.saveSnapshot();
                    const sPos = Editor._getCodeOffset ? Editor._getCodeOffset(codeBlock, range.startContainer, range.startOffset) : 0;
                    const ePos = Editor._getCodeOffset ? Editor._getCodeOffset(codeBlock, range.endContainer, range.endOffset) : 0;
                    const startPos = Math.min(sPos, ePos);
                    const endPos = Math.max(sPos, ePos);

                    let rawText = Editor._getRawText ? Editor._getRawText(codeBlock) : (codeBlock.innerText || '');
                    if (rawText.endsWith('\n')) rawText = rawText.slice(0, -1);
                    const newText = rawText.substring(0, startPos) + rawText.substring(endPos);

                    if (typeof CodeManager !== 'undefined') {
                        clearTimeout(CodeManager._typingTimer);
                        CodeManager.highlightBlock(codeBlock, true, newText);
                        if (typeof CodeManager.forceSyncAll === 'function') {
                            CodeManager.forceSyncAll();
                        }
                    } else {
                        codeBlock.textContent = newText;
                    }

                    if (Editor._setCodeOffset) {
                        Editor._setCodeOffset(codeBlock, Math.min(startPos, newText.length), Math.min(startPos, newText.length));
                    }
                    Store.triggerAutoSave();
                }
                return;
            }

            // Sincronizza eventuali blocchi di codice in RAM prima di clonare la selezione
            if (typeof CodeManager !== 'undefined' && typeof CodeManager.forceSyncAll === 'function') {
                CodeManager.forceSyncAll();
            }

            // GESTIONE COPIA STANDARD (Per testo normale, link, immagini e tabelle)
            const clone = range.cloneContents();

            // =========================================================================
            // RICOSTRUZIONE DETERMINISTICA DEGLI STILI ANTENATI PER IL FRAMMENTO COPIATO
            // =========================================================================
            let formattedFragment = clone;

            const commonAncestor = range.commonAncestorContainer.nodeType === 3 
                ? range.commonAncestorContainer.parentNode 
                : range.commonAncestorContainer;

            // Risaliamo da commonAncestor fino al blocco contenitore (p, div, li, td, th, h1..h6, ecc.)
            let currAncestor = commonAncestor;
            const blockBoundaryTags = ['P', 'DIV', 'LI', 'TD', 'TH', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'PRE', 'BODY'];
            
            while (currAncestor && currAncestor.id !== 'noteContent' && !blockBoundaryTags.includes(currAncestor.tagName)) {
                const tag = currAncestor.tagName.toUpperCase();

                if (tag === 'B' || tag === 'STRONG') {
                    const b = document.createElement('b');
                    b.appendChild(formattedFragment);
                    formattedFragment = b;
                } else if (tag === 'I' || tag === 'EM') {
                    const i = document.createElement('i');
                    i.appendChild(formattedFragment);
                    formattedFragment = i;
                } else if (tag === 'U') {
                    const u = document.createElement('u');
                    u.appendChild(formattedFragment);
                    formattedFragment = u;
                } else if (tag === 'S' || tag === 'STRIKE' || tag === 'DEL') {
                    const s = document.createElement('s');
                    s.appendChild(formattedFragment);
                    formattedFragment = s;
                } else if (tag === 'CODE' && !currAncestor.closest('pre')) {
                    const code = document.createElement('code');
                    code.appendChild(formattedFragment);
                    formattedFragment = code;
                } else if (tag === 'A') {
                    const a = currAncestor.cloneNode(false);
                    a.appendChild(formattedFragment);
                    formattedFragment = a;
                } else if (tag === 'SPAN') {
                    // Estrae classi di colore, evidenziatore e font native VanillaDesk
                    const validClasses = Array.from(currAncestor.classList).filter(cls => 
                        /^hl-c\d+$/.test(cls) || 
                        /^hl-u-c\d+$/.test(cls) || 
                        /^tx-c\d+$/.test(cls) || 
                        /^ff-/.test(cls) || 
                        /^fs-/.test(cls) ||
                        cls === 'tag-hash'
                    );

                    if (validClasses.length > 0) {
                        const span = document.createElement('span');
                        span.className = validClasses.join(' ');
                        span.appendChild(formattedFragment);
                        formattedFragment = span;
                    }
                }
                currAncestor = currAncestor.parentNode;
            }

            // GESTIONE LI ORFANI IN COPIA: se il frammento contiene LI non avvolti da UL/OL, li avvolge
            const originalList = commonAncestor ? commonAncestor.closest('ul, ol') : null;
            if (originalList) {
                const tempCheck = document.createElement('div');
                tempCheck.appendChild(formattedFragment.cloneNode(true));
                const directLis = Array.from(tempCheck.children).filter(el => el.tagName === 'LI');
                if (directLis.length > 0) {
                    const wrapList = document.createElement(originalList.tagName);
                    if (originalList.className) wrapList.className = originalList.className;
                    if (originalList.tagName === 'OL') {
                        let topOrigLi = range.startContainer.nodeType === 3
                            ? range.startContainer.parentNode.closest('li')
                            : (range.startContainer.closest ? range.startContainer.closest('li') : null);
                        if (!topOrigLi && range.startContainer === originalList) {
                            for (let i = range.startOffset; i < originalList.childNodes.length; i++) {
                                if (originalList.childNodes[i].tagName === 'LI') {
                                    topOrigLi = originalList.childNodes[i];
                                    break;
                                }
                            }
                        }
                        while (topOrigLi && topOrigLi.parentElement !== originalList) {
                            topOrigLi = topOrigLi.parentElement ? topOrigLi.parentElement.closest('li') : null;
                        }
                        if (topOrigLi) {
                            const origLis = Array.from(originalList.children).filter(el => el.tagName === 'LI');
                            const firstIdx = origLis.indexOf(topOrigLi);
                            if (firstIdx !== -1) {
                                const origStart = parseInt(originalList.getAttribute('start'), 10) || 1;
                                const effectiveStart = origStart + firstIdx;
                                if (effectiveStart > 1) {
                                    wrapList.setAttribute('start', effectiveStart);
                                }
                            }
                        }
                    }
                    while (tempCheck.firstChild) wrapList.appendChild(tempCheck.firstChild);
                    formattedFragment = wrapList;
                }
            }

            const tempDiv = document.createElement('div');
            tempDiv.appendChild(formattedFragment);

            // Svuota il contenuto di eventuali snippet riservati inclusi nella selezione
            tempDiv.querySelectorAll('.snippet-masked .snippet-text').forEach(el => {
                el.textContent = '';
            });

            // 1. Rimuove elementi di servizio e maniglie UI copiate accidentalmente
            tempDiv.querySelectorAll('.adv-col-resizer, .std-col-resizer, .widget-drag-handle, .widget-options-btn, .adv-tools, .adv-add-btn, .adv-table-footer-controls').forEach(el => el.remove());

            // 2. Rimuove classi temporanee di selezione dalle celle
            tempDiv.querySelectorAll('.adv-cell-selected').forEach(c => c.classList.remove('adv-cell-selected'));

            // 2.5 Converte eventuali <img src="blob:..."> nel frammento in Data URI PNG per portabilità verso app esterne
            const clonedImgs = Array.from(tempDiv.querySelectorAll('img'));
            let singleSelectedImgDataUrl = null;
            if (clonedImgs.length > 0) {
                const liveImgs = Array.from(editorEl.querySelectorAll('img'));
                const MAX_INLINE_IMGS = 10;
                let convertedCount = 0;

                clonedImgs.forEach(cImg => {
                    cImg.classList.remove('broken-image');
                    const cSrc = cImg.getAttribute('src') || '';
                    if (!cSrc.startsWith('blob:')) return;
                    if (convertedCount >= MAX_INLINE_IMGS) return;

                    const ref = cImg.getAttribute('data-image-ref');
                    const liveMatch = ref
                        ? liveImgs.find(li => li.getAttribute('data-image-ref') === ref && li.complete && li.naturalWidth > 0)
                        : liveImgs.find(li => li.getAttribute('src') === cSrc && li.complete && li.naturalWidth > 0);

                    if (liveMatch) {
                        const dataUri = Editor._imageElementToDataUrl(liveMatch, 'image/png');
                        if (dataUri) {
                            cImg.setAttribute('src', dataUri);
                            if (clonedImgs.length === 1) singleSelectedImgDataUrl = dataUri;
                            convertedCount++;
                        }
                    }
                });
            }

            // 3. Normalizza input e checkbox nei cloni per renderne i dati visibili e copiabili (esclude i checkbox delle checklist)
            tempDiv.querySelectorAll('input:not(.adv-checklist-cb)').forEach(input => {
                let val = '';
                if (input.type === 'checkbox') {
                    val = input.checked ? 'Sì' : 'No';
                } else {
                    val = input.getAttribute('data-raw-value') || input.value || input.getAttribute('value') || '';
                }
                const span = document.createElement('span');
                span.textContent = val;
                input.parentNode.replaceChild(span, input);
            });

            // Preserva l'a capo finale quando la selezione (es. Shift+Freccia Giù) termina a inizio della riga successiva
            const lastBlock = tempDiv.lastElementChild;
            if (lastBlock && ['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE'].includes(lastBlock.tagName)) {
                const txt = lastBlock.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '');
                const hasContent = txt !== '' || !!lastBlock.querySelector('img, audio, input, svg, br');
                if (!hasContent) {
                    lastBlock.innerHTML = '<br>';
                }
            }

            // Conserva l'HTML pulito con link, metadati data-* (incluso data-link-note) e tabelle intatti
            const clipboardHTML = tempDiv.innerHTML;

            // Se la selezione (es. in Read Mode) contiene esclusivamente una singola immagine senza testo né altri widget,
            // scrive anche il formato binario image/png nella clipboard di sistema oltre a text/html
            const isSinglePureImageSelection =
                clonedImgs.length === 1 &&
                singleSelectedImgDataUrl &&
                tempDiv.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '') === '' &&
                !tempDiv.querySelector('table, audio, video, iframe, hr, .adv-widget-shell, .adv-inline-shell');

            // Rimuove dal clone usato per plainText i nodi nascosti/decorativi degli appunti inline, segnalibri e bottoni copia snippet
            tempDiv.querySelectorAll('.inline-note-data, .bookmark-comment-data, .inline-note-marker, .bookmark-icon, .snippet-copy-btn').forEach(el => el.remove());

            // 4. Formattazione tabulare snella per plainText (TSV per Excel/Notepad senza cicli quadrupli)
            const orphanTableChildren = Array.from(tempDiv.children).filter(el => ['TBODY', 'THEAD', 'TFOOT', 'TR'].includes(el.tagName));
            if (orphanTableChildren.length > 0) {
                const wrapTable = document.createElement('table');
                tempDiv.insertBefore(wrapTable, orphanTableChildren[0]);
                orphanTableChildren.forEach(el => wrapTable.appendChild(el));
            }

            tempDiv.querySelectorAll('table').forEach(table => {
                const tsv = Array.from(table.rows).map(row => 
                    Array.from(row.cells).map(cell => (cell.innerText || cell.textContent || '').trim().replace(/[\r\n\t]+/g, ' ')).join('\t')
                ).join('\n');
                table.parentNode.replaceChild(document.createTextNode('\n' + tsv + '\n'), table);
            });

            const getListNestingDepth = (liEl) => {
                let listCount = 0;
                let curr = liEl.parentElement;
                while (curr && curr !== tempDiv) {
                    if (curr.tagName === 'UL' || curr.tagName === 'OL') listCount++;
                    curr = curr.parentElement;
                }
                return Math.max(0, listCount - 1);
            };

            const prependListPrefix = (liEl, prefixText) => {
                let firstSig = liEl.firstChild;
                while (firstSig && firstSig.nodeType === 3 && firstSig.nodeValue.replace(/[\u200B\uFEFF\s]/g, '') === '') {
                    firstSig = firstSig.nextSibling;
                }
                if (firstSig && firstSig.nodeType === 1 && firstSig.tagName === 'P') {
                    firstSig.prepend(document.createTextNode(prefixText));
                } else {
                    liEl.prepend(document.createTextNode(prefixText));
                }
            };

            // Checklist: aggiunge il marcatore testuale [x] o [ ] con indentazione gerarchica
            tempDiv.querySelectorAll('.adv-checklist-item').forEach(li => {
                const cb = li.querySelector('.adv-checklist-cb, input[type="checkbox"]');
                const isChecked = cb && (cb.checked || cb.hasAttribute('checked'));
                const indentStr = '  '.repeat(getListNestingDepth(li));
                const prefix = indentStr + (isChecked ? '[x] ' : '[ ] ');
                if (cb) cb.remove();
                prependListPrefix(li, prefix);
            });

            // Liste puntate standard con indentazione gerarchica
            tempDiv.querySelectorAll('ul:not(.adv-checklist) > li').forEach(li => {
                const indentStr = '  '.repeat(getListNestingDepth(li));
                prependListPrefix(li, `${indentStr}- `);
            });

            // Liste numerate standard (indice locale per singolo <ol> e indentazione gerarchica)
            tempDiv.querySelectorAll('ol').forEach(ol => {
                const start = parseInt(ol.getAttribute('start'), 10) || 1;
                let localIdx = 0;
                Array.from(ol.children).forEach(li => {
                    if (li.tagName === 'LI') {
                        const indentStr = '  '.repeat(getListNestingDepth(li));
                        prependListPrefix(li, `${indentStr}${start + localIdx}. `);
                        localIdx++;
                    }
                });
            });

            // =========================================================================
            // ESTRAZIONE PULITA A BLOCCHI DEL PLAIN TEXT (Zero duplicazione righe vuote)
            // Ciascun blocco di riga foglia corrisponde a un elemento dell'array di righe.
            // =========================================================================
            const blockQuery = 'p, div, h1, h2, h3, h4, h5, h6, li, blockquote, pre';
            const childBlockSelector = 'p, div, h1, h2, h3, h4, h5, h6, li, blockquote, pre, ul, ol';

            // Avvolge in <p> i nodi inline diretti nei contenitori misti (es. <li> con sotto-liste o nodi liberi accanto a blocchi)
            const wrapMixedInline = (container) => {
                if (!container.querySelector(childBlockSelector)) return;
                let inlineBuf = [];
                const flushBuf = (refNode) => {
                    if (inlineBuf.length === 0) return;
                    const hasContent = inlineBuf.some(n =>
                        (n.nodeType === 3 && n.nodeValue.replace(/[\u200B\uFEFF\r\n\t\s]/g, '') !== '') ||
                        (n.nodeType === 1 && (n.tagName === 'BR' || n.textContent.replace(/[\u200B\uFEFF\r\n\t\s]/g, '') !== '' || n.querySelector('img, audio, input, svg')))
                    );
                    if (hasContent) {
                        const p = document.createElement('p');
                        container.insertBefore(p, refNode);
                        inlineBuf.forEach(n => p.appendChild(n));
                    }
                    inlineBuf = [];
                };
                Array.from(container.childNodes).forEach(node => {
                    if (node.nodeType === 1 && node.matches(childBlockSelector)) {
                        flushBuf(node);
                    } else {
                        inlineBuf.push(node);
                    }
                });
                flushBuf(null);
            };

            tempDiv.querySelectorAll('li, blockquote, div').forEach(el => {
                if (el.querySelector(childBlockSelector)) wrapMixedInline(el);
            });
            wrapMixedInline(tempDiv);

            const allBlocks = Array.from(tempDiv.querySelectorAll(blockQuery));
            const leafBlocks = allBlocks.filter(b => !b.querySelector(blockQuery));

            let plainText = '';

            if (leafBlocks.length === 0) {
                plainText = tempDiv.innerHTML
                    .replace(/<br\s*\/?>/gi, '\n')
                    .replace(/<[^>]+>/g, '')
                    .replace(/&nbsp;/g, ' ')
                    .replace(/\u00A0/g, ' ')
                    .replace(/\u200B/g, '')
                    .replace(/&lt;/g, '<')
                    .replace(/&gt;/g, '>')
                    .replace(/&amp;/g, '&');
            } else {
                const lines = [];
                leafBlocks.forEach(b => {
                    const textOnly = b.textContent.replace(/[\u200B\uFEFF]/g, '').trim();
                    let lineHtml = '';
                    if (!textOnly && !b.querySelector('img, audio, input, svg')) {
                        lineHtml = '';
                    } else {
                        lineHtml = b.innerHTML
                            .replace(/<br\s*\/?>/gi, '\n')
                            .replace(/<[^>]+>/g, '');
                    }
                    lineHtml = lineHtml
                        .replace(/&nbsp;/g, ' ')
                        .replace(/\u00A0/g, ' ')
                        .replace(/\u200B/g, '')
                        .replace(/&lt;/g, '<')
                        .replace(/&gt;/g, '>')
                        .replace(/&amp;/g, '&');
                    lines.push(lineHtml);
                });

                if (lines.length === 1 && lines[0] === '') {
                    plainText = '\n';
                } else {
                    plainText = lines.join('\n');
                }
            }

            e.clipboardData.setData('text/html', clipboardHTML);
            e.clipboardData.setData('text/plain', plainText);

            if (isSinglePureImageSelection) {
                Editor._writeImageToSystemClipboard(singleSelectedImgDataUrl, clonedImgs[0].outerHTML);
            }

            // GESTIONE TAGLIO (CUT): Cancellazione controllata con preservazione unione paragrafi
            if (e.type === 'cut' && (typeof AppState === 'undefined' || AppState.isEditMode)) {
                Editor.saveSnapshot();

                if (typeof TableManager !== 'undefined' && TableManager.Selection && TableManager.Selection.selectedCells && TableManager.Selection.selectedCells.length > 1) {
                    TableManager.Selection.clearSelectedCellsContent();
                } else {
                    document.execCommand('delete', false, null);
                    if (typeof Editor !== 'undefined' && typeof Editor.healWidgetWrappers === 'function') {
                        Editor.healWidgetWrappers();
                    }
                }

                Store.triggerAutoSave();
            }
        };

        document.addEventListener('copy', handleCopyCut);
        document.addEventListener('cut', handleCopyCut);
    }
});