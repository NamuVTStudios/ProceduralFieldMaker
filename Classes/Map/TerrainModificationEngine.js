/**
 * TerrainModificationEngine.js
 * Submotor de edición y deformación procedural de terreno.
 * Refactorizado bajo la regla estricta de un máximo de 3 subtareas por método.
 */
class TerrainModificationEngine {
    constructor(appManager) {
        this.appManager = appManager;
        this.materialLookupCache = new WeakMap();
    }
    _getMaterial(mapData, materialId) {
        return this._getMaterialLookup(mapData).get(materialId) ?? null;
    }
    _getMaterialLookup(mapData) {
        const materials = mapData.materials || [];
        const cached = this.materialLookupCache.get(mapData);
        if (cached && cached.source === materials)
            return cached.lookup;
        const lookup = new Map(materials.map(material => [material.id, material]));
        this.materialLookupCache.set(mapData, { source: materials, lookup });
        return lookup;
    }
    _isMapData3D(mapData) {
        return 'sizeX' in mapData;
    }
    _getNoise(mapData) {
        this._ensureNoiseSynchronized(mapData);
        return this._noise;
    }
    _ensureNoiseSynchronized(mapData) {
        if (this._needsNewNoise(mapData)) {
            this._createNoiseForMap(mapData);
        }
    }
    _needsNewNoise(mapData) {
        return !this._noise || this._noiseSeed !== mapData.seed;
    }
    _createNoiseForMap(mapData) {
        this._noise = new NoiseGenerator(mapData.seed);
        this._noiseSeed = mapData.seed;
    }
    _getMaterialAt(mapData, x, y, z) {
        const materialId = this._getMaterialIdAt(mapData, x, y, z);
        return this._getMaterial(mapData, materialId);
    }
    _getMaterialIdAt(mapData, x, y, z) {
        if (this._isMapData3D(mapData))
            return getVoxel3D(mapData, x, y, z);
        return getCell2D(mapData, x, y);
    }
    _setMaterialAt(mapData, x, y, z, materialId) {
        this._writeMaterialData(mapData, x, y, z, materialId);
    }
    _writeMaterialData(mapData, x, y, z, materialId) {
        if (this._isMapData3D(mapData)) {
            setVoxel3D(mapData, x, y, z, materialId);
        }
        else {
            setCell2D(mapData, x, y, materialId);
        }
    }
    /** Destruye celdas/voxels que no resistan la energía de impacto. */
    applyEraser(mapData, center, radius, impactEnergy) {
        const affectedRegion = this._computeBoundingBox(mapData, center, radius);
        const execution = { anyDestroyed: false };
        this._forEachCellInRadius(mapData, center, radius, (x, y, z) => {
            this._executeErasePipeline(mapData, x, y, z, impactEnergy, execution);
        }, false);
        return { affectedRegion, anyDestroyed: execution.anyDestroyed };
    }
    _executeErasePipeline(mapData, x, y, z, energy, execution) {
        if (this._eraseMaterialAt(mapData, x, y, z, energy)) {
            execution.anyDestroyed = true;
        }
    }
    _eraseMaterialAt(mapData, x, y, z, impactEnergy) {
        const material = this._getMaterialAt(mapData, x, y, z);
        if (!this._canEraseMaterial(material, impactEnergy))
            return false;
        this._setMaterialAt(mapData, x, y, z, AIR_MATERIAL_ID);
        return true;
    }
    _canEraseMaterial(material, impactEnergy) {
        if (!material || !material.destructible)
            return false;
        return impactEnergy >= material.hardness;
    }
    /** Deposita material únicamente sobre celdas/voxels vacíos. */
    applyBrush(mapData, center, radius, materialId) {
        const affectedRegion = this._computeBoundingBox(mapData, center, radius);
        const execution = { changedCount: 0, dirtyChunks: new Set(), is3D: this._isMapData3D(mapData) };
        this._forEachCellInRadius(mapData, center, radius, (x, y, z) => {
            this._recordBrushCellChange(mapData, x, y, z, materialId, execution);
        }, false);
        return {
            affectedRegion,
            changedCount: execution.changedCount,
            dirtyChunks: execution.is3D ? execution.dirtyChunks : null,
        };
    }
    _fillEmptyCell(mapData, x, y, z, materialId) {
        if (this._getMaterialIdAt(mapData, x, y, z) !== AIR_MATERIAL_ID)
            return false;
        this._setMaterialAt(mapData, x, y, z, materialId);
        return true;
    }
    _recordBrushCellChange(mapData, x, y, z, materialId, execution) {
        if (!this._fillEmptyCell(mapData, x, y, z, materialId))
            return;
        execution.changedCount += 1;
        if (execution.is3D)
            this._addBrushDirtyChunk(mapData, x, y, z, execution.dirtyChunks);
    }
    _addBrushDirtyChunk(mapData, x, y, z, dirtyChunks) {
        const chunkSize = mapData.chunkSize || 16;
        const key = `${Math.floor(x / chunkSize)},${Math.floor(y / chunkSize)},${Math.floor(z / chunkSize)}`;
        dirtyChunks.add(key);
    }
    /** Deposita material en las celdas vacías según ruido y presión del lápiz. */
    applyNoiseBrush(mapData, center, radius, materialId, noiseOptions) {
        const operation = this._createNoiseBrushOperation(mapData, center, radius, noiseOptions);
        this._forEachCellInRadius(mapData, center, radius, (x, y, z) => {
            this._applyNoiseBrushCell(mapData, x, y, z, materialId, operation.context);
        }, false);
        return { affectedRegion: operation.affectedRegion };
    }
    _createNoiseBrushOperation(mapData, center, radius, noiseOptions) {
        return {
            context: this._createNoiseBrushContext(mapData, noiseOptions),
            affectedRegion: this._computeBoundingBox(mapData, center, radius),
        };
    }
    _createNoiseBrushContext(mapData, noiseOptions) {
        const pressure = noiseOptions.pressure > 0 ? noiseOptions.pressure : 0.5;
        return {
            frequency: noiseOptions.frequency,
            modulatedAmplitude: noiseOptions.baseAmplitude * pressure,
            resistanceThreshold: noiseOptions.resistanceThreshold,
            noise: noiseOptions.noise ?? this._getNoise(mapData),
            is3D: this._isMapData3D(mapData),
        };
    }
    _applyNoiseBrushCell(mapData, x, y, z, materialId, context) {
        if (this._getMaterialIdAt(mapData, x, y, z) !== AIR_MATERIAL_ID)
            return;
        if (!this._isNoiseBrushCellSelected(x, y, z, context))
            return;
        this._setMaterialAt(mapData, x, y, z, materialId);
    }
    _isNoiseBrushCellSelected(x, y, z, context) {
        const sample = this._sampleNoiseAt(x, y, z, context);
        const noiseValue = sample * context.modulatedAmplitude;
        return noiseValue > context.resistanceThreshold;
    }
    _sampleNoiseAt(x, y, z, context) {
        const sX = x * context.frequency;
        const sY = y * context.frequency;
        return this._evaluateDimensionNoise(sX, sY, z, context);
    }
    _evaluateDimensionNoise(sX, sY, z, context) {
        if (context.is3D) {
            return context.noise.perlin3D(sX, sY, z * context.frequency);
        }
        return context.noise.perlin2D(sX, sY);
    }
    /** Clona un pincel desde una instantánea inmutable de una capa, en 2D o 3D. */
    applyCloneStampFromSnapshot(mapData, sourceSnapshot, sourceCenter, targetCenter, radius) {
        const context = this._createCloneStampContext(mapData, sourceSnapshot, sourceCenter, targetCenter, radius);
        if (!context)
            return { changedCount: 0, dirtyChunks: null };
        this._applyCloneStampVolume(context);
        return this._createCloneStampResult(context);
    }
    /** Compatibilidad con llamadas anteriores del tampón 2D. */
    applyCloneStamp(mapData, source, target, radius) {
        const buffer = this._getEditableBuffer(mapData);
        return this.applyCloneStampFromSnapshot(mapData, buffer.slice(), source, target, radius);
    }
    _createCloneStampContext(mapData, sourceSnapshot, sourceCenter, targetCenter, radius) {
        if (!mapData || !sourceCenter || !targetCenter)
            return null;
        const is3D = this._isMapData3D(mapData);
        const buffer = this._getEditableBuffer(mapData);
        if (!buffer || !sourceSnapshot || sourceSnapshot.length !== buffer.length)
            return null;
        const normalizedRadius = Math.max(1, Math.ceil(Number(radius) || 1));
        return {
            mapData,
            buffer,
            sourceSnapshot,
            sourceCenter,
            targetCenter,
            radius: normalizedRadius,
            radiusSquared: normalizedRadius * normalizedRadius,
            is3D,
            changedCount: 0,
            dirtyChunks: new Set(),
        };
    }
    _getEditableBuffer(mapData) {
        return this._isMapData3D(mapData) ? mapData?.voxels : mapData?.cells;
    }
    _applyCloneStampVolume(context) {
        const radius = context.radius;
        const minZ = context.is3D ? -radius : 0;
        const maxZ = context.is3D ? radius : 0;
        for (let dz = minZ; dz <= maxZ; dz++) {
            this._applyCloneStampPlane(context, dz);
        }
    }
    _applyCloneStampPlane(context, dz) {
        for (let dy = -context.radius; dy <= context.radius; dy++) {
            this._applyCloneStampRowFromSnapshot(context, dy, dz);
        }
    }
    _applyCloneStampRowFromSnapshot(context, dy, dz) {
        for (let dx = -context.radius; dx <= context.radius; dx++) {
            this._applyCloneStampCellFromSnapshot(context, dx, dy, dz);
        }
    }
    _applyCloneStampCellFromSnapshot(context, dx, dy, dz) {
        if (dx * dx + dy * dy + dz * dz > context.radiusSquared)
            return;
        const destination = this._getCloneStampPoint(context.targetCenter, dx, dy, dz);
        const source = this._getCloneStampPoint(context.sourceCenter, dx, dy, dz);
        if (!this._isCloneStampPointInBounds(context.mapData, destination, context.is3D))
            return;
        if (!this._isCloneStampPointInBounds(context.mapData, source, context.is3D))
            return;
        this._copyCloneStampValue(context, source, destination);
    }
    _getCloneStampPoint(center, dx, dy, dz) {
        return { x: center.x + dx, y: center.y + dy, z: (center.z || 0) + dz };
    }
    _isCloneStampPointInBounds(mapData, point, is3D) {
        const maxX = is3D ? mapData.sizeX : mapData.width;
        const maxY = is3D ? mapData.sizeY : mapData.height;
        const maxZ = is3D ? mapData.sizeZ : 1;
        return point.x >= 0 && point.x < maxX && point.y >= 0 && point.y < maxY && point.z >= 0 && point.z < maxZ;
    }
    _copyCloneStampValue(context, source, destination) {
        const sourceIndex = this._getCloneStampIndex(context.mapData, source, context.is3D);
        const targetIndex = this._getCloneStampIndex(context.mapData, destination, context.is3D);
        const value = context.sourceSnapshot[sourceIndex];
        if (context.buffer[targetIndex] === value)
            return;
        context.buffer[targetIndex] = value;
        context.changedCount += 1;
        if (context.is3D)
            this._addCloneStampDirtyChunk(context, destination);
    }
    _getCloneStampIndex(mapData, point, is3D) {
        if (!is3D)
            return point.y * mapData.width + point.x;
        return (point.y * mapData.sizeZ + point.z) * mapData.sizeX + point.x;
    }
    _addCloneStampDirtyChunk(context, point) {
        const chunkSize = context.mapData.chunkSize || 16;
        const chunk = {
            x: Math.floor(point.x / chunkSize),
            y: Math.floor(point.y / chunkSize),
            z: Math.floor(point.z / chunkSize),
        };
        this._addCloneStampChunk(context, chunk, chunkSize);
        this._addCloneStampBoundaryNeighbors(context, point, chunk, chunkSize);
    }
    _addCloneStampBoundaryNeighbors(context, point, chunk, chunkSize) {
        if (point.x % chunkSize === 0)
            this._addCloneStampChunk(context, { ...chunk, x: chunk.x - 1 }, chunkSize);
        if (point.x % chunkSize === chunkSize - 1)
            this._addCloneStampChunk(context, { ...chunk, x: chunk.x + 1 }, chunkSize);
        if (point.y % chunkSize === 0)
            this._addCloneStampChunk(context, { ...chunk, y: chunk.y - 1 }, chunkSize);
        if (point.y % chunkSize === chunkSize - 1)
            this._addCloneStampChunk(context, { ...chunk, y: chunk.y + 1 }, chunkSize);
        if (point.z % chunkSize === 0)
            this._addCloneStampChunk(context, { ...chunk, z: chunk.z - 1 }, chunkSize);
        if (point.z % chunkSize === chunkSize - 1)
            this._addCloneStampChunk(context, { ...chunk, z: chunk.z + 1 }, chunkSize);
    }
    _addCloneStampChunk(context, chunk, chunkSize) {
        const limits = {
            x: Math.ceil(context.mapData.sizeX / chunkSize),
            y: Math.ceil(context.mapData.sizeY / chunkSize),
            z: Math.ceil(context.mapData.sizeZ / chunkSize),
        };
        if (chunk.x < 0 || chunk.y < 0 || chunk.z < 0)
            return;
        if (chunk.x >= limits.x || chunk.y >= limits.y || chunk.z >= limits.z)
            return;
        context.dirtyChunks.add(`${chunk.x},${chunk.y},${chunk.z}`);
    }
    _createCloneStampResult(context) {
        return {
            changedCount: context.changedCount,
            dirtyChunks: context.is3D ? context.dirtyChunks : null,
            affectedRegion: this._computeBoundingBox(context.mapData, context.targetCenter, context.radius),
        };
    }
    /** Calcula la bounding box del área de edición, recortada a los límites del mapa. */
    _computeBoundingBox(mapData, center, radius, margin = 4) {
        const bounds = this._getMapBounds(mapData);
        return {
            minX: Math.max(0, Math.floor(center.x - radius - margin)),
            maxX: Math.min(bounds.maxX, Math.ceil(center.x + radius + margin)),
            minY: Math.max(0, Math.floor(center.y - radius - margin)),
            maxY: Math.min(bounds.maxY, Math.ceil(center.y + radius + margin)),
            minZ: bounds.is3D ? Math.max(0, Math.floor((center.z ?? 0) - radius - margin)) : 0,
            maxZ: bounds.is3D ? Math.min(bounds.maxZ, Math.ceil((center.z ?? 0) + radius + margin)) : 0,
        };
    }
    _getMapBounds(mapData) {
        const is3D = this._isMapData3D(mapData);
        return {
            is3D,
            maxX: (is3D ? mapData.sizeX : mapData.width) - 1,
            maxY: (is3D ? mapData.sizeY : mapData.height) - 1,
            maxZ: is3D ? mapData.sizeZ - 1 : 0,
        };
    }
    /** Itera las celdas/vóxeles alcanzados por un radio. */
    forEachCellInRadius(mapData, center, radius, callback, includeDistanceRatio = true) {
        this._forEachCellInRadius(mapData, center, radius, callback, includeDistanceRatio);
    }
    /** Itera una esfera/círculo y calcula la distancia solo cuando se solicita. */
    _forEachCellInRadius(mapData, center, radius, callback, includeDistanceRatio = false) {
        const region = this._computeBoundingBox(mapData, center, radius, 0);
        const context = { center, radius, radiusSq: radius * radius, is3D: this._isMapData3D(mapData), callback, includeDistanceRatio };
        this._loopRadiusPlanes(region, context);
    }
    /** Itera una cápsula con proyección de segmento precomputada. */
    forEachCellInCapsule(mapData, start, end, radius, callback, includeDistanceRatio = true) {
        const bounds = this._computeSegmentBounds(mapData, start, end, radius);
        const context = this._createCapsuleContext(start, end, radius, mapData, callback, includeDistanceRatio);
        this._loopRadiusPlanes(bounds, { center: start, radius, radiusSq: Infinity, is3D: context.is3D, callback: (x, y, z) => this._processCapsuleCell(x, y, z, context) });
    }
    _createCapsuleContext(start, end, radius, mapData, callback, includeDistanceRatio) {
        const deltaX = end.x - start.x;
        const deltaY = end.y - start.y;
        const deltaZ = this._isMapData3D(mapData) ? (end.z ?? 0) - (start.z ?? 0) : 0;
        return {
            startX: start.x, startY: start.y, startZ: start.z ?? 0,
            deltaX, deltaY, deltaZ,
            lengthSquared: deltaX * deltaX + deltaY * deltaY + deltaZ * deltaZ,
            radius, radiusSquared: radius * radius,
            is3D: this._isMapData3D(mapData), callback, includeDistanceRatio,
        };
    }
    _computeSegmentBounds(mapData, start, end, radius) {
        const bounds = this._getMapBounds(mapData);
        return {
            minX: Math.max(0, Math.floor(Math.min(start.x, end.x) - radius)),
            maxX: Math.min(bounds.maxX, Math.ceil(Math.max(start.x, end.x) + radius)),
            minY: Math.max(0, Math.floor(Math.min(start.y, end.y) - radius)),
            maxY: Math.min(bounds.maxY, Math.ceil(Math.max(start.y, end.y) + radius)),
            minZ: bounds.is3D ? Math.max(0, Math.floor(Math.min(start.z ?? 0, end.z ?? 0) - radius)) : 0,
            maxZ: bounds.is3D ? Math.min(bounds.maxZ, Math.ceil(Math.max(start.z ?? 0, end.z ?? 0) + radius)) : 0,
        };
    }
    _processCapsuleCell(x, y, z, context) {
        const distanceSquared = this._getSegmentDistanceSquared(x, y, z, context);
        if (distanceSquared > context.radiusSquared)
            return;
        const ratio = context.includeDistanceRatio
            ? Math.sqrt(distanceSquared) / Math.max(context.radius, 0.0001)
            : 0;
        context.callback(x, y, z, ratio);
    }
    _getSegmentDistanceSquared(x, y, z, context) {
        const projection = this._getSegmentProjection(x, y, z, context);
        const dx = x - (context.startX + context.deltaX * projection);
        const dy = y - (context.startY + context.deltaY * projection);
        const dz = context.is3D ? z - (context.startZ + context.deltaZ * projection) : 0;
        return dx * dx + dy * dy + dz * dz;
    }
    _getSegmentProjection(x, y, z, context) {
        if (context.lengthSquared === 0)
            return 0;
        const dot = this._getSegmentDotProduct(x, y, z, context);
        return Math.max(0, Math.min(1, dot / context.lengthSquared));
    }
    _getSegmentDotProduct(x, y, z, context) {
        const dx = x - context.startX;
        const dy = y - context.startY;
        const dz = context.is3D ? z - context.startZ : 0;
        return dx * context.deltaX + dy * context.deltaY + dz * context.deltaZ;
    }
    _loopRadiusPlanes(region, context) {
        for (let z = region.minZ; z <= region.maxZ; z++) {
            this._forEachRadiusPlane(region, z, context);
        }
    }
    _forEachRadiusPlane(region, z, context) {
        for (let y = region.minY; y <= region.maxY; y++) {
            this._forEachRadiusRow(region, y, z, context);
        }
    }
    _forEachRadiusRow(region, y, z, context) {
        for (let x = region.minX; x <= region.maxX; x++) {
            this._processRadiusCell(x, y, z, context);
        }
    }
    _processRadiusCell(x, y, z, context) {
        const distanceSquared = this._getDistanceSquared(x, y, z, context);
        if (distanceSquared > context.radiusSq)
            return;
        const distanceRatio = context.includeDistanceRatio
            ? Math.sqrt(distanceSquared) / Math.max(context.radius, 0.0001)
            : 0;
        context.callback(x, y, z, distanceRatio);
    }
    _getDistanceSquared(x, y, z, context) {
        const dx = x - context.center.x;
        const dy = y - context.center.y;
        const dz = context.is3D ? z - (context.center.z ?? 0) : 0;
        return dx * dx + dy * dy + dz * dz;
    }
}
