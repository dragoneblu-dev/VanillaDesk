/**
 * editor-paste-html.js
 * Sottomodulo di Editor.
 * Sanificazione profonda Rich Text HTML e inserimento DOM con fusione continua dei paragrafi:
 * - Normalizzazione whitespace/newline del sorgente HTML fuori da <pre> e widget protetti (preservando &nbsp;) e annidamento canonico dei sotto-elenchi fratelli (Google Docs / Chrome).
 * - Riuso immediato delle immagini interne di VanillaDesk (via data-image-ref esistente o blob presente in Editor.imageCache)
 *   preservando dimensioni, allineamento, alt e onerror anche dopo cleanDOMTree.
 * - Acquisizione e salvataggio fisico immagini incorporate da HTML/RTF/Web (_sanitizePastedHTML).
 * - Re-idratazione corretta di tutti i widget (Database, Pivot, Diario, Codice, Pulsanti, Colonne, Citazioni, Video, Audio, Tabelle Semplici)
 *   con fallback sul DOM clonato per i blocchi di codice e rigenerazione ID univoci per segnalibri.
 * - Pulizia tag proprietari Office/Google Docs, rimozione decorazioni nascoste (svg[aria-hidden], .visually-hidden), srotolamento link a file immagine su gallery web, conversione semantica stili combinati (inclusi strong, em, del, strike, ins, mark,
 *   text-decoration-line, inversione tag inline attorno a blocchi, checklist esterne) e incapsulamento tabelle.
 * - Motore di inserimento DOM con fusione continua di testa/coda, preservazione di intestazioni/citazioni vuote, supporto a colonne (.col-box / .adv-columns-continuous) con sincronizzazione ColumnManager e ripristino esatto del cursore (_insertCleanedHTML), inclusa la preservazione del focus/cursore dopo il rimontaggio dei widget.
 */

