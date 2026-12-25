/**
 * AdvancedTableTimeline-Render.js
 * Motore Grafico HTML/SVG per la Timeline.
 * FIX DATE SINGOLE & MILESTONE: Distinzione netta tra eventi puntuali (inizio === fine, entrambi valorizzati -> 12px stile normale)
 * ed eventi con data incompleta (solo inizio o solo fine -> tratteggiato scalato con zoom out fino a min 12px).
 * FIX LANE COLLISION PIXEL-AWARE & DEPENDENCY-AWARE: Assegnazione corsie pixel-aware e consapevole delle relazioni (_assignDependencyAwareLanes) per evitare di frapporre blocchi non collegati lungo frecce dirette.
 * FIX CALENDARIO DINAMICO: Inclusione garantita della data odierna (Oggi) e finestra minima di 120 giorni per la vista Trimestre.
 * FIX HEADER TRIMESTRE: Salto dinamico delle etichette dei giorni con zoom compresso (<8px e <16px) abbassato di due livelli per mostrare prima i giorni ogni 5 e tutti i giorni.
 * FIX RIGHE PHANTOM: Le righe della griglia coincidono esattamente con le corsie necessarie, senza corsie vuote residue.
 * FEAT COLOR PICKER & TOOLTIP UNIFICATO: Selezione colonna Select da cui ereditare i colori e tooltip dettagliato (data-tooltip) tramite helper centralizzati in AdvancedTable.
 * FIX DRAG-TO-CONNECT & HANDLES: Maniglie esterne a cavallo del bordo per non ostruire lo spostamento su blocchi piccoli, separazione del connettore link-handle (+5px) dal bordo destro e supporto Viste Collegate per relationCols.
 * FIX SCROLL PERSISTENCE & TODAY START: Conservazione dello scroll solo su re-render della Timeline già attiva (#timeline-scroll-${tableId}), ripristinando il posizionamento sulla data odierna al caricamento della nota o al cambio vista (rimosso stato morto _lastScrollLeft).
 * FIX ORTHOGONAL ROUTING: Router ortogonale pesato per evitare sovrapposizioni con blocchi/frecce, con percorso diretto per blocchi vicini in avanti (x2 >= x1).
 * FIX GROUP BY RELATION & LABEL: Risoluzione dei nomi nei raggruppamenti per colonna Relazione tramite AdvancedTable.resolveRelationDetails e visualizzazione del nome colonna attiva sul pulsante Raggruppa.
 * FIX TODAY CIRCLE, SVG MARKERS & UNSCHEDULED DROP: Normalizzazione a mezzanotte di startDate/endDate per il cerchio Oggi su datetime, marker SVG isolati per tabella, calcolo iterativo di firstTask e supporto drop da record non schedulati.
 * FEAT VIEW BUTTON & GROUPING: Pulsante Vista con nome campo selezionato e supporto raggruppamento per multi-select, checkbox, formula, rollup e relation_backlink.
 * FIX HEADER HOURS & DAY OFFSET: Ripristinate le ore centrali (11, 12, 13) in hourSteps e spostato in alto il numero del giorno per separarlo visivamente dagli orari.
 * PERF SCALE 10K+: Tracciamento O(1) in _assignDependencyAwareLanes, corridoi locali e indicizzazione spaziale per corsia in _selectBestOrthogonalRoute, riuso sincrono viewRows su zoom, tooltip lazy su hover, griglia verticale via CSS gradient, reset _currentHoveredLane su re-render e paginazione unscheduledRows.
 */

