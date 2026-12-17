/**
 * ui-minimap.js
 * Modulo isolato per il rendering e la gestione interattiva della Minimap Laterale.
 * L'algoritmo di sync converte gli ID dal DOM clonato in attributi data-mini-* prima
 * di agganciarlo alla minimappa, prevenendo duplicazioni di ID e preservando l'Editor primario.
 * La funzione toggle verifica la presenza degli elementi nel DOM prima di accedere a .classList.
 * Posizionamento al click basato sul punto reale visibile sotto il puntatore e trascinamento
 * proporzionale sullo slider esteso all'intero documento.
 * FEAT OVERLAY PEEK (OPZIONE C): Quando la minimappa è spenta su note lunghe (>= 2x altezza visibile),
 * un indicatore discreto a 5 segnetti distanziati al bordo destro (con rivelazione dell'area attiva su hover e scorciatoia Alt+M)
 * apre la minimappa in sovrapposizione fluttuante (.minimap-peek-overlay) senza causare reflow della pagina.
 */

UI.Minimap = {
    scale: 0.1,
    _observer: null,
    _isPeeking: false,
    _isDragging: false,
    _peekShowTimer: null,
    _peekHideTimer: null,
    _peekResizeObserver: null,

    _ensurePeekStyles: () => {
        if (document.getElementById('adv-minimap-peek-style')) return;
        const st = document.createElement('style');
        st.id = 'adv-minimap-peek-style';
        st.innerHTML = `
            #minimapPeekTrigger {
                position: absolute;
                right: 0;
                top: 25%;
                transform: translateY(-50%);
                width: 28px;
                min-height: 94px;
                padding: 20px 6px 20px 8px;
                display: none;
                flex-direction: column;
                align-items: flex-end;
                justify-content: center;
                gap: 11px;
                background: transparent;
                border: none;
                border-radius: 8px 0 0 8px;
                box-shadow: none;
                cursor: pointer;
                opacity: 0.55;
                z-index: 40;
                transition: opacity 0.15s ease, background-color 0.15s ease;
                box-sizing: border-box;
            }
            #minimapPeekTrigger:hover {
                opacity: 1;
            }
            #minimapPeekTrigger span {
                display: block;
                height: 2px;
                border-radius: 2px;
                background: var(--text-secondary);
                transition: background 0.15s ease;
            }
            #minimapPeekTrigger span:nth-child(1) { width: 11px; }
            #minimapPeekTrigger span:nth-child(2) { width: 18px; }
            #minimapPeekTrigger span:nth-child(3) { width: 16px; }
            #minimapPeekTrigger span:nth-child(4) { width: 9px; }
            #minimapPeekTrigger span:nth-child(5) { width: 14px; }
            #minimapPeekTrigger:hover span {
                background: var(--accent-color);
            }
            #minimapContainer.minimap-peek-overlay {
                position: absolute !important;
                top: 8px !important;
                bottom: 8px !important;
                right: 16px !important;
                height: auto !important;
                z-index: 88 !important;
                border: 1px solid var(--border-color) !important;
                border-radius: 8px !important;
                background: color-mix(in srgb, var(--sidebar-bg) 88%, transparent) !important;
                backdrop-filter: blur(8px) !important;
                -webkit-backdrop-filter: blur(8px) !important;
                box-shadow: 0 8px 28px rgba(0, 0, 0, 0.22) !important;
            }
        `;
        document.head.appendChild(st);
    },

    updatePeekTrigger: () => {
        const scrollArea = document.getElementById('editorScrollContent');
        const editorWrapper = document.getElementById('editorWrapper');
        const container = document.getElementById('minimapContainer');
        if (!scrollArea || !container) return;

        let trigger = document.getElementById('minimapPeekTrigger');
        const isEditorVisible = !!(editorWrapper && !editorWrapper.classList.contains('hidden') && AppState.currentNoteId);
        const hasDoubleOverflow = scrollArea.clientHeight > 0 && scrollArea.scrollHeight >= (scrollArea.clientHeight * 2);

        if (AppState.showMinimap || !isEditorVisible || !hasDoubleOverflow) {
            if (trigger) trigger.style.display = 'none';
            if (UI.Minimap._isPeeking && (AppState.showMinimap || !isEditorVisible)) {
                UI.Minimap.hidePeek(true);
            }
            return;
        }

        if (!trigger) {
            UI.Minimap._ensurePeekStyles();
            const host = container.parentElement;
            if (!host) return;
            trigger = document.createElement('div');
            trigger.id = 'minimapPeekTrigger';
            trigger.title = typeof I18n !== 'undefined' ? I18n.t('toolbar.toggle_minimap') : 'Minimap';
            trigger.innerHTML = '<span></span><span></span><span></span><span></span><span></span>';

            trigger.addEventListener('mouseenter', () => {
                if (AppState.showMinimap || UI.Minimap._isPeeking) return;
                clearTimeout(UI.Minimap._peekShowTimer);
                UI.Minimap._peekShowTimer = setTimeout(() => {
                    UI.Minimap._peekShowTimer = null;
                    UI.Minimap.showPeek();
                }, 180);
            });

            trigger.addEventListener('mouseleave', () => {
                clearTimeout(UI.Minimap._peekShowTimer);
                UI.Minimap._peekShowTimer = null;
            });

            trigger.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                clearTimeout(UI.Minimap._peekShowTimer);
                UI.Minimap._peekShowTimer = null;
                UI.Minimap.showPeek();
            });

            host.appendChild(trigger);
        }

        trigger.style.display = UI.Minimap._isPeeking ? 'none' : 'flex';
    },

    showPeek: () => {
        if (AppState.showMinimap || !AppState.currentNoteId) return;
        const container = document.getElementById('minimapContainer');
        const editorWrapper = document.getElementById('editorWrapper');
        if (!container || !editorWrapper || editorWrapper.classList.contains('hidden')) return;

        clearTimeout(UI.Minimap._peekHideTimer);
        UI.Minimap._peekHideTimer = null;
        UI.Minimap._ensurePeekStyles();

        UI.Minimap._isPeeking = true;
        container.classList.remove('hidden');
        container.classList.add('minimap-peek-overlay');

        const trigger = document.getElementById('minimapPeekTrigger');
        if (trigger) trigger.style.display = 'none';

        UI.Minimap.sync();
    },

    _scheduleHidePeek: (delay = 220) => {
        clearTimeout(UI.Minimap._peekHideTimer);
        UI.Minimap._peekHideTimer = setTimeout(() => {
            UI.Minimap._peekHideTimer = null;
            if (!UI.Minimap._isDragging) {
                UI.Minimap.hidePeek(true);
            }
        }, delay);
    },

    hidePeek: (immediate = false) => {
        clearTimeout(UI.Minimap._peekShowTimer);
        UI.Minimap._peekShowTimer = null;
        if (!immediate) {
            UI.Minimap._scheduleHidePeek(220);
            return;
        }
        clearTimeout(UI.Minimap._peekHideTimer);
        UI.Minimap._peekHideTimer = null;
        if (!UI.Minimap._isPeeking) return;

        UI.Minimap._isPeeking = false;
        const container = document.getElementById('minimapContainer');
        if (container) {
            container.classList.remove('minimap-peek-overlay');
            if (!AppState.showMinimap) {
                container.classList.add('hidden');
            }
        }
        UI.Minimap.updatePeekTrigger();
    },

    _getMetrics: (scrollArea, container) => {
        const EH = scrollArea.scrollHeight;
        const EV = scrollArea.clientHeight;
        const ST = scrollArea.scrollTop;
        const CH = container.clientHeight;
        const scaleFactor = UI.Minimap.scale || 0.1;

        const maxST = Math.max(0, EH - EV);
        const scaledTotalHeight = EH * scaleFactor;
        const trackHeight = CH > 0 ? Math.min(CH, scaledTotalHeight) : scaledTotalHeight;

        let sliderHeight = EV * scaleFactor;
        if (trackHeight > 0) {
            if (sliderHeight < 24) sliderHeight = Math.min(24, trackHeight);
            if (sliderHeight > trackHeight) sliderHeight = trackHeight;
        }

        const maxSliderTravel = Math.max(0, trackHeight - sliderHeight);
        const maxMiniScroll = Math.max(0, scaledTotalHeight - CH);

        return { EH, EV, ST, CH, scaleFactor, maxST, scaledTotalHeight, trackHeight, sliderHeight, maxSliderTravel, maxMiniScroll };
    },

    toggle: () => {
        AppState.showMinimap = !AppState.showMinimap;
        const container = document.getElementById('minimapContainer');
        const btn = document.getElementById('minimapBtn');
        
        if (AppState.showMinimap) {
            UI.Minimap.hidePeek(true);
            if (container) container.classList.remove('hidden');
            if (btn) btn.classList.add('active');
            UI.Minimap.sync();
            UI.Minimap.initObserver();
        } else {
            UI.Minimap.hidePeek(true);
            if (container) container.classList.add('hidden');
            if (btn) btn.classList.remove('active');
            if (UI.Minimap._observer) {
                UI.Minimap._observer.disconnect();
            }
            UI.Minimap.updatePeekTrigger();
        }
        localStorage.setItem('pronotes_minimap', AppState.showMinimap);
    },

    sync: () => {
        if (typeof AppState !== 'undefined' && AppState.isSwitchingNote && UI.Minimap._isPeeking) {
            UI.Minimap.hidePeek(true);
        }
        UI.Minimap.updatePeekTrigger();
        if (!AppState.showMinimap && !UI.Minimap._isPeeking) return;
        const editorArea = document.getElementById('editorScrollContent');
        const mini = document.getElementById('minimapContent');
        const wrapper = document.getElementById('minimapContentWrapper');
        const container = document.getElementById('minimapContainer');
        
        if (editorArea && mini && wrapper && container) {
            
            // Clona il contenuto ma previene la duplicazione degli ID nel DOM convertendoli in data-mini-id
            let clonedHTML = editorArea.innerHTML;
            clonedHTML = clonedHTML.replace(/\bid=(["'])(.*?)\1/gi, 'data-mini-id=$1$2$1');
            clonedHTML = clonedHTML.replace(/\bname=(["'])(.*?)\1/gi, 'data-mini-name=$1$2$1'); // Per sicurezza anche i name
            
            mini.innerHTML = clonedHTML;
            
            // Sincronizza il valore dell'input titolo usando il nuovo pseudo-id
            const realTitle = document.getElementById('noteTitle');
            const miniTitle = mini.querySelector('[data-mini-id="noteTitle"]');
            if (realTitle && miniTitle) {
                miniTitle.setAttribute('value', realTitle.value);
            }
            
            // Imposta le dimensioni e il layout 1:1 con l'editor reale (evita differenze di margin-collapse)
            const exactEditorWidth = editorArea.getBoundingClientRect().width || editorArea.clientWidth || 900;
            mini.style.width = exactEditorWidth + 'px';
            
            const compStyle = window.getComputedStyle(editorArea);
            mini.style.padding = compStyle.padding;
            mini.style.display = 'flex';
            mini.style.flexDirection = 'column';
            
            // Applica lo zoom ottico proporzionale
            const scaleFactor = container.clientWidth / exactEditorWidth;
            wrapper.style.transformOrigin = 'top left';
            wrapper.style.transform = `scale(${scaleFactor})`;
            
            UI.Minimap.scale = scaleFactor;
            
            // Aggiorna la posizione del box visivo
            UI.Minimap.updateViewport();
        }
    },

    updateViewport: () => {
        if (!AppState.showMinimap && !UI.Minimap._isPeeking) return;
        
        const editorScrollArea = document.getElementById('editorScrollContent');
        const viewport = document.getElementById('minimapViewport');
        const container = document.getElementById('minimapContainer');
        const wrapper = document.getElementById('minimapContentWrapper');
        
        if (!editorScrollArea || !viewport || !container || !wrapper) return;

        const m = UI.Minimap._getMetrics(editorScrollArea, container);

        // Se l'editor non ha barre di scorrimento, il viewport copre l'altezza reale del contenuto scalato
        if (m.maxST === 0) {
            viewport.style.height = `${Math.round(m.trackHeight)}px`;
            viewport.style.top = '0px';
            wrapper.style.transform = `scale(${m.scaleFactor})`;
            return;
        }

        viewport.style.height = `${Math.round(m.sliderHeight)}px`;

        // Percentuale reale di scorrimento del documento (da 0 a 1)
        const scrollPercent = m.ST / m.maxST;

        let sliderTopVis = 0;
        if (m.CH > 0) {
            sliderTopVis = scrollPercent * m.maxSliderTravel;

            // Scorrimento del contenuto in miniatura per le pagine lunghe tramite traslazione fluida
            const currentMiniScroll = scrollPercent * m.maxMiniScroll;
            wrapper.style.transform = `translateY(${-currentMiniScroll}px) scale(${m.scaleFactor})`;
        } else {
            // Fallback lineare puro se il container non ha ancora altezza calcolata nel DOM (es. test headless)
            sliderTopVis = m.ST * m.scaleFactor;
            wrapper.style.transform = `scale(${m.scaleFactor})`;
        }

        viewport.style.top = `${Math.round(sliderTopVis)}px`;
        wrapper.style.transformOrigin = 'top left';

        // Previene qualsiasi accumulo accidentale di scroll nativo sul container
        container.scrollTop = 0;
    },

    initDrag: () => {
        const viewport = document.getElementById('minimapViewport');
        const container = document.getElementById('minimapContainer');
        const scrollArea = document.getElementById('editorScrollContent');
        const wrapper = document.getElementById('minimapContentWrapper');
        
        if (!viewport || !container || !scrollArea || !wrapper) return;

        let isDragging = false;
        let startY = 0;
        let startScrollTop = 0;

        const startDrag = (e) => {
            isDragging = true;
            UI.Minimap._isDragging = true;
            startY = e.clientY;
            startScrollTop = scrollArea.scrollTop;
            document.body.style.cursor = 'grabbing';
            e.preventDefault(); 
        };

        viewport.addEventListener('mousedown', (e) => {
            e.stopPropagation();
            startDrag(e);
        });

        // Click diretto sul container della minimappa: porta l'editor al punto reale visualizzato sotto il cursore
        container.addEventListener('mousedown', (e) => {
            if (e.target === viewport) return; 

            const m = UI.Minimap._getMetrics(scrollArea, container);
            if (m.maxST <= 0) return;

            const containerRect = container.getBoundingClientRect();
            const clickY = Math.max(0, Math.min(m.CH, e.clientY - containerRect.top));

            const scrollPercent = m.ST / m.maxST;
            const currentMiniScroll = m.CH > 0 ? scrollPercent * m.maxMiniScroll : 0;

            // Mappa il punto visibile cliccato nella minimappa alla corrispondente coordinata Y reale del documento
            const realTargetY = (currentMiniScroll + clickY) / m.scaleFactor;
            scrollArea.scrollTop = Math.max(0, Math.min(m.maxST, realTargetY - (m.EV / 2)));
            UI.Minimap.updateViewport();

            // Aggancia il trascinamento proporzionale continuo a partire dalla posizione raggiunta
            startDrag(e);
        });

        // Inoltro della rotella del mouse dalla minimappa all'editor
        container.addEventListener('wheel', (e) => {
            e.preventDefault();
            scrollArea.scrollTop += e.deltaY;
        }, { passive: false });

        container.addEventListener('mouseenter', () => {
            if (UI.Minimap._isPeeking) {
                clearTimeout(UI.Minimap._peekHideTimer);
                UI.Minimap._peekHideTimer = null;
            }
        });

        container.addEventListener('mouseleave', () => {
            if (!UI.Minimap._isPeeking || UI.Minimap._isDragging) return;
            UI.Minimap._scheduleHidePeek(220);
        });

        document.addEventListener('mousemove', (e) => {
            if (!isDragging) return;

            const m = UI.Minimap._getMetrics(scrollArea, container);
            if (m.maxST <= 0) return;

            if (m.maxSliderTravel > 0) {
                const deltaY = e.clientY - startY;
                // Rapporto cinematico reale sull'intero documento: muovendo lo slider dall'inizio alla fine si scorre tutto il testo
                const scrollDelta = deltaY * (m.maxST / m.maxSliderTravel);
                scrollArea.scrollTop = Math.max(0, Math.min(m.maxST, startScrollTop + scrollDelta));
            }
        });

        document.addEventListener('mouseup', () => {
            if (isDragging) {
                isDragging = false;
                UI.Minimap._isDragging = false;
                document.body.style.cursor = 'default';
                if (UI.Minimap._isPeeking && !container.matches(':hover')) {
                    UI.Minimap._scheduleHidePeek(220);
                }
            }
        });

        document.addEventListener('mousedown', (e) => {
            if (!UI.Minimap._isPeeking) return;
            const target = e.target;
            if (target && target.closest && (target.closest('#minimapContainer') || target.closest('#minimapPeekTrigger'))) {
                return;
            }
            UI.Minimap.hidePeek(true);
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && UI.Minimap._isPeeking) {
                UI.Minimap.hidePeek(true);
                return;
            }
            if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key && e.key.toLowerCase() === 'm') {
                if (!AppState.currentNoteId || AppState.showMinimap) return;
                if (document.querySelector('.link-modal-overlay:not(.hidden), #advRelationPeekModalOverlay')) return;
                const drawer = document.getElementById('advGlobalDrawer');
                if (drawer && drawer.classList.contains('open')) return;
                e.preventDefault();
                if (UI.Minimap._isPeeking) UI.Minimap.hidePeek(true);
                else UI.Minimap.showPeek();
            }
        });

        if (typeof ResizeObserver !== 'undefined') {
            let resizeTimer = null;
            const schedulePeekTriggerUpdate = () => {
                clearTimeout(resizeTimer);
                resizeTimer = setTimeout(() => UI.Minimap.updatePeekTrigger(), 80);
            };
            UI.Minimap._peekResizeObserver = new ResizeObserver(schedulePeekTriggerUpdate);
            UI.Minimap._peekResizeObserver.observe(scrollArea);
            const noteContent = document.getElementById('noteContent');
            if (noteContent) UI.Minimap._peekResizeObserver.observe(noteContent);
        }

        UI.Minimap.updatePeekTrigger();

        if (AppState.showMinimap) {
            UI.Minimap.initObserver();
        }
    },

    initObserver: () => {
        const editor = document.getElementById('noteContent');
        if (!editor) return;

        if (UI.Minimap._observer) UI.Minimap._observer.disconnect();

        let syncTimer;
        UI.Minimap._observer = new MutationObserver((mutations) => {
            if (!AppState.showMinimap && !UI.Minimap._isPeeking) return;
            
            // Filtra mutazioni irrilevanti per performance (ignora la digitazione semplice di testo)
            const needsSync = mutations.some(m => 
                m.type === 'childList' || 
                (m.type === 'attributes' && (m.attributeName === 'class' || m.attributeName === 'style'))
            );

            if (needsSync) {
                clearTimeout(syncTimer);
                syncTimer = setTimeout(() => {
                    UI.Minimap.sync();
                }, 200); // Debounce per unire più modifiche DOM in un solo sync
            }
        });

        // Osserva l'editor per aggiunta/rimozione nodi (es. inserimento widget) e cambi di stile/classi (es. resize img o collapse)
        UI.Minimap._observer.observe(editor, { 
            childList: true, 
            subtree: true, 
            attributes: true, 
            attributeFilter: ['class', 'style'] 
        });
    }
};