/**
 * image-lightbox.js
 * Sottomodulo di ImageManager.
 * Gestisce il Lightbox modale interno a schermo intero per la visualizzazione delle immagini con Zoom,
 * visualizzazione didascalia (escapata contro XSS - A29), copia negli appunti, download e passaggio rapido all'Editor Canvas (tramite pulsante o doppio click sull'immagine).
 */

Object.assign(ImageManager, {

    openImage: async (img) => {
        if (!img) return;
        ImageManager.hideFloatingMenu();
        ImageManager.hideResizerOverlay();

        const src = await ImageManager._resolveImageSource(img);
        if (!src) return;

        const oldLb = document.getElementById('adv-image-lightbox');
        if (oldLb) oldLb.remove();

        const ref = img.getAttribute('data-image-ref') || '';
        const rawAlt = (img.getAttribute('alt') || '').trim();
        const isGenericAlt = !rawAlt || /^image(\.[a-z0-9]+)?$/i.test(rawAlt) || rawAlt === I18n.t('editor_core.image_label');
        const displayTitle = UI.escapeHTML(!isGenericAlt ? rawAlt : (ref || rawAlt || I18n.t('editor_core.image_label')));

        const isNotBroken = img.getAttribute('data-broken') !== 'true';
        const hasRef = !!ref && isNotBroken;
        const editBtnHtml = hasRef
            ? `<button id="lbEditBtn" class="btn" style="padding:4px 10px;" title="${I18n.t('common.edit')}">${Icons.editTbl}</button>`
            : '';
        const copyBtnHtml = isNotBroken
            ? `<button id="lbCopyBtn" class="btn" style="padding:4px 10px;" title="${I18n.t('image_manager.copy_image')}">${Icons.clipboard}</button>`
            : '';

        const rawDesc = isNotBroken
            ? (typeof ImageManager._getImageDescriptionText === 'function' ? ImageManager._getImageDescriptionText(img) : (img.getAttribute('data-tooltip') || ''))
            : '';
        const safeDescHtml = rawDesc ? UI.escapeHTML(rawDesc).replace(/\r?\n/g, '<br>') : '';
        const captionHtml = safeDescHtml
            ? `<div style="margin-top:12px; max-width:80vw; padding:8px 14px; border-radius:6px; background:var(--sidebar-bg); border:1px solid var(--border-color); color:var(--text-primary); font-size:0.85rem; line-height:1.45; text-align:center;">${safeDescHtml}</div>`
            : '';

        const lb = document.createElement('div');
        lb.id = 'adv-image-lightbox';
        lb.style.cssText = 'position:fixed; inset:0; background:color-mix(in srgb, var(--bg-color) 92%, transparent); z-index:10010; display:flex; flex-direction:column; backdrop-filter:blur(6px);';

        lb.innerHTML = `
            <div style="height:48px; padding:0 16px; display:flex; align-items:center; justify-content:space-between; background:var(--sidebar-bg); border-bottom:1px solid var(--border-color); color:var(--text-primary); flex-shrink:0; width:100%; box-sizing:border-box;">
                <span style="font-size:0.88rem; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:45vw;">${displayTitle}</span>
                <div style="display:flex; align-items:center; gap:8px;">
                    <button id="lbZoomOut" class="btn" style="padding:4px 10px;">${Icons.zoomOut}</button>
                    <button id="lbZoomReset" class="btn" style="padding:4px 10px; min-width:70px; justify-content:center;">${I18n.t('image_manager.lightbox_fit')}</button>
                    <button id="lbZoomIn" class="btn" style="padding:4px 10px;">${Icons.zoomIn}</button>
                    <div style="width:1px; height:18px; background:var(--border-color); margin:0 4px;"></div>
                    ${editBtnHtml}
                    ${copyBtnHtml}
                    <button id="lbDownloadBtn" class="btn" style="padding:4px 10px;" title="${I18n.t('image_manager.download_image')}">${Icons.download}</button>
                    <button id="lbCloseBtn" class="btn" style="background:var(--danger-color); color:#fff; border-color:var(--danger-color); padding:4px 10px;" title="${I18n.t('common.close')}">${Icons.close}</button>
                </div>
            </div>
            <div id="lbViewport" style="flex:1; overflow:auto; display:flex; flex-direction:column; align-items:center; justify-content:center; padding:24px; cursor:zoom-out;">
                <img id="lbImg" src="${src}" style="max-width:92vw; max-height:${captionHtml ? '78vh' : '85vh'}; object-fit:contain; border-radius:4px; border:1px solid var(--border-color); box-shadow:0 10px 35px rgba(0,0,0,0.25); cursor:default; transition:width 0.1s ease;">
                ${captionHtml}
            </div>
        `;

        document.body.appendChild(lb);

        const lbViewport = lb.querySelector('#lbViewport');
        const lbImg = lb.querySelector('#lbImg');
        const zoomResetBtn = lb.querySelector('#lbZoomReset');
        let zoomLevel = null; // null = Adatta

        const applyZoom = (newZoom) => {
            zoomLevel = newZoom;
            if (zoomLevel === null) {
                lbImg.style.width = '';
                lbImg.style.maxWidth = '92vw';
                lbImg.style.maxHeight = captionHtml ? '78vh' : '85vh';
                zoomResetBtn.textContent = I18n.t('image_manager.lightbox_fit');
            } else {
                const natW = lbImg.naturalWidth || lbImg.clientWidth || 800;
                lbImg.style.maxWidth = 'none';
                lbImg.style.maxHeight = 'none';
                lbImg.style.width = Math.round(natW * zoomLevel) + 'px';
                zoomResetBtn.textContent = Math.round(zoomLevel * 100) + '%';
            }
        };

        lb.querySelector('#lbZoomIn').onclick = (e) => {
            e.stopPropagation();
            const base = zoomLevel === null ? Math.min(1, (lbImg.clientWidth || 800) / (lbImg.naturalWidth || 800)) : zoomLevel;
            applyZoom(Math.min(4, +(base + 0.25).toFixed(2)));
        };
        lb.querySelector('#lbZoomOut').onclick = (e) => {
            e.stopPropagation();
            const base = zoomLevel === null ? Math.min(1, (lbImg.clientWidth || 800) / (lbImg.naturalWidth || 800)) : zoomLevel;
            applyZoom(Math.max(0.15, +(base - 0.25).toFixed(2)));
        };
        zoomResetBtn.onclick = (e) => {
            e.stopPropagation();
            applyZoom(zoomLevel === null ? 1 : null);
        };

        const openEditorFromLightbox = (e) => {
            e.stopPropagation();
            lb.remove();
            ImageManager.openAnnotator(img);
        };

        const editBtn = lb.querySelector('#lbEditBtn');
        if (editBtn) {
            editBtn.onclick = openEditorFromLightbox;
        }
        if (hasRef && lbImg) {
            lbImg.addEventListener('dblclick', openEditorFromLightbox);
        }

        const copyBtn = lb.querySelector('#lbCopyBtn');
        if (copyBtn) {
            copyBtn.onclick = (e) => {
                e.stopPropagation();
                ImageManager.copyImage(img);
            };
        }

        lb.querySelector('#lbDownloadBtn').onclick = (e) => { e.stopPropagation(); ImageManager.downloadImage(img); };
        lb.querySelector('#lbCloseBtn').onclick = () => lb.remove();

        lbViewport.addEventListener('click', (e) => {
            if (e.target === lbViewport) lb.remove();
        });
        lbViewport.addEventListener('wheel', (e) => {
            if (e.ctrlKey || e.metaKey) {
                e.preventDefault();
                const base = zoomLevel === null ? Math.min(1, (lbImg.clientWidth || 800) / (lbImg.naturalWidth || 800)) : zoomLevel;
                const delta = e.deltaY < 0 ? 0.15 : -0.15;
                applyZoom(Math.max(0.15, Math.min(4, +(base + delta).toFixed(2))));
            }
        }, { passive: false });
    }
});