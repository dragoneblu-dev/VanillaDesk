/**
 * editor-paste-parser.js
 * Sottomodulo di Editor.
 * Parser, convertitori di formato e acquisizione binari/RTF per la gestione dell'Incolla:
 * - Riconoscimento tabelle Excel / Google Sheets isolate (_isExcelOrSpreadsheetPaste).
 * - Generazione tabella nativa VanillaDesk da dati tabulari (_createSimpleTableFromExcel).
 * - Formattazione e strutturazione a blocchi ed elenchi annidati (con supporto a start su <ol> e preservazione dell'indentazione) di Plain Text (_formatPlainTextForHTML, _formatTextToInlineHTML).
 * - Conversione semantica elenchi Word MsoList e paragrafi lista in <ol>/<ul> gerarchici (escludendo <pre> e widget) con rimozione multi-nodo del marcatore e preservazione di start su <ol> (_convertWordListsToHTML).
 * - Acquisizione, resize/compressione WebP e salvataggio immagini su disco o IndexedDB (saveImageSource, restituendo anche width e height).
 * - Estrazione immagini esadecimali da payload RTF di Word desktop (_extractImagesFromWordRTF).
 */

Object.assign(Editor, {

    // Helper per convertire testo puro in HTML inline preservando spaziature, tab e ritorni a capo
    _formatTextToInlineHTML: (text) => {
        if (!text) return "";
        return text.replace(/&/g, '&amp;')
                   .replace(/</g, '&lt;')
                   .replace(/>/g, '&gt;')
                   .replace(/\t/g, '&nbsp;&nbsp;&nbsp;&nbsp;')
                   .replace(/ {2,}/g, (match) => '&nbsp;'.repeat(match.length))
                   .replace(/\r\n|\n|\r/g, '<br>');
    },

    // Procedura snella per acquisire, comprimere e salvare un'immagine su disco (assets/) o in IndexedDB (idb_assets)
    saveImageSource: async (source) => {
        if (!source) return null;

        try {
            let blob = null;

            if (typeof source === 'string') {
                if (source.startsWith('data:image/')) {
                    const res = await fetch(source);
                    if (res.ok) blob = await res.blob();
                } else if (source.startsWith('http://') || source.startsWith('https://')) {
                    const res = await fetch(source);
                    if (res.ok) blob = await res.blob();
                }
            } else if (source instanceof Blob) {
                blob = source;
            }

            if (!blob || !blob.type || !blob.type.startsWith('image/')) {
                return null;
            }

            return await new Promise((resolve) => {
                const reader = new FileReader();
                reader.onload = (ev) => {
                    const img = new Image();
                    img.onload = async () => {
                        const MAX_WIDTH = 1600;
                        let width = img.width;
                        let height = img.height;
                        if (width > MAX_WIDTH) {
                            height = Math.round((height * MAX_WIDTH) / width);
                            width = MAX_WIDTH;
                        }
                        const canvas = document.createElement('canvas');
                        canvas.width = width;
                        canvas.height = height;
                        const ctx = canvas.getContext('2d');
                        ctx.drawImage(img, 0, 0, width, height);

                        canvas.toBlob(async (compressedBlob) => {
                            const finalBlob = compressedBlob || blob;
                            let fileName = null;
                            let blobUrl = null;

                            // SALVATAGGIO PERSISTENTE: Sia su cartella disco (FSAA) che in IndexedDB (Browser Mode)
                            const isFSAA = AppState.assetsHandle && typeof Store !== 'undefined' && typeof Store.saveAsset === 'function';
                            const isIDB = AppState.storageMode === 'idb' && AppState.workspaceId && typeof Store !== 'undefined' && typeof Store.saveAsset === 'function';

                            if (isFSAA || isIDB) {
                                const ext = finalBlob.type === 'image/webp' ? 'webp' : 'png';
                                const file = new File([finalBlob], `img_${Date.now()}.${ext}`, { type: finalBlob.type });
                                fileName = await Store.saveAsset(file, 'img');
                                if (fileName && Editor.imageCache && Editor.imageCache[fileName]) {
                                    blobUrl = Editor.imageCache[fileName];
                                }
                                console.log(`[Image Persistence] Salvata immagine ${fileName} via ${isIDB ? 'IndexedDB' : 'Cartella Disco'}.`);
                            }

                            // Fallback per sessione temporanea in sola RAM
                            if (!fileName) {
                                fileName = 'img_' + (typeof Store !== 'undefined' ? Store.generateId() : Date.now()) + '.webp';
                                blobUrl = URL.createObjectURL(finalBlob);
                                if (!Editor.imageCache) Editor.imageCache = {};
                                Editor.imageCache[fileName] = blobUrl;
                            }

                            resolve({ fileName, blobUrl, width, height });
                        }, 'image/webp', 0.85);
                    };
                    img.onerror = () => resolve(null);
                    img.src = ev.target.result;
                };
                reader.onerror = () => resolve(null);
                reader.readAsDataURL(blob);
            });
        } catch (e) {
            console.warn("[saveImageSource] Errore elaborazione:", e);
            return null;
        }
    },

    _extractImagesFromWordRTF: (rtfText) => {
        if (!rtfText || typeof rtfText !== 'string' || !rtfText.includes('\\pict')) return [];
        const extractedBlobs = [];

        let searchIndex = 0;
        while ((searchIndex = rtfText.indexOf('\\pict', searchIndex)) !== -1) {
            let depth = 1;
            let startPos = searchIndex;
            let endPos = -1;

            let openBracePos = rtfText.lastIndexOf('{', searchIndex);
            let scanStart = openBracePos !== -1 ? openBracePos + 1 : searchIndex + 5;

            for (let i = scanStart; i < rtfText.length; i++) {
                const char = rtfText.charAt(i);
                if (char === '{') depth++;
                else if (char === '}') {
                    depth--;
                    if (depth === 0) {
                        endPos = i;
                        break;
                    }
                }
            }

            if (endPos === -1) endPos = Math.min(rtfText.length, searchIndex + 2000000);
            const pictBlock = rtfText.substring(startPos, endPos);
            searchIndex = endPos;

            const lowerPict = pictBlock.toLowerCase();
            let isPng = lowerPict.includes('pngblip') || lowerPict.includes('89504e47');
            let isJpeg = lowerPict.includes('jpegblip') || lowerPict.includes('jpgblip') || lowerPict.includes('ffd8ff');

            if (!isPng && !isJpeg) continue;

            const mimeType = isPng ? 'image/png' : 'image/jpeg';
            const magicHeader = isPng ? '89504e47' : 'ffd8ff';
            let hexStart = lowerPict.indexOf(magicHeader);

            if (hexStart === -1) {
                const matchFallback = lowerPict.match(/[\r\n\s]([0-9a-f]{32,})/i);
                if (matchFallback) {
                    hexStart = lowerPict.indexOf(matchFallback[1]);
                }
            }

            if (hexStart === -1) continue;

            const hexRaw = pictBlock.substring(hexStart);
            const cleanHex = hexRaw.replace(/[^0-9a-fA-F]/g, '');

            if (cleanHex.length >= 64) {
                try {
                    const byteLen = Math.floor(cleanHex.length / 2);
                    const bytes = new Uint8Array(byteLen);
                    for (let b = 0; b < byteLen; b++) {
                        bytes[b] = parseInt(cleanHex.substr(b * 2, 2), 16);
                    }
                    extractedBlobs.push(new Blob([bytes], { type: mimeType }));
                } catch (_) {}
            }
        }

        return extractedBlobs;
    },

    // Helper per verificare se i dati negli appunti provengono da un foglio di calcolo isolato (e non da un documento Word/Docs)
    _isExcelOrSpreadsheetPaste: (pastedHTML, pastedText) => {
        if (!pastedHTML && !pastedText) return false;

        if (pastedHTML) {
            const lowerHTML = pastedHTML.toLowerCase();
            if (!lowerHTML.includes('<table')) return false;

            try {
                const parser = new DOMParser();
                const doc = parser.parseFromString(pastedHTML, 'text/html');

                // Se sono presenti blocchi di testo strutturato (paragrafi, titoli, liste) fuori dalle tabelle,
                // si tratta di un documento Word o Google Docs e NON di una selezione di sole celle di foglio di calcolo!
                const nonTableBlocks = Array.from(doc.body.querySelectorAll('p, h1, h2, h3, h4, h5, h6, ul, ol, blockquote'))
                    .filter(el => !el.closest('table'));

                if (nonTableBlocks.length > 0) {
                    return false;
                }

                const hasExcelMeta = lowerHTML.includes('progid="excel.sheet"') || 
                                     lowerHTML.includes('progid=excel.sheet') || 
                                     lowerHTML.includes('generator" content="microsoft excel') ||
                                     lowerHTML.includes('xmlns:x="urn:schemas-microsoft-com:office:excel"') ||
                                     lowerHTML.includes('excelworkbook');

                const hasSheetsMeta = lowerHTML.includes('data-sheets-root') || 
                                      lowerHTML.includes('google-sheets-html-origin') ||
                                      lowerHTML.includes('data-sheets-value');

                if (hasExcelMeta || hasSheetsMeta) {
                    return true;
                }

                // Tabella HTML isolata accompagnata da struttura a colonne TSV (\t) in text/plain
                if (pastedText && pastedText.includes('\t')) {
                    return true;
                }
            } catch (_) {}
        }

        // Riconoscimento dati tabulari puri in text/plain (TSV senza HTML)
        if (!pastedHTML && pastedText && pastedText.includes('\t')) {
            const lines = pastedText.trim().split(/\r\n|\n|\r/);
            if (lines.length >= 1 && lines.some(l => l.includes('\t'))) {
                return true;
            }
        }

        return false;
    },

    // Genera il markup nativo di una Tabella Semplice (simple-table-wrapper) da dati Excel/Spreadsheet
    _createSimpleTableFromExcel: (pastedHTML, pastedText) => {
        const stblId = 'stbl_' + (typeof Store !== 'undefined' ? Store.generateId() : Date.now());
        let tableHTML = `<div class="adv-widget-shell simple-table-wrapper" data-widget-type="simple-table" id="${stblId}" contenteditable="false">`;
        tableHTML += `<table class="table-striped" style="width:100%; table-layout:auto;"><tbody>`;

        let rowsParsed = false;
        let totalCellCount = 0;

        // Canale A: Parsing da HTML strutturato (mantiene stili inline essenziali, link, colspan e rowspan)
        if (pastedHTML && pastedHTML.toLowerCase().includes('<table')) {
            try {
                const parser = new DOMParser();
                const doc = parser.parseFromString(pastedHTML, 'text/html');
                const srcTable = doc.querySelector('table');

                if (srcTable) {
                    const rows = Array.from(srcTable.rows);
                    if (rows.length > 0) {
                        rows.forEach((tr, rIdx) => {
                            tableHTML += '<tr>';
                            const cells = Array.from(tr.cells);
                            cells.forEach(c => {
                                totalCellCount++;
                                const tag = rIdx === 0 ? 'th' : 'td';
                                const rs = c.getAttribute('rowspan');
                                const cs = c.getAttribute('colspan');

                                let spanAttrs = '';
                                if (rs && parseInt(rs, 10) > 1) spanAttrs += ` rowspan="${parseInt(rs, 10)}"`;
                                if (cs && parseInt(cs, 10) > 1) spanAttrs += ` colspan="${parseInt(cs, 10)}"`;

                                // Sanificazione profonda immediata della singola cella tramite il motore condiviso
                                if (typeof Editor.cleanDOMTree === 'function') {
                                    Editor.cleanDOMTree(c);
                                }

                                let content = c.innerHTML;

                                // Srotola <p> e <div> interni inseriti da Excel
                                content = content.replace(/<\/?(p|div)[^>]*>/gi, '<br>');
                                content = content.replace(/(<br\s*\/?>\s*)+/gi, '<br>');
                                content = content.replace(/^<br\s*\/?>|<br\s*\/?>$/gi, '');

                                // Rimuove tag e stili spuri proprietari di Microsoft Office
                                content = content.replace(/<\/?(font|o:[a-z]+)[^>]*>/gi, '');
                                content = content.replace(/<!--[\s\S]*?-->/g, '');

                                const cleanText = content.replace(/[\u200B\uFEFF\u00A0\n\r]/g, '').trim();
                                if (!cleanText && !content.includes('<img')) {
                                    content = '<br>';
                                }

                                tableHTML += `<${tag} contenteditable="true"${spanAttrs}>${content}</${tag}>`;
                            });
                            tableHTML += '</tr>';
                        });
                        rowsParsed = true;
                    }
                }
            } catch (err) {
                console.warn("[EXCEL PASTE] Fallback su TSV:", err);
                rowsParsed = false;
            }
        }

        // Canale B: Parsing da TSV plain text (se l'HTML non è presente o non contiene una tabella valida)
        if (!rowsParsed && pastedText && pastedText.includes('\t')) {
            const lines = pastedText.trim().split(/\r\n|\n|\r/);
            lines.forEach((line, rIdx) => {
                if (!line && lines.length > 1) return;
                const cols = line.split('\t');
                const tag = rIdx === 0 ? 'th' : 'td';

                tableHTML += '<tr>';
                cols.forEach(colVal => {
                    totalCellCount++;
                    let text = colVal.trim();
                    text = text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
                    if (!text) text = '<br>';
                    tableHTML += `<${tag} contenteditable="true">${text}</${tag}>`;
                });
                tableHTML += '</tr>';
            });
            rowsParsed = true;
        }

        // Regola UX: se è stata copiata solo 1 singola cella, non creare una tabella 1x1, lascia passare il testo
        if (totalCellCount <= 1) {
            return null;
        }

        tableHTML += `</tbody></table></div><p><br></p>`;
        return rowsParsed ? tableHTML : null;
    },

    // Helper per convertire testo puro in HTML valido preservando spaziature, tab, caratteri speciali ed elenchi (anche annidati)
    _formatPlainTextForHTML: (text) => {
        if (!text) return "";
        const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

        const formatInlineSpaces = (rawSegment, preserveLeadingSpaces = false) => {
            let s = rawSegment
                .replace(/&/g, '&amp;')
                .replace(/</g, '&lt;')
                .replace(/>/g, '&gt;');
            if (preserveLeadingSpaces) {
                s = s.replace(/^ +/, (m) => '&nbsp;'.repeat(m.length));
            }
            s = s.replace(/\t/g, '&nbsp;&nbsp;&nbsp;&nbsp;')
                 .replace(/ {2,}/g, (m) => '&nbsp;'.repeat(m.length));
            return s;
        };

        // Se è testo a riga singola (senza a capo), restituisce la stringa inline senza creare blocchi
        if (!normalized.includes('\n')) {
            return formatInlineSpaces(normalized, false);
        }

        const getLineIndent = (rawLine) => {
            const m = rawLine.match(/^[ \t]*/);
            if (!m) return 0;
            let count = 0;
            for (const ch of m[0]) {
                count += (ch === '\t' ? 4 : 1);
            }
            return count;
        };

        const lines = normalized.split('\n');
        let htmlResult = '';
        const listStack = []; // Array di { type: 'ol'|'ul', indent: number, hasOpenLi: boolean }

        const closeTopList = () => {
            const closed = listStack.pop();
            if (!closed) return;
            if (closed.hasOpenLi) htmlResult += '</li>';
            htmlResult += closed.type === 'ol' ? '</ol>' : '</ul>';
        };
        const closeAllLists = () => {
            while (listStack.length > 0) closeTopList();
        };

        const olRegex = /^(\d+)[\.\)](?:\t| +)(.*)$/;
        const ulRegex = /^[-*•·](?:\t| +)(.*)$/;

        for (let i = 0; i < lines.length; i++) {
            const rawLine = lines[i];
            const indent = getLineIndent(rawLine);
            const trimmedLine = rawLine.replace(/^[ \t]+/, '');

            const olMatch = trimmedLine.match(olRegex);
            const ulMatch = !olMatch ? trimmedLine.match(ulRegex) : null;

            if (olMatch || ulMatch) {
                const type = olMatch ? 'ol' : 'ul';
                const startNum = olMatch ? (parseInt(olMatch[1], 10) || 1) : 1;
                const rawContent = olMatch ? olMatch[2] : ulMatch[1];
                const contentHtml = formatInlineSpaces(rawContent.trim(), false) || '<br>';

                while (listStack.length > 0 && listStack[listStack.length - 1].indent > indent) {
                    closeTopList();
                }

                const top = listStack[listStack.length - 1];
                if (top && top.indent === indent && top.type === type) {
                    if (top.hasOpenLi) htmlResult += '</li>';
                    htmlResult += `<li>${contentHtml}`;
                    top.hasOpenLi = true;
                } else {
                    if (top && top.indent >= indent) {
                        closeTopList();
                    }
                    const startAttr = (type === 'ol' && startNum > 1) ? ` start="${startNum}"` : '';
                    htmlResult += `<${type}${startAttr}><li>${contentHtml}`;
                    listStack.push({ type, indent, hasOpenLi: true });
                }
            } else {
                closeAllLists();

                const formattedLine = formatInlineSpaces(rawLine, true);
                if (!formattedLine || rawLine.trim() === '') {
                    htmlResult += '<p><br></p>';
                } else {
                    htmlResult += `<p>${formattedLine}</p>`;
                }
            }
        }

        closeAllLists();

        return htmlResult;
    },

    // Parser semantico per convertire strutture MsoList (Word/Office 365) e paragrafi lista in <ol>/<ul> gerarchici
    _convertWordListsToHTML: (docBody) => {
        const doc = docBody.ownerDocument;
        const allBlocks = Array.from(docBody.querySelectorAll('p, div'));
        const paragraphs = allBlocks.filter(el =>
            !el.closest('pre, .adv-widget-shell, .adv-inline-shell') &&
            !el.querySelector('p, div, ul, ol, table, h1, h2, h3, h4, h5, h6')
        );

        const parseCssLengthPx = (valStr) => {
            if (!valStr) return 0;
            const m = String(valStr).match(/([\d.]+)\s*(pt|px|em|rem|cm|mm|in)?/i);
            if (!m) return 0;
            const num = parseFloat(m[1]);
            if (isNaN(num)) return 0;
            const unit = (m[2] || 'px').toLowerCase();
            if (unit === 'pt') return num * 1.333;
            if (unit === 'em' || unit === 'rem') return num * 16;
            if (unit === 'cm') return num * 37.8;
            if (unit === 'mm') return num * 3.78;
            if (unit === 'in') return num * 96;
            return num;
        };

        const stripLeadingCharsFromElement = (el, charCount) => {
            let remaining = charCount;
            const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT, null, false);
            const textNodes = [];
            let tn;
            while ((tn = walker.nextNode())) textNodes.push(tn);

            for (const node of textNodes) {
                if (remaining <= 0) break;
                const len = node.nodeValue.length;
                if (len <= remaining) {
                    remaining -= len;
                    node.nodeValue = '';
                } else {
                    node.nodeValue = node.nodeValue.slice(remaining);
                    remaining = 0;
                }
            }

            // Rimuove eventuali span/b/i rimasti vuoti dopo aver consumato il marcatore
            el.querySelectorAll('span, b, i, u, s, font').forEach(inl => {
                if (!inl.textContent && !inl.querySelector('img, audio, svg, br')) {
                    inl.remove();
                }
            });
        };

        const listStack = []; // { el, type, indent }

        const closeAllLists = () => {
            listStack.length = 0;
        };

        paragraphs.forEach(p => {
            const rawClass = p.className || '';
            const rawStyle = p.getAttribute('style') || '';
            const msoIgnoreEl = p.querySelector('[style*="mso-list:Ignore"], [style*="mso-list: Ignore"]');
            const isMsoList = rawClass.includes('MsoList') ||
                              rawStyle.includes('mso-list') ||
                              !!rawStyle.match(/mso-list/i) ||
                              !!msoIgnoreEl;

            let fullText = p.textContent || '';
            const leadingMatch = fullText.match(/^[\s\u00A0]*/);
            const leadingLen = leadingMatch ? leadingMatch[0].length : 0;
            const trimmedText = fullText.slice(leadingLen);

            const numMatch = trimmedText.match(isMsoList ? /^(\d+|[a-zA-Z])[\.\)](?:[\t \u00A0]+)/ : /^(\d+)[\.\)](?:[\t \u00A0]+)/);
            const bulletMatch = !numMatch
                ? trimmedText.match(isMsoList ? /^[•·\uF0B7\u2022\u25E6\u25AA\u2043\u2219o§*\-](?:[\t \u00A0]+)/ : /^[-*•·\uF0B7\u2022\u25E6\u25AA\u2043\u2219](?:[\t \u00A0]+)/)
                : null;

            if (isMsoList || numMatch || bulletMatch) {
                const listType = numMatch ? 'ol' : 'ul';

                // Calcolo del livello di indentazione (Word mso-list levelN -> margin-left/padding-left -> spazi iniziali)
                let indent = 0;
                const levelMatch = rawStyle.match(/level(\d+)/i);
                if (levelMatch) {
                    indent = Math.max(0, (parseInt(levelMatch[1], 10) - 1) * 40);
                } else {
                    const mlPx = parseCssLengthPx(p.style ? p.style.marginLeft : '') + parseCssLengthPx(p.style ? p.style.paddingLeft : '');
                    if (mlPx > 0) {
                        indent = Math.round(mlPx);
                    } else if (leadingLen > 0) {
                        indent = leadingLen * 8;
                    }
                }

                let startNum = 1;
                if (numMatch) {
                    const parsed = parseInt(numMatch[1], 10);
                    if (!isNaN(parsed) && parsed > 1) startNum = parsed;
                }

                if (msoIgnoreEl) {
                    msoIgnoreEl.remove();
                    // Rimuove eventuali spazi residui subito dopo mso-list:Ignore
                    fullText = p.textContent || '';
                    const postIgnoreLead = fullText.match(/^[\s\u00A0]+/);
                    if (postIgnoreLead) {
                        stripLeadingCharsFromElement(p, postIgnoreLead[0].length);
                    }
                } else {
                    const activeMatch = numMatch || bulletMatch;
                    const charsToStrip = leadingLen + (activeMatch ? activeMatch[0].length : 0);
                    if (charsToStrip > 0) {
                        stripLeadingCharsFromElement(p, charsToStrip);
                    }
                }

                while (listStack.length > 0 && listStack[listStack.length - 1].indent > indent + 2) {
                    listStack.pop();
                }

                let top = listStack[listStack.length - 1];
                let targetListEl = null;

                if (top && Math.abs(top.indent - indent) <= 2 && top.type === listType) {
                    targetListEl = top.el;
                } else {
                    if (top && Math.abs(top.indent - indent) <= 2) {
                        listStack.pop();
                        top = listStack[listStack.length - 1];
                    }

                    targetListEl = doc.createElement(listType);
                    if (listType === 'ol' && startNum > 1) {
                        targetListEl.setAttribute('start', startNum);
                    }

                    if (top && top.el.lastElementChild && top.el.lastElementChild.tagName === 'LI') {
                        // Annida la sotto-lista dentro il <li> padre aperto
                        top.el.lastElementChild.appendChild(targetListEl);
                    } else {
                        p.parentNode.insertBefore(targetListEl, p);
                    }
                    listStack.push({ el: targetListEl, type: listType, indent });
                }

                const li = doc.createElement('li');
                while (p.firstChild) {
                    li.appendChild(p.firstChild);
                }

                if (li.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '') === '' && !li.querySelector('img, audio, input, svg')) {
                    li.innerHTML = '<br>';
                }

                targetListEl.appendChild(li);
                p.remove();
            } else {
                closeAllLists();
            }
        });
    }
});