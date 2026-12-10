/**
 * editor-sanitizer.js
 * Modulo per la Minificazione HTML, Sanificazione AST e Pulizia Elementi Parassiti.
 * Sottomodulo di Editor.
 * Include:
 * - Sanificazione centralizzata per testi brevi (sanitizeMiniText).
 * - Auto-riparazione degli span parassiti con font-size inline (healFontArtifacts) con preservazione del cursore attivo.
 * - Ripristino ed estirpazione cuscinetti ZWS attorno ai widget inline (ensureInlineWidgetBuffers).
 * - Normalizzazione dei blocchi vuoti (_normalizeEmptyBlocks), con conversione dei blocchi con <br> multipli in <p><br></p> e bonifica dei <br> orfani a livello root.
 * - Minificazione e serializzazione protetta per il salvataggio (minifyHTMLForStorage, getCleanHTML, sanitizeContent).
 * - Gestione evidenziazioni di ricerca prima e dopo il salvataggio (applyHighlight, cleanHighlightsBeforeSave)
 *   con supporto a termini multipli separati da ';' (evidenziati ciclicamente con hl-c5..hl-c10), stringhe letterali tra doppie virgolette
 *   e filtraggio coerente per ambito (Stesso paragrafo, Stesso capitolo, Tutta la nota).
 * - Scansione e supporto per match cross-node su qualsiasi termine separato da tag inline (es. "<b>Van</b>illa" o "ciao <b>bello</b>"),
 *   escludendo blocchi di codice, diari e snippet riservati (.snippet-masked) da <mark>.
 * - Pulizia centralizzata cache in RAM (cleanOrphanedCaches).
 * - Preservazione degli spazi e trasparenza regex verso \u00A0 (&nbsp;).
 * - Srotolamento automatico di mark.search-highlight in minifyHTMLForStorage,
 *   garantendo che le evidenziazioni di ricerca non vengano mai salvate permanentemente nel file JSON della nota.
 * - Rimozione del fallback YouTube su file:// (.yt-file-protocol-fallback) prima del salvataggio.
 */

