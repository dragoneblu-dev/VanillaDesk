/**
 * LinkManager.js
 * Gestisce i Tipi di Link (Esterni, Interni, File Locali testuali) e l'inserimento/modifica Video YouTube.
 * WORKSPACE: Auto-Loading per i file testuali referenziati con Path Relativo.
 * Inserimento pulito dei link senza Zero-Width Space parassiti.
 * Indicazione visiva della shortcut "[[" nel pannello di selezione link.
 * Centralizzata la funzione openLinkDirect per consentire l'apertura rapida tramite rotella mouse.
 * Raggruppamento con ancora iniziale esplicita per impedire che percorsi locali (es. C:\notepad.exe) vengano scambiati per URL web.
 * Rimozione del prefisso forzato "https://" dall'input URL.
 * Troncamento automatico a 60 caratteri del testo visualizzato quando corrisponde all'indirizzo web.
 * Ripristino di Editor.savedRange solo se il cursore non si trova già attivo e valido nell'editor.
 * Layout a tutta altezza (height: 100%, flex: 1) per il Drawer dei link, consentendo
 * alla textarea delle note opzionali di espandersi armoniosamente fino al footer.
 * Pulsante di copia negli appunti dell'indirizzo web dal popover contestuale fluttuante.
 * Riposizionamento automatico e restituzione del focus all'editor subito dopo
 * il link al termine della modifica, con blocco dello scroll { preventScroll: true } per impedire salti a inizio pagina.
 * YOUTUBE FILE PROTOCOL FALLBACK: Su protocollo file:// delega a WidgetManager.setupVideoShell evitando l'Errore 153.
 * Posizionamento orizzontale della toolbar contestuale dei link centrato sotto la coordinata del click.
 * In modifica di un link esistente con URL/percorso valorizzato, il focus viene posizionato sul campo "Testo da visualizzare".
 * PROTEZIONE MEDIA SU LINK: Se la selezione o il link in modifica contiene immagini o media inline,
 * disabilita il campo "Testo da visualizzare" e preserva intatti i nodi multimediali anziché sovrascriverli con testo semplice.
 * FIX PRESERVAZIONE TESTO DA VISUALIZZARE: Quando "Testo da visualizzare" è già valorizzato dal testo normale selezionato
 * (o in Link a File), l'inserimento dell'URL o la scelta del file non sovrascrivono la descrizione esistente.
 * FIX SAFE TEXT CONTENT: confirmFileLink in modifica usa textContent invece di innerHTML (coerente col ramo creazione).
 */