Object.assign(Editor, {

    _isPasteBlockElement: (el) => {
        if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
        const tag = el.tagName.toUpperCase();
        return ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR', 'UL', 'OL'].includes(tag) ||
               el.classList.contains('adv-widget-shell') || el.classList.contains('simple-table-wrapper');
    },

    // Rimuove solo i nodi di testo whitespace adiacenti a elementi a blocco (es. indentazione HTML tra </p> e <p>),
    // preservando tutti gli spazi reali (' ' e &nbsp;) tra nodi inline o ai margini di selezioni puramente inline.
    _removeInterBlockWhitespace: (container) => {
        if (!container) return;
        container.normalize();
        Array.from(container.childNodes).forEach(node => {
            if (node.nodeType === Node.TEXT_NODE && !node.nodeValue.replace(/[\r\n\t\s]/g, '')) {
                const prev = node.previousSibling;
                const next = node.nextSibling;
                if ((prev && Editor._isPasteBlockElement(prev)) || (next && Editor._isPasteBlockElement(next))) {
                    node.remove();
                }
            }
        });
    },

    // Collassa \r, \n, \t e sequenze di spazi ASCII di formattazione del sorgente HTML in singolo spazio ' '
    // (preservando \u00A0 / &nbsp; e tutto ciò che risiede in <pre> o nei widget protetti di VanillaDesk).
    _normalizeHtmlSourceWhitespace: (rootEl) => {
        if (!rootEl) return;

        const isExcluded = (node) => {
            const el = node.nodeType === 3 ? node.parentNode : node;
            return !!(el && el.closest && el.closest('pre, .adv-widget-shell, .adv-inline-shell'));
        };

        // 1. Rimuove newline/indentazioni HTML attaccati ai margini interni dei blocchi
        rootEl.querySelectorAll('p, div, li, h1, h2, h3, h4, h5, h6, blockquote, td, th').forEach(blk => {
            if (isExcluded(blk)) return;
            if (blk.firstChild && blk.firstChild.nodeType === Node.TEXT_NODE) {
                blk.firstChild.nodeValue = blk.firstChild.nodeValue.replace(/^[ \t]*[\r\n][ \t\r\n]*/, '');
                if (blk.firstChild.nodeValue === '') blk.firstChild.remove();
            }
            if (blk.lastChild && blk.lastChild.nodeType === Node.TEXT_NODE) {
                blk.lastChild.nodeValue = blk.lastChild.nodeValue.replace(/[ \t\r\n]*[\r\n][ \t]*$/, '');
                if (blk.lastChild.nodeValue === '') blk.lastChild.remove();
            }
        });

        // 2. Collassa i whitespace ASCII multipli o contenenti \r/\n/\t in un singolo spazio ' '
        const walker = rootEl.ownerDocument.createTreeWalker(rootEl, NodeFilter.SHOW_TEXT, null, false);
        let tNode;
        while ((tNode = walker.nextNode())) {
            if (isExcluded(tNode)) continue;
            if (/[\r\n\t]| {2,}/.test(tNode.nodeValue)) {
                tNode.nodeValue = tNode.nodeValue.replace(/[ \r\n\t]+/g, ' ');
            }
        }
    },

    // Sposta eventuali <ul>/<ol> figli diretti di un altro <ul>/<ol> dentro il <li> precedente (Google Docs / Chrome indent)
    _nestSiblingSublists: (rootEl) => {
        if (!rootEl) return;
        rootEl.querySelectorAll('ul, ol').forEach(list => {
            if (list.closest('.adv-widget-shell')) return;
            Array.from(list.children).forEach(child => {
                if (child.tagName === 'UL' || child.tagName === 'OL') {
                    let prev = child.previousElementSibling;
                    while (prev && prev.tagName !== 'LI') {
                        prev = prev.previousElementSibling;
                    }
                    if (prev) {
                        prev.appendChild(child);
                    }
                }
            });
        });
    },

    _sanitizePastedHTML: async (pastedHTML, pastedText, items, pastedRTF) => {
        const cleanRawHTML = pastedHTML
            .replace(/<!--\[if\s+gte\s+vml\s+1\][\s\S]*?<!\[endif\]-->/gi, '')
            .replace(/<!\[if\s+!vml\]>/gi, '')
            .replace(/<!\[endif\]>/gi, '')
            .replace(/<!--\[if[\s\S]*?<!\[endif\]-->/gi, '');

        const parser = new DOMParser();
        const doc = parser.parseFromString(cleanRawHTML, 'text/html');

        // =========================================================================
        // ELABORAZIONE E SALVATAGGIO FISICO DELLE IMMAGINI (FSAA o IndexedDB)
        // =========================================================================
        const docImages = Array.from(doc.querySelectorAll('img'));

        if (docImages.length > 0) {
            const clipboardImageFiles = items
                .filter(it => it.kind === 'file' && it.type && it.type.startsWith('image/'))
                .map(it => it.getAsFile())
                .filter(Boolean);

            const rtfImages = Editor._extractImagesFromWordRTF(pastedRTF);

            let clipImgIdx = 0;
            let rtfImgIdx = 0;

            for (const imgEl of docImages) {
                let src = imgEl.getAttribute('src') || '';
                const existingRef = imgEl.getAttribute('data-image-ref');

                // Caso 0A: Immagine interna VanillaDesk con data-image-ref già presente nel workspace corrente
                if (existingRef) {
                    let existingUrl = (Editor.imageCache && Editor.imageCache[existingRef]) ? Editor.imageCache[existingRef] : null;
                    if (!existingUrl && typeof Editor.loadAssetOnDemand === 'function') {
                        existingUrl = await Editor.loadAssetOnDemand(existingRef, 'img');
                    }
                    if (existingUrl) {
                        imgEl.setAttribute('data-image-ref', existingRef);
                        imgEl.setAttribute('src', existingUrl);
                        imgEl.classList.remove('broken-image');
                        imgEl.removeAttribute('data-broken');
                        imgEl.setAttribute('onerror', 'Editor.handleImageError(this)');
                        continue;
                    }
                }

                // Caso 0B: Immagine copiata tramite menu contestuale del browser il cui blob: è già in Editor.imageCache
                if (src.startsWith('blob:') && Editor.imageCache) {
                    const cachedEntry = Object.entries(Editor.imageCache).find(([, cachedUrl]) => cachedUrl === src);
                    if (cachedEntry) {
                        imgEl.setAttribute('data-image-ref', cachedEntry[0]);
                        imgEl.setAttribute('src', cachedEntry[1]);
                        imgEl.classList.remove('broken-image');
                        imgEl.removeAttribute('data-broken');
                        imgEl.setAttribute('onerror', 'Editor.handleImageError(this)');
                        continue;
                    }
                }

                let saved = null;

                // Caso A: Immagine Base64 incorporata (Word, OneNote, rich text)
                if (src.startsWith('data:image/')) {
                    saved = await Editor.saveImageSource(src);
                }
                // Caso B: Percorso locale file:/// di Word desktop -> risoluzione via RTF o file clipboard
                else if (src.startsWith('file:///') || src.startsWith('file:\\\\\\') || !src) {
                    if (rtfImgIdx < rtfImages.length) {
                        saved = await Editor.saveImageSource(rtfImages[rtfImgIdx++]);
                    } else if (clipImgIdx < clipboardImageFiles.length) {
                        saved = await Editor.saveImageSource(clipboardImageFiles[clipImgIdx++]);
                    }
                }
                // Caso C: Immagine web remota (Google Docs, Google Immagini o siti web)
                else if (src.startsWith('http://') || src.startsWith('https://')) {
                    saved = await Editor.saveImageSource(src);
                }

                if (saved) {
                    imgEl.setAttribute('data-image-ref', saved.fileName);
                    imgEl.setAttribute('src', saved.blobUrl);
                    imgEl.setAttribute('onerror', 'Editor.handleImageError(this)');
                } else if (src.startsWith('file:///') || src.startsWith('file:\\\\\\')) {
                    imgEl.remove();
                }
            }
        }

        // =========================================================================
        // INVERSIONE SEMANTICA E RISANAMENTO DEI LINK ANOMALI (<a> ATTORNO A BLOCCHI)
        // Garantisce che i link <a> non vengano persi, ma che nessun <p> stia dentro un <a>
        // =========================================================================
        doc.querySelectorAll('a').forEach(aEl => {
            const blocksInside = aEl.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6, table, ul, ol, blockquote');
            if (blocksInside.length > 0) {
                // Se un <a> racchiude dei blocchi, inverte la gerarchia: ciascun blocco interno eredita il link
                const href = aEl.getAttribute('href');
                const targetAttr = aEl.getAttribute('target');
                const parent = aEl.parentNode;

                if (parent) {
                    const frag = doc.createDocumentFragment();
                    while (aEl.firstChild) {
                        const child = aEl.firstChild;
                        if (child.nodeType === Node.ELEMENT_NODE && ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI'].includes(child.tagName)) {
                            // Avvolge il contenuto del blocco dentro un <a> con lo stesso href originario
                            const innerLink = doc.createElement('a');
                            if (href) innerLink.setAttribute('href', href);
                            if (targetAttr) innerLink.setAttribute('target', targetAttr);
                            while (child.firstChild) innerLink.appendChild(child.firstChild);
                            child.appendChild(innerLink);
                            frag.appendChild(child);
                        } else {
                            frag.appendChild(child);
                        }
                    }
                    parent.replaceChild(frag, aEl);
                }
            }
        });

        // FASE 0: RIMOZIONE TAG INTRUSIVI, DECORATIVI E PROPRIETARI OFFICE
        doc.querySelectorAll('script, style, meta, link, iframe, object, embed, noscript, title, xml, template, o\\:p, o-p, w\\:sdt').forEach(el => {
            // Preserva gli iframe video YouTube appartenenti ai widget copiati
            if (el.tagName === 'IFRAME' && el.closest('.widget-type-video')) return;
            el.remove();
        });

        doc.querySelectorAll('svg[aria-hidden="true"], .visually-hidden').forEach(el => {
            if (!el.closest('.adv-widget-shell, .adv-inline-shell')) el.remove();
        });

        Array.from(doc.body.querySelectorAll('*')).forEach(el => {
            const t = el.tagName.toUpperCase();
            if (t.startsWith('O:') || t.startsWith('W:') || t.startsWith('M:') || t === 'O-P') {
                el.remove();
            }
        });

        // Rimuove commenti invisibili
        const iter = doc.createNodeIterator(doc.body, NodeFilter.SHOW_COMMENT, null, false);
        let commentNode;
        const commentsToRemove = [];
        while ((commentNode = iter.nextNode())) commentsToRemove.push(commentNode);
        commentsToRemove.forEach(c => c.remove());

        // Normalizza \r/\n/\t di formattazione HTML in singoli spazi fuori da <pre> e widget VanillaDesk
        Editor._normalizeHtmlSourceWhitespace(doc.body);

        // Normalizzazione b/strong di Google Docs
        doc.querySelectorAll('b, strong').forEach(bEl => {
            const styleStr = (bEl.getAttribute('style') || '').toLowerCase();
            const isNormal = bEl.style.fontWeight === 'normal' || bEl.style.fontWeight === '400' || /font-weight\s*:\s*(normal|[1-4]00)/.test(styleStr);
            const isDocsGuid = (bEl.id && bEl.id.startsWith('docs-internal-guid')) || styleStr.includes('font-weight:normal');
            if (isNormal || isDocsGuid) {
                const parent = bEl.parentNode;
                if (parent) {
                    while (bEl.firstChild) parent.insertBefore(bEl.firstChild, bEl);
                    bEl.remove();
                }
            }
        });

        // Inversione semantica per tag di formattazione che racchiudono elementi a blocco (es. <strong><p>A</p><p>B</p></strong>)
        Array.from(doc.querySelectorAll('b, strong, i, em, u, s, del, strike, ins, mark')).reverse().forEach(fmtEl => {
            if (WidgetManager.isProtectedBlock(fmtEl) || (fmtEl.closest && fmtEl.closest('.adv-widget-shell, .adv-inline-shell'))) return;
            const hasBlocksInside = fmtEl.querySelector('p, div, h1, h2, h3, h4, h5, h6, table, ul, ol, blockquote');
            if (!hasBlocksInside || !fmtEl.parentNode) return;

            const tag = fmtEl.tagName.toUpperCase();
            const mapTag = { STRONG: 'b', B: 'b', EM: 'i', I: 'i', U: 'u', INS: 'u', S: 's', DEL: 's', STRIKE: 's', MARK: 'span' };
            const innerTag = mapTag[tag] || 'b';
            const frag = doc.createDocumentFragment();

            while (fmtEl.firstChild) {
                const child = fmtEl.firstChild;
                if (child.nodeType === Node.ELEMENT_NODE && ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI'].includes(child.tagName.toUpperCase())) {
                    const inner = doc.createElement(innerTag);
                    if (tag === 'MARK') inner.className = 'hl-c5';
                    while (child.firstChild) inner.appendChild(child.firstChild);
                    child.appendChild(inner);
                    frag.appendChild(child);
                } else {
                    frag.appendChild(child);
                }
            }
            fmtEl.parentNode.replaceChild(frag, fmtEl);
        });

        // Conversione preventiva <font> in <span>
        doc.querySelectorAll('font').forEach(fontEl => {
            const span = doc.createElement('span');
            while (fontEl.attributes.length > 0) {
                span.setAttribute(fontEl.attributes[0].name, fontEl.attributes[0].value);
                fontEl.removeAttribute(fontEl.attributes[0].name);
            }
            while (fontEl.firstChild) span.appendChild(fontEl.firstChild);
            fontEl.parentNode.replaceChild(span, fontEl);
        });

        // FASE 0.5: Incapsulamento tag <li> orfani
        const orphanLis = Array.from(doc.body.children).filter(el => el.tagName === 'LI');
        if (orphanLis.length > 0) {
            const wrapUl = doc.createElement('ul');
            doc.body.insertBefore(wrapUl, orphanLis[0]);
            orphanLis.forEach(li => wrapUl.appendChild(li));
        }

        // FASE 0.8: Conversione elenchi Word / paragrafi lista in <ol> e <ul> gerarchici + annidamento sotto-liste fratelli
        Editor._convertWordListsToHTML(doc.body);
        Editor._nestSiblingSublists(doc.body);

        // FASE 0.9: Normalizzazione Checklist esterne (GitHub / Notion / Markdown) in formato VanillaDesk
        doc.querySelectorAll('ul').forEach(ul => {
            if (ul.classList.contains('adv-checklist') || ul.closest('.adv-widget-shell')) return;
            const directLis = Array.from(ul.children).filter(c => c.tagName === 'LI');
            const hasTaskCheckbox = directLis.some(li => {
                const firstEl = li.firstElementChild;
                return firstEl && firstEl.tagName === 'INPUT' && firstEl.type === 'checkbox';
            });
            if (!hasTaskCheckbox) return;

            ul.className = 'adv-checklist';
            directLis.forEach(li => {
                const firstEl = li.firstElementChild;
                if (firstEl && firstEl.tagName === 'INPUT' && firstEl.type === 'checkbox') {
                    li.className = 'adv-checklist-item';
                    const isChecked = firstEl.checked || firstEl.hasAttribute('checked');
                    firstEl.className = 'adv-checklist-cb';
                    firstEl.setAttribute('contenteditable', 'false');
                    if (isChecked) firstEl.setAttribute('checked', 'checked');
                    else firstEl.removeAttribute('checked');

                    const span = doc.createElement('span');
                    span.className = 'checklist-text';
                    span.setAttribute('contenteditable', 'true');
                    while (firstEl.nextSibling) {
                        const nextNode = firstEl.nextSibling;
                        if (nextNode.nodeType === Node.ELEMENT_NODE && nextNode.tagName === 'UL') break;
                        span.appendChild(nextNode);
                    }
                    if (!span.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '') && !span.querySelector('img, audio, svg')) {
                        span.textContent = '\u200B';
                    }
                    li.insertBefore(span, firstEl.nextSibling);
                }
            });
        });

        // Rigenerazione ID univoci per segnalibri copiati/incollati
        doc.querySelectorAll('.adv-bookmark-marker').forEach(bkm => {
            bkm.id = 'bkm_' + Store.generateId();
        });

        // Re-idratazione ID widget incollati con preservazione dei widget basati su markup DOM
        doc.querySelectorAll(WidgetManager.blockSelector).forEach(wrapper => {
            if (wrapper.parentElement && wrapper.parentElement.closest('.block-citation')) return;

            const oldId = wrapper.id;
            let type = wrapper.getAttribute('data-widget-type');
            if (!type) {
                if (wrapper.classList.contains('simple-table-wrapper')) type = 'simple-table';
                else if (wrapper.classList.contains('adv-journal-wrapper')) type = 'journal';
                else if (wrapper.classList.contains('code-wrapper')) type = 'code';
                else if (wrapper.classList.contains('adv-action-button-wrapper')) type = 'buttonbar';
                else if (wrapper.classList.contains('block-citation')) type = 'citation';
                else if (wrapper.classList.contains('widget-type-columns')) type = 'columns';
                else if (wrapper.classList.contains('widget-type-video')) type = 'video';
                else if (wrapper.classList.contains('widget-type-audio')) type = 'audio';
                else type = 'database';
            }

            if (type === 'simple-table') {
                wrapper.id = 'stbl_' + Store.generateId();
                return;
            }

            const prefixMap = {
                journal: 'adv_journal_',
                code: 'adv_code_',
                buttonbar: 'adv_btnbar_',
                columns: 'adv_cols_',
                citation: 'cit_',
                video: 'adv_vid_',
                audio: 'adv_aud_',
                pivot: 'adv_tbl_',
                database: 'adv_tbl_'
            };
            const newId = (prefixMap[type] || 'adv_tbl_') + Store.generateId();
            wrapper.id = newId;

            // Ripristina i nodi di servizio dell'header se rimossi in copia per i widget che conservano il DOM
            if (type === 'video' || type === 'audio' || type === 'citation' || type === 'columns') {
                const hdr = wrapper.querySelector(':scope > .widget-header');
                if (hdr) {
                    if (!hdr.querySelector('.widget-options-btn')) {
                        const optBtn = doc.createElement('span');
                        optBtn.className = 'widget-options-btn adv-drag-handle';
                        optBtn.style.display = 'none';
                        if (typeof Icons !== 'undefined') optBtn.innerHTML = Icons.dotsVertical;
                        hdr.insertBefore(optBtn, hdr.firstChild);
                    }
                    if (!hdr.querySelector('.widget-drag-handle')) {
                        const dragH = doc.createElement('span');
                        dragH.className = 'widget-drag-handle adv-drag-handle';
                        dragH.setAttribute('draggable', 'true');
                        dragH.style.display = 'none';
                        if (typeof Icons !== 'undefined') dragH.innerHTML = Icons.dragHandle;
                        hdr.insertBefore(dragH, hdr.firstChild);
                    }
                    if (!hdr.querySelector('.widget-tools')) {
                        const tools = doc.createElement('div');
                        tools.className = 'widget-tools adv-tools';
                        tools.style.flexShrink = '0';
                        hdr.appendChild(tools);
                    }
                }
                if (type === 'citation' && !wrapper.querySelector('.citation-body')) {
                    const bodyDiv = doc.createElement('div');
                    bodyDiv.className = 'widget-body citation-body adv-scroll-container editor-content';
                    wrapper.appendChild(bodyDiv);
                }
            }

            if (type === 'video' || type === 'audio' || type === 'citation') {
                return;
            }

            if (AppState.databases && AppState.databases[oldId]) {
                let stateClone = JSON.parse(JSON.stringify(AppState.databases[oldId]));
                if (type === 'database' && !stateClone.isPivot && !stateClone.isLinkedView) {
                    stateClone.title = (stateClone.title || "Database") + " (Copia)";
                }
                AppState.databases[newId] = stateClone;
            } else if (type === 'code') {
                // Fallback dal DOM clonato se l'originale non è in RAM (es. copia da altra sessione/istanza)
                const preEl = wrapper.querySelector('pre.code-content');
                const titleEl = wrapper.querySelector('.widget-title');
                const lang = preEl ? (preEl.getAttribute('data-language') || 'none') : 'none';
                let rawCode = '';
                if (preEl) {
                    rawCode = typeof Editor._getRawText === 'function' ? Editor._getRawText(preEl) : (preEl.textContent || '');
                    if (rawCode.endsWith('\n')) rawCode = rawCode.slice(0, -1);
                }
                if (!AppState.databases) AppState.databases = {};
                AppState.databases[newId] = {
                    title: (titleEl && titleEl.textContent.trim()) || I18n.t('code_widget.default_title'),
                    language: lang,
                    content: rawCode
                };
            }
            wrapper.removeAttribute('data-state');
            if (type !== 'columns') {
                wrapper.innerHTML = '';
            }
        });

        // FASE 1: Conversione semantica stili di testo
        const allElements = Array.from(doc.body.querySelectorAll('*')).reverse();

        allElements.forEach(el => {
            if (WidgetManager.isProtectedBlock(el) || (el.closest && el.closest('.adv-widget-shell, .adv-inline-shell'))) {
                return;
            }

            const tag = el.tagName.toUpperCase();
            const rawStyle = (el.getAttribute('style') || '').toLowerCase();

            const hasBoldWeight = (el.style && (el.style.fontWeight === 'bold' || el.style.fontWeight === 'bolder' || parseInt(el.style.fontWeight, 10) >= 600)) ||
                                  /font-weight\s*:\s*(bold|bolder|[6-9]00)/i.test(rawStyle) ||
                                  /mso-bidi-font-weight\s*:\s*bold/i.test(rawStyle);

            const hasItalicStyle = (el.style && (el.style.fontStyle === 'italic' || el.style.fontStyle === 'oblique')) ||
                                   /font-style\s*:\s*(italic|oblique)/i.test(rawStyle);

            const hasUnderlineStyle = (el.style && (
                                          (el.style.textDecoration && el.style.textDecoration.includes('underline')) ||
                                          (el.style.textDecorationLine && el.style.textDecorationLine.includes('underline'))
                                      )) ||
                                      /text-decoration(?:-line)?\s*:\s*[^;]*underline/i.test(rawStyle);

            const hasStrikeStyle = (el.style && (
                                       (el.style.textDecoration && el.style.textDecoration.includes('line-through')) ||
                                       (el.style.textDecorationLine && el.style.textDecorationLine.includes('line-through'))
                                   )) ||
                                   /text-decoration(?:-line)?\s*:\s*[^;]*line-through/i.test(rawStyle);

            const existingClass = el.getAttribute('class') || '';
            const hasVanillaDeskClass = /(?:^|\s)(?:ff-|fs-|hl-c|hl-u-c|tx-c|tag-hash)/.test(existingClass);

            const wrapChildrenWithStyles = (frag, needB, needI, needU, needS) => {
                let node = frag;
                if (needS) {
                    const sTag = doc.createElement('s');
                    sTag.appendChild(node);
                    node = sTag;
                }
                if (needU) {
                    const uTag = doc.createElement('u');
                    uTag.appendChild(node);
                    node = uTag;
                }
                if (needI) {
                    const iTag = doc.createElement('i');
                    iTag.appendChild(node);
                    node = iTag;
                }
                if (needB) {
                    const bTag = doc.createElement('b');
                    bTag.appendChild(node);
                    node = bTag;
                }
                return node;
            };

            if (['STRONG', 'B', 'EM', 'I', 'U', 'INS', 'S', 'DEL', 'STRIKE', 'MARK'].includes(tag)) {
                const needB = tag === 'STRONG' || tag === 'B' || hasBoldWeight;
                const needI = tag === 'EM' || tag === 'I' || hasItalicStyle;
                const needU = tag === 'U' || tag === 'INS' || hasUnderlineStyle;
                const needS = tag === 'S' || tag === 'DEL' || tag === 'STRIKE' || hasStrikeStyle;

                if (tag === 'MARK') {
                    const markSpan = doc.createElement('span');
                    markSpan.className = hasVanillaDeskClass ? existingClass : 'hl-c5';
                    const frag = doc.createDocumentFragment();
                    while (el.firstChild) frag.appendChild(el.firstChild);
                    markSpan.appendChild(wrapChildrenWithStyles(frag, needB, needI, needU, needS));
                    el.parentNode.replaceChild(markSpan, el);
                    return;
                }

                // Se è già B/I/U/S puro senza altri stili combinati, mantienilo inalterato
                if ((tag === 'B' && !needI && !needU && !needS) ||
                    (tag === 'I' && !needB && !needU && !needS) ||
                    (tag === 'U' && !needB && !needI && !needS) ||
                    (tag === 'S' && !needB && !needI && !needU)) {
                    return;
                }

                const frag = doc.createDocumentFragment();
                while (el.firstChild) frag.appendChild(el.firstChild);
                const wrapped = wrapChildrenWithStyles(frag, needB, needI, needU, needS);

                if (hasVanillaDeskClass) {
                    const clsSpan = doc.createElement('span');
                    clsSpan.className = existingClass;
                    clsSpan.appendChild(wrapped);
                    el.parentNode.replaceChild(clsSpan, el);
                } else {
                    el.parentNode.replaceChild(wrapped, el);
                }
                return;
            }

            if (tag === 'A' && (hasBoldWeight || hasItalicStyle || hasStrikeStyle)) {
                const frag = doc.createDocumentFragment();
                while (el.firstChild) frag.appendChild(el.firstChild);
                el.appendChild(wrapChildrenWithStyles(frag, hasBoldWeight, hasItalicStyle, false, hasStrikeStyle));
                return;
            }

            if (tag === 'SPAN' || tag === 'FONT') {
                const needB = hasBoldWeight;
                const needI = hasItalicStyle;
                const needU = hasUnderlineStyle;
                const needS = hasStrikeStyle;

                if (needB || needI || needU || needS) {
                    const frag = doc.createDocumentFragment();
                    while (el.firstChild) frag.appendChild(el.firstChild);
                    const wrapperTag = wrapChildrenWithStyles(frag, needB, needI, needU, needS);

                    if (hasVanillaDeskClass) {
                        el.appendChild(wrapperTag);
                    } else {
                        el.parentNode.replaceChild(wrapperTag, el);
                    }
                }
            }

            const isLeafDiv = tag === 'DIV' && !el.querySelector('p, div, h1, h2, h3, h4, h5, h6, table, ul, ol, blockquote');
            if (tag === 'P' || tag === 'LI' || isLeafDiv) {
                const needB = hasBoldWeight && !Array.from(el.children).some(c => c.tagName === 'B');
                const needI = hasItalicStyle && !Array.from(el.children).some(c => c.tagName === 'I');
                const needU = hasUnderlineStyle && !Array.from(el.children).some(c => c.tagName === 'U');
                const needS = hasStrikeStyle && !Array.from(el.children).some(c => c.tagName === 'S');

                if (needB || needI || needU || needS) {
                    const frag = doc.createDocumentFragment();
                    while (el.firstChild) frag.appendChild(el.firstChild);
                    el.appendChild(wrapChildrenWithStyles(frag, needB, needI, needU, needS));
                }
            }
        });

        // FASE 2: Srotolamento <p> dentro <li>
        doc.querySelectorAll('li > p').forEach(pInsideLi => {
            const li = pInsideLi.parentNode;
            if (li && li.tagName === 'LI' && li.children.length === 1) {
                while (pInsideLi.firstChild) li.insertBefore(pInsideLi.firstChild, pInsideLi);
                pInsideLi.remove();
            }
        });

        // FASE 3: Normalizzazione celle tabelle
        doc.querySelectorAll('td, th').forEach(cell => {
            cell.querySelectorAll('p, div').forEach(b => {
                const parent = b.parentNode;
                while (b.firstChild) parent.insertBefore(b.firstChild, b);
                if (b.nextSibling) parent.insertBefore(doc.createElement('br'), b.nextSibling);
                b.remove();
            });

            ['border', 'cellpadding', 'cellspacing', 'width', 'height', 'align', 'valign', 'bgcolor', 'background'].forEach(attr => {
                cell.removeAttribute(attr);
            });

            const rawStyle = (cell.getAttribute('style') || '').toLowerCase();
            const alignMatch = rawStyle.match(/text-align\s*:\s*(center|right|left)/i);
                
            if (alignMatch) {
                cell.setAttribute('style', `text-align: ${alignMatch[1].toLowerCase()};`);
            } else {
                cell.removeAttribute('style');
            }

            let h = cell.innerHTML.trim();
            h = h.replace(/^(?:&nbsp;|\s|<br\s*\/?>)+/i, '');
            h = h.replace(/(?:&nbsp;|\s|<br\s*\/?>)+$/i, '');
            cell.innerHTML = h.trim();

            const cellCleanText = cell.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim();
            if (!cellCleanText && !cell.querySelector('img, audio, input, svg')) {
                cell.innerHTML = '<br>';
            }
        });

        // FASE 3.2: Incapsulamento tabelle in .simple-table-wrapper
        doc.querySelectorAll('table').forEach(tbl => {
            if (tbl.closest('.adv-widget-shell, .simple-table-wrapper')) return;

            ['border', 'cellpadding', 'cellspacing', 'width', 'height', 'align', 'valign', 'bgcolor', 'background'].forEach(attr => {
                tbl.removeAttribute(attr);
            });
            tbl.removeAttribute('style');

            tbl.querySelectorAll('tr').forEach(tr => {
                ['align', 'valign', 'bgcolor', 'style', 'height'].forEach(attr => tr.removeAttribute(attr));
            });

            const stblId = 'stbl_' + (typeof Store !== 'undefined' ? Store.generateId() : Date.now());
            const wrapper = doc.createElement('div');
            wrapper.className = 'adv-widget-shell simple-table-wrapper';
            wrapper.setAttribute('data-widget-type', 'simple-table');
            wrapper.id = stblId;
            wrapper.contentEditable = 'false';

            tbl.parentNode.insertBefore(wrapper, tbl);
            wrapper.appendChild(tbl);

            tbl.classList.add('table-striped');
            tbl.style.width = '100%';
            tbl.style.tableLayout = 'auto';

            tbl.querySelectorAll('th, td').forEach(c => {
                c.setAttribute('contenteditable', 'true');
            });
        });

        // Preserva dimensioni, allineamento e metadati delle immagini prima della pulizia di cleanDOMTree
        const imgLayoutBackup = new Map();
        const safeImgProps = ['width', 'max-width', 'height', 'float', 'display', 'margin', 'margin-left', 'margin-right', 'margin-top', 'margin-bottom'];
        doc.querySelectorAll('img').forEach(img => {
            const keptStyles = [];
            safeImgProps.forEach(prop => {
                const val = img.style ? img.style.getPropertyValue(prop) : '';
                if (!val) return;
                if (prop === 'display' && val !== 'block' && val !== 'inline-block') return;
                keptStyles.push(`${prop}: ${val}`);
            });
            imgLayoutBackup.set(img, {
                alt: img.getAttribute('alt'),
                style: keptStyles.join('; '),
                hasRef: img.hasAttribute('data-image-ref')
            });
        });

        // FASE 4: SANIFICAZIONE PROFONDA UNIFICATA (Editor.cleanDOMTree normalizza anche i <br> in <p>)
        if (typeof Editor !== 'undefined' && typeof Editor.cleanDOMTree === 'function') {
            Editor.cleanDOMTree(doc.body);
        }

        // Ripristina le proprietà di layout sicure e l'handler onerror sulle immagini sopravvissute
        imgLayoutBackup.forEach((meta, img) => {
            if (!doc.body.contains(img)) return;
            if (meta.alt) img.setAttribute('alt', meta.alt);
            if (meta.style) img.setAttribute('style', meta.style);
            if (meta.hasRef) img.setAttribute('onerror', 'Editor.handleImageError(this)');
        });

        // PULIZIA LINK FANTASMA E SROTOLAMENTO LINK GALLERY SU IMMAGINI:
        // 1) Rimuove tag <a> privi di testo e privi di media
        // 2) Se un <a> esterno racchiude unicamente una <img> e punta a un file immagine (.jpg/.png/.webp/...),
        //    srotola il link lasciando solo l'immagine pulita.
        doc.querySelectorAll('a').forEach(aEl => {
            if (aEl.classList.contains('internal-link') || aEl.classList.contains('file-link')) return;
            const text = (aEl.textContent || '').replace(/[\u200B\uFEFF\u00A0\s\r\n]/g, '');
            const hasMedia = !!aEl.querySelector('img, audio, video, svg, iframe');
            if (!text && !hasMedia) {
                aEl.remove();
                return;
            }
            const href = (aEl.getAttribute('href') || '').trim();
            const isImageOnlyLink = !text && aEl.querySelectorAll('img').length === 1 && !aEl.querySelector('audio, video, svg, iframe');
            if (isImageOnlyLink && /\.(jpe?g|png|webp|gif|bmp|svg)(\?.*|#.*)?$/i.test(href)) {
                const parent = aEl.parentNode;
                if (parent) {
                    while (aEl.firstChild) parent.insertBefore(aEl.firstChild, aEl);
                    aEl.remove();
                }
            }
        });

        // FASE 5: Rimozione nodi di testo whitespace inter-blocco (senza eliminare gli spazi tra elementi inline)
        Editor._removeInterBlockWhitespace(doc.body);

        while (doc.body.firstElementChild && ['P', 'DIV'].includes(doc.body.firstElementChild.tagName) && doc.body.children.length > 1) {
            const first = doc.body.firstElementChild;
            const text = first.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '');
            const hasMedia = first.querySelector('img, audio, input, svg, iframe, .adv-widget-shell');
            if (!text && !hasMedia && first.querySelectorAll('br').length === 0) first.remove();
            else break;
        }
        while (doc.body.lastElementChild && ['P', 'DIV'].includes(doc.body.lastElementChild.tagName) && doc.body.children.length > 1) {
            const last = doc.body.lastElementChild;
            const text = last.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '');
            const hasMedia = last.querySelector('img, audio, input, svg, iframe, .adv-widget-shell');
            if (!text && !hasMedia && last.querySelectorAll('br').length === 0) last.remove();
            else break;
        }

        let finalHTML = doc.body.innerHTML;
        finalHTML = finalHTML.replace(/^[\r\n\t]+|[\r\n\t]+$/g, '');
        finalHTML = finalHTML.replace(/<span[^>]*class="Apple-converted-space"[^>]*>.*?<\/span>/gi, '&nbsp;');

        // Trattamento spazi iniziale e finale deterministico
        const hasBlockTags = /<\/(p|div|h[1-6]|table|ul|ol|li|blockquote|pre)>/i.test(finalHTML);
        if (!hasBlockTags) {
            finalHTML = finalHTML.replace(/^[\s\uFEFF]+|[\s\uFEFF]+$/g, '');
            const leadingSpaces = pastedText.match(/^[ \t]*/)[0];
            const trailingSpaces = pastedText.match(/[ \t]*$/)[0];
            finalHTML = leadingSpaces + finalHTML + trailingSpaces;
        } else {
            finalHTML = finalHTML.replace(/^[\s\uFEFF]+|[\s\uFEFF]+$/g, '');
        }

        return finalHTML;
    },

    _insertCleanedHTML: (finalHTML, sel, editorRootEl, preAsyncAnchorMarker) => {
        const tempDiv = document.createElement('div');
        tempDiv.innerHTML = finalHTML;

        Editor._removeInterBlockWhitespace(tempDiv);

        const isBlockElement = Editor._isPasteBlockElement;

        const hasAnyBlocks = Array.from(tempDiv.children).some(isBlockElement);
        let caretTargetNode = null;
        let caretTargetOffset = 0;
        let caretPositionMode = null; // 'after' | 'start' | 'end'

        const colShellTarget = (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode && preAsyncAnchorMarker.parentNode.closest)
            ? preAsyncAnchorMarker.parentNode.closest('.widget-type-columns')
            : null;

        // Determinazione del blocco contenitore (targetBlock) usando l'ancora o la selezione
        let targetBlock = null;
        if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
            targetBlock = preAsyncAnchorMarker.closest('p, div, li, h1, h2, h3, h4, h5, h6, blockquote');
            if (targetBlock && (targetBlock.id === 'noteContent' || targetBlock.classList.contains('col-box') || targetBlock.classList.contains('adv-columns-continuous'))) {
                targetBlock = null;
            }
        }

        // Se il cursore si trova su testo nudo direttamente figlio di #noteContent o di una colonna,
        // avvolgiamo i nodi inline contigui in un <p> ospite così da applicare la fusione continua anche in quel caso
        const markerScopeParent = preAsyncAnchorMarker ? preAsyncAnchorMarker.parentNode : null;
        const isRootOrColScope = markerScopeParent && (
            markerScopeParent === editorRootEl ||
            (markerScopeParent.classList && (markerScopeParent.classList.contains('col-box') || markerScopeParent.classList.contains('adv-columns-continuous')))
        );
        if (!targetBlock && hasAnyBlocks && isRootOrColScope) {
            const isInlineSibling = (n) => {
                if (!n) return false;
                if (n.nodeType === Node.TEXT_NODE) return true;
                if (n.nodeType === Node.ELEMENT_NODE) {
                    return n.tagName !== 'BR' && !isBlockElement(n);
                }
                return false;
            };

            const leftNodes = [];
            let prev = preAsyncAnchorMarker.previousSibling;
            while (prev && isInlineSibling(prev)) {
                leftNodes.unshift(prev);
                prev = prev.previousSibling;
            }

            const rightNodes = [];
            let next = preAsyncAnchorMarker.nextSibling;
            while (next && isInlineSibling(next)) {
                rightNodes.push(next);
                next = next.nextSibling;
            }

            const wrapperP = document.createElement('p');
            markerScopeParent.insertBefore(wrapperP, preAsyncAnchorMarker);
            leftNodes.forEach(n => wrapperP.appendChild(n));
            wrapperP.appendChild(preAsyncAnchorMarker);
            rightNodes.forEach(n => wrapperP.appendChild(n));
            targetBlock = wrapperP;
        }

        // CASO A: Contenuto puramente inline (es. immagine singola, frase o link)
        if (!hasAnyBlocks || !targetBlock) {
            const frag = document.createDocumentFragment();

            if (!targetBlock && !hasAnyBlocks) {
                let curP = document.createElement('p');
                while (tempDiv.firstChild) {
                    const c = tempDiv.firstChild;
                    if (c.nodeType === Node.ELEMENT_NODE && c.tagName === 'BR') {
                        c.remove();
                        if (curP.childNodes.length === 0) curP.innerHTML = '<br>';
                        frag.appendChild(curP);
                        curP = document.createElement('p');
                    } else {
                        curP.appendChild(c);
                    }
                }
                if (curP.childNodes.length > 0) {
                    frag.appendChild(curP);
                } else if (frag.childNodes.length === 0) {
                    curP.innerHTML = '<br>';
                    frag.appendChild(curP);
                }
            } else {
                while (tempDiv.firstChild) frag.appendChild(tempDiv.firstChild);
            }

            const lastNode = frag.lastChild;

            if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode) {
                preAsyncAnchorMarker.parentNode.insertBefore(frag, preAsyncAnchorMarker);
                preAsyncAnchorMarker.remove();
                preAsyncAnchorMarker = null;
            } else if (sel.rangeCount > 0) {
                const curRange = sel.getRangeAt(0);
                curRange.deleteContents();
                curRange.insertNode(frag);
            } else if (editorRootEl) {
                editorRootEl.appendChild(frag);
            }

            if (lastNode) {
                caretTargetNode = lastNode;
                caretTargetOffset = lastNode.nodeType === Node.TEXT_NODE ? lastNode.nodeValue.length : 1;
            }
        } else {
            // CASO B: Contenuto strutturato con blocchi multipli o singoli incapsulati
            const normalizedBlocks = [];
            let inlineBuffer = [];

            const flushInlineBuffer = () => {
                if (inlineBuffer.length > 0) {
                    // Riconosce nodi con testo reale O elementi multimediali/immagini (anche se racchiusi in tag <a> o <span>)
                    const hasRealContent = inlineBuffer.some(n => 
                        (n.nodeType === Node.TEXT_NODE && n.nodeValue.replace(/[\r\n\t\s\u200B\uFEFF]/g, '') !== '') ||
                        (n.nodeType === Node.ELEMENT_NODE && (
                            n.tagName === 'BR' || 
                            n.tagName === 'IMG' || 
                            n.querySelector('img, audio, video, iframe, input, svg') !== null || 
                            n.textContent.trim() !== ''
                        ))
                    );
                    if (hasRealContent) {
                        const p = document.createElement('p');
                        inlineBuffer.forEach(n => p.appendChild(n));
                        normalizedBlocks.push(p);
                    }
                    inlineBuffer = [];
                }
            };

            Array.from(tempDiv.childNodes).forEach(node => {
                if (isBlockElement(node)) {
                    flushInlineBuffer();
                    normalizedBlocks.push(node);
                } else if (node.nodeType === Node.ELEMENT_NODE && node.tagName === 'BR') {
                    flushInlineBuffer();
                    const p = document.createElement('p');
                    p.innerHTML = '<br>';
                    normalizedBlocks.push(p);
                } else {
                    inlineBuffer.push(node);
                }
            });
            flushInlineBuffer();

            // Verifica se un blocco è un contenitore testuale i cui figli inline possono fondersi col paragrafo ospite
            const isMergeableTextBlock = (el) => {
                if (!el || el.nodeType !== Node.ELEMENT_NODE) return false;
                if (el.classList.contains('adv-widget-shell') || el.classList.contains('simple-table-wrapper') || el.classList.contains('col-box')) return false;
                return ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6'].includes(el.tagName.toUpperCase());
            };

            // Estrae il contenuto inline effettivo di un blocco omettendo eventuali <br> segnaposto di riga vuota
            const extractInlineContent = (blockEl) => {
                const t = blockEl.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim();
                const m = blockEl.querySelector('img, audio, iframe, input, svg, .adv-widget-shell, .adv-inline-shell');
                const contentFrag = document.createDocumentFragment();
                if (!t && !m) return contentFrag;
                while (blockEl.firstChild) {
                    contentFrag.appendChild(blockEl.firstChild);
                }
                return contentFrag;
            };

            // Adatta i blocchi <p>/<div> in <li> se inseriti direttamente dentro una lista <ul>/<ol>
            const adaptBlockForParent = (blockEl) => {
                if (targetBlock.tagName === 'LI' && targetBlock.parentNode && ['UL', 'OL'].includes(targetBlock.parentNode.tagName)) {
                    if (isMergeableTextBlock(blockEl)) {
                        const li = document.createElement('li');
                        while (blockEl.firstChild) li.appendChild(blockEl.firstChild);
                        if (li.childNodes.length === 0) li.innerHTML = '<br>';
                        return li;
                    }
                }
                return blockEl;
            };

            const setCaretAfterInlineNode = (node) => {
                caretTargetNode = node;
                if (node.nodeType === Node.TEXT_NODE) {
                    caretTargetOffset = node.nodeValue.length;
                    caretPositionMode = null;
                } else {
                    caretPositionMode = 'after';
                }
            };

            const checklistTextSpan = (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode)
                ? preAsyncAnchorMarker.parentNode.closest('.checklist-text')
                : null;

            if (checklistTextSpan && normalizedBlocks.length === 1 && isMergeableTextBlock(normalizedBlocks[0])) {
                const inlineFrag = extractInlineContent(normalizedBlocks[0]);
                const lastMoved = inlineFrag.lastChild;
                preAsyncAnchorMarker.parentNode.insertBefore(inlineFrag, preAsyncAnchorMarker);
                preAsyncAnchorMarker.remove();
                preAsyncAnchorMarker = null;

                if (lastMoved) {
                    setCaretAfterInlineNode(lastMoved);
                } else {
                    caretTargetNode = checklistTextSpan;
                    caretPositionMode = 'end';
                }
            } else {
                // Estrae l'eventuale coda di testo/formattazione presente dopo il cursore nel blocco ospite
                let tailFrag = null;
                let hasTailContent = false;
                if (preAsyncAnchorMarker && preAsyncAnchorMarker.parentNode && targetBlock.contains(preAsyncAnchorMarker)) {
                    const tailRange = document.createRange();
                    tailRange.setStartAfter(preAsyncAnchorMarker);
                    tailRange.setEnd(targetBlock, targetBlock.childNodes.length);
                    tailFrag = tailRange.extractContents();
                    preAsyncAnchorMarker.remove();
                    preAsyncAnchorMarker = null;

                    hasTailContent = tailFrag.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim() !== '' ||
                                     !!tailFrag.querySelector('img, audio, iframe, input, svg, .adv-widget-shell, .adv-inline-shell');
                }

                const hasHeadContent = targetBlock.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim() !== '' ||
                                       !!targetBlock.querySelector('img, audio, iframe, input, svg, .adv-widget-shell, .adv-inline-shell');

                if (!hasHeadContent && !hasTailContent) {
                    // Blocco ospite vuoto: preserva il tag H1-H6 o BLOCKQUOTE se il contenuto incollato è compatibile
                    const isHostHeading = /^H[1-6]$/i.test(targetBlock.tagName);
                    const isHostQuote = targetBlock.tagName === 'BLOCKQUOTE';
                    const hasProtectedWidget = normalizedBlocks.some(b => b.classList && (b.classList.contains('adv-widget-shell') || b.classList.contains('simple-table-wrapper')));

                    if (isHostHeading && normalizedBlocks.length > 0 && ['P', 'DIV'].includes(normalizedBlocks[0].tagName) && isMergeableTextBlock(normalizedBlocks[0])) {
                        const firstBlock = normalizedBlocks.shift();
                        targetBlock.innerHTML = '';
                        targetBlock.appendChild(extractInlineContent(firstBlock));
                        if (targetBlock.childNodes.length === 0) targetBlock.innerHTML = '<br>';

                        if (normalizedBlocks.length === 0) {
                            caretTargetNode = targetBlock;
                            caretPositionMode = 'end';
                        } else {
                            const frag = document.createDocumentFragment();
                            let lastInsertedBlock = null;
                            normalizedBlocks.forEach(b => {
                                frag.appendChild(b);
                                lastInsertedBlock = b;
                            });
                            targetBlock.parentNode.insertBefore(frag, targetBlock.nextSibling);
                            caretTargetNode = lastInsertedBlock;
                            caretPositionMode = 'end';
                        }
                    } else if (isHostQuote && normalizedBlocks.length > 0 && normalizedBlocks[0].tagName !== 'BLOCKQUOTE' && !hasProtectedWidget) {
                        targetBlock.innerHTML = '';
                        let lastInsertedBlock = null;
                        normalizedBlocks.forEach(b => {
                            targetBlock.appendChild(b);
                            lastInsertedBlock = b;
                        });
                        caretTargetNode = lastInsertedBlock;
                        caretPositionMode = 'end';
                    } else {
                        const frag = document.createDocumentFragment();
                        let lastInsertedBlock = null;
                        normalizedBlocks.forEach(b => {
                            const adapted = adaptBlockForParent(b);
                            frag.appendChild(adapted);
                            lastInsertedBlock = adapted;
                        });
                        targetBlock.parentNode.replaceChild(frag, targetBlock);
                        if (lastInsertedBlock) {
                            caretTargetNode = lastInsertedBlock;
                            caretPositionMode = 'end';
                        }
                    }
                } else if (normalizedBlocks.length === 1) {
                    const onlyBlock = normalizedBlocks[0];

                    if (isMergeableTextBlock(onlyBlock)) {
                        // Singolo blocco testuale incollato in un blocco non vuoto: fusione diretta inline tra testa e coda
                        if (!hasHeadContent) {
                            targetBlock.innerHTML = '';
                        }
                        const inlineFrag = extractInlineContent(onlyBlock);
                        const lastMoved = inlineFrag.lastChild;
                        if (lastMoved) {
                            targetBlock.appendChild(inlineFrag);
                            setCaretAfterInlineNode(lastMoved);
                        } else if (hasHeadContent && targetBlock.lastChild) {
                            setCaretAfterInlineNode(targetBlock.lastChild);
                        } else {
                            caretTargetNode = targetBlock;
                            caretPositionMode = 'start';
                        }

                        if (hasTailContent && tailFrag) {
                            targetBlock.appendChild(tailFrag);
                        }
                    } else {
                        // Singolo blocco strutturale non fondibile (lista, tabella, widget)
                        const adaptedOnly = adaptBlockForParent(onlyBlock);
                        if (!hasHeadContent && hasTailContent) {
                            targetBlock.innerHTML = '';
                            targetBlock.appendChild(tailFrag);
                            targetBlock.parentNode.insertBefore(adaptedOnly, targetBlock);
                        } else if (hasHeadContent && !hasTailContent) {
                            targetBlock.parentNode.insertBefore(adaptedOnly, targetBlock.nextSibling);
                        } else {
                            const tailBlock = document.createElement(targetBlock.tagName === 'LI' ? 'li' : 'p');
                            tailBlock.appendChild(tailFrag);
                            const parent = targetBlock.parentNode;
                            const nextSib = targetBlock.nextSibling;
                            parent.insertBefore(adaptedOnly, nextSib);
                            parent.insertBefore(tailBlock, nextSib);
                        }
                        caretTargetNode = adaptedOnly;
                        caretPositionMode = 'end';
                    }
                } else {
                    // Più blocchi incollati in un blocco non vuoto: fusione continua di testa (B_0) e coda (B_k)
                    const remainingBlocks = [...normalizedBlocks];

                    // 1. Testa: se c'è contenuto prima del cursore e il primo blocco è testuale, fondilo in coda a targetBlock
                    let headMergedNode = null;
                    if (hasHeadContent && isMergeableTextBlock(remainingBlocks[0])) {
                        const firstBlock = remainingBlocks.shift();
                        const firstFrag = extractInlineContent(firstBlock);
                        const lastFromFirst = firstFrag.lastChild;
                        if (lastFromFirst) {
                            targetBlock.appendChild(firstFrag);
                            headMergedNode = lastFromFirst;
                        } else {
                            headMergedNode = targetBlock.lastChild;
                        }
                    }

                    // 2. Coda: se c'è contenuto dopo il cursore, fondilo in coda all'ultimo blocco testuale (o crea blocco coda)
                    let tailBlock = null;
                    let lastBlockInInsertion = null;

                    if (hasTailContent && tailFrag) {
                        const lastIdx = remainingBlocks.length - 1;
                        if (lastIdx >= 0 && isMergeableTextBlock(remainingBlocks[lastIdx])) {
                            const lastBlock = remainingBlocks[lastIdx];
                            const tLast = lastBlock.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim();
                            const mLast = lastBlock.querySelector('img, audio, iframe, input, svg, .adv-widget-shell, .adv-inline-shell');
                            if (!tLast && !mLast) {
                                lastBlock.innerHTML = '';
                            }
                            const lastInLastBlock = lastBlock.lastChild;
                            lastBlock.appendChild(tailFrag);

                            const adaptedLast = adaptBlockForParent(lastBlock);
                            remainingBlocks[lastIdx] = adaptedLast;

                            if (lastInLastBlock) {
                                setCaretAfterInlineNode(lastInLastBlock);
                            } else {
                                caretTargetNode = adaptedLast;
                                caretPositionMode = 'start';
                            }
                        } else {
                            tailBlock = document.createElement(targetBlock.tagName === 'LI' ? 'li' : 'p');
                            tailBlock.appendChild(tailFrag);
                            if (lastIdx >= 0) {
                                lastBlockInInsertion = remainingBlocks[lastIdx];
                            } else if (headMergedNode) {
                                setCaretAfterInlineNode(headMergedNode);
                            }
                        }
                    } else {
                        if (remainingBlocks.length > 0) {
                            lastBlockInInsertion = remainingBlocks[remainingBlocks.length - 1];
                        } else if (headMergedNode) {
                            setCaretAfterInlineNode(headMergedNode);
                        }
                    }

                    const frag = document.createDocumentFragment();
                    remainingBlocks.forEach((b) => {
                        const adapted = adaptBlockForParent(b);
                        if (b === lastBlockInInsertion) {
                            lastBlockInInsertion = adapted;
                        }
                        frag.appendChild(adapted);
                    });
                    if (tailBlock) {
                        frag.appendChild(tailBlock);
                    }

                    if (!caretTargetNode && lastBlockInInsertion) {
                        caretTargetNode = lastBlockInInsertion;
                        caretPositionMode = 'end';
                    }

                    if (hasHeadContent) {
                        targetBlock.parentNode.insertBefore(frag, targetBlock.nextSibling);
                    } else {
                        targetBlock.parentNode.replaceChild(frag, targetBlock);
                    }
                }
            }
        }

        // =========================================================================
        // NORMALIZZAZIONE STRUTTURALE ROOT: QUALSIASI INLINE ORFANO VIENE AVVOLTO IN <p>
        // Impedisce che tag <a> o <img> restino nudi direttamente sotto #noteContent
        // =========================================================================
        if (editorRootEl) {
            Array.from(editorRootEl.childNodes).forEach(node => {
                if (node.nodeType === Node.ELEMENT_NODE) {
                    const isBlock = isBlockElement(node);
                    if (!isBlock) {
                        const p = document.createElement('p');
                        editorRootEl.insertBefore(p, node);
                        p.appendChild(node);
                    }
                } else if (node.nodeType === Node.TEXT_NODE && node.nodeValue.trim() !== '') {
                    const p = document.createElement('p');
                    editorRootEl.insertBefore(p, node);
                    p.appendChild(node);
                }
            });
        }

        // Ripristino del cursore e del focus sull'effettivo contenitore editabile
        const caretTargetEl = caretTargetNode
            ? (caretTargetNode.nodeType === 3 ? caretTargetNode.parentNode : caretTargetNode)
            : null;
        const focusHost = (caretTargetEl && caretTargetEl.closest)
            ? (caretTargetEl.closest('[contenteditable="true"]') || editorRootEl)
            : editorRootEl;
        if (focusHost && document.activeElement !== focusHost && !focusHost.contains(document.activeElement)) {
            focusHost.focus({ preventScroll: true });
        }

        const finalSel = window.getSelection();
        if (caretTargetNode && document.body.contains(caretTargetNode) && finalSel) {
            const newRange = document.createRange();
            if (caretPositionMode === 'start') {
                newRange.setStart(caretTargetNode, 0);
                newRange.collapse(true);
            } else if (caretPositionMode === 'end') {
                newRange.selectNodeContents(caretTargetNode);
                newRange.collapse(false);
            } else if (caretPositionMode === 'after') {
                newRange.setStartAfter(caretTargetNode);
                newRange.collapse(true);
            } else if (caretTargetNode.nodeType === Node.TEXT_NODE) {
                const safeOffset = Math.min(caretTargetOffset, caretTargetNode.nodeValue.length);
                newRange.setStart(caretTargetNode, safeOffset);
                newRange.collapse(true);
            } else if (isBlockElement(caretTargetNode)) {
                newRange.selectNodeContents(caretTargetNode);
                newRange.collapse(false);
            } else {
                newRange.setStartAfter(caretTargetNode);
                newRange.collapse(true);
            }
            finalSel.removeAllRanges();
            finalSel.addRange(newRange);
            if (typeof Editor !== 'undefined') {
                Editor.savedRange = newRange.cloneRange();
            }
        }

        const liveEditor = document.getElementById('noteContent');
        Editor._ensureLastLineBreak(liveEditor);
        if (typeof Editor.healFontArtifacts === 'function') {
            Editor.healFontArtifacts(liveEditor);
        }
        if (liveEditor && typeof Editor.ensureInlineWidgetBuffers === 'function') {
            Editor.ensureInlineWidgetBuffers(liveEditor);
        }

        if (colShellTarget && document.body.contains(colShellTarget) && typeof ColumnManager !== 'undefined') {
            ColumnManager.syncStateFromDOM(colShellTarget.id);
        }

        // Salva le coordinate del cursore dentro la colonna prima che WidgetManager.mountAll() ne rigeneri il DOM
        let colCaretBackup = null;
        if (colShellTarget && document.body.contains(colShellTarget) && finalSel && finalSel.rangeCount > 0 && finalSel.anchorNode && typeof Editor._getAbsoluteCaretPosition === 'function') {
            const anchorEl = finalSel.anchorNode.nodeType === 3 ? finalSel.anchorNode.parentNode : finalSel.anchorNode;
            const activeColArea = anchorEl && anchorEl.closest ? anchorEl.closest('.col-box, .adv-columns-continuous') : null;
            if (activeColArea && colShellTarget.contains(activeColArea)) {
                const boxes = Array.from(colShellTarget.querySelectorAll('.col-box, .adv-columns-continuous'))
                    .filter(b => b.closest('.widget-type-columns') === colShellTarget);
                const areaIdx = boxes.indexOf(activeColArea);
                if (areaIdx !== -1) {
                    colCaretBackup = {
                        shellId: colShellTarget.id,
                        areaIdx,
                        offset: Editor._getAbsoluteCaretPosition(activeColArea, false)
                    };
                }
            }
        }

        // Sincronizzazione immediata della nota in RAM
        Editor.syncCurrentNoteFromDOM({ useCleanHTML: true, forceDirty: true });

        if (typeof WidgetManager !== 'undefined') {
            WidgetManager.mountAll();
        }

        if (colCaretBackup && typeof Editor._setAbsoluteCaretPosition === 'function') {
            const freshShell = document.getElementById(colCaretBackup.shellId);
            if (freshShell) {
                const freshBoxes = Array.from(freshShell.querySelectorAll('.col-box, .adv-columns-continuous'))
                    .filter(b => b.closest('.widget-type-columns') === freshShell);
                const targetArea = freshBoxes[colCaretBackup.areaIdx];
                if (targetArea) {
                    targetArea.focus({ preventScroll: true });
                    Editor._setAbsoluteCaretPosition(targetArea, colCaretBackup.offset, colCaretBackup.offset);
                    const restoredSel = window.getSelection();
                    if (restoredSel && (!restoredSel.rangeCount || !targetArea.contains(restoredSel.anchorNode))) {
                        const fallbackRange = document.createRange();
                        fallbackRange.selectNodeContents(targetArea);
                        fallbackRange.collapse(false);
                        restoredSel.removeAllRanges();
                        restoredSel.addRange(fallbackRange);
                    }
                    if (restoredSel && restoredSel.rangeCount > 0) {
                        Editor.savedRange = restoredSel.getRangeAt(0).cloneRange();
                    }
                }
            }
        }

        if (typeof CitationManager !== 'undefined' && typeof CitationManager.renderLiveCitations === 'function') {
            CitationManager.renderLiveCitations();
        }
        if (typeof Store !== 'undefined') {
            Store.triggerAutoSave();
        }
    }
});