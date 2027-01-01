/**
 * ui-scrollspy.js
 * Sottomodulo di UI.
 * Gestisce l'evidenziazione dell'Indice Laterale (TOC) sincronizzato con lo scorrimento della pagina.
 * Aggiornato per utilizzare --shell-active-text (con fallback su --accent-color) sul capitolo attivo nella sidebar.
 * FIX OMONIMI, CLEAN TEXT & SOGLIA: Corrispondenza 1:1 per indice sui soli header non vuoti con UI._getHeaderCleanText,
 * fallback su confronto trimmato e soglia allineata al 25% di ui-notes-nav.js.
 */

Object.assign(UI, {
    updateTOCScrollSpy: () => {
        if (AppState.isSwitchingNote) return;
        const editor = document.getElementById('noteContent');
        const scrollArea = document.querySelector('.editor-scroll-content');
        if (!editor || !scrollArea) return;

        const headers = (typeof Editor !== 'undefined' && typeof Editor.getChapterHeaders === 'function')
            ? Editor.getChapterHeaders(editor)
            : Array.from(editor.querySelectorAll('h1, h2, h3')).filter(h => !h.closest('.adv-widget-shell'));
        const tocNodes = document.querySelectorAll('.dynamic-toc-container .toc-node');
        
        if (headers.length === 0 || tocNodes.length === 0) return;

        const validHeaders = [];
        for (let i = 0; i < headers.length; i++) {
            const hText = (typeof UI._getHeaderCleanText === 'function')
                ? UI._getHeaderCleanText(headers[i])
                : headers[i].innerText.trim();
            if (hText) validHeaders.push({ el: headers[i], text: hText });
        }
        if (validHeaders.length === 0) return;

        let activeIdx = -1;
        const areaRect = scrollArea.getBoundingClientRect();
        
        // Linea di innesco posizionata al 25% dello schermo (coerente con la cronologia/anteprima)
        const triggerLine = areaRect.top + (areaRect.height * 0.25); 

        // Scorriamo all'indietro: Il primo header (partendo dal basso) che ha superato la linea di innesco
        // verso l'alto, è quello attualmente in lettura.
        for (let i = validHeaders.length - 1; i >= 0; i--) {
            const rect = validHeaders[i].el.getBoundingClientRect();
            if (rect.top <= triggerLine) {
                activeIdx = i;
                break;
            }
        }

        // Se nessun header ha superato la linea ma stiamo leggendo l'inizio, non evidenziamo nulla (o il primo)
        tocNodes.forEach(node => {
            node.style.color = '';
            node.style.fontWeight = '';
        });

        if (activeIdx !== -1) {
            const activeText = validHeaders[activeIdx].text;
            let matchedNode = null;

            if (tocNodes[activeIdx]) {
                const candidateSpan = tocNodes[activeIdx].querySelector('span:not(.toc-icon)');
                if (candidateSpan && candidateSpan.innerText.trim() === activeText) {
                    matchedNode = tocNodes[activeIdx];
                }
            }

            if (!matchedNode) {
                for (let node of tocNodes) {
                    const titleSpan = node.querySelector('span:not(.toc-icon)');
                    if (titleSpan && titleSpan.innerText.trim() === activeText) {
                        matchedNode = node;
                        break;
                    }
                }
            }

            if (matchedNode) {
                matchedNode.style.color = 'var(--shell-active-text, var(--accent-color))';
                matchedNode.style.fontWeight = 'bold';
                
                // Se l'albero è molto lungo, facciamo scorrere morbidamente la sidebar
                // affinché il capitolo evidenziato sia sempre visibile
                const treeContainer = document.getElementById('treeContainer');
                if (treeContainer) {
                    const nodeRect = matchedNode.getBoundingClientRect();
                    const treeRect = treeContainer.getBoundingClientRect();
                    if (nodeRect.top < treeRect.top || nodeRect.bottom > treeRect.bottom) {
                        matchedNode.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
                    }
                }
            }
        }
    }
});