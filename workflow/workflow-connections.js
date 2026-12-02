/**
 * workflow-connections.js
 * Modulo Connessioni per Workflow Studio:
 * - Algoritmo di determinazione geometrica delle porte con Natural Vector Alignment.
 * - Connessione a segmento dritto per nodi allineati sull'asse orizzontale o verticale.
 * - Supporto completo a porte multiple (più uscite dalla stessa porta OUT, più ingressi nella porta IN).
 * - Confluenza Intelligente (Edge Bundling / Trunking): quando più collegamenti convergono sulla
 *   stessa porta, si uniscono in un unico tronco comune tramite raccordi morbidi (R >= 12px),
 *   eliminando doppie linee parallele e riducendo il disordine visivo.
 * - Separazione space-aware su corsie parallele esclusivamente per segmenti collineari in direzioni
 *   opposte, lasciando condividere la tratta alle linee nella stessa direzione (Convogli).
 * - Rigoroso vincolo di esclusività: un punto IN non può diventare OUT e viceversa.
 * - Evitamento ostacoli reale tramite Pathfinder A* su griglia ortogonale sparsa (R >= 12px)
 *   con self-avoidance garantita su nodo sorgente e destinazione.
 * - Selezione intelligente delle porte con penalità di collisione (Obstacle Crossing Penalty)
 *   e tangenti Bézier proiettate per impedire sovrapposizioni e sbandate su nodi intermedi.
 * - Ereditarietà automatica del verso della relazione tramite getEffectiveDirection().
 * - Filtraggio preventivo degli archi per verificare l'esistenza fisica di entrambi i nodi in db.rows.
 * - Persistenza atomica delle relazioni sia in IndexedDB (Modalità Browser) sia su disco (FSAA).
 */

WorkflowApp._portRoles = WorkflowApp._portRoles || {};

