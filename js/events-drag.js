/**
 * events-drag.js
 * Modulo orchestratore dedicato al Drag & Drop dei blocchi e all'assistente di scorrimento (Drag Assist Engine).
 * Sottomodulo di EventsGlobal (gli helper geometrici e DOM per drop inline e auto-colonne sono in 'events-drag-layout.js').
 * FIX MACRO DRAG: Esclusa la barra dei pulsanti dallo Scudo Drag (Drag Shield)
 * per evitare la corruzione dell'evento HTML5 nativo dovuto al pointer-events: none.
 * FIX DRAG-SCROLL: Inserito "Drag Assist Engine" con calcolo matematico a 60FPS.
 * RESTORE DRAG & DROP DEI BLOCCHI: Ripristinato l'intero motore nativo di intercettazione
 * dragstart, dragenter, dragover, dragleave, dragend e drop su editorEl con posizionamento
 * dinamico di #adv-drop-indicator.
 * FEAT HORIZONTAL WHEEL SCROLL: Scorrimento orizzontale tramite Shift + Wheel su container larghi (incluse Bacheche Kanban) e mouse wheel limitata all'intestazione delle date (.adv-timeline-header-sticky) sulla Timeline.
 * FEAT GUTTER/PADDING CLICK & DBLCLICK STANDARD: Click nel padding di editorScrollContent posiziona il cursore
 * all'inizio della riga corrispondente; doppio click seleziona l'intero paragrafo/blocco.
 * FIX DRAG WIDGET / IMAGE: Blocco selezioni che intersecano widget protetti, inserimento widget consentito dentro LI/BLOCKQUOTE,
 * tracciamento diretto dell'elemento immagine duplicata, risoluzione target tra paragrafi e wrapping in <p>.
 * FEAT IMAGE DRAG GHOST & LINE SNAP: Miniatura canvas sincrona (max 104px) spostata in basso a destra del puntatore (setDragImage) e rilascio immagini in LI/BLOCKQUOTE/TD/TH vincolato ai confini di riga (<br>) con indicatore a L (└/┌) ai bordi del blocco.
 * FEAT SIDE COLUMN DROP & PADDING ROUTING: Supporto al drop laterale (immagini e blocchi interi) anche sul padding esterno di #editorScrollContent, fallback robusto su scrollArea.drop / editorEl.drop e preservazione stato su dragleave verso scrollArea.
 * FEAT VERTICAL BLOCKS IN COLUMNS: Supporto al rilascio verticale di blocchi interi selezionati (paragrafi, titoli, elenchi/checklist, citazioni) dentro, tra e fuori dalle colonne con sincronizzazione stato colonne.
 * FEAT UNIFIED SELECTION DRAG (TEXT + IMAGE): Drag & Drop coerente per selezioni miste Testo + Immagine indipendentemente dall'avvio su testo o immagine, e supporto immagini nelle colonne in flusso continuo (.adv-columns-continuous).
 * FIX BLOCKS DROP INSIDE LIST: Quando il drag di blocchi interi cade in mezzo a un elenco (<li> non sul bordo esterno e non sul checkbox o su sé stessi), riusa direttamente _resolveRangeDropTarget e _executeRangeDrop.
 */

window.EventsGlobal = window.EventsGlobal || {};