const LinkManager = {
    activeLink: null,
    editingLink: null,
    editingVideoWidgetId: null,
    currentFileLinkElement: null,
    isEditingMode: false,

    _decodeEntities: (htmlStr) => {
        if (!htmlStr) return '';
        const txt = document.createElement("textarea");
        txt.innerHTML = htmlStr;
        return txt.value;
    },

    _truncateUrl: (urlStr, maxLen = 60) => {
        if (!urlStr) return '';
        const trimmed = urlStr.trim();
        if (trimmed.length > maxLen) {
            return trimmed.substring(0, maxLen - 3) + '...';
        }
        return trimmed;
    },

    _selectionContainsMedia: () => {
        const mediaSelector = 'img, audio, video, iframe, svg';
        if (LinkManager.isEditingMode && LinkManager.editingLink) {
            return !!LinkManager.editingLink.querySelector(mediaSelector);
        }
        if (typeof Editor !== 'undefined' && Editor.savedRange && !Editor.savedRange.collapsed) {
            try {
                const frag = Editor.savedRange.cloneContents();
                if (frag && frag.querySelector && frag.querySelector(mediaSelector)) {
                    return true;
                }
            } catch (_) {}
        }
        return false;
    },

    // Riposiziona il cursore subito dopo il link in testo neutro e restituisce il focus all'editor senza muovere lo scroll
    _setCaretAfterLink: (linkElement) => {
        if (!linkElement || !document.body.contains(linkElement)) return;
        const editorEl = document.getElementById('noteContent');
        if (!editorEl) return;

        const scrollContainer = document.getElementById('editorScrollContent') || document.querySelector('.editor-scroll-content');
        const preservedScrollTop = scrollContainer ? scrollContainer.scrollTop : null;

        // Assicura che ci sia un nodo di testo neutro subito dopo il tag <a>
        let afterText = linkElement.nextSibling;
        if (!afterText || afterText.nodeType !== Node.TEXT_NODE) {
            afterText = document.createTextNode('');
            linkElement.parentNode.insertBefore(afterText, linkElement.nextSibling);
        }

        // Focus con preventScroll esplicito per non sbalzare la visualizzazione a inizio nota
        editorEl.focus({ preventScroll: true });

        const sel = window.getSelection();
        if (sel) {
            const newRange = document.createRange();
            newRange.setStart(afterText, 0);
            newRange.collapse(true);
            sel.removeAllRanges();
            sel.addRange(newRange);
            if (typeof Editor !== 'undefined') {
                Editor.savedRange = newRange.cloneRange();
            }
        }

        // Congela la posizione di scorrimento al pixel esatto in cui l'utente stava lavorando
        if (scrollContainer && preservedScrollTop !== null && scrollContainer.scrollTop !== preservedScrollTop) {
            scrollContainer.scrollTop = preservedScrollTop;
        }
    },

    openSelectionModal: () => {
        Editor.saveSelection();

        // Se l'utente aveva selezionato un'immagine tramite click (ImageManager.activeImage) senza range testuale attivo,
        // cattura l'immagine stessa in Editor.savedRange per consentire di trasformarla in link.
        if (typeof ImageManager !== 'undefined' && ImageManager.activeImage && document.body.contains(ImageManager.activeImage)) {
            if (!Editor.savedRange || Editor.savedRange.collapsed) {
                const imgRange = document.createRange();
                imgRange.selectNode(ImageManager.activeImage);
                Editor.savedRange = imgRange;
            }
        }

        UI.closeDrawer();
        LinkManager.isEditingMode = false;
        LinkManager.editingLink = null;
        LinkManager.editingVideoWidgetId = null;

        let selectedText = "";
        if (Editor.savedRange && !Editor.savedRange.collapsed) {
            selectedText = Editor.savedRange.toString().trim();
        }

        const localPathRegex = /^([a-zA-Z]:[\\/]|\\\\|file:\/\/\/|\.\/|\.\.\/|[\w\-]+\/)/i;
        const urlRegex = /^((https?:\/\/[^\s]+)|((www\.)?[a-zA-Z0-9\-\.]+\.[a-zA-Z]{2,}(\/[^\s]*)?(\.(html|php|jsp|asp|aspx))?))$/i;
        
        // Match base per catturare se l'utente ha evidenziato direttamente un link YT
        const ytRegex = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i;

        if (selectedText && localPathRegex.test(selectedText) && !urlRegex.test(selectedText)) {
            LinkManager.openFileModal(selectedText);
            return;
        }

        if (selectedText && urlRegex.test(selectedText)) {
            if (ytRegex.test(selectedText)) {
                LinkManager.openYoutubeModal(selectedText);
            } else {
                LinkManager.openExternalModal(selectedText);
            }
            return;
        }

        const html = `
            <div style="display:flex; flex-direction:column; gap:10px;">
                <div class="selection-card" onclick="LinkManager.selectType(event, 'internal')" style="position:relative;">
                    <span class="selection-icon" style="color:var(--accent-color);">${Icons.file}</span>
                    <div>
                        <div style="font-weight:bold">${I18n.t('link_manager.internal_link_title')} <span style="font-size:0.75rem; color:var(--accent-color); background:color-mix(in srgb, var(--accent-color) 12%, transparent); padding:2px 6px; border-radius:10px; margin-left:5px; font-family:monospace; font-weight:normal;">${I18n.t('link_manager.internal_link_badge')}</span></div>
                        <div style="font-size:0.8rem; color:var(--text-secondary)">${I18n.t('link_manager.internal_link_desc')}</div>
                    </div>
                </div>
                <div class="selection-card" onclick="LinkManager.selectType(event, 'external')">
                    <span class="selection-icon" style="color:var(--accent-color);">${Icons.globe}</span>
                    <div>
                        <div style="font-weight:bold">${I18n.t('link_manager.external_link_title')}</div>
                        <div style="font-size:0.8rem; color:var(--text-secondary)">${I18n.t('link_manager.external_link_desc')}</div>
                    </div>
                </div>
                <div class="selection-card" onclick="LinkManager.selectType(event, 'file')">
                    <span class="selection-icon" style="color:var(--accent-color);">${Icons.folderOpen}</span>
                    <div>
                        <div style="font-weight:bold">${I18n.t('link_manager.file_link_title')}</div>
                        <div style="font-size:0.8rem; color:var(--text-secondary)">${I18n.t('link_manager.file_link_desc')}</div>
                    </div>
                </div>
                <div class="selection-card" onclick="LinkManager.selectType(event, 'youtube')">
                    <span class="selection-icon" style="color:var(--danger-color);">${Icons.youtube}</span>
                    <div>
                        <div style="font-weight:bold">${I18n.t('link_manager.youtube_title')}</div>
                        <div style="font-size:0.8rem; color:var(--text-secondary)">${I18n.t('link_manager.youtube_desc')}</div>
                    </div>
                </div>
            </div>
        `;
        UI.openDrawer(`<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.link} ${I18n.t('link_manager.drawer_insert_title')}</span>`, html, null);
    },

    selectType: (e, type) => {
        if (e) e.stopPropagation();

        if (type === 'external') LinkManager.openExternalModal();
        else if (type === 'internal') LinkManager.openInternalModal();
        else if (type === 'file') LinkManager.openFileModal();
        else if (type === 'youtube') LinkManager.openYoutubeModal();
    },

    showFloatingMenu: (link, clickEvent = null) => {
        LinkManager.hideFloatingMenu();
        LinkManager.activeLink = link;

        const popover = document.createElement('div');
        popover.id = 'adv-link-popover';
        popover.className = 'adv-floating-popover';
        
        const svgOpen = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg>`;
        const svgEdit = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2" fill="none"><path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path><path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path></svg>`;

        let extraHtml = '';
        if (link.classList.contains('file-link')) {
            extraHtml = `
                <div style="width:1px; height:16px; background:var(--border-color); margin: 0 2px;"></div>
                <button onclick="LinkManager.copyFileLinkPath()" title="${I18n.t('link_manager.tooltip_copy_path')}">${Icons.clipboard}</button>
            `;
        } else if (!link.classList.contains('internal-link')) {
            // Link web standard: pulsante per copiare l'URL negli appunti
            extraHtml = `
                <div style="width:1px; height:16px; background:var(--border-color); margin: 0 2px;"></div>
                <button onclick="LinkManager.copyExternalLinkUrl()" title="${I18n.t('link_manager.tooltip_copy_link')}">${Icons.clipboard}</button>
            `;
        }

        popover.innerHTML = `
            <button onclick="LinkManager.openCurrentLink()" title="${I18n.t('link_manager.tooltip_open_link')}">${svgOpen}</button>
            <div style="width:1px; height:16px; background:var(--border-color); margin: 0 2px;"></div>
            <button onclick="LinkManager.editCurrentLink()" title="${I18n.t('link_manager.tooltip_edit_link')}">${svgEdit}</button>
            ${extraHtml}
        `;

        document.body.appendChild(popover);

        let targetRect = link.getBoundingClientRect();
        if (clickEvent && typeof clickEvent.clientY === 'number' && typeof link.getClientRects === 'function') {
            const rects = Array.from(link.getClientRects());
            const matchedRect = rects.find(r => clickEvent.clientY >= r.top && clickEvent.clientY <= r.bottom);
            if (matchedRect) targetRect = matchedRect;
        }

        let top = targetRect.bottom + window.scrollY + 5;
        let left = (clickEvent && typeof clickEvent.clientX === 'number')
            ? (clickEvent.clientX + window.scrollX - (popover.offsetWidth / 2))
            : (targetRect.left + window.scrollX);

        if (left < 10) left = 10;
        if (left + popover.offsetWidth > window.innerWidth - 10) {
            left = Math.max(10, window.innerWidth - popover.offsetWidth - 10);
        }
        if (top + popover.offsetHeight > window.innerHeight + window.scrollY) {
            top = targetRect.top + window.scrollY - popover.offsetHeight - 5;
        }

        popover.style.top = top + 'px';
        popover.style.left = left + 'px';

        popover.addEventListener('mousedown', e => { e.preventDefault(); e.stopPropagation(); });
        popover.addEventListener('click', e => e.stopPropagation());
    },

    hideFloatingMenu: () => {
        const existing = document.getElementById('adv-link-popover');
        if (existing) existing.remove();
        LinkManager.activeLink = null;
    },

    copyExternalLinkUrl: () => {
        if (!LinkManager.activeLink) return;
        const href = LinkManager.activeLink.href;
        if (!href) return;

        let cleanUrl = href.replace(/^https?:\/\/file:\/\/\//i, 'file:///');
        navigator.clipboard.writeText(cleanUrl).then(() => {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(I18n.t('link_manager.toast_url_copied'), "success");
            }
            LinkManager.hideFloatingMenu();
        }).catch(err => {
            console.error("Errore copia link web:", err);
        });
    },

    copyFileLinkPath: () => {
        if (!LinkManager.activeLink || !LinkManager.activeLink.dataset.filePath) return;
        
        const path = LinkManager.activeLink.dataset.filePath;
        let pathToCopy = path;
        
        // Verifica se il path è assoluto
        const isAbsolutePath = /^([a-zA-Z]:[\\/]|\\\\|file:\/\/\/)/i.test(path);
        
        // LIMITAZIONE BROWSER: Il browser non conosce il disco C:\ del Workspace aperto
        // tramite File System API. Generiamo un percorso parlante combinando il nome del Workspace.
        if (!isAbsolutePath && AppState.workspaceHandle) {
            pathToCopy = `[Workspace: ${AppState.workspaceHandle.name}]\\${path.replace(/\//g, '\\')}`;
        }

        navigator.clipboard.writeText(pathToCopy).then(() => {
            if (typeof UI !== 'undefined' && UI.showToast) {
                UI.showToast(!isAbsolutePath ? I18n.t('link_manager.toast_path_copied_relative') : I18n.t('link_manager.toast_path_copied_absolute'), "success");
            }
            LinkManager.hideFloatingMenu();
        });
    },

    editCurrentLink: () => {
        if (!LinkManager.activeLink) return;
        const link = LinkManager.activeLink;

        LinkManager.editingLink = link;
        LinkManager.isEditingMode = true;
        
        LinkManager.hideFloatingMenu();

        const range = document.createRange();
        range.selectNodeContents(link);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        Editor.saveSelection();

        const hasMedia = LinkManager._selectionContainsMedia();

        if (link.classList.contains('internal-link')) {
            LinkManager.openInternalModal(link.dataset.noteId, link.dataset.refId);
        } else if (link.classList.contains('file-link')) {
            LinkManager.openFileModal();
            setTimeout(() => {
                const nameEl = document.getElementById('fileLinkName');
                const pathEl = document.getElementById('fileLinkPath');
                const noteEl = document.getElementById('fileLinkNote');

                if (nameEl && !hasMedia) nameEl.value = link.innerText.replace('📄 ', '');
                if (pathEl) pathEl.value = link.dataset.filePath || '';
                if (noteEl) {
                    const noteVal = link.getAttribute('data-link-note') || '';
                    noteEl.value = LinkManager._decodeEntities(noteVal);
                }

                if (!hasMedia && pathEl && pathEl.value.trim() !== '' && nameEl) {
                    nameEl.focus();
                    nameEl.setSelectionRange(nameEl.value.length, nameEl.value.length);
                } else if (pathEl) {
                    pathEl.focus();
                    pathEl.setSelectionRange(pathEl.value.length, pathEl.value.length);
                }
            }, 50);
        } else {
            LinkManager.openExternalModal();
            setTimeout(() => {
                const urlEl = document.getElementById('externalLinkUrl');
                const textEl = document.getElementById('externalLinkText');
                const noteEl = document.getElementById('externalLinkNote');

                const rawAttrHref = (link.getAttribute('href') || '').trim();
                const cleanHref = rawAttrHref ? link.href.replace(/^https?:\/\/file:\/\/\//i, 'file:///') : '';

                if (urlEl) urlEl.value = cleanHref;
                if (textEl && !hasMedia) textEl.value = link.innerText;
                if (noteEl) {
                    const noteVal = link.getAttribute('data-link-note') || '';
                    noteEl.value = LinkManager._decodeEntities(noteVal);
                }

                if (!hasMedia && urlEl && urlEl.value.trim() !== '' && textEl) {
                    textEl.dataset.userEdited = textEl.value.trim() !== '' ? 'true' : '';
                    textEl.focus();
                    textEl.setSelectionRange(textEl.value.length, textEl.value.length);
                } else if (urlEl) {
                    urlEl.focus();
                    urlEl.setSelectionRange(urlEl.value.length, urlEl.value.length);
                }
            }, 50);
        }
    },

    // APERTURA DIRETTA DEL LINK (Delega al router centrale unificato)
    openLinkDirect: (link) => {
        if (!link || link.tagName !== 'A') return;
        if (typeof EventsGlobal !== 'undefined' && typeof EventsGlobal.openLinkDirectly === 'function') {
            EventsGlobal.openLinkDirectly(link);
        }
    },

    openCurrentLink: () => {
        const link = LinkManager.activeLink;
        if (!link || link.tagName !== 'A') return;

        LinkManager.hideFloatingMenu();
        LinkManager.openLinkDirect(link);
    },

    openExternalModal: (prefilledUrl = null) => {
        const title = LinkManager.isEditingMode ? `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.globe} ${I18n.t('link_manager.drawer_edit_web_link')}</span>` : `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.globe} ${I18n.t('link_manager.drawer_new_web_link')}</span>`;
        const btnLabel = LinkManager.isEditingMode ? I18n.t('link_manager.btn_save_changes') : I18n.t('link_manager.btn_insert_link');
        const hasMedia = LinkManager._selectionContainsMedia();
        const mediaPlaceholder = I18n.t('link_manager.media_preserved_placeholder');

        const html = `
            <div id="externalLinkDrawerContainer" style="display:flex; flex-direction:column; height:100%; gap:15px;">
                <div style="flex-shrink:0;">
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('link_manager.url_label')}</label>
                    <input type="text" id="externalLinkUrl" class="modern-input" placeholder="https://www.google.com" value="" style="margin-top:4px;">
                </div>
                <div style="flex-shrink:0;">
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('link_manager.display_text_label')}</label>
                    <input type="text" id="externalLinkText" class="modern-input" placeholder="${hasMedia ? mediaPlaceholder : 'Es: Cerca su Google'}" ${hasMedia ? `disabled value="${mediaPlaceholder}"` : ''} style="margin-top:4px; ${hasMedia ? 'opacity:0.55; cursor:not-allowed;' : ''}">
                </div>
                <div style="display:flex; flex-direction:column; flex:1; min-height:0;">
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold; margin-bottom:4px; flex-shrink:0;">${I18n.t('link_manager.notes_optional_label')}</label>
                    <textarea id="externalLinkNote" class="modern-input adv-scroll-container" style="resize:vertical; width:100%; flex:1; min-height:140px; font-size:0.85rem; line-height:1.5; padding:10px; box-sizing:border-box;" placeholder="${I18n.t('link_manager.notes_tooltip_placeholder')}"></textarea>
                </div>
            </div>
        `;
        const footer = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="LinkManager.confirmExternalLink()" style="gap:1px">${btnLabel} (Ctrl +<span style="display:inline-flex; vertical-align:middle;">${Icons.returnKey}</span>)</button>
        `;

        UI.openDrawer(title, html, footer);

        setTimeout(() => {
            const urlInput = document.getElementById('externalLinkUrl');
            const textInput = document.getElementById('externalLinkText');
            
            if (prefilledUrl) {
                let formattedUrl = prefilledUrl;
                
                formattedUrl = formattedUrl.replace(/^https?:\/\/file:\/\/\//i, 'file:///');
                
                const isLocalPath = /^([a-zA-Z]:[\\/]|\\\\)/i.test(formattedUrl);
                const hasProtocol = /^[a-zA-Z0-9+-.]+:/i.test(formattedUrl);
                
                if (isLocalPath) {
                    formattedUrl = 'file:///' + formattedUrl.replace(/\\/g, '/');
                } else if (!hasProtocol) {
                    formattedUrl = 'https://' + formattedUrl;
                }
                if (urlInput) urlInput.value = formattedUrl;
                
                let decodedText = prefilledUrl;
                try { decodedText = decodeURIComponent(prefilledUrl); } catch(e) { }
                if (textInput && !hasMedia) textInput.value = LinkManager._truncateUrl(decodedText, 60);

            } else if (!LinkManager.isEditingMode && !hasMedia) {
                let selectedText = "";
                if (Editor.savedRange && !Editor.savedRange.collapsed) {
                    selectedText = Editor.savedRange.toString().trim();
                }
                
                let decodedText = selectedText;
                try { decodedText = decodeURIComponent(selectedText); } catch(e) { }
                if (textInput && decodedText) {
                    const isUrlLike = /^(https?:\/\/|[a-zA-Z0-9\-\.]+\.[a-zA-Z]{2,})/i.test(decodedText);
                    textInput.value = isUrlLike ? LinkManager._truncateUrl(decodedText, 60) : decodedText;
                    if (!isUrlLike && textInput.value.trim() !== '') {
                        textInput.dataset.userEdited = 'true';
                    }
                }
            }

            // Sincronizzazione dinamica: se l'utente incolla o digita l'URL senza aver inserito un testo personalizzato,
            // il campo testo si popola in tempo reale con l'URL compatto a massimo 60 caratteri (escluso quando contiene media)
            if (urlInput && textInput) {
                urlInput.addEventListener('input', () => {
                    if (!textInput.disabled && !textInput.dataset.userEdited) {
                        textInput.value = LinkManager._truncateUrl(urlInput.value, 60);
                    }
                });
                if (!textInput.disabled) {
                    textInput.addEventListener('input', () => {
                        textInput.dataset.userEdited = textInput.value.trim() !== '' ? 'true' : '';
                    });
                }
                if (!LinkManager.isEditingMode) {
                    urlInput.focus();
                    if (prefilledUrl) urlInput.setSelectionRange(urlInput.value.length, urlInput.value.length);
                }
            }
        }, 50);
    },

    confirmExternalLink: () => {
        let url = document.getElementById('externalLinkUrl')?.value?.trim();
        const textEl = document.getElementById('externalLinkText');
        const hasMedia = LinkManager._selectionContainsMedia() || !!(textEl && textEl.disabled);
        const text = textEl?.value?.trim();
        let note = document.getElementById('externalLinkNote')?.value || '';
        
        if (!url || url === "https://") { alert(I18n.t('link_manager.alert_valid_url')); return; }

        url = url.replace(/^https?:\/\/file:\/\/\//i, 'file:///');

        const isLocalPath = /^([a-zA-Z]:[\\/]|\\\\)/i.test(url);
        const hasProtocol = /^[a-zA-Z0-9+-.]+:/i.test(url);

        if (isLocalPath) {
            url = 'file:///' + url.replace(/\\/g, '/');
        } else if (!hasProtocol) {
            url = 'https://' + url;
        }

        let displayText = text;
        if (!hasMedia) {
            // Limita il testo visualizzato a 60 caratteri se l'utente non ha specificato un titolo o se coincide con l'URL
            if (!displayText) {
                displayText = LinkManager._truncateUrl(url, 60);
            } else if (displayText === url || displayText.startsWith('http://') || displayText.startsWith('https://')) {
                displayText = LinkManager._truncateUrl(displayText, 60);
            }
        }

        note = note.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

        UI.closeDrawer();
        
        if (LinkManager.isEditingMode && LinkManager.editingLink) {
            Editor.saveSnapshot();
            const targetLink = LinkManager.editingLink;
            targetLink.href = url;
            if (!hasMedia) {
                targetLink.textContent = displayText;
            }
            
            targetLink.removeAttribute('title'); 

            if (note) {
                targetLink.setAttribute('data-link-note', note);
            } else {
                targetLink.removeAttribute('data-link-note');
            }

            LinkManager.editingLink = null;
            LinkManager.isEditingMode = false;
            Store.triggerAutoSave();
            LinkManager._setCaretAfterLink(targetLink);
        } else {
            const link = document.createElement('a');
            link.href = url;
            link.target = "_blank";
            
            if (note) link.setAttribute('data-link-note', note);
            
            link.style.cursor = "pointer";
            if (!hasMedia) {
                link.textContent = displayText;
            }
            LinkManager.insertNodeAtSelection(link, hasMedia);
        }
    },

    openInternalModal: (targetNoteId = null, targetRefId = null) => {
        const title = LinkManager.isEditingMode ? `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.file} ${I18n.t('link_manager.drawer_change_internal_note')}</span>` : `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.file} ${I18n.t('link_manager.drawer_select_internal_note')}</span>`;

        UI.DocumentBrowser.open('link', title, (item) => {
            const anchor = (item.refType === 'chapter') ? item.title : null;
            let displayTitle = item.noteTitle || item.title;
            if (item.refType !== 'note' && item.refType !== 'chapter') {
                displayTitle = item.title;
            }
            
            if (LinkManager.editingLink) {
                LinkManager.isEditingMode = true;
            }

            LinkManager.insertInternalLinkDOM(item.noteId, displayTitle, anchor, item.refId);
        }, { noteId: targetNoteId, refId: targetRefId }); 
    },

    insertInternalLinkDOM: (noteId, noteTitle, anchor = null, refId = null) => {
        const hasMedia = LinkManager._selectionContainsMedia();
        UI.closeDrawer();
        const label = anchor ? anchor : noteTitle;

        if (LinkManager.isEditingMode && LinkManager.editingLink) {
            Editor.saveSnapshot();
            const targetLink = LinkManager.editingLink;
            targetLink.dataset.noteId = noteId;
            
            if (anchor) targetLink.dataset.anchor = anchor;
            else delete targetLink.dataset.anchor;

            if (refId) targetLink.dataset.refId = refId;
            else delete targetLink.dataset.refId;

            if (!hasMedia) {
                targetLink.textContent = label;
            }
            LinkManager.editingLink = null;
            LinkManager.isEditingMode = false;
            Store.triggerAutoSave();
            LinkManager._setCaretAfterLink(targetLink);
        } else {
            const link = document.createElement('a');
            link.href = "#";
            link.className = "internal-link";
            link.dataset.noteId = noteId;
            
            if (anchor) link.dataset.anchor = anchor;
            if (refId) link.dataset.refId = refId;
            
            if (!hasMedia) {
                link.textContent = label;
            }
            LinkManager.insertNodeAtSelection(link, hasMedia);
        }
    },

    browseLocalFile: () => {
        const input = document.createElement('input');
        input.type = 'file';
        input.onchange = e => {
            if(e.target.files.length > 0) {
                const file = e.target.files[0];
                const nameEl = document.getElementById('fileLinkName');
                if (nameEl && !nameEl.disabled && !nameEl.value.trim()) nameEl.value = file.name;
                document.getElementById('fileLinkPath').value = "C:\\...\\" + file.name;
                UI.showToast(I18n.t('link_manager.toast_browse_security_warning'), "warning");
            }
        };
        input.click();
    },

    openFileModal: (prefilledPath = null) => {
        const title = LinkManager.isEditingMode ? `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.folderOpen} ${I18n.t('link_manager.drawer_edit_file_link')}</span>` : `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.folderOpen} ${I18n.t('link_manager.drawer_new_file_link')}</span>`;
        const btnLabel = LinkManager.isEditingMode ? I18n.t('link_manager.btn_save_changes') : I18n.t('link_manager.btn_insert_link');
        const hasMedia = LinkManager._selectionContainsMedia();
        const mediaPlaceholder = I18n.t('link_manager.media_preserved_placeholder');

        const html = `
            <div id="fileLinkDrawerContainer" style="display:flex; flex-direction:column; height:100%; gap:15px;">
                <div style="background: color-mix(in srgb, var(--accent-color) 8%, transparent); border: 1px solid color-mix(in srgb, var(--accent-color) 25%, transparent); padding: 10px; border-radius: 6px; font-size: 0.8rem; color: var(--text-secondary); flex-shrink:0;">
                    ${I18n.t('link_manager.file_path_info_banner')}
                </div>
                <div style="flex-shrink:0;">
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('link_manager.file_path_label')}</label>
                    <input type="text" id="fileLinkPath" class="modern-input" placeholder="Es: C:\\Logs\\error.log oppure cartella/file.txt" style="margin-top:5px;">
                </div>
                <div style="flex-shrink:0;">
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('link_manager.display_text_label')}</label>
                    <div style="display:flex; gap:10px; margin-top:5px;">
                        <input type="text" id="fileLinkName" class="modern-input" placeholder="${hasMedia ? mediaPlaceholder : 'Es: Log Errori'}" ${hasMedia ? `disabled value="${mediaPlaceholder}"` : ''} style="flex:1; ${hasMedia ? 'opacity:0.55; cursor:not-allowed;' : ''}">
                        <button class="btn" onclick="LinkManager.browseLocalFile()" style="padding:0 15px;"><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.search} ${I18n.t('link_manager.btn_browse')}</span></button>
                    </div>
                </div>
                <div style="display:flex; flex-direction:column; flex:1; min-height:0;">
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold; margin-bottom:4px; flex-shrink:0;">${I18n.t('link_manager.notes_optional_label')}</label>
                    <textarea id="fileLinkNote" class="modern-input adv-scroll-container" style="resize:vertical; width:100%; flex:1; min-height:120px; font-size:0.85rem; line-height:1.5; padding:10px; box-sizing:border-box;" placeholder="${I18n.t('link_manager.file_notes_placeholder')}"></textarea>
                </div>
            </div>
        `;
        const footer = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="LinkManager.confirmFileLink()" title="${btnLabel} (Ctrl+Invio)">${btnLabel}</button>
        `;

        UI.openDrawer(title, html, footer);

        setTimeout(() => {
            const nameEl = document.getElementById('fileLinkName');
            if (prefilledPath && !LinkManager.isEditingMode) {
                document.getElementById('fileLinkPath').value = prefilledPath;
                let filename = prefilledPath.split(/[\\/]/).pop() || I18n.t('link_manager.default_file_name');
                if (nameEl && !hasMedia) nameEl.value = filename;
            } else if (!LinkManager.isEditingMode && !hasMedia) {
                let selectedText = "";
                if (Editor.savedRange && !Editor.savedRange.collapsed) {
                    selectedText = Editor.savedRange.toString().trim();
                }
                if (selectedText && nameEl) nameEl.value = selectedText;
            }
            
            if (!LinkManager.isEditingMode) {
                const fileInput = document.getElementById('fileLinkPath');
                if (fileInput) fileInput.focus();
            }
        }, 50);
    },

    confirmFileLink: () => {
        const nameEl = document.getElementById('fileLinkName');
        const hasMedia = LinkManager._selectionContainsMedia() || !!(nameEl && nameEl.disabled);
        const name = nameEl?.value || I18n.t('link_manager.default_file_name');
        const path = document.getElementById('fileLinkPath')?.value;
        let note = document.getElementById('fileLinkNote')?.value || '';

        if (!path) { alert(I18n.t('link_manager.alert_valid_path')); return; }

        note = note.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

        UI.closeDrawer();

        if (LinkManager.isEditingMode && LinkManager.editingLink) {
            Editor.saveSnapshot();
            const targetLink = LinkManager.editingLink;
            targetLink.dataset.filePath = path;
            
            targetLink.removeAttribute('title'); 

            if (note) {
                targetLink.setAttribute('data-link-note', note);
            } else {
                targetLink.removeAttribute('data-link-note');
            }

            if (!hasMedia) {
                targetLink.textContent = `📄 ${name}`;
            }
            LinkManager.editingLink = null;
            LinkManager.isEditingMode = false;
            Store.triggerAutoSave();
            LinkManager._setCaretAfterLink(targetLink);
        } else {
            const link = document.createElement('a');
            link.href = "#";
            link.className = "file-link";
            link.dataset.filePath = path;
            
            if (note) link.setAttribute('data-link-note', note);
            
            if (!hasMedia) {
                link.textContent = `📄 ${name}`;
            }
            LinkManager.insertNodeAtSelection(link, hasMedia);
        }
    },

    // -------------------------------------------------------------
    // VIDEO YOUTUBE (WIDGET SHELL ISOLATA)
    // -------------------------------------------------------------
    editYoutubeWidget: (widgetId) => {
        const wrapper = document.getElementById(widgetId);
        if (!wrapper) return;

        const iframe = wrapper.querySelector('iframe');
        const rawSrc = iframe ? (iframe.getAttribute('src') || iframe.getAttribute('data-src') || '') : '';
        const match = rawSrc.match(/embed\/([^?&]+)/);
        const currentUrl = match ? `https://www.youtube.com/watch?v=${match[1]}` : '';

        LinkManager.editingVideoWidgetId = widgetId;
        if (typeof UI !== 'undefined' && UI.Menu) UI.Menu.closeAll(true);
        LinkManager.openYoutubeModal(currentUrl, true);
    },

    openYoutubeModal: (prefilledUrl = null, isEditing = false) => {
        if (!isEditing) {
            LinkManager.editingVideoWidgetId = null;
        }

        const titleText = isEditing ? I18n.t('link_manager.drawer_edit_youtube') : I18n.t('link_manager.drawer_embed_youtube');
        const btnLabel = isEditing ? I18n.t('link_manager.btn_save_changes') : I18n.t('link_manager.btn_insert_video');
        const title = `<span style="display:inline-flex; align-items:center; gap:5px; color:var(--danger-color);">${Icons.youtube} ${titleText}</span>`;
        const html = `
            <div id="youtubeDrawerContainer" style="display:flex; flex-direction:column; gap:15px;">
                <div style="font-size:0.85rem; color:var(--text-secondary); background:color-mix(in srgb, var(--accent-color) 8%, transparent); border:1px solid color-mix(in srgb, var(--accent-color) 25%, transparent); padding:10px; border-radius:6px; line-height:1.5;">
                    ${I18n.t('link_manager.youtube_banner_info')}
                </div>
                <div>
                    <label style="font-size:0.8rem; color:var(--text-secondary); font-weight:bold;">${I18n.t('link_manager.youtube_url_label')}</label>
                    <input type="text" id="youtubeUrlInput" class="modern-input" placeholder="Es: https://www.youtube.com/watch?v=12345abcdef">
                </div>
            </div>
        `;
        const footer = `
            <button class="btn" onclick="UI.closeDrawer()">${I18n.t('common.cancel')}</button>
            <button class="btn btn-primary" onclick="LinkManager.confirmYoutube()" title="${btnLabel} (Ctrl+Invio)">${btnLabel}</button>
        `;
        
        UI.openDrawer(title, html, footer);

        setTimeout(() => {
            const urlInput = document.getElementById('youtubeUrlInput');
            if (prefilledUrl && urlInput) {
                urlInput.value = prefilledUrl;
            }
            if (urlInput) {
                urlInput.focus();
                if (isEditing) urlInput.select();
            }
        }, 50);
    },

    confirmYoutube: () => {
        let url = document.getElementById('youtubeUrlInput')?.value?.trim();
        if (!url) { alert(I18n.t('link_manager.alert_enter_youtube_url')); return; }

        // Estrazione dell'ID Video
        const ytRegex = /(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i;
        const match = url.match(ytRegex);

        if (!match || match[1].length !== 11) {
            alert(I18n.t('link_manager.alert_invalid_youtube_id'));
            return;
        }

        const videoId = match[1];
        const embedUrl = `https://www.youtube.com/embed/${videoId}`;
        const editingWidgetId = LinkManager.editingVideoWidgetId;
        LinkManager.editingVideoWidgetId = null;

        UI.closeDrawer();
        Editor.saveSnapshot();

        // MODALITÀ MODIFICA LINK DI WIDGET ESISTENTE
        if (editingWidgetId) {
            const wrapper = document.getElementById(editingWidgetId);
            if (wrapper) {
                const iframe = wrapper.querySelector('iframe');
                const isFileProtocol = window.location.protocol === 'file:';
                if (iframe) {
                    if (isFileProtocol) {
                        iframe.setAttribute('data-src', embedUrl);
                        iframe.removeAttribute('src');
                    } else {
                        iframe.setAttribute('src', embedUrl);
                        iframe.removeAttribute('data-src');
                    }
                }
                wrapper.querySelectorAll('.yt-file-protocol-fallback').forEach(el => el.remove());

                if (typeof WidgetManager.setupVideoShell === 'function') {
                    WidgetManager.setupVideoShell(wrapper, videoId, true);
                }

                Store.triggerAutoSave();
                return;
            }
        }

        // MODALITÀ INSERIMENTO NUOVO WIDGET
        Editor.restoreSelection();

        const widgetId = 'adv_vid_' + Store.generateId();
        const isFileProtocol = window.location.protocol === 'file:';
        const srcAttr = isFileProtocol ? `data-src="${embedUrl}"` : `src="${embedUrl}"`;
        const displayStyle = isFileProtocol ? 'display:none;' : 'display:block;';
        const iframeHTML = `<iframe ${srcAttr} width="100%" height="400" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" allowfullscreen style="border-radius:6px; background:#000; height:400px; ${displayStyle}"></iframe>`;
        
        const wrapper = WidgetManager.createShell('video', widgetId, iframeHTML);
        wrapper.setAttribute('data-video-height', '400');
        
        const sel = window.getSelection();
        let node = sel.rangeCount > 0 ? sel.getRangeAt(0).commonAncestorContainer : null;
        if(node && node.nodeType === 3) node = node.parentNode;

        if (node && node.closest('.widget-type-columns, .simple-table-wrapper')) {
            alert(I18n.t('link_manager.alert_widget_in_columns_barrier'));
            return;
        }

        let targetBlock = node ? node.closest('p, div, li, h1, h2, h3, h4, h5, h6') : null;
        const isEmptyBlock = targetBlock && targetBlock.id !== 'noteContent' && targetBlock.textContent.replace(/[\u200B\n\r]/g, '').trim() === '';

        if (isEmptyBlock) {
            targetBlock.parentNode.replaceChild(wrapper, targetBlock);
        } else {
            if (sel.rangeCount) {
                const range = sel.getRangeAt(0);
                range.deleteContents();
                range.insertNode(wrapper);
            } else {
                document.getElementById('noteContent').appendChild(wrapper);
            }
        }

        const p = document.createElement('p'); 
        p.innerHTML = '<br>';
        wrapper.parentNode.insertBefore(p, wrapper.nextSibling);

        if (typeof WidgetManager.setupVideoShell === 'function') {
            WidgetManager.setupVideoShell(wrapper, videoId, true);
        }

        Store.triggerAutoSave();
    },

    insertNodeAtSelection: (node, preserveMediaSelection = false) => {
        if (typeof Editor !== 'undefined') Editor.saveSnapshot();

        if (typeof ImageManager !== 'undefined') {
            if (typeof ImageManager.hideResizerOverlay === 'function') ImageManager.hideResizerOverlay();
            if (typeof ImageManager.hideFloatingMenu === 'function') ImageManager.hideFloatingMenu();
        }
        
        const sel = window.getSelection();
        const editorEl = document.getElementById('noteContent');

        // Se il cursore NON è già attivo dentro l'editor (oppure stiamo preservando un range multimediale salvato)
        if (typeof Editor !== 'undefined' && Editor.savedRange) {
            const isLiveInEditor = sel && sel.rangeCount > 0 && editorEl && editorEl.contains(sel.anchorNode);
            if (!isLiveInEditor || preserveMediaSelection) {
                try {
                    sel.removeAllRanges();
                    sel.addRange(Editor.savedRange);
                } catch (_) {}
            }
            Editor.savedRange = null;
        }

        if (!sel.rangeCount) return;

        const range = sel.getRangeAt(0);
        if (preserveMediaSelection && !range.collapsed) {
            const extractedFrag = range.extractContents();
            // Se l'estrazione contiene un singolo <p> (es. click su immagine avvolta in <p>), srotola i figli per evitare <p> dentro <a>
            if (extractedFrag.children.length === 1 && extractedFrag.firstElementChild.tagName === 'P') {
                const singleP = extractedFrag.firstElementChild;
                while (singleP.firstChild) node.appendChild(singleP.firstChild);
            } else {
                node.appendChild(extractedFrag);
            }
        } else {
            range.deleteContents();
        }
        range.insertNode(node);
        
        // Riposiziona il cursore subito dopo il link preservando lo scroll
        LinkManager._setCaretAfterLink(node);
        Store.triggerAutoSave();
    },

    // -------------------------------------------------------------
    // VISUALIZZATORE FILE TESTUALI (E Auto-Loading per Path Relativi)
    // -------------------------------------------------------------
    openViewer: async (path, linkElement = null) => {
        const modal = document.getElementById('fileViewerModal');
        const pathInput = document.getElementById('viewerPath');
        const contentDiv = document.getElementById('viewerContent');
        const emptyState = document.getElementById('viewerEmptyState');
        const btnCopy = document.getElementById('btnCopyContent');
        const btnReplace = document.getElementById('btnReplaceContent');
        const findInput = document.getElementById('viewerFindInput');
        const replaceInput = document.getElementById('viewerReplaceInput');

        LinkManager.currentFileLinkElement = linkElement;

        let lastFindValue = "";
        if (linkElement && linkElement.hasAttribute('data-last-find')) {
            lastFindValue = linkElement.getAttribute('data-last-find');
        }
        findInput.value = lastFindValue;
        replaceInput.value = "";

        pathInput.value = path;
        contentDiv.innerText = "";
        emptyState.style.display = "block";

        btnCopy.disabled = true;
        btnCopy.style.opacity = "0.6";
        btnCopy.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.clipboard} ${I18n.t('link_manager.viewer_step3_copy')}</span>`;

        btnReplace.disabled = true;
        btnReplace.style.opacity = "0.6";

        modal.classList.remove('hidden');

        // WORKSPACE: Tenta l'auto-lettura del file se il path è Relativo
        const isAbsolutePath = /^([a-zA-Z]:[\\/]|\\\\|file:\/\/\/)/i.test(path);
        
        if (!isAbsolutePath && AppState.workspaceHandle) {
            try {
                emptyState.style.display = "block";
                emptyState.innerHTML = `<span style="color:var(--text-secondary);">${Icons.hourglass} ${I18n.t('link_manager.viewer_loading_workspace')}</span>`;
                
                // Normalizza path rimuovendo .\ iniziali o usando / al posto di \
                let normalizedPath = path.replace(/\\/g, '/').replace(/^\.\//, '');
                
                // Pulizia intelligente: se l'utente ha inserito il nome del workspace nel path (sbagliando), lo ignoriamo
                if (normalizedPath.startsWith(AppState.workspaceHandle.name + '/')) {
                    normalizedPath = normalizedPath.substring(AppState.workspaceHandle.name.length + 1);
                }

                const pathParts = normalizedPath.split('/').filter(p => p);
                let currentDirHandle = AppState.workspaceHandle;
                
                // Naviga l'albero delle directory tranne l'ultimo elemento (che è il file)
                for (let i = 0; i < pathParts.length - 1; i++) {
                    currentDirHandle = await currentDirHandle.getDirectoryHandle(pathParts[i]);
                }
                
                // Recupera il file finale
                const fileName = pathParts[pathParts.length - 1];
                const fileHandle = await currentDirHandle.getFileHandle(fileName);
                const file = await fileHandle.getFile();
                
                // Verifichiamo se è un file testuale ragionevole prima di bloccare la RAM
                if (file.size > 5 * 1024 * 1024) { 
                    throw new Error(I18n.t('link_manager.error_file_too_large_5mb'));
                }
                
                const text = await file.text();
                
                // Popoliamo il Viewer
                contentDiv.innerText = text;
                emptyState.style.display = "none";

                btnCopy.disabled = false;
                btnCopy.style.opacity = "1";

                btnReplace.disabled = false;
                btnReplace.style.opacity = "1";

            } catch (err) {
                console.warn("[LINK-MANAGER] Impossibile eseguire l'Auto-Load del file relativo dal Workspace:", err);
                emptyState.style.display = "block";
                emptyState.innerHTML = `
                    <div style="margin-bottom:10px; display:inline-flex; align-items:center; justify-content:center; color:var(--text-secondary); opacity:0.5;">${Icons.lock}</div>
                    <div style="color:var(--danger-color); font-weight:bold; margin-bottom:5px;">${I18n.t('link_manager.viewer_error_title')}</div>
                    <div style="font-size:0.85rem; color:var(--danger-color); max-width:80%;">
                        ${I18n.t('link_manager.viewer_error_reason')} ${err.message}<br><br>
                        ${I18n.t('link_manager.viewer_error_verify')}<br>
                        <code>${path}</code><br>
                        (Controlla le doppie estensioni come .txt.txt o gli errori di battitura)
                    </div>
                    <br><br>${I18n.t('link_manager.viewer_error_manual_hint')}
                `;
            }
        } else {
            emptyState.style.display = "block";
            emptyState.innerHTML = `
                <div style="margin-bottom:10px; display:inline-flex; align-items:center; justify-content:center; color:var(--text-secondary); opacity:0.5;">${Icons.lock}</div>
                <div>${I18n.t('link_manager.viewer_security_warning')}</div>
                <div style="margin-top:10px; font-size:0.85rem;">${I18n.t('link_manager.viewer_click_to_open_hint')}</div>
            `;
        }
    },

    closeViewer: () => {
        document.getElementById('fileViewerModal').classList.add('hidden');
        LinkManager.currentFileLinkElement = null;
    },

    copyViewerPath: () => {
        const input = document.getElementById('viewerPath');
        input.select();
        document.execCommand('copy');
    },

    replaceContent: () => {
        const findInput = document.getElementById('viewerFindInput');
        const replaceInput = document.getElementById('viewerReplaceInput');
        const contentDiv = document.getElementById('viewerContent');
        const btn = document.getElementById('btnReplaceContent');

        const findStr = findInput.value;
        const replaceStr = replaceInput.value;

        if (!findStr || !contentDiv.innerText) return;

        const text = contentDiv.innerText;
        contentDiv.innerText = text.split(findStr).join(replaceStr);

        if (LinkManager.currentFileLinkElement) {
            LinkManager.currentFileLinkElement.setAttribute('data-last-find', findStr);
            if (typeof UI !== 'undefined' && UI.handleEditorInput) {
                UI.handleEditorInput();
            }
        }

        const origText = btn.innerHTML;
        btn.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.checkCircle} ${I18n.t('link_manager.btn_done')}</span>`;
        btn.classList.add('btn-primary');
        setTimeout(() => {
            btn.innerHTML = origText;
            btn.classList.remove('btn-primary');
        }, 1500);
    },

    copyViewerContent: () => {
        const content = document.getElementById('viewerContent').innerText;
        if (!content) return;
        navigator.clipboard.writeText(content).then(() => {
            const btn = document.getElementById('btnCopyContent');
            const originalText = btn.innerHTML;
            btn.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.checkCircle} ${I18n.t('common.copied')}</span>`;
            btn.classList.add('btn-primary');
            setTimeout(() => {
                btn.innerHTML = originalText;
                btn.classList.remove('btn-primary');
            }, 1500);
        });
    },

    loadFileContent: async () => {
        try {
            const [fileHandle] = await window.showOpenFilePicker();
            const file = await fileHandle.getFile();
            const text = await file.text();
            const contentDiv = document.getElementById('viewerContent');
            const emptyState = document.getElementById('viewerEmptyState');
            const btnCopy = document.getElementById('btnCopyContent');
            const btnReplace = document.getElementById('btnReplaceContent');

            contentDiv.innerText = text;
            emptyState.style.display = "none";

            btnCopy.disabled = false;
            btnCopy.style.opacity = "1";

            btnReplace.disabled = false;
            btnReplace.style.opacity = "1";

        } catch (err) {
            console.log("Apertura annullata o errore:", err);
        }
    }
};