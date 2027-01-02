/**
 * tests/test-ui-security.js
 * Suite Modulare di Collaudo Unitario e di Integrazione.
 * Modulo testato: ui-security
 */

describe("UI Security: Password Manager, Modali Sblocco & Allarmi (test-ui-security.js)", () => {

    beforeEach(() => {
        let sandbox = document.getElementById('testSandBox');
        if (!sandbox) {
            sandbox = document.createElement('div');
            sandbox.id = 'testSandBox';
            document.body.appendChild(sandbox);
        }

        let drawer = document.getElementById('advGlobalDrawer');
        if (!drawer) {
            drawer = document.createElement('div');
            drawer.id = 'advGlobalDrawer';
            drawer.className = 'adv-drawer';
            drawer.innerHTML = `
                <div class="adv-drawer-header"><div id="advDrawerTitle"></div></div>
                <div id="advDrawerBody" class="adv-drawer-body"></div>
                <div id="advDrawerFooter" class="adv-drawer-footer"></div>
            `;
            sandbox.appendChild(drawer);
        }
    });

    afterEach(() => {
        AppState.documentPassword = null;
        UI.closeDrawer(true);
    });

    test("UI.PasswordManager: promptForOpen genera modale DOM e risolve con stringa digitata", async () => {
        const promise = UI.PasswordManager.promptForOpen("Sblocca");
        const input = document.getElementById('decryptPasswordInput');
        Assert.isNotNull(input);

        input.value = "MiaPassword";
        document.getElementById('btnDecryptConfirm').click();

        const pwd = await promise;
        Assert.strictEqual(pwd, "MiaPassword");
    });

    test("UI.PasswordManager: promptForOpen risolve con null se l'utente clicca Annulla", async () => {
        const promise = UI.PasswordManager.promptForOpen("Sblocca");
        document.getElementById('btnDecryptCancel').click();

        const pwd = await promise;
        Assert.isNull(pwd);
    });

    test("UI.PasswordManager: openSettings apre il Drawer mostrando il form di cifratura quando non c'è password", () => {
        AppState.documentPassword = null;
        UI.PasswordManager.openSettings();

        const drawer = document.getElementById('advGlobalDrawer');
        Assert.isTrue(drawer.classList.contains('open'));

        const p1 = document.getElementById('newDocPassword');
        const p2 = document.getElementById('newDocPasswordConfirm');
        Assert.isNotNull(p1);
        Assert.isNotNull(p2);
    });

    test("UI.PasswordManager: saveNewPassword rifiuta password vuota o non coincidenti", () => {
        UI.PasswordManager.openSettings();

        let alertShown = false;
        const origAlert = window.alert;
        window.alert = () => { alertShown = true; };

        try {
            // Password vuota
            document.getElementById('newDocPassword').value = '';
            document.getElementById('newDocPasswordConfirm').value = '';
            UI.PasswordManager.saveNewPassword();
            Assert.isTrue(alertShown);

            // Password non coincidenti
            alertShown = false;
            document.getElementById('newDocPassword').value = 'Segreta1';
            document.getElementById('newDocPasswordConfirm').value = 'Segreta2';
            UI.PasswordManager.saveNewPassword();
            Assert.isTrue(alertShown);
            Assert.isNull(AppState.documentPassword);
        } finally {
            window.alert = origAlert;
        }
    });

    test("UI.PasswordManager: saveNewPassword con password valida cifra il Workspace e invalida gli hash", async () => {
        UI.PasswordManager.openSettings();

        const p1El = document.getElementById('newDocPassword');
        const p2El = document.getElementById('newDocPasswordConfirm');
        p1El.value = 'PassConfermata123!';
        p2El.value = 'PassConfermata123!';

        let persisted = false;
        const origStorageMode = AppState.storageMode;
        const origHandle = AppState.workspaceHandle;
        const origSaveLocalBackup = Store.saveLocalBackup;
        AppState.storageMode = 'ram';
        AppState.workspaceHandle = null;
        Store.saveLocalBackup = async () => {
            persisted = true;
            return true;
        };

        try {
            await UI.PasswordManager.saveNewPassword();
            Assert.strictEqual(AppState.documentPassword, 'PassConfermata123!');
            Assert.strictEqual(p1El.value, '');
            Assert.strictEqual(p2El.value, '');
            Assert.isTrue(persisted);
        } finally {
            AppState.storageMode = origStorageMode;
            AppState.workspaceHandle = origHandle;
            Store.saveLocalBackup = origSaveLocalBackup;
        }
    });

    test("UI.PasswordManager: removePassword chiede conferma e azzera la protezione", async () => {
        AppState.documentPassword = 'VecchiaPassword1!';

        const origConfirm = window.confirm;
        const origStorageMode = AppState.storageMode;
        const origHandle = AppState.workspaceHandle;
        const origSaveLocalBackup = Store.saveLocalBackup;
        window.confirm = () => true;
        AppState.storageMode = 'ram';
        AppState.workspaceHandle = null;

        let persisted = false;
        Store.saveLocalBackup = async () => {
            persisted = true;
            return true;
        };

        try {
            await UI.PasswordManager.removePassword();
            Assert.isNull(AppState.documentPassword);
            Assert.isTrue(persisted);
        } finally {
            window.confirm = origConfirm;
            AppState.storageMode = origStorageMode;
            AppState.workspaceHandle = origHandle;
            Store.saveLocalBackup = origSaveLocalBackup;
        }
    });

});