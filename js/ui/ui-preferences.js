/**
 * ui-preferences.js
 * Sottomodulo di UI.
 * Gestione delle impostazioni dell'utente (Salvataggio in LocalStorage), 
 * temi, carattere predefinito dell'editor, Toggle di layout dell'editor e inizializzazione dei Tooltip.
 * Menu principale gestito interamente tramite UI.Menu.buildContextMenu.
 * Integrazione nativa dell'opzione "Workspace nel Browser (IDB)..." e "Carica Backup JSON..." nel sottomenu Importa.
 * Se il browser non supporta showDirectoryPicker (Firefox, Safari), le voci di cartella
 * fisica rimangono visibili nel menu ma disattivate con tooltip esplicativo per non disorientare l'utente.
 * Attivazione di default dell'Edit Continuo al primo avvio o su nuovi Workspace.
 * Le checkbox delle To-Do list (.adv-checklist) restano attive e cliccabili anche in modalità lettura (escluso Cestino).
 * Esclusione di .link-modal-overlay e #advRelationPeekModalOverlay dal listener di chiusura del Drawer,
 * ed esclusione di #navHistoryPreviewBox dal listener di chiusura menu in capture phase per consentirne il click diretto.
 * Protezione del tooltip custom (#advCustomTooltip) quando il cursore passa sopra i nodi nella sidebar.
 * Anteprima on-the-fly della thumbnail YouTube al passaggio del mouse sui link <a> di YouTube (markup compatto con white-space:normal per evitare righe vuote da pre-wrap).
 * Anteprima dei link interni (.internal-link) al passaggio del mouse tramite riuso diretto di UI.DocumentBrowser.showPreview.
 * Soppressione del tooltip custom sugli elementi già attivi con toolbar contestuale e anti-collisione con i popover fluttuanti.
 * Chiusura immediata del tooltip custom all'avvio di qualsiasi operazione di drag & drop (dragstart).
 * Sincronizzazione evidenziazioni e contatore ricerca al cambio modalità Modifica/Lettura in toggleEditMode.
 * Aggiunta del tema "Arancio & Bianco" (orange) nel menu Tema Colori e supporto a --shell-bg nello swatch a 4 spicchi.
 * FIX TOGGLE CLOSE MENU: Nel listener click in capture phase registra UI.Menu._toggledOffAnchor prima di closeAll(false) se il click colpisce il pulsante che ha aperto il menu corrente.
 */

