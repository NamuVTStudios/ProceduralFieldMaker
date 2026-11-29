/*
    NoiseBrush.js
    Herramienta de escultura dinámica mediante ruido fractal 2D y Perlin 3D.
    La presión de Pointer Events modula la amplitud. Todos los recorridos son planos.
*/
const NOISE_BRUSH_DEFAULTS = {
    radius: 4,
    frequency: 0.15,
    baseAmplitude: 1,
    resistanceThreshold: 0.2,
    selectedMaterialId: 3,
    defaultPressureFallback: 0.5,
};
class NoiseBrush extends Tools {
    constructor(appManager) {
        super(appManager);
        this.name = 'NoiseBrush';
        this.label = 'Noise Brush';
        Object.assign(this, NOISE_BRUSH_DEFAULTS);
        this.isDrawing = false;
        this.noiseGenerator = null;
        this.noiseSeed = null;
        this.offsetCache = new Map();
    }
    onPointerDown(event, worldCoords) {
        if (!worldCoords) return;
        this.beginToolStroke('Pincel de ruido');
        this.isDrawing = true;
        this.applyBrush(event, worldCoords);
    }
    onPointerMove(event, worldCoords) {
        if (!this.isDrawing) return;
        this.applyBrush(event, worldCoords);
    }
    onPointerUp() {
        this.isDrawing = false;
        this.endToolStroke();
    }
    applyBrush(event, coords) {
        if (!this.prepareMaterialLayer(this.selectedMaterialId)) return;
        const context = this._createBrushContext(event, coords);
        if (!context) return;
        this._processBrushContext(context);
    }
    _createBrushContext(event, coords) {
        const mapData = this.getEditableMapData();
        if (!mapData || !coords) return null;
        const amplitude = this.baseAmplitude * this._resolvePressure(event);
        return { mapData, center: this._normalizeCoordinates(coords), amplitude };
    }
    _processBrushContext(context) {
        const dirtyContext = this._applyByProjectMode(context.mapData, context.center, context.amplitude);
        if (!dirtyContext || dirtyContext.changedCount === 0) return;
        this.commitToolChanges(false, dirtyContext.dirtyChunks ?? null);
        this._refreshAfterNoise(dirtyContext);
    }
    _resolvePressure(event) {
        return this.resolveInputPressure(event);
    }
    _normalizeCoordinates(coords) {
        return {
            x: Math.floor(coords.x),
            y: Math.floor(coords.y),
            z: Math.floor(coords.z ?? 0),
        };
    }
    _applyByProjectMode(mapData, center, amplitude) {
        if (this.appManager.mode === '2d') return this._apply2D(mapData, center.x, center.y, amplitude);
        return this._apply3D(mapData, center.x, center.y, center.z, amplitude);
    }
    _apply2D(mapData, centerX, centerY, amplitude) {
        const context = this._create2DContext(mapData, centerX, centerY, amplitude);
        this._scan2DRows(context);
        return context;
    }
    _create2DContext(mapData, centerX, centerY, amplitude) {
        return {
            mapData, centerX, centerY, amplitude,
            radius: Math.ceil(this.radius),
            offsets: this._getBrushOffsets(false),
            noise: this._getNoiseGenerator(mapData),
            changedCount: 0,
        };
    }
    _scan2DRows(context) {
        for (const offset of context.offsets) this._process2DOffset(context, offset);
    }
    _process2DOffset(context, offset) {
        const targetX = context.centerX + offset.x;
        const targetY = context.centerY + offset.y;
        if (!this._isInside2DMap(context.mapData, targetX, targetY)) return;
        this._inject2DMaterial(context, targetX, targetY);
    }
    _isInside2DBrush(dx, dy) {
        return dx * dx + dy * dy <= this.radius * this.radius;
    }
    _isInside2DMap(mapData, x, y) {
        return x >= 0 && x < mapData.width && y >= 0 && y < mapData.height;
    }
    _inject2DMaterial(context, x, y) {
        const noiseValue = context.noise.fbm2D(x * this.frequency, y * this.frequency, 3) * context.amplitude;
        if (noiseValue <= this.resistanceThreshold)
            return;
        if (getCell2D(context.mapData, x, y) === this.selectedMaterialId)
            return;
        setCell2D(context.mapData, x, y, this.selectedMaterialId);
        context.changedCount += 1;
    }
    _apply3D(mapData, centerX, centerY, centerZ, amplitude) {
        const context = this._create3DContext(mapData, centerX, centerY, centerZ, amplitude);
        this._scan3DDepth(context);
        return context;
    }
    _create3DContext(mapData, centerX, centerY, centerZ, amplitude) {
        return {
            mapData,
            centerX,
            centerY,
            centerZ,
            amplitude,
            radius: Math.ceil(this.radius),
            radiusSquared: this.radius * this.radius,
            offsets: this._getBrushOffsets(true),
            noise: this._getNoiseGenerator(mapData),
            chunkSize: mapData.chunkSize || 16,
            dirtyChunks: new Set(),
            changedCount: 0,
        };
    }
    _scan3DDepth(context) {
        for (const offset of context.offsets)
            this._process3DOffset(context, offset);
    }
    _process3DOffset(context, offset) {
        const target = this._get3DTarget(context, offset);
        if (!this._isInside3DMap(context.mapData, target))
            return;
        this._inject3DMaterial(context, target);
    }
    _isInside3DBrush(dx, dy, dz, radiusSquared) {
        return dx * dx + dy * dy + dz * dz <= radiusSquared;
    }
    _get3DTarget(context, offset) {
        return {
            x: context.centerX + offset.x,
            y: context.centerY + offset.y,
            z: context.centerZ + offset.z,
        };
    }
    _isInside3DMap(mapData, target) {
        return target.x >= 0 && target.x < mapData.sizeX &&
            target.y >= 0 && target.y < mapData.sizeY &&
            target.z >= 0 && target.z < mapData.sizeZ;
    }
    _inject3DMaterial(context, target) {
        const noiseValue = context.noise.perlin3D(target.x * this.frequency, target.y * this.frequency, target.z * this.frequency) * context.amplitude;
        if (noiseValue <= this.resistanceThreshold)
            return;
        if (getVoxel3D(context.mapData, target.x, target.y, target.z) === this.selectedMaterialId)
            return;
        setVoxel3D(context.mapData, target.x, target.y, target.z, this.selectedMaterialId);
        context.changedCount += 1;
        this._markDirtyChunk(context, target);
    }
    _getNoiseGenerator(mapData) {
        if (!this.noiseGenerator || this.noiseSeed !== mapData.seed) {
            this.noiseGenerator = new NoiseGenerator(mapData.seedHash);
            this.noiseSeed = mapData.seed;
        }
        return this.noiseGenerator;
    }
    _getBrushOffsets(is3D) {
        const key = `${is3D ? '3d' : '2d'}:${this.radius}`;
        if (this.offsetCache.has(key))
            return this.offsetCache.get(key);
        const offsets = this._buildBrushOffsets(is3D);
        this._storeBrushOffsets(key, offsets);
        return offsets;
    }
    _storeBrushOffsets(key, offsets) {
        if (this.offsetCache.size >= 8) {
            const oldestKey = this.offsetCache.keys().next().value;
            this.offsetCache.delete(oldestKey);
        }
        this.offsetCache.set(key, offsets);
    }
    _buildBrushOffsets(is3D) {
        const radius = Math.max(1, Number(this.radius) || 1);
        const limit = Math.ceil(radius);
        const offsets = [];
        for (let dz = is3D ? -limit : 0; dz <= (is3D ? limit : 0); dz++) {
            for (let dy = -limit; dy <= limit; dy++) {
                for (let dx = -limit; dx <= limit; dx++) {
                    if (!this._isOffsetInsideBrush(dx, dy, dz, radius, is3D))
                        continue;
                    offsets.push({ x: dx, y: dy, z: dz });
                }
            }
        }
        return offsets;
    }
    _isOffsetInsideBrush(dx, dy, dz, radius, is3D) {
        const distanceSquared = dx * dx + dy * dy + (is3D ? dz * dz : 0);
        return distanceSquared <= radius * radius;
    }
    _markDirtyChunk(context, target) {
        const chunkX = Math.floor(target.x / context.chunkSize);
        const chunkY = Math.floor(target.y / context.chunkSize);
        const chunkZ = Math.floor(target.z / context.chunkSize);
        context.dirtyChunks.add(`${chunkX},${chunkY},${chunkZ}`);
    }
    _refreshAfterNoise(context) {
        if (this.appManager.mode === '2d')
            return this.requestFullRender();
        this._rebuildDirtyChunks(context);
    }
    _rebuildDirtyChunks(context) {
        if (!context)
            return;
        const renderer = this._get3DRenderer();
        if (!renderer || typeof renderer.rebuildChunk !== 'function')
            return;
        for (const key of context.dirtyChunks) {
            this._rebuildChunkFromKey(renderer, this.appManager.mapData, key);
        }
    }
    _get3DRenderer() {
        if (this.appManager.renderer)
            return this.appManager.renderer;
        return this.appManager.objects.find(object => typeof object.rebuildChunk === 'function') || null;
    }
    _rebuildChunkFromKey(renderer, mapData, key) {
        const [chunkX, chunkY, chunkZ] = key.split(/[, _]/).map(Number);
        renderer.rebuildChunk(mapData, chunkX, chunkY, chunkZ);
    }
}