Object.assign(EventsGlobal, {
    _dragScrollTimer: null,
    _dragScrollSpeed: 0,
    _imgMouseDownSel: null,

    _setSelectionDragGhost: (e, plainText) => {
        if (!e || !e.dataTransfer || typeof e.dataTransfer.setDragImage !== 'function') return;
        const snippet = (plainText || '').replace(/\s+/g, ' ').trim();
        const label = snippet.length > 28 ? snippet.slice(0, 28) + '…' : (snippet || '2+');
        const ghost = document.createElement('div');
        ghost.style.cssText = 'position:fixed; top:-9999px; left:-9999px; padding:6px 12px; border-radius:6px; background:var(--bg-color, #fff); color:var(--text-primary, #111); border:1px solid var(--accent-color, #2563eb); box-shadow:0 4px 12px rgba(0,0,0,0.2); font-size:0.8rem; font-weight:600; display:inline-flex; align-items:center; gap:6px; white-space:nowrap; pointer-events:none; z-index:999999;';
        const imgIcon = (typeof Icons !== 'undefined' && Icons.image) ? Icons.image : '🖼️';
        const safeLabel = (typeof UI !== 'undefined' && typeof UI.escapeHTML === 'function') ? UI.escapeHTML(label) : label;
        ghost.innerHTML = `<span style="display:inline-flex; color:var(--accent-color);">${imgIcon}</span><span>${safeLabel}</span>`;
        document.body.appendChild(ghost);
        e.dataTransfer.setDragImage(ghost, -10, -10);
        setTimeout(() => { if (ghost.parentNode) ghost.remove(); }, 0);
    },

    toggleDragShield: (enable, draggedType) => {
        let shield = document.getElementById('drag-shield-style');
        if (enable) {
            if (!shield) {
                shield = document.createElement('style');
                shield.id = 'drag-shield-style';
                
                // FIX MACRO DRAG: Esclusione .widget-type-buttonbar.
                // Evita l'annullamento del drag nativo nei widget con maniglie posizionate nel body.
                shield.innerHTML = `
                    iframe, object, embed { pointer-events: none !important; }
                    .adv-widget-shell:not(.widget-type-buttonbar) .widget-body { pointer-events: none !important; }
                    .simple-table-wrapper td, .simple-table-wrapper th, .widget-type-columns .col-box { pointer-events: auto !important; }
                `;
                document.head.appendChild(shield);
            }
        } else {
            if (shield) {
                shield.remove();
            }
        }
    },

    stopDragAssist: () => {
        EventsGlobal.toggleDragShield(false, null);
        if (EventsGlobal._dragScrollTimer) {
            cancelAnimationFrame(EventsGlobal._dragScrollTimer);
            EventsGlobal._dragScrollTimer = null;
        }
    },

    hideDropIndicator: () => {
        const ind = document.getElementById('adv-drop-indicator');
        if (ind) {
            ind.classList.remove('adv-drop-ind-up', 'adv-drop-ind-down', 'adv-drop-ind-vertical');
            ind.style.height = '';
            ind.style.width = '';
            ind.style.display = 'none';
        }
    },

    _ensureDropIndicatorDirectionStyles: () => {
        if (document.getElementById('adv-drop-indicator-dir-style')) return;
        const st = document.createElement('style');
        st.id = 'adv-drop-indicator-dir-style';
        st.innerHTML = `
            #adv-drop-indicator.adv-drop-ind-up,
            #adv-drop-indicator.adv-drop-ind-down {
                height: 8px !important;
                background: transparent !important;
                box-sizing: border-box !important;
                border-left: 2px solid var(--accent-color) !important;
            }
            #adv-drop-indicator.adv-drop-ind-up {
                border-bottom: 2px solid var(--accent-color) !important;
                border-top: none !important;
            }
            #adv-drop-indicator.adv-drop-ind-down {
                border-top: 2px solid var(--accent-color) !important;
                border-bottom: none !important;
            }
            #adv-drop-indicator.adv-drop-ind-vertical {
                width: 3px !important;
                background: var(--accent-color) !important;
                border: none !important;
                border-radius: 2px !important;
                box-shadow: 0 0 6px color-mix(in srgb, var(--accent-color) 45%, transparent) !important;
            }
            #adv-drop-indicator.adv-drop-ind-up::before,
            #adv-drop-indicator.adv-drop-ind-down::before,
            #adv-drop-indicator.adv-drop-ind-vertical::before {
                display: none !important;
            }
        `;
        document.head.appendChild(st);
    },

    _updateDragScrollAssist: (clientY) => {
        const scrollContainer = document.getElementById('editorScrollContent');
        if (!scrollContainer) return;

        const rect = scrollContainer.getBoundingClientRect();
        const threshold = 100;
        const maxSpeed = 30;

        EventsGlobal._dragScrollSpeed = 0;
        if (clientY - rect.top < threshold) {
            EventsGlobal._dragScrollSpeed = -maxSpeed * (1 - (clientY - rect.top) / threshold);
        } else if (rect.bottom - clientY < threshold) {
            EventsGlobal._dragScrollSpeed = maxSpeed * (1 - (rect.bottom - clientY) / threshold);
        }

        if (EventsGlobal._dragScrollSpeed !== 0) {
            if (!EventsGlobal._dragScrollTimer) {
                const scrollLoop = () => {
                    scrollContainer.scrollTop += EventsGlobal._dragScrollSpeed;
                    EventsGlobal._dragScrollTimer = requestAnimationFrame(scrollLoop);
                };
                EventsGlobal._dragScrollTimer = requestAnimationFrame(scrollLoop);
            }
        } else if (EventsGlobal._dragScrollTimer) {
            cancelAnimationFrame(EventsGlobal._dragScrollTimer);
            EventsGlobal._dragScrollTimer = null;
        }
    },

    // Individua il blocco figlio diretto di editorEl più vicino a clientY quando dropNode cade sul contenitore radice
    _findNearestRootBlockAtY: (editorEl, clientY) => {
        if (!editorEl) return null;
        const children = Array.from(editorEl.children);
        let closestBlock = null;
        let minDist = Infinity;

        for (const child of children) {
            const r = child.getBoundingClientRect();
            if (clientY >= r.top && clientY <= r.bottom) {
                return child;
            }
            const dist = clientY < r.top ? (r.top - clientY) : (clientY - r.bottom);
            if (dist < minDist) {
                minDist = dist;
                closestBlock = child;
            }
        }
        return closestBlock;
    },

    // =========================================================================
    // HELPER GEOMETRICO GUTTER/PADDING: Individua il blocco di testo corrispondente a clientY
    // =========================================================================
    findBlockAtY: (editorEl, clientY) => {
        const children = Array.from(editorEl.children);
        if (children.length === 0) return null;

        for (const block of children) {
            const rect = block.getBoundingClientRect();
            if (clientY >= rect.top && clientY <= rect.bottom) {
                // Se è una lista (ul/ol), individua il singolo <li> all'altezza specificata
                if (block.tagName === 'UL' || block.tagName === 'OL') {
                    const lis = Array.from(block.querySelectorAll('li'));
                    for (const li of lis) {
                        const liRect = li.getBoundingClientRect();
                        if (clientY >= liRect.top && clientY <= liRect.bottom) {
                            return li;
                        }
                    }
                    return block.lastElementChild || block;
                }
                return block;
            }
        }

        // Se clientY si trova al di sopra del primo blocco
        const firstRect = children[0].getBoundingClientRect();
        if (clientY < firstRect.top) {
            return children[0];
        }

        // Se clientY si trova nello spazio vuoto sotto tutti i blocchi
        return null;
    },

    initDragAndDrop: (editorEl, scrollArea) => {
        if (scrollArea) {
            // CLICK SINGOLO NEL PADDING / MARGINE: Colloca il cursore all'inizio della riga corrispondente
            scrollArea.addEventListener('click', (e) => {
                if (e.target === scrollArea && AppState.isEditMode) {
                    const sel = window.getSelection();
                    if (!sel.isCollapsed) return;

                    const activeEl = document.activeElement;
                    if (activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
                        if (activeEl.selectionStart !== activeEl.selectionEnd) return;
                    }

                    const activeContent = document.getElementById('noteContent');
                    if (!activeContent || activeEl === document.getElementById('noteTitle')) return;

                    const targetBlock = EventsGlobal.findBlockAtY(activeContent, e.clientY);

                    if (targetBlock) {
                        // Se il blocco è un widget protetto non editabile come testo puro, non forzare la selezione
                        if (typeof WidgetManager !== 'undefined' && WidgetManager.isProtectedBlock(targetBlock) && !WidgetManager.isInsideEditableWidgetArea(targetBlock)) {
                            return;
                        }

                        let targetNodeToFocus = targetBlock;
                        if (targetBlock.classList && targetBlock.classList.contains('adv-checklist-item')) {
                            const textSpan = targetBlock.querySelector('.checklist-text');
                            if (textSpan) targetNodeToFocus = textSpan;
                        }

                        activeContent.focus();
                        const range = document.createRange();
                        range.selectNodeContents(targetNodeToFocus);
                        range.collapse(true);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    } else {
                        // Click nello spazio vuoto oltre l'ultimo blocco: colloca il cursore a fine documento
                        activeContent.focus();
                        const range = document.createRange();
                        range.selectNodeContents(activeContent);
                        range.collapse(false);
                        sel.removeAllRanges();
                        sel.addRange(range);
                    }
                }
            });

            // DOPPIO CLICK NEL PADDING / MARGINE: Seleziona l'intero paragrafo o punto elenco corrispondente
            scrollArea.addEventListener('dblclick', (e) => {
                if (e.target === scrollArea && AppState.isEditMode) {
                    const activeContent = document.getElementById('noteContent');
                    if (!activeContent) return;

                    const targetBlock = EventsGlobal.findBlockAtY(activeContent, e.clientY);
                    if (!targetBlock) return;

                    if (typeof WidgetManager !== 'undefined' && WidgetManager.isProtectedBlock(targetBlock) && !WidgetManager.isInsideEditableWidgetArea(targetBlock)) {
                        return;
                    }

                    let targetNodeToSelect = targetBlock;
                    if (targetBlock.classList && targetBlock.classList.contains('adv-checklist-item')) {
                        const textSpan = targetBlock.querySelector('.checklist-text');
                        if (textSpan) targetNodeToSelect = textSpan;
                    }

                    activeContent.focus();
                    const sel = window.getSelection();
                    const range = document.createRange();
                    range.selectNodeContents(targetNodeToSelect);
                    sel.removeAllRanges();
                    sel.addRange(range);
                }
            });

            // SUPPORTO AUTO-COLONNE SUL PADDING LATERALE ESTERNO DI scrollArea (modalità 900px)
            scrollArea.addEventListener('dragover', (e) => {
                if (editorEl.contains(e.target) || !AppState.isEditMode) return;
                const isImgDrag = AppState.draggedBlockId && AppState.draggedBlockType === 'image';
                const isBlocksDrag = !!AppState._draggedBlocksData;
                if (!isImgDrag && !isBlocksDrag) return;

                const edRect = editorEl.getBoundingClientRect();
                if (e.clientY < edRect.top || e.clientY > edRect.bottom) {
                    AppState._activeColumnSideDrop = null;
                    EventsGlobal.hideDropIndicator();
                    return;
                }

                let sourceInfo = null;
                if (isImgDrag) {
                    const srcImg = (AppState._draggedImageElement && document.body.contains(AppState._draggedImageElement))
                        ? AppState._draggedImageElement
                        : editorEl.querySelector(`img[data-image-ref="${AppState.draggedBlockId}"]`);
                    if (!srcImg) return;
                    sourceInfo = { type: 'image', img: srcImg };
                } else {
                    sourceInfo = {
                        type: 'blocks',
                        blocks: AppState._draggedBlocksData.blocks,
                        scope: AppState._draggedBlocksData.scope
                    };
                }

                const sideTarget = EventsGlobal._resolveSideColumnDropTarget(e, editorEl, editorEl, sourceInfo);
                if (sideTarget) {
                    AppState._activeColumnSideDrop = sideTarget;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    EventsGlobal._updateDragScrollAssist(e.clientY);
                    EventsGlobal._showVerticalDropIndicator(sideTarget);
                } else {
                    AppState._activeColumnSideDrop = null;
                    EventsGlobal.hideDropIndicator();
                }
            });

            scrollArea.addEventListener('dragleave', (e) => {
                if (e.target === scrollArea) {
                    const sRect = scrollArea.getBoundingClientRect();
                    const stillInside = e.clientX > sRect.left && e.clientX < sRect.right &&
                                        e.clientY > sRect.top && e.clientY < sRect.bottom;
                    if (!stillInside && (!e.relatedTarget || !scrollArea.contains(e.relatedTarget))) {
                        AppState._activeColumnSideDrop = null;
                        EventsGlobal.hideDropIndicator();
                        if (EventsGlobal._dragScrollTimer) {
                            cancelAnimationFrame(EventsGlobal._dragScrollTimer);
                            EventsGlobal._dragScrollTimer = null;
                        }
                    }
                }
            });

            scrollArea.addEventListener('drop', (e) => {
                if (editorEl.contains(e.target) || !AppState.isEditMode) return;

                const isImgDrag = AppState.draggedBlockId && AppState.draggedBlockType === 'image';
                const isBlocksDrag = !!AppState._draggedBlocksData;
                if (!isImgDrag && !isBlocksDrag) return;

                let sourceInfo = null;
                if (isImgDrag) {
                    const srcImg = (AppState._draggedImageElement && document.body.contains(AppState._draggedImageElement))
                        ? AppState._draggedImageElement
                        : editorEl.querySelector(`img[data-image-ref="${AppState.draggedBlockId}"]`);
                    if (srcImg) sourceInfo = { type: 'image', img: srcImg };
                } else {
                    sourceInfo = {
                        type: 'blocks',
                        blocks: AppState._draggedBlocksData.blocks,
                        scope: AppState._draggedBlocksData.scope
                    };
                }
                if (!sourceInfo) return;

                const sideTarget = AppState._activeColumnSideDrop ||
                    EventsGlobal._resolveSideColumnDropTarget(e, editorEl, editorEl, sourceInfo);
                if (!sideTarget) return;

                e.preventDefault();
                e.stopPropagation();

                EventsGlobal.hideDropIndicator();
                EventsGlobal.stopDragAssist();

                if (isImgDrag) {
                    if (typeof Editor !== 'undefined') Editor.saveSnapshot();
                    if (typeof ImageManager !== 'undefined') {
                        if (typeof ImageManager.hideResizerOverlay === 'function') ImageManager.hideResizerOverlay();
                        if (typeof ImageManager.hideFloatingMenu === 'function') ImageManager.hideFloatingMenu();
                    }
                }

                const ok = EventsGlobal._executeColumnSideDrop(sideTarget, sourceInfo, editorEl);

                AppState.draggedBlockId = null;
                AppState.draggedBlockType = null;
                AppState._draggedImageElement = null;
                AppState._draggedBlocksData = null;
                AppState._draggedRangeData = null;
                AppState._activeColumnSideDrop = null;
                AppState._activeBlocksAsRangeDrop = null;
                EventsGlobal._imgMouseDownSel = null;

                if (ok) {
                    if (typeof Editor !== 'undefined' && typeof Editor._ensureLastLineBreak === 'function') {
                        Editor._ensureLastLineBreak(editorEl);
                    }
                    window.getSelection().removeAllRanges();
                    setTimeout(() => {
                        if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                        if (typeof Store !== 'undefined') Store.triggerAutoSave();
                        EventsGlobal.scheduleHashtagHighlights();
                    }, 10);
                }
            });
        }

        // Salvaguarda cross-browser: memorizza l'eventuale selezione attiva se mousedown parte su un'immagine inclusa nella selezione
        editorEl.addEventListener('mousedown', (e) => {
            EventsGlobal._imgMouseDownSel = null;
            if (!AppState.isEditMode || e.button !== 0) return;
            if (e.target && e.target.tagName === 'IMG' && !e.target.closest('.block-citation')) {
                const curSel = window.getSelection();
                if (EventsGlobal._isImgInMultiSelection(e.target, curSel)) {
                    EventsGlobal._imgMouseDownSel = { img: e.target, range: curSel.getRangeAt(0).cloneRange() };
                }
            }
        }, true);

        document.addEventListener('mouseup', () => {
            EventsGlobal._imgMouseDownSel = null;
        });

        // MOTORE DI GESTIONE TRASCINAMENTO BLOCCHI NELL'EDITOR (DRAG & DROP WIDGETS)
        editorEl.addEventListener('dragstart', (e) => {
            if (!AppState.isEditMode) return;

            AppState._draggedBlocksData = null;
            AppState._draggedRangeData = null;
            AppState._activeColumnSideDrop = null;
            AppState._activeBlocksAsRangeDrop = null;

            let target = e.target;
            if (target && target.nodeType === 3) target = target.parentNode;
            if (!target || !target.closest) return;
            
            // CITAZIONI: Mai avviare un drag per nulla che si trovi in una citazione,
            // TRANNE per la maniglia di trascinamento della citazione stessa!
            if (target.closest('.block-citation') && !target.closest('.widget-drag-handle')) {
                e.preventDefault();
                return;
            }

            const thElement = target.closest('th');
            
            if (target.closest('.adv-col-resizer') || 
                target.closest('.adv-board-card') || 
                target.closest('.adv-cal-event-std, .adv-cal-event-abs') || 
               (thElement && thElement.hasAttribute('data-col')) || 
                (target.classList && (
                    target.classList.contains('table-row-trigger') || 
                    target.classList.contains('table-col-trigger') ||
                    target.classList.contains('table-move-trigger')
                ))) {
                return; 
            }
            
            const isDraggableImage = (imgEl) => {
                if (!imgEl || imgEl.tagName !== 'IMG') return false;
                return !imgEl.closest('.adv-widget-shell') || !!imgEl.closest('.simple-table-wrapper, .widget-type-columns .col-box, .widget-type-columns .adv-columns-continuous');
            };

            const startImageDrag = (imgEl) => {
                if (typeof ImageManager !== 'undefined') {
                    if (typeof ImageManager.hideResizerOverlay === 'function') ImageManager.hideResizerOverlay();
                    if (typeof ImageManager.hideFloatingMenu === 'function') ImageManager.hideFloatingMenu();
                }
                const imgRef = imgEl.getAttribute('data-image-ref');
                AppState.draggedBlockId = imgRef || ('img_dom_' + Date.now());
                AppState.draggedBlockType = 'image';
                AppState._draggedImageElement = imgEl;
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', AppState.draggedBlockId);

                if (typeof e.dataTransfer.setDragImage === 'function' && imgEl.src) {
                    const imgRect = imgEl.getBoundingClientRect();
                    const baseW = imgRect.width || imgEl.naturalWidth || 48;
                    const baseH = imgRect.height || imgEl.naturalHeight || 48;
                    const scale = Math.min(1, 104 / Math.max(baseW, baseH));
                    const thumbW = Math.max(24, Math.round(baseW * scale));
                    const thumbH = Math.max(24, Math.round(baseH * scale));

                    const ghostWrap = document.createElement('div');
                    ghostWrap.style.cssText = 'position:fixed; top:-9999px; left:-9999px; padding:14px 0 0 14px; pointer-events:none; z-index:999999; background:transparent;';

                    const thumbStyle = `display:block; width:${thumbW}px; height:${thumbH}px; border-radius:4px; border:1px solid var(--border-color); box-shadow:0 4px 12px rgba(0,0,0,0.25); background:var(--bg-color); margin:0;`;
                    let appended = false;

                    if (imgEl.complete && imgEl.naturalWidth > 0) {
                        try {
                            const canvas = document.createElement('canvas');
                            canvas.width = thumbW;
                            canvas.height = thumbH;
                            const ctx = canvas.getContext('2d');
                            if (ctx) {
                                ctx.drawImage(imgEl, 0, 0, thumbW, thumbH);
                                canvas.style.cssText = thumbStyle;
                                ghostWrap.appendChild(canvas);
                                appended = true;
                            }
                        } catch (_) {}
                    }

                    if (!appended) {
                        const thumb = document.createElement('img');
                        thumb.src = imgEl.src;
                        thumb.style.cssText = thumbStyle + ' object-fit:contain;';
                        ghostWrap.appendChild(thumb);
                    }

                    document.body.appendChild(ghostWrap);
                    e.dataTransfer.setDragImage(ghostWrap, 0, 0);
                    setTimeout(() => {
                        if (ghostWrap.parentNode) ghostWrap.remove();
                    }, 0);
                }
            };

            const sel = window.getSelection();
            const savedDownSel = EventsGlobal._imgMouseDownSel;
            EventsGlobal._imgMouseDownSel = null;
            if (savedDownSel && savedDownSel.img === target && (!sel || sel.isCollapsed) && sel) {
                try {
                    sel.removeAllRanges();
                    sel.addRange(savedDownSel.range);
                } catch (_) {}
            }

            const isMultiSelectionWithImg = isDraggableImage(target) && EventsGlobal._isImgInMultiSelection(target, sel);

            if (isDraggableImage(target) && !isMultiSelectionWithImg) {
                startImageDrag(target);
                return;
            }

            if (isMultiSelectionWithImg && typeof ImageManager !== 'undefined') {
                if (typeof ImageManager.hideResizerOverlay === 'function') ImageManager.hideResizerOverlay();
                if (typeof ImageManager.hideFloatingMenu === 'function') ImageManager.hideFloatingMenu();
            }
            
            const widgetWrapper = !isMultiSelectionWithImg
                ? target.closest(WidgetManager.blockSelector + ', .simple-table-wrapper')
                : null;
            
            if (widgetWrapper) {
                const isInsideEditableColBox = widgetWrapper.classList.contains('widget-type-columns') &&
                    !!target.closest('.col-box, .adv-columns-continuous') &&
                    !target.closest('.widget-drag-handle, .columns-drag-handle, .columns-opt-btn, .col-resizer');

                if (!isInsideEditableColBox) {
                    AppState._draggedImageElement = null;
                    AppState.draggedBlockId = widgetWrapper.id;
                    if (widgetWrapper.hasAttribute('data-widget-type')) {
                        AppState.draggedBlockType = widgetWrapper.getAttribute('data-widget-type');
                    } else if (widgetWrapper.classList.contains('adv-table-wrapper')) {
                        AppState.draggedBlockType = 'database';
                    } else if (widgetWrapper.classList.contains('adv-journal-wrapper')) {
                        AppState.draggedBlockType = 'journal';
                    } else if (widgetWrapper.classList.contains('code-wrapper')) {
                        AppState.draggedBlockType = 'code';
                    } else if (widgetWrapper.classList.contains('block-citation')) {
                        AppState.draggedBlockType = 'citation';
                    } else if (widgetWrapper.classList.contains('simple-table-wrapper')) {
                        AppState.draggedBlockType = 'simple-table';
                    }
                    
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', widgetWrapper.id);

                    // DRAG ASSIST: Attiviamo lo scudo e il motore per i widget complessi
                    EventsGlobal.toggleDragShield(true, AppState.draggedBlockType);
                    return;
                }
            }

            // GESTIONE TRASCINAMENTO TESTO SELEZIONATO (INLINE TEXT DRAG & WHOLE BLOCKS DRAG)
            // Blocca selezioni che intersecano widget protetti e gestisce eventuale immagine isolata selezionata
            if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
                const range = sel.getRangeAt(0);
                const container = range.commonAncestorContainer;
                const elementNode = container.nodeType === 3 ? container.parentNode : container;

                // Se la selezione contiene esclusivamente una singola immagine draggabile senza testo, gestiscila come drag immagine
                if (elementNode && elementNode.querySelectorAll && range.toString().trim() === '') {
                    const imgs = Array.from(elementNode.querySelectorAll('img')).filter(im => sel.containsNode(im, true) && isDraggableImage(im));
                    if (imgs.length === 1 && !EventsGlobal._isImgInMultiSelection(imgs[0], sel)) {
                        startImageDrag(imgs[0]);
                        return;
                    }
                }

                if (typeof WidgetManager !== 'undefined') {
                    const selectedProtectedNodes = elementNode.querySelectorAll ? elementNode.querySelectorAll(WidgetManager.blockSelector) : [];
                    const intersectsProtected = Array.from(selectedProtectedNodes).some(node => sel.containsNode(node, true));
                    const isInsideProtected = WidgetManager.isProtectedBlock(elementNode);

                    if (intersectsProtected || (isInsideProtected && !WidgetManager.isInsideEditableWidgetArea(elementNode))) {
                        e.preventDefault();
                        if (typeof UI !== 'undefined' && UI.showToast) {
                            UI.showToast(I18n.t('editor_alerts.cut_blocked_widgets'), "warning");
                        }
                        return;
                    }
                }

                if (typeof Editor !== 'undefined') {
                    clearTimeout(Editor.typingTimer);
                    Editor.isTyping = false;
                    if (typeof Editor.saveSnapshot === 'function') Editor.saveSnapshot(true);
                }

                const plainText = sel.toString();
                const wholeBlocks = EventsGlobal._getSelectedWholeBlocks(range, sel, editorEl);
                if (wholeBlocks && !(wholeBlocks.blocks.length === 1 && wholeBlocks.blocks[0].tagName === 'IMG')) {
                    wholeBlocks.range = range.cloneRange();
                    AppState._draggedBlocksData = wholeBlocks;
                    e.dataTransfer.effectAllowed = 'move';
                    if (isMultiSelectionWithImg) EventsGlobal._setSelectionDragGhost(e, plainText);
                } else {
                    const tempCheck = document.createElement('div');
                    tempCheck.appendChild(range.cloneContents());
                    if (isMultiSelectionWithImg || tempCheck.querySelector('img')) {
                        const startScope = EventsGlobal._getRangeEditableScope(range.startContainer, editorEl);
                        const endScope = EventsGlobal._getRangeEditableScope(range.endContainer, editorEl);
                        if (!startScope || startScope !== endScope) {
                            e.preventDefault();
                            return;
                        }
                        AppState._draggedRangeData = { range: range.cloneRange(), scope: startScope };
                        e.dataTransfer.effectAllowed = 'move';
                        if (isMultiSelectionWithImg) EventsGlobal._setSelectionDragGhost(e, plainText);
                    }
                }

                let common = range.commonAncestorContainer;
                if (common.nodeType === 3) common = common.parentNode;

                const singleBlock = common ? common.closest('li, p, h1, h2, h3, h4, h5, h6, td, th') : null;
                if (singleBlock) {
                    const tempDiv = document.createElement('div');
                    tempDiv.appendChild(range.cloneContents());

                    let cleanHtml = tempDiv.innerHTML.replace(/<\/?(ul|ol|li|p|div)[^>]*>/gi, '');

                    e.dataTransfer.setData('text/plain', plainText);
                    if (cleanHtml) {
                        e.dataTransfer.setData('text/html', cleanHtml);
                    }
                } else if (AppState._draggedBlocksData || AppState._draggedRangeData) {
                    e.dataTransfer.setData('text/plain', plainText || ' ');
                }
            }
        });

        editorEl.addEventListener('dragenter', (e) => {
            if (typeof TableManager !== 'undefined' && TableManager.Drag && TableManager.Drag.dragState) {
                if (typeof TableManager.Drag.handleDragEnter === 'function') {
                    TableManager.Drag.handleDragEnter(e);
                }
            }
        });

        editorEl.addEventListener('dragover', (e) => {
            if (typeof AdvancedTable !== 'undefined' && AdvancedTable.draggedColId) return;
            
            if (typeof TableManager !== 'undefined' && TableManager.Drag && TableManager.Drag.dragState) {
                TableManager.Drag.handleDragOver(e);
                return;
            }

            if (AppState.draggedBlockId && AppState.isEditMode) {
                e.preventDefault(); 
                e.dataTransfer.dropEffect = 'move';
                EventsGlobal._updateDragScrollAssist(e.clientY);

                let sourceBlock = null;
                if (AppState.draggedBlockType === 'image') {
                    sourceBlock = (AppState._draggedImageElement && document.body.contains(AppState._draggedImageElement))
                        ? AppState._draggedImageElement
                        : editorEl.querySelector(`img[data-image-ref="${AppState.draggedBlockId}"]`);
                } else {
                    sourceBlock = document.getElementById(AppState.draggedBlockId);
                }

                const dropNode = EventsGlobal._resolveDropNodeAtPoint(
                    e.clientX,
                    e.clientY,
                    (e.target && e.target !== sourceBlock) ? e.target : editorEl
                );
                if (!dropNode || !dropNode.closest) {
                    AppState._activeColumnSideDrop = null;
                    EventsGlobal.hideDropIndicator();
                    return;
                }

                if (!sourceBlock || dropNode === sourceBlock || sourceBlock.contains(dropNode)) {
                    AppState._activeColumnSideDrop = null;
                    EventsGlobal.hideDropIndicator();
                    return;
                }

                // Controllo drop laterale (left / right) per creazione 2 colonne o espansione 2->3 colonne con immagini
                if (AppState.draggedBlockType === 'image') {
                    const sideTarget = EventsGlobal._resolveSideColumnDropTarget(e, dropNode, editorEl, { type: 'image', img: sourceBlock });
                    if (sideTarget) {
                        AppState._activeColumnSideDrop = sideTarget;
                        EventsGlobal._showVerticalDropIndicator(sideTarget);
                        return;
                    }
                }
                AppState._activeColumnSideDrop = null;

                let protectedParent = dropNode.closest(WidgetManager.blockSelector + ', .simple-table-wrapper');
                let targetElement = null;

                // Consente il drop di immagini dentro le celle di tabella semplice e dentro le colonne (indipendenti e continue)
                if (protectedParent && protectedParent.classList.contains('simple-table-wrapper') && ['image', 'snippet'].includes(AppState.draggedBlockType)) {
                    protectedParent = null; 
                } else if (protectedParent && protectedParent.classList.contains('widget-type-columns') && AppState.draggedBlockType === 'image') {
                    const colState = typeof ColumnManager !== 'undefined' ? ColumnManager.getState(protectedParent.id) : null;
                    if (colState && ((colState.mode === 'independent' && dropNode.closest('.col-box')) ||
                                     (colState.mode === 'continuous' && dropNode.closest('.adv-columns-continuous')))) {
                        protectedParent = null;
                    }
                }

                if (protectedParent && protectedParent !== sourceBlock) {
                    if (AppState.draggedBlockType === 'image') {
                        EventsGlobal.hideDropIndicator();
                        return;
                    }
                    targetElement = protectedParent;
                } else {
                    targetElement = dropNode.closest('p, div, li, td, th, h1, h2, h3, blockquote');
                }

                if (!targetElement || targetElement === editorEl || targetElement.classList.contains('editor-content')) {
                    targetElement = EventsGlobal._findNearestRootBlockAtY(editorEl, e.clientY);
                }

                // CITAZIONI: Impedire drop dentro una citazione
                if (targetElement && targetElement.closest('.block-citation')) {
                    EventsGlobal.hideDropIndicator();
                    return;
                }

                if (targetElement && targetElement !== sourceBlock && !sourceBlock.contains(targetElement)) {
                    const rect = targetElement.getBoundingClientRect();
                    const isTop = e.clientY < rect.top + (rect.height / 2);

                    let indicator = document.getElementById('adv-drop-indicator');
                    if (!indicator) {
                        indicator = document.createElement('div');
                        indicator.id = 'adv-drop-indicator';
                        document.body.appendChild(indicator);
                    }
                    indicator.classList.remove('adv-drop-ind-vertical');
                    indicator.style.height = '';

                    if ((targetElement.classList.contains('col-box') || targetElement.classList.contains('adv-columns-continuous')) && AppState.draggedBlockType === 'image') {
                        indicator.classList.remove('adv-drop-ind-up', 'adv-drop-ind-down');
                        const topPos = isTop ? rect.top + 4 : rect.bottom - 4;
                        indicator.style.top = (topPos + window.scrollY - 1) + 'px';
                        indicator.style.left = (rect.left + window.scrollX) + 'px';
                        indicator.style.width = rect.width + 'px';
                    } else {
                        const tag = targetElement.tagName.toUpperCase();
                        if (AppState.draggedBlockType === 'image' && ['LI', 'BLOCKQUOTE', 'TD', 'TH'].includes(tag) && !targetElement.classList.contains('adv-columns-container-wrap') && !targetElement.classList.contains('block-citation')) {
                             EventsGlobal._ensureDropIndicatorDirectionStyles();
                             const inlineHost = EventsGlobal._resolveInlineDropHost(targetElement);
                             const dropInfo = EventsGlobal._getInlineLineDropTarget(inlineHost, e.clientY);
                             indicator.classList.remove('adv-drop-ind-up', 'adv-drop-ind-down');
                             if (dropInfo.direction === 'up') {
                                 indicator.classList.add('adv-drop-ind-up');
                                 indicator.style.top = (dropInfo.indicatorTop + window.scrollY - 7) + 'px';
                             } else if (dropInfo.direction === 'down') {
                                 indicator.classList.add('adv-drop-ind-down');
                                 indicator.style.top = (dropInfo.indicatorTop + window.scrollY - 1) + 'px';
                             } else {
                                 indicator.style.top = (dropInfo.indicatorTop + window.scrollY - 1) + 'px';
                             }
                             indicator.style.left = (dropInfo.indicatorLeft + window.scrollX) + 'px';
                             indicator.style.width = dropInfo.indicatorWidth + 'px';
                        } else if (['LI', 'BLOCKQUOTE'].includes(tag) && !targetElement.classList.contains('adv-columns-container-wrap') && !targetElement.classList.contains('block-citation')) {
                             indicator.classList.remove('adv-drop-ind-up', 'adv-drop-ind-down');
                             indicator.style.top = (rect.bottom + window.scrollY - 2) + 'px';
                             indicator.style.left = (rect.left + window.scrollX) + 'px';
                             indicator.style.width = rect.width + 'px';
                        } else {
                             indicator.classList.remove('adv-drop-ind-up', 'adv-drop-ind-down');
                             const topPos = isTop ? rect.top : rect.bottom;
                             indicator.style.top = (topPos + window.scrollY - 1) + 'px';
                             indicator.style.left = (rect.left + window.scrollX) + 'px';
                             indicator.style.width = rect.width + 'px';
                        }
                    }

                    indicator.style.display = 'block';
                } else {
                    EventsGlobal.hideDropIndicator();
                }
                return;
            }

            // DRAG DI UNO O PIU' PARAGRAFI/BLOCCHI INTERI: indicatore laterale (colonne), interno (in mezzo agli elenchi) o verticale (dentro/tra/fuori colonne)
            if (AppState._draggedBlocksData && AppState.isEditMode) {
                const dropNode = EventsGlobal._resolveDropNodeAtPoint(e.clientX, e.clientY, e.target);
                const sideTarget = dropNode
                    ? EventsGlobal._resolveSideColumnDropTarget(e, dropNode, editorEl, {
                        type: 'blocks',
                        blocks: AppState._draggedBlocksData.blocks,
                        scope: AppState._draggedBlocksData.scope
                    })
                    : null;

                if (sideTarget) {
                    AppState._activeColumnSideDrop = sideTarget;
                    AppState._activeBlocksAsRangeDrop = null;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    EventsGlobal._updateDragScrollAssist(e.clientY);
                    EventsGlobal._showVerticalDropIndicator(sideTarget);
                    return;
                }
                AppState._activeColumnSideDrop = null;

                // Se il puntatore è dentro un elenco (<li> non sul bordo esterno, non su checkbox e non su sé stessi), riusa _resolveRangeDropTarget
                const hoverLi = dropNode && dropNode.closest && !dropNode.closest('input, .adv-checklist-cb') ? dropNode.closest('li') : null;
                const isSelfTarget = hoverLi && AppState._draggedBlocksData.blocks.some(b => b === hoverLi || b.contains(hoverLi));
                const hoverList = hoverLi && !isSelfTarget && !hoverLi.closest('.adv-journal-wrapper, .block-citation') ? hoverLi.parentNode : null;
                if (hoverList && (hoverList.tagName === 'UL' || hoverList.tagName === 'OL') && AppState._draggedBlocksData.range) {
                    const liRect = hoverLi.getBoundingClientRect();
                    const isTop = e.clientY < liRect.top + (liRect.height / 2);
                    const isListEdge = (isTop && !hoverLi.previousElementSibling) || (!isTop && !hoverLi.nextElementSibling);
                    if (!isListEdge) {
                        const rangeTarget = EventsGlobal._resolveRangeDropTarget(e, editorEl, AppState._draggedBlocksData);
                        if (rangeTarget) {
                            AppState._activeBlocksAsRangeDrop = rangeTarget;
                            e.preventDefault();
                            e.dataTransfer.dropEffect = 'move';
                            EventsGlobal._updateDragScrollAssist(e.clientY);
                            EventsGlobal._showVerticalDropIndicator({
                                side: 'left',
                                rect: { top: rangeTarget.rect.top, left: rangeTarget.rect.left + 2, height: Math.max(16, Math.min(36, rangeTarget.rect.height || 20)) }
                            });
                            return;
                        }
                    }
                }
                AppState._activeBlocksAsRangeDrop = null;

                const verticalTarget = dropNode
                    ? EventsGlobal._resolveVerticalBlocksDropTarget(e, dropNode, editorEl, AppState._draggedBlocksData)
                    : null;

                if (verticalTarget) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    EventsGlobal._updateDragScrollAssist(e.clientY);
                    let indicator = document.getElementById('adv-drop-indicator');
                    if (!indicator) {
                        indicator = document.createElement('div');
                        indicator.id = 'adv-drop-indicator';
                        document.body.appendChild(indicator);
                    }
                    indicator.classList.remove('adv-drop-ind-vertical', 'adv-drop-ind-up', 'adv-drop-ind-down');
                    indicator.style.height = '';
                    const topPos = verticalTarget.insertBefore ? verticalTarget.rect.top : verticalTarget.rect.bottom;
                    indicator.style.top = (topPos + window.scrollY - 1) + 'px';
                    indicator.style.left = (verticalTarget.rect.left + window.scrollX) + 'px';
                    indicator.style.width = verticalTarget.rect.width + 'px';
                    indicator.style.display = 'block';
                } else {
                    EventsGlobal.hideDropIndicator();
                    if (EventsGlobal._dragScrollTimer) {
                        cancelAnimationFrame(EventsGlobal._dragScrollTimer);
                        EventsGlobal._dragScrollTimer = null;
                    }
                }
                return;
            }

            if (AppState._draggedRangeData && AppState.isEditMode) {
                const rangeTarget = EventsGlobal._resolveRangeDropTarget(e, editorEl, AppState._draggedRangeData);
                if (rangeTarget) {
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    EventsGlobal._updateDragScrollAssist(e.clientY);
                    EventsGlobal._showVerticalDropIndicator({
                        side: 'left',
                        rect: { top: rangeTarget.rect.top, left: rangeTarget.rect.left + 2, height: Math.max(16, Math.min(36, rangeTarget.rect.height || 20)) }
                    });
                } else {
                    EventsGlobal.hideDropIndicator();
                    if (EventsGlobal._dragScrollTimer) {
                        cancelAnimationFrame(EventsGlobal._dragScrollTimer);
                        EventsGlobal._dragScrollTimer = null;
                    }
                }
            }
        });

        editorEl.addEventListener('dragleave', (e) => {
            if (typeof AdvancedTable !== 'undefined' && AdvancedTable.draggedColId) return;
            
            if (typeof TableManager !== 'undefined' && TableManager.Drag && TableManager.Drag.dragState) {
                const ind = document.getElementById('adv-table-drop-indicator');
                if (ind) ind.style.display = 'none';
                return;
            }

            if (AppState.draggedBlockId || AppState._draggedBlocksData || AppState._draggedRangeData) {
                if (scrollArea && !AppState._draggedRangeData) {
                    if (e.relatedTarget === scrollArea) return;
                    const sRect = scrollArea.getBoundingClientRect();
                    if (e.clientX > sRect.left && e.clientX < sRect.right &&
                        e.clientY > sRect.top && e.clientY < sRect.bottom) {
                        return;
                    }
                }
                const rect = editorEl.getBoundingClientRect();
                if (e.clientX <= rect.left || e.clientX >= rect.right || e.clientY <= rect.top || e.clientY >= rect.bottom) {
                    AppState._activeColumnSideDrop = null;
                    AppState._activeBlocksAsRangeDrop = null;
                    EventsGlobal.hideDropIndicator();
                    // Interrompiamo lo scroll forzato se il mouse esce fisicamente dall'editor
                    if (EventsGlobal._dragScrollTimer) {
                        cancelAnimationFrame(EventsGlobal._dragScrollTimer);
                        EventsGlobal._dragScrollTimer = null;
                    }
                }
            }
        });

        editorEl.addEventListener('dragend', (e) => {
            if (typeof AdvancedTable !== 'undefined' && AdvancedTable.draggedColId) {
                AdvancedTable.draggedColId = null;
                document.querySelectorAll('th').forEach(th => { th.style.opacity = '1'; th.style.borderLeft = ''; });
                return;
            }

            EventsGlobal.hideDropIndicator();
            AppState.draggedBlockId = null;
            AppState.draggedBlockType = null;
            AppState._draggedImageElement = null;
            AppState._draggedBlocksData = null;
            AppState._draggedRangeData = null;
            AppState._activeColumnSideDrop = null;
            AppState._activeBlocksAsRangeDrop = null;
            EventsGlobal._imgMouseDownSel = null;
            document.querySelectorAll('.node-content').forEach(el => { el.classList.remove('drag-top', 'drag-bottom', 'drag-middle'); }); 
            const tc = document.getElementById('treeContainer');
            if (tc) tc.classList.remove('drag-over-root'); 
            
            // DRAG ASSIST: Rimuove lo scudo e ferma lo scorrimento
            EventsGlobal.stopDragAssist();
        });

        editorEl.addEventListener('drop', (e) => {
            if (typeof AdvancedTable !== 'undefined' && AdvancedTable.draggedColId) {
                AdvancedTable.draggedColId = null;
                return;
            }
            
            if (typeof TableManager !== 'undefined' && TableManager.Drag && TableManager.Drag.dragState) {
                TableManager.Drag.handleDrop(e);
                return;
            }

            // Ignora rilasci provenienti da un trascinamento interno delle schede Kanban
            if (typeof AdvancedBoard !== 'undefined' && AdvancedBoard.draggedCardRowId) {
                e.preventDefault();
                e.stopPropagation();
                return;
            }

            EventsGlobal.hideDropIndicator();
            
            if (AppState.draggedBlockId && AppState.isEditMode) {
                e.preventDefault(); 
                e.stopPropagation();

                const blockId = AppState.draggedBlockId;
                const draggedType = AppState.draggedBlockType;
                const activeSideDrop = AppState._activeColumnSideDrop;
                AppState._activeColumnSideDrop = null;

                // DRAG ASSIST: Arresto Immediato del motore prima dei calcoli di rilascio
                EventsGlobal.stopDragAssist();

                let target = e.target;
                if (target && target.nodeType === 3) target = target.parentNode;
                if (!target || !target.closest) {
                    AppState.draggedBlockId = null;
                    AppState.draggedBlockType = null;
                    AppState._draggedImageElement = null;
                    return;
                }

                // CITAZIONI: Rilascio bloccato
                if (target.closest('.block-citation')) {
                    AppState.draggedBlockId = null;
                    AppState.draggedBlockType = null;
                    AppState._draggedImageElement = null;
                    if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(I18n.t('citation.block_insert_error'), "warning");
                    return;
                }

                let sourceBlock = null;

                if (draggedType === 'image') {
                    sourceBlock = (AppState._draggedImageElement && document.body.contains(AppState._draggedImageElement))
                        ? AppState._draggedImageElement
                        : editorEl.querySelector(`img[data-image-ref="${blockId}"]`);
                } else {
                    sourceBlock = document.getElementById(blockId);
                }

                if (!sourceBlock) {
                    AppState.draggedBlockId = null;
                    AppState.draggedBlockType = null;
                    AppState._draggedImageElement = null;
                    return;
                }

                let dropNode = null;
                let range = null;
                
                if (document.caretRangeFromPoint) {
                    range = document.caretRangeFromPoint(e.clientX, e.clientY);
                    if (range) dropNode = range.startContainer;
                } else if (document.caretPositionFromPoint) {
                    const pos = document.caretPositionFromPoint(e.clientX, e.clientY);
                    if (pos) {
                        dropNode = pos.offsetNode;
                        range = document.createRange();
                        range.setStart(pos.offsetNode, pos.offset);
                        range.collapse(true);
                    }
                }

                if (target.tagName === 'IMG' && target !== sourceBlock && !sourceBlock.contains(target)) {
                    dropNode = target;
                }
                if (!dropNode) dropNode = (target !== sourceBlock) ? target : editorEl;
                if (dropNode && dropNode.nodeType === 3) dropNode = dropNode.parentNode;

                // RILASCIO LATERALE IMMAGINE SU TESTO, LISTA, IMMAGINE O 2 COLONNE -> AUTO-COLONNE
                if (draggedType === 'image') {
                    const sideTarget = activeSideDrop || (dropNode
                        ? EventsGlobal._resolveSideColumnDropTarget(e, dropNode, editorEl, { type: 'image', img: sourceBlock })
                        : null);

                    if (sideTarget) {
                        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
                        if (typeof ImageManager !== 'undefined') {
                            if (typeof ImageManager.hideResizerOverlay === 'function') ImageManager.hideResizerOverlay();
                            if (typeof ImageManager.hideFloatingMenu === 'function') ImageManager.hideFloatingMenu();
                        }

                        EventsGlobal._executeColumnSideDrop(sideTarget, { type: 'image', img: sourceBlock }, editorEl);

                        if (typeof Editor !== 'undefined' && typeof Editor._ensureLastLineBreak === 'function') {
                            Editor._ensureLastLineBreak(editorEl);
                        }

                        window.getSelection().removeAllRanges();
                        AppState.draggedBlockId = null;
                        AppState.draggedBlockType = null;
                        AppState._draggedImageElement = null;

                        setTimeout(() => {
                            if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                            if (typeof Store !== 'undefined') Store.triggerAutoSave();
                            EventsGlobal.scheduleHashtagHighlights();
                        }, 10);
                        return;
                    }
                }

                if (dropNode === sourceBlock || sourceBlock.contains(dropNode)) {
                    AppState.draggedBlockId = null;
                    AppState.draggedBlockType = null;
                    AppState._draggedImageElement = null;
                    return;
                }

                let protectedParent = dropNode && dropNode.closest ? dropNode.closest(WidgetManager.blockSelector + ', .simple-table-wrapper') : null;
                let targetElement = null;
                let isDropInsideColumnArea = false;

                // DRAG & DROP: Ignora lo scudo se rilasciamo l'immagine in una tabella semplice o dentro colonne (indipendenti/continue)
                if (protectedParent && protectedParent.classList.contains('simple-table-wrapper') && ['image', 'snippet'].includes(draggedType)) {
                    protectedParent = null; 
                } else if (protectedParent && protectedParent.classList.contains('widget-type-columns') && draggedType === 'image') {
                    const colState = typeof ColumnManager !== 'undefined' ? ColumnManager.getState(protectedParent.id) : null;
                    if (colState && ((colState.mode === 'independent' && dropNode.closest('.col-box')) ||
                                     (colState.mode === 'continuous' && dropNode.closest('.adv-columns-continuous')))) {
                        protectedParent = null;
                        isDropInsideColumnArea = true;
                    }
                }

                if (protectedParent && draggedType === 'image') {
                    UI.showToast(I18n.t('events_drag.toast_image_in_widget_blocked'), "warning");
                    AppState.draggedBlockId = null;
                    AppState.draggedBlockType = null;
                    AppState._draggedImageElement = null;
                    return;
                }
                
                if (typeof Editor !== 'undefined') Editor.saveSnapshot();

                if (draggedType === 'image' && typeof ImageManager !== 'undefined') {
                    if (typeof ImageManager.hideResizerOverlay === 'function') ImageManager.hideResizerOverlay();
                    if (typeof ImageManager.hideFloatingMenu === 'function') ImageManager.hideFloatingMenu();
                }

                const oldParent = sourceBlock.parentNode;
                const oldPrevSib = draggedType === 'image' ? sourceBlock.previousSibling : null;
                const oldNextSib = draggedType === 'image' ? sourceBlock.nextSibling : null;
                const oldColShell = (draggedType === 'image' && oldParent && oldParent.closest)
                    ? oldParent.closest('.widget-type-columns')
                    : null;
                let inlineDropHandled = false;

                if (protectedParent && protectedParent !== sourceBlock) {
                    const rect = protectedParent.getBoundingClientRect();
                    if (e.clientY < rect.top + (rect.height / 2)) {
                        protectedParent.parentNode.insertBefore(sourceBlock, protectedParent);
                    } else {
                        protectedParent.parentNode.insertBefore(sourceBlock, protectedParent.nextSibling);
                    }
                } 
                else {
                    let targetBlock = dropNode.nodeType === 3 ? dropNode.parentNode : dropNode;
                    targetElement = targetBlock.closest('p, div, li, td, th, h1, h2, h3, blockquote');

                    if (!targetElement || targetElement === editorEl || targetElement.classList.contains('editor-content')) {
                        targetElement = EventsGlobal._findNearestRootBlockAtY(editorEl, e.clientY);
                    }

                    if (targetElement && targetElement.id !== 'noteContent' && !targetElement.classList.contains('editor-content')) {
                        const tag = targetElement.tagName.toUpperCase();
                        const isTargetColArea = targetElement.classList.contains('col-box') || targetElement.classList.contains('adv-columns-continuous');
                        const isParentColArea = targetElement.parentNode && targetElement.parentNode.classList &&
                            (targetElement.parentNode.classList.contains('col-box') || targetElement.parentNode.classList.contains('adv-columns-continuous'));

                        if (draggedType === 'image' && isTargetColArea) {
                            EventsGlobal._cleanFloatStylesForColumn(sourceBlock);
                            const imgWrapperP = document.createElement('p');
                            imgWrapperP.appendChild(sourceBlock);
                            if (!EventsGlobal._hasVisibleBlockContent(targetElement)) {
                                targetElement.innerHTML = '';
                                targetElement.appendChild(imgWrapperP);
                            } else {
                                const rect = targetElement.getBoundingClientRect();
                                if (e.clientY < rect.top + (rect.height / 2)) {
                                    targetElement.insertBefore(imgWrapperP, targetElement.firstChild);
                                } else {
                                    targetElement.appendChild(imgWrapperP);
                                }
                            }
                        } else if (draggedType === 'image' && tag === 'P' && isParentColArea && !EventsGlobal._hasVisibleBlockContent(targetElement) && targetElement.parentNode.children.length === 1) {
                            EventsGlobal._cleanFloatStylesForColumn(sourceBlock);
                            const imgWrapperP = document.createElement('p');
                            imgWrapperP.appendChild(sourceBlock);
                            targetElement.parentNode.replaceChild(imgWrapperP, targetElement);
                        } else if (draggedType === 'image' && ['LI', 'BLOCKQUOTE', 'TD', 'TH'].includes(tag) && !targetElement.classList.contains('adv-columns-container-wrap') && !targetElement.classList.contains('block-citation')) {
                            const inlineHost = EventsGlobal._resolveInlineDropHost(targetElement);
                            const dropInfo = EventsGlobal._getInlineLineDropTarget(inlineHost, e.clientY);
                            EventsGlobal._executeInlineImageDrop(sourceBlock, oldParent, inlineHost, dropInfo, editorEl);
                            inlineDropHandled = true;
                        } else if (['LI', 'BLOCKQUOTE'].includes(tag) && !targetElement.classList.contains('adv-columns-container-wrap') && !targetElement.classList.contains('block-citation')) {
                            if (range && targetElement.contains(range.startContainer)) {
                                range.insertNode(sourceBlock);
                            } else {
                                targetElement.appendChild(sourceBlock);
                            }
                        } 
                        else {
                            let nodeToInsert = sourceBlock;
                            if (draggedType === 'image') {
                                if (isDropInsideColumnArea) EventsGlobal._cleanFloatStylesForColumn(sourceBlock);
                                const imgWrapperP = document.createElement('p');
                                imgWrapperP.appendChild(sourceBlock);
                                nodeToInsert = imgWrapperP;
                            }
                            const rect = targetElement.getBoundingClientRect();
                            if (e.clientY < rect.top + (rect.height / 2)) {
                                targetElement.parentNode.insertBefore(nodeToInsert, targetElement);
                            } else {
                                targetElement.parentNode.insertBefore(nodeToInsert, targetElement.nextSibling);
                            }
                        }
                    } else {
                        if (draggedType === 'image') {
                            const imgWrapperP = document.createElement('p');
                            imgWrapperP.appendChild(sourceBlock);
                            editorEl.appendChild(imgWrapperP);
                        } else {
                            editorEl.appendChild(sourceBlock); 
                        }
                    }
                }

                // Se l'immagine proveniva da un contenitore precedente, bonifica eventuali <p> vuoti o <br> ridondanti
                if (draggedType === 'image' && !inlineDropHandled) {
                    EventsGlobal._cleanupOldImageParent(oldParent, oldPrevSib, oldNextSib, editorEl);
                }

                // Sincronizza lo stato dei widget colonne eventualmente coinvolti (sorgente o destinazione)
                if (typeof ColumnManager !== 'undefined') {
                    if (oldColShell && document.body.contains(oldColShell)) {
                        ColumnManager.syncStateFromDOM(oldColShell.id);
                    }
                    if (isDropInsideColumnArea) {
                        const targetColShell = dropNode.closest('.widget-type-columns');
                        if (targetColShell && targetColShell !== oldColShell) {
                            ColumnManager.syncStateFromDOM(targetColShell.id);
                        }
                    }
                }

                if (typeof Editor !== 'undefined' && typeof Editor._ensureLastLineBreak === 'function') {
                    Editor._ensureLastLineBreak(editorEl);
                }

                window.getSelection().removeAllRanges();
                AppState.draggedBlockId = null;
                AppState.draggedBlockType = null;
                AppState._draggedImageElement = null;

                setTimeout(() => {
                    if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                    if (typeof Store !== 'undefined') Store.triggerAutoSave();
                    EventsGlobal.scheduleHashtagHighlights();
                }, 10);

                return;
            }

            // RILASCIO DI UNO O PIU' BLOCCHI INTERI (LATERALE AUTO-COLONNE, DENTRO ELENCO VIA RANGE, O VERTICALE)
            if (AppState._draggedBlocksData && AppState.isEditMode) {
                const draggedBlocksData = AppState._draggedBlocksData;
                const activeSideDrop = AppState._activeColumnSideDrop;
                const activeRangeDrop = AppState._activeBlocksAsRangeDrop;
                AppState._draggedBlocksData = null;
                AppState._activeColumnSideDrop = null;
                AppState._activeBlocksAsRangeDrop = null;

                EventsGlobal.stopDragAssist();

                if (activeRangeDrop && draggedBlocksData.range) {
                    e.preventDefault();
                    e.stopPropagation();

                    if (EventsGlobal._executeRangeDrop(activeRangeDrop, draggedBlocksData, editorEl)) {
                        if (typeof Editor !== 'undefined') {
                            if (typeof Editor._ensureLastLineBreak === 'function') Editor._ensureLastLineBreak(editorEl);
                            if (typeof Editor.healFontArtifacts === 'function') Editor.healFontArtifacts(editorEl);
                        }
                        setTimeout(() => {
                            if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                            if (typeof Store !== 'undefined') Store.triggerAutoSave();
                            EventsGlobal.scheduleHashtagHighlights();
                        }, 10);
                    }
                    return;
                }

                const dropNode = EventsGlobal._resolveDropNodeAtPoint(e.clientX, e.clientY, e.target);
                const sideTarget = activeSideDrop || (dropNode
                    ? EventsGlobal._resolveSideColumnDropTarget(e, dropNode, editorEl, {
                        type: 'blocks',
                        blocks: draggedBlocksData.blocks,
                        scope: draggedBlocksData.scope
                    })
                    : null);

                if (sideTarget) {
                    e.preventDefault();
                    e.stopPropagation();

                    const ok = EventsGlobal._executeColumnSideDrop(sideTarget, {
                        type: 'blocks',
                        blocks: draggedBlocksData.blocks,
                        scope: draggedBlocksData.scope
                    }, editorEl);

                    if (ok) {
                        if (typeof Editor !== 'undefined' && typeof Editor._ensureLastLineBreak === 'function') {
                            Editor._ensureLastLineBreak(editorEl);
                        }
                        window.getSelection().removeAllRanges();
                        setTimeout(() => {
                            if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                            if (typeof Store !== 'undefined') Store.triggerAutoSave();
                            EventsGlobal.scheduleHashtagHighlights();
                        }, 10);
                    }
                    return;
                }

                const verticalTarget = dropNode
                    ? EventsGlobal._resolveVerticalBlocksDropTarget(e, dropNode, editorEl, draggedBlocksData)
                    : null;

                e.preventDefault();
                e.stopPropagation();

                if (verticalTarget) {
                    const ok = EventsGlobal._executeBlockVerticalDrop(verticalTarget, draggedBlocksData, editorEl);
                    if (ok) {
                        if (typeof Editor !== 'undefined' && typeof Editor._ensureLastLineBreak === 'function') {
                            Editor._ensureLastLineBreak(editorEl);
                        }
                        window.getSelection().removeAllRanges();
                        setTimeout(() => {
                            if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                            if (typeof Store !== 'undefined') Store.triggerAutoSave();
                            EventsGlobal.scheduleHashtagHighlights();
                        }, 10);
                    }
                }
                return;
            }

            if (AppState._draggedRangeData && AppState.isEditMode) {
                const draggedRangeData = AppState._draggedRangeData;
                AppState._draggedRangeData = null;
                EventsGlobal.stopDragAssist();

                const rangeTarget = EventsGlobal._resolveRangeDropTarget(e, editorEl, draggedRangeData);
                e.preventDefault();
                e.stopPropagation();

                if (rangeTarget && EventsGlobal._executeRangeDrop(rangeTarget, draggedRangeData, editorEl)) {
                    if (typeof Editor !== 'undefined') {
                        if (typeof Editor._ensureLastLineBreak === 'function') Editor._ensureLastLineBreak(editorEl);
                        if (typeof Editor.healFontArtifacts === 'function') Editor.healFontArtifacts(editorEl);
                    }
                    setTimeout(() => {
                        if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                        if (typeof Store !== 'undefined') Store.triggerAutoSave();
                        EventsGlobal.scheduleHashtagHighlights();
                    }, 10);
                }
                return;
            }

            // Arresto Immediato del motore anche per rilasci a vuoto o di testo
            EventsGlobal.stopDragAssist();

            let targetNode = e.target;
            if (targetNode && targetNode.nodeType === 3) targetNode = targetNode.parentNode;
            if (!targetNode || !targetNode.closest) return;

            if (targetNode.closest('.block-citation')) {
                e.preventDefault();
                e.stopPropagation();
                if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(I18n.t('citation.block_insert_error'), "warning");
                return;
            }

            if (!AppState.draggedBlockId && AppState.isEditMode) {
                if (typeof WidgetManager !== 'undefined') {
                    if (WidgetManager.isProtectedBlock(targetNode) && !WidgetManager.isInsideEditableWidgetArea(targetNode)) {
                        e.preventDefault();
                        e.stopPropagation();
                        if (typeof UI !== 'undefined' && UI.showToast) {
                            UI.showToast(I18n.t('editor_alerts.drop_blocked_on_widget'), "warning");
                        }
                        return;
                    }
                }
            }

            if (targetNode.closest('.adv-cell-text') && AppState.isEditMode && !AppState.draggedBlockId) {
                e.preventDefault();
                const text = e.dataTransfer.getData('text/plain');
                document.execCommand('insertText', false, text);
                return;
            }

            // Consolidamento stato post-spostamento testo per abilitare Undo (Ctrl+Z)
            setTimeout(() => {
                if (typeof ColumnManager !== 'undefined') {
                    editorEl.querySelectorAll('.widget-type-columns').forEach(colEl => {
                        colEl.querySelectorAll('.col-box').forEach(box => {
                            if (!EventsGlobal._hasVisibleBlockContent(box)) box.innerHTML = '<p><br></p>';
                        });
                        if (colEl.id) ColumnManager.syncStateFromDOM(colEl.id);
                    });
                }
                if (AppState.isEditMode && typeof Editor !== 'undefined' && typeof Editor.saveSnapshot === 'function') {
                    Editor.saveSnapshot(true);
                }
                if (typeof WidgetManager !== 'undefined') WidgetManager.mountAll();
                if (typeof Store !== 'undefined') Store.triggerAutoSave();
                EventsGlobal.scheduleHashtagHighlights();
            }, 10);
        });

        // SCROLL ORIZZONTALE FLUIDO CON MOUSE WHEEL (Shift + Wheel su container larghi o intestazione Timeline)
        document.addEventListener('wheel', (e) => {
            let target = e.target;
            if (target && target.nodeType === 3) target = target.parentNode;
            if (!target || !target.closest) return;

            if (target.closest('#canvasViewport')) return;

            const timelineScroll = target.closest('[id^="timeline-scroll-"]');
            const scrollContainer = target.closest('.adv-scroll-container');

            if (e.shiftKey && scrollContainer) {
                if (scrollContainer.scrollWidth > scrollContainer.clientWidth) {
                    e.preventDefault();
                    scrollContainer.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
                }
            } else if (timelineScroll) {
                // Sulla Timeline senza Shift, converte la rotella verticale in orizzontale solo sull'intestazione delle date
                if (target.closest('.adv-timeline-header-sticky')) {
                    if (timelineScroll.scrollWidth > timelineScroll.clientWidth) {
                        e.preventDefault();
                        timelineScroll.scrollLeft += e.deltaY !== 0 ? e.deltaY : e.deltaX;
                    }
                }
            }
        }, { passive: false });
    }
});