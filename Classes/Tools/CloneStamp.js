/** Tampón de clonación 2D/3D con origen fijado mediante Alt + clic. */
class CloneStamp extends Tools {
    constructor(appManager) {
        super(appManager);
        this.name = 'CloneStamp';
        this.label = 'Clone Stamp';
        this.radius = 4;
        this.source = null;
        this.sourceSnapshot = null;
        this.strokeTargetOrigin = null;
        this.lastTarget = null;
        this.isDrawing = false;
        this.strokeChanged = false;
        this.pendingDirtyChunks = new Set();
    }
    onPointerDown(event, coordinates) {
        if (!coordinates) return;
        if (event?.altKey) return this._setSource(coordinates);
        if (!this._hasSource()) return this._notifyMissingSource();
        this._startCloneStroke(coordinates);
    }
    onPointerMove(event, coordinates) {
        if (!this.isDrawing || !coordinates) return;
        const target = this._normalizePoint(coordinates);
        this._stampSegment(this.lastTarget, target);
        this.lastTarget = target;
    }
    onPointerUp() {
        this.isDrawing = false;
        this.strokeTargetOrigin = null;
        this.lastTarget = null;
        this._commitPendingCloneChanges();
        this.endToolStroke();
    }
    _setSource(coordinates) {
        const mapData = this.getEditableMapData();
        const buffer = this._getMapBuffer(mapData);
        if (!buffer) return this._notifyMissingMap();
        this.source = this._normalizePoint(coordinates);
        this.sourceSnapshot = buffer.slice();
        this._notifySourceCaptured();
    }
    _startCloneStroke(coordinates) {
        this.isDrawing = true;
        this.strokeTargetOrigin = this._normalizePoint(coordinates);
        this.lastTarget = this.strokeTargetOrigin;
        this.beginToolStroke('Tampón de clonación');
        this._stampAt(this.lastTarget);
        this._commitPendingCloneChanges();
    }
    _stampSegment(start, end) {
        const steps = this._getSegmentSteps(start, end);
        for (let step = 1; step <= steps; step++) {
            this._stampInterpolatedPoint(start, end, step / steps);
        }
        this._commitPendingCloneChanges();
    }
    _getSegmentSteps(start, end) {
        const dx = end.x - start.x;
        const dy = end.y - start.y;
        const dz = end.z - start.z;
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        return Math.max(1, Math.ceil(distance / Math.max(1, this.radius * 0.4)));
    }
    _stampInterpolatedPoint(start, end, amount) {
        const target = {
            x: Math.round(start.x + (end.x - start.x) * amount),
            y: Math.round(start.y + (end.y - start.y) * amount),
            z: Math.round(start.z + (end.z - start.z) * amount),
        };
        this._stampAt(target);
    }
    _stampAt(target) {
        const mapData = this.getEditableMapData();
        if (!mapData) return;
        const sourceCenter = this._getRelativeSourceCenter(target);
        const result = this.appManager.destructionEngine.applyCloneStampFromSnapshot(mapData, this.sourceSnapshot, sourceCenter, target, this.radius);
        if (result.changedCount === 0) return;
        this.strokeChanged = true;
        this._mergeDirtyChunks(result.dirtyChunks);
    }
    _mergeDirtyChunks(chunks) {
        if (!(chunks instanceof Set)) return;
        for (const key of chunks) this.pendingDirtyChunks.add(key);
    }
    _commitPendingCloneChanges() {
        if (!this.strokeChanged) return;
        const dirtyChunks = this.pendingDirtyChunks.size ? this.pendingDirtyChunks : null;
        this.commitToolChanges(true, dirtyChunks);
        this.strokeChanged = false;
        this.pendingDirtyChunks.clear();
    }
    _getRelativeSourceCenter(target) {
        return {
            x: this.source.x + target.x - this.strokeTargetOrigin.x,
            y: this.source.y + target.y - this.strokeTargetOrigin.y,
            z: this.source.z + target.z - this.strokeTargetOrigin.z,
        };
    }
    _getMapBuffer(mapData) {
        if (!mapData) return null;
        return mapData.sizeX ? mapData.voxels : mapData.cells;
    }
    _hasSource() {
        return Boolean(this.source && this.sourceSnapshot);
    }
    _normalizePoint(coordinates) {
        return {
            x: Math.floor(coordinates.x),
            y: Math.floor(coordinates.y),
            z: Math.floor(coordinates.z ?? 0),
        };
    }
    _notifySourceCaptured() {
        this.appManager.ui?.refreshNavigationGuide?.();
    }
    _notifyMissingSource() {
        this.appManager.ui?.showToolMessage?.('Tampón de clonación: mantené Alt y hacé clic para elegir el origen.');
    }
    _notifyMissingMap() {
        this.appManager.ui?.showToolMessage?.('No hay una capa activa para tomar como origen.');
    }
    getHelpLines() {
        if (!this._hasSource()) return ['Alt + clic: elegir el origen de clonación', 'Clic y arrastrar: copiar desde el origen', 'El origen se mantiene fijo durante el trazo'];
        return [`Origen: X ${this.source.x}, Y ${this.source.y}, Z ${this.source.z}`, 'Clic y arrastrar: clonar con desplazamiento relativo', 'Alt + clic: elegir otro origen'];
    }
    onDeactivate() {
        super.onDeactivate();
        this.isDrawing = false;
    }
}