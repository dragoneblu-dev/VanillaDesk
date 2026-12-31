/**
 * ui-security.js
 * Modulo dedicato alla UI e all'interazione dell'utente per la crittografia.
 * Gestione crittografia AES-GCM con prompt sicuri, rimozione password e blocco sessione (lockSession).
 * Internazionalizzato con supporto multi-lingua tramite modulo I18n.
 * FIX AUTOFILL & CREDENTIAL POPUP: Inserimento attributi autocomplete="new-password", data-lpignore
 * e disattivazione euristica form-manager per impedire a Chrome di suggerire credenziali esterne.
 * FIX MOUNT TARGET: Append protetto su document.body con fallback su document.documentElement.
 * FEAT PASSWORD POLICY: Validazione sicurezza minima su saveNewPassword (min. 8 caratteri, minuscola, maiuscola, numero e carattere speciale).
 * FIX A25: saveNewPassword e removePassword attendono la riscrittura completa prima di mostrare conferma (con ProgressModal su workspace FSAA grandi) e azzerano subito i campi password.
 */

Object.assign(UI, {
    PasswordManager: {
        _persistPasswordChange: async () => {
            if (typeof Store === 'undefined') return true;
            if (typeof Store.resetCryptoSession === 'function') {
                Store.resetCryptoSession();
            } else {
                Store._diskHashes = { notes: {}, databases: {}, index: "" };
            }
            Store.isDirty = true;

            if (AppState.storageMode === 'idb') {
                await Store.saveToIndexedDB();
                return !Store.isDirty;
            }
            if (AppState.workspaceHandle) {
                const totalNotes = Array.isArray(AppState.notes) ? AppState.notes.length : 0;
                const showModal = totalNotes > 3 && typeof UI.ProgressModal !== 'undefined';
                if (showModal) {
                    UI.ProgressModal.show(
                        I18n.t('security.drawer_title'),
                        I18n.t('progress.do_not_close'),
                        0,
                        totalNotes
                    );
                }
                try {
                    await Store.saveToFile((p) => {
                        if (showModal) UI.ProgressModal.update(p.message, p.current, p.total);
                    });
                } finally {
                    if (showModal) UI.ProgressModal.hide();
                }
                return !Store.isDirty;
            }
            if (typeof Store.saveLocalBackup === 'function') {
                return await Store.saveLocalBackup();
            }
            return true;
        },

        openSettings: () => {
            const hasPassword = !!AppState.documentPassword;
            
            const bodyHTML = `
                <div class="ui-security-banner">
                    ${I18n.t('security.banner_info')}
                </div>

                <div style="${hasPassword ? 'display:none;' : 'display:block;'}">
                    <label class="ui-label-primary">${I18n.t('security.new_password_label')}</label>
                    <input type="password" id="newDocPassword" name="workspace_encryption_key" autocomplete="new-password" data-lpignore="true" data-form-type="other" spellcheck="false" autocorrect="off" autocapitalize="off" class="modern-input ui-input-full" style="margin-bottom: 10px;" placeholder="${I18n.t('security.new_password_placeholder')}">
                    <div style="font-size:0.75rem; color:var(--text-secondary); margin:-6px 0 12px 0;">${I18n.t('security.password_requirements')}</div>
                    
                    <label class="ui-label-primary">${I18n.t('security.confirm_password_label')}</label>
                    <input type="password" id="newDocPasswordConfirm" name="workspace_encryption_confirm" autocomplete="new-password" data-lpignore="true" data-form-type="other" spellcheck="false" autocorrect="off" autocapitalize="off" class="modern-input ui-input-full" style="margin-bottom: 20px;" placeholder="${I18n.t('security.confirm_password_placeholder')}">
                    
                    <button class="btn btn-primary ui-flex-center ui-input-full" onclick="UI.PasswordManager.saveNewPassword()">
                        <span class="ui-flex-center ui-gap-small">${Icons.lock} ${I18n.t('security.encrypt_btn')}</span>
                    </button>
                </div>

                <div style="${hasPassword ? 'display:block;' : 'display:none;'}">
                    <div class="ui-danger-box">
                        <div style="color:var(--danger-color); margin-bottom:10px;"><span style="display:inline-flex; transform:scale(1.5);">${Icons.lock}</span></div>
                        <h3 style="margin-top:0; color:var(--text-primary); font-size:1rem;">${I18n.t('security.protected_title')}</h3>
                        <p style="font-size:0.8rem; color:var(--text-secondary); margin-bottom:15px;">${I18n.t('security.protected_desc')}</p>

                        <button class="btn ui-flex-center ui-input-full" style="margin-bottom:10px;" onclick="UI.PasswordManager.lockSession()">
                            <span class="ui-flex-center ui-gap-small">${Icons.lock} ${I18n.t('security.lock_session_btn')}</span>
                        </button>
                        
                        <button class="btn ui-flex-center ui-input-full" style="color:var(--danger-color); border-color:var(--danger-color);" onclick="UI.PasswordManager.removePassword()">
                            <span class="ui-flex-center ui-gap-small">${Icons.close} ${I18n.t('security.remove_protection_btn')}</span>
                        </button>
                    </div>
                </div>
            `;

            UI.openDrawer(`<span class="ui-flex-center ui-gap-small">${Icons.lock} ${I18n.t('security.drawer_title')}</span>`, bodyHTML, null);
        },

        saveNewPassword: async () => {
            const p1El = document.getElementById('newDocPassword');
            const p2El = document.getElementById('newDocPasswordConfirm');
            const p1 = p1El ? p1El.value : '';
            const p2 = p2El ? p2El.value : '';

            if (!p1) { alert(I18n.t('security.error_empty')); return; }
            const isStrong = p1.length >= 8 && /[a-z]/.test(p1) && /[A-Z]/.test(p1) && /\d/.test(p1) && /[^a-zA-Z0-9\s]/.test(p1);
            if (!isStrong) { alert(I18n.t('security.error_weak_password')); return; }
            if (p1 !== p2) { alert(I18n.t('security.error_mismatch')); return; }

            if (p1El) p1El.value = '';
            if (p2El) p2El.value = '';

            AppState.documentPassword = p1;
            const savedOk = await UI.PasswordManager._persistPasswordChange();

            if (!savedOk) {
                UI.showToast(I18n.t('common.error'), "error");
                return;
            }
            
            UI.closeDrawer();
            UI.showToast(I18n.t('security.toast_encrypted'), "success");
        },

        removePassword: async () => {
            if (!confirm(I18n.t('security.confirm_remove'))) return;

            AppState.documentPassword = null;
            const savedOk = await UI.PasswordManager._persistPasswordChange();

            if (!savedOk) {
                UI.showToast(I18n.t('common.error'), "error");
                return;
            }
            
            UI.closeDrawer();
            UI.showToast(I18n.t('security.toast_removed'), "info");
        },

        lockSession: async () => {
            if (typeof Store !== 'undefined' && Store.hasUnsavedChanges()) {
                if (AppState.storageMode === 'idb') {
                    await Store.saveToIndexedDB();
                } else if (AppState.workspaceHandle) {
                    await Store.saveToFile();
                } else {
                    await Store.saveLocalBackup();
                }
                if ((AppState.storageMode === 'idb' || AppState.workspaceHandle) && Store.isDirty) {
                    UI.showToast(I18n.t('common.error'), "error");
                    return;
                }
            }

            if (typeof Editor !== 'undefined') {
                if (typeof Editor.clearAllHistory === 'function') Editor.clearAllHistory();
                if (Editor.imageCache) {
                    Object.values(Editor.imageCache).forEach(url => {
                        try { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); } catch (_) {}
                    });
                }
                if (Editor.audioCache) {
                    Object.values(Editor.audioCache).forEach(url => {
                        try { if (url && url.startsWith('blob:')) URL.revokeObjectURL(url); } catch (_) {}
                    });
                }
                Editor.imageCache = {};
                Editor.audioCache = {};
            }

            AppState.documentPassword = null;
            AppState.vaultSaltHex = null;
            AppState.notes = [];
            AppState.databases = {};
            AppState.homeCitations = [];
            AppState.templates = [];
            AppState.currentNoteId = null;
            AppState.workspaceHandle = null;
            AppState.assetsHandle = null;
            AppState.workspaceId = null;
            AppState.idbWorkspaceId = null;
            AppState.storageMode = 'ram';
            AppState.fileName = I18n.t('common.no_workspace');

            if (typeof CryptoUtils !== 'undefined' && typeof CryptoUtils.clearCache === 'function') {
                CryptoUtils.clearCache();
            }
            if (typeof Store !== 'undefined') {
                Store._diskHashes = { notes: {}, databases: {}, index: "" };
                Store._baseDatabases = {};
                Store._lastImportedAssets = null;
                Store.isDirty = false;
            }

            UI.closeDrawer();
            if (typeof Store !== 'undefined' && typeof Store._finalizeUIAfterLoad === 'function') {
                Store._finalizeUIAfterLoad();
            }
        },

        promptForOpen: (customMessage = null) => {
            return new Promise((resolve) => {
                const overlay = document.createElement('div');
                overlay.className = 'link-modal-overlay';
                overlay.style.zIndex = '9999';

                const msg = customMessage || I18n.t('security.prompt_unlock_desc');

                overlay.innerHTML = `
                    <div class="link-modal modal-animate" style="width: 400px; padding: 20px;">
                        <div style="text-align:center; color:var(--accent-color); margin-bottom:15px;">
                            <span style="display:inline-flex; transform:scale(2);">${Icons.lock}</span>
                        </div>
                        <h3 style="margin-top:0; text-align:center; color:var(--text-primary);">${I18n.t('security.prompt_unlock_title')}</h3>
                        <p style="font-size:0.85rem; color:var(--text-secondary); text-align:center; margin-bottom:20px;">
                            ${msg}
                        </p>
                        <input type="password" id="decryptPasswordInput" name="workspace_decrypt_key" autocomplete="off" data-lpignore="true" data-form-type="other" spellcheck="false" autocorrect="off" autocapitalize="off" class="modern-input ui-input-full" style="margin-bottom:20px; font-size:1.1rem; text-align:center;" placeholder="${I18n.t('security.prompt_unlock_placeholder')}">
                        <div class="ui-flex-between ui-gap-medium">
                            <button class="btn ui-flex-center ui-input-full" onclick="document.getElementById('btnDecryptCancel').click()">${I18n.t('common.cancel')}</button>
                            <button class="btn btn-primary ui-flex-center ui-input-full" onclick="document.getElementById('btnDecryptConfirm').click()">${I18n.t('security.unlock_btn')}</button>
                        </div>
                        <button id="btnDecryptCancel" style="display:none;"></button>
                        <button id="btnDecryptConfirm" style="display:none;"></button>
                    </div>
                `;

                const mountTarget = document.body || document.documentElement;
                if (mountTarget) {
                    mountTarget.appendChild(overlay);
                }

                const input = document.getElementById('decryptPasswordInput');
                if (input) input.focus();

                if (input) {
                    input.addEventListener('keydown', (e) => {
                        if (e.key === 'Enter') document.getElementById('btnDecryptConfirm').click();
                    });
                }

                const cancelBtn = document.getElementById('btnDecryptCancel');
                if (cancelBtn) {
                    cancelBtn.onclick = () => {
                        overlay.remove();
                        resolve(null);
                    };
                }

                const confirmBtn = document.getElementById('btnDecryptConfirm');
                if (confirmBtn) {
                    confirmBtn.onclick = () => {
                        const pwd = input ? input.value : '';
                        overlay.remove();
                        resolve(pwd);
                    };
                }
            });
        }
    }
});