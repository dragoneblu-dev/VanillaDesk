/**
 * events-drag-layout.js
 * Sottomodulo di EventsGlobal estratto da events-drag.js per separare la logica geometrica e DOM di rilascio:
 * - Rilevamento selezione blocchi interi su dragstart (_getSelectedWholeBlocks, incluso supporto a tag IMG diretti e colonne continue).
 * - Risoluzione bersagli laterali per auto-colonne (2 colonne ed espansione 2 -> 3) con protezione anti-duplicazione
 *   quando la sorgente è contenuta nel blocco bersaglio (es. immagine spostata da dentro un elenco o checklist accanto allo stesso elenco),
 *   risalita al contenitore radice (ul/ol/blockquote) e preservazione dei tag <a> attorno a immagini linkate.
 * - Risoluzione e rilascio verticale di blocchi interi (_resolveVerticalBlocksDropTarget, _executeBlockVerticalDrop)
 *   dentro, tra e fuori dalle colonne (indipendenti e continue) con sincronizzazione stato colonne e blocco rilascio su citazioni.
 * - Consente l'espansione 2 -> 3 colonne anche spostando l'unico elemento di una colonna sul bordo dell'altra colonna (bloccando solo l'auto-svuotamento sul bordo della stessa colonna).
 * - Rilascio inline di immagini su righe <br> dentro LI/BLOCKQUOTE/TD/TH e pulizia sicura del contenitore di origine (incluse .col-box, .adv-columns-continuous e <a> rimasti vuoti).
 * - Helper leggeri per drag & drop unificato di selezioni miste Testo + Immagine (_isImgInMultiSelection, _resolveRangeDropTarget, _executeRangeDrop).
 */

window.EventsGlobal = window.EventsGlobal || {};