Object.assign(Editor, {

    // Sanificazione centralizzata per testi di note in linea e segnalibri:
    // Permette ESCLUSIVAMENTE le 4 opzioni della toolbar: Grassetto (b), Corsivo (i), Sottolineato (u), Lista puntata (•) e i ritorni a capo (<br>).
    // Preserva intatti gli spazi intenzionali dell'utente senza trim distruttivi.
    sanitizeMiniText: (rawHTML) => {
        if (!rawHTML || typeof rawHTML !== 'string') return '';

        // 1. Pre-conversione dei tag a blocco in ritorni a capo ed elementi di lista con punto elenco.
        // I contenitori strutturali (ul, ol, tbody, thead, tfoot) vengono rimossi per non duplicare le interruzioni di riga;
        // i tag di apertura generano un singolo <br>, mentre i tag di chiusura vengono rimossi senza inserire ritorni doppi.
        let html = rawHTML
            .replace(/<li[^>]*>/gi, '<br>• ')
            .replace(/<\/li\s*>/gi, '')
            .replace(/<\/?(ul|ol|tbody|thead|tfoot)[^>]*>/gi, '')
            .replace(/<(p|div|h[1-6]|blockquote|table|tr|header|footer|section|article|aside)[^>]*>/gi, '<br>')
            .replace(/<\/(p|div|h[1-6]|blockquote|table|tr|header|footer|section|article|aside)\s*>/gi, '');

        const doc = new DOMParser().parseFromString(`<div>${html}</div>`, 'text/html');
        const container = doc.body.firstElementChild;
        if (!container) return '';

        // 2. Rimozione integrale di script, stili, media o elementi interattivi alieni
        container.querySelectorAll('script, style, iframe, object, embed, audio, video, svg, canvas, form, input, button, select, textarea, img').forEach(el => el.remove());

        const allowedFinalTags = new Set(['B', 'I', 'U', 'BR']);

        // 3. Normalizzazione ricorsiva dal basso verso l'alto
        const cleanElement = (el) => {
            const children = Array.from(el.children);
            children.forEach(cleanElement);

            const tag = el.tagName.toUpperCase();

            let isBold = tag === 'B' || tag === 'STRONG';
            let isItalic = tag === 'I' || tag === 'EM';
            let isUnderline = tag === 'U';

            // Riconoscimento stili CSS applicati da browser tramite span o font
            if (tag === 'SPAN' || tag === 'FONT') {
                const fw = el.style.fontWeight;
                if (fw === 'bold' || fw === 'bolder' || parseInt(fw, 10) >= 700) isBold = true;
                const fs = el.style.fontStyle;
                if (fs === 'italic' || fs === 'oblique') isItalic = true;
                const td = el.style.textDecoration || el.style.textDecorationLine;
                if (td && td.includes('underline')) isUnderline = true;
            }

            if (tag === 'BR') {
                while (el.attributes.length > 0) el.removeAttribute(el.attributes[0].name);
                return;
            }

            if (isBold || isItalic || isUnderline) {
                const frag = doc.createDocumentFragment();
                while (el.firstChild) {
                    frag.appendChild(el.firstChild);
                }

                let currentWrapper = frag;
                if (isUnderline) {
                    const u = doc.createElement('u');
                    u.appendChild(currentWrapper);
                    currentWrapper = u;
                }
                if (isItalic) {
                    const i = doc.createElement('i');
                    i.appendChild(currentWrapper);
                    currentWrapper = i;
                }
                if (isBold) {
                    const b = doc.createElement('b');
                    b.appendChild(currentWrapper);
                    currentWrapper = b;
                }

                el.parentNode.replaceChild(currentWrapper, el);
            } else if (!allowedFinalTags.has(tag)) {
                // Srotola qualsiasi tag non consentito preservandone il testo interno
                const parent = el.parentNode;
                while (el.firstChild) {
                    parent.insertBefore(el.firstChild, el);
                }
                el.remove();
            } else {
                // Pulisce qualsiasi attributo (style, class, id) rimasto sui tag ammessi
                while (el.attributes.length > 0) {
                    el.removeAttribute(el.attributes[0].name);
                }
            }
        };

        Array.from(container.children).forEach(cleanElement);

        // 4. Eliminazione tag ammessi rimasti vuoti (es. <b></b> o <i>  </i>)
        let changed = true;
        while (changed) {
            changed = false;
            container.querySelectorAll('b, i, u').forEach(tagEl => {
                while (tagEl.attributes.length > 0) tagEl.removeAttribute(tagEl.attributes[0].name);
                const text = tagEl.textContent.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim();
                const hasBr = tagEl.querySelector('br');
                if (!text && !hasBr) {
                    tagEl.remove();
                    changed = true;
                }
            });
        }

        // 5. Compattazione interlinea e rimozione SOLO di ritorni a capo orfani iniziali/finali (senza toccare gli spazi dell'utente)
        let result = container.innerHTML;
        result = result.replace(/(<br\s*\/?>\s*){3,}/gi, '<br><br>');
        result = result.replace(/^(<br\s*\/?>)+/gi, '')
                       .replace(/(<br\s*\/?>)+$/gi, '');

        return result;
    },

    // Funzione snella per auto-riparare ed eliminare gli span parassiti con font-size inline iniettati dal browser
    healFontArtifacts: (container) => {
        if (!container) return;
        const badSpans = container.querySelectorAll('h1 span[style*="font-size"], h2 span[style*="font-size"], h3 span[style*="font-size"], h4 span[style*="font-size"], h5 span[style*="font-size"], h6 span[style*="font-size"], p > span[style*="font-size"]');
        if (badSpans.length === 0) return;

        // Salva la posizione del cursore nel blocco attivo prima che normalize() fonda i nodi di testo
        const sel = window.getSelection();
        const editorEl = document.getElementById('noteContent');
        const hasLiveCaret = !!(sel && sel.rangeCount > 0 && sel.isCollapsed && editorEl && container === editorEl && editorEl.contains(sel.anchorNode));
        let activeBlock = null;
        let savedAbsOffset = 0;

        if (hasLiveCaret) {
            const anchorEl = sel.anchorNode.nodeType === 3 ? sel.anchorNode.parentNode : sel.anchorNode;
            activeBlock = anchorEl && anchorEl.closest ? anchorEl.closest('h1, h2, h3, h4, h5, h6, p') : null;
            if (activeBlock && typeof Editor._getAbsoluteCaretPosition === 'function') {
                savedAbsOffset = Editor._getAbsoluteCaretPosition(activeBlock, true);
            } else {
                activeBlock = null;
            }
        }

        let activeBlockMutated = false;
        badSpans.forEach(span => {
            // VanillaDesk usa solo classi (fs-small, fs-large); qualsiasi style.fontSize inline puro è un artefatto del browser
            if (!span.className && span.style.fontSize) {
                const parent = span.parentNode;
                if (activeBlock && (parent === activeBlock || activeBlock.contains(parent))) {
                    activeBlockMutated = true;
                }
                while (span.firstChild) {
                    parent.insertBefore(span.firstChild, span);
                }
                span.remove();
                if (parent) parent.normalize();
            }
        });

        if (activeBlockMutated && activeBlock && document.body.contains(activeBlock)) {
            if (activeBlock.textContent === '') {
                try {
                    const r = document.createRange();
                    r.setStart(activeBlock, 0);
                    r.collapse(true);
                    sel.removeAllRanges();
                    sel.addRange(r);
                } catch (_) {}
            } else if (typeof Editor._setAbsoluteCaretPosition === 'function') {
                Editor._setAbsoluteCaretPosition(activeBlock, savedAbsOffset, savedAbsOffset);
            }
        }
    },

    // Ripristino deterministico dei cuscinetti \u200B attorno ai widget inline ed eliminazione orfani
    // NOTA: I normali tag <a> NON sono shell non-editabili e sono categoricamente esclusi da questa logica.
    ensureInlineWidgetBuffers: (container) => {
        if (!container) return;

        // 1. Ripristina/Garantisce i cuscinetti \u200B prima e dopo OGNI shell inline (contenteditable="false")
        const inlineShells = container.querySelectorAll('.adv-inline-shell');
        inlineShells.forEach(shell => {
            // Cuscinetto prima dell'elemento
            const prev = shell.previousSibling;
            if (!prev || prev.nodeType !== Node.TEXT_NODE) {
                shell.parentNode.insertBefore(document.createTextNode('\u200B'), shell);
            } else if (!prev.nodeValue.endsWith('\u200B')) {
                prev.nodeValue += '\u200B';
            }

            // Cuscinetto dopo l'elemento
            const next = shell.nextSibling;
            if (!next || next.nodeType !== Node.TEXT_NODE) {
                shell.parentNode.insertBefore(document.createTextNode('\u200B'), shell.nextSibling);
            } else if (!next.nodeValue.startsWith('\u200B')) {
                next.nodeValue = '\u200B' + next.nodeValue;
            }
        });

        // 2. Garanzia cuscinetto minimo per checklist e snippet vuoti (preservando la formattazione HTML interna)
        container.querySelectorAll('.checklist-text, .snippet-text').forEach(el => {
            const clean = el.textContent.replace(/[\u200B\uFEFF]/g, '').trim();
            const hasMedia = !!el.querySelector('img, audio, svg, .adv-inline-shell, br');
            if (clean === '' && !hasMedia) {
                if (el.textContent !== '\u200B') el.textContent = '\u200B';
            }
        });

        // 3. Estirpazione degli Zero-Width Space orfani, pulizia ZWS duplicati e ZWS intrappolati tra lettere
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, null, false);
        const orphanNodes = [];
        let textNode;

        const sel = window.getSelection();
        const activeNode = (sel && sel.rangeCount > 0) ? sel.anchorNode : null;
        const activeOffset = (sel && sel.rangeCount > 0) ? sel.anchorOffset : 0;
        let needsRestoreCaret = false;
        let newCaretOffset = activeOffset;
        let caretTargetNode = null;

        while ((textNode = walker.nextNode())) {
            let val = textNode.nodeValue;
            if (!val.includes('\u200B') && !val.includes('\uFEFF')) continue;

            const parent = textNode.parentNode;
            // Protegge le shell inline e mantiene il cuscinetto minimo nelle checklist/snippet vuoti
            if (parent) {
                if (parent.closest('.adv-inline-shell')) continue;
                const editableBox = parent.closest('.checklist-text, .snippet-text');
                if (editableBox) {
                    const boxClean = editableBox.textContent.replace(/[\u200B\uFEFF]/g, '').trim();
                    const boxHasMedia = !!editableBox.querySelector('img, audio, svg, .adv-inline-shell, br');
                    if (boxClean === '' && !boxHasMedia) {
                        continue;
                    }
                }
            }

            // REGOLA A: Rimuove all'origine qualsiasi ZWS intrappolato tra lettere alfanumeriche di parole
            val = val.replace(/(?<=[\wÀ-ÿ])[\u200B\uFEFF]+(?=[\wÀ-ÿ])/gu, '');

            // REGOLA B: Rimuove sequenze duplicate di ZWS comprimendole a uno solo
            val = val.replace(/[\u200B\uFEFF]{2,}/g, '\u200B');

            const prev = textNode.previousSibling;
            const next = textNode.nextSibling;

            const isAfterShell = prev && prev.nodeType === 1 && prev.classList.contains('adv-inline-shell');
            const isBeforeShell = next && next.nodeType === 1 && next.classList.contains('adv-inline-shell');
            const isAdjacentToShell = isAfterShell || isBeforeShell;

            if (!isAdjacentToShell) {
                // Nodo non adiacente a nessun widget inline: rimuovi completamente i \u200B
                if (textNode === activeNode) {
                    const textBefore = val.substring(0, activeOffset);
                    const zwsCountBefore = (textBefore.match(/\u200B/g) || []).length;
                    newCaretOffset = Math.max(0, activeOffset - zwsCountBefore);
                    caretTargetNode = textNode;
                    needsRestoreCaret = true;
                }
                const cleaned = val.replace(/[\u200B\uFEFF]/g, '');
                if (cleaned === '') {
                    orphanNodes.push(textNode);
                } else {
                    textNode.nodeValue = cleaned;
                }
            } else {
                // Nodo adiacente a una shell: il \u200B deve stare ESCLUSIVAMENTE sui bordi aderenti alla shell
                let pureText = val.replace(/[\u200B\uFEFF]/g, '');
                let inner = pureText;

                if (isAfterShell) inner = '\u200B' + inner;
                if (isBeforeShell && inner !== '\u200B') inner = inner + '\u200B';

                if (inner !== textNode.nodeValue) {
                    if (textNode === activeNode) {
                        const textBefore = val.substring(0, activeOffset);
                        const zwsCountBefore = (textBefore.match(/\u200B/g) || []).length;
                        const startsAdjustment = (isAfterShell && activeOffset > 0) ? 1 : 0;
                        newCaretOffset = Math.max(0, activeOffset - zwsCountBefore + startsAdjustment);
                        caretTargetNode = textNode;
                        needsRestoreCaret = true;
                    }
                    textNode.nodeValue = inner;
                }
            }
        }

        orphanNodes.forEach(n => n.remove());

        if (needsRestoreCaret && caretTargetNode && document.body.contains(caretTargetNode)) {
            try {
                const safeOffset = Math.min(newCaretOffset, caretTargetNode.nodeValue.length);
                const r = document.createRange();
                r.setStart(caretTargetNode, safeOffset);
                r.collapse(true);
                sel.removeAllRanges();
                sel.addRange(r);
            } catch (_) {}
        }
    },

    // Pulizia delle cache in RAM delegata al motore unico e centralizzato di Store
    cleanOrphanedCaches: () => {
        if (typeof Store !== 'undefined' && typeof Store.cleanOrphanedRAMCaches === 'function') {
            Store.cleanOrphanedRAMCaches();
        }
    },

    // Funzione unica di sanatoria per artefatti transitori (evidenziatori di ricerca e box-shadow di navigazione)
    stripTransientArtifacts: (container, { removeSearchHighlights = true, removeMarkedShadows = true } = {}) => {
        if (!container) return false;
        let changed = false;

        if (removeMarkedShadows) {
            container.querySelectorAll('[style*="--marked-border"]').forEach(el => {
                el.style.boxShadow = '';
                if (el.style.transition && el.style.transition.includes('box-shadow')) el.style.transition = '';
                if (el.getAttribute('style') === '') el.removeAttribute('style');
                changed = true;
            });
        }

        if (removeSearchHighlights) {
            let loop = true;
            while (loop) {
                loop = false;
                const marks = container.querySelectorAll('mark.search-highlight');
                if (marks.length > 0) {
                    marks.forEach(m => {
                        const parent = m.parentNode;
                        if (parent) {
                            while (m.firstChild) parent.insertBefore(m.firstChild, m);
                            parent.removeChild(m);
                            changed = true;
                        }
                    });
                    loop = true;
                }
            }
            if (changed) container.normalize();
        }

        return changed;
    },

    minifyHTMLForStorage: (htmlString, keepHistoryMarker = false) => {
        if (!htmlString) return "";
        const temp = document.createElement('div');
        temp.innerHTML = htmlString;

        // Normalizzazione retroattiva rigorosa tramite la funzione centralizzata unica
        temp.querySelectorAll('.inline-note-data').forEach(dataSpan => {
            dataSpan.innerHTML = Editor.sanitizeMiniText(dataSpan.innerHTML);
        });

        // Normalizzazione retroattiva dei commenti dei segnalibri
        temp.querySelectorAll('.bookmark-comment-data').forEach(dataSpan => {
            dataSpan.innerHTML = Editor.sanitizeMiniText(dataSpan.innerHTML);
        });

        // Rimozione fallback visivo YouTube su file:// per preservare su disco il solo iframe pulito
        temp.querySelectorAll('.yt-file-protocol-fallback').forEach(el => el.remove());

        // Rimozione fonti dinamiche e iframes per prevenire Network Errors e CORS in background
        temp.querySelectorAll('iframe').forEach(ifr => {
            const src = ifr.getAttribute('src');
            if (src) {
                ifr.setAttribute('data-src', src);
                ifr.removeAttribute('src');
            }
            if (ifr.style && ifr.style.display === 'none') {
                ifr.style.display = 'block';
            }
        });
        
        temp.querySelectorAll('img[data-image-ref]').forEach(img => {
            img.removeAttribute('src');
            img.classList.remove('broken-image');
            img.removeAttribute('data-broken');
        });
        temp.querySelectorAll('audio[data-audio-ref]').forEach(aud => aud.removeAttribute('src'));

        temp.querySelectorAll('.adv-widget-shell').forEach(shell => {
            const type = shell.getAttribute('data-widget-type');
            
            // I video non vengono minificati (non avendo database, per mostrare l'iframe servono i dati crudi del body)
            if (['database', 'pivot', 'journal', 'buttonbar', 'code'].includes(type)) {
                shell.innerHTML = '';
            } 
            else if (type === 'citation') {
                const body = shell.querySelector('.citation-body');
                if (body) body.innerHTML = ''; 
            }
        });

        // Gestione selettiva marcatori Undo/Redo: preservati negli snapshot di cronologia in RAM, estirpati nel salvataggio su disco
        const ghostsSelector = keepHistoryMarker 
            ? '#editor-undo-marker, .adv-multi-cursor, #tab-start-marker, #tab-end-marker'
            : '#editor-undo-marker, .adv-multi-cursor, #tab-start-marker, #tab-end-marker, #history-undo-marker-temp';

        temp.querySelectorAll(ghostsSelector).forEach(g => {
            const parent = g.parentNode;
            while (g.firstChild) parent.insertBefore(g.firstChild, g);
            parent.removeChild(g);
        });

        // Rimozione degli artefatti transitori (evidenziatori di ricerca e box-shadow di navigazione) con fast-path O(1)
        const hasSearchHighlight = htmlString.includes('search-highlight');
        const hasMarkedShadow = htmlString.includes('--marked-border');
        if (hasSearchHighlight || hasMarkedShadow) {
            Editor.stripTransientArtifacts(temp, {
                removeSearchHighlights: hasSearchHighlight,
                removeMarkedShadows: hasMarkedShadow
            });
        }

        return temp.innerHTML;
    },

    _normalizeEmptyBlocks: (rootNode) => {
        if (!rootNode) return;

        // 1. BONIFICA DEI <br> ORFANI DIRETTI A LIVELLO ROOT (#noteContent > br)
        // Trasforma ogni <br> orfano a livello radice in un proprio paragrafo standard <p><br></p>
        Array.from(rootNode.children).forEach(child => {
            if (child.tagName === 'BR') {
                const p = document.createElement('p');
                p.innerHTML = '<br>';
                rootNode.replaceChild(p, child);
            }
        });

        // 2. NORMALIZZAZIONE DEI BLOCCHI DI TESTO
        const blockTags = ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI'];
        const elements = Array.from(rootNode.querySelectorAll(blockTags.join(',')));

        elements.forEach(el => {
            if (WidgetManager.isTotallyProtected(el) || el.closest('.inline-note-wrapper, .adv-bookmark-marker, .adv-inline-shell')) {
                return;
            }

            const tag = el.tagName;
            const innerHTML = el.innerHTML;
            const cleanText = el.innerText.replace(/\u200B/g, '').trim();

            // Normalizzazione dei blocchi con <br> multipli (es. <p><br><br><br><br></p>) in singoli <p><br></p>
            if ((tag === 'P' || tag === 'DIV') && !el.closest('table, td, th, ul, ol, li, pre, code, .adv-widget-shell, .adv-inline-shell, .inline-note-wrapper, .adv-bookmark-marker')) {
                const textOnly = el.textContent.replace(/[\u200B\uFEFF\u00A0\s\r\n]/g, '');
                const hasMedia = el.querySelector('img, audio, iframe, input, svg, hr, table, .adv-widget-shell');
                const brCount = el.querySelectorAll('br').length;

                if (!textOnly && !hasMedia && brCount > 1) {
                    const parent = el.parentNode;
                    if (parent) {
                        const frag = document.createDocumentFragment();
                        for (let i = 0; i < brCount; i++) {
                            const p = document.createElement('p');
                            p.innerHTML = '<br>';
                            if (el.hasAttribute('class')) p.className = el.className;
                            frag.appendChild(p);
                        }
                        parent.replaceChild(frag, el);
                        return;
                    }
                }
            }

            // Rimuove tag P parassiti completamente vuoti (<p></p>) lasciati da mutazioni o split di Blink
            if (tag === 'P' && innerHTML === '' && cleanText === '' && rootNode.children.length > 1) {
                el.remove();
                return;
            }

            if (innerHTML === '' && cleanText === '') {
                if (!el.querySelector('img') && !el.querySelector('audio') && !el.querySelector('iframe')) {
                    el.innerHTML = '<br>';
                }
                return;
            }

            if (tag === 'DIV' && (innerHTML === '<br>' || innerHTML.trim() === '<br>')) {
                const p = document.createElement('p');
                p.innerHTML = '<br>';
                
                if (el.hasAttribute('class')) p.className = el.className;
                if (el.hasAttribute('style')) p.style.cssText = el.style.cssText;
                
                el.parentNode.replaceChild(p, el);
            }
        });

        Editor.healFontArtifacts(rootNode);
    },

    getCleanHTML: () => {
        if (typeof CodeManager !== 'undefined' && typeof CodeManager.forceSyncAll === 'function') {
            CodeManager.forceSyncAll();
        }

        const editor = document.getElementById('noteContent');
        if (!editor) return "";

        // Si clona l'editor senza alterare il DOM vivo per non disturbare la posizione del cursore attivo
        const clone = editor.cloneNode(true);

        clone.querySelectorAll(WidgetManager.blockSelector).forEach(el => {
            el.style.boxShadow = ''; el.style.transition = '';
            el.classList.remove('adv-widget-selected');
            if (el.getAttribute('style') === '') el.removeAttribute('style');
        });

        clone.querySelectorAll('h1, h2, h3, .adv-bookmark-marker svg').forEach(el => {
            el.style.backgroundColor = ''; el.style.transition = ''; el.style.transform = ''; el.style.color = '';
            if (el.getAttribute('style') === '') el.removeAttribute('style');
        });
        
        clone.normalize();
        Editor._normalizeEmptyBlocks(clone);
        Editor.ensureInlineWidgetBuffers(clone);
        return Editor.minifyHTMLForStorage(clone.innerHTML, false);
    },

    sanitizeContent: () => {
        if (typeof CodeManager !== 'undefined' && typeof CodeManager.forceSyncAll === 'function') {
            CodeManager.forceSyncAll();
        }

        const editor = document.getElementById('noteContent');
        if (!editor) return;
        
        Editor.cleanHighlightsBeforeSave();
        Editor._ensureLastLineBreak(editor);
        Editor.clearWidgetSelection();

        editor.querySelectorAll('input, textarea, select').forEach(el => {
            if (el.hasAttribute('id') && !el.id.startsWith('adv_') && !el.id.startsWith('j-search-')) {
                el.removeAttribute('id');
            }
            if (el.hasAttribute('name')) {
                el.removeAttribute('name');
            }
        });

        editor.querySelectorAll(WidgetManager.blockSelector + ', ' + WidgetManager.inlineSelector).forEach(el => {
            el.setAttribute('contenteditable', 'false');
            el.style.boxShadow = ''; el.style.transition = '';
            el.classList.remove('adv-widget-selected');
            if (el.getAttribute('style') === '') el.removeAttribute('style');
        });
        
        editor.querySelectorAll('.code-content').forEach(el => el.setAttribute('contenteditable', 'false'));

        editor.querySelectorAll('h1, h2, h3, .adv-bookmark-marker svg').forEach(el => {
            el.style.backgroundColor = ''; el.style.transition = ''; el.style.transform = ''; el.style.color = '';
            if (el.getAttribute('style') === '') el.removeAttribute('style');
        });

        const ghosts = editor.querySelectorAll('#editor-undo-marker, .adv-multi-cursor, #tab-start-marker, #tab-end-marker, #history-undo-marker-temp');
        ghosts.forEach(g => {
            const parent = g.parentNode;
            while (g.firstChild) parent.insertBefore(g.firstChild, g);
            parent.removeChild(g);
        });

        // Ripristina i pulsanti di copia eventualmente rimasti sullo stato temporaneo "Copiato" prima della chiusura
        const copyIcon = (typeof Icons !== 'undefined' && Icons.clipboard) ? Icons.clipboard : '';
        editor.querySelectorAll('.adv-tool-btn').forEach(btn => {
            if (btn.innerHTML.includes("Copiato") || btn.innerHTML.includes("✓")) {
                btn.innerHTML = copyIcon + (btn.innerText.includes('Copia') ? ' Copia' : '');
            }
        });

        // Ripristino garantito dei cuscinetti ZWS per tutti i widget inline ed eliminazione orfani
        Editor.ensureInlineWidgetBuffers(editor);

        editor.normalize();
        Editor._normalizeEmptyBlocks(editor);
        Editor.healFontArtifacts(editor);

        Editor.hydrateMedia(editor);

        if (AppState.currentNoteId) {
            const note = Store.getNote(AppState.currentNoteId);
            if (note) {
                note.content = Editor.minifyHTMLForStorage(editor.innerHTML, false);
                note._isDirty = true;
            }
        }
        
        Store.triggerAutoSave();
    },

    applyHighlight: (elementOrHtml, term) => {
        if (!term || typeof term !== 'string') return elementOrHtml;
        // Se la stringa contiene solo spazi vuoti, non applicare evidenziazioni globali a vuoto
        if (term.trim() === '') return elementOrHtml;

        const terms = (typeof AppState !== 'undefined' && typeof AppState.parseSearchTerms === 'function')
            ? AppState.parseSearchTerms(term)
            : [term];
        if (terms.length === 0) return elementOrHtml;

        const isString = typeof elementOrHtml === 'string';
        const root = isString ? document.createElement('div') : elementOrHtml;
        if (isString) root.innerHTML = elementOrHtml;

        const isMultiTerm = terms.length > 1;
        // Mappa ciascun termine al proprio colore ciclico hl-c5..hl-c10 solo in caso di ricerca multi-termine
        const termObjs = terms.map((t, idx) => ({
            raw: t,
            lower: t.replace(/\u00A0/g, ' ').toLowerCase(),
            colorClass: isMultiTerm ? `hl-c${5 + (idx % 6)}` : ''
        }));

        const isExcludedFromHighlight = (el) => {
            if (!el) return false;
            if (el.closest && el.closest('.inline-note-data, .bookmark-comment-data, .snippet-masked, pre.code-content, .code-wrapper, [data-widget-type="code"], .adv-journal-wrapper, [data-widget-type="journal"]')) {
                return true;
            }
            return typeof WidgetManager !== 'undefined' && WidgetManager.isTotallyProtected(el);
        };

        // Determina i nodi ammessi in base allo scope attivo (Stesso paragrafo / Stesso capitolo / Tutta la nota)
        let allowedTextNodesSet = null;
        let allowedBlocksSet = null;
        const activeScope = isMultiTerm && typeof AppState !== 'undefined' ? (AppState.multiSearchScope || 'paragraph') : 'note';

        if (isMultiTerm && activeScope !== 'note') {
            const lowerTerms = termObjs.map(o => o.lower);
            allowedTextNodesSet = new Set();
            allowedBlocksSet = new Set();

            if (activeScope === 'paragraph') {
                const leafSelector = 'p, li, h1, h2, h3, h4, h5, h6, blockquote, tr, pre, div';
                const allCandidates = Array.from(root.querySelectorAll(leafSelector));
                const leafBlocks = allCandidates.filter(b => {
                    if (b.id === 'noteContent') return false;
                    if (isExcludedFromHighlight(b)) return false;
                    if (b.tagName === 'TR') return true;
                    return !b.querySelector('p, li, h1, h2, h3, h4, h5, h6, blockquote, tr, pre');
                });

                leafBlocks.forEach(b => {
                    const txt = (b.textContent || '').replace(/\u00A0/g, ' ').toLowerCase();
                    if (lowerTerms.every(lt => txt.includes(lt))) {
                        allowedBlocksSet.add(b);
                        const w = document.createTreeWalker(b, NodeFilter.SHOW_TEXT, null, false);
                        let tn;
                        while ((tn = w.nextNode())) allowedTextNodesSet.add(tn);
                    }
                });
            } else if (activeScope === 'chapter') {
                const blocks = Array.from(root.children);
                const noteTitleEl = document.getElementById('noteTitle');
                const noteTitleLower = (noteTitleEl && noteTitleEl.value ? noteTitleEl.value : '').replace(/\u00A0/g, ' ').toLowerCase();

                // Raccolta sezioni capitolo con inclusione del titolo di sezione
                const sections = [{ level: 0, titleText: noteTitleLower, nodes: [], text: noteTitleLower }];
                const activeStack = [sections[0]];

                blocks.forEach(el => {
                    const m = el.tagName ? el.tagName.match(/^H([1-6])$/i) : null;
                    const elText = (el.textContent || '').replace(/\u00A0/g, ' ').toLowerCase();
                    if (m) {
                        const lvl = parseInt(m[1], 10);
                        while (activeStack.length > 1 && activeStack[activeStack.length - 1].level >= lvl) {
                            activeStack.pop();
                        }
                        const sec = { level: lvl, nodes: [el], text: elText };
                        sections.push(sec);
                        activeStack.push(sec);
                        // Propaga il testo dell'intestazione anche ai capitoli superiori ancora aperti (es. H1 contiene H2)
                        for (let s = 1; s < activeStack.length - 1; s++) {
                            activeStack[s].nodes.push(el);
                            activeStack[s].text += ' ' + elText;
                        }
                    } else {
                        // Se il blocco è prima di qualsiasi intestazione (solo activeStack[0]), entra nella testata
                        if (activeStack.length === 1) {
                            activeStack[0].nodes.push(el);
                            activeStack[0].text += ' ' + elText;
                        } else {
                            for (let s = 1; s < activeStack.length; s++) {
                                activeStack[s].nodes.push(el);
                                activeStack[s].text += ' ' + elText;
                            }
                        }
                    }
                });

                sections.forEach(sec => {
                    if (lowerTerms.every(lt => sec.text.includes(lt))) {
                        sec.nodes.forEach(nodeEl => {
                            allowedBlocksSet.add(nodeEl);
                            const w = document.createTreeWalker(nodeEl, NodeFilter.SHOW_TEXT, null, false);
                            let tn;
                            while ((tn = w.nextNode())) allowedTextNodesSet.add(tn);
                        });
                    }
                });
            }
        }

        // Ordina dal termine più lungo al più corto per evitare che un termine breve spezzi uno più lungo.
        // Rende la regex trasparente rispetto a spazi normali (\u0020) e non-breaking spaces (\u00A0 / &nbsp;).
        const sortedTermObjs = [...termObjs].sort((a, b) => b.raw.length - a.raw.length);
        const patternParts = sortedTermObjs.map(obj =>
            obj.raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[ \u00A0]/g, '[ \\u00A0]')
        );
        const regex = new RegExp(`(${patternParts.join('|')})`, 'gi');

        // FASE 1: Fast-Path standard su singoli nodi di testo in un unico passaggio
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null, false);
        const nodesToReplace = [];

        let n;
        while ((n = walker.nextNode())) {
            if (allowedTextNodesSet && !allowedTextNodesSet.has(n)) continue;
            const parent = n.parentNode;
            const parentTag = parent ? parent.tagName.toUpperCase() : '';
            if (parentTag !== 'SCRIPT' && parentTag !== 'STYLE' && parentTag !== 'MARK' &&
                !isExcludedFromHighlight(parent)) {
                if (regex.test(n.nodeValue)) nodesToReplace.push(n);
                regex.lastIndex = 0;
            }
        }

        nodesToReplace.forEach(textNode => {
            const fragment = document.createDocumentFragment();
            const parts = textNode.nodeValue.split(regex);
            parts.forEach((part, idx) => {
                if (!part) return;
                if (idx % 2 === 1) {
                    const mark = document.createElement('mark');
                    if (isMultiTerm) {
                        const lowerPart = part.replace(/\u00A0/g, ' ').toLowerCase();
                        const matchedObj = sortedTermObjs.find(o => o.lower === lowerPart);
                        mark.className = matchedObj ? `search-highlight ${matchedObj.colorClass}` : 'search-highlight';
                    } else {
                        mark.className = 'search-highlight';
                    }
                    mark.textContent = part;
                    fragment.appendChild(mark);
                } else {
                    fragment.appendChild(document.createTextNode(part));
                }
            });
            textNode.parentNode.replaceChild(fragment, textNode);
        });

        // FASE 2: Cross-Node Boundary Matching (per parole/frasi spezzate tra tag inline, es. "<b>Van</b>illa" o "ciao <b>bello</b>")
        if (sortedTermObjs.length > 0) {
            const blockSelector = 'p, div, li, h1, h2, h3, h4, h5, h6, blockquote, td, th';
            const blocks = Array.from(root.querySelectorAll(blockSelector)).filter(b => {
                if (b.querySelector(blockSelector) || isExcludedFromHighlight(b)) return false;
                if (allowedBlocksSet) {
                    let curr = b;
                    let isAllowed = false;
                    while (curr && curr !== root) {
                        if (allowedBlocksSet.has(curr)) { isAllowed = true; break; }
                        curr = curr.parentNode;
                    }
                    if (!isAllowed) return false;
                }
                return true;
            });

            sortedTermObjs.forEach(termObj => {
                const normSearchTerm = termObj.lower;

                blocks.forEach(block => {
                    // Costruisce una mappa 1:1 tra caratteri del blocco e nodi di testo visibili ed editabili
                    const blockWalker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT, null, false);
                    const textNodesInfo = [];
                    const fullTextParts = [];
                    let currOffset = 0;
                    let tNode;

                    while ((tNode = blockWalker.nextNode())) {
                        const pNode = tNode.parentNode;
                        if (pNode && isExcludedFromHighlight(pNode)) {
                            fullTextParts.push('\uFFFC');
                            currOffset += 1;
                            continue;
                        }
                        const normalizedVal = tNode.nodeValue.replace(/\u00A0/g, ' ');
                        const len = normalizedVal.length;
                        if (pNode && pNode.tagName === 'MARK') {
                            fullTextParts.push(normalizedVal);
                            currOffset += len;
                            continue;
                        }
                        textNodesInfo.push({
                            node: tNode,
                            start: currOffset,
                            end: currOffset + len
                        });
                        fullTextParts.push(normalizedVal);
                        currOffset += len;
                    }

                    if (textNodesInfo.length === 0) return;

                    const lowerFullText = fullTextParts.join('').toLowerCase();
                    let searchIdx = lowerFullText.indexOf(normSearchTerm);

                    while (searchIdx !== -1) {
                        const matchStart = searchIdx;
                        const matchEnd = searchIdx + normSearchTerm.length;

                        const intersecting = textNodesInfo.filter(info => {
                            return info.end > matchStart && info.start < matchEnd;
                        });

                        const alreadyMarked = intersecting.some(info => info.node.parentNode && info.node.parentNode.tagName === 'MARK');

                        if (!alreadyMarked && intersecting.length > 0) {
                            intersecting.forEach(info => {
                                const node = info.node;
                                if (!node.parentNode || node.parentNode.tagName === 'MARK') return;

                                const nodeVal = node.nodeValue;
                                const localStart = Math.max(0, matchStart - info.start);
                                const localEnd = Math.min(nodeVal.length, matchEnd - info.start);

                                if (localStart < localEnd) {
                                    const beforeText = nodeVal.substring(0, localStart);
                                    const matchText = nodeVal.substring(localStart, localEnd);
                                    const afterText = nodeVal.substring(localEnd);

                                    const frag = document.createDocumentFragment();
                                    if (beforeText) frag.appendChild(document.createTextNode(beforeText));

                                    const mark = document.createElement('mark');
                                    mark.className = termObj.colorClass ? `search-highlight ${termObj.colorClass}` : 'search-highlight';
                                    mark.textContent = matchText;
                                    frag.appendChild(mark);

                                    if (afterText) frag.appendChild(document.createTextNode(afterText));

                                    node.parentNode.replaceChild(frag, node);
                                }
                            });
                        }

                        searchIdx = lowerFullText.indexOf(normSearchTerm, matchEnd);
                    }
                });
            });
        }

        return isString ? root.innerHTML : root;
    },

    cleanHighlightsBeforeSave: () => {
        const editor = document.getElementById('noteContent');
        if (editor) {
            Editor.stripTransientArtifacts(editor, { removeSearchHighlights: true, removeMarkedShadows: false });
        }
    }
});