Object.assign(WorkflowApp, {

    // =========================================================================
    // GEOMETRIA DEI 4 PUNTI CARDINALI SULLE SCHEDE
    // =========================================================================
    getNodePortGeometry: (nodeId, side) => {
        const nodePos = WorkflowApp.layout.nodes ? WorkflowApp.layout.nodes[nodeId] : null;
        const nodeEl = document.getElementById(`wf_node_${nodeId}`);
        const nodeW = 288;
        const nodeH = nodeEl ? nodeEl.offsetHeight : 80;

        if (!nodePos || !isFinite(nodePos.x) || !isFinite(nodePos.y)) {
            return { x: 0, y: 0, normal: { x: 1, y: 0 }, side: side || 'right' };
        }

        switch (side) {
            case 'top':
                return { x: nodePos.x + (nodeW / 2), y: nodePos.y, normal: { x: 0, y: -1 }, side };
            case 'bottom':
                return { x: nodePos.x + (nodeW / 2), y: nodePos.y + nodeH, normal: { x: 0, y: 1 }, side };
            case 'left':
                return { x: nodePos.x, y: nodePos.y + (nodeH / 2), normal: { x: -1, y: 0 }, side };
            case 'right':
            default:
                return { x: nodePos.x + nodeW, y: nodePos.y + (nodeH / 2), normal: { x: 1, y: 0 }, side };
        }
    },

    // =========================================================================
    // INTERSEZIONI GEOMETRICHE E COLLISION DETECTION
    // =========================================================================
    _lineIntersectsLine: (x1, y1, x2, y2, x3, y3, x4, y4) => {
        const denom = (y4 - y3) * (x2 - x1) - (x4 - x3) * (y2 - y1);
        if (Math.abs(denom) < 1e-6) return false;
        const ua = ((x4 - x3) * (y1 - y3) - (y4 - y3) * (x1 - x3)) / denom;
        const ub = ((x2 - x1) * (y1 - y3) - (y2 - y1) * (x1 - x3)) / denom;
        return (ua >= 0 && ua <= 1 && ub >= 0 && ub <= 1);
    },

    _segmentIntersectsBox: (p1, p2, box) => {
        const minX = Math.min(p1.x, p2.x);
        const maxX = Math.max(p1.x, p2.x);
        const minY = Math.min(p1.y, p2.y);
        const maxY = Math.max(p1.y, p2.y);

        if (maxX < box.x || minX > box.x + box.w || maxY < box.y || minY > box.y + box.h) {
            return false;
        }

        const inside = (p) => p.x > box.x + 2 && p.x < box.x + box.w - 2 && p.y > box.y + 2 && p.y < box.y + box.h - 2;
        if (inside(p1) || inside(p2)) return true;

        const bL = box.x, bR = box.x + box.w, bT = box.y, bB = box.y + box.h;
        return (
            WorkflowApp._lineIntersectsLine(p1.x, p1.y, p2.x, p2.y, bL, bT, bR, bT) ||
            WorkflowApp._lineIntersectsLine(p1.x, p1.y, p2.x, p2.y, bR, bT, bR, bB) ||
            WorkflowApp._lineIntersectsLine(p1.x, p1.y, p2.x, p2.y, bR, bB, bL, bB) ||
            WorkflowApp._lineIntersectsLine(p1.x, p1.y, p2.x, p2.y, bL, bB, bL, bT)
        );
    },

    _getAdaptiveStub: (p, n, obstacles, ownId = null) => {
        let stub = 20;
        if (!obstacles || obstacles.length === 0) return stub;

        for (let i = 0; i < obstacles.length; i++) {
            const b = obstacles[i];
            if (ownId && b.id === ownId) continue;
            if (p.x > b.x + 1 && p.x < b.x + b.w - 1 && p.y > b.y + 1 && p.y < b.y + b.h - 1) continue;

            if (n.x !== 0) {
                if (p.y >= b.y - 4 && p.y <= b.y + b.h + 4) {
                    const d = n.x > 0 ? (b.x - p.x) : (p.x - (b.x + b.w));
                    if (d > 0 && d < 28) {
                        stub = Math.min(stub, Math.max(6, d * 0.5));
                    }
                }
            } else if (n.y !== 0) {
                if (p.x >= b.x - 4 && p.x <= b.x + b.w + 4) {
                    const d = n.y > 0 ? (b.y - p.y) : (p.y - (b.y + b.h));
                    if (d > 0 && d < 28) {
                        stub = Math.min(stub, Math.max(6, d * 0.5));
                    }
                }
            }
        }
        return stub;
    },

    _isValidStubTransition: (q1, n1, nextPt, prevPt, q2, n2) => {
        // Verifica che da q1 non si torni indietro lungo -n1
        if (nextPt) {
            if (n1.x > 0 && Math.abs(nextPt.y - q1.y) < 1 && nextPt.x < q1.x - 0.5) return false;
            if (n1.x < 0 && Math.abs(nextPt.y - q1.y) < 1 && nextPt.x > q1.x + 0.5) return false;
            if (n1.y > 0 && Math.abs(nextPt.x - q1.x) < 1 && nextPt.y < q1.y - 0.5) return false;
            if (n1.y < 0 && Math.abs(nextPt.x - q1.x) < 1 && nextPt.y > q1.y + 0.5) return false;
        }
        // Verifica che verso q2 non si arrivi provenendo da +n2 (interno al nodo target)
        if (prevPt) {
            if (n2.x > 0 && Math.abs(prevPt.y - q2.y) < 1 && prevPt.x < q2.x - 0.5) return false;
            if (n2.x < 0 && Math.abs(prevPt.y - q2.y) < 1 && prevPt.x > q2.x + 0.5) return false;
            if (n2.y > 0 && Math.abs(prevPt.x - q2.x) < 1 && prevPt.y < q2.y - 0.5) return false;
            if (n2.y < 0 && Math.abs(prevPt.x - q2.x) < 1 && prevPt.y > q2.y + 0.5) return false;
        }
        return true;
    },

    _getHitBoxesForRoute: (obstacles, ptA, ptB) => {
        const hitBoxes = [];
        const basePad = 4;
        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            const ex = { x: obs.x - basePad, y: obs.y - basePad, w: obs.w + basePad * 2, h: obs.h + basePad * 2 };
            const containsA = ptA.x > ex.x && ptA.x < ex.x + ex.w && ptA.y > ex.y && ptA.y < ex.y + ex.h;
            const containsB = ptB.x > ex.x && ptB.x < ex.x + ex.w && ptB.y > ex.y && ptB.y < ex.y + ex.h;
            if (containsA || containsB) {
                const rawContainsA = ptA.x > obs.x + 0.5 && ptA.x < obs.x + obs.w - 0.5 && ptA.y > obs.y + 0.5 && ptA.y < obs.y + obs.h - 0.5;
                const rawContainsB = ptB.x > obs.x + 0.5 && ptB.x < obs.x + obs.w - 0.5 && ptB.y > obs.y + 0.5 && ptB.y < obs.y + obs.h - 0.5;
                if (!rawContainsA && !rawContainsB) {
                    hitBoxes.push({ x: obs.x + 0.5, y: obs.y + 0.5, w: Math.max(1, obs.w - 1), h: Math.max(1, obs.h - 1) });
                }
            } else {
                hitBoxes.push(ex);
            }
        }
        return hitBoxes;
    },

    /**
     * Verifica rapida delle collisioni di una traiettoria candidata
     * contro gli ostacoli noti sul canvas (inclusa self-collision su u/v per stile ortogonale).
     */
    _checkTrajectoryCollisions: (p1, n1, p2, n2, obstacles, styleMode, sourceRect = null, targetRect = null) => {
        if (styleMode === 'bezier') {
            if (!obstacles || obstacles.length === 0) return 0;

            const minX = Math.min(p1.x, p2.x) - 40;
            const maxX = Math.max(p1.x, p2.x) + 40;
            const minY = Math.min(p1.y, p2.y) - 40;
            const maxY = Math.max(p1.y, p2.y) + 40;

            let collisions = 0;

            for (let i = 0; i < obstacles.length; i++) {
                const obs = obstacles[i];
                // Test rapido di esclusione Axis-Aligned Bounding Box (AABB)
                if (obs.x > maxX || obs.x + obs.w < minX || obs.y > maxY || obs.y + obs.h < minY) {
                    continue;
                }

                const dx = p2.x - p1.x;
                const dy = p2.y - p1.y;
                const dist = Math.hypot(dx, dy) || 1;

                const proj1 = (dx * n1.x) + (dy * n1.y);
                const h1 = proj1 > 0 ? Math.max(24, Math.min(180, proj1 * 0.5)) : Math.max(40, Math.min(140, dist * 0.3));

                const proj2 = (dx * (-n2.x)) + (dy * (-n2.y));
                const h2 = proj2 > 0 ? Math.max(24, Math.min(180, proj2 * 0.5)) : Math.max(40, Math.min(140, dist * 0.3));

                const c1 = { x: p1.x + n1.x * h1, y: p1.y + n1.y * h1 };
                const c2 = { x: p2.x + n2.x * h2, y: p2.y + n2.y * h2 };

                let hit = false;
                let prevPt = p1;
                for (let step = 1; step <= 8; step++) {
                    const t = step / 8;
                    const it = 1 - t;
                    const curPt = {
                        x: (it * it * it * p1.x) + (3 * it * it * t * c1.x) + (3 * it * t * t * c2.x) + (t * t * t * p2.x),
                        y: (it * it * it * p1.y) + (3 * it * it * t * c1.y) + (3 * it * t * t * c2.y) + (t * t * t * p2.y)
                    };

                    if (WorkflowApp._segmentIntersectsBox(prevPt, curPt, obs)) {
                        hit = true;
                        break;
                    }
                    prevPt = curPt;
                }

                if (hit) collisions++;
            }

            return collisions;
        }

        // Controllo ortogonale sul percorso semplice diretto: penalizza collisioni e inversioni sugli stub
        const allBoxes = obstacles ? [...obstacles] : [];
        if (sourceRect) allBoxes.push(sourceRect);
        if (targetRect) allBoxes.push(targetRect);

        const stub1 = WorkflowApp._getAdaptiveStub(p1, n1, allBoxes, sourceRect ? sourceRect.id : null);
        const stub2 = WorkflowApp._getAdaptiveStub(p2, n2, allBoxes, targetRect ? targetRect.id : null);
        const q1 = { x: p1.x + n1.x * stub1, y: p1.y + n1.y * stub1 };
        const q2 = { x: p2.x + n2.x * stub2, y: p2.y + n2.y * stub2 };

        const directInner = WorkflowApp._buildDirectOrthogonalInner(q1, n1, q2, n2, null);
        const hitBoxes = WorkflowApp._getHitBoxesForRoute(allBoxes, q1, q2);

        let penaltyCount = 0;
        const validDirs = WorkflowApp._isValidStubTransition(
            q1, n1, directInner[1], directInner[directInner.length - 2], q2, n2
        );
        if (!validDirs) penaltyCount++;

        for (let i = 0; i < hitBoxes.length; i++) {
            const hb = hitBoxes[i];
            for (let w = 0; w < directInner.length - 1; w++) {
                if (WorkflowApp._segmentIntersectsBox(directInner[w], directInner[w + 1], hb)) {
                    penaltyCount++;
                    break;
                }
            }
        }

        return penaltyCount;
    },

    // =========================================================================
    // TRASCINAMENTO INTERATTIVO COLLEGAMENTO (DRAG-TO-CONNECT)
    // =========================================================================
    startLinkDrag: (e, rowId, side = 'right') => {
        if (WorkflowApp.layout.locked) {
            UI.showToast(I18n.t('workflow.toast_locked_no_connect'), "warning");
            return;
        }

        // Verifica vincolo esclusività: la porta non può emettere se è già usata come ingresso
        const portEl = document.querySelector(`#wf_node_${rowId} .wf-port.${side}`);
        if (portEl && portEl.classList.contains('is-in')) {
            UI.showToast(I18n.t('workflow.toast_port_is_in'), "warning");
            e.stopPropagation();
            e.preventDefault();
            return;
        }

        e.stopPropagation();
        e.preventDefault();

        const nodeEl = document.getElementById(`wf_node_${rowId}`);
        if (!nodeEl) return;

        document.body.classList.add('is-linking');

        const geo = WorkflowApp.getNodePortGeometry(rowId, side);

        const svg = document.getElementById('canvasSvgLayer');
        const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        path.setAttribute('stroke', 'var(--accent-color)');
        path.style.strokeWidth = 'calc(var(--wf-line-width, 1.5px) * 1.5)';
        path.setAttribute('stroke-dasharray', '5');
        path.setAttribute('fill', 'none');
        path.setAttribute('marker-end', 'url(#wfArrow)');
        if (svg) svg.appendChild(path);

        WorkflowApp.linkDragState = {
            active: true,
            fromRowId: rowId,
            fromPortSide: side,
            startX: geo.x,
            startY: geo.y,
            tempPath: path
        };

        WorkflowApp.runLinkAutoPan();
    },

    runLinkAutoPan: () => {
        if (!WorkflowApp.linkDragState.active) return;

        const viewport = document.getElementById('canvasViewport');
        if (!viewport) return;

        const rect = viewport.getBoundingClientRect();
        const margin = 60;
        const maxSpeed = 16;

        const mx = WorkflowApp.lastMouseClient.x;
        const my = WorkflowApp.lastMouseClient.y;

        let panDx = 0;
        let panDy = 0;

        if (mx < rect.left + margin) panDx = ((margin - (mx - rect.left)) / margin) * maxSpeed;
        else if (mx > rect.right - margin) panDx = -((margin - (rect.right - mx)) / margin) * maxSpeed;

        if (my < rect.top + margin) panDy = ((margin - (my - rect.top)) / margin) * maxSpeed;
        else if (my > rect.bottom - margin) panDy = -((margin - (rect.bottom - my)) / margin) * maxSpeed;

        if (panDx !== 0 || panDy !== 0) {
            WorkflowApp.layout.pan.x += panDx;
            WorkflowApp.layout.pan.y += panDy;
            WorkflowApp.updateCanvasTransform();
            WorkflowApp.updateTempLinkPath();
        }

        requestAnimationFrame(WorkflowApp.runLinkAutoPan);
    },

    updateTempLinkPath: () => {
        if (!WorkflowApp.linkDragState.active || !WorkflowApp.linkDragState.tempPath) return;

        const plane = document.getElementById('canvasPlane');
        if (!plane) return;

        const rect = plane.getBoundingClientRect();
        const zoom = WorkflowApp.layout.zoom || 1;

        const curX = (WorkflowApp.lastMouseClient.x - rect.left) / zoom;
        const curY = (WorkflowApp.lastMouseClient.y - rect.top) / zoom;

        const sX = WorkflowApp.linkDragState.startX;
        const sY = WorkflowApp.linkDragState.startY;

        const dx = Math.max(40, Math.abs(curX - sX) * 0.4);
        const d = `M ${sX} ${sY} C ${sX + dx} ${sY}, ${curX - dx} ${curY}, ${curX} ${curY}`;
        WorkflowApp.linkDragState.tempPath.setAttribute('d', d);
    },

    finishLinkDrag: (e) => {
        document.body.classList.remove('is-linking');

        const state = WorkflowApp.linkDragState;
        if (!state || !state.active) return;
        
        const fromRowId = state.fromRowId;
        if (state.tempPath) state.tempPath.remove();
        WorkflowApp.linkDragState = { active: false, fromRowId: null, fromPortSide: null, startX: 0, startY: 0, tempPath: null };

        const clientX = e ? e.clientX : WorkflowApp.lastMouseClient.x;
        const clientY = e ? e.clientY : WorkflowApp.lastMouseClient.y;

        const elements = document.elementsFromPoint(clientX, clientY) || [];
        
        let targetNode = null;
        let targetPort = null;

        for (const el of elements) {
            if (el.classList && el.classList.contains('wf-port')) {
                targetPort = el;
            }
            const node = el.closest && el.closest('.wf-node');
            if (node) {
                targetNode = node;
                break;
            }
        }

        if (!targetNode) return;
        const targetRowId = targetNode.dataset.rowId;

        if (!targetRowId || targetRowId === fromRowId) return;

        if (targetPort && targetPort.classList.contains('is-out')) {
            UI.showToast(I18n.t('workflow.toast_port_is_out'), "warning");
            return;
        }

        WorkflowApp.connectNodes(fromRowId, targetRowId);
    },

    checkCycle: (fromId, toId) => {
        if (fromId === toId) return true;
        const db = WorkflowApp.currentDbState;
        const relCol = WorkflowApp.selfRelCol;
        if (!db || !relCol) return false;

        const visited = new Set();
        const queue = [toId];

        while (queue.length > 0) {
            const curr = queue.shift();
            if (curr === fromId) return true;
            if (visited.has(curr)) continue;
            visited.add(curr);

            const row = (db.rows || []).find(r => r.id === curr);
            if (row && row.cells) {
                let targets = row.cells[relCol.id];
                if (targets) {
                    if (!Array.isArray(targets)) targets = [targets];
                    targets.forEach(tId => {
                        if (!visited.has(tId)) queue.push(tId);
                    });
                }
            }
        }
        return false;
    },

    connectNodes: async (fromId, toId) => {
        if (WorkflowApp.layout.locked) {
            UI.showToast(I18n.t('workflow.toast_locked_no_connect'), "warning");
            return;
        }

        const db = WorkflowApp.currentDbState;
        const relCol = WorkflowApp.selfRelCol;
        if (!db || !relCol) {
            alert(I18n.t('workflow.alert_no_rel_col'));
            return;
        }

        const isPredecessor = (typeof WorkflowApp.getEffectiveDirection === 'function') 
            ? WorkflowApp.getEffectiveDirection() === 'predecessor' 
            : (WorkflowApp.layout.relationDirection === 'predecessor');

        const sourceRecordId = isPredecessor ? toId : fromId;
        const targetRecordId = isPredecessor ? fromId : toId;

        if (WorkflowApp.checkCycle(sourceRecordId, targetRecordId)) {
            alert(I18n.t('workflow.alert_circular_blocked'));
            return;
        }

        const row = db.rows.find(r => r.id === sourceRecordId);
        if (!row) return;

        let currentTargets = row.cells[relCol.id];
        if (!Array.isArray(currentTargets)) currentTargets = currentTargets ? [currentTargets] : [];

        if (currentTargets.includes(targetRecordId)) {
            UI.showToast(I18n.t('workflow.toast_already_connected'));
            return;
        }

        // Registra lo snapshot di cronologia prima della modifica
        WorkflowApp.saveHistorySnapshot();

        if (relCol.singleRecord) {
            currentTargets = [targetRecordId];
        } else {
            currentTargets.push(targetRecordId);
        }

        row.cells[relCol.id] = currentTargets;
        row.updatedAt = Date.now();

        await WorkflowApp.persistDatabaseToDisk();

        WorkflowApp.renderConnections();
        WorkflowApp.saveWorkflowAuto();
        UI.showToast(I18n.t('workflow.toast_connected_saved'), "success");
    },

    disconnectNodes: async (fromId, toId) => {
        if (WorkflowApp.layout.locked) {
            UI.showToast(I18n.t('workflow.toast_locked_no_connect'), "warning");
            return;
        }

        const db = WorkflowApp.currentDbState;
        const relCol = WorkflowApp.selfRelCol;
        if (!db || !relCol) return;

        const isPredecessor = (typeof WorkflowApp.getEffectiveDirection === 'function') 
            ? WorkflowApp.getEffectiveDirection() === 'predecessor' 
            : (WorkflowApp.layout.relationDirection === 'predecessor');

        const sourceRecordId = isPredecessor ? toId : fromId;
        const targetRecordId = isPredecessor ? fromId : toId;

        const row = db.rows.find(r => r.id === sourceRecordId);
        if (!row) return;

        let currentTargets = row.cells[relCol.id];
        if (!Array.isArray(currentTargets)) return;

        // Registra lo snapshot di cronologia prima della modifica
        WorkflowApp.saveHistorySnapshot();

        row.cells[relCol.id] = currentTargets.filter(id => id !== targetRecordId);
        row.updatedAt = Date.now();

        await WorkflowApp.persistDatabaseToDisk();

        WorkflowApp.renderConnections();
        WorkflowApp.saveWorkflowAuto();
        UI.showToast(I18n.t('workflow.toast_disconnected'), "info");
    },

    persistDatabaseToDisk: async () => {
        // 1. MODALITÀ BROWSER (IndexedDB)
        if (AppState.storageMode === 'idb' && AppState.workspaceId) {
            try {
                const db = await Store.initDB();
                const sanitizedState = JSON.parse(JSON.stringify(WorkflowApp.currentDbState));
                delete sanitizedState._renderCache;
                const serialized = JSON.stringify(sanitizedState);
                WorkflowApp._lastDbContentHash = serialized;

                const workspaceSalt = AppState.documentPassword ? Store._getWorkspaceSalt() : null;
                let dbRecord = null;

                if (AppState.documentPassword) {
                    const encPayload = await CryptoUtils.encrypt(serialized, AppState.documentPassword, workspaceSalt);
                    dbRecord = {
                        workspaceId: AppState.workspaceId,
                        id: WorkflowApp.currentDbId,
                        isEncrypted: true,
                        payload: encPayload
                    };
                } else {
                    dbRecord = { ...sanitizedState, workspaceId: AppState.workspaceId, id: WorkflowApp.currentDbId, isEncrypted: false };
                }

                await new Promise((resolve, reject) => {
                    const tx = db.transaction('idb_databases', 'readwrite');
                    tx.objectStore('idb_databases').put(dbRecord);
                    tx.oncomplete = () => resolve();
                    tx.onerror = () => reject(tx.error);
                });

                // Sincronizza anche la finestra principale opener se attiva
                if (window.opener && !window.opener.closed && window.opener.AppState && window.opener.AppState.databases) {
                    window.opener.AppState.databases[WorkflowApp.currentDbId] = JSON.parse(JSON.stringify(sanitizedState));
                    if (window.opener.Store) window.opener.Store.isDirty = false;
                    if (window.opener.AdvancedTable && typeof window.opener.AdvancedTable.updateDependentViews === 'function') {
                        window.opener.AdvancedTable.updateDependentViews(WorkflowApp.currentDbId);
                    }
                }

                if (WorkflowApp.syncChannel) {
                    WorkflowApp.syncChannel.postMessage({ 
                        workspaceId: AppState.workspaceId,
                        type: 'db_saved', 
                        tableId: WorkflowApp.currentDbId 
                    });
                }
                return;
            } catch (e) {
                console.error("Errore salvataggio relazione in IndexedDB:", e);
                UI.showToast("Impossibile salvare la relazione nel browser.", "error");
                return;
            }
        }

        // 2. MODALITÀ CARTELLA SU DISCO (File System Access API)
        if (!AppState.workspaceHandle) return;
        try {
            const dbDir = await AppState.workspaceHandle.getDirectoryHandle('databases', { create: false });
            const fileHandle = await dbDir.getFileHandle(`${WorkflowApp.currentDbId}.json`, { create: false });
            const writable = await fileHandle.createWritable();
            const serialized = JSON.stringify(WorkflowApp.currentDbState, null, 2);
            await writable.write(serialized);
            await writable.close();
            WorkflowApp._lastDbContentHash = serialized;

            // Sincronizza anche la finestra principale opener se attiva
            if (window.opener && !window.opener.closed && window.opener.AppState && window.opener.AppState.databases) {
                window.opener.AppState.databases[WorkflowApp.currentDbId] = JSON.parse(serialized);
                if (window.opener.Store) window.opener.Store.isDirty = false;
                if (window.opener.AdvancedTable && typeof window.opener.AdvancedTable.updateDependentViews === 'function') {
                    window.opener.AdvancedTable.updateDependentViews(WorkflowApp.currentDbId);
                }
            }

            if (WorkflowApp.syncChannel) {
                WorkflowApp.syncChannel.postMessage({ 
                    workspaceId: AppState.workspaceId,
                    type: 'db_saved', 
                    tableId: WorkflowApp.currentDbId 
                });
            }
        } catch (e) {
            console.error("Errore salvataggio relazione:", e);
            UI.showToast("Impossibile scrivere sul disco locale.", "error");
        }
    },

    _simplifyOrthogonalPoints: (points) => {
        if (!points || points.length <= 1) return points ? points.map(p => ({ x: p.x, y: p.y })) : [];

        const dedupPts = [{ x: points[0].x, y: points[0].y }];
        for (let i = 1; i < points.length; i++) {
            const prev = dedupPts[dedupPts.length - 1];
            const curr = points[i];
            if (Math.abs(curr.x - prev.x) > 0.5 || Math.abs(curr.y - prev.y) > 0.5) {
                dedupPts.push({ x: curr.x, y: curr.y });
            }
        }

        if (dedupPts.length < 3) return dedupPts;

        const cleanPts = [dedupPts[0]];
        for (let i = 1; i < dedupPts.length - 1; i++) {
            const pPrev = cleanPts[cleanPts.length - 1];
            const pCurr = dedupPts[i];
            const pNext = dedupPts[i + 1];

            const dx1 = pCurr.x - pPrev.x;
            const dy1 = pCurr.y - pPrev.y;
            const dx2 = pNext.x - pCurr.x;
            const dy2 = pNext.y - pCurr.y;

            const cross = Math.abs(dx1 * dy2 - dy1 * dx2);
            const dot = dx1 * dx2 + dy1 * dy2;
            if (cross < 0.5 && dot >= 0) {
                continue;
            }
            cleanPts.push(pCurr);
        }
        cleanPts.push(dedupPts[dedupPts.length - 1]);
        return cleanPts;
    },

    // RACCORDO GEOMETRICO ARROTONDATO (R >= 12px) PER CURVE ORTOGONALI
    _pointsToRoundedPath: (points, radius = 12) => {
        if (!points || points.length === 0) return '';
        const cleanPts = WorkflowApp._simplifyOrthogonalPoints(points);
        if (cleanPts.length === 1) return `M ${cleanPts[0].x} ${cleanPts[0].y}`;
        if (cleanPts.length === 2) return `M ${cleanPts[0].x} ${cleanPts[0].y} L ${cleanPts[1].x} ${cleanPts[1].y}`;

        let d = `M ${cleanPts[0].x} ${cleanPts[0].y}`;

        for (let i = 1; i < cleanPts.length - 1; i++) {
            const pPrev = cleanPts[i - 1];
            const pCurr = cleanPts[i];
            const pNext = cleanPts[i + 1];

            const dx1 = pCurr.x - pPrev.x;
            const dy1 = pCurr.y - pPrev.y;
            const len1 = Math.hypot(dx1, dy1);

            const dx2 = pNext.x - pCurr.x;
            const dy2 = pNext.y - pCurr.y;
            const len2 = Math.hypot(dx2, dy2);

            const r = Math.min(radius, len1 / 2, len2 / 2);

            if (r < 1) {
                d += ` L ${pCurr.x} ${pCurr.y}`;
                continue;
            }

            const startX = pCurr.x - (dx1 / len1) * r;
            const startY = pCurr.y - (dy1 / len1) * r;

            const endX = pCurr.x + (dx2 / len2) * r;
            const endY = pCurr.y + (dy2 / len2) * r;

            d += ` L ${startX} ${startY} Q ${pCurr.x} ${pCurr.y}, ${endX} ${endY}`;
        }

        const last = cleanPts[cleanPts.length - 1];
        d += ` L ${last.x} ${last.y}`;
        return d;
    },

    _buildDirectOrthogonalInner: (q1, n1, q2, n2, sharedTrunkFeeder = null) => {
        const feederX = (sharedTrunkFeeder && sharedTrunkFeeder.axis === 'x') ? sharedTrunkFeeder.coord : null;
        const feederY = (sharedTrunkFeeder && sharedTrunkFeeder.axis === 'y') ? sharedTrunkFeeder.coord : null;
        const pts = [q1];

        if (n1.y === 0 && n2.y === 0) {
            const midX = feederX !== null
                ? feederX
                : (n1.x === n2.x ? (n1.x > 0 ? Math.max(q1.x, q2.x) : Math.min(q1.x, q2.x)) : (q1.x + q2.x) / 2);
            pts.push({ x: midX, y: q1.y }, { x: midX, y: q2.y });
        } else if (n1.x === 0 && n2.x === 0) {
            const midY = feederY !== null
                ? feederY
                : (n1.y === n2.y ? (n1.y > 0 ? Math.max(q1.y, q2.y) : Math.min(q1.y, q2.y)) : (q1.y + q2.y) / 2);
            pts.push({ x: q1.x, y: midY }, { x: q2.x, y: midY });
        } else if (n1.x !== 0) {
            const cornerX = feederX !== null ? feederX : q2.x;
            pts.push({ x: cornerX, y: q1.y });
            if (Math.abs(cornerX - q2.x) > 0.5) {
                pts.push({ x: cornerX, y: q2.y });
            }
        } else {
            const cornerY = feederY !== null ? feederY : q2.y;
            pts.push({ x: q1.x, y: cornerY });
            if (Math.abs(cornerY - q2.y) > 0.5) {
                pts.push({ x: q2.x, y: cornerY });
            }
        }

        pts.push(q2);
        return pts;
    },

    _findOrthogonalPathAStar: (start, n1, goal, n2, obstacles) => {
        const routePad = 18;
        const xsRaw = [start.x, goal.x];
        const ysRaw = [start.y, goal.y];

        let minObsX = Math.min(start.x, goal.x);
        let maxObsX = Math.max(start.x, goal.x);
        let minObsY = Math.min(start.y, goal.y);
        let maxObsY = Math.max(start.y, goal.y);

        for (let i = 0; i < obstacles.length; i++) {
            const obs = obstacles[i];
            xsRaw.push(obs.x - routePad, obs.x + obs.w + routePad);
            ysRaw.push(obs.y - routePad, obs.y + obs.h + routePad);

            if (obs.x < minObsX) minObsX = obs.x;
            if (obs.x + obs.w > maxObsX) maxObsX = obs.x + obs.w;
            if (obs.y < minObsY) minObsY = obs.y;
            if (obs.y + obs.h > maxObsY) maxObsY = obs.y + obs.h;
        }

        // Corridoi perimetrali esterni garantiti
        xsRaw.push(minObsX - 32, maxObsX + 32);
        ysRaw.push(minObsY - 32, maxObsY + 32);

        // Punti mediani nei varchi stretti tra ostacoli ravvicinati
        for (let i = 0; i < obstacles.length; i++) {
            const a = obstacles[i];
            for (let j = i + 1; j < obstacles.length; j++) {
                const b = obstacles[j];
                const aR = a.x + a.w;
                const bR = b.x + b.w;
                if (aR < b.x && (b.x - aR) <= routePad * 2 + 6) xsRaw.push((aR + b.x) * 0.5);
                else if (bR < a.x && (a.x - bR) <= routePad * 2 + 6) xsRaw.push((bR + a.x) * 0.5);

                const aB = a.y + a.h;
                const bB = b.y + b.h;
                if (aB < b.y && (b.y - aB) <= routePad * 2 + 6) ysRaw.push((aB + b.y) * 0.5);
                else if (bB < a.y && (a.y - bB) <= routePad * 2 + 6) ysRaw.push((bB + a.y) * 0.5);
            }
        }

        const buildSortedAxis = (vals, mustKeepA, mustKeepB) => {
            vals.sort((a, b) => a - b);
            const res = [];
            for (let i = 0; i < vals.length; i++) {
                const v = vals[i];
                if (res.length === 0 || (v - res[res.length - 1]) > 1.5) {
                    res.push(v);
                } else if (Math.abs(v - mustKeepA) < 0.5 || Math.abs(v - mustKeepB) < 0.5) {
                    res[res.length - 1] = v;
                }
            }
            if (!res.some(v => Math.abs(v - mustKeepA) < 0.5)) {
                res.push(mustKeepA);
                res.sort((a, b) => a - b);
            }
            if (!res.some(v => Math.abs(v - mustKeepB) < 0.5)) {
                res.push(mustKeepB);
                res.sort((a, b) => a - b);
            }
            return res;
        };

        const xs = buildSortedAxis(xsRaw, start.x, goal.x);
        const ys = buildSortedAxis(ysRaw, start.y, goal.y);

        const ixStart = xs.findIndex(v => Math.abs(v - start.x) < 0.5);
        const iyStart = ys.findIndex(v => Math.abs(v - start.y) < 0.5);
        const ixGoal = xs.findIndex(v => Math.abs(v - goal.x) < 0.5);
        const iyGoal = ys.findIndex(v => Math.abs(v - goal.y) < 0.5);

        if (ixStart < 0 || iyStart < 0 || ixGoal < 0 || iyGoal < 0) return null;

        const hitBoxes = WorkflowApp._getHitBoxesForRoute(obstacles, start, goal);

        const isSegmentBlocked = (x1, y1, x2, y2) => {
            if (Math.abs(y1 - y2) < 0.5) {
                const minX = Math.min(x1, x2);
                const maxX = Math.max(x1, x2);
                for (let i = 0; i < hitBoxes.length; i++) {
                    const b = hitBoxes[i];
                    if (y1 > b.y && y1 < b.y + b.h && maxX > b.x && minX < b.x + b.w) return true;
                }
            } else {
                const minY = Math.min(y1, y2);
                const maxY = Math.max(y1, y2);
                for (let i = 0; i < hitBoxes.length; i++) {
                    const b = hitBoxes[i];
                    if (x1 > b.x && x1 < b.x + b.w && maxY > b.y && minY < b.y + b.h) return true;
                }
            }
            return false;
        };

        // 0: E (+1, 0), 1: S (0, +1), 2: W (-1, 0), 3: N (0, -1)
        const DX = [1, 0, -1, 0];
        const DY = [0, 1, 0, -1];
        const dirFromVec = (n) => (Math.abs(n.x) >= Math.abs(n.y) ? (n.x >= 0 ? 0 : 2) : (n.y >= 0 ? 1 : 3));

        const startDir = dirFromVec(n1);
        const n2Dir = dirFromVec(n2);
        const finalStubDir = (n2Dir + 2) & 3;
        const BEND_PENALTY = 60;

        const W = xs.length;
        const H = ys.length;
        const totalStates = W * H * 4;
        const gScore = new Float64Array(totalStates);
        gScore.fill(Infinity);
        const closed = new Uint8Array(totalStates);
        const parentState = new Int32Array(totalStates);
        parentState.fill(-1);

        const heapStates = [];
        const heapF = [];
        const heapPush = (st, f) => {
            heapStates.push(st);
            heapF.push(f);
            let idx = heapStates.length - 1;
            while (idx > 0) {
                const p = (idx - 1) >> 1;
                if (heapF[p] <= heapF[idx]) break;
                const ts = heapStates[p]; heapStates[p] = heapStates[idx]; heapStates[idx] = ts;
                const tf = heapF[p]; heapF[p] = heapF[idx]; heapF[idx] = tf;
                idx = p;
            }
        };
        const heapPop = () => {
            const top = heapStates[0];
            const lastS = heapStates.pop();
            const lastF = heapF.pop();
            if (heapStates.length > 0) {
                heapStates[0] = lastS;
                heapF[0] = lastF;
                let idx = 0;
                const len = heapStates.length;
                while (true) {
                    const l = idx * 2 + 1;
                    const r = l + 1;
                    let smallest = idx;
                    if (l < len && heapF[l] < heapF[smallest]) smallest = l;
                    if (r < len && heapF[r] < heapF[smallest]) smallest = r;
                    if (smallest === idx) break;
                    const ts = heapStates[idx]; heapStates[idx] = heapStates[smallest]; heapStates[smallest] = ts;
                    const tf = heapF[idx]; heapF[idx] = heapF[smallest]; heapF[smallest] = tf;
                    idx = smallest;
                }
            }
            return top;
        };

        const encode = (ix, iy, dir) => ((iy * W + ix) << 2) | dir;
        const startState = encode(ixStart, iyStart, startDir);
        gScore[startState] = 0;
        heapPush(startState, Math.abs(goal.x - start.x) + Math.abs(goal.y - start.y));

        let reachedState = -1;
        let iterations = 0;
        const maxIterations = Math.max(4000, totalStates * 2);

        while (heapStates.length > 0 && iterations < maxIterations) {
            iterations++;
            const cur = heapPop();
            if (closed[cur]) continue;
            closed[cur] = 1;

            const dir = cur & 3;
            const cellIdx = cur >> 2;
            const ix = cellIdx % W;
            const iy = (cellIdx - ix) / W;

            if (cur !== startState && ix === ixGoal && iy === iyGoal) {
                reachedState = cur;
                break;
            }

            const curX = xs[ix];
            const curY = ys[iy];
            const curG = gScore[cur];
            const oppDir = (dir + 2) & 3;

            for (let ndir = 0; ndir < 4; ndir++) {
                // Non invertire sullo stub di partenza né tornare indietro di 180° su se stessi
                if (ndir === oppDir) continue;

                const nx = ix + DX[ndir];
                const ny = iy + DY[ndir];
                if (nx < 0 || nx >= W || ny < 0 || ny >= H) continue;

                // Non entrare nel punto di arrivo q2 provenendo da dentro il nodo target
                if (nx === ixGoal && ny === iyGoal && ndir === n2Dir) continue;

                const nextX = xs[nx];
                const nextY = ys[ny];
                if (isSegmentBlocked(curX, curY, nextX, nextY)) continue;

                const stepDist = Math.abs(nextX - curX) + Math.abs(nextY - curY);
                const bendCost = (ndir !== dir) ? BEND_PENALTY : 0;
                const endBendCost = (nx === ixGoal && ny === iyGoal && ndir !== finalStubDir) ? BEND_PENALTY : 0;

                const nextState = encode(nx, ny, ndir);
                if (closed[nextState]) continue;

                const tentativeG = curG + stepDist + bendCost + endBendCost;
                if (tentativeG < gScore[nextState]) {
                    gScore[nextState] = tentativeG;
                    parentState[nextState] = cur;
                    const h = Math.abs(goal.x - nextX) + Math.abs(goal.y - nextY);
                    heapPush(nextState, tentativeG + h);
                }
            }
        }

        if (reachedState === -1) return null;

        const pts = [];
        let trace = reachedState;
        while (trace !== -1) {
            const cellIdx = trace >> 2;
            const ix = cellIdx % W;
            const iy = (cellIdx - ix) / W;
            pts.push({ x: xs[ix], y: ys[iy] });
            trace = parentState[trace];
        }
        pts.reverse();
        return pts;
    },

    // COSTRUZIONE WAYPOINTS ORTOGONALI CON SELF-AVOIDANCE, AVOIDANCE A* E TRUNKING CONDIVISO
    _buildOrthogonalWaypoints: (p1, n1, p2, n2, obstacles = [], sharedTrunkFeeder = null, sourceId = null, targetId = null) => {
        const otherObstacles = (obstacles || []).filter(o => o.id !== sourceId && o.id !== targetId);

        // 1. ASSE VERTICALE / ORIZZONTALE DIRETTO: se le porte si affacciano direttamente sull'asse
        if (n1.x === 0 && n2.x === 0 && Math.abs(p1.x - p2.x) < 4) {
            const isDirectVertical = (n1.y === 1 && n2.y === -1 && p2.y > p1.y) ||
                                     (n1.y === -1 && n2.y === 1 && p1.y > p2.y);
            if (isDirectVertical) {
                const blocked = otherObstacles.some(o => WorkflowApp._segmentIntersectsBox(p1, p2, o));
                if (!blocked) return [p1, p2];
            }
        }

        if (n1.y === 0 && n2.y === 0 && Math.abs(p1.y - p2.y) < 4) {
            const isDirectHorizontal = (n1.x === 1 && n2.x === -1 && p2.x > p1.x) ||
                                       (n1.x === -1 && n2.x === 1 && p1.x > p2.x);
            if (isDirectHorizontal) {
                const blocked = otherObstacles.some(o => WorkflowApp._segmentIntersectsBox(p1, p2, o));
                if (!blocked) return [p1, p2];
            }
        }

        const stub1 = WorkflowApp._getAdaptiveStub(p1, n1, obstacles, sourceId);
        const stub2 = WorkflowApp._getAdaptiveStub(p2, n2, obstacles, targetId);
        const q1 = { x: p1.x + n1.x * stub1, y: p1.y + n1.y * stub1 };
        const q2 = { x: p2.x + n2.x * stub2, y: p2.y + n2.y * stub2 };

        // 2. FAST-PATH DIRETTO (1-2 gomiti) se non viola le direzioni stub e non tocca ostacoli (inclusi u e v)
        const directInner = WorkflowApp._buildDirectOrthogonalInner(q1, n1, q2, n2, sharedTrunkFeeder);
        const hitBoxes = WorkflowApp._getHitBoxesForRoute(obstacles || [], q1, q2);

        const isDirectValid = WorkflowApp._isValidStubTransition(
            q1, n1, directInner[1], directInner[directInner.length - 2], q2, n2
        );

        if (isDirectValid) {
            let directBlocked = false;
            for (let i = 0; i < directInner.length - 1; i++) {
                for (let j = 0; j < hitBoxes.length; j++) {
                    if (WorkflowApp._segmentIntersectsBox(directInner[i], directInner[i + 1], hitBoxes[j])) {
                        directBlocked = true;
                        break;
                    }
                }
                if (directBlocked) break;
            }
            if (!directBlocked) {
                return [p1, ...directInner, p2];
            }
        }

        // 3. ROUTER A* SU GRIGLIA ORTOGONALE SPARSA (Evitamento integrale di u, v e altri ostacoli)
        if (obstacles && obstacles.length > 0) {
            let goalPt = q2;
            let usedTrunk = false;

            if (sharedTrunkFeeder) {
                const trunkPt = sharedTrunkFeeder.axis === 'x'
                    ? { x: sharedTrunkFeeder.coord, y: q2.y }
                    : { x: q2.x, y: sharedTrunkFeeder.coord };
                const trunkBlocked = otherObstacles.some(o => {
                    const b = { x: o.x - 4, y: o.y - 4, w: o.w + 8, h: o.h + 8 };
                    return WorkflowApp._segmentIntersectsBox(trunkPt, q2, b);
                });
                if (!trunkBlocked) {
                    goalPt = trunkPt;
                    usedTrunk = true;
                }
            }

            const filterWindow = (margin) => {
                const wMinX = Math.min(q1.x, goalPt.x) - margin;
                const wMaxX = Math.max(q1.x, goalPt.x) + margin;
                const wMinY = Math.min(q1.y, goalPt.y) - margin;
                const wMaxY = Math.max(q1.y, goalPt.y) + margin;
                return obstacles.filter(o =>
                    o.id === sourceId || o.id === targetId ||
                    !(o.x > wMaxX || o.x + o.w < wMinX || o.y > wMaxY || o.y + o.h < wMinY)
                );
            };

            const localObs = filterWindow(180);
            let astarPts = WorkflowApp._findOrthogonalPathAStar(q1, n1, goalPt, n2, localObs);

            if (!astarPts && localObs.length < obstacles.length) {
                const wideObs = obstacles.length > 60 ? filterWindow(650) : obstacles;
                astarPts = WorkflowApp._findOrthogonalPathAStar(q1, n1, goalPt, n2, wideObs);
            }

            if (astarPts && astarPts.length > 0) {
                return usedTrunk
                    ? [p1, ...astarPts, q2, p2]
                    : [p1, ...astarPts, p2];
            }
        }

        return [p1, ...directInner, p2];
    },

    // =========================================================================
    // SEPARAZIONE SPACE-AWARE DI SEGMENTI PARALLELI IN DIREZIONI OPPOSTE
    // =========================================================================
    _separateOverlappingSegments: (edgeRecords, styleMode, rawRectMap, rawNodeRects) => {
        if (!edgeRecords || edgeRecords.length < 2) return;

        edgeRecords.forEach(e => {
            e.waypoints = WorkflowApp._simplifyOrthogonalPoints(e.waypoints);
        });

        const getEdgeCheckBoxes = (edge) => {
            if (styleMode === 'avoidance') {
                return rawNodeRects.map(r => ({
                    id: r.id,
                    x: r.x - 4,
                    y: r.y - 4,
                    w: r.w + 8,
                    h: r.h + 8
                }));
            }
            const boxes = [];
            const rU = rawRectMap.get(edge.fromId);
            const rV = rawRectMap.get(edge.toId);
            if (rU) boxes.push({ id: rU.id, x: rU.x - 4, y: rU.y - 4, w: rU.w + 8, h: rU.h + 8 });
            if (rV) boxes.push({ id: rV.id, x: rV.x - 4, y: rV.y - 4, w: rV.w + 8, h: rV.h + 8 });
            return boxes;
        };

        // Due segmenti sono in conflitto solo se si sovrappongono viaggiando in direzioni opposte
        const isConflictPair = (a, b) => {
            if (a.edgeIdx === b.edgeIdx) return false;
            if (a.dir === b.dir) return false;
            return Math.min(a.max, b.max) - Math.max(a.min, b.min) > 2;
        };

        // Promuove un segmento fisso (ancorato alla porta in percorsi a 2/3 punti) inserendo uno stub mobile
        const promoteFixedSegment = (edge, segIdx, isHorizontal) => {
            const pts = edge.waypoints;
            if (!pts || pts.length < 2) return false;

            if (pts.length === 2) {
                const p1 = pts[0];
                const p2 = pts[1];
                const segLen = isHorizontal ? Math.abs(p2.x - p1.x) : Math.abs(p2.y - p1.y);
                if (segLen < 44) return false;

                const stub = Math.min(20, segLen * 0.25);
                const q1 = { x: p1.x + edge.n1.x * stub, y: p1.y + edge.n1.y * stub };
                const q2 = { x: p2.x + edge.n2.x * stub, y: p2.y + edge.n2.y * stub };
                edge.waypoints = [
                    { x: p1.x, y: p1.y },
                    q1,
                    { x: q1.x, y: q1.y },
                    { x: q2.x, y: q2.y },
                    q2,
                    { x: p2.x, y: p2.y }
                ];
                return true;
            }

            if (segIdx === 0) {
                const p1 = pts[0];
                const nextP = pts[1];
                const segLen = isHorizontal ? Math.abs(nextP.x - p1.x) : Math.abs(nextP.y - p1.y);
                if (segLen < 38) return false;

                const n1Dir = isHorizontal ? edge.n1.x : edge.n1.y;
                const segDir = isHorizontal ? Math.sign(nextP.x - p1.x) : Math.sign(nextP.y - p1.y);
                if (n1Dir === 0 || n1Dir !== segDir) return false;

                const stub = Math.min(20, segLen * 0.35);
                const q1 = { x: p1.x + edge.n1.x * stub, y: p1.y + edge.n1.y * stub };
                pts.splice(1, 0, q1, { x: q1.x, y: q1.y });
                return true;
            }

            if (segIdx === pts.length - 2) {
                const prevP = pts[pts.length - 2];
                const p2 = pts[pts.length - 1];
                const segLen = isHorizontal ? Math.abs(p2.x - prevP.x) : Math.abs(p2.y - prevP.y);
                if (segLen < 38) return false;

                const n2Dir = isHorizontal ? edge.n2.x : edge.n2.y;
                const segDir = isHorizontal ? Math.sign(prevP.x - p2.x) : Math.sign(prevP.y - p2.y);
                if (n2Dir === 0 || n2Dir !== segDir) return false;

                const stub = Math.min(20, segLen * 0.35);
                const q2 = { x: p2.x + edge.n2.x * stub, y: p2.y + edge.n2.y * stub };
                pts.splice(pts.length - 1, 0, { x: q2.x, y: q2.y }, q2);
                return true;
            }

            return false;
        };

        // Promuove solo uno dei due segmenti fissi se confliggono in direzione opposta sullo stesso asse
        const promoteAxisConflicts = (isHorizontal) => {
            const fixedSegs = [];
            edgeRecords.forEach((edge, edgeIdx) => {
                const pts = edge.waypoints;
                if (!pts || pts.length < 2) return;
                for (let i = 0; i < pts.length - 1; i++) {
                    if (i > 0 && i < pts.length - 2) continue;
                    const a = pts[i];
                    const b = pts[i + 1];
                    const matchAxis = isHorizontal
                        ? (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.x - a.x) > 2)
                        : (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.y - a.y) > 2);
                    if (matchAxis) {
                        fixedSegs.push({
                            edgeIdx,
                            edge,
                            segIdx: i,
                            coord: isHorizontal ? a.y : a.x,
                            min: isHorizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
                            max: isHorizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
                            dir: isHorizontal ? (b.x > a.x ? 1 : -1) : (b.y > a.y ? 1 : -1)
                        });
                    }
                }
            });

            const promotedEdges = new Set();
            for (let i = 0; i < fixedSegs.length; i++) {
                const a = fixedSegs[i];
                if (promotedEdges.has(a.edgeIdx)) continue;
                for (let j = i + 1; j < fixedSegs.length; j++) {
                    const b = fixedSegs[j];
                    if (promotedEdges.has(b.edgeIdx)) continue;
                    if (Math.abs(a.coord - b.coord) >= 8) continue;
                    if (!isConflictPair(a, b)) continue;

                    if (promoteFixedSegment(b.edge, b.segIdx, isHorizontal)) {
                        promotedEdges.add(b.edgeIdx);
                    } else if (promoteFixedSegment(a.edge, a.segIdx, isHorizontal)) {
                        promotedEdges.add(a.edgeIdx);
                        break;
                    }
                }
            }
        };

        const runAxis = (isHorizontal) => {
            promoteAxisConflicts(isHorizontal);

            const mobileSegs = [];
            const fixedSegs = [];

            edgeRecords.forEach((edge, edgeIdx) => {
                const pts = edge.waypoints;
                if (!pts || pts.length < 2) return;

                for (let i = 0; i < pts.length - 1; i++) {
                    const a = pts[i];
                    const b = pts[i + 1];
                    const isMatch = isHorizontal
                        ? (Math.abs(a.y - b.y) < 0.5 && Math.abs(b.x - a.x) > 2)
                        : (Math.abs(a.x - b.x) < 0.5 && Math.abs(b.y - a.y) > 2);
                    if (!isMatch) continue;

                    const isMobile = (pts.length >= 4 && i >= 1 && i <= pts.length - 3);
                    const segObj = {
                        edgeIdx,
                        edge,
                        segIdx: i,
                        coord: isHorizontal ? a.y : a.x,
                        min: isHorizontal ? Math.min(a.x, b.x) : Math.min(a.y, b.y),
                        max: isHorizontal ? Math.max(a.x, b.x) : Math.max(a.y, b.y),
                        dir: isHorizontal ? (b.x > a.x ? 1 : -1) : (b.y > a.y ? 1 : -1),
                        isMobile
                    };

                    if (isMobile) mobileSegs.push(segObj);
                    else fixedSegs.push(segObj);
                }
            });

            if (mobileSegs.length === 0) return;

            const computeFreeRange = (s) => {
                const pts = s.edge.waypoints;
                const i = s.segIdx;
                const baseCoord = s.coord;
                const checkBoxes = getEdgeCheckBoxes(s.edge);

                let freeMin = baseCoord - 320;
                let freeMax = baseCoord + 320;

                // 1. Vincoli da ostacoli sul canvas
                for (let bIdx = 0; bIdx < checkBoxes.length; bIdx++) {
                    const box = checkBoxes[bIdx];
                    const bCrossMin = isHorizontal ? box.x : box.y;
                    const bCrossMax = isHorizontal ? (box.x + box.w) : (box.y + box.h);
                    if (bCrossMax <= s.min - 8 || bCrossMin >= s.max + 8) continue;

                    const bAxisMin = isHorizontal ? box.y : box.x;
                    const bAxisMax = isHorizontal ? (box.y + box.h) : (box.x + box.w);

                    if (bAxisMax <= baseCoord + 0.5) {
                        freeMin = Math.max(freeMin, bAxisMax);
                    } else if (bAxisMin >= baseCoord - 0.5) {
                        freeMax = Math.min(freeMax, bAxisMin);
                    }
                }

                // 2. Vincoli di lunghezza minima degli stub sulle porte di ingresso/uscita
                if (i === 1) {
                    const n1Axis = isHorizontal ? s.edge.n1.y : s.edge.n1.x;
                    const p1Axis = isHorizontal ? pts[0].y : pts[0].x;
                    if (n1Axis > 0) freeMin = Math.max(freeMin, p1Axis + 12);
                    else if (n1Axis < 0) freeMax = Math.min(freeMax, p1Axis - 12);
                }
                if (i + 1 === pts.length - 2) {
                    const n2Axis = isHorizontal ? s.edge.n2.y : s.edge.n2.x;
                    const p2Axis = isHorizontal ? pts[pts.length - 1].y : pts[pts.length - 1].x;
                    if (n2Axis > 0) freeMin = Math.max(freeMin, p2Axis + 12);
                    else if (n2Axis < 0) freeMax = Math.min(freeMax, p2Axis - 12);
                }

                // 3. Vincoli dei vertici adiacenti (preserva i raccordi R12 senza invertire il senso del raccordo)
                const prevCoord = isHorizontal ? pts[i - 1].y : pts[i - 1].x;
                const nextCoord = isHorizontal ? pts[i + 2].y : pts[i + 2].x;
                if (prevCoord < baseCoord - 1) freeMin = Math.max(freeMin, prevCoord + 10);
                else if (prevCoord > baseCoord + 1) freeMax = Math.min(freeMax, prevCoord - 10);

                if (nextCoord < baseCoord - 1) freeMin = Math.max(freeMin, nextCoord + 10);
                else if (nextCoord > baseCoord + 1) freeMax = Math.min(freeMax, nextCoord - 10);

                // 4. Se un segmento fisso di un altro arco in direzione opposta divide lo spazio libero, sceglie il lato più ampio
                for (let fIdx = 0; fIdx < fixedSegs.length; fIdx++) {
                    const f = fixedSegs[fIdx];
                    if (!isConflictPair(s, f)) continue;
                    if (f.coord > freeMin && f.coord < freeMax) {
                        const gap = 14;
                        const lowSpan = (f.coord - gap) - freeMin;
                        const highSpan = freeMax - (f.coord + gap);
                        if (highSpan >= lowSpan && highSpan >= 6) {
                            freeMin = f.coord + gap;
                        } else if (lowSpan >= 6) {
                            freeMax = f.coord - gap;
                        }
                    }
                }

                if (freeMax < freeMin) {
                    freeMin = baseCoord;
                    freeMax = baseCoord;
                }

                s.freeMin = freeMin;
                s.freeMax = freeMax;
            };

            mobileSegs.forEach(computeFreeRange);

            const isCandidateValid = (s, candCoord, placed) => {
                const pts = s.edge.waypoints;
                const i = s.segIdx;
                const checkBoxes = getEdgeCheckBoxes(s.edge);

                if (i === 1) {
                    const n1Axis = isHorizontal ? s.edge.n1.y : s.edge.n1.x;
                    const p1Axis = isHorizontal ? pts[0].y : pts[0].x;
                    if (n1Axis !== 0 && (candCoord - p1Axis) * n1Axis < 8) return false;
                }
                if (i + 1 === pts.length - 2) {
                    const n2Axis = isHorizontal ? s.edge.n2.y : s.edge.n2.x;
                    const p2Axis = isHorizontal ? pts[pts.length - 1].y : pts[pts.length - 1].x;
                    if (n2Axis !== 0 && (candCoord - p2Axis) * n2Axis < 8) return false;
                }

                for (let pIdx = 0; pIdx < placed.length; pIdx++) {
                    const p = placed[pIdx];
                    if (Math.abs(candCoord - p.coord) >= 7) continue;
                    if (isConflictPair(s, p)) return false;
                }

                if (Math.abs(candCoord - s.coord) > 0.25) {
                    const pPrev = pts[i - 1];
                    const pA = pts[i];
                    const pB = pts[i + 1];
                    const pNext = pts[i + 2];
                    const newA = isHorizontal ? { x: pA.x, y: candCoord } : { x: candCoord, y: pA.y };
                    const newB = isHorizontal ? { x: pB.x, y: candCoord } : { x: candCoord, y: pB.y };

                    for (let bIdx = 0; bIdx < checkBoxes.length; bIdx++) {
                        const box = checkBoxes[bIdx];
                        if (WorkflowApp._segmentIntersectsBox(newA, newB, box)) return false;
                        if (i > 1 || box.id !== s.edge.fromId) {
                            if (WorkflowApp._segmentIntersectsBox(pPrev, newA, box)) return false;
                        }
                        if (i + 1 < pts.length - 2 || box.id !== s.edge.toId) {
                            if (WorkflowApp._segmentIntersectsBox(newB, pNext, box)) return false;
                        }
                    }
                }
                return true;
            };

            const applyCoord = (s, targetCoord) => {
                const pts = s.edge.waypoints;
                const i = s.segIdx;
                if (isHorizontal) {
                    pts[i].y = targetCoord;
                    pts[i + 1].y = targetCoord;
                } else {
                    pts[i].x = targetCoord;
                    pts[i + 1].x = targetCoord;
                }
                s.coord = targetCoord;
            };

            // Raggruppamento dei segmenti mobili in componenti connesse di conflitto (direzioni opposte entro 16px)
            const visited = new Uint8Array(mobileSegs.length);
            const clusters = [];
            for (let i = 0; i < mobileSegs.length; i++) {
                if (visited[i]) continue;
                visited[i] = 1;
                const comp = [mobileSegs[i]];
                const queue = [mobileSegs[i]];
                while (queue.length > 0) {
                    const curr = queue.shift();
                    for (let j = 0; j < mobileSegs.length; j++) {
                        if (visited[j]) continue;
                        const other = mobileSegs[j];
                        if (Math.abs(curr.coord - other.coord) < 16 && isConflictPair(curr, other)) {
                            visited[j] = 1;
                            comp.push(other);
                            queue.push(other);
                        }
                    }
                }
                clusters.push(comp);
            }

            const placed = [...fixedSegs];

            clusters.forEach(cluster => {
                // Raggruppa segmenti con la stessa direzione e coordinata vicina (< 6px) in un unico convoglio condiviso
                const convoys = [];
                cluster.forEach(s => {
                    let convoy = convoys.find(c => c.dir === s.dir && Math.abs(c.baseCoord - s.coord) < 6);
                    if (!convoy) {
                        convoy = {
                            dir: s.dir,
                            baseCoord: s.coord,
                            items: [],
                            freeMin: s.freeMin,
                            freeMax: s.freeMax,
                            midPort: 0
                        };
                        convoys.push(convoy);
                    }
                    convoy.items.push(s);
                    convoy.freeMin = Math.max(convoy.freeMin, s.freeMin);
                    convoy.freeMax = Math.min(convoy.freeMax, s.freeMax);
                });

                convoys.forEach(c => {
                    c.baseCoord = c.items.reduce((acc, s) => acc + s.coord, 0) / c.items.length;
                    c.midPort = c.items.reduce((acc, s) => {
                        const pts = s.edge.waypoints;
                        const mp = isHorizontal
                            ? (pts[0].y + pts[pts.length - 1].y) * 0.5
                            : (pts[0].x + pts[pts.length - 1].x) * 0.5;
                        return acc + mp;
                    }, 0) / c.items.length;
                });

                // Caso di singolo convoglio (es. conflitto solo contro un segmento fisso in direzione opposta)
                if (convoys.length === 1) {
                    const c = convoys[0];
                    c.items.forEach(s => {
                        if (isCandidateValid(s, s.coord, placed)) {
                            placed.push(s);
                            return;
                        }
                        const span = s.freeMax - s.freeMin;
                        const midFree = (s.freeMin + s.freeMax) * 0.5;
                        const candidates = [midFree];
                        for (let step = 10; step <= Math.max(48, span * 0.5); step += 10) {
                            candidates.push(s.coord - step, s.coord + step);
                        }
                        for (let cIdx = 0; cIdx < candidates.length; cIdx++) {
                            const cand = Math.max(s.freeMin, Math.min(s.freeMax, candidates[cIdx]));
                            if (isCandidateValid(s, cand, placed)) {
                                applyCoord(s, cand);
                                break;
                            }
                        }
                        placed.push(s);
                    });
                    return;
                }

                // Ordinamento deterministico dei convogli per minimizzare gli incroci
                convoys.sort((a, b) => {
                    if (Math.abs(a.baseCoord - b.baseCoord) > 1.5) return a.baseCoord - b.baseCoord;
                    if (Math.abs(a.midPort - b.midPort) > 1) return a.midPort - b.midPort;
                    return a.dir - b.dir;
                });

                const K = convoys.length;
                const safeMin = Math.max(...convoys.map(c => c.freeMin));
                const safeMax = Math.min(...convoys.map(c => c.freeMax));
                const span = safeMax - safeMin;

                if (span >= (K - 1) * 7) {
                    const idealGap = Math.min(44, Math.max(8, span / (K + 1)));
                    const totalW = (K - 1) * idealGap;
                    const avgBase = convoys.reduce((acc, c) => acc + c.baseCoord, 0) / K;
                    const marginEdge = Math.min(idealGap, (span - totalW) * 0.5);
                    const minCenter = safeMin + (totalW * 0.5) + marginEdge;
                    const maxCenter = safeMax - (totalW * 0.5) - marginEdge;
                    const center = Math.max(minCenter, Math.min(maxCenter, avgBase));
                    const startCoord = center - (totalW * 0.5);

                    for (let j = 0; j < K; j++) {
                        const targetCoord = startCoord + (j * idealGap);
                        convoys[j].items.forEach(s => {
                            if (isCandidateValid(s, targetCoord, placed)) {
                                applyCoord(s, targetCoord);
                                placed.push(s);
                                return;
                            }
                            const sSpan = s.freeMax - s.freeMin;
                            const sStep = Math.max(6, Math.min(24, sSpan / 4));
                            let found = false;
                            for (let mul = 1; mul <= 6 && !found; mul++) {
                                const tries = [s.coord - mul * sStep, s.coord + mul * sStep];
                                for (const tCoord of tries) {
                                    const clamped = Math.max(s.freeMin, Math.min(s.freeMax, tCoord));
                                    if (isCandidateValid(s, clamped, placed)) {
                                        applyCoord(s, clamped);
                                        found = true;
                                        break;
                                    }
                                }
                            }
                            placed.push(s);
                        });
                    }
                } else {
                    for (let j = 0; j < K; j++) {
                        convoys[j].items.forEach(s => {
                            if (isCandidateValid(s, s.coord, placed)) {
                                placed.push(s);
                                return;
                            }
                            const sSpan = s.freeMax - s.freeMin;
                            const sStep = Math.max(6, Math.min(24, sSpan / 4));
                            for (let mul = 1; mul <= 6; mul++) {
                                const c1 = Math.max(s.freeMin, Math.min(s.freeMax, s.coord - mul * sStep));
                                if (isCandidateValid(s, c1, placed)) { applyCoord(s, c1); break; }
                                const c2 = Math.max(s.freeMin, Math.min(s.freeMax, s.coord + mul * sStep));
                                if (isCandidateValid(s, c2, placed)) { applyCoord(s, c2); break; }
                            }
                            placed.push(s);
                        });
                    }
                }
            });
        };

        runAxis(true);
        runAxis(false);
    },

    // =========================================================================
    // CALCOLO TRAIETTORIA BÉZIER NATURALE CON TANGENTI PROIETTATE
    // =========================================================================
    _computeBezierPath: (p1, n1, p2, n2) => {
        const dx = p2.x - p1.x;
        const dy = p2.y - p1.y;
        const dist = Math.hypot(dx, dy) || 1;

        // Proiezione della direzione verso p2 sulla normale di uscita n1
        const proj1 = (dx * n1.x) + (dy * n1.y);
        let h1;
        if (proj1 > 0) {
            // Target davanti alla porta: ampiezza proporzionale alla proiezione utile
            h1 = Math.max(24, Math.min(180, proj1 * 0.5));
        } else {
            // Target dietro alla porta: ampiezza di curvatura morbida per l'inversione
            h1 = Math.max(40, Math.min(140, dist * 0.3));
        }

        // Proiezione della direzione di arrivo (-n2) rispetto al vettore tra p1 e p2
        const proj2 = (dx * (-n2.x)) + (dy * (-n2.y));
        let h2;
        if (proj2 > 0) {
            // Sorgente nella direzione di approccio naturale della porta
            h2 = Math.max(24, Math.min(180, proj2 * 0.5));
        } else {
            // Sorgente posizionata posteriormente alla porta di arrivo
            h2 = Math.max(40, Math.min(140, dist * 0.3));
        }

        const c1x = p1.x + n1.x * h1;
        const c1y = p1.y + n1.y * h1;

        const c2x = p2.x + n2.x * h2;
        const c2y = p2.y + n2.y * h2;

        return `M ${p1.x} ${p1.y} C ${c1x} ${c1y}, ${c2x} ${c2y}, ${p2.x} ${p2.y}`;
    },

    // =========================================================================
    // ASSEGNAZIONE PORTE E RENDERING CONFLUENZA CONDIVISA (EDGE BUNDLING)
    // =========================================================================
    renderConnections: () => {
        const svg = document.getElementById('canvasSvgLayer');
        if (!svg) return;
        svg.querySelectorAll('path').forEach(p => p.remove());

        const db = WorkflowApp.currentDbState;
        const relCol = WorkflowApp.selfRelCol;
        if (!db || !relCol || !db.rows) return;

        const isPredecessorMode = (typeof WorkflowApp.getEffectiveDirection === 'function') 
            ? WorkflowApp.getEffectiveDirection() === 'predecessor' 
            : (WorkflowApp.layout.relationDirection === 'predecessor');

        const styleMode = WorkflowApp.layout.connectionStyle;

        // Rettangoli reali dei nodi sul canvas e bounding box espansi per Bézier
        const rawNodeRects = [];
        const rawRectMap = new Map();
        const obstacles = [];
        (db.rows || []).forEach(r => {
            const pos = WorkflowApp.layout.nodes ? WorkflowApp.layout.nodes[r.id] : null;
            const el = document.getElementById(`wf_node_${r.id}`);
            if (pos && el && isFinite(pos.x) && isFinite(pos.y)) {
                const rawRect = {
                    id: r.id,
                    x: pos.x,
                    y: pos.y,
                    w: 288,
                    h: el.offsetHeight
                };
                rawNodeRects.push(rawRect);
                rawRectMap.set(r.id, rawRect);
                obstacles.push({
                    id: r.id,
                    x: pos.x - 12,
                    y: pos.y - 12,
                    w: 288 + 24,
                    h: el.offsetHeight + 24
                });
            }
        });

        // 1. Indice delle righe valide presenti nel database
        const validRowIds = new Set((db.rows || []).map(r => r && r.id).filter(Boolean));

        // 2. Raccolta archi validi: ENTRAMBI gli estremi DEVONO esistere fisicamente in validRowIds
        const rawEdges = [];
        (db.rows || []).forEach(row => {
            if (!row || !row.id || !row.cells) return;
            let targets = row.cells[relCol.id];
            if (!targets) return;
            if (!Array.isArray(targets)) targets = [targets];

            targets.forEach(targetRowId => {
                if (!targetRowId || typeof targetRowId !== 'string') return;
                const fromId = isPredecessorMode ? targetRowId : row.id;
                const toId = isPredecessorMode ? row.id : targetRowId;

                if (validRowIds.has(fromId) && validRowIds.has(toId) && 
                    WorkflowApp.layout.nodes && WorkflowApp.layout.nodes[fromId] && WorkflowApp.layout.nodes[toId]) {
                    rawEdges.push({ fromId, toId });
                }
            });
        });

        // 3. Registro di esclusività delle porte (IN != OUT)
        const portRoles = {};
        validRowIds.forEach(id => {
            portRoles[id] = { top: null, right: null, bottom: null, left: null };
        });

        const sides = ['top', 'right', 'bottom', 'left'];
        const resolvedEdges = [];

        rawEdges.forEach(edge => {
            const u = edge.fromId;
            const v = edge.toId;

            // Protezione assoluta: se uno dei due nodi non è nel registro ruoli, ignora l'arco
            if (!portRoles[u] || !portRoles[v]) return;

            let validSourceSides = sides.filter(s => portRoles[u] && portRoles[u][s] !== 'in');
            if (validSourceSides.length === 0) validSourceSides = sides;

            let validTargetSides = sides.filter(s => portRoles[v] && portRoles[v][s] !== 'out');
            if (validTargetSides.length === 0) validTargetSides = sides;

            let bestSourceSide = validSourceSides[0];
            let bestTargetSide = validTargetSides[0];
            let lowestScore = Infinity;

            const candidateObstacles = (styleMode === 'bezier')
                ? obstacles.filter(o => o.id !== u && o.id !== v)
                : rawNodeRects.filter(o => o.id !== u && o.id !== v);
            const rectU = rawRectMap.get(u) || null;
            const rectV = rawRectMap.get(v) || null;

            for (const sU of validSourceSides) {
                const gU = WorkflowApp.getNodePortGeometry(u, sU);
                for (const sV of validTargetSides) {
                    const gV = WorkflowApp.getNodePortGeometry(v, sV);

                    const dx = gV.x - gU.x;
                    const dy = gV.y - gU.y;
                    const dist = Math.hypot(dx, dy) || 1;

                    const uX = dx / dist;
                    const uY = dy / dist;

                    const alignSource = (gU.normal.x * uX) + (gU.normal.y * uY);
                    const alignTarget = (-gV.normal.x * uX) + (-gV.normal.y * uY);

                    let penalty = 0;
                    if (alignSource < 0) penalty += 350 * Math.abs(alignSource);
                    if (alignTarget < 0) penalty += 350 * Math.abs(alignTarget);

                    if (portRoles[u][sU] === 'out') penalty -= 40;
                    if (portRoles[v][sV] === 'in') penalty -= 40;

                    // Calcolo penalità virtuale per attraversamento ostacoli (Obstacle Crossing Penalty)
                    const collisions = WorkflowApp._checkTrajectoryCollisions(
                        { x: gU.x, y: gU.y },
                        gU.normal,
                        { x: gV.x, y: gV.y },
                        gV.normal,
                        candidateObstacles,
                        styleMode,
                        rectU,
                        rectV
                    );

                    if (collisions > 0) {
                        penalty += collisions * 3000;
                    }

                    const totalScore = dist + penalty;

                    if (totalScore < lowestScore) {
                        lowestScore = totalScore;
                        bestSourceSide = sU;
                        bestTargetSide = sV;
                    }
                }
            }

            portRoles[u][bestSourceSide] = 'out';
            portRoles[v][bestTargetSide] = 'in';

            const g1 = WorkflowApp.getNodePortGeometry(u, bestSourceSide);
            const g2 = WorkflowApp.getNodePortGeometry(v, bestTargetSide);

            resolvedEdges.push({
                fromId: u,
                toId: v,
                sourceSide: bestSourceSide,
                targetSide: bestTargetSide,
                p1: { x: g1.x, y: g1.y },
                n1: g1.normal,
                p2: { x: g2.x, y: g2.y },
                n2: g2.normal
            });
        });

        // Aggiornamento classi di stato delle porte nel DOM
        validRowIds.forEach(id => {
            const roles = portRoles[id];
            if (!roles) return;
            sides.forEach(s => {
                const portEl = document.querySelector(`#wf_node_${id} .wf-port.${s}`);
                if (portEl) {
                    portEl.classList.remove('is-in', 'is-out', 'is-idle');
                    if (roles[s] === 'in') {
                        portEl.classList.add('is-in');
                        portEl.title = I18n.t('workflow.port_input_exclusive');
                    } else if (roles[s] === 'out') {
                        portEl.classList.add('is-out');
                        portEl.title = I18n.t('workflow.port_output');
                    } else {
                        portEl.classList.add('is-idle');
                        portEl.title = I18n.t('workflow.port_free');
                    }
                }
            });
        });

        // =====================================================================
        // TRUNKING: RAGGRUPPAMENTO E CONFLUENZA COMUNE PER PORTE CONDIVISE
        // =========================================================================
        const targetPortGroups = new Map();
        resolvedEdges.forEach(edge => {
            const key = `${edge.toId}:${edge.targetSide}`;
            if (!targetPortGroups.has(key)) targetPortGroups.set(key, []);
            targetPortGroups.get(key).push(edge);
        });

        const trunkFeederMap = new Map();
        targetPortGroups.forEach((group, key) => {
            if (group.length > 1) {
                const sample = group[0];
                const p2 = sample.p2;
                const n2 = sample.n2;

                if (n2.x !== 0) {
                    trunkFeederMap.set(key, { axis: 'x', coord: p2.x + (n2.x * 36) });
                } else if (n2.y !== 0) {
                    trunkFeederMap.set(key, { axis: 'y', coord: p2.y + (n2.y * 36) });
                }
            }
        });

        const titleColId = WorkflowApp.layout.titleColId || (db.columns && db.columns[0]?.id);

        if (styleMode !== 'bezier') {
            resolvedEdges.forEach(edge => {
                let candidateObstacles = [];
                if (styleMode === 'avoidance') {
                    candidateObstacles = rawNodeRects;
                } else {
                    const rectU = rawRectMap.get(edge.fromId);
                    const rectV = rawRectMap.get(edge.toId);
                    if (rectU) candidateObstacles.push(rectU);
                    if (rectV) candidateObstacles.push(rectV);
                }

                const trunkKey = `${edge.toId}:${edge.targetSide}`;
                const sharedTrunkFeeder = trunkFeederMap.get(trunkKey) || null;

                edge.waypoints = WorkflowApp._buildOrthogonalWaypoints(
                    edge.p1,
                    edge.n1,
                    edge.p2,
                    edge.n2,
                    candidateObstacles,
                    sharedTrunkFeeder,
                    edge.fromId,
                    edge.toId
                );
            });

            WorkflowApp._separateOverlappingSegments(resolvedEdges, styleMode, rawRectMap, rawNodeRects);
        }

        // Rendering effettivo degli archi SVG
        resolvedEdges.forEach(edge => {
            const d = (styleMode === 'bezier')
                ? WorkflowApp._computeBezierPath(edge.p1, edge.n1, edge.p2, edge.n2)
                : WorkflowApp._pointsToRoundedPath(edge.waypoints, 12);

            const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            path.setAttribute('d', d);
            path.setAttribute('stroke', 'var(--accent-color)');
            path.setAttribute('fill', 'none');
            path.setAttribute('marker-end', 'url(#wfArrow)');
            path.setAttribute('opacity', '0.85');
            path.className.baseVal = 'wf-connection-line';
            path.dataset.from = edge.fromId;
            path.dataset.to = edge.toId;

            path.onclick = (e) => {
                e.stopPropagation();
                const fromRow = db.rows.find(r => r.id === edge.fromId);
                const toRow = db.rows.find(r => r.id === edge.toId);
                const fromName = fromRow?.cells ? (fromRow.cells[titleColId] || 'Elemento') : 'Elemento';
                const toName = toRow?.cells ? (toRow.cells[titleColId] || 'Elemento') : 'Elemento';

                if (confirm(I18n.t('workflow.confirm_disconnect', { from: fromName, to: toName }))) {
                    WorkflowApp.disconnectNodes(edge.fromId, edge.toId);
                }
            };

            svg.appendChild(path);
        });

        if (typeof WorkflowApp.updateMinimap === 'function') {
            WorkflowApp.updateMinimap();
        }
    }
});