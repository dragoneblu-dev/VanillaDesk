/**
 * image-editor.js
 * Sottomodulo di ImageManager.
 * Gestisce l'Editor Canvas per Ritaglio e Annotazioni (Riquadro, Freccia, Testo drag & drop, Evidenziatore, Oscura opaco),
 * la persistenza delle preferenze di strumento/colore/dimensione e la compressione WebP su disco/IndexedDB.
 * FIX A27/A28: Salvataggio copy-on-write quando l'asset è condiviso o cambia formato/estensione (es. WebP, GIF/SVG/BMP),
 * mantenendo sempre coerenti estensione e MIME; oscuramento irreversibile opaco in applyPixelateBlur.
 */

Object.assign(ImageManager, {
    _annotatorPrefs: { tool: 'rect', color: '#ef4444', size: 'md' },

    _isAssetShared: (imgId, activeImgEl = null) => {
        if (!imgId) return false;
        const editorEl = document.getElementById('noteContent');
        if (editorEl) {
            const matches = editorEl.querySelectorAll(`img[data-image-ref="${imgId}"]`);
            if (matches.length > 1) return true;
        }
        if (typeof AppState !== 'undefined' && Array.isArray(AppState.notes)) {
            for (const n of AppState.notes) {
                if (!n || n.id === AppState.currentNoteId) continue;
                if (n.content && n.content.includes(imgId)) return true;
            }
        }
        if (typeof AppState !== 'undefined' && Array.isArray(AppState.templates)) {
            for (const t of AppState.templates) {
                if (t && t.content && t.content.includes(imgId)) return true;
            }
        }
        return false;
    },

    _writeEditedImageBlob: async (imgEl, oldImgId, blob, mimeType, targetExt) => {
        if (!blob || !imgEl || !oldImgId) return oldImgId;
        const oldExt = oldImgId.includes('.') ? oldImgId.split('.').pop().toLowerCase() : '';
        const needsNewFile = (targetExt && oldExt !== targetExt.toLowerCase()) || ImageManager._isAssetShared(oldImgId, imgEl);
        const finalImgId = needsNewFile ? `img_${Store.generateId()}.${targetExt}` : oldImgId;

        if (typeof Editor !== 'undefined') Editor.saveSnapshot();

        if (AppState.storageMode === 'idb' && AppState.workspaceId) {
            await Store.idbSaveAsset(AppState.workspaceId, finalImgId, blob, mimeType);
        } else if (AppState.assetsHandle) {
            const fileHandle = await AppState.assetsHandle.getFileHandle(finalImgId, { create: true });
            const writable = await fileHandle.createWritable();
            await writable.write(blob);
            await writable.close();
        }

        if (!needsNewFile && Editor.imageCache[oldImgId]) {
            URL.revokeObjectURL(Editor.imageCache[oldImgId]);
        }
        const newBlobUrl = URL.createObjectURL(blob);
        Editor.imageCache[finalImgId] = newBlobUrl;
        if (needsNewFile) {
            imgEl.setAttribute('data-image-ref', finalImgId);
        }
        imgEl.src = newBlobUrl;

        if (typeof Store !== 'undefined') Store.triggerAutoSave();
        return finalImgId;
    },

    _loadAnnotatorPrefs: () => {
        try {
            const savedTool = localStorage.getItem('pronotes_img_editor_tool');
            const savedColor = localStorage.getItem('pronotes_img_editor_color');
            const savedSize = localStorage.getItem('pronotes_img_editor_size');
            if (savedTool) ImageManager._annotatorPrefs.tool = savedTool;
            if (savedColor) ImageManager._annotatorPrefs.color = savedColor;
            if (savedSize) ImageManager._annotatorPrefs.size = savedSize;
        } catch (_) {}
        return ImageManager._annotatorPrefs;
    },

    _saveAnnotatorPrefs: (tool, color, size) => {
        ImageManager._annotatorPrefs = { tool, color, size };
        try {
            localStorage.setItem('pronotes_img_editor_tool', tool);
            localStorage.setItem('pronotes_img_editor_color', color);
            localStorage.setItem('pronotes_img_editor_size', size);
        } catch (_) {}
    },

    _evaluateCompressionEligibility: async (img) => {
        if (!img || img.getAttribute('data-broken') === 'true') return { needed: false, sizeBytes: 0 };
        const ref = img.getAttribute('data-image-ref');
        if (!ref || (!AppState.assetsHandle && AppState.storageMode !== 'idb')) return { needed: false, sizeBytes: 0 };

        const isWebp = ref.toLowerCase().endsWith('.webp');
        const natWidth = img.naturalWidth || 0;
        let sizeBytes = 0;

        if (img.src && img.src.startsWith('blob:')) {
            try {
                const res = await fetch(img.src);
                if (res.ok) {
                    const blob = await res.blob();
                    sizeBytes = blob.size || 0;
                }
            } catch (_) {}
        }

        if (sizeBytes === 0) {
            return { needed: natWidth > 1200 || !isWebp, sizeBytes: 0 };
        }

        // Non comprimere immagini già leggere (<= 150 KB) o già ottimizzate (WebP <= 1200px e <= 250 KB)
        if (sizeBytes <= 150 * 1024) return { needed: false, sizeBytes };
        if (isWebp && natWidth > 0 && natWidth <= 1200 && sizeBytes <= 250 * 1024) return { needed: false, sizeBytes };

        return { needed: true, sizeBytes };
    },

    openAnnotator: async (img) => {
        if (!img) return;
        const imgId = img.getAttribute('data-image-ref');
        if (!imgId) return;

        const src = await ImageManager._resolveImageSource(img);
        if (!src) return;

        ImageManager.hideFloatingMenu();
        ImageManager.hideResizerOverlay();

        const loadedImg = await new Promise((resolve, reject) => {
            const i = new Image();
            i.onload = () => resolve(i);
            i.onerror = reject;
            i.src = src;
        }).catch(() => null);
        if (!loadedImg) return;

        const oldModal = document.getElementById('adv-image-editor-modal');
        if (oldModal) {
            if (typeof oldModal._cleanup === 'function') oldModal._cleanup();
            oldModal.remove();
        }

        const paletteColors = [
            { value: '#ef4444', label: I18n.t('image_manager.color_red') },
            { value: '#facc15', label: I18n.t('image_manager.color_yellow') },
            { value: '#22c55e', label: I18n.t('image_manager.color_green') },
            { value: '#3b82f6', label: I18n.t('image_manager.color_blue') },
            { value: '#000000', label: I18n.t('image_manager.color_black') },
            { value: '#ffffff', label: I18n.t('image_manager.color_white') }
        ];

        const sizeOptions = [
            { id: 'sm', mult: 0.6, r: 2.2, title: I18n.t('image_manager.size_sm') },
            { id: 'md', mult: 1.0, r: 4.0, title: I18n.t('image_manager.size_md') },
            { id: 'lg', mult: 1.6, r: 6.0, title: I18n.t('image_manager.size_lg') },
            { id: 'xl', mult: 2.4, r: 8.0, title: I18n.t('image_manager.size_xl') }
        ];

        const getSizeDotSvg = (sizeId) => {
            const opt = sizeOptions.find(s => s.id === sizeId) || sizeOptions[1];
            return `<svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" style="display:block;"><circle cx="10" cy="10" r="${opt.r}" fill="currentColor"></circle></svg>`;
        };

        const allowedTools = ['rect', 'arrow', 'text', 'highlight', 'blur', 'crop'];
        const prefs = ImageManager._loadAnnotatorPrefs();
        let activeTool = allowedTools.includes(prefs.tool) ? prefs.tool : 'rect';
        let activeColor = paletteColors.some(c => c.value === prefs.color) ? prefs.color : paletteColors[0].value;
        let activeSize = sizeOptions.some(s => s.id === prefs.size) ? prefs.size : 'md';

        const cropIcon = Icons.crop || Icons.widthFit;
        const textIcon = '<span style="font-weight:700; font-family:serif; font-size:1rem; line-height:1;">T</span>';
        const highlightIcon = Icons.pen || '<span style="font-weight:700; font-size:0.9rem; line-height:1;">H</span>';
        const btnUniformStyle = 'height:28px; padding:0 9px; box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center;';

        const modal = document.createElement('div');
        modal.id = 'adv-image-editor-modal';
        modal.style.cssText = 'position:fixed; inset:0; background:color-mix(in srgb, var(--bg-color) 92%, transparent); z-index:10015; display:flex; flex-direction:column; backdrop-filter:blur(6px);';

        modal.innerHTML = `
            <div style="height:48px; padding:0 16px; display:flex; align-items:center; justify-content:space-between; background:var(--sidebar-bg); border-bottom:1px solid var(--border-color); color:var(--text-primary); flex-shrink:0; width:100%; box-sizing:border-box; gap:10px; overflow-x:auto;">
                <span style="font-size:0.88rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">${I18n.t('image_manager.editor_title')}</span>
                <div style="display:flex; align-items:center; gap:6px; flex-shrink:0;" id="imgEditorToolsGroup">
                    <button class="btn" data-tool="rect" id="imgToolRect" style="${btnUniformStyle}" title="${I18n.t('image_manager.tool_rect')}">${Icons.square}</button>
                    <button class="btn" data-tool="arrow" id="imgToolArrow" style="${btnUniformStyle}" title="${I18n.t('image_manager.tool_arrow')}">${Icons.arrowRightUp}</button>
                    <button class="btn" data-tool="text" id="imgToolText" style="${btnUniformStyle}" title="${I18n.t('image_manager.tool_text')}">${textIcon}</button>
                    <button class="btn" data-tool="highlight" id="imgToolHighlight" style="${btnUniformStyle}" title="${I18n.t('image_manager.tool_highlight')}">${highlightIcon}</button>
                    <button class="btn" data-tool="blur" id="imgToolBlur" style="${btnUniformStyle}" title="${I18n.t('image_manager.tool_blur')}">${Icons.eyeOff}</button>
                    <button class="btn" data-tool="crop" id="imgToolCrop" style="${btnUniformStyle}" title="${I18n.t('image_manager.tool_crop')}">${cropIcon}</button>
                    <div style="width:1px; height:18px; background:var(--border-color); margin:0 2px;"></div>
                    <div id="imgEditorStyleGroup" style="display:flex; align-items:center; gap:6px; transition:opacity 0.15s ease;">
                        <button type="button" class="btn" id="imgEditorColorBtn" style="height:28px; padding:0 8px; gap:5px; box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center;" title="${I18n.t('image_manager.color_label')}">
                            <span id="imgEditorActiveColorDot" style="width:14px; height:14px; border-radius:50%; background:${activeColor}; border:1px solid rgba(128,128,128,0.55); display:inline-block; flex-shrink:0;"></span>
                            <span style="font-size:0.55rem; opacity:0.75; line-height:1;">▼</span>
                        </button>
                        <button type="button" class="btn" id="imgEditorSizeBtn" style="height:28px; padding:0 8px; gap:4px; box-sizing:border-box; display:inline-flex; align-items:center; justify-content:center;" title="${I18n.t('image_manager.size_label')}">
                            <span id="imgEditorActiveSizeIcon" style="display:inline-flex; align-items:center;">${getSizeDotSvg(activeSize)}</span>
                            <span style="font-size:0.55rem; opacity:0.75; line-height:1;">▼</span>
                        </button>
                    </div>
                    <div style="width:1px; height:18px; background:var(--border-color); margin:0 2px;"></div>
                    <button class="btn" id="imgToolUndo" disabled style="opacity:0.4; ${btnUniformStyle}" title="${I18n.t('image_manager.tool_undo')} (Ctrl+Z)">${Icons.undo}</button>
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-shrink:0;" id="imgEditorActionsGroup">
                    <button class="btn" id="imgEditCancel" style="${btnUniformStyle} padding:0 10px;">${I18n.t('common.cancel')}</button>
                    <button class="btn btn-primary" id="imgEditSave" style="${btnUniformStyle} padding:0 10px;" title="${I18n.t('image_manager.btn_save_changes')} (Ctrl+S)">${I18n.t('image_manager.btn_save_changes')}</button>
                </div>
            </div>
            <div id="imgEditorViewport" style="flex:1; overflow:auto; display:flex; align-items:center; justify-content:center; padding:24px;">
                <canvas id="imgEditorCanvas" style="max-width:88vw; max-height:76vh; border:1px solid var(--border-color); border-radius:4px; box-shadow:0 10px 35px rgba(0,0,0,0.25); cursor:crosshair; background:#fff;"></canvas>
            </div>
        `;

        document.body.appendChild(modal);

        // Canvas di lavoro alla risoluzione reale e canvas visibile sullo schermo
        const workCanvas = document.createElement('canvas');
        workCanvas.width = loadedImg.naturalWidth || loadedImg.width;
        workCanvas.height = loadedImg.naturalHeight || loadedImg.height;
        const workCtx = workCanvas.getContext('2d');
        workCtx.drawImage(loadedImg, 0, 0);

        const editorViewport = modal.querySelector('#imgEditorViewport');
        const displayCanvas = modal.querySelector('#imgEditorCanvas');
        const displayCtx = displayCanvas.getContext('2d');
        const styleGroup = modal.querySelector('#imgEditorStyleGroup');
        const colorBtn = modal.querySelector('#imgEditorColorBtn');
        const sizeBtn = modal.querySelector('#imgEditorSizeBtn');
        const activeColorDot = modal.querySelector('#imgEditorActiveColorDot');
        const activeSizeIcon = modal.querySelector('#imgEditorActiveSizeIcon');
        const undoBtn = modal.querySelector('#imgToolUndo');

        const history = [];
        let isDrawing = false;
        let startX = 0;
        let startY = 0;
        let activeTextDrag = null;

        const closeDropdownMenu = () => {
            const existing = document.getElementById('imgEditorDropdownMenu');
            if (existing) existing.remove();
        };

        const getSizeMultiplier = () => {
            const found = sizeOptions.find(s => s.id === activeSize);
            return found ? found.mult : 1.0;
        };

        const getStrokeWidth = () => {
            const baseStroke = Math.max(3, Math.round(workCanvas.width / 220));
            return Math.max(2, Math.round(baseStroke * getSizeMultiplier()));
        };

        const getFontSize = () => {
            const baseFont = Math.max(18, Math.round(workCanvas.width / 38));
            return Math.max(14, Math.round(baseFont * getSizeMultiplier()));
        };

        const syncDisplay = () => {
            displayCanvas.width = workCanvas.width;
            displayCanvas.height = workCanvas.height;
            displayCtx.clearRect(0, 0, displayCanvas.width, displayCanvas.height);
            displayCtx.drawImage(workCanvas, 0, 0);
        };
        syncDisplay();

        const pushHistory = () => {
            const snap = document.createElement('canvas');
            snap.width = workCanvas.width;
            snap.height = workCanvas.height;
            snap.getContext('2d').drawImage(workCanvas, 0, 0);
            history.push(snap);
            if (history.length > 20) history.shift();
            undoBtn.disabled = false;
            undoBtn.style.opacity = '1';
        };

        const refreshOpenTextStyle = () => {
            const ta = document.getElementById('imgEditorTextInput');
            if (!ta) return;
            const rect = displayCanvas.getBoundingClientRect();
            const scaleDisp = rect.width > 0 ? (rect.width / displayCanvas.width) : 1;
            const dispFontSize = Math.max(11, Math.round(getFontSize() * scaleDisp));
            ta.style.color = activeColor;
            ta.style.fontSize = dispFontSize + 'px';
            ta.style.height = 'auto';
            ta.style.height = Math.max(dispFontSize * 1.35, ta.scrollHeight) + 'px';
        };

        const commitPendingText = () => {
            const overlay = document.getElementById('imgEditorTextOverlay');
            if (!overlay) return false;

            const ta = overlay.querySelector('#imgEditorTextInput');
            const rawText = ta ? ta.value : '';
            const cleanText = rawText.replace(/\s+$/, '');

            if (cleanText.trim().length > 0 && ta) {
                const canvasRect = displayCanvas.getBoundingClientRect();
                if (!canvasRect.width || !canvasRect.height) {
                    overlay.remove();
                    activeTextDrag = null;
                    return false;
                }
                const taRect = ta.getBoundingClientRect();
                const scaleX = displayCanvas.width / canvasRect.width;
                const scaleY = displayCanvas.height / canvasRect.height;

                const fontPx = getFontSize();
                const drawX = Math.max(0, (taRect.left - canvasRect.left + 4) * scaleX);
                const drawY = Math.max(0, (taRect.top - canvasRect.top + 2) * scaleY);

                pushHistory();
                workCtx.save();
                workCtx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
                workCtx.fillStyle = activeColor;
                workCtx.textBaseline = 'top';
                workCtx.textAlign = 'left';

                const lineHeight = fontPx * 1.2;
                const lines = cleanText.split(/\r?\n/);
                lines.forEach((line, idx) => {
                    workCtx.fillText(line, drawX, drawY + (idx * lineHeight));
                });
                workCtx.restore();
                syncDisplay();
            }

            overlay.remove();
            activeTextDrag = null;
            return true;
        };

        const openTextOverlayAt = (clientX, clientY) => {
            const existing = document.getElementById('imgEditorTextOverlay');
            if (existing) existing.remove();

            const canvasRect = displayCanvas.getBoundingClientRect();
            const scaleDisp = canvasRect.width > 0 ? (canvasRect.width / displayCanvas.width) : 1;
            const dispFontSize = Math.max(11, Math.round(getFontSize() * scaleDisp));

            const maxLeft = Math.max(10, window.innerWidth - 220);
            const maxTop = Math.max(54, window.innerHeight - 105);
            const left = Math.max(10, Math.min(maxLeft, clientX));
            const top = Math.max(54, Math.min(maxTop, clientY));

            const overlay = document.createElement('div');
            overlay.id = 'imgEditorTextOverlay';
            overlay.style.cssText = `position:fixed; left:${Math.round(left)}px; top:${Math.round(top)}px; z-index:10025; display:flex; flex-direction:column; gap:3px;`;

            const dragHandle = document.createElement('div');
            dragHandle.id = 'imgEditorTextDragHandle';
            dragHandle.title = typeof I18n !== 'undefined' ? I18n.t('widget_manager.drag_to_move') : '';
            dragHandle.style.cssText = 'display:inline-flex; align-items:center; gap:4px; align-self:flex-start; background:var(--sidebar-bg); border:1px solid var(--border-color); border-radius:4px; padding:1px 6px; cursor:grab; color:var(--text-secondary); user-select:none; box-shadow:0 2px 6px rgba(0,0,0,0.2);';
            dragHandle.innerHTML = `<span style="display:inline-flex; transform:rotate(90deg);">${typeof Icons !== 'undefined' && Icons.dragHandle ? Icons.dragHandle : '⋮⋮'}</span>`;

            const ta = document.createElement('textarea');
            ta.id = 'imgEditorTextInput';
            ta.rows = 1;
            ta.placeholder = I18n.t('image_manager.text_placeholder');
            ta.style.cssText = `
                min-width: 160px;
                max-width: 80vw;
                padding: 2px 4px;
                margin: 0;
                border: 1px dashed var(--accent-color);
                border-radius: 3px;
                background: rgba(128, 128, 128, 0.18);
                color: ${activeColor};
                font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
                font-weight: 700;
                font-size: ${dispFontSize}px;
                line-height: 1.2;
                outline: none;
                resize: none;
                overflow: hidden;
                box-shadow: 0 2px 10px rgba(0,0,0,0.25);
            `;

            const hint = document.createElement('div');
            hint.style.cssText = 'font-size:0.68rem; background:var(--sidebar-bg); color:var(--text-secondary); border:1px solid var(--border-color); border-radius:4px; padding:2px 6px; white-space:nowrap; width:max-content; cursor:grab; user-select:none; box-shadow:0 2px 6px rgba(0,0,0,0.2);';
            hint.textContent = I18n.t('image_manager.text_hint');

            const startTextOverlayDrag = (ev) => {
                if (ev.button !== 0) return;
                ev.preventDefault();
                ev.stopPropagation();
                const rect = overlay.getBoundingClientRect();
                activeTextDrag = {
                    overlay,
                    ta,
                    handle: dragHandle,
                    hint,
                    offsetX: ev.clientX - rect.left,
                    offsetY: ev.clientY - rect.top
                };
                dragHandle.style.cursor = 'grabbing';
                hint.style.cursor = 'grabbing';
            };

            dragHandle.addEventListener('mousedown', startTextOverlayDrag);
            hint.addEventListener('mousedown', startTextOverlayDrag);

            overlay.appendChild(dragHandle);
            overlay.appendChild(ta);
            overlay.appendChild(hint);
            document.body.appendChild(overlay);

            const autoGrow = () => {
                ta.style.height = 'auto';
                ta.style.height = Math.max(dispFontSize * 1.35, ta.scrollHeight) + 'px';
            };
            ta.addEventListener('input', autoGrow);

            ta.addEventListener('keydown', (ev) => {
                if (ev.key === 'Enter' && !ev.shiftKey && !(ev.ctrlKey || ev.metaKey)) {
                    ev.preventDefault();
                    ev.stopPropagation();
                    closeDropdownMenu();
                    commitPendingText();
                    return;
                }
                if (ev.key === 'Escape') {
                    ev.preventDefault();
                    ev.stopPropagation();
                    const dropdown = document.getElementById('imgEditorDropdownMenu');
                    if (dropdown) {
                        dropdown.remove();
                    } else {
                        overlay.remove();
                        activeTextDrag = null;
                    }
                    return;
                }
                // Isola tutti gli altri tasti (incluso Ctrl+Z nativo del testo) impedendo la risalita verso events-global.js
                ev.stopPropagation();
            });

            setTimeout(() => {
                ta.focus();
                autoGrow();
            }, 0);
        };

        const openDropdownMenu = (anchorEl, type) => {
            const existing = document.getElementById('imgEditorDropdownMenu');
            const sameType = existing && existing.getAttribute('data-menu-type') === type;
            closeDropdownMenu();
            if (sameType) return;

            const menu = document.createElement('div');
            menu.id = 'imgEditorDropdownMenu';
            menu.setAttribute('data-menu-type', type);
            menu.className = 'adv-context-menu';
            menu.style.cssText = 'position:fixed; z-index:10030; min-width:auto; padding:8px;';

            menu.addEventListener('mousedown', (ev) => {
                ev.preventDefault();
                ev.stopPropagation();
            });

            if (type === 'color') {
                menu.innerHTML = `
                    <div style="font-size:0.72rem; color:var(--text-secondary); font-weight:bold; margin-bottom:6px;">${I18n.t('image_manager.color_label')}</div>
                    <div style="display:grid; grid-template-columns:repeat(3, 1fr); gap:8px;">
                        ${paletteColors.map(c => `
                            <button type="button" class="img-editor-color-opt" data-color="${c.value}" title="${c.label}"
                                style="width:24px; height:24px; border-radius:50%; background:${c.value}; border:1px solid rgba(128,128,128,0.55); cursor:pointer; padding:0; ${c.value === activeColor ? 'outline:2px solid var(--accent-color); outline-offset:2px;' : ''}"></button>
                        `).join('')}
                    </div>
                `;
                menu.querySelectorAll('.img-editor-color-opt').forEach(opt => {
                    opt.onclick = () => {
                        activeColor = opt.getAttribute('data-color');
                        ImageManager._saveAnnotatorPrefs(activeTool, activeColor, activeSize);
                        if (activeColorDot) activeColorDot.style.background = activeColor;
                        refreshOpenTextStyle();
                        closeDropdownMenu();
                    };
                });
            } else if (type === 'size') {
                menu.style.minWidth = '155px';
                menu.style.padding = '6px';
                menu.innerHTML = `
                    <div style="font-size:0.72rem; color:var(--text-secondary); font-weight:bold; padding:2px 6px 6px 6px;">${I18n.t('image_manager.size_label')}</div>
                    ${sizeOptions.map(s => `
                        <div class="adv-menu-item img-editor-size-opt" data-size="${s.id}" style="padding:5px 8px;">
                            <div style="display:flex; align-items:center; gap:8px; flex:1;">
                                <span style="display:inline-flex; align-items:center; justify-content:center; width:20px;">${getSizeDotSvg(s.id)}</span>
                                <span style="font-size:0.82rem;">${s.title}</span>
                            </div>
                            ${s.id === activeSize ? '<span style="color:var(--accent-color); font-weight:bold; margin-left:8px;">✓</span>' : ''}
                        </div>
                    `).join('')}
                `;
                menu.querySelectorAll('.img-editor-size-opt').forEach(opt => {
                    opt.onclick = () => {
                        activeSize = opt.getAttribute('data-size');
                        ImageManager._saveAnnotatorPrefs(activeTool, activeColor, activeSize);
                        if (activeSizeIcon) activeSizeIcon.innerHTML = getSizeDotSvg(activeSize);
                        refreshOpenTextStyle();
                        closeDropdownMenu();
                    };
                });
            }

            document.body.appendChild(menu);

            const rect = anchorEl.getBoundingClientRect();
            const menuRect = menu.getBoundingClientRect();
            let left = rect.left;
            let top = rect.bottom + 6;
            if (left + menuRect.width > window.innerWidth - 10) {
                left = Math.max(10, window.innerWidth - menuRect.width - 10);
            }
            if (top + menuRect.height > window.innerHeight - 10) {
                top = Math.max(10, rect.top - menuRect.height - 6);
            }
            menu.style.left = Math.round(left) + 'px';
            menu.style.top = Math.round(top) + 'px';
        };

        const setTool = (tool) => {
            closeDropdownMenu();
            commitPendingText();
            activeTool = tool;
            ImageManager._saveAnnotatorPrefs(activeTool, activeColor, activeSize);
            modal.querySelectorAll('[data-tool]').forEach(b => {
                if (b.getAttribute('data-tool') === tool) b.classList.add('btn-primary');
                else b.classList.remove('btn-primary');
            });
            displayCanvas.style.cursor = tool === 'text' ? 'text' : 'crosshair';
            if (editorViewport) {
                editorViewport.style.cursor = tool === 'crop' ? 'crosshair' : 'default';
            }
            if (styleGroup) {
                const isColorRelevant = tool === 'rect' || tool === 'arrow' || tool === 'text' || tool === 'highlight';
                const isSizeRelevant = tool === 'rect' || tool === 'arrow' || tool === 'text';
                styleGroup.style.opacity = isColorRelevant ? '1' : '0.35';
                styleGroup.style.pointerEvents = isColorRelevant ? 'auto' : 'none';
                if (sizeBtn) {
                    sizeBtn.style.opacity = isSizeRelevant ? '1' : '0.35';
                    sizeBtn.style.pointerEvents = isSizeRelevant ? 'auto' : 'none';
                }
            }
        };

        setTool(activeTool);

        modal.querySelectorAll('[data-tool]').forEach(btn => {
            btn.onclick = () => setTool(btn.getAttribute('data-tool'));
        });

        if (colorBtn) {
            colorBtn.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
            colorBtn.onclick = (e) => { e.stopPropagation(); openDropdownMenu(colorBtn, 'color'); };
        }

        if (sizeBtn) {
            sizeBtn.onmousedown = (e) => { e.preventDefault(); e.stopPropagation(); };
            sizeBtn.onclick = (e) => { e.stopPropagation(); openDropdownMenu(sizeBtn, 'size'); };
        }

        modal.addEventListener('mousedown', (e) => {
            if (!e.target.closest('#imgEditorDropdownMenu') && !e.target.closest('#imgEditorColorBtn') && !e.target.closest('#imgEditorSizeBtn')) {
                closeDropdownMenu();
            }
        });

        undoBtn.onclick = () => {
            closeDropdownMenu();
            const textOverlay = document.getElementById('imgEditorTextOverlay');
            if (textOverlay) {
                textOverlay.remove();
                activeTextDrag = null;
                return;
            }
            if (history.length === 0) return;
            const prev = history.pop();
            workCanvas.width = prev.width;
            workCanvas.height = prev.height;
            workCtx.clearRect(0, 0, workCanvas.width, workCanvas.height);
            workCtx.drawImage(prev, 0, 0);
            syncDisplay();
            if (history.length === 0) {
                undoBtn.disabled = true;
                undoBtn.style.opacity = '0.4';
            }
        };

        const getCanvasCoords = (e) => {
            const rect = displayCanvas.getBoundingClientRect();
            const scaleX = displayCanvas.width / rect.width;
            const scaleY = displayCanvas.height / rect.height;
            return {
                x: Math.max(0, Math.min(displayCanvas.width, (e.clientX - rect.left) * scaleX)),
                y: Math.max(0, Math.min(displayCanvas.height, (e.clientY - rect.top) * scaleY))
            };
        };

        const drawArrow = (ctx, x1, y1, x2, y2, strokeW, color = '#ef4444') => {
            const headLen = Math.max(14, strokeW * 4.5);
            const angle = Math.atan2(y2 - y1, x2 - x1);
            ctx.save();
            ctx.strokeStyle = color;
            ctx.fillStyle = color;
            ctx.lineWidth = strokeW;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2 - Math.cos(angle) * (headLen * 0.6), y2 - Math.sin(angle) * (headLen * 0.6));
            ctx.stroke();

            ctx.beginPath();
            ctx.moveTo(x2, y2);
            ctx.lineTo(x2 - headLen * Math.cos(angle - Math.PI / 6), y2 - headLen * Math.sin(angle - Math.PI / 6));
            ctx.lineTo(x2 - headLen * Math.cos(angle + Math.PI / 6), y2 - headLen * Math.sin(angle + Math.PI / 6));
            ctx.closePath();
            ctx.fill();
            ctx.restore();
        };

        // Oscuramento solido opaco irreversibile (A28) per dati sensibili
        const applyPixelateBlur = (ctx, x, y, w, h) => {
            const rx = Math.max(0, Math.floor(Math.min(x, x + w)));
            const ry = Math.max(0, Math.floor(Math.min(y, y + h)));
            const rw = Math.min(workCanvas.width - rx, Math.ceil(Math.abs(w)));
            const rh = Math.min(workCanvas.height - ry, Math.ceil(Math.abs(h)));
            if (rw < 4 || rh < 4) return;

            ctx.save();
            ctx.fillStyle = '#111827';
            ctx.fillRect(rx, ry, rw, rh);
            ctx.restore();
        };

        const drawOverlayPreview = (curX, curY) => {
            syncDisplay();
            const strokeW = getStrokeWidth();
            const w = curX - startX;
            const h = curY - startY;

            if (activeTool === 'rect') {
                displayCtx.save();
                displayCtx.strokeStyle = activeColor;
                displayCtx.lineWidth = strokeW;
                displayCtx.strokeRect(startX, startY, w, h);
                displayCtx.restore();
            } else if (activeTool === 'arrow') {
                drawArrow(displayCtx, startX, startY, curX, curY, strokeW, activeColor);
            } else if (activeTool === 'highlight') {
                displayCtx.save();
                displayCtx.globalAlpha = 0.35;
                displayCtx.fillStyle = activeColor;
                displayCtx.fillRect(startX, startY, w, h);
                displayCtx.restore();
            } else if (activeTool === 'blur') {
                displayCtx.save();
                displayCtx.fillStyle = '#111827';
                displayCtx.strokeStyle = '#38bdf8';
                displayCtx.lineWidth = Math.max(2, strokeW * 0.7);
                displayCtx.setLineDash([6, 4]);
                displayCtx.fillRect(startX, startY, w, h);
                displayCtx.strokeRect(startX, startY, w, h);
                displayCtx.restore();
            } else if (activeTool === 'crop') {
                const rx = Math.min(startX, curX);
                const ry = Math.min(startY, curY);
                const rw = Math.abs(w);
                const rh = Math.abs(h);
                displayCtx.save();
                displayCtx.fillStyle = 'rgba(0, 0, 0, 0.55)';
                displayCtx.fillRect(0, 0, displayCanvas.width, displayCanvas.height);
                displayCtx.drawImage(workCanvas, rx, ry, rw, rh, rx, ry, rw, rh);
                displayCtx.strokeStyle = '#ffffff';
                displayCtx.lineWidth = Math.max(2, strokeW * 0.7);
                displayCtx.setLineDash([8, 4]);
                displayCtx.strokeRect(rx, ry, rw, rh);
                displayCtx.restore();
            }
        };

        if (editorViewport) {
            editorViewport.addEventListener('mousedown', (e) => {
                if (e.target !== editorViewport) return;
                if (e.offsetX > editorViewport.clientWidth || e.offsetY > editorViewport.clientHeight) return;

                closeDropdownMenu();
                if (document.getElementById('imgEditorTextOverlay')) {
                    commitPendingText();
                    return;
                }

                if (activeTool === 'crop') {
                    e.preventDefault();
                    const pt = getCanvasCoords(e);
                    startX = pt.x;
                    startY = pt.y;
                    isDrawing = true;
                }
            });
        }

        displayCanvas.onmousedown = (e) => {
            e.preventDefault();
            closeDropdownMenu();
            if (activeTool === 'text') {
                if (document.getElementById('imgEditorTextOverlay')) {
                    commitPendingText();
                    return;
                }
                openTextOverlayAt(e.clientX, e.clientY);
                return;
            }
            if (document.getElementById('imgEditorTextOverlay')) {
                commitPendingText();
            }
            const pt = getCanvasCoords(e);
            startX = pt.x;
            startY = pt.y;
            isDrawing = true;
        };

        const onMove = (e) => {
            if (activeTextDrag) {
                if (!document.body.contains(activeTextDrag.overlay)) {
                    activeTextDrag = null;
                    return;
                }
                const ov = activeTextDrag.overlay;
                const maxL = Math.max(10, window.innerWidth - ov.offsetWidth - 10);
                const maxT = Math.max(52, window.innerHeight - ov.offsetHeight - 10);
                const newL = Math.max(10, Math.min(maxL, e.clientX - activeTextDrag.offsetX));
                const newT = Math.max(52, Math.min(maxT, e.clientY - activeTextDrag.offsetY));
                ov.style.left = Math.round(newL) + 'px';
                ov.style.top = Math.round(newT) + 'px';
                return;
            }
            if (!isDrawing) return;
            const pt = getCanvasCoords(e);
            drawOverlayPreview(pt.x, pt.y);
        };

        const onUp = (e) => {
            if (activeTextDrag) {
                const { ta, handle, hint } = activeTextDrag;
                activeTextDrag = null;
                if (handle) handle.style.cursor = 'grab';
                if (hint) hint.style.cursor = 'grab';
                if (ta && document.body.contains(ta)) ta.focus();
                return;
            }
            if (!isDrawing) return;
            isDrawing = false;
            const pt = getCanvasCoords(e);
            const dx = pt.x - startX;
            const dy = pt.y - startY;

            if (Math.abs(dx) < 8 && Math.abs(dy) < 8) {
                syncDisplay();
                return;
            }

            pushHistory();
            const strokeW = getStrokeWidth();

            if (activeTool === 'rect') {
                workCtx.save();
                workCtx.strokeStyle = activeColor;
                workCtx.lineWidth = strokeW;
                workCtx.strokeRect(startX, startY, dx, dy);
                workCtx.restore();
            } else if (activeTool === 'arrow') {
                drawArrow(workCtx, startX, startY, pt.x, pt.y, strokeW, activeColor);
            } else if (activeTool === 'highlight') {
                workCtx.save();
                workCtx.globalAlpha = 0.35;
                workCtx.fillStyle = activeColor;
                workCtx.fillRect(startX, startY, dx, dy);
                workCtx.restore();
            } else if (activeTool === 'blur') {
                applyPixelateBlur(workCtx, startX, startY, dx, dy);
            } else if (activeTool === 'crop') {
                const rx = Math.max(0, Math.round(Math.min(startX, pt.x)));
                const ry = Math.max(0, Math.round(Math.min(startY, pt.y)));
                const rw = Math.min(workCanvas.width - rx, Math.round(Math.abs(dx)));
                const rh = Math.min(workCanvas.height - ry, Math.round(Math.abs(dy)));
                if (rw >= 16 && rh >= 16) {
                    const cropped = document.createElement('canvas');
                    cropped.width = rw;
                    cropped.height = rh;
                    cropped.getContext('2d').drawImage(workCanvas, rx, ry, rw, rh, 0, 0, rw, rh);
                    workCanvas.width = rw;
                    workCanvas.height = rh;
                    workCtx.drawImage(cropped, 0, 0);
                }
            }
            syncDisplay();
        };

        const onModalKeyDown = (e) => {
            if (!document.body.contains(modal)) return;
            if (e.key === 'Escape') return;

            const isCtrlOrCmd = e.ctrlKey || e.metaKey;
            const key = (e.key || '').toLowerCase();
            const activeId = document.activeElement ? document.activeElement.id : '';

            if (isCtrlOrCmd && ((key === 's' && !e.shiftKey && !e.altKey) || (e.key === 'Enter' && !e.shiftKey && !e.altKey))) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                const saveBtn = modal.querySelector('#imgEditSave');
                if (saveBtn) saveBtn.click();
                return;
            }

            if (activeId === 'imgEditorTextInput') return;

            if (isCtrlOrCmd && key === 'z' && !e.shiftKey && !e.altKey) {
                e.preventDefault();
                e.stopPropagation();
                e.stopImmediatePropagation();
                if (!undoBtn.disabled) undoBtn.click();
                return;
            }

            // Isola eventuali altri shortcut globali (es. Ctrl+Y, Ctrl+B, Ctrl+F) dall'editor note sottostante
            e.stopPropagation();
        };

        const cleanupListeners = () => {
            document.removeEventListener('keydown', onModalKeyDown, true);
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            closeDropdownMenu();
            activeTextDrag = null;
            const textOverlay = document.getElementById('imgEditorTextOverlay');
            if (textOverlay) textOverlay.remove();
        };
        modal._cleanup = cleanupListeners;

        document.addEventListener('keydown', onModalKeyDown, true);
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);

        // Valuta l'idoneità alla compressione e aggiunge il pulsante direttamente nella schermata di Edit
        ImageManager._evaluateCompressionEligibility(img).then(({ needed, sizeBytes }) => {
            if (!needed || !document.body.contains(modal)) return;
            const actionsGroup = modal.querySelector('#imgEditorActionsGroup');
            const cancelBtn = modal.querySelector('#imgEditCancel');
            if (!actionsGroup || !cancelBtn) return;

            const sizeLabel = sizeBytes > 0
                ? ` (${sizeBytes >= 1024 * 1024 ? (sizeBytes / (1024 * 1024)).toFixed(1) + ' MB' : Math.round(sizeBytes / 1024) + ' KB'})`
                : '';

            const compressBtn = document.createElement('button');
            compressBtn.className = 'btn';
            compressBtn.style.cssText = `${btnUniformStyle} padding:0 10px;`;
            compressBtn.title = I18n.t('image_manager.compress_title') + sizeLabel;
            compressBtn.innerHTML = `${Icons.compress} ${I18n.t('image_manager.compress')}${sizeLabel}`;
            compressBtn.onclick = () => {
                closeDropdownMenu();
                commitPendingText();
                ImageManager.compressImage(img, () => {
                    cleanupListeners();
                    modal.remove();
                });
            };

            const sep = document.createElement('div');
            sep.style.cssText = 'width:1px; height:18px; background:var(--border-color); margin:0 2px;';

            actionsGroup.insertBefore(compressBtn, cancelBtn);
            actionsGroup.insertBefore(sep, cancelBtn);
        });

        modal.querySelector('#imgEditCancel').onclick = () => {
            cleanupListeners();
            modal.remove();
        };

        modal.querySelector('#imgEditSave').onclick = () => {
            closeDropdownMenu();
            commitPendingText();
            const lowerId = imgId.toLowerCase();
            const isPng = lowerId.endsWith('.png');
            const isJpg = lowerId.endsWith('.jpg') || lowerId.endsWith('.jpeg');
            const targetExt = isPng ? 'png' : (isJpg ? 'jpg' : 'webp');
            const mimeType = isPng ? 'image/png' : (isJpg ? 'image/jpeg' : 'image/webp');
            const quality = isPng ? undefined : 0.9;

            workCanvas.toBlob(async (blob) => {
                if (!blob) return;

                await ImageManager._writeEditedImageBlob(img, imgId, blob, mimeType, targetExt);
                if (typeof UI !== 'undefined' && UI.showToast) UI.showToast(I18n.t('image_manager.saved_toast'), "success");

                cleanupListeners();
                modal.remove();
            }, mimeType, quality);
        };
    },

    compressImage: async (targetImg = null, onSuccessCallback = null) => {
        const imgEl = targetImg || ImageManager.activeImage;
        if (!imgEl) return;
        const imgId = imgEl.getAttribute('data-image-ref');

        if (!imgId || (!AppState.assetsHandle && AppState.storageMode !== 'idb')) {
            alert(I18n.t('image_manager.compress_no_workspace'));
            return;
        }

        if (!confirm(I18n.t('image_manager.compress_confirm'))) return;

        ImageManager.hideFloatingMenu();
        ImageManager.hideResizerOverlay();

        try {
            let blobUrl = imgEl.src;

            // Se l'immagine non è già in memoria o è un placeholder, la carica tramite loadAssetOnDemand
            if (!blobUrl || !blobUrl.startsWith('blob:')) {
                blobUrl = await Editor.loadAssetOnDemand(imgId, 'img');
            }
            if (!blobUrl) {
                throw new Error(I18n.t('editor_core.missing_image'));
            }

            const img = new Image();
            img.onload = () => {
                const canvas = document.createElement('canvas');
                const ctx = canvas.getContext('2d');

                const MAX_WIDTH = 1200;
                let width = img.width;
                let height = img.height;

                if (width > MAX_WIDTH) {
                    height = Math.round((height * MAX_WIDTH) / width);
                    width = MAX_WIDTH;
                }

                canvas.width = width;
                canvas.height = height;
                ctx.drawImage(img, 0, 0, width, height);

                canvas.toBlob(async (blob) => {
                    if (!blob) return;

                    await ImageManager._writeEditedImageBlob(imgEl, imgId, blob, 'image/webp', 'webp');
                    if (typeof UI !== 'undefined') UI.showToast(I18n.t('image_manager.compress_success'), "success");
                    if (typeof onSuccessCallback === 'function') onSuccessCallback();

                }, 'image/webp', 0.7);
            };
            img.onerror = () => {
                alert(I18n.t('image_manager.compress_error') + I18n.t('editor_core.missing_image'));
            };
            img.src = blobUrl;
        } catch (e) {
            alert(I18n.t('image_manager.compress_error') + e.message);
        }
    }
});