Object.assign(UI, {
    _getThemeSwatchesIcon: (themeName = null) => {
        const svg = `<svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
            <path d="M8 8 L8 0.8 A7.2 7.2 0 0 1 15.2 8 Z" fill="var(--accent-color)"></path>
            <path d="M8 8 L15.2 8 A7.2 7.2 0 0 1 8 15.2 Z" fill="var(--accent-hover)"></path>
            <path d="M8 8 L8 15.2 A7.2 7.2 0 0 1 0.8 8 Z" fill="var(--bg-color)"></path>
            <path d="M8 8 L0.8 8 A7.2 7.2 0 0 1 8 0.8 Z" fill="var(--shell-bg, var(--sidebar-bg))"></path>
            <circle cx="8" cy="8" r="7.2" fill="none" stroke="rgba(128,128,128,0.45)" stroke-width="0.8"></circle>
        </svg>`;

        if (!themeName) {
            return `<span style="display:inline-flex; align-items:center;">${svg}</span>`;
        }

        // Isola dai valori ereditati da body[data-theme="..."] ripristinando i token base di :root sul wrapper esterno
        const rootStyle = getComputedStyle(document.documentElement);
        const tp = rootStyle.getPropertyValue('--sidebar-bg').trim();
        const ts = rootStyle.getPropertyValue('--bg-color').trim();
        const ac = rootStyle.getPropertyValue('--accent-color').trim();
        const ah = rootStyle.getPropertyValue('--accent-hover').trim();
        const resetVars = `--sidebar-bg:${tp}; --shell-bg:var(--sidebar-bg); --bg-color:${ts}; --accent-color:${ac}; --accent-hover:${ah};`;

        const innerAttr = themeName === 'light'
            ? `style="display:inline-flex; align-items:center;"`
            : `data-theme="${themeName}" style="display:inline-flex; align-items:center; background:transparent !important;"`;

        return `<span style="display:inline-flex; align-items:center; ${resetVars}"><span ${innerAttr}>${svg}</span></span>`;
    },

    toggleMainMenu: (e) => {
        if (e) e.stopPropagation();
        
        const existing = document.querySelector('.adv-dropdown.main-menu-portal');
        UI.Menu.closeAll(true);
        if (existing && e) return;

        const currentTheme = localStorage.getItem('theme') || 'light';
        const currentEditorFont = localStorage.getItem('pronotes_editor_font') || 'ff-default';
        const currentLang = I18n.lang || I18n.currentLang || 'it';
        const chk = ' <span style="color:var(--accent-color); font-weight:bold; float:right;">✓</span>';
        const fontIconHtml = '<span style="font-size:0.70rem; font-weight:bold; line-height:1;">Ft</span>';
        
        const trashCount = AppState.notes ? AppState.notes.filter(n => n.deletedAt).length : 0;
        const currentWidth = document.documentElement.style.getPropertyValue('--page-max-width');
        const isFullWidth = currentWidth === '100%';

        // Rilevamento supporto File System Access API (Chromium vs Firefox/Safari)
        const hasFsaa = typeof window.showDirectoryPicker === 'function';
        const fsaaUnsupportedTooltip = I18n.t('menu.fsaa_unsupported_tooltip') || 
            "Non supportato su questo browser. Richiede Google Chrome, Microsoft Edge, Brave o Opera.";

        const items = [
            {
                icon: Icons.folderOpen,
                label: I18n.t('menu.new_workspace'),
                disabled: !hasFsaa,
                title: !hasFsaa ? fsaaUnsupportedTooltip : undefined,
                onClick: () => {
                    if (hasFsaa) Store.createWorkspace(true);
                }
            },
            {
                icon: Icons.folder,
                label: I18n.t('menu.open_workspace'),
                disabled: !hasFsaa,
                title: !hasFsaa ? fsaaUnsupportedTooltip : undefined,
                onClick: () => {
                    if (hasFsaa) Store.openWorkspace();
                }
            },
            {
                icon: Icons.globe,
                label: I18n.t('menu.browser_workspaces'),
                onClick: () => UI.openBrowserWorkspaceManager()
            },
            {
                icon: Icons.trash,
                label: I18n.t('menu.trash'),
                badge: trashCount > 0 ? trashCount : null,
                badgeColor: 'var(--danger-color)',
                onClick: () => UI.Trash.open()
            },
            { type: 'divider' },
            {
                icon: Icons.import || '📥',
                label: I18n.t('menu.import'),
                type: 'submenu',
                items: [
                    {
                        icon: Icons.file,
                        label: I18n.t('menu.load_json'),
                        onClick: () => Store.loadSnapshot()
                    },
                    { type: 'divider' },
                    {
                        icon: Icons.lightning || '📦',
                        label: I18n.t('menu.install_modpack'),
                        onClick: () => PackageManager.importModpack()
                    },
                    {
                        icon: Icons.import || '📥',
                        label: I18n.t('menu.import_obsidian'),
                        disabled: !hasFsaa,
                        title: !hasFsaa ? fsaaUnsupportedTooltip : undefined,
                        onClick: () => {
                            if (typeof ObsidianImporter !== 'undefined' && hasFsaa) {
                                ObsidianImporter.openModal();
                            }
                        }
                    },
                    {
                        icon: Icons.file,
                        label: I18n.t('menu.import_markdown'),
                        onClick: () => ExportManager.importMarkdown()
                    },
                    { type: 'divider' },
                    {
                        icon: Icons.book || Icons.file,
                        label: I18n.t('menu.import_onenote'),
                        onClick: () => {
                            Manual.open();
                            setTimeout(() => {
                                const el = document.getElementById('sec-11-onenote');
                                const target = el ? (el.closest('li') || el) : null;
                                if (target) {
                                    target.scrollIntoView({ behavior: 'instant', block: 'start' });
                                    target.style.transition = 'background 0.5s';
                                    target.style.background = 'var(--accent-soft-bg)';
                                    setTimeout(() => { target.style.background = ''; }, 1500);
                                }
                            }, 50);
                        }
                    }
                ]
            },
            {
                icon: Icons.export,
                label: I18n.t('menu.export_doc'),
                onClick: () => ExportManager.openModal()
            },
            { type: 'divider' },
            {
                icon: AppState.noWrapMode ? Icons.checkSquare : Icons.square,
                label: I18n.t('menu.no_word_wrap'),
                onClick: () => UI.toggleWordWrap()
            },
            {
                icon: AppState.continuousEditMode ? Icons.checkSquare : Icons.square,
                label: I18n.t('menu.continuous_edit'),
                onClick: () => UI.setContinuousEdit(!AppState.continuousEditMode)
            },
            {
                icon: Icons.lock,
                label: I18n.t('menu.security'),
                onClick: () => UI.PasswordManager.openSettings()
            },
            { type: 'divider' },
            {
                icon: Icons.settings || Icons.palette,
                label: I18n.t('menu.configure'),
                type: 'submenu',
                items: [
                    {
                        type: 'custom',
                        html: `<div class="adv-dropdown-title" style="padding:0 4px; margin-bottom:4px;">${I18n.t('menu.page_layout')}</div>`
                    },
                    {
                        icon: isFullWidth ? Icons.widthFull : Icons.widthFit,
                        label: isFullWidth ? I18n.t('menu.width_full') : I18n.t('menu.width_standard'),
                        onClick: () => UI.togglePageWidth()
                    },
                    { type: 'divider' },
                    {
                        icon: UI._getThemeSwatchesIcon(),
                        label: I18n.t('menu.color_theme'),
                        type: 'submenu',
                        items: [
                            {
                                icon: UI._getThemeSwatchesIcon('white'),
                                label: I18n.t('menu.theme_white') + (currentTheme === 'white' ? chk : ''),
                                onClick: () => UI.setTheme('white')
                            },
                            {
                                icon: UI._getThemeSwatchesIcon('orange'),
                                label: I18n.t('menu.theme_orange') + (currentTheme === 'orange' ? chk : ''),
                                onClick: () => UI.setTheme('orange')
                            },
                            {
                                icon: UI._getThemeSwatchesIcon('light'),
                                label: I18n.t('menu.theme_light') + (currentTheme === 'light' ? chk : ''),
                                onClick: () => UI.setTheme('light')
                            },
                            {
                                icon: UI._getThemeSwatchesIcon('pastel'),
                                label: I18n.t('menu.theme_pastel') + (currentTheme === 'pastel' ? chk : ''),
                                onClick: () => UI.setTheme('pastel')
                            },
                            {
                                icon: UI._getThemeSwatchesIcon('dark'),
                                label: I18n.t('menu.theme_dark') + (currentTheme === 'dark' ? chk : ''),
                                onClick: () => UI.setTheme('dark')
                            },
                            {
                                icon: UI._getThemeSwatchesIcon('notion-dark'),
                                label: I18n.t('menu.theme_notion_dark') + (currentTheme === 'notion-dark' ? chk : ''),
                                onClick: () => UI.setTheme('notion-dark')
                            }
                        ]
                    },
                    {
                        icon: fontIconHtml,
                        label: I18n.t('menu.default_font'),
                        type: 'submenu',
                        items: [
                            {
                                icon: fontIconHtml,
                                label: '<span class="ff-default">' + I18n.t('format_text.font_default') + '</span>' + (currentEditorFont === 'ff-default' ? chk : ''),
                                onClick: () => UI.setEditorFont('ff-default')
                            },
                            {
                                icon: fontIconHtml,
                                label: '<span class="ff-serif">' + I18n.t('format_text.font_serif') + '</span>' + (currentEditorFont === 'ff-serif' ? chk : ''),
                                onClick: () => UI.setEditorFont('ff-serif')
                            },
                            {
                                icon: fontIconHtml,
                                label: '<span class="ff-cursive">' + I18n.t('format_text.font_cursive') + '</span>' + (currentEditorFont === 'ff-cursive' ? chk : ''),
                                onClick: () => UI.setEditorFont('ff-cursive')
                            },
                            {
                                icon: fontIconHtml,
                                label: '<span class="ff-easyreading">' + I18n.t('format_text.font_easyreading') + '</span>' + (currentEditorFont === 'ff-easyreading' ? chk : ''),
                                onClick: () => UI.setEditorFont('ff-easyreading')
                            },
                            { type: 'divider' },
                            {
                                type: 'custom',
                                html: `
                                    <div class="adv-dropdown-title" style="padding:0 4px; margin-bottom:4px;">${I18n.t('menu.font_zoom')}</div>
                                    <div style="display:flex; gap:5px; padding:4px 0;">
                                        <button class="btn" style="flex:1; justify-content:center; font-weight:bold;" onclick="UI.changeFontSize(-1); event.stopPropagation();">A -</button>
                                        <button class="btn" style="flex:1; justify-content:center; font-weight:bold;" onclick="UI.changeFontSize(1); event.stopPropagation();">A +</button>
                                    </div>
                                `
                            }
                        ]
                    },
                    {
                        icon: Icons.globe || '🌐',
                        label: I18n.t('menu.language'),
                        type: 'submenu',
                        items: [
                            {
                                label: 'Italiano' + (currentLang === 'it' ? chk : ''),
                                onClick: () => I18n.setLanguage('it')
                            },
                            {
                                label: 'English' + (currentLang === 'en' ? chk : ''),
                                onClick: () => I18n.setLanguage('en')
                            },
                            {
                                label: 'Español' + (currentLang === 'es' ? chk : ''),
                                onClick: () => I18n.setLanguage('es')
                            },
                            {
                                label: 'Deutsch' + (currentLang === 'de' ? chk : ''),
                                onClick: () => I18n.setLanguage('de')
                            }
                        ]
                    }
                ]
            },
            { type: 'divider' },
            {
                icon: Icons.book,
                label: I18n.t('menu.manual'),
                onClick: () => Manual.open()
            }
        ];

        UI.Menu.buildContextMenu('mainMenuBtn', items);
        
        const menuEl = document.querySelector('.adv-dropdown.adv-context-menu:last-child');
        if (menuEl) {
            menuEl.classList.add('main-menu-portal');
        }
    },

    setEditorFont: (fontClass = 'ff-default') => {
        const allowedFonts = ['ff-default', 'ff-serif', 'ff-cursive', 'ff-easyreading'];
        const targetFont = allowedFonts.includes(fontClass) ? fontClass : 'ff-default';

        localStorage.setItem('pronotes_editor_font', targetFont);

        const applyFontClass = (el) => {
            if (!el) return;
            el.classList.remove('monospace', 'ff-default', 'ff-serif', 'ff-cursive', 'ff-easyreading');
            if (targetFont === 'ff-default') {
                el.classList.add('monospace');
            } else {
                el.classList.add(targetFont);
            }
        };

        applyFontClass(document.getElementById('noteContent'));

        const homeCitations = document.getElementById('homeCitationsContainer');
        if (homeCitations) {
            homeCitations.querySelectorAll('.citation-body.editor-content').forEach(applyFontClass);
        }

        if (AppState.showMinimap && typeof UI.Minimap !== 'undefined') {
            UI.Minimap.sync();
        }
    },

    setContinuousEdit: (enable = true) => {
        AppState.continuousEditMode = enable;

        if (AppState.continuousEditMode && AppState.currentNoteId) {
            UI.toggleEditMode(true);
        }

        localStorage.setItem('pronotes_continuous', AppState.continuousEditMode);
    },

    toggleContinuousEdit: () => {
        UI.setContinuousEdit(!AppState.continuousEditMode);
    },

    toggleWordWrap: () => {
        AppState.noWrapMode = !AppState.noWrapMode;
        const editor = document.getElementById('noteContent');

        if (editor) {
            if (AppState.noWrapMode) editor.classList.add('no-wrap');
            else editor.classList.remove('no-wrap');
        }

        localStorage.setItem('pronotes_nowrap', AppState.noWrapMode);
    },

    togglePageWidth: () => {
        const docRoot = document.documentElement;
        const currentWidth = docRoot.style.getPropertyValue('--page-max-width');
        
        let isFullWidth = currentWidth === '100%';
        let newWidth = isFullWidth ? '900px' : '100%';
        
        docRoot.style.setProperty('--page-max-width', newWidth);
        localStorage.setItem('pronotes_pagewidth', newWidth);
    },

    changeFontSize: (delta) => {
        UI.currentFontSize += delta;
        if (UI.currentFontSize < 10) UI.currentFontSize = 10;
        if (UI.currentFontSize > 32) UI.currentFontSize = 32;
        document.documentElement.style.setProperty('--reading-font-size', UI.currentFontSize + 'px');
        localStorage.setItem('pronotes_fontsize', UI.currentFontSize);
        if (typeof UI.Minimap !== 'undefined') UI.Minimap.sync(); 
    },

    setTheme: (themeName) => {
        const body = document.body;
        body.removeAttribute('data-theme');

        if (themeName !== 'light') {
            body.setAttribute('data-theme', themeName);
        }
        localStorage.setItem('theme', themeName);
    },

    // Toggle Sidebar. Attivo quando visibile.
    toggleSidebar: () => { 
        const sb = document.getElementById('sidebar'); 
        const btn = document.getElementById('sidebarToggleBtn'); 
        if (sb) {
            const isCollapsed = sb.classList.toggle('collapsed'); 
            if (btn) {
                if (isCollapsed) btn.classList.remove('active');
                else btn.classList.add('active');
            }
        }
    },

    showEditor: (show) => {
        const emptyState = document.getElementById('emptyState');
        const editorWrapper = document.getElementById('editorWrapper');
        const onboardingView = document.getElementById('onboardingView');
        const readModeView = document.getElementById('readModeView');
        const homeDocView = document.getElementById('homeDocumentView');
        const contextActions = document.getElementById('noteContextActions');

        const aliveNotes = AppState.notes.filter(n => !n.deletedAt);

        if (show) {
            if (emptyState) emptyState.classList.add('hidden');
            if (emptyState) emptyState.classList.remove('onboarding-state');
            if (emptyState) emptyState.classList.remove('home-dashboard-state');
            if (editorWrapper) editorWrapper.classList.remove('hidden');
            if (contextActions) contextActions.classList.remove('hidden');
        } else {
            if (editorWrapper) editorWrapper.classList.add('hidden');
            if (emptyState) emptyState.classList.remove('hidden');
            if (contextActions) contextActions.classList.add('hidden');

            if (aliveNotes.length === 0) {
                if (emptyState) emptyState.classList.add('onboarding-state');
                if (emptyState) emptyState.classList.remove('home-dashboard-state');
                if (onboardingView) onboardingView.classList.remove('hidden');
                if (readModeView) readModeView.classList.add('hidden');
                if (homeDocView) homeDocView.classList.add('hidden');
                if (typeof UI.renderOnboardingBrowserWorkspaces === 'function') {
                    UI.renderOnboardingBrowserWorkspaces();
                }
            } else {
                if (emptyState) emptyState.classList.remove('onboarding-state');
                if (emptyState) emptyState.classList.add('home-dashboard-state');
                if (onboardingView) onboardingView.classList.add('hidden');
                if (readModeView) readModeView.classList.add('hidden');
                if (homeDocView) homeDocView.classList.remove('hidden');
                if (typeof CitationManager !== 'undefined') {
                    CitationManager.renderHomeCitations();
                    if (typeof WidgetManager !== 'undefined') setTimeout(() => WidgetManager.mountAll(), 100);
                }
            }
        }
    },

    closeEditor: () => { 
        AppState.currentNoteId = null; 
        UI.showEditor(false); 
    },

    toggleEditMode: (forceState = null) => {
        if (!AppState.currentNoteId) return;

        const newState = forceState !== null ? forceState : !AppState.isEditMode;
        
        if (AppState.isEditMode && !newState && !AppState.isSwitchingNote) {
            if (typeof Editor !== 'undefined') Editor.sanitizeContent();
        }
        
        AppState.isEditMode = newState;

        const titleInput = document.getElementById('noteTitle');
        const contentDiv = document.getElementById('noteContent');
        const toolbar = document.getElementById('editorToolbar');
        const toggleBtn = document.getElementById('editToggleBtn');
        const editorWrapper = document.getElementById('editorWrapper');
        const btnNoteOptions = document.getElementById('btnNoteOptions');

        if (!titleInput || !contentDiv || !toolbar || !toggleBtn) return;

        const currentNote = AppState.currentNoteId ? Store.getNote(AppState.currentNoteId) : null;
        const isTrashed = currentNote && currentNote.deletedAt;

        if (btnNoteOptions) {
            btnNoteOptions.style.display = AppState.isEditMode ? '' : 'none';
        }

        if (typeof Editor !== 'undefined') Editor._ensureLastLineBreak(contentDiv);

        if (AppState.isEditMode) {
            if (editorWrapper) editorWrapper.classList.remove('read-mode');

            if (typeof Editor !== 'undefined') Editor.cleanHighlightsBeforeSave();

            titleInput.removeAttribute('readonly');
            contentDiv.setAttribute('contenteditable', 'true');
            
            contentDiv.querySelectorAll('.checklist-text, .journal-content, .adv-cell-text, pre.code-content, .snippet-text, .widget-editable-area').forEach(el => el.setAttribute('contenteditable', 'true'));
            contentDiv.querySelectorAll('.adv-checklist input[type="checkbox"]').forEach(el => el.removeAttribute('disabled'));

            toolbar.classList.remove('hidden');
            toggleBtn.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.checkCircle} ${I18n.t('common.done_editing')}</span>`;
            toggleBtn.title = I18n.t('toolbar.done_editing_title');
            toggleBtn.classList.add('btn-editing');

            if (typeof Editor !== 'undefined' && Editor.updateToolbarFormatting) {
                Editor.updateToolbarFormatting();
            }
        } else {
            if (editorWrapper) editorWrapper.classList.add('read-mode');

            titleInput.setAttribute('readonly', 'true');
            contentDiv.setAttribute('contenteditable', 'false');
            
            contentDiv.querySelectorAll('[contenteditable="true"]').forEach(el => el.setAttribute('contenteditable', 'false'));

            // Le caselle di controllo delle To-Do list restano abilitate in modalità lettura a meno che la nota non sia nel Cestino
            if (isTrashed) {
                contentDiv.querySelectorAll('.adv-checklist input[type="checkbox"]').forEach(el => el.setAttribute('disabled', 'true'));
            } else {
                contentDiv.querySelectorAll('.adv-checklist input[type="checkbox"]').forEach(el => el.removeAttribute('disabled'));
            }

            toolbar.classList.add('hidden');
            toggleBtn.innerHTML = `<span style="display:inline-flex; align-items:center; gap:5px;">${Icons.edit} ${I18n.t('common.edit')}</span>`;
            toggleBtn.title = I18n.t('toolbar.edit_mode_title');
            toggleBtn.classList.remove('btn-editing');

            if (typeof TableManager !== 'undefined') {
                TableManager.hideMenus();
                TableManager.hideTriggers();
            }
            if (typeof UI.Menu !== 'undefined') UI.Menu.closeAll();
        }

        if (typeof Editor !== 'undefined' && typeof Editor.updateToolbarOverflow === 'function') {
            Editor.updateToolbarOverflow();
        }

        if (typeof WidgetManager !== 'undefined') {
            WidgetManager.mountAll(document.getElementById('noteContent'));
        }

        if (!AppState.isSwitchingNote) {
            const isManualSaveEvent = !AppState.isEditMode && forceState === null;
            if (typeof Store !== 'undefined') Store.triggerAutoSave(true, isManualSaveEvent); 
            if (AppState.searchFilter && AppState.searchFilter.length > 0 && typeof AppState.refreshSearchHighlights === 'function') {
                AppState.refreshSearchHighlights({ preserveIndex: true, shouldScroll: false });
            }
        }

        if (typeof TemplateManager !== 'undefined') {
            TemplateManager.toggleEmptyOverlay();
        }
        
        setTimeout(() => {
            if (AppState.showMinimap && typeof UI.Minimap !== 'undefined') UI.Minimap.sync();
        }, 100);
    },

    loadPreferences: () => {
        const savedSize = localStorage.getItem('pronotes_fontsize');
        if (savedSize) {
            UI.currentFontSize = parseInt(savedSize);
            const parsed = parseInt(savedSize, 10);
            if (!isNaN(parsed) && parsed >= 10 && parsed <= 32) {
                UI.currentFontSize = parsed;
            } else {
                UI.currentFontSize = 16;
            }
            document.documentElement.style.setProperty('--reading-font-size', UI.currentFontSize + 'px');
        }

        const savedNoWrap = localStorage.getItem('pronotes_nowrap');
        if (savedNoWrap === 'true') {
            AppState.noWrapMode = true;
            const editor = document.getElementById('noteContent');
            if (editor) editor.classList.add('no-wrap');
        }
        
        // Recupero l'impostazione dell'Edit Continuo: ATTIVO di default su nuovi workspace o primo avvio
        const savedContinuous = localStorage.getItem('pronotes_continuous');
        if (savedContinuous === null || savedContinuous === 'true') {
            AppState.continuousEditMode = true;
        } else {
            AppState.continuousEditMode = false;
        }

        const savedPageWidth = localStorage.getItem('pronotes_pagewidth');
        if (savedPageWidth) {
            document.documentElement.style.setProperty('--page-max-width', savedPageWidth);
        }

        const savedEditorFont = localStorage.getItem('pronotes_editor_font') || 'ff-default';
        UI.setEditorFont(savedEditorFont);

        const savedMinimap = localStorage.getItem('pronotes_minimap');
        if (savedMinimap === 'true' && typeof UI.Minimap !== 'undefined') {
            UI.Minimap.toggle();
        }

        if (typeof UI.Minimap !== 'undefined') {
            UI.Minimap.initDrag();
        }

        let resizeTimer;
        window.addEventListener('resize', () => {
            clearTimeout(resizeTimer);
            resizeTimer = setTimeout(() => {
                if (AppState.showMinimap && typeof UI.Minimap !== 'undefined') UI.Minimap.sync();
            }, 150);
        });

        const savedTheme = localStorage.getItem('theme') || 'light';
        UI.setTheme(savedTheme);

        document.addEventListener('mousedown', (e) => {
            if (e.target.closest('.toolbar') || e.target.closest('.color-dropdown') || e.target.closest('.list-options-dropdown') || e.target.closest('.adv-dropdown')) {
                if (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA' || e.target.tagName === 'SELECT') return;
                e.preventDefault();
                if (typeof Editor !== 'undefined') Editor.saveSelection();
            }
        });

        document.addEventListener('click', (e) => {
            const drawer = document.getElementById('advGlobalDrawer');
            if (drawer && drawer.classList.contains('open') &&
                !e.target.closest('.adv-drawer') && !e.target.closest('.adv-icon-btn') &&
                !e.target.closest('.adv-dropdown') && !e.target.closest('.adv-dropdown-item') &&
                !e.target.closest('.inline-note-marker') && !e.target.closest('.btn-color-swatch') &&
                !e.target.closest('.toolbar button') &&
                !e.target.closest('.link-modal-overlay') &&
                !e.target.closest('#advRelationPeekModalOverlay')) {

                if (UI._preventDrawerClose) {
                    return;
                }

                const footer = document.getElementById('advDrawerFooter');
                const hasSaveBtn = footer && footer.style.display !== 'none' && footer.querySelector('.btn-primary');

                if (hasSaveBtn) {
                    drawer.style.boxShadow = 'inset 0 0 0 2px var(--danger-color), 0 0 20px rgba(239, 68, 68, 0.4)';
                    setTimeout(() => drawer.style.boxShadow = '5px 0 15px rgba(0, 0, 0, 0.1)', 300);
                    return;
                }
                UI.closeDrawer();
            }

            if (!e.target.closest('.color-picker-group') && !e.target.closest('.adv-dropdown') && !e.target.closest('.list-options-dropdown') && !e.target.closest('#navHistoryPreviewBox')) {
                if (typeof UI.Menu !== 'undefined') {
                    const activeAnchor = UI.Menu._activeAnchorEl;
                    if (activeAnchor && activeAnchor.contains && activeAnchor.contains(e.target)) {
                        UI.Menu._toggledOffAnchor = activeAnchor;
                        clearTimeout(UI.Menu._toggledOffTimer);
                        UI.Menu._toggledOffTimer = setTimeout(() => { UI.Menu._toggledOffAnchor = null; }, 0);
                    }
                    UI.Menu.closeAll(false);
                }
            }
        }, true);

        // ASCOLTATORE SCROLL PRINCIPALE (Aggancio per TOC, Minimappa e Floating Header Bar)
        // Nota: CodeManager.updateFloatingActions gestisce autonomamente il proprio ascoltatore scroll in code-highlighter.js
        const editorScrollArea = document.getElementById('editorScrollContent');
        if (editorScrollArea) {
            editorScrollArea.addEventListener('scroll', () => {
                if (AppState.currentNoteId && !AppState.isSwitchingNote) {
                    const currentNote = Store.getNote(AppState.currentNoteId);
                    if (currentNote) currentNote._lastScroll = editorScrollArea.scrollTop;
                }
                if (typeof UI.Minimap !== 'undefined') UI.Minimap.updateViewport();
                if (typeof UI.updateTOCScrollSpy === 'function') UI.updateTOCScrollSpy();
                
                // Aggiornamento sincronizzato della barra intestazioni galleggiante
                if (typeof AdvancedTable !== 'undefined' && typeof AdvancedTable.updateFloatingHeader === 'function') {
                    AdvancedTable.updateFloatingHeader(editorScrollArea);
                }
            });
        }

        UI.initCustomTooltips();
        UI.showEditor(false);
        if (typeof UI.Alarm !== 'undefined') UI.Alarm.init(); 
    },

    showCustomTooltipNow: (target, htmlText) => {
        const tooltipEl = document.getElementById('advCustomTooltip');
        if (!tooltipEl || !target || !htmlText || !document.body.contains(target)) return;

        clearTimeout(UI.tooltipTimeout);
        tooltipEl.innerHTML = htmlText;
        const rect = target.getBoundingClientRect();

        let topPos = rect.top - tooltipEl.offsetHeight - 10;
        let leftPos = rect.left + (rect.width / 2) - (tooltipEl.offsetWidth / 2);

        if (topPos < 0) topPos = rect.bottom + 10;
        if (leftPos < 10) leftPos = 10;
        if (leftPos + tooltipEl.offsetWidth > window.innerWidth - 10) leftPos = window.innerWidth - tooltipEl.offsetWidth - 10;

        // Anti-collisione con eventuali toolbar contestuali aperte (immagine o link)
        const activePopover = document.getElementById('adv-image-popover') || document.getElementById('adv-link-popover');
        if (activePopover) {
            const pRect = activePopover.getBoundingClientRect();
            const tW = tooltipEl.offsetWidth;
            const tH = tooltipEl.offsetHeight;
            const overlaps = !(leftPos + tW < pRect.left || leftPos > pRect.right || topPos + tH < pRect.top || topPos > pRect.bottom);
            if (overlaps) {
                const altTop = topPos < rect.top ? (rect.bottom + 10) : (rect.top - tH - 10);
                const altOverlaps = !(leftPos + tW < pRect.left || leftPos > pRect.right || altTop + tH < pRect.top || altTop > pRect.bottom);
                if (!altOverlaps && altTop >= 0 && altTop + tH <= window.innerHeight) {
                    topPos = altTop;
                } else {
                    tooltipEl.style.opacity = '0';
                    return;
                }
            }
        }

        tooltipEl.style.top = topPos + 'px';
        tooltipEl.style.left = leftPos + 'px';
        tooltipEl.style.opacity = '1';
    },

    hideCustomTooltip: () => {
        clearTimeout(UI.tooltipTimeout);
        const tooltipEl = document.getElementById('advCustomTooltip');
        if (tooltipEl) tooltipEl.style.opacity = '0';
        if (typeof UI.DocumentBrowser !== 'undefined' && typeof UI.DocumentBrowser.hidePreview === 'function') {
            UI.DocumentBrowser.hidePreview();
        }
    },

    initCustomTooltips: () => {
        const tooltipEl = document.getElementById('advCustomTooltip');
        if (!tooltipEl) return;

        let activeTarget = null;
        let observer = null;

        const hideTooltip = () => {
            tooltipEl.style.opacity = '0';
            activeTarget = null;
            if (observer) { observer.disconnect(); observer = null; }
            if (typeof UI.DocumentBrowser !== 'undefined' && typeof UI.DocumentBrowser.hidePreview === 'function') {
                UI.DocumentBrowser.hidePreview();
            }
        };

        document.addEventListener('dragstart', () => {
            UI.hideCustomTooltip();
            activeTarget = null;
            if (observer) { observer.disconnect(); observer = null; }
        }, true);

        document.addEventListener('mousedown', () => {
            if (activeTarget && activeTarget.tagName === 'A') {
                clearTimeout(UI.tooltipTimeout);
                hideTooltip();
            }
        }, true);

        document.addEventListener('mouseover', (e) => {
            let target = null;
            let htmlText = '';
            
            if (e.target.closest('.inline-note-marker')) {
                target = e.target.closest('.inline-note-marker');
                const wrapper = target.closest('.inline-note-wrapper');
                if (wrapper) {
                    const dataSpan = wrapper.querySelector('.inline-note-data');
                    if (dataSpan) htmlText = dataSpan.innerHTML;
                }
                if (!htmlText) htmlText = target.getAttribute('data-tooltip') || '';
            } 
            else if (e.target.closest('a')) {
                target = e.target.closest('a');
                
                if (target.hasAttribute('title')) {
                    target.removeAttribute('title');
                }

                if (typeof LinkManager !== 'undefined' && LinkManager.activeLink && target === LinkManager.activeLink) {
                    clearTimeout(UI.tooltipTimeout);
                    hideTooltip();
                    return;
                }

                if (target.classList.contains('internal-link')) {
                    const noteId = target.getAttribute('data-note-id');
                    const refId = target.getAttribute('data-ref-id') || null;
                    const anchor = target.getAttribute('data-anchor') || null;
                    const refType = !refId ? 'note' : (anchor ? 'chapter' : 'element');

                    if (noteId && typeof UI.DocumentBrowser !== 'undefined' && typeof UI.DocumentBrowser.showPreview === 'function') {
                        if (activeTarget === target) return;
                        const mouseX = e.clientX;
                        const mouseY = e.clientY;
                        const previewTarget = target;

                        activeTarget = target;
                        clearTimeout(UI.tooltipTimeout);
                        tooltipEl.style.opacity = '0';

                        if (observer) observer.disconnect();
                        observer = new MutationObserver(() => {
                            if (!document.body.contains(activeTarget)) hideTooltip();
                        });
                        observer.observe(document.body, { childList: true, subtree: true });

                        UI.tooltipTimeout = setTimeout(() => {
                            if (activeTarget !== previewTarget || !document.body.contains(previewTarget)) return;
                            UI.DocumentBrowser.showPreview(
                                { noteId, refId, refType },
                                { clientX: mouseX, clientY: mouseY, currentTarget: previewTarget }
                            );
                        }, 300);
                        return;
                    }
                }
                
                const userNote = target.getAttribute('data-link-note') || '';
                let pathInfo = target.getAttribute('href') || '';
                
                if (target.classList.contains('file-link')) {
                    pathInfo = target.getAttribute('data-file-path') || '';
                } else if (target.classList.contains('internal-link')) {
                    pathInfo = I18n.t('preferences.internal_note_badge');
                } else {
                    pathInfo = pathInfo.replace(/^https?:\/\/file:\/\/\//i, 'file:///');
                }

                let displayPathInfo = pathInfo;
                if (displayPathInfo && displayPathInfo.length > 50) {
                    const half = 22;
                    displayPathInfo = displayPathInfo.substring(0, half) + '...' + displayPathInfo.substring(displayPathInfo.length - half);
                }

                const ytMatch = !target.classList.contains('internal-link') && !target.classList.contains('file-link')
                    ? pathInfo.match(/(?:youtube\.com\/(?:[^\/]+\/.+\/|(?:v|e(?:mbed)?|shorts)\/|.*[?&]v=)|youtu\.be\/)([^"&?\/\s]{11})/i)
                    : null;

                if (ytMatch && ytMatch[1]) {
                    const ytId = ytMatch[1];
                    const thumbUrl = `https://i.ytimg.com/vi/${ytId}/mqdefault.jpg`;
                    const cachedMeta = (typeof WidgetManager !== 'undefined' && WidgetManager._ytMetaCache) ? WidgetManager._ytMetaCache[ytId] : null;
                    const channelHtml = (cachedMeta && cachedMeta.author_name)
                        ? `<div style="font-size:0.75rem; color:var(--accent-color); font-weight:bold; margin-top:4px;">${UI.escapeHTML(cachedMeta.author_name)}</div>`
                        : '';
                    const noteHtml = userNote
                        ? `<div style="margin-top:4px; font-size:0.78rem;"><b>${I18n.t('preferences.note_prefix')}</b> ${userNote}</div>`
                        : '';

                    htmlText = `<div style="display:flex; flex-direction:column; width:240px; white-space:normal;"><img src="${thumbUrl}" alt="YouTube Preview" style="width:240px; height:135px; object-fit:cover; border-radius:4px; display:block; background:#000;" onerror="this.style.display='none'">${channelHtml}${noteHtml}<div style="opacity:0.65; font-size:0.72rem; margin-top:4px; word-break:break-all;">${UI.escapeHTML(displayPathInfo)}</div></div>`;
                } else if (userNote) {
                    htmlText = `<b>${I18n.t('preferences.note_prefix')}</b> ${userNote}<br><span style="opacity:0.6; font-size:0.75rem; margin-top:4px; display:block;">[ ${I18n.t('preferences.path_prefix')} ${displayPathInfo} ]</span>`;
                } else if (displayPathInfo && displayPathInfo !== '#' && displayPathInfo !== I18n.t('preferences.internal_note_badge')) {
                    htmlText = `<span style="font-size:0.85rem; word-break: break-all;">${displayPathInfo}</span>`;
                }
            } 
            else if (e.target.closest('[data-tooltip]')) {
                target = e.target.closest('[data-tooltip]');
                htmlText = target.getAttribute('data-tooltip') || '';
            }

            // Soppressione tooltip se l'elemento ha già la toolbar contestuale aperta
            if (target) {
                const isActiveImgTarget = typeof ImageManager !== 'undefined' && ImageManager.activeImage &&
                    (target === ImageManager.activeImage || target.contains(ImageManager.activeImage));
                const isActiveLinkTarget = typeof LinkManager !== 'undefined' && LinkManager.activeLink &&
                    target === LinkManager.activeLink;
                if (isActiveImgTarget || isActiveLinkTarget) {
                    clearTimeout(UI.tooltipTimeout);
                    hideTooltip();
                    return;
                }
            }

            if (!target || !htmlText) {
                // Se il mouse si trova sopra un nodo della sidebar (ad esempio la voce Database o una sua scritta interna),
                // non spegnere il tooltip informativo del database gestito direttamente da UI._showDbTooltip!
                if (e.target.closest && e.target.closest('.node-content')) {
                    return;
                }
                clearTimeout(UI.tooltipTimeout);
                hideTooltip();
                return;
            }

            activeTarget = target;

            if (observer) observer.disconnect();
            observer = new MutationObserver(() => {
                if (!document.body.contains(activeTarget)) hideTooltip();
            });
            observer.observe(document.body, { childList: true, subtree: true });

            UI.tooltipTimeout = setTimeout(() => {
                UI.showCustomTooltipNow(target, htmlText);
            }, 300);
        });

        document.addEventListener('mouseout', (e) => {
            // Se stiamo navigando tra elementi interni di un nodo della sidebar, non spegnere il tooltip
            if (e.target.closest && e.target.closest('.node-content')) {
                return;
            }
            if (e.relatedTarget && activeTarget && activeTarget.contains(e.relatedTarget)) {
                return;
            }
            if (e.target.closest('[data-tooltip]') || e.target.closest('.inline-note-marker') || e.target.closest('a')) {
                clearTimeout(UI.tooltipTimeout);
                hideTooltip();
            }
        });
    }
});