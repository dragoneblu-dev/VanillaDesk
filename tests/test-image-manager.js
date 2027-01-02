/**
 * tests/test-image-manager.js
 * Suite Modulare di Collaudo Unitario e di Integrazione.
 * Moduli testati: image-manager, image-lightbox, image-editor
 * Copertura completa: allineamento, overlay di ridimensionamento e drag, eliminazione sicura,
 * descrizione (data-tooltip) e drawer, menu contestuale, link padre, download/copia, Lightbox (zoom/caption),
 * Editor Canvas (preferenze, crop, annotazioni, undo, salvataggio) e compressione WebP.
 */

describe("ImageManager: Resizing, Allineamento, Lightbox, Editor Canvas & Compressione (test-image-manager.js)", () => {

    const SAMPLE_PNG_DATA_URL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

    const createSamplePngBlobUrl = () => {
        const b64 = SAMPLE_PNG_DATA_URL.split(',')[1];
        const bin = atob(b64);
        const bytes = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
        return URL.createObjectURL(new Blob([bytes], { type: 'image/png' }));
    };

    test("ImageManager: alignImage 'center' imposta display: block e margin: 10px auto", () => {
        const img = document.createElement('img');
        ImageManager.activeImage = img;

        try {
            ImageManager.alignImage('center');
            Assert.strictEqual(img.style.display, 'block');
            Assert.strictEqual(img.style.margin, '10px auto');
        } finally {
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: alignImage 'left' imposta float: left con margine destro", () => {
        const img = document.createElement('img');
        ImageManager.activeImage = img;

        try {
            ImageManager.alignImage('left');
            Assert.strictEqual(img.style.float, 'left');
            Assert.strictEqual(img.style.margin, '10px 15px 10px 0px');
        } finally {
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: alignImage 'right' imposta float: right con margine sinistro", () => {
        const img = document.createElement('img');
        ImageManager.activeImage = img;

        try {
            ImageManager.alignImage('right');
            Assert.strictEqual(img.style.float, 'right');
            Assert.strictEqual(img.style.margin, '10px 0px 10px 15px');
        } finally {
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: alignImage 'none' rimuove float e display ripristinando margin: 10px 0px", () => {
        const img = document.createElement('img');
        img.style.display = 'block';
        img.style.float = 'left';
        ImageManager.activeImage = img;

        try {
            ImageManager.alignImage('none');
            Assert.strictEqual(img.style.display, '');
            Assert.strictEqual(img.style.float, '');
            Assert.strictEqual(img.style.margin, '10px 0px');
        } finally {
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: compressImage avvisa se non è presente un Workspace collegato", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'img_test.jpg');
        ImageManager.activeImage = img;

        const origAssets = AppState.assetsHandle;
        const origMode = AppState.storageMode;
        AppState.assetsHandle = null;
        AppState.storageMode = 'ram';

        let alertShown = false;
        const origAlert = window.alert;
        window.alert = () => { alertShown = true; };

        try {
            await ImageManager.compressImage();
            Assert.isTrue(alertShown);
        } finally {
            window.alert = origAlert;
            AppState.assetsHandle = origAssets;
            AppState.storageMode = origMode;
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: compressImage interrompe l'operazione se l'utente annulla la conferma", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'img_cancel.png');
        img.src = SAMPLE_PNG_DATA_URL;
        ImageManager.activeImage = img;

        const origMode = AppState.storageMode;
        const origWsId = AppState.workspaceId;
        const origConfirm = window.confirm;
        AppState.storageMode = 'idb';
        AppState.workspaceId = 'ws_test';
        window.confirm = () => false;

        try {
            await ImageManager.compressImage();
            Assert.strictEqual(img.src, SAMPLE_PNG_DATA_URL);
        } finally {
            window.confirm = origConfirm;
            AppState.storageMode = origMode;
            AppState.workspaceId = origWsId;
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: compressImage converte in WebP e salva in IndexedDB aggiornando cache e callback", async () => {
        const img = document.createElement('img');
        const ref = 'img_compress_idb.png';
        const initialBlobUrl = createSamplePngBlobUrl();
        img.setAttribute('data-image-ref', ref);
        img.src = initialBlobUrl;
        Editor.imageCache[ref] = initialBlobUrl;
        ImageManager.activeImage = img;

        const origMode = AppState.storageMode;
        const origWsId = AppState.workspaceId;
        const origConfirm = window.confirm;
        const origAlert = window.alert;
        const origIdbSaveAsset = Store.idbSaveAsset;

        let savedCall = null;
        let callbackInvoked = false;
        AppState.storageMode = 'idb';
        AppState.workspaceId = 'ws_compress';
        window.confirm = () => true;
        window.alert = () => {};
        Store.idbSaveAsset = async (wsId, assetName, blob, mime) => {
            savedCall = { wsId, assetName, blob, mime };
        };

        try {
            await new Promise((resolve, reject) => {
                const timer = setTimeout(() => reject(new Error('Timeout compressImage')), 3000);
                ImageManager.compressImage(img, () => {
                    clearTimeout(timer);
                    callbackInvoked = true;
                    resolve();
                });
            });
            Assert.isTrue(callbackInvoked);
            Assert.isNotNull(savedCall);
            Assert.strictEqual(savedCall.wsId, 'ws_compress');
            Assert.isTrue(savedCall.assetName.startsWith('img_') && savedCall.assetName.endsWith('.webp'));
            Assert.isFalse(savedCall.assetName === ref);
            Assert.strictEqual(img.getAttribute('data-image-ref'), savedCall.assetName);
            Assert.strictEqual(Editor.imageCache[savedCall.assetName], img.src);
            Assert.strictEqual(savedCall.mime, 'image/webp');
            Assert.isTrue(img.src.startsWith('blob:'));
        } finally {
            window.confirm = origConfirm;
            window.alert = origAlert;
            Store.idbSaveAsset = origIdbSaveAsset;
            AppState.storageMode = origMode;
            AppState.workspaceId = origWsId;
            URL.revokeObjectURL(initialBlobUrl);
            if (savedCall && savedCall.assetName !== ref && Editor.imageCache[savedCall.assetName]) {
                URL.revokeObjectURL(Editor.imageCache[savedCall.assetName]);
                delete Editor.imageCache[savedCall.assetName];
            }
            if (Editor.imageCache[ref]) {
                URL.revokeObjectURL(Editor.imageCache[ref]);
                delete Editor.imageCache[ref];
            }
            ImageManager.activeImage = null;
        }
    });

    test("ImageManager: hideFloatingMenu rimuove popover dal DOM", () => {
        const popover = document.createElement('div');
        popover.id = 'adv-image-popover';
        document.body.appendChild(popover);

        ImageManager.hideFloatingMenu();
        Assert.isNull(document.getElementById('adv-image-popover'));
    });

    test("ImageManager: showResizerOverlay e hideResizerOverlay gestiscono cornice, maniglie e menu", () => {
        const editorEl = document.getElementById('noteContent');
        editorEl.innerHTML = '<p><img data-image-ref="img_ov.png" style="width:200px; height:100px; display:block;"></p>';
        const img = editorEl.querySelector('img');

        try {
            ImageManager.showResizerOverlay(img);
            const overlay = document.getElementById('adv-image-resizer-overlay');
            const popover = document.getElementById('adv-image-popover');
            Assert.isNotNull(overlay);
            Assert.isNotNull(popover);
            Assert.strictEqual(overlay.querySelectorAll('.adv-image-handle').length, 6);
            Assert.strictEqual(ImageManager.activeImage, img);

            ImageManager.hideResizerOverlay();
            ImageManager.hideFloatingMenu();
            Assert.isNull(document.getElementById('adv-image-resizer-overlay'));
            Assert.isNull(ImageManager.activeImage);
        } finally {
            ImageManager.hideResizerOverlay();
            ImageManager.hideFloatingMenu();
            editorEl.innerHTML = '';
        }
    });

    test("ImageManager: startDrag, handleDragMove e handleDragEnd ridimensionano l'immagine rispettando il minimo 50px", () => {
        const editorEl = document.getElementById('noteContent');
        editorEl.innerHTML = '<p><img style="width:200px; height:100px; display:block;"></p>';
        const img = editorEl.querySelector('img');

        try {
            ImageManager.showResizerOverlay(img);
            ImageManager.startDrag({ pageX: 100 }, 'e');
            Assert.isTrue(ImageManager.isDragging);

            ImageManager.handleDragMove({ pageX: 180 });
            Assert.strictEqual(img.style.maxWidth, '280px');
            Assert.strictEqual(img.style.width, '100%');

            ImageManager.handleDragMove({ pageX: -500 });
            Assert.strictEqual(img.style.maxWidth, '50px');

            ImageManager.handleDragEnd();
            Assert.isFalse(ImageManager.isDragging);
        } finally {
            if (ImageManager.isDragging) ImageManager.handleDragEnd();
            ImageManager.hideResizerOverlay();
            ImageManager.hideFloatingMenu();
            editorEl.innerHTML = '';
        }
    });

    test("ImageManager: showFloatingMenu espone controlli condizionali per link padre e annotazione", () => {
        const editorEl = document.getElementById('noteContent');
        editorEl.innerHTML = '<p><a href="https://example.com"><img data-image-ref="img_lnk.png" data-tooltip="Didascalia" style="width:120px; height:80px; display:block;"></a></p>';
        const img = editorEl.querySelector('img');

        try {
            ImageManager.activeImage = img;
            ImageManager.showFloatingMenu(img);
            const popover = document.getElementById('adv-image-popover');
            Assert.isNotNull(popover);
            Assert.isNotNull(popover.querySelector('button[onclick*="editParentLink"]'));
            Assert.isNotNull(popover.querySelector('button[onclick*="openAnnotator"]'));
            const noteBtn = popover.querySelector('button[onclick*="openDescriptionDrawer"]');
            Assert.isTrue(noteBtn.style.color.includes('accent-color'));

            img.setAttribute('data-broken', 'true');
            ImageManager.showFloatingMenu(img);
            const popoverBroken = document.getElementById('adv-image-popover');
            Assert.isNull(popoverBroken.querySelector('button[onclick*="openAnnotator"]'));
        } finally {
            ImageManager.hideFloatingMenu();
            ImageManager.activeImage = null;
            editorEl.innerHTML = '';
        }
    });

    test("ImageManager: editParentLink delega a LinkManager.editCurrentLink sul tag <a> contenitore", () => {
        const editorEl = document.getElementById('noteContent');
        editorEl.innerHTML = '<p><a href="https://example.org"><img style="width:100px; height:60px;"></a></p>';
        const link = editorEl.querySelector('a');
        const img = editorEl.querySelector('img');

        const origEditCurrentLink = LinkManager.editCurrentLink;
        const origActiveLink = LinkManager.activeLink;
        let called = false;
        LinkManager.editCurrentLink = () => { called = true; };

        try {
            ImageManager.editParentLink(img);
            Assert.isTrue(called);
            Assert.strictEqual(LinkManager.activeLink, link);
        } finally {
            LinkManager.editCurrentLink = origEditCurrentLink;
            LinkManager.activeLink = origActiveLink;
            editorEl.innerHTML = '';
        }
    });

    test("ImageManager: deleteActiveImage restituisce false senza activeImage e rimuove l'immagine preservando un paragrafo vuoto", () => {
        ImageManager.activeImage = null;
        Assert.isFalse(ImageManager.deleteActiveImage());

        const editorEl = document.getElementById('noteContent');
        editorEl.innerHTML = '<p><img style="width:120px; height:80px;"></p>';
        const img = editorEl.querySelector('img');
        ImageManager.activeImage = img;

        try {
            const result = ImageManager.deleteActiveImage();
            Assert.isTrue(result);
            Assert.isNull(editorEl.querySelector('img'));
            Assert.isNull(ImageManager.activeImage);
        } finally {
            ImageManager.hideResizerOverlay();
            ImageManager.hideFloatingMenu();
            editorEl.innerHTML = '';
        }
    });

    test("ImageManager: _resolveImageSource risolve il blob da Editor.imageCache quando src è un placeholder SVG", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'img_cached_1.png');
        img.setAttribute('src', 'data:image/svg+xml;charset=utf-8,%3Csvg%3E%3C/svg%3E');
        Editor.imageCache['img_cached_1.png'] = 'blob:cached-test-url';

        try {
            const resolved = await ImageManager._resolveImageSource(img);
            Assert.strictEqual(resolved, 'blob:cached-test-url');
        } finally {
            delete Editor.imageCache['img_cached_1.png'];
        }
    });

    test("ImageManager: _getImageDescriptionText e openDescriptionDrawer salvano e codificano data-tooltip", async () => {
        const editorEl = document.getElementById('noteContent');
        editorEl.innerHTML = '<p><img data-tooltip="Riga 1<br>Riga 2" style="width:100px; height:50px;"></p>';
        const img = editorEl.querySelector('img');

        Assert.strictEqual(ImageManager._getImageDescriptionText(img), "Riga 1\nRiga 2");

        img.setAttribute('data-broken', 'true');
        Assert.strictEqual(ImageManager._getImageDescriptionText(img), "");
        img.removeAttribute('data-broken');

        try {
            ImageManager.openDescriptionDrawer(img);
            await new Promise(r => setTimeout(r, 70));
            const ta = document.getElementById('imgDescriptionInput');
            const saveBtn = document.getElementById('btnSaveImgDescription');
            Assert.isNotNull(ta);
            Assert.isNotNull(saveBtn);

            ta.value = "Nuova <b>nota</b>\nSeconda riga";
            saveBtn.click();

            Assert.strictEqual(img.getAttribute('data-tooltip'), "Nuova &lt;b&gt;nota&lt;/b&gt;<br>Seconda riga");
        } finally {
            UI.closeDrawer(true);
            editorEl.innerHTML = '';
        }
    });

    test("ImageManager: downloadImage usa data-image-ref come nome file", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'foto_vacanza.webp');
        img.src = SAMPLE_PNG_DATA_URL;

        let capturedDownload = null;
        const origClick = HTMLAnchorElement.prototype.click;
        HTMLAnchorElement.prototype.click = function() {
            capturedDownload = this.download;
        };

        try {
            await ImageManager.downloadImage(img);
            Assert.strictEqual(capturedDownload, 'foto_vacanza.webp');
        } finally {
            HTMLAnchorElement.prototype.click = origClick;
        }
    });

    test("ImageManager: copyImage scrive PNG negli appunti tramite Clipboard API", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'img_clip.png');
        img.src = SAMPLE_PNG_DATA_URL;

        const origClipboard = navigator.clipboard;
        const origClipboardItem = window.ClipboardItem;
        let writtenItems = null;

        window.ClipboardItem = function(data) { this.data = data; };
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                write: async (items) => { writtenItems = items; }
            }
        });

        try {
            await ImageManager.copyImage(img);
            Assert.isNotNull(writtenItems);
            Assert.isTrue(writtenItems.length === 1);
            Assert.isNotNull(writtenItems[0].data['image/png']);
        } finally {
            window.ClipboardItem = origClipboardItem;
            Object.defineProperty(navigator, 'clipboard', {
                configurable: true,
                value: origClipboard
            });
        }
    });

    test("Lightbox: openImage apre il visualizzatore con didascalia, controlli zoom e chiusura", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'img_lb_test.png');
        img.setAttribute('alt', 'Diagramma Architettura');
        img.setAttribute('data-tooltip', 'Schema del sistema');
        img.src = SAMPLE_PNG_DATA_URL;

        try {
            await ImageManager.openImage(img);
            const lb = document.getElementById('adv-image-lightbox');
            Assert.isNotNull(lb);
            Assert.isTrue(lb.innerText.includes('Diagramma Architettura'));
            Assert.isTrue(lb.innerText.includes('Schema del sistema'));

            const zoomIn = document.getElementById('lbZoomIn');
            const zoomReset = document.getElementById('lbZoomReset');
            const closeBtn = document.getElementById('lbCloseBtn');
            Assert.isNotNull(zoomIn);
            Assert.isNotNull(zoomReset);

            zoomIn.click();
            Assert.isTrue(zoomReset.textContent.includes('%'));

            closeBtn.click();
            Assert.isNull(document.getElementById('adv-image-lightbox'));
        } finally {
            const lb = document.getElementById('adv-image-lightbox');
            if (lb) lb.remove();
        }
    });

    test("ImageEditor: _saveAnnotatorPrefs e _loadAnnotatorPrefs persistono strumento, colore e dimensione", () => {
        ImageManager._saveAnnotatorPrefs('arrow', '#22c55e', 'lg');
        const loaded = ImageManager._loadAnnotatorPrefs();
        Assert.strictEqual(loaded.tool, 'arrow');
        Assert.strictEqual(loaded.color, '#22c55e');
        Assert.strictEqual(loaded.size, 'lg');
    });

    test("ImageEditor: _evaluateCompressionEligibility valuta idoneità in base a stato broken, ref e formato", async () => {
        const origMode = AppState.storageMode;
        AppState.storageMode = 'idb';

        try {
            const brokenImg = document.createElement('img');
            brokenImg.setAttribute('data-image-ref', 'x.png');
            brokenImg.setAttribute('data-broken', 'true');
            const resBroken = await ImageManager._evaluateCompressionEligibility(brokenImg);
            Assert.isFalse(resBroken.needed);

            const noRefImg = document.createElement('img');
            const resNoRef = await ImageManager._evaluateCompressionEligibility(noRefImg);
            Assert.isFalse(resNoRef.needed);

            const pngImg = document.createElement('img');
            pngImg.setAttribute('data-image-ref', 'big_image.png');
            const resPng = await ImageManager._evaluateCompressionEligibility(pngImg);
            Assert.isTrue(resPng.needed);
        } finally {
            AppState.storageMode = origMode;
        }
    });

    test("ImageEditor: openAnnotator apre l'editor canvas, disattiva stili su crop, gestisce undo e chiusura", async () => {
        const img = document.createElement('img');
        img.setAttribute('data-image-ref', 'img_edit_test.png');
        img.src = SAMPLE_PNG_DATA_URL;

        try {
            await ImageManager.openAnnotator(img);
            const modal = document.getElementById('adv-image-editor-modal');
            const canvas = document.getElementById('imgEditorCanvas');
            const styleGroup = document.getElementById('imgEditorStyleGroup');
            const cropBtn = document.getElementById('imgToolCrop');
            const rectBtn = document.getElementById('imgToolRect');
            const colorBtn = document.getElementById('imgEditorColorBtn');
            const undoBtn = document.getElementById('imgToolUndo');
            const cancelBtn = document.getElementById('imgEditCancel');

            Assert.isNotNull(modal);
            Assert.isNotNull(canvas);
            Assert.isTrue(undoBtn.disabled);

            cropBtn.click();
            Assert.strictEqual(styleGroup.style.pointerEvents, 'none');

            rectBtn.click();
            Assert.strictEqual(styleGroup.style.pointerEvents, 'auto');

            colorBtn.click();
            Assert.isNotNull(document.getElementById('imgEditorDropdownMenu'));

            cancelBtn.click();
            Assert.isNull(document.getElementById('adv-image-editor-modal'));
            Assert.isNull(document.getElementById('imgEditorDropdownMenu'));
        } finally {
            const modal = document.getElementById('adv-image-editor-modal');
            if (modal) {
                if (typeof modal._cleanup === 'function') modal._cleanup();
                modal.remove();
            }
        }
    });

});