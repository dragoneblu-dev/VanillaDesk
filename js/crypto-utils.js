/**
 * js/crypto-utils.js
 * Modulo di Sicurezza e Crittografia a Riposo (AES-GCM 256-bit & PBKDF2).
 * Fornisce derivazione chiavi deterministica (V2: 600.000 iterazioni; decifratura retrocompatibile V1: 100.000),
 * caching delle CryptoKey indicizzato via digest SHA-256 (A24/A25), crittografia autenticata conforme agli standard NIST SP 800-38D
 * e conversioni binarie Base64/Uint8Array.
 */

const CryptoUtils = {
    PBKDF2_ITERATIONS_V1: 100000,
    PBKDF2_ITERATIONS_V2: 600000,

    // Cache in-memory delle CryptoKey derivate: evita ricalcoli PBKDF2 per il medesimo salt/iterazioni/password
    _keyCache: new Map(),

    isEncrypted(text) {
        return typeof text === 'string' && (text.startsWith('PRONOTES_ENC_V1|') || text.startsWith('PRONOTES_ENC_V2|'));
    },

    async _getCacheKey(password, saltHex, iterations) {
        const enc = new TextEncoder();
        const digestBuf = await crypto.subtle.digest('SHA-256', enc.encode(password));
        const digestHex = Array.from(new Uint8Array(digestBuf)).map(b => b.toString(16).padStart(2, '0')).join('');
        return `${iterations}:${saltHex}:${digestHex}`;
    },

    async deriveKey(password, salt, iterations = this.PBKDF2_ITERATIONS_V2) {
        const saltHex = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');
        const cacheKey = await this._getCacheKey(password, saltHex, iterations);

        if (this._keyCache.has(cacheKey)) {
            return this._keyCache.get(cacheKey);
        }

        const enc = new TextEncoder();
        const keyMaterial = await crypto.subtle.importKey(
            "raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]
        );
        const derivedKey = await crypto.subtle.deriveKey(
            { name: "PBKDF2", salt: salt, iterations: iterations, hash: "SHA-256" },
            keyMaterial, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]
        );

        this._keyCache.set(cacheKey, derivedKey);
        return derivedKey;
    },

    bufferToBase64(buf) {
        const bytes = new Uint8Array(buf);
        let binary = '';
        for (let i = 0; i < bytes.byteLength; i++) {
            binary += String.fromCharCode(bytes[i]);
        }
        return window.btoa(binary);
    },

    base64ToBuffer(base64) {
        const binary = window.atob(base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) {
            bytes[i] = binary.charCodeAt(i);
        }
        return bytes;
    },

    // Supporta il passaggio opzionale di un salt coerente di Workspace per massimizzare il riuso della chiave
    async encrypt(text, password, explicitSalt = null) {
        const salt = (explicitSalt instanceof Uint8Array && explicitSalt.length === 16) 
            ? explicitSalt 
            : crypto.getRandomValues(new Uint8Array(16));
        
        // Ogni crittografia genera un IV casuale a 12 byte univoco secondo standard NIST SP 800-38D
        const iv = crypto.getRandomValues(new Uint8Array(12));
        const key = await this.deriveKey(password, salt, this.PBKDF2_ITERATIONS_V2);
        const enc = new TextEncoder();
        const cipherBuffer = await crypto.subtle.encrypt({ name: "AES-GCM", iv: iv }, key, enc.encode(text));
        
        const saltHex = Array.from(salt).map(b => b.toString(16).padStart(2, '0')).join('');
        const ivHex = Array.from(iv).map(b => b.toString(16).padStart(2, '0')).join('');
        const cipherBase64 = this.bufferToBase64(cipherBuffer);
        return `PRONOTES_ENC_V2|${saltHex}|${ivHex}|${cipherBase64}`;
    },

    async decrypt(encryptedString, password) {
        const parts = encryptedString.split('|');
        if (parts.length !== 4) throw new Error("Formato corrotto.");
        const version = parts[0];
        const iterations = version === 'PRONOTES_ENC_V2'
            ? this.PBKDF2_ITERATIONS_V2
            : (version === 'PRONOTES_ENC_V1' ? this.PBKDF2_ITERATIONS_V1 : 0);
        if (!iterations) throw new Error("Formato corrotto.");

        const salt = new Uint8Array(parts[1].match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
        const iv = new Uint8Array(parts[2].match(/.{1,2}/g).map(byte => parseInt(byte, 16)));
        const cipherBytes = this.base64ToBuffer(parts[3]);
        const key = await this.deriveKey(password, salt, iterations);
        const decryptedBuffer = await crypto.subtle.decrypt({ name: "AES-GCM", iv: iv }, key, cipherBytes);
        return new TextDecoder().decode(decryptedBuffer);
    },

    clearCache() {
        this._keyCache.clear();
    }
};