Object.assign(AdvancedTimeline, {

    _assignDependencyAwareLanes: (rowsList, laneOffset, laneGapPx, relationCols) => {
        if (!relationCols || relationCols.length === 0) {
            let lanes = [];
            rowsList.forEach(r => {
                let placed = false;
                for (let i = 0; i < lanes.length; i++) {
                    if (r._startPx >= lanes[i] + laneGapPx) {
                        r._lane = laneOffset + i;
                        lanes[i] = r._startPx + r._widthPx;
                        placed = true;
                        break;
                    }
                }
                if (!placed) {
                    r._lane = laneOffset + lanes.length;
                    lanes.push(r._startPx + r._widthPx);
                }
            });
            return lanes.length;
        }

        const scopeIds = new Set(rowsList.map(r => r.id));
        const forwardTargetsByRow = new Map();
        const forwardSourcesByRow = new Map();
        const rowById = new Map();

        rowsList.forEach(r => {
            rowById.set(r.id, r);
            forwardTargetsByRow.set(r.id, new Set());
            forwardSourcesByRow.set(r.id, new Set());
        });

        rowsList.forEach(r => {
            relationCols.forEach(relCol => {
                let relatedIds = r.virtualCells[relCol.id];
                if (!relatedIds) return;
                if (!Array.isArray(relatedIds)) relatedIds = [relatedIds];

                relatedIds.forEach(parentId => {
                    if (scopeIds.has(parentId) && parentId !== r.id) {
                        const parentRow = rowById.get(parentId);
                        if (parentRow && parentRow._timeEnd <= r._timeStart && (parentRow._startPx + parentRow._widthPx) <= r._startPx) {
                            forwardTargetsByRow.get(parentId).add(r.id);
                            forwardSourcesByRow.get(r.id).add(parentId);
                        }
                    }
                });
            });
        });

        const assignedSet = new Set();
        const lanes = [];
        const waitingLanesByTargetId = new Map();

        rowsList.forEach(r => {
            let bestLaneIdx = lanes.length;
            let bestCost = 50; // Costo base per aprire una nuova corsia dedicata
            const hasIncomingForward = forwardSourcesByRow.get(r.id).size > 0;

            for (let i = 0; i < lanes.length; i++) {
                // Taglio anticipato: oltre la soglia di costo minimo garantita non esistono corsie migliori
                if ((i * 2 - (hasIncomingForward ? 200 : 0)) >= bestCost) break;

                const lane = lanes[i];
                if (r._startPx < lane.lastRight + laneGapPx) continue;

                let cost = i * 2;
                const pCount = lane.pendingTargets.size;
                const blocksPendingArrow = pCount > 1 || (pCount === 1 && !lane.pendingTargets.has(r.id));

                let hasDirectAffinity = false;
                if (hasIncomingForward && lane.lastRow) {
                    const lastTargets = forwardTargetsByRow.get(lane.lastRow.id);
                    if (lastTargets && lastTargets.has(r.id)) hasDirectAffinity = true;
                }

                if (blocksPendingArrow) cost += 1000;
                if (hasDirectAffinity) cost -= 200;

                if (cost < bestCost) {
                    bestCost = cost;
                    bestLaneIdx = i;
                }
            }

            let chosenLane;
            if (bestLaneIdx === lanes.length) {
                chosenLane = { lastRight: r._startPx + r._widthPx, lastRow: r, pendingTargets: new Set() };
                lanes.push(chosenLane);
            } else {
                chosenLane = lanes[bestLaneIdx];
                chosenLane.lastRight = r._startPx + r._widthPx;
                chosenLane.lastRow = r;
            }

            r._lane = laneOffset + bestLaneIdx;
            assignedSet.add(r.id);

            // Rimuove r.id dai target pendenti sulle corsie che lo attendevano
            const waiters = waitingLanesByTargetId.get(r.id);
            if (waiters) {
                waiters.forEach(wLane => wLane.pendingTargets.delete(r.id));
                waitingLanesByTargetId.delete(r.id);
            }

            // Registra gli eventuali nuovi target futuri uscenti da r
            const outTargets = forwardTargetsByRow.get(r.id);
            if (outTargets && outTargets.size > 0) {
                outTargets.forEach(tgtId => {
                    if (!assignedSet.has(tgtId)) {
                        chosenLane.pendingTargets.add(tgtId);
                        let wSet = waitingLanesByTargetId.get(tgtId);
                        if (!wSet) {
                            wSet = new Set();
                            waitingLanesByTargetId.set(tgtId, wSet);
                        }
                        wSet.add(chosenLane);
                    }
                });
            }
        });

        return lanes.length;
    },

    _pointsToRoundedSvgPath: (points) => {
        if (!points || points.length < 2) return '';
        const r = 6;
        let d = `M ${points[0].x} ${points[0].y}`;
        for (let i = 1; i < points.length - 1; i++) {
            const prev = points[i - 1];
            const curr = points[i];
            const next = points[i + 1];

            const dir1 = { x: Math.sign(curr.x - prev.x), y: Math.sign(curr.y - prev.y) };
            const dir2 = { x: Math.sign(next.x - curr.x), y: Math.sign(next.y - curr.y) };

            const len1 = Math.abs(curr.x - prev.x) || Math.abs(curr.y - prev.y);
            const len2 = Math.abs(next.x - curr.x) || Math.abs(next.y - curr.y);
            const actualR = Math.min(r, len1 / 2, len2 / 2);

            const pStart = { x: curr.x - dir1.x * actualR, y: curr.y - dir1.y * actualR };
            const pEnd = { x: curr.x + dir2.x * actualR, y: curr.y + dir2.y * actualR };

            d += ` L ${pStart.x} ${pStart.y} Q ${curr.x} ${curr.y} ${pEnd.x} ${pEnd.y}`;
        }
        const last = points[points.length - 1];
        d += ` L ${last.x} ${last.y}`;
        return d;
    },
    
    _drawRoundedOrthogonalPath: (x1, y1, x2, y2, isConflict, hasObstacle = false) => {
        const exitOffset = 14;
        const entryOffset = 14;
        const gutterOffset = 17; 
        
        let points = [];
        points.push({x: x1, y: y1});
        
        if (Math.abs(y1 - y2) < 1) {
            if (!isConflict && !hasObstacle && x2 >= x1) {
                points.push({x: x2 - 2, y: y2});
            } else {
                const sameLaneGutterY = (isConflict || x2 < x1) ? (y1 + gutterOffset) : (y1 - 15);
                points.push({x: x1 + exitOffset, y: y1});
                points.push({x: x1 + exitOffset, y: sameLaneGutterY});
                points.push({x: x2 - entryOffset, y: sameLaneGutterY});
                points.push({x: x2 - entryOffset, y: y2});
                points.push({x: x2 - 2, y: y2});
            }
        } else if (!isConflict && (x1 + exitOffset) <= (x2 - entryOffset)) {
            let midX = x1 + (x2 - x1) / 2;
            points.push({x: midX, y: y1});
            points.push({x: midX, y: y2});
            points.push({x: x2 - 2, y: y2});
        } else {
            let gutterY = y1 < y2 ? y1 + gutterOffset : y1 - gutterOffset;
            let backX = x2 - entryOffset;
            points.push({x: x1 + exitOffset, y: y1});
            points.push({x: x1 + exitOffset, y: gutterY});
            points.push({x: backX, y: gutterY});
            points.push({x: backX, y: y2});
            points.push({x: x2 - 2, y: y2});
        }
        
        return AdvancedTimeline._pointsToRoundedSvgPath(points);
    },

    _selectBestOrthogonalRoute: (parentId, childId, pParent, pChild, isConflict, boxesByLane, placedSegments, rowHeight, totalLanes) => {
        const x1 = pParent.right;
        const y1 = pParent.yCenter;
        const x2 = pChild.left;
        const y2 = pChild.yCenter;
        const targetX = x2 - 2;

        const candidates = [];

        // Raccolta mirata dei corridoi locali attorno a sorgente, destinazione e punto medio
        const gutterSet = new Set([y1 - 18, y1 + 18, y2 - 18, y2 + 18]);
        const minLaneY = Math.min(y1, y2) - 18;
        const maxLaneY = Math.max(y1, y2) + 18;
        const l1 = Math.floor((y1 - 60) / rowHeight);
        const l2 = Math.floor((y2 - 60) / rowHeight);
        const midLane = Math.floor((l1 + l2) / 2);

        [l1 - 1, l1, l1 + 1, l1 + 2, midLane, midLane + 1, l2 - 1, l2, l2 + 1, l2 + 2].forEach(lane => {
            if (lane >= 0 && lane <= totalLanes) {
                const gy = 60 + (lane * rowHeight);
                if (gy >= minLaneY - 1 && gy <= maxLaneY + 1) {
                    gutterSet.add(gy);
                }
            }
        });
        const gutters = Array.from(gutterSet);

        if (!isConflict && x2 >= x1) {
            if (Math.abs(y1 - y2) < 1) {
                candidates.push([{ x: x1, y: y1 }, { x: targetX, y: y2 }]);
                if (x2 - x1 >= 28) {
                    [18, 36].forEach(offsetY => {
                        candidates.push([
                            { x: x1, y: y1 }, { x: x1 + 14, y: y1 }, { x: x1 + 14, y: y1 - offsetY },
                            { x: x2 - 14, y: y1 - offsetY }, { x: x2 - 14, y: y2 }, { x: targetX, y: y2 }
                        ]);
                        candidates.push([
                            { x: x1, y: y1 }, { x: x1 + 14, y: y1 }, { x: x1 + 14, y: y1 + offsetY },
                            { x: x2 - 14, y: y1 + offsetY }, { x: x2 - 14, y: y2 }, { x: targetX, y: y2 }
                        ]);
                    });
                }
            } else {
                // Percorsi Z-shape (3 segmenti) con diversi punti di svolta su X
                if (x2 - x1 >= 8) {
                    const midXs = [
                        x1 + (x2 - x1) / 2,
                        x1 + 16,
                        x2 - 16,
                        x1 + 24,
                        x2 - 24,
                        x1 + (x2 - x1) * 0.33,
                        x1 + (x2 - x1) * 0.67
                    ];
                    midXs.forEach(mx => {
                        if (mx >= x1 + 4 && mx <= x2 - 4) {
                            candidates.push([
                                { x: x1, y: y1 }, { x: mx, y: y1 }, { x: mx, y: y2 }, { x: targetX, y: y2 }
                            ]);
                        }
                    });
                }

                // Percorsi a 5 segmenti via corridoio per aggirare blocchi o incroci su Z-shape
                const offsets = [[14, 14], [22, 22]];
                gutters.forEach(gy => {
                    offsets.forEach(([outO, inO]) => {
                        if (x1 + outO < x2 - inO) {
                            candidates.push([
                                { x: x1, y: y1 }, { x: x1 + outO, y: y1 }, { x: x1 + outO, y: gy },
                                { x: x2 - inO, y: gy }, { x: x2 - inO, y: y2 }, { x: targetX, y: y2 }
                            ]);
                        }
                    });
                });

                if (candidates.length === 0) {
                    const offsets = [[14, 14], [20, 20]];
                    gutters.forEach(gy => {
                        offsets.forEach(([outO, inO]) => {
                            candidates.push([
                                { x: x1, y: y1 }, { x: x1 + outO, y: y1 }, { x: x1 + outO, y: gy },
                                { x: x2 - inO, y: gy }, { x: x2 - inO, y: y2 }, { x: targetX, y: y2 }
                            ]);
                        });
                    });
                }
            }
        } else {
            // Percorsi backward o in conflitto (5 segmenti)
            const offsets = [[14, 14], [20, 20], [14, 22], [22, 14], [26, 26]];
            gutters.forEach(gy => {
                offsets.forEach(([outO, inO]) => {
                    candidates.push([
                        { x: x1, y: y1 }, { x: x1 + outO, y: y1 }, { x: x1 + outO, y: gy },
                        { x: x2 - inO, y: gy }, { x: x2 - inO, y: y2 }, { x: targetX, y: y2 }
                    ]);
                });
            });
        }

        const scoreRoute = (pts) => {
            let cost = 0;
            const segs = [];
            let totalLen = 0;
            let routeMinX = Infinity, routeMaxX = -Infinity, routeMinY = Infinity, routeMaxY = -Infinity;

            for (let i = 0; i < pts.length - 1; i++) {
                const a = pts[i];
                const b = pts[i + 1];
                const isH = Math.abs(a.y - b.y) < 0.5;
                const minX = Math.min(a.x, b.x);
                const maxX = Math.max(a.x, b.x);
                const minY = Math.min(a.y, b.y);
                const maxY = Math.max(a.y, b.y);
                if (minX < routeMinX) routeMinX = minX;
                if (maxX > routeMaxX) routeMaxX = maxX;
                if (minY < routeMinY) routeMinY = minY;
                if (maxY > routeMaxY) routeMaxY = maxY;
                totalLen += (maxX - minX) + (maxY - minY);
                segs.push({ isH, minX, maxX, minY, maxY, y: a.y, x: a.x, isFirst: i === 0, isLast: i === pts.length - 2 });
            }

            // 1. Priorità massima: evita di passare sopra altri blocchi (scandisce solo le corsie intersecate)
            const startLaneIdx = Math.max(0, Math.floor((routeMinY - 60) / rowHeight));
            const endLaneIdx = Math.min(totalLanes - 1, Math.floor((routeMaxY - 60) / rowHeight));

            for (let ln = startLaneIdx; ln <= endLaneIdx; ln++) {
                const laneBoxes = boxesByLane.get(ln);
                if (!laneBoxes) continue;
                for (let bIdx = 0; bIdx < laneBoxes.length; bIdx++) {
                    const box = laneBoxes[bIdx];
                    if (box.right < routeMinX) continue;
                    if (box.left > routeMaxX) break; // laneBoxes è ordinato per left crescente

                    for (let sIdx = 0; sIdx < segs.length; sIdx++) {
                        const seg = segs[sIdx];
                        if (seg.isFirst && box.id === parentId) continue;
                        if (seg.isLast && box.id === childId) continue;

                        if (seg.isH) {
                            if (seg.y > box.top && seg.y < box.bottom && seg.maxX > box.left && seg.minX < box.right) {
                                const overlapX = Math.min(seg.maxX, box.right) - Math.max(seg.minX, box.left);
                                cost += 10000 + overlapX * 10;
                            }
                        } else {
                            if (seg.x > box.left && seg.x < box.right && seg.maxY > box.top && seg.minY < box.bottom) {
                                const overlapY = Math.min(seg.maxY, box.bottom) - Math.max(seg.minY, box.top);
                                cost += 10000 + overlapY * 10;
                            }
                        }
                    }
                }
            }

            // 2. Priorità secondaria: evita sovrapposizioni e incroci con altre frecce già posizionate
            const segScanStart = Math.max(0, placedSegments.length - 150);
            for (let sIdx = 0; sIdx < segs.length; sIdx++) {
                const seg = segs[sIdx];
                for (let pIdx = segScanStart; pIdx < placedSegments.length; pIdx++) {
                    const pSeg = placedSegments[pIdx];
                    if (seg.isH && pSeg.isH) {
                        if (Math.abs(seg.y - pSeg.y) < 4) {
                            const overlap = Math.min(seg.maxX, pSeg.maxX) - Math.max(seg.minX, pSeg.minX);
                            if (overlap > 2) cost += 800 + overlap;
                        }
                    } else if (!seg.isH && !pSeg.isH) {
                        if (Math.abs(seg.x - pSeg.x) < 4) {
                            const overlap = Math.min(seg.maxY, pSeg.maxY) - Math.max(seg.minY, pSeg.minY);
                            if (overlap > 2) cost += 800 + overlap;
                        }
                    } else {
                        const h = seg.isH ? seg : pSeg;
                        const v = seg.isH ? pSeg : seg;
                        if (v.x > h.minX + 1 && v.x < h.maxX - 1 && h.y > v.minY + 1 && h.y < v.maxY - 1) {
                            cost += 500;
                        }
                    }
                }
            }

            // 3. Tie-breaker: preferisci percorso più breve e con meno svolte
            cost += (totalLen * 0.05) + (pts.length * 12);
            return { cost, segs };
        };

        let bestPts = candidates[0];
        let bestEval = scoreRoute(bestPts);

        for (let i = 1; i < candidates.length; i++) {
            const ev = scoreRoute(candidates[i]);
            if (ev.cost < bestEval.cost) {
                bestEval = ev;
                bestPts = candidates[i];
            }
        }

        bestEval.segs.forEach(s => placedSegments.push(s));
        return AdvancedTimeline._pointsToRoundedSvgPath(bestPts);
    },

    render: (tableId, wrapper, state) => {
        const shouldReuseRows = (AdvancedTimeline._reuseViewRowsForTableId === tableId);
        AdvancedTimeline._reuseViewRowsForTableId = null;
        AdvancedTimeline._currentHoveredLane[tableId] = null;

        const dateColId = state.timelineDateCol;
        const dateCol = state.columns.find(c => c.id === dateColId);

        if (!dateCol || !['date', 'datetime'].includes(dateCol.type) || !dateCol.hasEndDate) {
            state.viewType = 'table';
            AdvancedTable.setState(tableId, state);
            return AdvancedTable._renderAsTable(wrapper, state, tableId);
        }

        const currentLocale = (typeof I18n !== 'undefined' && I18n.currentLang) ? I18n.currentLang : 'it';
        const isCited = tableId.includes('_cited_');
        const isEdit = AppState.isEditMode && !isCited;
        const realTableId = AdvancedTable._resolveSourceId(tableId);

        let bodyContainer = wrapper.querySelector('.widget-body');
        if (!bodyContainer) {
            wrapper.innerHTML = `
                <div class="widget-header adv-table-header">
                    <span class="widget-drag-handle adv-drag-handle" title="${I18n.t('widget_manager.drag_to_move')}" draggable="true" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dragHandle}</span>
                    <span class="widget-options-btn adv-drag-handle" title="${I18n.t('widget_manager.options')}" style="${isEdit ? 'display:flex;' : 'display:none;'}">${Icons.dotsVertical}</span>
                    <span class="widget-icon" style="display:inline-flex;"></span>
                    <span class="widget-title adv-table-title" contenteditable="${isEdit ? 'true' : 'false'}" style="flex: 0 1 auto; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 50px;">${I18n.t('widget_manager.loading')}</span>
                    <div class="widget-tools adv-tools" style="flex-shrink: 0;"></div>
                </div>
                <div class="widget-body"></div>
            `;
            bodyContainer = wrapper.querySelector('.widget-body');
        }

        const selectCols = state.columns.filter(c => c.type === 'select');
        const selectCol = AdvancedTable.getColorSelectCol(state, 'timelineColorCol');

        const hasFilter = state.filters && Object.keys(state.filters).some(k => state.filters[k].trim() !== '');
        const hasSort = state.sorts && state.sorts.length > 0;
        let hasActiveAuto = state.automations && state.automations.some(a => a.active);
        const isGrouped = state.timelineGroupBy ? true : false;
        const activeGroupCol = isGrouped ? state.columns.find(c => c.id === state.timelineGroupBy) : null;

        if (typeof WidgetManager !== 'undefined') {
            const tools = [];
            const safeDateColName = UI.escapeHTML(dateCol.name);
            tools.push({ id: `adv-view-btn-${tableId}`, icon: Icons.viewTimeline, title: `${I18n.t('adv_board.select_view_title')} (${I18n.t('adv_board.timeline_view')}: ${dateCol.name})`, label: `<span style="max-width:140px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">${safeDateColName}</span>`, onClick: AdvancedBoard.openViewMenu });
            tools.push({ id: `adv-timeline-group-btn-${tableId}`, icon: Icons.group, label: activeGroupCol ? UI.escapeHTML(activeGroupCol.name) : I18n.t('timeline_render.group_btn'), active: isGrouped && !!activeGroupCol, onClick: AdvancedTimeline.openGroupMenu });
            tools.push(AdvancedTable.buildViewColorTool(tableId, state, selectCol, selectCols, 'timelineColorCol', 'adv-tl-color-btn'));
            if (!state.isLinkedView) {
                tools.push({ icon: Icons.lightning, active: hasActiveAuto, editOnly: true, title: I18n.t('table.automations'), onClick: AdvancedAutomations.openPanel });
            }
            tools.push({ id: `adv-sort-btn-${tableId}`, icon: Icons.sort, title: I18n.t('table.sort'), active: hasSort, onClick: AdvancedTable.openSortMenu });
            tools.push({ id: `adv-filter-btn-${tableId}`, icon: Icons.filter, title: I18n.t('table.filter'), active: hasFilter, onClick: AdvancedTable.openFilterMenu });

            WidgetManager.updateShellUI(tableId, {
                icon: state.isLinkedView ? Icons.link : '',
                title: state.title || I18n.t('editor.database'),
                optionsId: `adv-opt-btn-${tableId}`,
                tools: tools,
                onTitleChange: AdvancedTable.updateTitle,
                onOptionsClick: state.isLinkedView ? AdvancedPivotMenus.openOptions : AdvancedTableMenus.openTableOptions,
                onDragStart: AdvancedTable.onTableDragStart,
                onDragEnd: AdvancedTable.onTableDragEnd
            });

            if (selectCols.length === 0) {
                const colorToolBtn = document.getElementById(`adv-tl-color-btn-${tableId}`);
                if (colorToolBtn) {
                    colorToolBtn.style.opacity = '0.45';
                }
            }
        }

        let viewRows = [];
        let minTime = Infinity;
        let maxTime = -Infinity;
        let scheduledRows = [];
        let unscheduledRows = [];
        const renderCache = {};

        const prevTimelineCache = AdvancedTimeline._timelineData[tableId];
        const canReuseZoomRows = Boolean(
            shouldReuseRows &&
            prevTimelineCache &&
            prevTimelineCache._cachedViewRows &&
            prevTimelineCache._cachedDateColId === dateColId &&
            prevTimelineCache._cachedRowsRef === state.rows &&
            prevTimelineCache._cachedRowsLen === state.rows.length
        );

        if (canReuseZoomRows) {
            viewRows = prevTimelineCache._cachedViewRows;
            scheduledRows = prevTimelineCache.scheduledRows;
            unscheduledRows = prevTimelineCache._cachedUnscheduledRows;
            minTime = prevTimelineCache._cachedMinTime;
            maxTime = prevTimelineCache._cachedMaxTime;
        } else {
            state.rows.forEach(r => {
                let vRow = AdvancedTable.buildVirtualRow(tableId, r, state, renderCache);

                let rawDate = vRow.virtualCells[dateColId];
                let start = null, end = null;

                if (rawDate && typeof rawDate === 'object') {
                    if (rawDate.start) {
                        let s = String(rawDate.start);
                        if(s.length === 10) s += 'T00:00:00';
                        const parsed = new Date(s).getTime();
                        if (!isNaN(parsed)) start = parsed;
                    }
                    if (rawDate.end) {
                        let e = String(rawDate.end);
                        if(e.length === 10) e += 'T00:00:00';
                        const parsed = new Date(e).getTime();
                        if (!isNaN(parsed)) end = parsed;
                    }
                } else if (rawDate) {
                    let s = String(rawDate);
                    if(s.length === 10) s += 'T00:00:00';
                    const parsed = new Date(s).getTime();
                    if (!isNaN(parsed)) start = parsed;
                }

                const hasStart = start !== null;
                const hasEnd = end !== null;
                const validStart = hasStart ? start : end;
                const validEnd = hasEnd ? end : start;

                vRow._timeStart = validStart;
                vRow._timeEnd = validEnd;
                vRow._isIncompleteDate = (hasStart !== hasEnd);
                vRow._isPointMilestone = (hasStart && hasEnd && validStart === validEnd);

                if (vRow._timeStart !== null && vRow._timeEnd !== null && vRow._timeStart > vRow._timeEnd) {
                    let temp = vRow._timeStart;
                    vRow._timeStart = vRow._timeEnd;
                    vRow._timeEnd = temp;
                }
                viewRows.push(vRow);
            });

            viewRows = AdvancedTable.filterRows(viewRows, state);
            viewRows = AdvancedTable.sortRows(viewRows, state);

            viewRows.forEach(r => {
                if (r._timeStart !== null && !isNaN(r._timeStart)) {
                    scheduledRows.push(r);
                    if (r._timeStart < minTime) minTime = r._timeStart;
                    if (r._timeEnd > maxTime) maxTime = r._timeEnd;
                } else {
                    unscheduledRows.push(r);
                }
            });

            scheduledRows.sort((a, b) => a._timeStart - b._timeStart);
        }

        // Calcolo Dinamico dei Limiti Temporali con Inclusione di OGGI
        const dayMs = 24 * 60 * 60 * 1000;
        const todayMs = new Date().setHours(0, 0, 0, 0);

        let effectiveMin = minTime !== Infinity ? minTime : todayMs;
        let effectiveMax = maxTime !== -Infinity ? maxTime : todayMs;

        // Includiamo sempre Oggi nella timeline per permettere la navigazione con il tasto "Oggi"
        effectiveMin = Math.min(effectiveMin, todayMs);
        effectiveMax = Math.max(effectiveMax, todayMs);

        // Margine di respiro prima e dopo
        effectiveMin -= 25 * dayMs;
        effectiveMax += 35 * dayMs;

        // Garantiamo una finestra temporale minima di 120 giorni (~4 mesi) per sostenere la vista a Trimestre
        const currentSpanDays = Math.round((effectiveMax - effectiveMin) / dayMs);
        if (currentSpanDays < 120) {
            const missingDays = 120 - currentSpanDays;
            effectiveMin -= Math.floor(missingDays / 2) * dayMs;
            effectiveMax += Math.ceil(missingDays / 2) * dayMs;
        }

        const startDate = new Date(effectiveMin);
        const endDate = new Date(effectiveMax);

        startDate.setHours(0, 0, 0, 0);
        startDate.setDate(1); // Primo del mese
        endDate.setHours(0, 0, 0, 0);
        endDate.setMonth(endDate.getMonth() + 1, 0); // Ultimo giorno del mese di chiusura

        const totalDays = Math.round((endDate.getTime() - startDate.getTime()) / dayMs) + 1;
        const colWidth = state.timelineZoom || 40;
        const rowHeight = 36;
        const timelineWidth = totalDays * colWidth;
        const leftPanelWidth = 200; 
        const laneGapPx = 18;

        // Calcolo preliminare dell'ingombro visivo in pixel di ciascun blocco per l'assegnazione corsie collision-free
        scheduledRows.forEach(r => {
            const sPx = AdvancedTimeline._getPxFromDate(r._timeStart, startDate.getTime(), colWidth);
            const ePx = AdvancedTimeline._getPxFromDate(r._timeEnd, startDate.getTime(), colWidth);
            let wPx = ePx - sPx;
            if (r._isIncompleteDate) {
                const minIncompleteW = Math.min(64, Math.max(12, Math.round(colWidth * 1.5)));
                wPx = Math.max(minIncompleteW, wPx);
            } else {
                wPx = Math.max(12, wPx);
            }
            r._startPx = sPx;
            r._widthPx = wPx;
        });

        let totalLanesNeeded = 0;

        let prevScrollX = undefined;
        const existingScroll = document.getElementById(`timeline-scroll-${tableId}`);
        if (existingScroll) {
            prevScrollX = existingScroll.scrollLeft;
        }

        let html = '';
        html += `<div class="adv-timeline-toolbar" style="display:flex; justify-content:space-between; align-items:center; width:100%; padding: 5px 0;">
                    <div class="adv-cal-nav-group" style="display:flex; gap:5px;">
                        <button class="adv-add-btn" style="padding:4px 8px; border:1px solid var(--border-color); color:currentColor;" onclick="AdvancedTimeline.navigate('${tableId}', -1)" title="${I18n.t('timeline_render.nav_back')}">${Icons.chevronLeft}</button>
                        <button class="adv-add-btn" style="border:1px solid var(--border-color); padding:2px 10px; color:currentColor; font-weight:bold;" onclick="AdvancedTimeline.scrollToToday('${tableId}')" title="${I18n.t('timeline_render.nav_today')}">${I18n.t('adv_timeline.btn_today')}</button>
                        <button class="adv-add-btn" style="padding:4px 8px; border:1px solid var(--border-color); color:currentColor;" onclick="AdvancedTimeline.navigate('${tableId}', 1)" title="${I18n.t('timeline_render.nav_forward')}">${Icons.chevronRight}</button>
                    </div>
                    <div style="display:flex; gap:5px;">
                        <button class="adv-add-btn" style="border:1px solid var(--border-color); padding:2px 8px; color:currentColor;" onclick="AdvancedTimeline.changeZoom('${tableId}', -10)" title="${I18n.t('timeline_render.zoom_out')}">${Icons.zoomOut}</button>
                        <button id="adv-zoom-menu-${tableId}" class="adv-add-btn" style="border:1px solid var(--border-color); padding:2px 8px; color:currentColor;" onclick="AdvancedTimeline.openZoomMenu(event, '${tableId}')" title="${I18n.t('timeline_render.zoom_presets')}">${Icons.chevronDown}</button>
                        <button class="adv-add-btn" style="border:1px solid var(--border-color); padding:2px 8px; color:currentColor;" onclick="AdvancedTimeline.changeZoom('${tableId}', 10)" title="${I18n.t('timeline_render.zoom_in')}">${Icons.zoomIn}</button>
                    </div>
                 </div>`;

        html += `<div class="adv-timeline-wrapper" style="display:flex; flex-direction:row; background:var(--bg-color); border:1px solid var(--border-color); overflow:hidden;" onmouseleave="AdvancedTimeline.hideLaneNav('${tableId}')">`;

        let headerMonths = '';
        let headerDays = '';
        let currDate = new Date(startDate);
        
        let hourSteps = [];
        if (dateCol.type === 'datetime') {
            if (colWidth >= 600) hourSteps = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
            else if (colWidth >= 300) hourSteps = [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22]; 
            else if (colWidth >= 150) hourSteps = [3, 6, 9, 12, 15, 18, 21];
            else if (colWidth >= 80) hourSteps = [6, 12, 18]; 
        }

        const todayTimestamp = new Date().setHours(0,0,0,0);

        while (currDate <= endDate) {
            let daysInMonth = new Date(currDate.getFullYear(), currDate.getMonth() + 1, 0).getDate();
            if (currDate.getTime() + (daysInMonth * dayMs) > endDate.getTime()) {
                daysInMonth = Math.round((endDate.getTime() - currDate.getTime()) / dayMs) + 1;
            }

            const monthName = currDate.toLocaleString(currentLocale, { month: 'long', year: 'numeric' }).toUpperCase();
            let printedMonthName = monthName;
            if(currDate.getDate() > 1 && currDate.getTime() === startDate.getTime()) {
               printedMonthName = currDate.toLocaleString(currentLocale, { month: 'long', year: 'numeric' }).toUpperCase();
            }

            headerMonths += `<div class="adv-timeline-month-block" style="width:${daysInMonth * colWidth}px;"><span style="position:sticky; left:10px;">${printedMonthName}</span></div>`;

            for (let d = 1; d <= daysInMonth; d++) {
                const isWeekend = currDate.getDay() === 0 || currDate.getDay() === 6;
                const isToday = currDate.getTime() === todayTimestamp;

                let subLabels = '';
                if (hourSteps.length > 0) {
                    hourSteps.forEach(h => {
                        const leftPct = (h / 24) * 100;
                        subLabels += `<span style="position:absolute; left:${leftPct}%; transform:translateX(-50%); font-size:0.55rem; color:var(--text-secondary); opacity:0.7; bottom:1px; line-height:1;">${String(h).padStart(2,'0')}</span>`;
                    });
                }

                // In caso di zoom compresso (Trimestre/Mese denso), evita sovrapposizioni visive saltando i giorni pari o minori
                let showDayNumber = true;
                if (colWidth < 8) {
                    showDayNumber = (d === 1 || d % 5 === 0);
                } else if (colWidth < 16) {
                    showDayNumber = (d === 1 || d % 2 === 0);
                }

                const hasHours = hourSteps.length > 0;
                const dayText = showDayNumber ? currDate.getDate() : '';
                const dayStr = isToday && colWidth >= 16 
                    ? `<span style="background:var(--accent-color); color:var(--accent-color-tx); border-radius:50%; width:${hasHours ? 16 : 20}px; height:${hasHours ? 16 : 20}px; font-size:${hasHours ? '0.7rem' : 'inherit'}; display:inline-flex; align-items:center; justify-content:center; margin-top:${hasHours ? 0 : 2}px;">${currDate.getDate()}</span>` 
                    : `<div style="padding-top:${hasHours ? 0 : 2}px; font-size:${colWidth < 20 ? '0.65rem' : (hasHours ? '0.72rem' : '0.75rem')}; line-height:${hasHours ? '1.1' : 'inherit'};">${dayText}</div>`;

                const dayLabelWrapperStyle = hasHours
                    ? `position:absolute; top:1px; left:50%; transform:translateX(-50%); font-weight:${isWeekend ? 'normal' : 'bold'}; color:${isToday ? 'var(--accent-color)' : 'var(--text-primary)'}; display:flex; justify-content:center;`
                    : `font-weight:${isWeekend ? 'normal' : 'bold'}; color:${isToday ? 'var(--accent-color)' : 'var(--text-primary)'}; display:flex; justify-content:center;`;

                headerDays += `<div class="adv-timeline-day-block" style="width:${colWidth}px; background:transparent; border-right:1px solid var(--border-color); position:relative;">
                                    <div style="${dayLabelWrapperStyle}">${dayStr}</div>
                                    ${subLabels}
                               </div>`;
                currDate.setDate(currDate.getDate() + 1);
            }
        }

        // Griglia verticale resa tramite singolo layer CSS gradient invece di totalDays nodi DOM
        const dayGrad = `repeating-linear-gradient(to right, transparent 0, transparent ${Math.max(1, colWidth - 1)}px, var(--border-color) ${Math.max(1, colWidth - 1)}px, var(--border-color) ${colWidth}px)`;
        let subGrad = '';
        if (dateCol.type === 'datetime') {
            if (colWidth >= 600) subGrad = `repeating-linear-gradient(to right, transparent, transparent calc(${colWidth / 24}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 24}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 24}px))`;
            else if (colWidth >= 300) subGrad = `repeating-linear-gradient(to right, transparent, transparent calc(${colWidth / 12}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 12}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 12}px))`;
            else if (colWidth >= 150) subGrad = `repeating-linear-gradient(to right, transparent, transparent calc(${colWidth / 8}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 8}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 8}px))`;
            else if (colWidth >= 80) subGrad = `repeating-linear-gradient(to right, transparent, transparent calc(${colWidth / 4}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 4}px - 1px), rgba(150,150,150,0.15) calc(${colWidth / 4}px))`;
        }
        const gridBgImage = subGrad ? `${dayGrad}, ${subGrad}` : dayGrad;

        let verticalLinesHTML = `<div style="position:absolute; top:60px; left:0; right:0; bottom:0; pointer-events:none; opacity:0.45; z-index:1; background-image:${gridBgImage};">`;
        // Indicatore verticale della data odierna (linea rossa)
        if (todayTimestamp >= startDate.getTime() && todayTimestamp <= endDate.getTime()) {
            const todayAbsolutePx = AdvancedTimeline._getPxFromDate(todayTimestamp, startDate.getTime(), colWidth);
            verticalLinesHTML += `<div style="position:absolute; left:${todayAbsolutePx}px; top:0; bottom:0; width:2px; background:var(--danger-color); opacity:1; z-index:10; pointer-events:none;" title="${I18n.t('calendar_view.today')}"></div>`;
        }
        verticalLinesHTML += `</div>`;
        
        let leftPanelHTML = '';
        let ganttAreaHTML = '';
        
        // -------------------------------------------------------------
        // CALCOLO DELLE COLONNE VISIBILI (Timeline)
        // -------------------------------------------------------------
        const viewId = 'timeline_' + dateColId;
        const hiddenList = state.viewConfig && state.viewConfig[viewId] ? state.viewConfig[viewId].hiddenCols : [];
        const visibleCols = state.columns.filter(c => !c.hidden && !hiddenList.includes(c.id));
        const titleCol = visibleCols.length > 0 ? visibleCols[0] : state.columns[0];
        const propCols = visibleCols.filter(c => c.id !== titleCol.id && c.id !== dateColId);
        const relationCols = state.columns.filter(c => c.type === 'relation' && (c.targetTableId === realTableId || c.targetTableId === tableId));

        // FUNZIONE INTERNA: Rendering delle singole attività (tooltip calcolato lazy su hover)
        const renderScheduledRows = () => {
            scheduledRows.forEach((r) => {
                
                // Risolve dinamicamente il titolo se è una pagina dedicata
                let tVal = r.virtualCells[titleCol.id] || I18n.t('editor.untitled');
                if (titleCol.type === 'record_note') {
                    const noteObj = typeof Store !== 'undefined' ? Store.getNote(tVal) : null;
                    if (noteObj) tVal = noteObj.title || I18n.t('editor.untitled');
                }
                tVal = String(tVal).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                
                const startPx = r._startPx;
                const widthPx = r._widthPx;
                const isIncompleteDate = r._isIncompleteDate;
                const isPointMilestone = r._isPointMilestone;

                const topPx = 60 + (r._lane * rowHeight) + 5;

                const { barColor, barBg } = AdvancedTable.resolveSelectBarColors(state, selectCol, r, 'var(--accent-color)', 'var(--accent-soft-border)');
                const textCol = 'var(--text-primary)';

                let barStyleOverrides = `border:1px solid ${barColor}; background:${barBg};`;
                if (isIncompleteDate) {
                    barStyleOverrides = `border:1.5px dashed ${barColor}; background-color:${barBg}; background-image:repeating-linear-gradient(-45deg, transparent, transparent 5px, rgba(128,128,128,0.14) 5px, rgba(128,128,128,0.14) 10px);`;
                } else if (isPointMilestone) {
                    barStyleOverrides = `border:1.5px solid ${barColor}; background:${barBg}; padding:0; justify-content:center; border-radius:8px;`;
                }

                const cursorStyle = isEdit ? 'cursor:grab;' : 'cursor:pointer;';
                const moveHandler = isEdit ? `onmousedown="AdvancedTimeline.startDrag(event, '${tableId}', '${r.id}', 'move')"` : '';
                
                // Maniglie esterne a cavallo dei bordi sui blocchi stretti per lasciare il centro sempre libero per grab e dblclick
                const isTinyBar = widthPx < 18;
                const handleBase = 'position:absolute; top:2px; bottom:2px; cursor:ew-resize; z-index:12; border-radius:2px;';
                const handleStyleLeft = isTinyBar
                    ? `${handleBase} left:-6px; width:6px;`
                    : (widthPx < 36 ? `${handleBase} left:-4px; width:7px;` : `${handleBase} left:-2px; width:9px;`);
                const handleStyleRight = isTinyBar
                    ? `${handleBase} right:-6px; width:6px;`
                    : (widthPx < 36 ? `${handleBase} right:-4px; width:7px;` : `${handleBase} right:-2px; width:9px;`);

                const leftHandle = isEdit ? `<div style="${handleStyleLeft}" onmouseenter="this.style.background='var(--accent-color)'; this.style.opacity='0.7';" onmouseleave="this.style.background=''; this.style.opacity='';" onmousedown="AdvancedTimeline.startDrag(event, '${tableId}', '${r.id}', 'start')"></div>` : '';
                const rightHandle = isEdit ? `<div style="${handleStyleRight}" onmouseenter="this.style.background='var(--accent-color)'; this.style.opacity='0.7';" onmouseleave="this.style.background=''; this.style.opacity='';" onmousedown="AdvancedTimeline.startDrag(event, '${tableId}', '${r.id}', 'end')"></div>` : '';

                const handleId = `link-handle-${tableId}-${r.id}`;
                const linkHandle = (isEdit) ? `
                    <span id="${handleId}" class="timeline-link-handle" title="${I18n.t('timeline_render.drag_to_connect')}" onmousedown="AdvancedTimeline.startLinkDrag(event, '${tableId}', '${r.id}')"
                         style="position:absolute; left:${startPx + widthPx + 5}px; top:${topPx + 13}px; transform:translateY(-50%); width:18px; height:18px; min-height:18px !important; padding:0 !important; display:flex; align-items:center; justify-content:flex-start; opacity:0; pointer-events:none; transition:opacity 0.2s, filter 0.2s; z-index:30; cursor:crosshair;"
                         onmouseenter="clearTimeout(this._hideTimer); this.style.opacity='1'; this.style.pointerEvents='auto'; const b=document.getElementById('bar-${tableId}-${r.id}'); if(b) b.style.filter='brightness(1.1)';"
                         onmouseleave="this._hideTimer = setTimeout(() => { this.style.opacity='0'; this.style.pointerEvents='none'; }, 120); const b=document.getElementById('bar-${tableId}-${r.id}'); if(b) b.style.filter='none';">
                         <span style="width:10px !important; min-width:10px !important; height:2px !important; min-height:2px !important; padding:0 !important; margin:0 !important; background:var(--text-secondary); flex-shrink:0; display:block;"></span>
                         <span style="width:8px !important; min-width:8px !important; height:8px !important; min-height:8px !important; padding:0 !important; margin:0 0 0 -1px !important; border:2px solid var(--text-secondary); border-radius:50%; background:var(--bg-color); box-sizing:border-box; flex-shrink:0; display:block;"></span>
                    </span>
                ` : '';

                const isActiveRecord = (typeof AdvancedTable !== 'undefined' && AdvancedTable.activeRecordId === r.id);
                const highlightStyle = isActiveRecord ? 'box-shadow: 0 0 0 2px var(--bg-color), 0 0 0 4px var(--accent-color); z-index: 20;' : 'z-index:5;';

                let textInsideBar = '';
                const isGroupedByTitle = isGrouped && state.timelineGroupBy === titleCol.id;

                if (isPointMilestone && widthPx < 30) {
                    textInsideBar = `<span style="color:${barColor}; font-size:0.65rem; line-height:1; pointer-events:none;">◆</span>`;
                } else if (!isGroupedByTitle && widthPx >= 30) {
                    const prefixDot = isIncompleteDate ? `<span style="color:${barColor}; margin-right:4px; font-size:0.7rem; flex-shrink:0;">◆</span>` : '';
                    textInsideBar = `${prefixDot}<span style="font-size:0.75rem; font-weight:bold; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; pointer-events:none;">${tVal}</span>`;
                }

                ganttAreaHTML += `
                    <div id="bar-${tableId}-${r.id}" class="adv-timeline-bar" style="position:absolute; top:${topPx}px; left:${startPx}px; width:${widthPx}px; ${barStyleOverrides} color:${textCol}; ${cursorStyle} ${highlightStyle} transition: filter 0.2s; overflow:visible;"
                         ondblclick="event.stopPropagation(); AdvancedTable.openRecordView('${tableId}', '${r.id}')"
                         ${moveHandler}
                         onmouseover="AdvancedTimeline.ensureBarTooltip(this, '${tableId}')"
                         onmouseenter="const h = document.getElementById('${handleId}'); if(h) { clearTimeout(h._hideTimer); h.style.opacity='0.85'; h.style.pointerEvents='auto'; }"
                         onmouseleave="const h = document.getElementById('${handleId}'); if(h) { h._hideTimer = setTimeout(() => { h.style.opacity='0'; h.style.pointerEvents='none'; }, 150); }"
                         data-row-id="${r.id}">
                        ${leftHandle}
                        ${textInsideBar}
                        ${rightHandle}
                    </div>
                    ${linkHandle}
                `;
            });
        };

        if (isGrouped) {
            const groupCol = activeGroupCol;
            if(!groupCol) return AdvancedTimeline.setGroupBy(tableId, null);

            let groupedRows = {};
            const noGroupLabel = I18n.t('timeline_render.no_group');
            scheduledRows.forEach(r => {
                let gVal = r.virtualCells[groupCol.id];
                if (groupCol.type === 'relation' || groupCol.type === 'relation_backlink') {
                    if (groupCol.type === 'relation_backlink' && (groupCol.backlinkDisplay === 'count' || groupCol.backlinkDisplay === 'property')) {
                        gVal = AdvancedTable.getFormatDisplayValue(groupCol, gVal, renderCache);
                    } else {
                        const details = AdvancedTable.resolveRelationDetails(groupCol, gVal, renderCache);
                        gVal = details.length > 0 ? details.map(d => d.name).filter(Boolean).join(', ') : noGroupLabel;
                    }
                } else if (groupCol.type === 'checkbox') {
                    gVal = gVal === true ? I18n.t('sidebar_filter.yes') : I18n.t('sidebar_filter.no');
                } else if (groupCol.type === 'multi-select') {
                    const vals = Array.isArray(gVal) ? [...gVal] : (gVal ? [gVal] : []);
                    vals.sort((a, b) => String(a).localeCompare(String(b), undefined, { numeric: true, sensitivity: 'base' }));
                    gVal = vals.join(', ');
                } else if (groupCol.type === 'formula' || groupCol.type === 'rollup') {
                    gVal = AdvancedTable.getFormatDisplayValue(groupCol, gVal, renderCache);
                } else if (Array.isArray(gVal)) {
                    gVal = gVal.join(', ');
                }
                
                gVal = String(gVal !== undefined && gVal !== null && String(gVal).trim() !== '' ? gVal : noGroupLabel).trim();
                if(!groupedRows[gVal]) groupedRows[gVal] = [];
                groupedRows[gVal].push(r);
            });

            const groupsConfig = [];

            for (const [gName, rowsInGroup] of Object.entries(groupedRows)) {
                rowsInGroup.sort((a, b) => a._timeStart - b._timeStart);
                const groupLaneCount = AdvancedTimeline._assignDependencyAwareLanes(rowsInGroup, totalLanesNeeded, laneGapPx, relationCols);
                const groupCount = Math.max(1, groupLaneCount);
                groupsConfig.push({ name: gName, rows: rowsInGroup, lanesCount: groupCount });
                totalLanesNeeded += groupCount;
            }

            leftPanelHTML = `
                <div style="width:${leftPanelWidth}px; flex-shrink:0; border-right:1px solid var(--border-color); background:var(--sidebar-bg); z-index:10; display:flex; flex-direction:column; overflow:hidden;">
                    <div style="height:60px; border-bottom:1px solid var(--border-color); background:var(--sidebar-bg); display:flex; align-items:center; padding:10px; font-weight:bold; font-size:0.8rem; color:var(--text-secondary); text-transform:uppercase;">
                        ${groupCol.name}
                    </div>
                    <div style="flex:1; overflow-y:hidden; overflow-x:hidden;" id="timeline-titles-${tableId}">
            `;
            
            ganttAreaHTML += `<div style="position:absolute; top:60px; left:0; right:0; bottom:0; z-index:2;">`;

            groupsConfig.forEach(grp => {
                const safeGrpName = String(grp.name).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                
                leftPanelHTML += `
                    <div style="height:${grp.lanesCount * rowHeight}px; border-bottom:1px solid var(--border-color); padding:10px; display:flex; align-items:flex-start; font-size:0.85rem; font-weight:bold; color:var(--text-primary); background:transparent;">
                        <span style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;" title="${safeGrpName.replace(/"/g, '&quot;')}">${safeGrpName}</span>
                    </div>
                `;

                for(let i=0; i<grp.lanesCount; i++) {
                    const clickHandler = isEdit ? `ondblclick="event.stopPropagation(); AdvancedTimeline.createRecord(event, '${tableId}', '${safeGrpName.replace(/'/g, "\\'")}')"` : '';
                    ganttAreaHTML += `<div ${clickHandler} style="width:100%; height:${rowHeight}px; border-bottom:1px solid var(--border-color); box-sizing:border-box; cursor:pointer;"></div>`;
                }
            });
            leftPanelHTML += `</div></div>`;
            ganttAreaHTML += `</div>`;

            renderScheduledRows();

        } else {
            const flatLaneCount = AdvancedTimeline._assignDependencyAwareLanes(scheduledRows, 0, laneGapPx, relationCols);
            totalLanesNeeded = Math.max(flatLaneCount, scheduledRows.length > 0 ? flatLaneCount : 1);
            const totalRowsForGrid = totalLanesNeeded;
            
            ganttAreaHTML += `<div style="position:absolute; top:60px; left:0; right:0; bottom:0; z-index:2;">`;
            for (let i = 0; i < totalRowsForGrid; i++) {
                const clickHandler = isEdit ? `ondblclick="event.stopPropagation(); AdvancedTimeline.createRecord(event, '${tableId}', null)"` : '';
                ganttAreaHTML += `<div ${clickHandler} style="width:100%; height:${rowHeight}px; border-bottom:1px solid var(--border-color); box-sizing:border-box; cursor:pointer;"></div>`;
            }
            ganttAreaHTML += `</div>`;

            renderScheduledRows();
        }

        // Indicizzazione O(1) delle corsie e delle righe per hover, tooltip lazy e navigazione rapida
        const lanesMap = new Map();
        const rowsById = new Map();
        for (let i = 0; i < scheduledRows.length; i++) {
            const r = scheduledRows[i];
            rowsById.set(r.id, r);
            let arr = lanesMap.get(r._lane);
            if (!arr) {
                arr = [];
                lanesMap.set(r._lane, arr);
            }
            arr.push(r);
        }

        // Dati salvati in memoria per consentire a navigazione, tooltip lazy e zoom puro di operare in O(1)
        AdvancedTimeline._timelineData[tableId] = {
            scheduledRows: scheduledRows,
            lanesMap: lanesMap,
            rowsById: rowsById,
            propCols: propCols,
            startDateMs: startDate.getTime(),
            colWidth: colWidth,
            rowHeight: rowHeight,
            totalLanes: totalLanesNeeded,
            titleCol: titleCol,
            dateColType: dateCol.type,
            _cachedViewRows: viewRows,
            _cachedUnscheduledRows: unscheduledRows,
            _cachedMinTime: minTime,
            _cachedMaxTime: maxTime,
            _cachedDateColId: dateColId,
            _cachedRowsRef: state.rows,
            _cachedRowsLen: state.rows.length
        };

        const arrowSvgLeft = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"><polyline points="15 18 9 12 15 6"></polyline></svg>`;
        const arrowSvgRight = `<svg viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" fill="none"><polyline points="9 18 15 12 9 6"></polyline></svg>`;

        const actualTimelineHeight = Math.max(totalLanesNeeded * rowHeight, rowHeight);

        html += leftPanelHTML;
        html += `<div class="adv-scroll-container" style="flex:1; overflow-x:auto; overflow-y:auto; position:relative; background:var(--bg-color);" id="timeline-scroll-${tableId}" data-start-date="${startDate.getTime()}" onmousedown="AdvancedTimeline.startPan(event)" onmousemove="AdvancedTimeline.handleLaneHover(event, '${tableId}')" ondragover="AdvancedTimeline.onDragOverGrid(event)" ondrop="AdvancedTimeline.onDropUnscheduled(event, '${tableId}')" onscroll="const t = document.getElementById('timeline-titles-${tableId}'); if(t) t.scrollTop = this.scrollTop; AdvancedTimeline.updateLaneNav('${tableId}');">`;
        html += `<div style="width:${timelineWidth}px; position:relative; min-height:${actualTimelineHeight + 72}px;">`;
        html += `<div class="adv-timeline-header-sticky"><div style="display:flex; height:30px;">${headerMonths}</div><div style="display:flex; height:30px;">${headerDays}</div></div>`;
        html += verticalLinesHTML;
        
        // Elementi Fluttuanti di Navigazione Corsia
        html += `<button id="timeline-nav-prev-${tableId}" class="adv-timeline-nav-arrow" style="display:none;" title="${I18n.t('timeline_render.prev_task_out_of_view')}">${arrowSvgLeft}</button>`;
        html += `<button id="timeline-nav-next-${tableId}" class="adv-timeline-nav-arrow" style="display:none;" title="${I18n.t('timeline_render.next_task_out_of_view')}">${arrowSvgRight}</button>`;

        if (relationCols.length > 0 || isEdit) {
            let svgPaths = '';
            
            if (relationCols.length > 0) {
                let taskCoords = {};
                const boxesByLane = new Map();
                scheduledRows.forEach(r => {
                    const topPx = 60 + (r._lane * rowHeight) + 18; 

                    taskCoords[r.id] = {
                        left: r._startPx,
                        right: r._startPx + r._widthPx,
                        yCenter: topPx, 
                        startTime: r._timeStart,
                        endTime: r._timeEnd
                    };

                    let laneArr = boxesByLane.get(r._lane);
                    if (!laneArr) {
                        laneArr = [];
                        boxesByLane.set(r._lane, laneArr);
                    }
                    laneArr.push({
                        id: r.id,
                        left: r._startPx - 2,
                        right: r._startPx + r._widthPx + 2,
                        top: topPx - 14,
                        bottom: topPx + 14
                    });
                });

                boxesByLane.forEach(arr => arr.sort((a, b) => a.left - b.left));

                const edges = [];
                scheduledRows.forEach(r => {
                    relationCols.forEach(relCol => {
                        let relatedIds = r.virtualCells[relCol.id];
                        if (!relatedIds) return;
                        if (!Array.isArray(relatedIds)) relatedIds = [relatedIds];

                        relatedIds.forEach(targetId => {
                            if (taskCoords[targetId] && taskCoords[r.id]) {
                                const pParent = taskCoords[targetId];
                                const pChild = taskCoords[r.id];
                                const span = Math.abs(pChild.left - pParent.right) + Math.abs(pChild.yCenter - pParent.yCenter);
                                edges.push({ parentId: targetId, childId: r.id, pParent, pChild, span });
                            }
                        });
                    });
                });

                // Posiziona prima i collegamenti più brevi e diretti, poi instrada i più lunghi attorno ad essi
                edges.sort((a, b) => a.span - b.span);

                const placedSegments = [];
                const useDirectFallback = edges.length > 300;
                edges.forEach(({ parentId, childId, pParent, pChild }, eIdx) => {
                    const isConflict = pChild.startTime < pParent.endTime;
                    const strokeColor = isConflict ? 'var(--danger-color)' : 'var(--text-secondary)';
                    const markerId = isConflict ? `arrowhead-danger-${tableId}` : `arrowhead-${tableId}`;
                    const strokeWidth = isConflict ? '2' : '1.5';
                    const opacity = isConflict ? '0.9' : '0.6';

                    const d = (useDirectFallback && eIdx >= 300)
                        ? AdvancedTimeline._drawRoundedOrthogonalPath(pParent.right, pParent.yCenter, pChild.left, pChild.yCenter, isConflict, true)
                        : AdvancedTimeline._selectBestOrthogonalRoute(
                            parentId, childId, pParent, pChild, isConflict,
                            boxesByLane, placedSegments, rowHeight, totalLanesNeeded
                        );

                    svgPaths += `<path d="${d}" fill="transparent" stroke="${strokeColor}" stroke-width="${strokeWidth}" opacity="${opacity}" marker-end="url(#${markerId})"/>`;
                });
            }

            html += `
            <svg id="timeline-svg-${tableId}" style="position:absolute; top:0; left:0; width:100%; height:100%; pointer-events:none; z-index:4;">
                <defs>
                    <marker id="arrowhead-${tableId}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                        <polygon points="0 0, 6 3, 0 6" fill="var(--text-secondary)" opacity="0.8" />
                    </marker>
                    <marker id="arrowhead-danger-${tableId}" markerWidth="6" markerHeight="6" refX="5" refY="3" orient="auto">
                        <polygon points="0 0, 6 3, 0 6" fill="var(--danger-color)" opacity="0.9" />
                    </marker>
                </defs>
                ${svgPaths}
            </svg>`;
        }

        html += ganttAreaHTML;

        html += `</div></div></div>`; 

        if (unscheduledRows.length > 0) {
            const unscheduledLimit = (AdvancedTimeline._unscheduledExpanded && AdvancedTimeline._unscheduledExpanded[tableId])
                ? unscheduledRows.length
                : 50;
            const visibleUnscheduled = unscheduledRows.slice(0, unscheduledLimit);
            const remainingUnscheduled = unscheduledRows.length - visibleUnscheduled.length;

            html += `<div style="margin-top:10px; font-size:0.8rem; color:var(--text-secondary); padding: 5px;">
                        <b><span style="display:inline-flex; align-items:center; gap:5px;">${Icons.alertTriangle} ${I18n.t('timeline_render.unscheduled_records', { count: unscheduledRows.length })}</b></span> 
                        ${visibleUnscheduled.map(r => {
                            let tTitle = r.virtualCells[titleCol.id] || I18n.t('editor.untitled');
                            if (titleCol.type === 'record_note') {
                                const noteObj = typeof Store !== 'undefined' ? Store.getNote(tTitle) : null;
                                if (noteObj) tTitle = noteObj.title || I18n.t('editor.untitled');
                            }
                            tTitle = String(tTitle).replace(/</g, '&lt;').replace(/>/g, '&gt;');
                            
                            return `<span draggable="${isEdit ? 'true' : 'false'}" 
                                  ${isEdit ? `ondragstart="AdvancedCalendar.onDragStart(event, '${tableId}', '${r.id}')" ondragend="AdvancedCalendar.onDragEnd(event)"` : ''}
                                  style="cursor:${isEdit ? 'grab' : 'pointer'}; color:var(--accent-color); margin-right:8px; display:inline-block;" 
                                  onclick="AdvancedTable.openRecordView('${tableId}', '${r.id}')">
                                ${tTitle}
                            </span>`;
                        }).join('')}
                        ${remainingUnscheduled > 0 ? `<button class="adv-add-btn" style="padding:1px 6px; font-size:0.75rem; margin-left:4px;" onclick="AdvancedTimeline.showAllUnscheduled('${tableId}')">${I18n.t('timeline_render.show_all_unscheduled', { count: remainingUnscheduled })}</button>` : ''}
                     </div>`;
        }

        bodyContainer.innerHTML = html;

        const scrollArea = document.getElementById(`timeline-scroll-${tableId}`);
        if (scrollArea) {
            const applyInitialTodayScroll = () => {
                if (!document.body.contains(scrollArea)) return;
                const today = new Date().getTime();
                if (today >= startDate.getTime() && today <= endDate.getTime()) {
                    const todayPx = AdvancedTimeline._getPxFromDate(today, startDate.getTime(), colWidth);
                    scrollArea.scrollLeft = Math.max(0, todayPx - (scrollArea.clientWidth * 0.2));
                } else {
                    let firstTask = Infinity;
                    for (let i = 0; i < scheduledRows.length; i++) {
                        if (scheduledRows[i]._timeStart < firstTask) firstTask = scheduledRows[i]._timeStart;
                    }
                    if (firstTask !== Infinity) {
                        const firstPx = AdvancedTimeline._getPxFromDate(firstTask, startDate.getTime(), colWidth);
                        scrollArea.scrollLeft = Math.max(0, firstPx - 50);
                    }
                }
            };

            if (AdvancedTimeline.preservedCenterMs !== undefined) {
                const centerPx = AdvancedTimeline._getPxFromDate(AdvancedTimeline.preservedCenterMs, startDate.getTime(), colWidth);
                scrollArea.scrollLeft = Math.max(0, centerPx - (scrollArea.clientWidth / 2));
                AdvancedTimeline.preservedCenterMs = undefined;
            } else if (prevScrollX !== undefined) {
                scrollArea.scrollLeft = prevScrollX;
            } else {
                applyInitialTodayScroll();
                if (scrollArea.clientWidth === 0) {
                    requestAnimationFrame(applyInitialTodayScroll);
                }
            }
        }
    }
});