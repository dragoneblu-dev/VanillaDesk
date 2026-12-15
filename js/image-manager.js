/**
 * ImageManager.js
 * Core per l'interazione con le immagini nell'editor:
 * - Selezione, overlay di ridimensionamento visivo (Drag Handles) con tooltip dimensioni nascosto fino al drag.
 * - Barra contestuale fluttuante per allineamento, apertura Lightbox, descrizione, modifica eventuale link padre ed editing.
 * - Mutua esclusione verso il popover dei link e il tooltip hover, reset della Selection al click e chiusura automatica su selezione estesa.
 * - Uscita snella da tastiera su immagine selezionata (_placeCaretNearImage) per Frecce, Home, End, Invio, Esc e digitazione.
 * - Copia negli appunti (dual-MIME image/png + text/html), download e rimozione centralizzata (deleteActiveImage).
 * - Arrotondamento a pixel interi in handleDragMove per prevenire valori sub-pixel su display con scaling frazionario.
 * NOTA ARCHITETTURALE: Il Lightbox modale è stato isolato in 'image-lightbox.js'
 * e l'Editor Canvas / Compressione in 'image-editor.js'.
 */

const ImageManager = {
    activeImage: null,
    overlayElement: null,
    isDragging: false,
    dragStartX: 0,
    startWidth: 0,
    dragDirection: '',

    _placeCaretNearImage: (img, before = false) => {
        const editorEl = document.getElementById('noteContent');
        const parent = img && img.parentNode;
        ImageManager.hideResizerOverlay();
        ImageManager.hideFloatingMenu();
        if (!parent) return;

        const host = parent.closest ? (parent.closest('[contenteditable="true"]') || editorEl) : editorEl;
        if (host) host.focus({ preventScroll: true });

        const ref = parent.tagName === 'A' ? parent : img;
        const sel = window.getSelection();
        if (!sel) return;

        const range = document.createRange();
        if (before) range.setStartBefore(ref);
        else range.setStartAfter(ref);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
        if (typeof Editor !== 'undefined') Editor.savedRange = range.cloneRange();
    },

    deleteActiveImage: () => {
        if (!ImageManager.activeImage || !document.body.contains(ImageManager.activeImage)) {
            ImageManager.hideResizerOverlay();
            ImageManager.hideFloatingMenu();
            return false;
        }

        const img = ImageManager.activeImage;
        const editorEl = document.getElementById('noteContent');
        const parent = img.parentNode;
        const prev = img.previousSibling;
        const next = img.nextSibling;
        const sel = window.getSelection();

        // Collassa la selezione subito prima dell'immagine per registrare la posizione nello snapshot Undo
        if (sel && parent) {
            try {
                const preRange = document.createRange();
                preRange.setStartBefore(img);
                preRange.collapse(true);
                sel.removeAllRanges();
                sel.addRange(preRange);
            } catch (_) {}
        }

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();

        const idx = parent ? Array.prototype.indexOf.call(parent.childNodes, img) : 0;
        img.remove();

        ImageManager.hideResizerOverlay();
        ImageManager.hideFloatingMenu();

        if (parent && sel) {
            const editableHost = parent.closest ? (parent.closest('[contenteditable="true"]') || editorEl) : editorEl;
            if (editableHost) editableHost.focus({ preventScroll: true });

            const range = document.createRange();
            if (editorEl && parent === editorEl) {
                const isEmptyP = next && next.nodeType === 1 && next.tagName === 'P' &&
                    next.innerText.trim() === '' &&
                    !next.querySelector('img, audio, iframe, hr, .adv-widget-shell');

                if (isEmptyP) {
                    range.setStart(next, 0);
                } else {
                    const p = document.createElement('p');
                    p.innerHTML = '<br>';
                    if (next && next.parentNode === editorEl) editorEl.insertBefore(p, next);
                    else editorEl.appendChild(p);
                    range.setStart(p, 0);
                }
            } else {
                const isBlockEmpty = parent.textContent.replace(/[\u200B\uFEFF]/g, '') === '' &&
                    !parent.querySelector('img, audio, iframe, svg, .adv-widget-shell, .adv-inline-shell');

                if (isBlockEmpty) {
                    if (parent.tagName !== 'TD' && parent.tagName !== 'TH' && !parent.querySelector('br')) {
                        parent.innerHTML = '<br>';
                    }
                    range.setStart(parent, 0);
                } else if (prev && prev.nodeType === 3 && prev.parentNode === parent) {
                    range.setStart(prev, prev.nodeValue.length);
                } else if (next && next.nodeType === 3 && next.parentNode === parent) {
                    range.setStart(next, 0);
                } else {
                    range.setStart(parent, Math.min(Math.max(0, idx), parent.childNodes.length));
                }
            }
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            if (typeof Editor !== 'undefined') Editor.savedRange = range.cloneRange();
        }

        if (typeof UI !== 'undefined' && typeof UI.handleEditorInput === 'function') {
            UI.handleEditorInput();
        } else if (typeof Store !== 'undefined') {
            Store.triggerAutoSave();
        }

        return true;
    },

    init: () => {
        document.addEventListener('click', (e) => {
            if (e.target.closest('#adv-image-lightbox') || e.target.closest('#adv-image-editor-modal') || e.target.closest('#imgEditorDropdownMenu')) {
                return;
            }
            if (e.target.tagName === 'IMG' && e.target.closest('#noteContent')) {
                if (AppState.isEditMode) {
                    const curSel = window.getSelection();
                    if (curSel && !curSel.isCollapsed && curSel.toString().length > 0) {
                        return;
                    }
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    if (typeof LinkManager !== 'undefined' && typeof LinkManager.hideFloatingMenu === 'function') {
                        LinkManager.hideFloatingMenu();
                    }
                    if (typeof UI !== 'undefined' && typeof UI.hideCustomTooltip === 'function') {
                        UI.hideCustomTooltip();
                    }
                    ImageManager.showResizerOverlay(e.target);
                } else {
                    ImageManager.openImage(e.target);
                }
            } else if (!e.target.closest('#adv-image-resizer-overlay') && !e.target.closest('#adv-image-popover')) {
                ImageManager.hideResizerOverlay();
                ImageManager.hideFloatingMenu();
            }
        });

        document.addEventListener('selectionchange', () => {
            if (!ImageManager.activeImage || ImageManager.isDragging) return;
            const sel = window.getSelection();
            if (sel && !sel.isCollapsed && sel.rangeCount > 0) {
                ImageManager.hideResizerOverlay();
                ImageManager.hideFloatingMenu();
            }
        });

        document.addEventListener('dblclick', (e) => {
            if (e.target.tagName === 'IMG' && e.target.closest('#noteContent')) {
                e.preventDefault();
                e.stopPropagation();
                ImageManager.openImage(e.target);
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                const dropdownMenu = document.getElementById('imgEditorDropdownMenu');
                if (dropdownMenu) {
                    e.preventDefault();
                    e.stopPropagation();
                    dropdownMenu.remove();
                    return;
                }
                const textOverlay = document.getElementById('imgEditorTextOverlay');
                if (textOverlay) {
                    e.preventDefault();
                    e.stopPropagation();
                    textOverlay.remove();
                    return;
                }
                const editorModal = document.getElementById('adv-image-editor-modal');
                if (editorModal) {
                    e.preventDefault();
                    e.stopPropagation();
                    if (typeof editorModal._cleanup === 'function') editorModal._cleanup();
                    editorModal.remove();
                    return;
                }
                const lightbox = document.getElementById('adv-image-lightbox');
                if (lightbox) {
                    e.preventDefault();
                    e.stopPropagation();
                    lightbox.remove();
                    return;
                }
            }

            const openLightbox = document.getElementById('adv-image-lightbox');
            if (openLightbox && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key || '').toLowerCase() === 'c') {
                const sel = window.getSelection();
                if (!sel || sel.isCollapsed) {
                    const lbCopyBtn = openLightbox.querySelector('#lbCopyBtn');
                    if (lbCopyBtn) {
                        e.preventDefault();
                        e.stopPropagation();
                        lbCopyBtn.click();
                        return;
                    }
                }
            }

            if (ImageManager.activeImage) {
                if (document.getElementById('adv-image-editor-modal') || document.getElementById('adv-image-lightbox')) return;
                if (typeof AppState !== 'undefined' && !AppState.isEditMode) return;
                if (e.target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(e.target.tagName)) return;

                if (e.key === 'Delete' || e.key === 'Backspace') {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    ImageManager.deleteActiveImage();
                    return;
                }

                if (e.key === 'Escape') {
                    e.preventDefault();
                    e.stopPropagation();
                    e.stopImmediatePropagation();
                    ImageManager._placeCaretNearImage(ImageManager.activeImage, false);
                    return;
                }

                if (!e.ctrlKey && !e.metaKey && !e.altKey) {
                    if (e.key === 'ArrowLeft' || e.key === 'Home') {
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        ImageManager._placeCaretNearImage(ImageManager.activeImage, true);
                        return;
                    }
                    if (e.key === 'ArrowRight' || e.key === 'End') {
                        e.preventDefault();
                        e.stopPropagation();
                        e.stopImmediatePropagation();
                        ImageManager._placeCaretNearImage(ImageManager.activeImage, false);
                        return;
                    }
                    if (e.key === 'ArrowUp' || e.key === 'ArrowDown' || e.key === 'Enter' || (e.key && e.key.length === 1)) {
                        ImageManager._placeCaretNearImage(ImageManager.activeImage, e.key === 'ArrowUp');
                    }
                }
            }
        });

        const scrollArea = document.getElementById('editorScrollContent');
        if (scrollArea) {
            scrollArea.addEventListener('scroll', () => {
                if (ImageManager.overlayElement && !ImageManager.isDragging) {
                    ImageManager.updateResizerPosition();
                    ImageManager.updateFloatingMenuPosition();
                }
            });
        }

        window.addEventListener('resize', () => {
            if (ImageManager.overlayElement && !ImageManager.isDragging) {
                ImageManager.updateResizerPosition();
                ImageManager.updateFloatingMenuPosition();
            }
        });

        document.addEventListener('mousemove', ImageManager.handleDragMove);
        document.addEventListener('mouseup', ImageManager.handleDragEnd);
    },

    showResizerOverlay: (img) => {
        ImageManager.hideResizerOverlay();
        ImageManager.activeImage = img;

        // Azzera eventuali selezioni testuali residue nell'editor per dare priorità certa a Ctrl+C / Ctrl+X sull'immagine
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
            sel.removeAllRanges();
        }

        // Disabilita i trigger di TableManager per cedere il passo alla cornice dell'immagine
        if (typeof TableManager !== 'undefined') {
            if (typeof TableManager.UI.hideTriggers === 'function') TableManager.UI.hideTriggers();
            if (typeof TableManager.UI.hideMenus === 'function') TableManager.UI.hideMenus();
        }

        const overlay = document.createElement('div');
        overlay.id = 'adv-image-resizer-overlay';

        overlay.innerHTML = `
            <div class="adv-image-handle nw" data-dir="nw"></div>
            <div class="adv-image-handle ne" data-dir="ne"></div>
            <div class="adv-image-handle sw" data-dir="sw"></div>
            <div class="adv-image-handle se" data-dir="se"></div>
            <div class="adv-image-handle w" data-dir="w"></div>
            <div class="adv-image-handle e" data-dir="e"></div>
            <div id="adv-image-resizer-tooltip" style="display:none;"></div>
        `;

        document.body.appendChild(overlay);
        ImageManager.overlayElement = overlay;

        overlay.querySelectorAll('.adv-image-handle').forEach(handle => {
            handle.addEventListener('mousedown', (e) => {
                e.preventDefault();
                e.stopPropagation();
                ImageManager.startDrag(e, handle.getAttribute('data-dir'));
            });
        });

        ImageManager.updateResizerPosition();
        ImageManager.showFloatingMenu(img);
    },

    updateResizerPosition: () => {
        if (!ImageManager.activeImage || !ImageManager.overlayElement) return;

        const img = ImageManager.activeImage;
        const rect = img.getBoundingClientRect();

        if (rect.width === 0 || rect.height === 0) {
            ImageManager.hideResizerOverlay();
            return;
        }

        const overlay = ImageManager.overlayElement;
        overlay.style.top = (rect.top + window.scrollY) + 'px';
        overlay.style.left = (rect.left + window.scrollX) + 'px';
        overlay.style.width = rect.width + 'px';
        overlay.style.height = rect.height + 'px';
    },

    hideResizerOverlay: () => {
        if (ImageManager.overlayElement) {
            ImageManager.overlayElement.remove();
            ImageManager.overlayElement = null;
        }
        ImageManager.activeImage = null;
        ImageManager.isDragging = false;
    },

    startDrag: (e, direction) => {
        ImageManager.isDragging = true;
        ImageManager.dragStartX = e.pageX;
        ImageManager.dragDirection = direction;

        const rect = ImageManager.activeImage.getBoundingClientRect();
        ImageManager.startWidth = rect.width;

        document.body.style.cursor = (direction === 'e' || direction === 'w') ? 'ew-resize' :
                                     (direction === 'nw' || direction === 'se') ? 'nwse-resize' : 'nesw-resize';

        const tooltip = document.getElementById('adv-image-resizer-tooltip');
        if (tooltip) {
            tooltip.style.display = 'block';
            tooltip.innerText = `${Math.round(ImageManager.startWidth)}px`;
        }

        document.body.style.userSelect = 'none';
    },

    handleDragMove: (e) => {
        if (!ImageManager.isDragging || !ImageManager.activeImage) return;

        const deltaX = e.pageX - ImageManager.dragStartX;
        let newWidth = ImageManager.startWidth;

        if (ImageManager.dragDirection.includes('w')) {
            newWidth -= deltaX;
        } else if (ImageManager.dragDirection.includes('e')) {
            newWidth += deltaX;
        }

        newWidth = Math.round(newWidth);
        if (newWidth < 50) newWidth = 50;

        ImageManager.activeImage.style.maxWidth = newWidth + 'px';
        ImageManager.activeImage.style.width = '100%';

        ImageManager.updateResizerPosition();
        ImageManager.updateFloatingMenuPosition();

        const tooltip = document.getElementById('adv-image-resizer-tooltip');
        if (tooltip) {
            tooltip.innerText = `${newWidth}px`;
        }
    },

    handleDragEnd: () => {
        if (!ImageManager.isDragging) return;

        ImageManager.isDragging = false;
        document.body.style.cursor = '';
        document.body.style.userSelect = '';

        const tooltip = document.getElementById('adv-image-resizer-tooltip');
        if (tooltip) tooltip.style.display = 'none';

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
        Store.triggerAutoSave();
    },

    alignImage: (alignment) => {
        if (!ImageManager.activeImage) return;

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();
        const img = ImageManager.activeImage;

        img.style.display = '';
        img.style.float = '';
        img.style.margin = '';

        if (alignment === 'center') {
            img.style.display = 'block';
            img.style.margin = '10px auto';
        } else if (alignment === 'left') {
            img.style.float = 'left';
            img.style.margin = '10px 15px 10px 0';
        } else if (alignment === 'right') {
            img.style.float = 'right';
            img.style.margin = '10px 0 10px 15px';
        } else {
            img.style.margin = '10px 0';
        }

        ImageManager.updateResizerPosition();
        ImageManager.updateFloatingMenuPosition();
        Store.triggerAutoSave();
    },

    editParentLink: (img) => {
        if (!img) return;
        const parentLink = img.closest('a');
        if (!parentLink || typeof LinkManager === 'undefined') return;

        ImageManager.hideFloatingMenu();
        ImageManager.hideResizerOverlay();
        LinkManager.activeLink = parentLink;
        LinkManager.editCurrentLink();
    },

    updateFloatingMenuPosition: () => {
        const popover = document.getElementById('adv-image-popover');
        const img = ImageManager.activeImage;
        if (!popover || !img || !document.body.contains(img)) return;

        const rect = img.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) return;

        const scrollArea = document.getElementById('editorScrollContent');
        const areaRect = scrollArea ? scrollArea.getBoundingClientRect() : { top: 60, bottom: window.innerHeight };

        const popH = popover.offsetHeight;
        const popW = popover.offsetWidth;
        const minTop = areaRect.top + 8;
        const maxTop = Math.max(minTop, areaRect.bottom - popH - 8);

        let top;
        if (rect.top - popH - 10 >= minTop) {
            top = rect.top - popH - 10;
        } else if (rect.bottom + popH + 10 <= areaRect.bottom) {
            top = rect.bottom + 10;
        } else {
            // Immagine più alta dello spazio disponibile: ancora la barra nella parte alta visibile dell'immagine
            top = Math.min(maxTop, Math.max(minTop, rect.top + 10));
        }

        let left = rect.left + (rect.width / 2) - (popW / 2);
        if (left < 10) left = 10;
        if (left + popW > window.innerWidth - 10) left = Math.max(10, window.innerWidth - popW - 10);

        popover.style.position = 'fixed';
        popover.style.top = Math.round(top) + 'px';
        popover.style.left = Math.round(left) + 'px';
    },

    _resolveImageSource: async (img) => {
        if (!img) return null;
        let src = img.src;
        const isPlaceholder = src && src.startsWith('data:image/svg');

        if (!src || src.trim() === '' || isPlaceholder) {
            const imgId = img.getAttribute('data-image-ref');
            if (imgId) {
                if (Editor.imageCache && Editor.imageCache[imgId]) {
                    src = Editor.imageCache[imgId];
                } else if (typeof Editor.loadAssetOnDemand === 'function') {
                    src = await Editor.loadAssetOnDemand(imgId, 'img');
                }
            }
        }
        return src || null;
    },

    // Estrae il testo grezzo della descrizione salvata in data-tooltip sul tag <img>
    _getImageDescriptionText: (img) => {
        if (!img || img.getAttribute('data-broken') === 'true') return '';
        const raw = img.getAttribute('data-tooltip') || '';
        if (!raw) return '';
        const txt = document.createElement('textarea');
        txt.innerHTML = raw.replace(/<br\s*\/?>/gi, '\n');
        return txt.value;
    },

    // Apre il pannello laterale standard dell'applicazione per aggiungere/modificare la descrizione dell'immagine
    openDescriptionDrawer: (img) => {
        if (!img || !document.body.contains(img)) return;
        const targetImg = img;
        ImageManager.hideFloatingMenu();
        ImageManager.hideResizerOverlay();

        const currentText = ImageManager._getImageDescriptionText(targetImg);

        const bodyHTML = `
            <div style="display:flex; flex-direction:column; height:100%; gap:10px;">
                <textarea id="imgDescriptionInput" class="modern-input adv-scroll-container" style="flex:1; min-height:180px; width:100%; resize:vertical; font-size:0.9rem; line-height:1.5; padding:10px; box-sizing:border-box;" placeholder="${I18n.t('image_manager.drawer_note_placeholder')}">${UI.escapeHTML(currentText)}</textarea>
            </div>
        `;

        const footerHTML = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" id="btnSaveImgDescription" style="gap:1px">${I18n.t('common.save')} (Ctrl +<span style="display:inline-flex; vertical-align:middle;">${Icons.returnKey}</span>)</button>
        `;

        UI.openDrawer(`<span style="display:inline-flex; align-items:center; gap:6px;">${Icons.noteInline} ${I18n.t('image_manager.drawer_note_title')}</span>`, bodyHTML, footerHTML);

        setTimeout(() => {
            const input = document.getElementById('imgDescriptionInput');
            const saveBtn = document.getElementById('btnSaveImgDescription');

            const commitDescription = () => {
                if (!input || !document.body.contains(targetImg)) return;
                if (typeof Editor !== 'undefined') Editor.saveSnapshot();

                const cleanVal = input.value.trim();
                if (cleanVal) {
                    const safeHtml = UI.escapeHTML(cleanVal).replace(/\r?\n/g, '<br>');
                    targetImg.setAttribute('data-tooltip', safeHtml);
                } else {
                    targetImg.removeAttribute('data-tooltip');
                }

                // Sincronizzazione immediata della nota in RAM per rendere ricercabile la descrizione all'istante
                if (AppState.currentNoteId) {
                    const curNote = Store.getNote(AppState.currentNoteId);
                    if (curNote && typeof Editor !== 'undefined' && typeof Editor.getCleanHTML === 'function') {
                        curNote.content = Editor.getCleanHTML();
                        curNote._isDirty = true;
                        curNote.updatedAt = new Date().toISOString();
                    }
                }

                if (typeof Store !== 'undefined') Store.triggerAutoSave();
                UI.closeDrawer();
            };

            if (saveBtn) saveBtn.onclick = commitDescription;
            if (input) {
                input.focus();
                input.setSelectionRange(input.value.length, input.value.length);
            }
        }, 50);
    },

    showFloatingMenu: (img) => {
        ImageManager.hideFloatingMenu();
        if (typeof UI !== 'undefined' && typeof UI.hideCustomTooltip === 'function') {
            UI.hideCustomTooltip();
        }

        const popover = document.createElement('div');
        popover.id = 'adv-image-popover';
        popover.className = 'adv-floating-popover';

        const hasRef = !!img.getAttribute('data-image-ref') && img.getAttribute('data-broken') !== 'true';
        const annotateBtnHtml = hasRef
            ? `<button onclick="ImageManager.openAnnotator(ImageManager.activeImage)" title="${I18n.t('common.edit')}">${Icons.editTbl}</button>`
            : '';

        const hasParentLink = !!img.closest('a');
        const linkBtnHtml = hasParentLink
            ? `<button onclick="ImageManager.editParentLink(ImageManager.activeImage)" style="color:var(--accent-color);" title="${I18n.t('link_manager.tooltip_edit_link')}">${Icons.link}</button>`
            : '';

        const hasDescription = img.getAttribute('data-broken') !== 'true' && !!img.getAttribute('data-tooltip');
        const noteBtnStyle = hasDescription ? 'color:var(--accent-color);' : '';
        const noteBtnTitle = hasDescription ? I18n.t('image_manager.btn_note_edit') : I18n.t('image_manager.btn_note_add');

        popover.innerHTML = `
            <button onclick="ImageManager.alignImage('left')" title="${I18n.t('image_manager.align_left')}">${Icons.alignLeft}</button>
            <button onclick="ImageManager.alignImage('center')" title="${I18n.t('image_manager.align_center')}">${Icons.alignCenter}</button>
            <button onclick="ImageManager.alignImage('right')" title="${I18n.t('image_manager.align_right')}">${Icons.alignRight}</button>
            <button onclick="ImageManager.alignImage('none')" title="${I18n.t('image_manager.align_none')}">${Icons.alignNone}</button>

            <div style="width:1px; height:16px; background:var(--border-color); margin: 0 2px;"></div>

            <button onclick="ImageManager.openImage(ImageManager.activeImage)" title="${I18n.t('image_manager.open_title')}">${Icons.openLink}</button>
            <button onclick="ImageManager.openDescriptionDrawer(ImageManager.activeImage)" style="${noteBtnStyle}" title="${noteBtnTitle}">${Icons.noteInline}</button>
            ${linkBtnHtml}
            ${annotateBtnHtml}
        `;

        document.body.appendChild(popover);
        ImageManager.updateFloatingMenuPosition();

        popover.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
        popover.addEventListener('click', e => e.stopPropagation());
    },

    hideFloatingMenu: () => {
        const existing = document.getElementById('adv-image-popover');
        if (existing) existing.remove();
    },

    // FUNZIONALITÀ 1: COPIA IMMAGINE NEGLI APPUNTI (PNG + HTML interno per evitare duplicazione su incolla in VanillaDesk)
    copyImage: async (img) => {
        if (!img) return;
        const src = await ImageManager._resolveImageSource(img);
        if (!src) return;

        try {
            const loadedImg = await new Promise((resolve, reject) => {
                const i = new Image();
                i.crossOrigin = 'anonymous';
                i.onload = () => resolve(i);
                i.onerror = reject;
                i.src = src;
            });

            const canvas = document.createElement('canvas');
            canvas.width = loadedImg.naturalWidth || loadedImg.width;
            canvas.height = loadedImg.naturalHeight || loadedImg.height;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(loadedImg, 0, 0);

            const pngBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
            if (!pngBlob) throw new Error('Canvas toBlob failed');

            let wroteDual = false;
            if (img.getAttribute('data-image-ref')) {
                try {
                    const dataUrl = canvas.toDataURL('image/png');
                    const imgClone = img.cloneNode(true);
                    imgClone.classList.remove('broken-image');
                    imgClone.setAttribute('src', dataUrl);
                    const htmlBlob = new Blob([imgClone.outerHTML], { type: 'text/html' });
                    await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob, 'text/html': htmlBlob })]);
                    wroteDual = true;
                } catch (_) {
                    wroteDual = false;
                }
            }

            if (!wroteDual) {
                await navigator.clipboard.write([new ClipboardItem({ 'image/png': pngBlob })]);
            }

            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('image_manager.copied_toast'), "success");
            }
        } catch (err) {
            console.warn('[ImageManager.copyImage] Errore:', err);
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('image_manager.copy_error'), "warning");
            }
        }
    },

    // FUNZIONALITÀ 2: SCARICA IMMAGINE SU DISCO (Usa il nome reale memorizzato in data-image-ref)
    downloadImage: async (img) => {
        if (!img) return;
        const src = await ImageManager._resolveImageSource(img);
        if (!src) return;

        const ref = img.getAttribute('data-image-ref') || '';
        const rawAlt = (img.getAttribute('alt') || '').trim();
        const filename = ref || rawAlt || 'image.png';

        const a = document.createElement('a');
        a.href = src;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
    }
};

document.addEventListener('DOMContentLoaded', ImageManager.init);