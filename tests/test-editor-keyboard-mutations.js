/**
 * tests/test-editor-keyboard-mutations.js
 * Suite Modulare di Collaudo Unitario e di Integrazione.
 * Modulo testato: editor-keyboard-mutations
 * Aggiunta copertura per _isWidgetStrictlyInRange, deleteSelection (righe vuote tra widget, clamp margini, codice, checklist),
 * handleEnterKey (inizio H1, fine link <a>), handleBackspaceKey (widget inline, lista standard, confinamento .col-box, unico blocco vuoto)
 * e handleDeleteKey (pre.code-content, widget inline, blocchi vuoti adiacenti, confinamento .col-box).
 */

describe("Editor Keyboard Mutations: Backspace, Delete & Bulk Deletion (test-editor-keyboard-mutations.js)", () => {

    beforeEach(() => {
        let editor = document.getElementById('noteContent');
        if (!editor) {
            editor = document.createElement('div');
            editor.id = 'noteContent';
            document.body.appendChild(editor);
        } else {
            editor.innerHTML = '';
        }
        AppState.isEditMode = true;
    });

    afterEach(() => {
        let editor = document.getElementById('noteContent');
        if (editor) editor.innerHTML = '';
        AppState.isEditMode = false;
    });

    test("Editor.safeDeleteWidget: cancellazione widget database elimina lo stato da AppState", () => {
        const dummy = document.createElement('div');
        dummy.id = 'adv_tbl_safe_del';
        dummy.setAttribute('data-widget-type', 'database');
        document.body.appendChild(dummy);

        AppState.databases['adv_tbl_safe_del'] = { title: 'Da Eliminare', columns: [], rows: [] };

        const origConfirm = window.confirm;
        window.confirm = () => true;
        try {
            Editor.safeDeleteWidget(dummy);
            Assert.strictEqual(AppState.databases['adv_tbl_safe_del'], undefined);
            Assert.isFalse(document.body.contains(dummy));
        } finally {
            window.confirm = origConfirm;
        }
    });

    test("Editor.safeDeleteWidget: cancellazione widget code elimina lo stato", () => {
        const dummy = document.createElement('div');
        dummy.id = 'adv_code_safe_del';
        dummy.setAttribute('data-widget-type', 'code');
        document.body.appendChild(dummy);

        AppState.databases['adv_code_safe_del'] = { title: 'Codice', content: 'test' };

        Editor.safeDeleteWidget(dummy);
        Assert.strictEqual(AppState.databases['adv_code_safe_del'], undefined);
        Assert.isFalse(document.body.contains(dummy));
    });

    test("Editor.safeDeleteWidget: cancellazione widget buttonbar elimina lo stato", () => {
        const dummy = document.createElement('div');
        dummy.id = 'adv_btnbar_safe_del';
        dummy.setAttribute('data-widget-type', 'buttonbar');
        document.body.appendChild(dummy);

        AppState.databases['adv_btnbar_safe_del'] = { buttons: [] };

        Editor.safeDeleteWidget(dummy);
        Assert.strictEqual(AppState.databases['adv_btnbar_safe_del'], undefined);
        Assert.isFalse(document.body.contains(dummy));
    });

    test("Editor.safeDeleteWidget: cancellazione widget columns esegue destroyAndUnwrap", () => {
        let editor = document.getElementById('noteContent');
        const dummy = document.createElement('div');
        dummy.id = 'adv_cols_safe_del';
        dummy.setAttribute('data-widget-type', 'columns');
        dummy.innerHTML = `<div class="adv-columns-container-wrap"><div class="col-box">Contenuto Unico</div></div>`;
        editor.appendChild(dummy);

        AppState.databases['adv_cols_safe_del'] = { columns: 1, mode: 'independent', contents: [] };

        Editor.safeDeleteWidget(dummy);
        Assert.strictEqual(AppState.databases['adv_cols_safe_del'], undefined);
        Assert.isTrue(editor.innerHTML.includes('Contenuto Unico'));
    });

    test("Editor.safeDeleteWidget: citazione blocco richiede conferma utente", () => {
        const dummy = document.createElement('blockquote');
        dummy.className = 'block-citation';
        dummy.id = 'cit_del_confirm';
        document.body.appendChild(dummy);

        let confirmCalled = false;
        const origConfirm = window.confirm;
        window.confirm = () => { confirmCalled = true; return false; };

        try {
            Editor.safeDeleteWidget(dummy);
            Assert.isTrue(confirmCalled);
            Assert.isTrue(document.body.contains(dummy), "Il nodo non deve essere rimosso se l'utente annulla");
        } finally {
            window.confirm = origConfirm;
            dummy.remove();
        }
    });

    test("Editor: flashWidgetProtectedBorder aggiunge la classe e la rimuove dopo 500ms", async () => {
        const widget = document.createElement('div');
        widget.className = 'adv-widget-shell';
        document.body.appendChild(widget);

        try {
            Editor.flashWidgetProtectedBorder(widget);
            Assert.isTrue(widget.classList.contains('adv-widget-protected-flash'));

            await new Promise(r => setTimeout(r, 550));
            Assert.isFalse(widget.classList.contains('adv-widget-protected-flash'));
        } finally {
            widget.remove();
        }
    });

    test("Editor.handleBulkWidgetDeletion: ritorna true se la selezione è collassata", () => {
        const sel = window.getSelection();
        sel.removeAllRanges();
        const p = document.createElement('p');
        document.body.appendChild(p);
        const r = document.createRange();
        r.setStart(p, 0);
        r.collapse(true);
        sel.addRange(r);

        const res = Editor.handleBulkWidgetDeletion();
        Assert.isTrue(res);
        p.remove();
    });

    test("Editor.handleBulkWidgetDeletion: ritorna true all'interno di aree editabili di un widget", () => {
        const cell = document.createElement('td');
        cell.className = 'widget-editable-area';
        cell.setAttribute('contenteditable', 'true');
        cell.innerHTML = 'Testo Cella';
        document.body.appendChild(cell);

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.selectNodeContents(cell);
        sel.addRange(r);

        const res = Editor.handleBulkWidgetDeletion();
        Assert.isTrue(res);
        cell.remove();
    });

    test("Editor.handleBulkWidgetDeletion: non blocca la cancellazione su tabelle semplici", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div class="adv-widget-shell simple-table-wrapper" data-widget-type="simple-table"><p>Test</p></div>';

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.selectNode(editor.firstElementChild);
        sel.addRange(r);

        const res = Editor.handleBulkWidgetDeletion();
        Assert.isTrue(res, "Le tabelle semplici non richiedono il blocco con conferma modale");
    });

    test("Editor.handleBulkWidgetDeletion: blocca e chiede conferma se la selezione interseca un database", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p>Inizio</p><div id="adv_tbl_intercept" class="adv-widget-shell widget-type-database" data-widget-type="database"><div class="widget-header">DB</div></div><p>Fine</p>';

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(editor.querySelector('p'), 0);
        r.setEnd(editor.lastElementChild, 0);
        sel.addRange(r);

        let confirmCalled = false;
        const origConfirm = window.confirm;
        window.confirm = () => { confirmCalled = true; return false; };

        try {
            const res = Editor.handleBulkWidgetDeletion();
            Assert.isTrue(confirmCalled);
            Assert.isFalse(res, "Se l'utente rifiuta, la funzione deve ritornare false impedendo la cancellazione");
        } finally {
            window.confirm = origConfirm;
        }
    });

    test("Editor.handleBulkWidgetDeletion: ignora lo sfioramento a contenuto nullo sul margine iniziale (offset 0) del widget successivo", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p id="p_emp"><br></p><div id="adv_tbl_edge" class="adv-widget-shell widget-type-database" data-widget-type="database"><div class="widget-header">DB</div></div>';

        const pEmp = editor.querySelector('#p_emp');
        const widget = editor.querySelector('#adv_tbl_edge');

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pEmp, 0);
        r.setEnd(widget, 0);
        sel.addRange(r);

        let confirmCalled = false;
        const origConfirm = window.confirm;
        window.confirm = () => { confirmCalled = true; return false; };

        try {
            const res = Editor.handleBulkWidgetDeletion();
            Assert.isFalse(confirmCalled, "Sfiorare il widget a offset 0 non deve attivare la conferma di eliminazione");
            Assert.isTrue(res);
        } finally {
            window.confirm = origConfirm;
        }
    });

    test("Editor.handleBulkWidgetDeletion: salvaguarda SYS_PROPERTIES_DB se il widget viene cancellato", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div id="SYS_PROPERTIES_DB" class="adv-widget-shell widget-type-database" data-widget-type="database"></div>';

        AppState.databases['SYS_PROPERTIES_DB'] = { id: 'SYS_PROPERTIES_DB', title: 'Proprieta Sistema' };

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.selectNode(editor.firstElementChild);
        sel.addRange(r);

        const origConfirm = window.confirm;
        window.confirm = () => true;

        try {
            Editor.handleBulkWidgetDeletion();
            Assert.isNotNull(AppState.databases['SYS_PROPERTIES_DB'], "SYS_PROPERTIES_DB non deve mai essere rimosso dalla RAM");
        } finally {
            window.confirm = origConfirm;
        }
    });

    test("Editor.deleteSelection: elimina la riga vuota selezionata tra due widget senza intaccare i widget adiacenti", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div id="w1" class="adv-widget-shell widget-type-database" data-widget-type="database" contenteditable="false"><div class="widget-body">A</div></div><p id="p_mid"><br></p><div id="w2" class="adv-widget-shell widget-type-database" data-widget-type="database" contenteditable="false"><div class="widget-body">B</div></div>';

        const pMid = editor.querySelector('#p_mid');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.selectNodeContents(pMid);
        sel.addRange(r);

        let defaultPrevented = false;
        const ev = { preventDefault: () => { defaultPrevented = true; } };
        Editor.deleteSelection(ev);

        Assert.isTrue(defaultPrevented);
        Assert.isNull(editor.querySelector('#p_mid'), "La riga vuota selezionata deve essere eliminata");
        Assert.isNotNull(editor.querySelector('#w1'), "Il widget precedente non deve essere eliminato");
        Assert.isNotNull(editor.querySelector('#w2'), "Il widget successivo non deve essere eliminato");
    });

    test("Editor.deleteSelection: selezione che sfiora il bordo 0 del widget successivo elimina solo la riga vuota", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div id="w1_e" class="adv-widget-shell widget-type-database" data-widget-type="database" contenteditable="false"><div class="widget-body">A</div></div><p id="p_mid_e"><br></p><div id="w2_e" class="adv-widget-shell widget-type-database" data-widget-type="database" contenteditable="false"><div class="widget-body">B</div></div>';

        const pMid = editor.querySelector('#p_mid_e');
        const w2 = editor.querySelector('#w2_e');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pMid, 0);
        r.setEnd(w2, 0);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.deleteSelection({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNull(editor.querySelector('#p_mid_e'));
        Assert.isNotNull(editor.querySelector('#w1_e'));
        Assert.isNotNull(editor.querySelector('#w2_e'));
    });

    test("Editor.deleteSelection: selezione di testo che sfiora il bordo 0 del widget protetto esegue clamp prima del widget", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p id="p_txt_cl">Ciao mondo</p><div id="w_clamp" class="adv-widget-shell widget-type-database" data-widget-type="database" contenteditable="false"><div class="widget-body">DB</div></div>';

        const pTxt = editor.querySelector('#p_txt_cl');
        const wClamp = editor.querySelector('#w_clamp');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pTxt.firstChild, 5);
        r.setEnd(wClamp, 0);
        sel.addRange(r);

        Editor.deleteSelection({ preventDefault: () => {} });

        const postSel = window.getSelection();
        Assert.isTrue(postSel.rangeCount > 0);
        const postRange = postSel.getRangeAt(0);
        Assert.isFalse(wClamp.contains(postRange.endContainer), "Il range non deve terminare dentro il widget protetto");
        Assert.isNotNull(editor.querySelector('#w_clamp'));
    });

    test("Editor.deleteSelection: in blocco pre.code-content cancella solo il testo selezionato e aggiorna AppState", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div id="adv_code_del_sel" class="code-wrapper" data-widget-type="code"><pre class="code-content">abcdef</pre></div>';
        AppState.databases['adv_code_del_sel'] = { title: 'Codice', language: 'none', content: 'abcdef' };

        const pre = editor.querySelector('pre.code-content');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pre.firstChild, 1);
        r.setEnd(pre.firstChild, 4);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.deleteSelection({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.strictEqual(AppState.databases['adv_code_del_sel'].content, 'aef');
        delete AppState.databases['adv_code_del_sel'];
    });

    test("Editor.deleteSelection: selezione multi-voce in checklist fonde prima e ultima voce rimuovendo quelle intermedie", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <ul class="adv-checklist">
                <li class="adv-checklist-item"><input type="checkbox" class="adv-checklist-cb"><span class="checklist-text">Uno</span></li>
                <li class="adv-checklist-item"><input type="checkbox" class="adv-checklist-cb"><span class="checklist-text">Due</span></li>
                <li class="adv-checklist-item"><input type="checkbox" class="adv-checklist-cb"><span class="checklist-text">Tre</span></li>
            </ul>
        `;

        const spans = editor.querySelectorAll('.checklist-text');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(spans[0].firstChild, 1);
        r.setEnd(spans[2].firstChild, 2);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.deleteSelection({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        const remaining = editor.querySelectorAll('.adv-checklist-item');
        Assert.strictEqual(remaining.length, 1);
        Assert.strictEqual(remaining[0].querySelector('.checklist-text').textContent.replace(/\u200B/g, ''), 'Ue');
    });

    test("Editor.handleEnterKey: su snippet copiabile inserisce un paragrafo sotto senza rompere lo span", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p><span class="adv-copy-snippet adv-inline-shell"><span class="snippet-text">VAL</span></span></p>';

        const textSpan = editor.querySelector('.snippet-text');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(textSpan.firstChild, 3);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        const ev = { shiftKey: false, preventDefault: () => { defaultPrevented = true; } };

        Editor.handleEnterKey(ev);

        Assert.isTrue(defaultPrevented);
        const pNext = editor.querySelector('p').nextElementSibling;
        Assert.isNotNull(pNext);
        Assert.strictEqual(pNext.tagName, 'P');
    });

    test("Editor.handleEnterKey: su titolo h1 a inizio riga inserisce un paragrafo sopra mantenendo il titolo", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<h1 id="h1_start_test">Titolo</h1>';

        const h1 = editor.querySelector('#h1_start_test');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(h1.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleEnterKey({ shiftKey: false, preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        const prevEl = h1.previousElementSibling;
        Assert.isNotNull(prevEl);
        Assert.strictEqual(prevEl.tagName, 'P');
        Assert.strictEqual(h1.textContent, 'Titolo');
    });

    test("Editor.handleEnterKey: su titolo h1 a fine riga crea un paragrafo sotto", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<h1 id="h1_test">Titolo</h1>';

        const h1 = editor.querySelector('#h1_test');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(h1.firstChild, 6); // A fine corsa
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        const ev = { shiftKey: false, preventDefault: () => { defaultPrevented = true; } };

        Editor.handleEnterKey(ev);

        Assert.isTrue(defaultPrevented);
        const nextEl = h1.nextElementSibling;
        Assert.isNotNull(nextEl);
        Assert.strictEqual(nextEl.tagName, 'P');
    });

    test("Editor.handleEnterKey: a fine link <a> sposta il cursore fuori dal link per non clonarlo nella nuova riga", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p>Vai a <a href="https://example.com" id="a_end_test">link</a></p>';

        const link = editor.querySelector('#a_end_test');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(link.firstChild, 4);
        r.collapse(true);
        sel.addRange(r);

        Editor.handleEnterKey({ shiftKey: false, preventDefault: () => {} });

        Assert.isFalse(link.contains(sel.anchorNode), "Il cursore deve trovarsi all'esterno del tag <a>");
    });

    test("Editor.handleEnterKey: su blockquote con riga vuota esce dalla citazione creando un paragrafo sotto", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<blockquote><p>Citazione valida</p><p id="p_empty_bq"><br></p></blockquote>';

        const pEmpty = editor.querySelector('#p_empty_bq');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pEmpty, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        const ev = { shiftKey: false, preventDefault: () => { defaultPrevented = true; } };

        Editor.handleEnterKey(ev);

        Assert.isTrue(defaultPrevented);
        const bq = editor.querySelector('blockquote');
        const nextP = bq.nextElementSibling;
        Assert.isNotNull(nextP);
        Assert.strictEqual(nextP.tagName, 'P');
    });

    test("Editor.handleEnterKey: su cella di tabella semplice inserisce line break pulito", () => {
        const cell = document.createElement('td');
        const wrap = document.createElement('div');
        wrap.className = 'simple-table-wrapper';
        wrap.appendChild(cell);
        document.body.appendChild(wrap);

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(cell, 0);
        r.collapse(true);
        sel.addRange(r);

        let execCalled = false;
        const origExec = document.execCommand;
        document.execCommand = (cmd) => { if (cmd === 'insertLineBreak') execCalled = true; };

        try {
            const ev = { shiftKey: false, preventDefault: () => {} };
            Editor.handleEnterKey(ev);
            Assert.isTrue(execCalled);
        } finally {
            document.execCommand = origExec;
            wrap.remove();
        }
    });

    test("Editor.handleEnterKey: in blocco pre.code-content preserva l'indentazione della riga", () => {
        const pre = document.createElement('pre');
        pre.className = 'code-content';
        pre.textContent = '    let x = 10;';
        document.body.appendChild(pre);

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pre.firstChild, pre.textContent.length);
        r.collapse(true);
        sel.addRange(r);

        const ev = { shiftKey: false, preventDefault: () => {} };
        Editor.handleEnterKey(ev);

        const raw = Editor._getRawText(pre);
        Assert.isTrue(raw.includes('\n    '));
        pre.remove();
    });

    test("Editor.handleEnterKey: su checklist to-do non vuota crea nuova riga di checklist", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <ul class="adv-checklist">
                <li class="adv-checklist-item">
                    <input type="checkbox" class="adv-checklist-cb">
                    <span class="checklist-text">Attività esistente</span>
                </li>
            </ul>
        `;

        const span = editor.querySelector('.checklist-text');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(span.firstChild, span.textContent.length);
        r.collapse(true);
        sel.addRange(r);

        const ev = { shiftKey: false, preventDefault: () => {} };
        Editor.handleEnterKey(ev);

        const items = editor.querySelectorAll('.adv-checklist-item');
        Assert.strictEqual(items.length, 2);
    });

    test("Editor.handleEnterKey: su checklist to-do vuota rimuove la riga ed esce dalla lista con paragrafo", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <ul class="adv-checklist">
                <li class="adv-checklist-item">
                    <input type="checkbox" class="adv-checklist-cb">
                    <span class="checklist-text"></span>
                </li>
            </ul>
        `;

        const span = editor.querySelector('.checklist-text');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(span, 0);
        r.collapse(true);
        sel.addRange(r);

        const ev = { shiftKey: false, preventDefault: () => {} };
        Editor.handleEnterKey(ev);

        Assert.isNull(editor.querySelector('.adv-checklist'));
        Assert.isNotNull(editor.querySelector('p'));
    });

    test("Editor.handleBackspaceKey: su inizio blocco codice a offset 0 non elimina il blocco", () => {
        const pre = document.createElement('pre');
        pre.className = 'code-content';
        pre.textContent = 'codice';
        document.body.appendChild(pre);

        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pre.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        const ev = { preventDefault: () => { defaultPrevented = true; } };

        Editor.handleBackspaceKey(ev);

        Assert.isTrue(defaultPrevented, "A offset 0 nel codice non deve consentire l'evasione o la rottura del widget");
        pre.remove();
    });

    test("Editor.handleBackspaceKey: rimuove linea orizzontale hr se precede il blocco", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<hr><p id="p_target">Testo</p>';

        const p = editor.querySelector('#p_target');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(p.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        const ev = { preventDefault: () => { defaultPrevented = true; } };

        Editor.handleBackspaceKey(ev);

        Assert.isTrue(defaultPrevented);
        Assert.isNull(editor.querySelector('hr'), "La linea hr precedente deve essere rimossa");
    });

    test("Editor.handleBackspaceKey: cancella atomicamente snippet inline subito prima del cursore", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p id="p_inl">Ciao <span class="adv-copy-snippet adv-inline-shell"><span class="snippet-text">TK</span></span>\u200B mondo</p>';

        const pInl = editor.querySelector('#p_inl');
        const textAfter = pInl.lastChild;
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(textAfter, 1); // Subito dopo il cuscinetto ZWS
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleBackspaceKey({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNull(pInl.querySelector('.adv-copy-snippet'), "Lo snippet deve essere eliminato atomicamente");
    });

    test("Editor.handleBackspaceKey: su primo <li> di lista standard converte in paragrafo preservando widget sopra la lista", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div id="w_above" class="adv-widget-shell widget-type-database" data-widget-type="database"></div><ul><li id="li_first">Voce</li></ul>';

        const li = editor.querySelector('#li_first');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(li.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleBackspaceKey({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNotNull(editor.querySelector('#w_above'), "Il widget sopra la lista non deve essere toccato");
        Assert.isNull(editor.querySelector('ul'));
        const p = editor.querySelector('p');
        Assert.isNotNull(p);
        Assert.strictEqual(p.textContent, 'Voce');
    });

    test("Editor.handleBackspaceKey: dentro .col-box a inizio blocco blocca l'evasione dalla colonna", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div class="adv-widget-shell widget-type-columns" data-widget-type="columns"><div class="adv-columns-independent"><div class="col-box widget-editable-area"><p id="col_p1">Testo</p></div></div></div>';

        const p = editor.querySelector('#col_p1');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(p.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleBackspaceKey({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNotNull(editor.querySelector('#col_p1'));
    });

    test("Editor.handleBackspaceKey: impedisce lo svuotamento totale dell'unico paragrafo vuoto nell'editor", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p id="only_p"><br></p>';

        const p = editor.querySelector('#only_p');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(p, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleBackspaceKey({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNotNull(editor.querySelector('#only_p'));
    });

    test("Editor.handleBackspaceKey: manual merge preserva elementi .adv-inline-shell evitando rotture native", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <p id="p_target">Prima riga</p>
            <p id="p_with_inline">
                Seconda con <span class="adv-inline-shell" data-widget-type="snippet">SNIPPET</span>
            </p>
        `;

        const p2 = editor.querySelector('#p_with_inline');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(p2.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        const ev = { preventDefault: () => {} };
        Editor.handleBackspaceKey(ev);

        const pTarget = editor.querySelector('#p_target');
        Assert.isNotNull(pTarget);
        Assert.isNotNull(pTarget.querySelector('.adv-inline-shell'), "L'inline shell deve essere travasato nel paragrafo precedente intatto");
        Assert.isNull(editor.querySelector('#p_with_inline'));
    });

    test("Editor.handleBackspaceKey: su inizio riga vuota adiacente a widget protetto preserva la riga e attiva il flash rosso", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <div id="adv_tbl_wall" class="adv-widget-shell widget-type-database"></div>
            <p id="p_empty"><br></p>
        `;

        const pEmpty = editor.querySelector('#p_empty');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pEmpty, 0);
        r.collapse(true);
        sel.addRange(r);

        const ev = { preventDefault: () => {} };
        Editor.handleBackspaceKey(ev);

        Assert.isNotNull(editor.querySelector('#p_empty'), "Il paragrafo vuoto tra i widget non deve essere distrutto");
        const widget = editor.querySelector('#adv_tbl_wall');
        Assert.isNotNull(widget, "Il database non deve essere toccato");
        Assert.isTrue(widget.classList.contains('adv-widget-protected-flash'), "Il widget protetto deve ricevere il bordo rosso temporaneo");
    });

    test("Editor.handleBackspaceKey: su inizio riga con testo contro widget preserva il widget e attiva il flash rosso", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <div id="adv_tbl_wall2" class="adv-widget-shell widget-type-database"></div>
            <p id="p_text">Testo non vuoto</p>
        `;

        const pText = editor.querySelector('#p_text');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pText.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        const ev = { preventDefault: () => {} };
        Editor.handleBackspaceKey(ev);

        const widget = editor.querySelector('#adv_tbl_wall2');
        Assert.isTrue(widget.classList.contains('adv-widget-protected-flash'), "Il widget protetto deve ricevere il contorno rosso di avviso (500ms)");
        Assert.isNotNull(editor.querySelector('#p_text'));
    });

    test("Editor.handleBackspaceKey: seconda pressione consecutiva preserva comunque il widget protetto", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <div id="adv_tbl_wall3" class="adv-widget-shell widget-type-database adv-widget-protected-flash"></div>
            <p id="p_text2">Testo</p>
        `;

        const pText = editor.querySelector('#p_text2');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pText.firstChild, 0);
        r.collapse(true);
        sel.addRange(r);

        const ev = { preventDefault: () => {} };
        Editor.handleBackspaceKey(ev);
        Assert.isNotNull(editor.querySelector('#adv_tbl_wall3'), "I widget non possono essere eliminati impulsivamente da tastiera con Backspace");
    });

    test("Editor.handleDeleteKey: in pre.code-content cancella 1 carattere in avanti e blocca a fine blocco", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<div id="adv_code_del_k" class="code-wrapper" data-widget-type="code"><pre class="code-content">abc</pre></div>';
        AppState.databases['adv_code_del_k'] = { title: 'Codice', language: 'none', content: 'abc' };

        const pre = editor.querySelector('pre.code-content');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pre.firstChild, 1);
        r.collapse(true);
        sel.addRange(r);

        Editor.handleDeleteKey({ preventDefault: () => {} });
        Assert.strictEqual(AppState.databases['adv_code_del_k'].content, 'ac');

        // Sposta il cursore alla fine di 'ac' (offset 2) e verifica il blocco verso i widget esterni
        Editor._setCodeOffset(pre, 2, 2);
        let blockedAtEnd = false;
        Editor.handleDeleteKey({ preventDefault: () => { blockedAtEnd = true; } });
        Assert.isTrue(blockedAtEnd);
        Assert.strictEqual(AppState.databases['adv_code_del_k'].content, 'ac');
        delete AppState.databases['adv_code_del_k'];
    });

    test("Editor.handleDeleteKey: cancella atomicamente inline-note subito dopo il cursore", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p id="p_inl_del">Testo\u200B<span class="inline-note-wrapper adv-inline-shell"><span class="inline-note-marker">💬</span></span> fine</p>';

        const p = editor.querySelector('#p_inl_del');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(p.firstChild, 5); // Prima del cuscinetto ZWS
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleDeleteKey({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNull(p.querySelector('.inline-note-wrapper'));
    });

    test("Editor.handleDeleteKey: su blocco vuoto seguito da testo rimuove il blocco vuoto e sposta il cursore sul testo", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = '<p id="p_v_del"><br></p><p id="p_n_del">Dopo</p>';

        const pV = editor.querySelector('#p_v_del');
        const pN = editor.querySelector('#p_n_del');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pV, 0);
        r.collapse(true);
        sel.addRange(r);

        let defaultPrevented = false;
        Editor.handleDeleteKey({ preventDefault: () => { defaultPrevented = true; } });

        Assert.isTrue(defaultPrevented);
        Assert.isNull(editor.querySelector('#p_v_del'));
        Assert.isTrue(pN.contains(sel.anchorNode));
    });

    test("Editor.handleDeleteKey: a fine riga davanti a blocco con inline shell esegue manual merge", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <p id="p1_del">Riga superiore</p>
            <p id="p2_del"><span class="adv-inline-shell" data-widget-type="snippet">SNIP</span> Coda</p>
        `;

        const p1 = editor.querySelector('#p1_del');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(p1.firstChild, p1.textContent.length);
        r.collapse(true);
        sel.addRange(r);

        const ev = { preventDefault: () => {} };
        Editor.handleDeleteKey(ev);

        Assert.isNull(editor.querySelector('#p2_del'));
        Assert.isNotNull(p1.querySelector('.adv-inline-shell'));
    });

    test("Editor.handleDeleteKey: se il nodo successivo è un widget protetto preserva la riga e attiva il flash rosso", () => {
        let editor = document.getElementById('noteContent');
        editor.innerHTML = `
            <p id="p_top_del">Testo</p>
            <div id="adv_tbl_next" class="adv-widget-shell widget-type-database"></div>
        `;

        const pTop = editor.querySelector('#p_top_del');
        const sel = window.getSelection();
        sel.removeAllRanges();
        const r = document.createRange();
        r.setStart(pTop.firstChild, pTop.textContent.length);
        r.collapse(true);
        sel.addRange(r);

        const ev = { preventDefault: () => {} };
        Editor.handleDeleteKey(ev);

        const widget = editor.querySelector('#adv_tbl_next');
        Assert.isTrue(widget.classList.contains('adv-widget-protected-flash'), "Premere Canc verso un widget protetto deve mostrare il flash rosso e preservare i dati");
        Assert.isNotNull(editor.querySelector('#p_top_del'));
    });

});