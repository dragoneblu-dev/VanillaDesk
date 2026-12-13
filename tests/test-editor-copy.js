/**
 * tests/test-editor-copy.js
 * Suite Modulare di Collaudo Unitario e di Integrazione.
 * Modulo testato: js/editor-copy.js
 * - Aggiunti test per elenchi numerati multipli/separati, selezione parziale interna a <ol> con start,
 *   liste annidate (sia <li><ul><li> sia <ul><ul><li> e <li><p>...</p><ul>...</ul></li>) con indentazione gerarchica e round-trip,
 *   protezione snippet riservati (.snippet-masked), esclusione nodi nascosti, blocco taglio su widget complessi,
 *   tabelle parziali (tr orfani) e helper binari immagini.
 */

describe("EditorCopy: Copia & Taglio (test-editor-copy.js)", () => {

    const ensureCopyInit = () => {
        if (!Editor._copyInterceptorReadyForTest) {
            Editor.initCopyInterceptor();
            Editor._copyInterceptorReadyForTest = true;
        }
    };

    const dispatchClipboardEvent = (type) => {
        const data = {};
        let prevented = false;
        const ev = new Event(type, { bubbles: true, cancelable: true });
        ev.preventDefault = () => { prevented = true; };
        Object.defineProperty(ev, 'clipboardData', {
            value: {
                setData: (k, v) => { data[k] = v; },
                getData: (k) => data[k] || ''
            }
        });
        document.dispatchEvent(ev);
        return { data, prevented };
    };

    test("Copy: ricostruisce gli stili antenati (b, i, u, s, code, link, span classi VanillaDesk) per selezioni parziali", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `<p><a href="https://example.com" data-link-note="Nota"><span class="tx-c6 hl-c5 ff-serif fs-large"><u><s><i><b>Testo parziale selezionato</b></i></s></u></span></a></p>`;
            const textNode = editor.querySelector('b').firstChild;

            const sel = window.getSelection();
            const range = document.createRange();
            range.setStart(textNode, 6);
            range.setEnd(textNode, 14); // "parziale"
            sel.removeAllRanges();
            sel.addRange(range);

            const { data, prevented } = dispatchClipboardEvent('copy');

            Assert.isTrue(prevented);
            Assert.strictEqual(data['text/plain'], "parziale");
            Assert.isTrue(data['text/html'].includes('<b>parziale</b>'));
            Assert.isTrue(data['text/html'].includes('<i>'));
            Assert.isTrue(data['text/html'].includes('<s>'));
            Assert.isTrue(data['text/html'].includes('<u>'));
            Assert.isTrue(data['text/html'].includes('tx-c6'));
            Assert.isTrue(data['text/html'].includes('hl-c5'));
            Assert.isTrue(data['text/html'].includes('ff-serif'));
            Assert.isTrue(data['text/html'].includes('fs-large'));
            Assert.isTrue(data['text/html'].includes('href="https://example.com"'));
            Assert.isTrue(data['text/html'].includes('data-link-note="Nota"'));
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: esporta paragrafi multipli con riga vuota intermedia senza duplicazioni", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `<p>Riga A</p><p><br></p><p>Riga B</p>`;
            const sel = window.getSelection();
            const range = document.createRange();
            range.setStart(editor.children[0].firstChild, 0);
            range.setEnd(editor.children[2].firstChild, 6);
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');

            Assert.strictEqual(data['text/plain'], "Riga A\n\nRiga B");
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: serializza tabelle (intere e frammenti tr orfani) come TSV su text/plain e rimuove maniglie UI da text/html", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `
                <div class="simple-table-wrapper">
                    <table>
                        <tbody>
                            <tr><th>Col1<span class="adv-col-resizer"></span></th><th>Col2</th></tr>
                            <tr><td class="adv-cell-selected">Val1</td><td>Val2</td></tr>
                        </tbody>
                    </table>
                </div>
            `;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor.querySelector('table'));
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');

            Assert.strictEqual(data['text/plain'].trim(), "Col1\tCol2\nVal1\tVal2");
            Assert.isFalse(data['text/html'].includes('adv-col-resizer'));
            Assert.isFalse(data['text/html'].includes('adv-cell-selected'));

            // Frammento parziale contenente solo righe <tr> senza <table> genitore
            const tbody = editor.querySelector('tbody');
            const partialRange = document.createRange();
            partialRange.selectNodeContents(tbody);
            sel.removeAllRanges();
            sel.addRange(partialRange);

            const partialRes = dispatchClipboardEvent('copy');
            Assert.strictEqual(partialRes.data['text/plain'].trim(), "Col1\tCol2\nVal1\tVal2");
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: formatta checklist, elenchi puntati e numerati con start personalizzato in text/plain", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `
                <ul class="adv-checklist">
                    <li class="adv-checklist-item"><input type="checkbox" class="adv-checklist-cb" checked><span class="checklist-text">Fatto</span></li>
                    <li class="adv-checklist-item"><input type="checkbox" class="adv-checklist-cb"><span class="checklist-text">Da fare</span></li>
                </ul>
                <ul><li>Punto A</li><li>Punto B</li></ul>
                <ol start="5"><li>Quinto</li><li>Sesto</li></ol>
            `;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor);
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');

            Assert.isTrue(data['text/plain'].includes("[x] Fatto"));
            Assert.isTrue(data['text/plain'].includes("[ ] Da fare"));
            Assert.isTrue(data['text/plain'].includes("- Punto A"));
            Assert.isTrue(data['text/plain'].includes("- Punto B"));
            Assert.isTrue(data['text/plain'].includes("5. Quinto"));
            Assert.isTrue(data['text/plain'].includes("6. Sesto"));
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: elenchi numerati multipli separati da righe ripartono ciascuno dal proprio start (1 o esplicito) e mai in modo cumulativo", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `
                <p>Sezione 2</p>
                <ol><li>Primo elenco A</li><li>Secondo A</li></ol>
                <p>Paragrafo separatore</p>
                <ol><li>Nuovo elenco B</li></ol>
                <p>Altro separatore</p>
                <ol start="4"><li>Partenza da quattro</li><li>Cinque</li></ol>
                <p>Sezione 5</p>
                <ol><li>Verifica uno</li><li>Verifica due</li><li>Verifica tre</li></ol>
            `;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor);
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');

            Assert.strictEqual(
                data['text/plain'],
                [
                    "Sezione 2",
                    "1. Primo elenco A",
                    "2. Secondo A",
                    "Paragrafo separatore",
                    "1. Nuovo elenco B",
                    "Altro separatore",
                    "4. Partenza da quattro",
                    "5. Cinque",
                    "Sezione 5",
                    "1. Verifica uno",
                    "2. Verifica due",
                    "3. Verifica tre"
                ].join('\n')
            );
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: selezione parziale interna a un <ol> preserva il numero di partenza corretto in text/html e text/plain", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `<ol start="5"><li>Quinto</li><li>Sesto</li><li>Settimo</li></ol>`;
            const ol = editor.querySelector('ol');
            const sel = window.getSelection();
            const range = document.createRange();
            range.setStart(ol.children[1].firstChild, 0); // "Sesto"
            range.setEnd(ol.children[2].firstChild, 7);   // "Settimo"
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');

            Assert.strictEqual(data['text/plain'], "6. Sesto\n7. Settimo");
            Assert.isTrue(data['text/html'].includes('<ol start="6">'));
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: liste annidate (<ul>/<ol>, <ul><ul><li> e <li><p>) mantengono voce genitore, indentazione gerarchica e numerazione indipendente", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `
                <ol>
                    <li><p>Padre 1</p>
                        <ul>
                            <li>Sotto A
                                <ul>
                                    <li>Livello 3</li>
                                </ul>
                            </li>
                            <li>Sotto B</li>
                        </ul>
                    </li>
                    <li>Padre 2
                        <ol>
                            <li>Figlio 2A</li>
                            <li>Figlio 2B</li>
                        </ol>
                    </li>
                </ol>
                <ul><li>Fratello</li><ul><li>Senza LI genitore</li></ul></ul>
            `;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor);
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');
            const lines = data['text/plain'].split('\n').filter(l => l.trim() !== '');

            Assert.strictEqual(lines[0], "1. Padre 1");
            Assert.strictEqual(lines[1], "  - Sotto A");
            Assert.strictEqual(lines[2], "    - Livello 3");
            Assert.strictEqual(lines[3], "  - Sotto B");
            Assert.strictEqual(lines[4], "2. Padre 2");
            Assert.strictEqual(lines[5], "  1. Figlio 2A");
            Assert.strictEqual(lines[6], "  2. Figlio 2B");
            Assert.strictEqual(lines[7], "- Fratello");
            Assert.strictEqual(lines[8], "  - Senza LI genitore");

            // Verifica round-trip: re-importando il plainText con _formatPlainTextForHTML la numerazione 1. -> 2. e i sotto-livelli restano intatti
            const reparsed = Editor._formatPlainTextForHTML(lines.slice(0, 7).join('\n'));
            const tmp = document.createElement('div');
            tmp.innerHTML = reparsed;
            const topOl = tmp.querySelector(':scope > ol');
            Assert.isNotNull(topOl);
            Assert.isFalse(topOl.hasAttribute('start'));
            const topLis = Array.from(topOl.children).filter(el => el.tagName === 'LI');
            Assert.strictEqual(topLis.length, 2);
            Assert.isNotNull(topLis[0].querySelector(':scope > ul > li > ul'));
            Assert.isNotNull(topLis[1].querySelector(':scope > ol'));
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: protegge snippet riservati (.snippet-masked) sia su selezione interna che mista ed esclude nodi nascosti/decorativi", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `
                <p>
                    Pubblico
                    <span class="adv-copy-snippet adv-inline-shell snippet-masked" data-widget-type="snippet" contenteditable="false">
                        <span class="snippet-text">Segreto123</span>
                        <span class="snippet-copy-btn">📋</span>
                    </span>
                    <span class="adv-copy-snippet adv-inline-shell" data-widget-type="snippet" contenteditable="false">
                        <span class="snippet-text">TokenPubblico</span>
                        <span class="snippet-copy-btn">📋</span>
                    </span>
                    <span class="inline-note-wrapper adv-inline-shell" contenteditable="false">
                        <span class="inline-note-marker">💬</span>
                        <span class="inline-note-data" style="display:none;">NotaNascosta</span>
                    </span>
                    <span class="adv-bookmark-marker adv-inline-shell" contenteditable="false">
                        <span class="bookmark-icon">🔖</span>
                        <span class="bookmark-comment-data" style="display:none;">CommentoSegnalibro</span>
                    </span>
                    Fine
                </p>
            `;

            const sel = window.getSelection();

            // Caso 1: selezione interamente interna allo snippet mascherato
            const secretTextNode = editor.querySelector('.snippet-masked .snippet-text').firstChild;
            const innerRange = document.createRange();
            innerRange.setStart(secretTextNode, 0);
            innerRange.setEnd(secretTextNode, 6);
            sel.removeAllRanges();
            sel.addRange(innerRange);

            const innerRes = dispatchClipboardEvent('copy');
            Assert.isTrue(innerRes.prevented);
            Assert.strictEqual(innerRes.data['text/plain'], "");
            Assert.strictEqual(innerRes.data['text/html'], "");

            // Caso 2: selezione mista dall'interno dello snippet mascherato fino alla fine del paragrafo
            const mixedRange = document.createRange();
            mixedRange.setStart(secretTextNode, 3);
            mixedRange.setEndAfter(editor.querySelector('p').lastChild);
            sel.removeAllRanges();
            sel.addRange(mixedRange);

            const mixedRes = dispatchClipboardEvent('copy');
            Assert.isFalse(mixedRes.data['text/plain'].includes("Segreto123"));
            Assert.isFalse(mixedRes.data['text/plain'].includes("reto123"));
            Assert.isFalse(mixedRes.data['text/html'].includes("Segreto123"));
            Assert.isFalse(mixedRes.data['text/html'].includes("reto123"));
            Assert.isTrue(mixedRes.data['text/plain'].includes("TokenPubblico"));
            Assert.isTrue(mixedRes.data['text/plain'].includes("Fine"));
            Assert.isFalse(mixedRes.data['text/plain'].includes("📋"));
            Assert.isFalse(mixedRes.data['text/plain'].includes("NotaNascosta"));
            Assert.isFalse(mixedRes.data['text/plain'].includes("CommentoSegnalibro"));
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy & Cut: dentro blocco codice estrae solo text/plain pulito e rimuove porzione tagliata", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        const prevEditMode = AppState.isEditMode;
        const prevDbs = AppState.databases;
        try {
            AppState.isEditMode = true;
            AppState.databases = AppState.databases || {};
            AppState.databases['adv_code_copy_test'] = { title: 'Codice', language: 'none', content: 'alpha\nbeta' };

            editor.innerHTML = `
                <div id="adv_code_copy_test" class="code-wrapper widget-type-code adv-widget-shell" data-widget-type="code" contenteditable="false">
                    <pre class="code-content" contenteditable="true" data-language="none">alpha<br>beta<br></pre>
                </div>
            `;
            const pre = editor.querySelector('pre.code-content');
            const sel = window.getSelection();
            const range = document.createRange();
            range.setStart(pre.firstChild, 0);
            range.setEnd(pre.childNodes[2], 4); // "alpha\nbeta"
            sel.removeAllRanges();
            sel.addRange(range);

            const copyRes = dispatchClipboardEvent('copy');
            Assert.isTrue(copyRes.prevented);
            Assert.strictEqual(copyRes.data['text/plain'], "alpha\nbeta");
            Assert.strictEqual(copyRes.data['text/html'], undefined);

            // Taglia solo "alpha"
            const cutRange = document.createRange();
            cutRange.setStart(pre.firstChild, 0);
            cutRange.setEnd(pre.firstChild, 5);
            sel.removeAllRanges();
            sel.addRange(cutRange);

            const cutRes = dispatchClipboardEvent('cut');
            Assert.isTrue(cutRes.prevented);
            Assert.strictEqual(cutRes.data['text/plain'], "alpha");
            Assert.strictEqual(AppState.databases['adv_code_copy_test'].content, "\nbeta");
        } finally {
            clearTimeout(Store.debounceTimer);
            Store.isDirty = false;
            window.getSelection().removeAllRanges();
            AppState.isEditMode = prevEditMode;
            AppState.databases = prevDbs;
            editor.innerHTML = prevHtml;
        }
    });

    test("Cut: blocca il taglio quando la selezione interseca un widget complesso protetto (es. Database)", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        const prevEditMode = AppState.isEditMode;
        const prevAlert = window.alert;
        let alertMsg = '';
        try {
            AppState.isEditMode = true;
            window.alert = (m) => { alertMsg = m; };
            editor.innerHTML = `
                <p>Prima</p>
                <div id="adv_tbl_cut_guard" class="adv-widget-shell adv-table-wrapper" data-widget-type="database" contenteditable="false">DB</div>
                <p>Dopo</p>
            `;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor);
            sel.removeAllRanges();
            sel.addRange(range);

            const { data, prevented } = dispatchClipboardEvent('cut');
            Assert.isTrue(prevented);
            Assert.isTrue(alertMsg.length > 0);
            Assert.strictEqual(data['text/plain'], undefined);
            Assert.isNotNull(editor.querySelector('#adv_tbl_cut_guard'));
        } finally {
            window.alert = prevAlert;
            window.getSelection().removeAllRanges();
            AppState.isEditMode = prevEditMode;
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy & Cut: immagine selezionata tramite ImageManager.activeImage preserva data-image-ref e rimuove su taglio", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        const prevEditMode = AppState.isEditMode;
        const prevActiveImg = typeof ImageManager !== 'undefined' ? ImageManager.activeImage : null;
        try {
            AppState.isEditMode = true;
            editor.innerHTML = `<p><img src="blob:test" data-image-ref="img_copy_1.webp" class="broken-image"></p>`;
            const img = editor.querySelector('img');
            window.getSelection().removeAllRanges();
            ImageManager.activeImage = img;

            const copyRes = dispatchClipboardEvent('copy');
            Assert.isTrue(copyRes.prevented);
            Assert.isTrue(copyRes.data['text/html'].includes('data-image-ref="img_copy_1.webp"'));
            Assert.isFalse(copyRes.data['text/html'].includes('broken-image'));

            const cutRes = dispatchClipboardEvent('cut');
            Assert.isTrue(cutRes.prevented);
            Assert.isNull(editor.querySelector('img'));
        } finally {
            clearTimeout(Store.debounceTimer);
            Store.isDirty = false;
            ImageManager.activeImage = prevActiveImg;
            AppState.isEditMode = prevEditMode;
            editor.innerHTML = prevHtml;
        }
    });

    test("Copy: normalizza tag <input> in <span> leggibili nel frammento copiato", () => {
        ensureCopyInit();
        const editor = document.getElementById('noteContent');
        const prevHtml = editor.innerHTML;
        try {
            editor.innerHTML = `<div><input type="checkbox" checked><input type="text" data-raw-value="42"></div>`;
            const sel = window.getSelection();
            const range = document.createRange();
            range.selectNodeContents(editor.firstElementChild);
            sel.removeAllRanges();
            sel.addRange(range);

            const { data } = dispatchClipboardEvent('copy');

            Assert.isFalse(data['text/html'].includes('<input'));
            Assert.isTrue(data['text/html'].includes('<span>Sì</span>'));
            Assert.isTrue(data['text/html'].includes('<span>42</span>'));
        } finally {
            window.getSelection().removeAllRanges();
            editor.innerHTML = prevHtml;
        }
    });

    test("Helpers immagini: _imageElementToDataUrl gestisce immagini rotte/incomplete e _dataUrlToBlob converte PNG valido", () => {
        const brokenImg = document.createElement('img');
        brokenImg.setAttribute('data-broken', 'true');
        Assert.isNull(Editor._imageElementToDataUrl(brokenImg));
        Assert.isNull(Editor._imageElementToDataUrl(null));

        const png1x1 = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
        const blob = Editor._dataUrlToBlob(png1x1);
        Assert.isNotNull(blob);
        Assert.strictEqual(blob.type, 'image/png');
        Assert.isTrue(blob.size > 0);
        Assert.isNull(Editor._dataUrlToBlob('invalid-data-url'));
    });

});