Object.assign(EventsGlobal, {

    _hasVisibleBlockContent: (el) => {
        if (!el) return false;
        if (el.nodeType === 1 && el.tagName === 'IMG') return true;
        const txt = (el.textContent || '').replace(/[\u200B\uFEFF\u00A0\s]/g, '');
        if (txt.length > 0) return true;
        return !!(el.querySelector && el.querySelector('img, audio, video, iframe, input, svg, .adv-inline-shell, .adv-widget-shell'));
    },

    _blockHasContentExcluding: (block, excludedImg) => {
        if (!block) return false;
        if (!excludedImg || (block !== excludedImg && !block.contains(excludedImg))) {
            return EventsGlobal._hasVisibleBlockContent(block);
        }
        if (block === excludedImg) return false;
        const txt = (block.textContent || '').replace(/[\u200B\uFEFF\u00A0\s]/g, '');
        if (txt.length > 0) return true;
        const media = block.querySelectorAll('img, audio, video, iframe, input, svg, .adv-inline-shell, .adv-widget-shell');
        return Array.from(media).some(m => m !== excludedImg && !m.contains(excludedImg));
    },

    _getRangeHasVisibleContent: (r) => {
        if (!r) return false;
        const txt = r.toString().replace(/[\u200B\uFEFF\u00A0\s]/g, '');
        if (txt.length > 0) return true;
        const frag = r.cloneContents();
        return !!(frag && frag.querySelector && frag.querySelector('img, audio, video, iframe, svg, .adv-inline-shell'));
    },

    _isImgInMultiSelection: (imgEl, sel) => {
        if (!imgEl || !sel || sel.isCollapsed || !sel.rangeCount) return false;
        const range = sel.getRangeAt(0);
        try {
            const imgRange = document.createRange();
            imgRange.selectNode(imgEl);
            const enclosed = range.compareBoundaryPoints(Range.START_TO_START, imgRange) <= 0 &&
                             range.compareBoundaryPoints(Range.END_TO_END, imgRange) >= 0;
            if (!enclosed) return false;
            if (range.toString().replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) return true;
            const frag = range.cloneContents();
            return frag.querySelectorAll('img').length > 1 ||
                   !!frag.querySelector('audio, video, iframe, svg, hr, .adv-inline-shell, .adv-widget-shell');
        } catch (_) {
            return false;
        }
    },

    _getRangeEditableScope: (node, editorEl) => {
        const el = node && node.nodeType === 3 ? node.parentNode : node;
        if (!el || !el.closest) return null;
        if (el.closest('pre.code-content, .adv-inline-shell, .block-citation')) return null;

        const cell = el.closest('td, th');
        if (cell) return cell.closest('.simple-table-wrapper') ? cell : null;

        const protectedAncestor = el.closest(WidgetManager.blockSelector);
        if (protectedAncestor) {
            if (protectedAncestor.classList.contains('widget-type-columns')) {
                const colState = typeof ColumnManager !== 'undefined' ? ColumnManager.getState(protectedAncestor.id) : null;
                if (colState && colState.mode === 'independent') return el.closest('.col-box') || null;
                if (colState && colState.mode === 'continuous') return el.closest('.adv-columns-continuous') || null;
            }
            return null;
        }
        return editorEl && editorEl.contains(el) ? editorEl : null;
    },

    _getSelectedWholeBlocks: (range, sel, editorEl) => {
        if (!range || !sel || sel.isCollapsed || !editorEl) return null;

        const getScope = (node) => {
            const el = node.nodeType === 3 ? node.parentNode : node;
            if (!el || !el.closest) return null;
            if (el.closest('pre.code-content, .simple-table-wrapper, td, th, .adv-inline-shell')) return null;
            const protectedAncestor = el.closest(WidgetManager.blockSelector);
            if (protectedAncestor) {
                if (protectedAncestor.classList.contains('widget-type-columns')) {
                    const colState = typeof ColumnManager !== 'undefined' ? ColumnManager.getState(protectedAncestor.id) : null;
                    if (colState && colState.mode === 'independent') return el.closest('.col-box') || null;
                    if (colState && colState.mode === 'continuous') return el.closest('.adv-columns-continuous') || null;
                }
                return null;
            }
            return editorEl.contains(el) ? editorEl : null;
        };

        const startScope = getScope(range.startContainer);
        const endScope = getScope(range.endContainer);
        if (!startScope || startScope !== endScope) return null;

        const allowedTags = new Set(['P', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'UL', 'OL', 'IMG']);
        const children = Array.from(startScope.children);
        const candidates = children.filter((child, idx) => {
            if (range.startContainer === startScope && idx < range.startOffset) return false;
            if (range.endContainer === startScope && idx >= range.endOffset) return false;
            try {
                return sel.containsNode(child, true);
            } catch (_) {
                return false;
            }
        });
        if (candidates.length === 0) return null;

        // Esclude eventuale primo blocco toccato alla coda senza alcun contenuto selezionato
        while (candidates.length > 0) {
            const firstCand = candidates[0];
            if (firstCand.contains(range.startContainer)) {
                const insideFromStart = document.createRange();
                insideFromStart.setStart(range.startContainer, range.startOffset);
                insideFromStart.setEnd(firstCand, firstCand.childNodes.length);
                const hasAnyInFirst = EventsGlobal._getRangeHasVisibleContent(insideFromStart) ||
                    !!insideFromStart.cloneContents().querySelector('br');
                if (!hasAnyInFirst) {
                    candidates.shift();
                    continue;
                }
            }
            break;
        }

        // Esclude eventuale ultimo blocco toccato a offset 0 senza alcun contenuto selezionato (es. triplo click)
        while (candidates.length > 0) {
            const lastCand = candidates[candidates.length - 1];
            if (lastCand.contains(range.endContainer)) {
                const insideRange = document.createRange();
                insideRange.setStart(lastCand, 0);
                insideRange.setEnd(range.endContainer, range.endOffset);
                const hasAnyInLast = EventsGlobal._getRangeHasVisibleContent(insideRange) ||
                    !!insideRange.cloneContents().querySelector('br');
                if (!hasAnyInLast) {
                    candidates.pop();
                    continue;
                }
            }
            break;
        }

        if (candidates.length === 0) return null;

        const firstBlock = candidates[0];
        const lastBlock = candidates[candidates.length - 1];

        if (firstBlock.contains(range.startContainer)) {
            const preRange = document.createRange();
            preRange.setStart(firstBlock, 0);
            preRange.setEnd(range.startContainer, range.startOffset);
            if (EventsGlobal._getRangeHasVisibleContent(preRange)) return null;
        }

        if (lastBlock.contains(range.endContainer)) {
            const postRange = document.createRange();
            postRange.setStart(range.endContainer, range.endOffset);
            postRange.setEnd(lastBlock, lastBlock.childNodes.length);
            if (EventsGlobal._getRangeHasVisibleContent(postRange)) return null;
        }

        let hasAnyVisible = false;
        for (const blk of candidates) {
            if (!allowedTags.has(blk.tagName.toUpperCase())) return null;
            if (blk.classList.contains('adv-widget-shell') || blk.classList.contains('simple-table-wrapper')) return null;
            if (blk.querySelector && blk.querySelector('.adv-widget-shell, .simple-table-wrapper')) return null;
            if (EventsGlobal._hasVisibleBlockContent(blk)) hasAnyVisible = true;
        }

        if (!hasAnyVisible) return null;
        return { blocks: candidates, scope: startScope };
    },

    _cleanFloatStylesForColumn: (imgEl) => {
        if (!imgEl || !imgEl.style) return;
        if (imgEl.style.float) {
            imgEl.style.float = '';
            imgEl.style.margin = '';
            if (!imgEl.getAttribute('style') || imgEl.getAttribute('style').trim() === '') {
                imgEl.removeAttribute('style');
            }
        }
    },

    _isSingleImageParagraph: (el) => {
        if (!el || el.nodeType !== 1 || el.tagName !== 'P') return null;
        const imgs = el.querySelectorAll('img');
        if (imgs.length !== 1) return null;
        const txt = (el.textContent || '').replace(/[\u200B\uFEFF\u00A0\s]/g, '');
        if (txt.length > 0) return null;
        if (el.querySelector('audio, video, iframe, input, svg, .adv-inline-shell, .adv-widget-shell')) return null;
        return imgs[0];
    },

    _isSourceBoxEmptiedOnSameColBox: (colShell, targetColBox, sourceInfo) => {
        if (!colShell || !targetColBox || !sourceInfo) return false;
        let sourceColBox = null;
        if (sourceInfo.type === 'image' && sourceInfo.img) {
            sourceColBox = sourceInfo.img.closest('.col-box');
        } else if (sourceInfo.type === 'blocks' && sourceInfo.scope && sourceInfo.scope.classList && sourceInfo.scope.classList.contains('col-box')) {
            sourceColBox = sourceInfo.scope;
        }
        if (!sourceColBox || sourceColBox.closest('.widget-type-columns') !== colShell) return false;
        if (sourceColBox !== targetColBox) return false;

        if (sourceInfo.type === 'blocks') {
            const remChildren = Array.from(sourceColBox.children).filter(c => !sourceInfo.blocks.includes(c));
            return !remChildren.some(c => EventsGlobal._hasVisibleBlockContent(c));
        }

        return !EventsGlobal._blockHasContentExcluding(sourceColBox, sourceInfo.img);
    },

    _resolveDropNodeAtPoint: (clientX, clientY, fallbackTarget) => {
        if (fallbackTarget && fallbackTarget.nodeType === 1 && fallbackTarget.tagName === 'IMG') {
            return fallbackTarget;
        }
        let dropNode = null;
        if (document.caretRangeFromPoint) {
            const r = document.caretRangeFromPoint(clientX, clientY);
            if (r) dropNode = r.startContainer;
        } else if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(clientX, clientY);
            if (pos) dropNode = pos.offsetNode;
        }
        if (!dropNode) dropNode = fallbackTarget;
        if (dropNode && dropNode.nodeType === 3) dropNode = dropNode.parentNode;
        return dropNode;
    },

    _resolveSideColumnDropTarget: (e, dropNode, editorEl, sourceInfo) => {
        if (!dropNode || !dropNode.closest || typeof ColumnManager === 'undefined') return null;

        const excludedSet = new Set();
        if (sourceInfo.type === 'image' && sourceInfo.img) {
            excludedSet.add(sourceInfo.img);
            const singleImgP = sourceInfo.img.parentNode;
            if (EventsGlobal._isSingleImageParagraph(singleImgP) === sourceInfo.img) {
                excludedSet.add(singleImgP);
            }
        } else if (sourceInfo.type === 'blocks' && sourceInfo.blocks) {
            sourceInfo.blocks.forEach(b => excludedSet.add(b));
        }

        const isExcluded = (el) => {
            if (!el) return true;
            for (const ex of excludedSet) {
                if (el === ex || ex.contains(el)) return true;
                if (sourceInfo.type === 'blocks' && el.contains(ex)) return true;
            }
            return false;
        };

        // 1. Verifica se il puntatore è sopra un widget Colonne esistente
        let colShell = dropNode.closest('.widget-type-columns');
        if (!colShell && (dropNode === editorEl || dropNode.classList.contains('editor-content'))) {
            const nearRoot = EventsGlobal._findNearestRootBlockAtY(editorEl, e.clientY);
            if (nearRoot && nearRoot.classList && nearRoot.classList.contains('widget-type-columns')) {
                const nearRect = nearRoot.getBoundingClientRect();
                if (e.clientY >= nearRect.top - 8 && e.clientY <= nearRect.bottom + 8) {
                    colShell = nearRoot;
                }
            }
        }

        if (colShell) {
            const colState = ColumnManager.getState(colShell.id);
            if (!colState || colState.mode !== 'independent') return null;

            const boxes = Array.from(colShell.querySelectorAll('.col-box')).filter(b => b.closest('.widget-type-columns') === colShell);
            if (boxes.length === 0) return null;

            let colBox = dropNode.closest('.col-box');
            if (!colBox || !boxes.includes(colBox)) {
                let bestDist = Infinity;
                boxes.forEach(b => {
                    const br = b.getBoundingClientRect();
                    const d = e.clientX < br.left ? (br.left - e.clientX) : (e.clientX > br.right ? (e.clientX - br.right) : 0);
                    if (d < bestDist) {
                        bestDist = d;
                        colBox = b;
                    }
                });
            }
            if (!colBox) return null;

            const colIdx = boxes.indexOf(colBox);
            const boxRect = colBox.getBoundingClientRect();

            if (colState.columns === 2 &&
                e.clientY >= boxRect.top - 8 && e.clientY <= boxRect.bottom + 8 &&
                !EventsGlobal._isSourceBoxEmptiedOnSameColBox(colShell, colBox, sourceInfo)) {
                const sideThreshold = Math.min(36, Math.max(18, boxRect.width * 0.2));
                if (e.clientX <= boxRect.left + sideThreshold) {
                    return { kind: 'expand-col', colShell, colBox, colIdx, side: 'left', rect: boxRect };
                }
                if (e.clientX >= boxRect.right - sideThreshold) {
                    return { kind: 'expand-col', colShell, colBox, colIdx, side: 'right', rect: boxRect };
                }
            }
            return null;
        }

        // 2. Esclude altri widget protetti o tabelle semplici
        if (dropNode.closest(WidgetManager.blockSelector + ', .simple-table-wrapper, td, th')) {
            return null;
        }

        // 3. Individua il blocco standard di primo livello in #noteContent
        let targetBlock = null;
        let topContainer = null;
        let currNode = dropNode;
        while (currNode && currNode !== editorEl) {
            if (currNode.nodeType === 1 && ['UL', 'OL', 'BLOCKQUOTE'].includes(currNode.tagName) && !currNode.classList.contains('adv-widget-shell')) {
                topContainer = currNode;
            }
            currNode = currNode.parentElement;
        }

        if (topContainer) {
            targetBlock = topContainer;
        } else if (dropNode.tagName === 'IMG' && dropNode.parentNode === editorEl) {
            targetBlock = dropNode;
        } else {
            targetBlock = dropNode.closest('p, h1, h2, h3, h4, h5, h6');
            if (targetBlock && targetBlock.closest('.adv-widget-shell, .simple-table-wrapper')) {
                targetBlock = null;
            }
        }

        if (!targetBlock || targetBlock === editorEl || targetBlock.classList.contains('editor-content')) {
            const nearRoot = EventsGlobal._findNearestRootBlockAtY(editorEl, e.clientY);
            if (nearRoot) {
                const nr = nearRoot.getBoundingClientRect();
                if (e.clientY >= nr.top - 8 && e.clientY <= nr.bottom + 8) {
                    targetBlock = nearRoot;
                }
            }
        }

        if (!targetBlock || targetBlock === editorEl || isExcluded(targetBlock)) return null;
        if (targetBlock.classList.contains('adv-widget-shell') || targetBlock.classList.contains('simple-table-wrapper') || targetBlock.tagName === 'HR') {
            return null;
        }

        // Verifica che targetBlock mantenga contenuto visibile dopo l'eventuale estrazione dell'immagine sorgente
        const hasRemainingContent = sourceInfo.type === 'image'
            ? EventsGlobal._blockHasContentExcluding(targetBlock, sourceInfo.img)
            : EventsGlobal._hasVisibleBlockContent(targetBlock);
        if (!hasRemainingContent) return null;

        const singleImg = EventsGlobal._isSingleImageParagraph(targetBlock);
        const visualRect = singleImg ? singleImg.getBoundingClientRect() : targetBlock.getBoundingClientRect();

        if (!visualRect || visualRect.width === 0 || visualRect.height === 0) return null;
        if (e.clientY < visualRect.top - 8 || e.clientY > visualRect.bottom + 8) return null;

        const sideThreshold = Math.min(36, Math.max(16, visualRect.width * 0.22));
        if (e.clientX <= visualRect.left + sideThreshold) {
            return { kind: 'new-cols', targetBlock, singleImg, side: 'left', rect: visualRect };
        }
        if (e.clientX >= visualRect.right - sideThreshold) {
            return { kind: 'new-cols', targetBlock, singleImg, side: 'right', rect: visualRect };
        }

        return null;
    },

    _resolveVerticalBlocksDropTarget: (e, dropNode, editorEl, draggedBlocksData) => {
        if (!dropNode || !dropNode.closest || !draggedBlocksData || !draggedBlocksData.blocks || draggedBlocksData.blocks.length === 0) return null;
        if (dropNode.closest('.block-citation')) return null;
        const blocks = draggedBlocksData.blocks;
        if (blocks.some(b => b === dropNode || b.contains(dropNode))) return null;

        const colShell = dropNode.closest('.widget-type-columns');
        const colState = (colShell && typeof ColumnManager !== 'undefined') ? ColumnManager.getState(colShell.id) : null;
        const rawColArea = colShell && colState
            ? (colState.mode === 'independent' ? dropNode.closest('.col-box') : (colState.mode === 'continuous' ? dropNode.closest('.adv-columns-continuous') : null))
            : null;
        const targetContainer = (rawColArea && rawColArea.closest('.widget-type-columns') === colShell) ? rawColArea : editorEl;

        if (targetContainer === editorEl && !colShell) {
            const otherProtected = dropNode.closest(WidgetManager.blockSelector + ', .simple-table-wrapper');
            if (otherProtected && otherProtected.parentNode !== editorEl) return null;
        }

        let targetElement = dropNode;
        while (targetElement && targetElement.parentNode !== targetContainer) {
            targetElement = targetElement.parentNode;
        }
        if (!targetElement || targetElement.parentNode !== targetContainer) {
            targetElement = EventsGlobal._findNearestRootBlockAtY(targetContainer, e.clientY);
        }

        if (!targetElement) {
            return targetContainer !== editorEl
                ? { targetContainer, targetElement: null, insertBefore: false, rect: targetContainer.getBoundingClientRect() }
                : null;
        }
        if (blocks.includes(targetElement)) return null;

        const rect = targetElement.getBoundingClientRect();
        if (!rect || rect.height === 0) return null;
        const isTop = e.clientY < rect.top + (rect.height / 2);

        if (targetContainer === draggedBlocksData.scope &&
            ((isTop && targetElement === blocks[blocks.length - 1].nextElementSibling) ||
             (!isTop && targetElement === blocks[0].previousElementSibling))) {
            return null;
        }

        return { targetContainer, targetElement, insertBefore: isTop, rect };
    },

    _executeBlockVerticalDrop: (verticalTarget, draggedBlocksData, editorEl) => {
        if (!verticalTarget || !draggedBlocksData || !draggedBlocksData.blocks || draggedBlocksData.blocks.length === 0) return false;
        const { blocks, scope: sourceScope } = draggedBlocksData;
        const { targetContainer, targetElement, insertBefore } = verticalTarget;
        if (!targetContainer || !document.body.contains(targetContainer)) return false;
        if (blocks.some(b => !document.body.contains(b) || b.contains(targetContainer))) return false;

        const isColArea = (el) => el && el.classList && (el.classList.contains('col-box') || el.classList.contains('adv-columns-continuous'));
        const sourceColArea = isColArea(sourceScope) ? sourceScope : null;
        const sourceColShell = sourceColArea ? sourceColArea.closest('.widget-type-columns') : null;
        const targetColArea = isColArea(targetContainer) ? targetContainer : null;
        const targetColShell = targetColArea ? targetColArea.closest('.widget-type-columns') : null;

        const marker = document.createElement('span');
        marker.style.display = 'none';
        if (targetElement && targetElement.parentNode === targetContainer) {
            if (targetColArea && targetColArea.children.length === 1 && !EventsGlobal._hasVisibleBlockContent(targetElement)) {
                targetColArea.insertBefore(marker, targetElement);
                targetElement.remove();
            } else {
                targetContainer.insertBefore(marker, insertBefore ? targetElement : targetElement.nextSibling);
            }
        } else {
            if (targetColArea && !EventsGlobal._hasVisibleBlockContent(targetColArea)) targetColArea.innerHTML = '';
            targetContainer.appendChild(marker);
        }

        blocks.forEach(b => {
            if (b.parentNode) b.remove();
            if (targetColArea) {
                if (b.tagName === 'IMG') {
                    EventsGlobal._cleanFloatStylesForColumn(b);
                    const pWrap = document.createElement('p');
                    pWrap.appendChild(b);
                    marker.parentNode.insertBefore(pWrap, marker);
                    return;
                }
                b.querySelectorAll('img').forEach(im => EventsGlobal._cleanFloatStylesForColumn(im));
            }
            marker.parentNode.insertBefore(b, marker);
        });
        marker.remove();

        if (sourceColArea && document.body.contains(sourceColArea) && !Array.from(sourceColArea.children).some(c => EventsGlobal._hasVisibleBlockContent(c))) {
            sourceColArea.innerHTML = '<p><br></p>';
        } else if (sourceScope === editorEl && editorEl && editorEl.children.length === 0) {
            editorEl.innerHTML = '<p><br></p>';
        }

        if (typeof ColumnManager !== 'undefined') {
            if (sourceColShell && document.body.contains(sourceColShell)) ColumnManager.syncStateFromDOM(sourceColShell.id);
            if (targetColShell && targetColShell !== sourceColShell && document.body.contains(targetColShell)) ColumnManager.syncStateFromDOM(targetColShell.id);
        }
        return true;
    },

    _resolveRangeDropTarget: (e, editorEl, draggedRangeData) => {
        if (!draggedRangeData || !draggedRangeData.range || !editorEl) return null;
        let dropRange = null;
        if (document.caretRangeFromPoint) {
            dropRange = document.caretRangeFromPoint(e.clientX, e.clientY);
        } else if (document.caretPositionFromPoint) {
            const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
            if (pos) {
                dropRange = document.createRange();
                dropRange.setStart(pos.offsetNode, pos.offset);
                dropRange.collapse(true);
            }
        }
        if (!dropRange || !dropRange.startContainer || !editorEl.contains(dropRange.startContainer)) return null;

        const dropEl = dropRange.startContainer.nodeType === 3 ? dropRange.startContainer.parentNode : dropRange.startContainer;
        if (!dropEl || !dropEl.closest) return null;
        if (dropEl.closest('.inline-note-wrapper, .adv-bookmark-marker, .widget-title, .adv-table-title')) return null;
        if (!EventsGlobal._getRangeEditableScope(dropEl, editorEl)) return null;

        try {
            if (draggedRangeData.range.isPointInRange(dropRange.startContainer, dropRange.startOffset)) return null;
        } catch (_) {}

        let rect = dropRange.getBoundingClientRect();
        if (!rect || (rect.height === 0 && rect.top === 0 && rect.left === 0)) {
            const rects = dropRange.getClientRects ? dropRange.getClientRects() : null;
            rect = (rects && rects.length > 0) ? rects[0] : { top: dropEl.getBoundingClientRect().top, left: dropEl.getBoundingClientRect().left, height: 20 };
        }
        return { range: dropRange, rect };
    },

    _executeRangeDrop: (rangeTarget, draggedRangeData, editorEl) => {
        const { range: sourceRange, scope: sourceScope } = draggedRangeData;
        const dropRange = rangeTarget.range;
        if (!sourceScope || !document.body.contains(sourceScope)) return false;

        const touchedBlocks = Array.from(sourceScope.children).filter(child => {
            try { return sourceRange.intersectsNode(child); } catch (_) { return false; }
        });

        if (dropRange.startContainer.nodeType === 1 && ['IMG', 'BR', 'HR', 'INPUT'].includes(dropRange.startContainer.tagName)) {
            dropRange.setStartBefore(dropRange.startContainer);
            dropRange.collapse(true);
        }

        const anchor = document.createElement('span');
        anchor.style.display = 'none';
        dropRange.insertNode(anchor);

        const frag = sourceRange.extractContents();
        if (!anchor.parentNode) return false;

        const sourceColBox = (sourceScope.classList && sourceScope.classList.contains('col-box')) ? sourceScope : null;
        const sourceColShell = sourceScope.closest ? sourceScope.closest('.widget-type-columns') : null;
        const targetColArea = anchor.parentNode.closest ? anchor.parentNode.closest('.col-box, .adv-columns-continuous') : null;
        const targetColShell = anchor.parentNode.closest ? anchor.parentNode.closest('.widget-type-columns') : null;

        // Ripulisce esclusivamente i blocchi toccati dall'estrazione senza intaccare righe vuote altrui
        touchedBlocks.forEach(blk => {
            if (!document.body.contains(blk)) return;
            if (blk.querySelectorAll) {
                blk.querySelectorAll('b, i, u, s, strong, em, a, span:not(.checklist-text):not(.adv-inline-shell):not(.inline-note-data):not(.bookmark-comment-data)').forEach(inl => {
                    if (inl !== anchor && !inl.contains(anchor) && !inl.closest('.adv-inline-shell') &&
                        inl.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '') === '' &&
                        !inl.querySelector('img, audio, video, iframe, svg, br, .adv-inline-shell')) {
                        inl.remove();
                    }
                });
                if (blk.tagName === 'BLOCKQUOTE') {
                    blk.querySelectorAll('p, div, h1, h2, h3, h4, h5, h6').forEach(sub => {
                        if (!sub.contains(anchor) && !EventsGlobal._hasVisibleBlockContent(sub)) sub.remove();
                    });
                }
            }
            if (blk.classList && blk.classList.contains('adv-checklist')) {
                blk.querySelectorAll('.checklist-text').forEach(sp => {
                    if (!sp.contains(anchor) && !EventsGlobal._hasVisibleBlockContent(sp)) sp.textContent = '\u200B';
                });
            }
            if (blk.tagName === 'UL' || blk.tagName === 'OL') {
                Array.from(blk.querySelectorAll('li')).forEach(li => {
                    if (!li.contains(anchor) && !EventsGlobal._hasVisibleBlockContent(li)) li.remove();
                });
            }
            if (!blk.contains(anchor) && ['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'UL', 'OL'].includes(blk.tagName) && !EventsGlobal._hasVisibleBlockContent(blk)) {
                blk.remove();
            }
        });
        if ((sourceColBox || (sourceScope.classList && sourceScope.classList.contains('adv-columns-continuous'))) &&
            !Array.from(sourceScope.children).some(c => EventsGlobal._hasVisibleBlockContent(c) || c.contains(anchor))) {
            sourceScope.innerHTML = '<p><br></p>';
        } else if (sourceScope === editorEl && editorEl.children.length === 0) {
            editorEl.innerHTML = '<p><br></p>';
        } else if ((sourceScope.tagName === 'TD' || sourceScope.tagName === 'TH') && !EventsGlobal._hasVisibleBlockContent(sourceScope) && !sourceScope.contains(anchor)) {
            sourceScope.innerHTML = '<br>';
        }

        Array.from(frag.children).forEach(ch => {
            if (['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE'].includes(ch.tagName) && !EventsGlobal._hasVisibleBlockContent(ch)) {
                ch.remove();
            }
        });

        if (targetColArea) {
            frag.querySelectorAll('img').forEach(im => EventsGlobal._cleanFloatStylesForColumn(im));
        }

        const blockSet = new Set(['P', 'DIV', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'UL', 'OL', 'BLOCKQUOTE', 'PRE', 'TABLE', 'HR']);
        const hasBlocks = Array.from(frag.children).some(c => blockSet.has(c.tagName.toUpperCase()));
        const anchorHost = anchor.parentNode.closest ? anchor.parentNode.closest('p, h1, h2, h3, h4, h5, h6, li, td, th, blockquote') : null;
        let caretTarget = null;
        let caretUseAnchor = false;

        if (!hasBlocks) {
            if (!anchorHost || anchor.parentNode === editorEl || anchor.parentNode.classList.contains('col-box') || anchor.parentNode.classList.contains('adv-columns-continuous')) {
                const p = document.createElement('p');
                p.appendChild(frag);
                anchor.parentNode.insertBefore(p, anchor);
                caretTarget = p;
            } else {
                const host = anchor.parentNode;
                if (!EventsGlobal._hasVisibleBlockContent(host)) {
                    Array.from(host.children).forEach(ch => { if (ch.tagName === 'BR') ch.remove(); });
                }
                host.insertBefore(frag, anchor);
                caretUseAnchor = true;
            }
        } else if (anchorHost && (anchorHost.tagName === 'TD' || anchorHost.tagName === 'TH' || anchorHost.tagName === 'LI')) {
            const flat = document.createDocumentFragment();
            Array.from(frag.childNodes).forEach((n, idx) => {
                if (n.nodeType === 1 && /^(P|DIV|H[1-6])$/.test(n.tagName)) {
                    if (idx > 0) flat.appendChild(document.createElement('br'));
                    while (n.firstChild) flat.appendChild(n.firstChild);
                } else {
                    flat.appendChild(n);
                }
            });
            const host = anchor.parentNode;
            if (!EventsGlobal._hasVisibleBlockContent(host)) {
                Array.from(host.children).forEach(ch => { if (ch.tagName === 'BR') ch.remove(); });
            }
            host.insertBefore(flat, anchor);
            caretUseAnchor = true;
        } else {
            const outFrag = document.createDocumentFragment();
            let inlineBuf = [];
            let lastInserted = null;
            const flushBuf = () => {
                if (inlineBuf.length === 0) return;
                const p = document.createElement('p');
                inlineBuf.forEach(n => p.appendChild(n));
                if (EventsGlobal._hasVisibleBlockContent(p)) {
                    outFrag.appendChild(p);
                    lastInserted = p;
                }
                inlineBuf = [];
            };
            Array.from(frag.childNodes).forEach(n => {
                if (n.nodeType === 1 && blockSet.has(n.tagName.toUpperCase())) {
                    flushBuf();
                    outFrag.appendChild(n);
                    lastInserted = n;
                } else {
                    inlineBuf.push(n);
                }
            });
            flushBuf();

            const insertContainer = anchorHost ? anchorHost.parentNode : anchor.parentNode;
            let insertBeforeNode = anchorHost ? anchorHost.nextSibling : anchor;
            if (anchorHost) {
                const tailR = document.createRange();
                tailR.setStartAfter(anchor);
                tailR.setEnd(anchorHost, anchorHost.childNodes.length);
                const tail = tailR.extractContents();
                const tmpR = document.createRange();
                tmpR.selectNodeContents(tail);
                if (EventsGlobal._getRangeHasVisibleContent(tmpR)) {
                    const tailP = document.createElement('p');
                    tailP.appendChild(tail);
                    insertContainer.insertBefore(tailP, insertBeforeNode);
                    insertBeforeNode = tailP;
                }
            }
            insertContainer.insertBefore(outFrag, insertBeforeNode);
            if (anchorHost && !EventsGlobal._hasVisibleBlockContent(anchorHost)) anchorHost.remove();
            caretTarget = lastInserted;
        }

        const caretRange = document.createRange();
        let hasCaret = false;
        if (caretUseAnchor && document.body.contains(anchor)) {
            caretRange.setStartBefore(anchor);
            caretRange.collapse(true);
            hasCaret = true;
        } else if (caretTarget && document.body.contains(caretTarget)) {
            if (caretTarget.tagName === 'UL' || caretTarget.tagName === 'OL') {
                const lastLi = caretTarget.querySelector('li:last-child');
                caretTarget = (lastLi && (lastLi.querySelector('.checklist-text') || lastLi)) || caretTarget;
            }
            if (caretTarget.nodeType === 1 && ['IMG', 'HR'].includes(caretTarget.tagName)) {
                caretRange.setStartAfter(caretTarget);
            } else if (caretTarget.nodeType === 1) {
                caretRange.selectNodeContents(caretTarget);
            } else {
                caretRange.setStart(caretTarget, caretTarget.nodeValue ? caretTarget.nodeValue.length : 0);
            }
            caretRange.collapse(false);
            hasCaret = true;
        }
        if (anchor.parentNode) anchor.remove();

        if (hasCaret) {
            editorEl.focus({ preventScroll: true });
            const sel = window.getSelection();
            if (sel) {
                sel.removeAllRanges();
                sel.addRange(caretRange);
                if (typeof Editor !== 'undefined') Editor.savedRange = caretRange.cloneRange();
            }
        }

        if (typeof ColumnManager !== 'undefined') {
            if (sourceColShell && document.body.contains(sourceColShell)) ColumnManager.syncStateFromDOM(sourceColShell.id);
            if (targetColShell && targetColShell !== sourceColShell && document.body.contains(targetColShell)) ColumnManager.syncStateFromDOM(targetColShell.id);
        }
        return true;
    },

    _showVerticalDropIndicator: (sideTarget) => {
        if (!sideTarget || !sideTarget.rect) return;
        EventsGlobal._ensureDropIndicatorDirectionStyles();
        let indicator = document.getElementById('adv-drop-indicator');
        if (!indicator) {
            indicator = document.createElement('div');
            indicator.id = 'adv-drop-indicator';
            document.body.appendChild(indicator);
        }
        indicator.classList.remove('adv-drop-ind-up', 'adv-drop-ind-down');
        indicator.classList.add('adv-drop-ind-vertical');

        const rect = sideTarget.rect;
        const leftX = sideTarget.side === 'left' ? (rect.left - 3) : rect.right;
        indicator.style.top = (rect.top + window.scrollY) + 'px';
        indicator.style.left = (leftX + window.scrollX) + 'px';
        indicator.style.height = Math.max(24, rect.height) + 'px';
        indicator.style.width = '3px';
        indicator.style.display = 'block';
    },

    _executeColumnSideDrop: (sideTarget, sourceInfo, editorEl) => {
        if (!sideTarget || !sourceInfo || typeof ColumnManager === 'undefined') return false;

        let sourceHTML = '';
        let sourceColShell = null;
        let sourceColBox = null;
        let oldImgParent = null;
        let oldImgPrev = null;
        let oldImgNext = null;

        if (sourceInfo.type === 'image') {
            const imgEl = sourceInfo.img;
            if (!imgEl || !document.body.contains(imgEl)) return false;

            sourceColBox = imgEl.closest('.col-box');
            sourceColShell = imgEl.closest('.widget-type-columns');
            oldImgParent = imgEl.parentNode;
            oldImgPrev = imgEl.previousSibling;
            oldImgNext = imgEl.nextSibling;

            const cloneImg = imgEl.cloneNode(true);
            EventsGlobal._cleanFloatStylesForColumn(cloneImg);
            sourceHTML = `<p>${cloneImg.outerHTML}</p>`;
        } else if (sourceInfo.type === 'blocks') {
            const blocks = sourceInfo.blocks || [];
            if (blocks.length === 0 || blocks.some(b => !document.body.contains(b))) return false;

            sourceColBox = (sourceInfo.scope && sourceInfo.scope.classList && sourceInfo.scope.classList.contains('col-box'))
                ? sourceInfo.scope
                : null;
            sourceColShell = (sourceInfo.scope && sourceInfo.scope.closest)
                ? sourceInfo.scope.closest('.widget-type-columns')
                : null;

            sourceHTML = blocks.map(b => {
                const clone = b.cloneNode(true);
                if (typeof Editor !== 'undefined' && typeof Editor.stripTransientArtifacts === 'function' && clone.innerHTML.includes('search-highlight')) {
                    Editor.stripTransientArtifacts(clone, { removeSearchHighlights: true, removeMarkedShadows: false });
                }
                if (clone.tagName === 'IMG') {
                    EventsGlobal._cleanFloatStylesForColumn(clone);
                    return `<p>${clone.outerHTML}</p>`;
                }
                const loneImg = EventsGlobal._isSingleImageParagraph(clone);
                if (loneImg) EventsGlobal._cleanFloatStylesForColumn(loneImg);
                return clone.outerHTML;
            }).join('');
        }

        if (!sourceHTML) return false;

        const removeSourceFromOrigin = (containerBlock = null) => {
            if (sourceInfo.type === 'image') {
                sourceInfo.img.remove();
                EventsGlobal._cleanupOldImageParent(oldImgParent, oldImgPrev, oldImgNext, editorEl);

                // Se l'immagine era da sola in un <li> (o voce checklist) dentro un elenco contenitore con altre voci, rimuove il <li> rimasto vuoto
                const ownerLi = oldImgParent && oldImgParent.closest ? oldImgParent.closest('li') : null;
                if (containerBlock && ownerLi && containerBlock.contains(ownerLi)) {
                    const textScope = ownerLi.classList.contains('adv-checklist-item')
                        ? (ownerLi.querySelector(':scope > .checklist-text') || ownerLi)
                        : ownerLi;
                    const hasLiText = (textScope.textContent || '').replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0;
                    const hasLiMedia = !!textScope.querySelector('img, audio, video, iframe, input, svg, .adv-inline-shell, ul, ol');
                    if (!hasLiText && !hasLiMedia && containerBlock.querySelectorAll('li').length > 1) {
                        ownerLi.remove();
                    }
                }

                if (sourceColBox && document.body.contains(sourceColBox) && !EventsGlobal._hasVisibleBlockContent(sourceColBox)) {
                    sourceColBox.innerHTML = '<p><br></p>';
                }
            } else if (sourceInfo.type === 'blocks') {
                sourceInfo.blocks.forEach(b => {
                    if (b && b.parentNode) b.remove();
                });
                if (sourceColBox && document.body.contains(sourceColBox)) {
                    const hasAny = Array.from(sourceColBox.children).some(c => EventsGlobal._hasVisibleBlockContent(c));
                    if (!hasAny) {
                        sourceColBox.innerHTML = '<p><br></p>';
                    }
                } else if (sourceInfo.scope && sourceInfo.scope.classList && sourceInfo.scope.classList.contains('adv-columns-continuous')) {
                    if (!Array.from(sourceInfo.scope.children).some(c => EventsGlobal._hasVisibleBlockContent(c))) {
                        sourceInfo.scope.innerHTML = '<p><br></p>';
                    }
                } else if (editorEl && editorEl.children.length === 0) {
                    const emptyP = document.createElement('p');
                    emptyP.innerHTML = '<br>';
                    editorEl.appendChild(emptyP);
                }
            }

            if (sourceColShell && document.body.contains(sourceColShell) &&
                (!sideTarget.colShell || sideTarget.colShell !== sourceColShell)) {
                ColumnManager.syncStateFromDOM(sourceColShell.id);
            }
        };

        if (sideTarget.kind === 'new-cols') {
            const targetBlock = sideTarget.targetBlock;
            if (!targetBlock || !document.body.contains(targetBlock) || !targetBlock.parentNode) return false;

            const targetMarker = document.createElement('span');
            targetMarker.style.display = 'none';
            targetBlock.parentNode.insertBefore(targetMarker, targetBlock);

            // Rimuove prima la sorgente dall'origine: impedisce duplicazioni se la sorgente era dentro targetBlock
            removeSourceFromOrigin(targetBlock);

            if (!document.body.contains(targetBlock) || !EventsGlobal._hasVisibleBlockContent(targetBlock)) {
                if (targetMarker.parentNode) targetMarker.remove();
                return false;
            }

            let targetHTML = '';
            if (targetBlock.tagName === 'IMG') {
                const cloneT = targetBlock.cloneNode(true);
                EventsGlobal._cleanFloatStylesForColumn(cloneT);
                targetHTML = `<p>${cloneT.outerHTML}</p>`;
            } else if (sideTarget.singleImg && document.body.contains(sideTarget.singleImg)) {
                const cloneBlock = targetBlock.cloneNode(true);
                const innerImg = cloneBlock.querySelector('img');
                if (innerImg) EventsGlobal._cleanFloatStylesForColumn(innerImg);
                targetHTML = cloneBlock.outerHTML;
            } else {
                const cloneTarget = targetBlock.cloneNode(true);
                if (typeof Editor !== 'undefined' && typeof Editor.stripTransientArtifacts === 'function' && cloneTarget.innerHTML.includes('search-highlight')) {
                    Editor.stripTransientArtifacts(cloneTarget, { removeSearchHighlights: true, removeMarkedShadows: false });
                }
                targetHTML = cloneTarget.outerHTML;
            }

            const contents = sideTarget.side === 'left' ? [sourceHTML, targetHTML] : [targetHTML, sourceHTML];
            const { id: newColsId, wrapper: newColsWrapper } = ColumnManager.createFromContents(contents, 'independent');

            targetMarker.parentNode.replaceChild(newColsWrapper, targetMarker);
            targetBlock.remove();
            ColumnManager.render(newColsId);
            return true;
        }

        if (sideTarget.kind === 'expand-col') {
            const colShell = sideTarget.colShell;
            if (!colShell || !document.body.contains(colShell)) return false;

            ColumnManager.syncStateFromDOM(colShell.id);
            removeSourceFromOrigin(null);
            if (sourceColShell === colShell) {
                ColumnManager.syncStateFromDOM(colShell.id);
            }

            const insertIdx = sideTarget.side === 'left' ? sideTarget.colIdx : sideTarget.colIdx + 1;
            return ColumnManager.insertColumnAt(colShell.id, insertIdx, sourceHTML);
        }

        return false;
    },

    _resolveInlineDropHost: (targetElement) => {
        if (!targetElement) return null;
        if (targetElement.classList && targetElement.classList.contains('adv-checklist-item')) {
            return targetElement.querySelector(':scope > .checklist-text') || targetElement;
        }
        return targetElement;
    },

    _getInlineLineDropTarget: (host, clientY) => {
        const hostRect = host.getBoundingClientRect();
        const stopChild = Array.from(host.children).find(c =>
            ['UL', 'OL', 'TABLE', 'DIV', 'BLOCKQUOTE', 'PRE'].includes(c.tagName) &&
            !c.classList.contains('adv-inline-shell')
        ) || null;

        const isBeforeStop = (node) => {
            if (!stopChild) return true;
            return !!(node.compareDocumentPosition(stopChild) & Node.DOCUMENT_POSITION_FOLLOWING);
        };

        const brs = Array.from(host.querySelectorAll('br')).filter(br =>
            !br.closest('.adv-inline-shell, .inline-note-data, .bookmark-comment-data') &&
            isBeforeStop(br)
        );

        const hasVisibleContentInRange = (r) => {
            const txt = r.toString().replace(/[\u200B\uFEFF\u00A0\s]/g, '');
            if (txt.length > 0) return true;
            const frag = r.cloneContents();
            return !!frag.querySelector('img, audio, video, iframe, svg, .adv-inline-shell');
        };

        const endOffset = stopChild
            ? Array.prototype.indexOf.call(host.childNodes, stopChild)
            : host.childNodes.length;

        const fullRange = document.createRange();
        fullRange.setStart(host, 0);
        fullRange.setEnd(host, endOffset);

        if (brs.length <= 1 && !hasVisibleContentInRange(fullRange)) {
            return {
                mode: 'empty',
                direction: 'down',
                refBr: null,
                stopChild,
                indicatorTop: hostRect.top + 2,
                indicatorLeft: hostRect.left,
                indicatorWidth: hostRect.width
            };
        }

        const boundaries = [{ node: host, offset: 0, type: 'start', br: null }];
        brs.forEach(br => boundaries.push({ node: br, type: 'br', br }));
        boundaries.push({ node: host, offset: endOffset, type: 'end', br: null });

        const segments = [];
        for (let i = 0; i < brs.length + 1; i++) {
            const bStart = boundaries[i];
            const bEnd = boundaries[i + 1];
            const segRange = document.createRange();

            if (bStart.type === 'start') segRange.setStart(bStart.node, bStart.offset);
            else segRange.setStartAfter(bStart.br);

            if (bEnd.type === 'end') segRange.setEnd(bEnd.node, bEnd.offset);
            else segRange.setEndBefore(bEnd.br);

            const hasContent = hasVisibleContentInRange(segRange);
            let rect = segRange.getBoundingClientRect();

            if (!rect || rect.height === 0) {
                const brRef = bEnd.br || bStart.br;
                const brRect = brRef ? brRef.getBoundingClientRect() : null;
                if (brRect && (brRect.top !== 0 || brRect.bottom !== 0)) {
                    const h = brRect.height > 0 ? brRect.height : 20;
                    rect = { top: brRect.top, bottom: brRect.top + h, height: h };
                } else if (segments.length > 0) {
                    const prevSeg = segments[segments.length - 1];
                    rect = { top: prevSeg.bottom, bottom: prevSeg.bottom + 20, height: 20 };
                } else {
                    rect = { top: hostRect.top, bottom: hostRect.bottom, height: hostRect.height || 20 };
                }
            }

            segments.push({
                index: i,
                startBoundary: bStart,
                endBoundary: bEnd,
                top: rect.top,
                bottom: rect.bottom,
                hasContent
            });
        }

        // Un <br> finale privo di contenuto successivo funge da segnaposto e non costituisce una riga visibile separata
        if (segments.length >= 2 && !segments[segments.length - 1].hasContent) {
            segments.pop();
        }

        let targetSeg = segments[0];
        let minDist = Infinity;
        for (const seg of segments) {
            if (clientY >= seg.top && clientY <= seg.bottom) {
                targetSeg = seg;
                break;
            }
            const dist = clientY < seg.top ? (seg.top - clientY) : (clientY - seg.bottom);
            if (dist < minDist) {
                minDist = dist;
                targetSeg = seg;
            }
        }

        if (!targetSeg.hasContent && targetSeg.startBoundary.type === 'br') {
            return {
                mode: 'after-br',
                direction: null,
                refBr: targetSeg.startBoundary.br,
                stopChild,
                indicatorTop: targetSeg.top + Math.round((targetSeg.bottom - targetSeg.top) / 2),
                indicatorLeft: hostRect.left,
                indicatorWidth: hostRect.width
            };
        }

        const midY = targetSeg.top + ((targetSeg.bottom - targetSeg.top) / 2);
        const isTop = clientY < midY;

        if (isTop) {
            if (targetSeg.startBoundary.type === 'start') {
                return {
                    mode: 'start',
                    direction: 'down',
                    refBr: null,
                    stopChild,
                    indicatorTop: targetSeg.top,
                    indicatorLeft: hostRect.left,
                    indicatorWidth: hostRect.width
                };
            }
            return {
                mode: 'after-br',
                direction: null,
                refBr: targetSeg.startBoundary.br,
                stopChild,
                indicatorTop: targetSeg.top,
                indicatorLeft: hostRect.left,
                indicatorWidth: hostRect.width
            };
        }

        if (targetSeg.index < segments.length - 1 && targetSeg.endBoundary.type === 'br') {
            return {
                mode: 'after-br',
                direction: null,
                refBr: targetSeg.endBoundary.br,
                stopChild,
                indicatorTop: targetSeg.bottom,
                indicatorLeft: hostRect.left,
                indicatorWidth: hostRect.width
            };
        }

        return {
            mode: 'end',
            direction: 'up',
            refBr: null,
            stopChild,
            indicatorTop: targetSeg.bottom,
            indicatorLeft: hostRect.left,
            indicatorWidth: hostRect.width
        };
    },

    _findRealInlineSibling: (startNode, dir) => {
        let curr = startNode;
        while (curr) {
            if (curr.nodeType === 1 && curr.id === 'adv-img-drop-anchor') {
                curr = dir === 'prev' ? curr.previousSibling : curr.nextSibling;
                continue;
            }
            if (curr.nodeType === 3 && !curr.nodeValue.replace(/[\u200B\uFEFF\s]/g, '')) {
                curr = dir === 'prev' ? curr.previousSibling : curr.nextSibling;
                continue;
            }
            return curr;
        }
        return null;
    },

    _cleanupOldImageParent: (oldParent, oldPrev, oldNext, editorEl, skipBr = null) => {
        if (!oldParent || oldParent === editorEl) return;

        if (oldParent.tagName === 'A') {
            const aEmpty = oldParent.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length === 0 &&
                !oldParent.querySelector('img, audio, video, iframe, input, svg, .adv-inline-shell');
            if (aEmpty && oldParent.parentNode) {
                const aParent = oldParent.parentNode;
                const aPrev = oldParent.previousSibling;
                const aNext = oldParent.nextSibling;
                oldParent.remove();
                EventsGlobal._cleanupOldImageParent(aParent, aPrev, aNext, editorEl, skipBr);
                return;
            }
        }

        if (oldParent.classList && (oldParent.classList.contains('col-box') || oldParent.classList.contains('adv-columns-continuous'))) {
            if (!EventsGlobal._hasVisibleBlockContent(oldParent)) {
                oldParent.innerHTML = '<p><br></p>';
            }
            return;
        }

        if (oldParent.tagName === 'P' && (!oldParent.closest('.adv-widget-shell') || oldParent.closest('.widget-type-columns .col-box, .widget-type-columns .adv-columns-continuous'))) {
            const hasContent = oldParent.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0 ||
                               !!oldParent.querySelector('img, audio, video, iframe, input, svg, .adv-widget-shell, .adv-inline-shell');
            if (!hasContent) {
                if (oldParent.parentNode && oldParent.parentNode.children.length > 1) {
                    oldParent.remove();
                } else {
                    oldParent.innerHTML = '<br>';
                }
            }
            return;
        }

        const isInlineContainer = ['LI', 'BLOCKQUOTE', 'TD', 'TH'].includes(oldParent.tagName) ||
            (oldParent.classList && oldParent.classList.contains('checklist-text'));
        if (!isInlineContainer) return;

        const realPrev = EventsGlobal._findRealInlineSibling(oldPrev, 'prev');
        const realNext = EventsGlobal._findRealInlineSibling(oldNext, 'next');

        if (realPrev && realPrev.tagName === 'BR' && realNext && realNext.tagName === 'BR') {
            if (realPrev === skipBr && realNext !== skipBr) realNext.remove();
            else if (realNext !== skipBr || realPrev !== skipBr) realPrev.remove();
        } else if (!realPrev && realNext && realNext.tagName === 'BR' && realNext !== skipBr) {
            if (EventsGlobal._findRealInlineSibling(realNext.nextSibling, 'next')) {
                realNext.remove();
            }
        } else if (!realNext && realPrev && realPrev.tagName === 'BR' && realPrev !== skipBr) {
            if (EventsGlobal._findRealInlineSibling(realPrev.previousSibling, 'prev')) {
                realPrev.remove();
            }
        }

        const hasInlineText = oldParent.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0;
        const hasInlineMedia = !!oldParent.querySelector('img, audio, video, iframe, svg, .adv-inline-shell, ul, ol, br');
        if (!hasInlineText && !hasInlineMedia) {
            oldParent.innerHTML = '<br>';
        }
    },

    _executeInlineImageDrop: (sourceBlock, oldParent, inlineHost, dropInfo, editorEl) => {
        const anchor = document.createElement('span');
        anchor.id = 'adv-img-drop-anchor';
        anchor.style.display = 'none';

        if (dropInfo.mode === 'start' || dropInfo.mode === 'empty') {
            inlineHost.insertBefore(anchor, inlineHost.firstChild);
        } else if (dropInfo.mode === 'after-br' && dropInfo.refBr && dropInfo.refBr.parentNode) {
            // Se <br> è annidato in un tag inline (es. <a>, <b>, <span>), srotola il wrapper attorno a <br> prima di inserire l'immagine
            while (dropInfo.refBr.parentNode && dropInfo.refBr.parentNode !== inlineHost) {
                const parentInline = dropInfo.refBr.parentNode;
                const afterRange = document.createRange();
                afterRange.setStartAfter(dropInfo.refBr);
                afterRange.setEndAfter(parentInline);
                const afterFrag = afterRange.extractContents();
                if (parentInline.nextSibling) parentInline.parentNode.insertBefore(afterFrag, parentInline.nextSibling);
                else parentInline.parentNode.appendChild(afterFrag);
                parentInline.parentNode.insertBefore(dropInfo.refBr, parentInline.nextSibling);

                if (!parentInline.textContent && !parentInline.querySelector('img, audio, video, svg, br, .adv-inline-shell')) {
                    parentInline.remove();
                }
                const nextEl = dropInfo.refBr.nextSibling;
                if (nextEl && nextEl.nodeType === 1 && nextEl.tagName === parentInline.tagName && !nextEl.textContent && !nextEl.querySelector('img, audio, video, svg, br, .adv-inline-shell')) {
                    nextEl.remove();
                }
            }
            dropInfo.refBr.parentNode.insertBefore(anchor, dropInfo.refBr.nextSibling);
        } else {
            inlineHost.insertBefore(anchor, dropInfo.stopChild || null);
        }

        const prevSibOfAnchor = EventsGlobal._findRealInlineSibling(anchor.previousSibling, 'prev');
        const nextSibOfAnchor = EventsGlobal._findRealInlineSibling(anchor.nextSibling, 'next');
        const isSameSlot = (prevSibOfAnchor === sourceBlock) ||
                           (nextSibOfAnchor === sourceBlock) ||
                           (prevSibOfAnchor && prevSibOfAnchor.tagName === 'BR' && EventsGlobal._findRealInlineSibling(prevSibOfAnchor.previousSibling, 'prev') === sourceBlock) ||
                           (nextSibOfAnchor && nextSibOfAnchor.tagName === 'BR' && EventsGlobal._findRealInlineSibling(nextSibOfAnchor.nextSibling, 'next') === sourceBlock);

        if (isSameSlot) {
            anchor.remove();
            return;
        }

        const oldPrev = sourceBlock.previousSibling;
        const oldNext = sourceBlock.nextSibling;
        sourceBlock.remove();
        EventsGlobal._cleanupOldImageParent(oldParent, oldPrev, oldNext, editorEl, dropInfo.refBr);

        if (dropInfo.mode === 'empty') {
            let curr = anchor.nextSibling;
            while (curr && curr !== dropInfo.stopChild) {
                const next = curr.nextSibling;
                if ((curr.nodeType === 1 && curr.tagName === 'BR') || (curr.nodeType === 3 && !curr.nodeValue.replace(/[\u200B\uFEFF\s]/g, ''))) {
                    curr.remove();
                }
                curr = next;
            }
            anchor.parentNode.insertBefore(sourceBlock, anchor);
            anchor.remove();
            return;
        }

        const hasVisibleContentOnSide = (dir) => {
            let curr = dir === 'prev' ? anchor.previousSibling : anchor.nextSibling;
            while (curr) {
                if (dir === 'next' && curr === dropInfo.stopChild) break;
                if (curr.nodeType === 1 && curr.tagName === 'BR') break;
                if (curr.nodeType === 3 && curr.nodeValue.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) return true;
                if (curr.nodeType === 1) {
                    if (curr.matches('img, audio, video, iframe, svg, .adv-inline-shell')) return true;
                    if (curr.textContent.replace(/[\u200B\uFEFF\u00A0\s]/g, '').length > 0) return true;
                    if (curr.querySelector('img, audio, video, iframe, svg, .adv-inline-shell')) return true;
                }
                curr = dir === 'prev' ? curr.previousSibling : curr.nextSibling;
            }
            return false;
        };

        const needsBrBefore = hasVisibleContentOnSide('prev');
        const needsBrAfter = hasVisibleContentOnSide('next');

        if (needsBrBefore) {
            anchor.parentNode.insertBefore(document.createElement('br'), anchor);
        }
        anchor.parentNode.insertBefore(sourceBlock, anchor);
        if (needsBrAfter) {
            anchor.parentNode.insertBefore(document.createElement('br'), anchor);
        }
        anchor.remove();
    }
});