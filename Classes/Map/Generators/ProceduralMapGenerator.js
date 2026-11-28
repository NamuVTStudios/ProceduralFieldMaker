

/**
 * ProceduralMapGenerator.js
 * Coordina la generación procedural de mapas 2D.
 */
class ProceduralMapGenerator {

    /**
     * Genera un mapa según la perspectiva seleccionada.
     */
    static generate2D(mapData, options = {}) {
        if (!mapData || !mapData.cells) {
            throw new TypeError("MapData2D inválido.");
        }

        const view = options.view ?? 'side';
        options = { ...options, preset: this._normalizePreset(options.preset, '2d', view) };
        const palette = this._createMaterialPalette(mapData, options);
        options = this._attachGenerationPalette(options, palette);
        mapData.generation = this._createGenerationMetadata(options, palette, '2d', mapData.seed);
        const noise = new NoiseGenerator(mapData.seed);

        if (view === "top") {
            this._generateTopDown(mapData, noise, options);
        } else if (view === "side") {
            this._generateSide(mapData, noise, options);
        } else {
            throw new Error(`Perspectiva desconocida: ${view}`);
        }

        return mapData;
    }

    static _createMaterialPalette(mapData, options) {
        const selectedIds = this._getSelectedMaterialIds(mapData, options);
        this._validateMaterialSelection(options, selectedIds);
        return this._buildMaterialPalette(selectedIds);
    }

    static getRecommendedMaterialIds(preset = 'continent') {
        const palettes = {
            continent: [1, 2, 3, 4, 5],
            mountains: [2, 3, 5, 6, 7],
            islands: [1, 2, 3, 4, 5],
            archipelago: [1, 2, 3, 4, 5],
            desert: [1, 2, 3, 7],
            snowy: [2, 3, 5, 6, 7],
            caverns: [2, 3, 7],
        };
        return (palettes[preset] || palettes.continent).slice();
    }

    static _getSelectedMaterialIds(mapData, options) {
        const availableIds = (mapData.materials || []).map(material => material.id);
        const requestedIds = Array.isArray(options.materialIds)
            ? options.materialIds
            : this.getRecommendedMaterialIds(options.preset);
        const selectedIds = new Set(requestedIds.map(Number));
        return availableIds.filter(id => selectedIds.has(id));
    }

    static _validateMaterialSelection(options, selectedIds) {
        if (!Array.isArray(options.materialIds)) return;
        if (selectedIds.length === 0) {
            throw new Error('Seleccioná al menos un material para generar el terreno.');
        }
        if (!selectedIds.some(materialId => materialId !== 4)) {
            throw new Error('Seleccioná al menos un material sólido además del agua.');
        }
    }

   
static _buildMaterialPalette(ids) {
    const terrainIds = ids.filter(id => id !== 4);
    const roleIds = terrainIds.length ? terrainIds : ids;

    return {
        selectedIds: ids.slice(),

        sand: this._resolvePaletteRole(roleIds, 1, 0),
        earth: this._resolvePaletteRole(roleIds, 2, Math.floor((roleIds.length - 1) / 2)),
        rock: this._resolvePaletteRole(roleIds, 3, roleIds.length - 1),

        water: ids.includes(4) ? 4 : null,

        grass: ids.includes(5) ? 5 : null,
        snow: ids.includes(6) ? 6 : null,
        darkRock: ids.includes(7) ? 7 : null,
    };
}

    static _resolvePaletteRole(ids, preferredId, fallbackIndex) {
        if (ids.includes(preferredId)) return preferredId;
        return ids[Math.max(0, Math.min(ids.length - 1, fallbackIndex))] ?? 1;
    }

    static _attachGenerationPalette(options, palette) {
        return { ...options, materialPalette: palette };
    }

    static _createGenerationMetadata(options, palette, mode, seed) {
        return {
            seed,
            mode,
            view: mode === '2d' ? options.view || 'side' : 'volume',
            materialIds: palette.selectedIds.slice(),
            voronoi: Boolean(options.voronoi),
            voronoiCellSize: this._getVoronoiCellSize(options),
            voronoiBlend: this._getVoronoiBlend(options),
            waterLevelRatio: this._getWaterLevelRatio(options, mode),
            caves: options.caves === true || options.preset === 'caverns',
            preset: options.preset || 'continent',
        };
    }

    static _getWaterLevelRatio(options, _mode) {
        const defaultValue = 0.65;
        const value = Number(options.waterLevelRatio ?? defaultValue);
        return Math.max(0.05, Math.min(0.95, Number.isFinite(value) ? value : defaultValue));
    }

    static _normalizePreset(preset, mode, view) {
        const value = String(preset || 'continent').toLowerCase();
        const supported = new Set(['continent', 'mountains', 'islands', 'archipelago', 'desert', 'snowy', 'caverns']);
        if (!supported.has(value)) return 'continent';
        if (['islands', 'archipelago'].includes(value) && mode === '2d' && view !== 'top') {
            throw new Error('Los presets de islas están disponibles en 2D superior y 3D.');
        }
        return value;
    }

    static _createPresetContext(mapData, options = {}, is3D = false) {
        const width = is3D ? mapData.sizeX : mapData.width;
        const depth = is3D ? mapData.sizeZ : mapData.height;
        const preset = options.preset || 'continent';
        return {
            preset,
            width,
            depth,
            islandCenters: this._createIslandCenters(width, depth, mapData.seedHash, preset),
            waterEnabled: options.materialPalette?.water !== null && options.materialPalette?.water !== undefined,
        };
    }

    static _createIslandCenters(width, depth, seedHash, preset) {
        if (!['islands', 'archipelago'].includes(preset)) return [];
        const random = this._createPresetRandom(seedHash, preset);
        const count = preset === 'islands' ? 5 : 13;
        const centers = [];
        const orbitX = width * (preset === 'islands' ? 0.22 : 0.34);
        const orbitZ = depth * (preset === 'islands' ? 0.20 : 0.30);
        const radiusX = width * (preset === 'islands' ? 0.155 : 0.075);
        const radiusZ = depth * (preset === 'islands' ? 0.19 : 0.11);
        for (let index = 0; index < count; index++) {
            centers.push(this._createIslandCenter(index, count, width, depth, orbitX, orbitZ, radiusX, radiusZ, random));
        }
        return centers;
    }

    static _createIslandCenter(index, count, width, depth, orbitX, orbitZ, radiusX, radiusZ, random) {
        const angle = (Math.PI * 2 * index / count) + (random() - 0.5) * 0.38;
        const centerX = width * 0.5 + Math.cos(angle) * orbitX * (0.72 + random() * 0.55);
        const centerZ = depth * 0.5 + Math.sin(angle) * orbitZ * (0.72 + random() * 0.55);
        return {
            x: Math.max(radiusX, Math.min(width - radiusX, centerX)),
            z: Math.max(radiusZ, Math.min(depth - radiusZ, centerZ)),
            radiusX: radiusX * (0.78 + random() * 0.46),
            radiusZ: radiusZ * (0.78 + random() * 0.46),
        };
    }

    static _createPresetRandom(seedHash, preset) {
        let state = (Number(seedHash) ^ (preset === 'archipelago' ? 0x6a09e667 : 0xbb67ae85)) >>> 0;
        return () => {
            state = (state + 0x6D2B79F5) >>> 0;
            let value = state;
            value = Math.imul(value ^ (value >>> 15), value | 1);
            value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
            return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
        };
    }

    static _sampleIslandLandness(x, z, context, noise, frequency) {
        let best = -Infinity;
        for (const center of context.islandCenters) {
            const dx = (x - center.x) / center.radiusX;
            const dz = (z - center.z) / center.radiusZ;
            best = Math.max(best, 1 - Math.sqrt(dx * dx + dz * dz));
        }
        const coastline = noise.fbm2D(x * frequency * 2.7 + 19.3, z * frequency * 2.7 - 11.7) * 0.13;
        return best + coastline;
    }

    static _getPresetElevation(noise, x, z, frequency, preset) {
        const base = this._normalizeNoise(noise.fbm2D(x * frequency, z * frequency));
        if (preset === 'mountains' || preset === 'snowy') {
            const ridge = 1 - Math.abs(noise.perlin2D(x * frequency * 1.9 + 8.4, z * frequency * 1.9 - 3.1));
            return Math.max(0, Math.min(1, base * 0.42 + ridge * 0.58));
        }
        if (preset === 'desert') {
            const dune = this._normalizeNoise(noise.perlin2D(x * frequency * 0.65, z * frequency * 0.42));
            return base * 0.35 + dune * 0.65;
        }
        return base;
    }

    /**
     * Genera un mapa visto desde arriba.
     */
    static _generateTopDown(mapData, noise, options = {}) {
        const context = this._createTopDownContext(mapData, noise, options);
        this._generateTopDownRows(mapData, noise, context);
    }

    static _createTopDownContext(mapData, noise, options) {
        const presetContext = this._createPresetContext(mapData, options, false);
        return {
            frequency: options.frequency ?? 0.035,
            voronoi: this._createOptionalVoronoi(mapData, options),
            voronoiBlend: this._getVoronoiBlend(options),
            cellSize: this._getVoronoiCellSize(options),
            palette: options.materialPalette,
            presetContext,
        };
    }

    static _generateTopDownRows(mapData, noise, context) {
        for (let y = 0; y < mapData.height; y++) this._generateTopDownRow(mapData, noise, y, context);
    }

    static _generateTopDownRow(mapData, noise, y, context) {
        for (let x = 0; x < mapData.width; x++) this._generateTopDownCell(mapData, noise, x, y, context);
    }

    static _generateTopDownCell(mapData, noise, x, y, context) {
        const baseValue = this._getPresetElevation(noise, x, y, context.frequency, context.presetContext.preset);
        const voronoiValue = this._sampleVoronoi(context.voronoi, x, y, context.cellSize);
        const blended = context.voronoi
            ? baseValue * (1 - context.voronoiBlend) + voronoiValue * context.voronoiBlend
            : baseValue;
        const materialId = this._resolveTopDownPresetMaterial(x, y, blended, noise, context);
        setCell2D(mapData, x, y, materialId);
    }

    static _resolveTopDownPresetMaterial(x, y, value, noise, context) {
        const preset = context.presetContext.preset;
        if (['islands', 'archipelago'].includes(preset)) {
            return this._resolveIslandTopDownMaterial(x, y, value, noise, context);
        }
        return this._getTopDownMaterial(value, context.palette, preset);
    }

    static _resolveIslandTopDownMaterial(x, y, value, noise, context) {
        const landness = this._sampleIslandLandness(
            x, y, context.presetContext, noise, context.frequency
        );
        if (landness < 0.02) return context.palette.water ?? AIR_MATERIAL_ID;
        if (landness < 0.18) return context.palette.sand ?? context.palette.earth;
        const elevation = Math.max(0, Math.min(1, value * 0.58 + landness * 0.42));
        return this._getTopDownMaterial(elevation, context.palette, 'mountains');
    }

    static _createOptionalVoronoi(mapData, options = {}) {
        if (!this._isVoronoiEnabled(options)) return null;
        return new VoronoiGenerator(mapData.seed);
    }

    static _isVoronoiEnabled(options) {
        if (typeof options.voronoi === 'boolean') return options.voronoi;
        return Number(options.voronoiBlend) > 0;
    }

    static _getVoronoiBlend(options) {
        if (options.voronoi === false) return 0;
        const defaultBlend = options.voronoi === true ? 0.35 : 0;
        const value = Number(options.voronoiBlend ?? defaultBlend);
        return Math.max(0, Math.min(1, Number.isFinite(value) ? value : defaultBlend));
    }

    static _getVoronoiCellSize(options) {
        const value = Number(options.voronoiCellSize);
        return Number.isFinite(value) ? Math.max(2, value) : 16;
    }

    static _sampleVoronoi(generator, x, z, cellSize) {
        if (!generator) return 0.5;
        return generator.getValue2D(x, z, cellSize);
    }

    static _getVoronoiSurfaceValue(generator, x, z, cellSize, blend) {
        const regionValue = this._sampleVoronoi(generator, x, z, cellSize);
        return 0.5 * (1 - blend) + regionValue * blend;
    }

  static _getSurfaceMaterial(isLowland, regionValue, palette, surfaceNoiseValue = regionValue, preset = 'continent') {
        const value = Math.max(0, Math.min(0.999999, surfaceNoiseValue));
        if (isLowland) return palette.sand ?? palette.earth ?? palette.rock;
        if (preset === 'desert') return this._getDesertSurfaceMaterial(value, palette);
        if (preset === 'snowy' && palette.snow !== null) return value > 0.68 ? palette.snow : (palette.grass ?? palette.earth);
        if (value > 0.83 && palette.snow !== null) return palette.snow;
        if (value > 0.73 && palette.darkRock !== null) return palette.darkRock;
        if (value > 0.62) return palette.rock;
        if (value > 0.30) return palette.grass ?? palette.earth;
        return palette.sand ?? palette.earth;
    }

    static _getDesertSurfaceMaterial(value, palette) {
        if (value > 0.68 && palette.darkRock !== null) return palette.darkRock;
        if (value > 0.56) return palette.rock;
        if (value > 0.42) return palette.earth;
        return palette.sand;
    }

    static _getTopDownMaterial(value, palette, preset = 'continent') {
        const normalized = Math.max(0, Math.min(0.999999, value));
        if (preset === 'desert') return this._getDesertTopMaterial(normalized, palette);
        if (preset === 'snowy') return this._getSnowyTopMaterial(normalized, palette);
        if (['mountains', 'islands', 'archipelago'].includes(preset)) {
            return this._getMountainTopMaterial(normalized, palette);
        }
        return this._getContinentTopMaterial(normalized, palette);
    }

    static _getDesertTopMaterial(value, palette) {
        if (value > 0.68 && palette.darkRock !== null) return palette.darkRock;
        if (value > 0.57) return palette.rock;
        if (value > 0.43) return palette.earth;
        return palette.sand;
    }

    static _getSnowyTopMaterial(value, palette) {
        if (value > 0.77 && palette.snow !== null) return palette.snow;
        if (value > 0.68 && palette.darkRock !== null) return palette.darkRock;
        if (value > 0.56) return palette.rock;
        if (value > 0.43) return palette.grass ?? palette.earth;
        return palette.sand ?? palette.earth;
    }

    static _getMountainTopMaterial(value, palette) {
        if (value > 0.83 && palette.snow !== null) return palette.snow;
        if (value > 0.74 && palette.darkRock !== null) return palette.darkRock;
        if (value > 0.65) return palette.rock;
        if (value > 0.50) return palette.grass ?? palette.earth;
        return palette.sand ?? palette.earth;
    }

    static _getContinentTopMaterial(value, palette) {
        if (value < 0.30 && palette.water !== null) return palette.water;
        if (value < 0.42) return palette.sand;
        if (value < 0.56) return palette.grass ?? palette.earth;
        if (value < 0.65) return palette.rock;
        if (value < 0.71 && palette.darkRock !== null) return palette.darkRock;
        if (palette.snow !== null) return palette.snow;
        return palette.rock;
    }


    /**
     * Genera un terreno visto lateralmente.
     */
   
static _generateSide(mapData, noise, options) {
    const frequency = options.frequency ?? 0.035;
    const preset = options.preset || 'continent';
    const surfaceYs = new Int32Array(mapData.width);
    const surfaceValues = new Float32Array(mapData.width);

    const voronoi = this._createOptionalVoronoi(mapData, options);
    const blend = this._getVoronoiBlend(options);
    const cellSize = this._getVoronoiCellSize(options);

    const waterLine = Math.floor(
        mapData.height * (1 - this._getWaterLevelRatio(options, '2d'))
    );

    let minNoise = Infinity;
    let maxNoise = -Infinity;

    // Primera pasada: obtener los valores reales del ruido.
    for (let x = 0; x < mapData.width; x++) {
        const value = noise.fbm2D(x * frequency + 13.7, 7.31);

        surfaceValues[x] = value;
        minNoise = Math.min(minNoise, value);
        maxNoise = Math.max(maxNoise, value);
    }

    // Segunda pasada: asignar los materiales.
    for (let x = 0; x < mapData.width; x++) {
        const heightNoise = this._getPresetElevation(noise, x, 0, frequency, preset);
        const surfaceY = this._getSurfaceY(heightNoise * 2 - 1, mapData.height, preset);

        const region = this._getVoronoiSurfaceValue(
            voronoi, x, 0, cellSize, blend
        );

        const surfaceNoise = this._normalizeNoiseRange(
            surfaceValues[x],
            minNoise,
            maxNoise
        );

        const voronoiValue = this._sampleVoronoi(
            voronoi, x, 0, cellSize
        );

        const surfaceDistribution = voronoi
            ? surfaceNoise * (1 - blend) + voronoiValue * blend
            : surfaceNoise;

        surfaceYs[x] = surfaceY;

        this._fillTerrainColumn(
            mapData,
            x,
            surfaceY,
            region,
            Boolean(voronoi),
            options.materialPalette,
            waterLine,
            surfaceDistribution,
            preset
        );
    }

    if (options.caves === true || options.preset === 'caverns') {
        this._carveSideCaves(
            mapData,
            surfaceYs,
            options.caveOptions ?? {}
        );
    }
}

    /**
     * Calcula la altura de la superficie.
     */
    static _getSurfaceY(noiseValue, mapHeight, preset = 'continent') {
        const normalized = this._normalizeNoise(noiseValue);
        if (preset === 'mountains' || preset === 'snowy') {
            return Math.floor(mapHeight * (0.08 + Math.pow(normalized, 0.72) * 0.57));
        }
        if (preset === 'desert') {
            return Math.floor(mapHeight * (0.28 + normalized * 0.18));
        }
        return Math.floor(mapHeight * (0.20 + normalized * 0.25));
    }



    /**
     * Rellena una columna con diferentes materiales.
     */
    
static _fillTerrainColumn(
    mapData,
    x,
    surfaceY,
    regionValue = 0.5,
    useVoronoi = false,
    palette,
    waterLine,
    surfaceDistributionValue = regionValue,
    preset = 'continent'
) {
    const surfaceMaterial = (useVoronoi || preset !== 'continent' || palette.grass !== null || palette.snow !== null)
        ? this._getSurfaceMaterial(false, regionValue, palette, surfaceDistributionValue, preset)
        : palette.sand;

    this._fillTerrainDepth(
        mapData,
        x,
        surfaceY,
        surfaceMaterial,
        palette
    );

    this._fillSideWater(
        mapData,
        x,
        surfaceY,
        waterLine,
        palette
    );
}

    static _fillSideWater(mapData, x, surfaceY, waterLine, palette) {
        if (palette.water === null || surfaceY <= waterLine) return;
        this._fillSideWaterColumn(mapData, x, surfaceY, waterLine, palette.water);
    }

    static _fillSideWaterColumn(mapData, x, surfaceY, waterLine, waterMaterialId) {
        for (let y = waterLine; y < surfaceY; y++) {
            setCell2D(mapData, x, y, waterMaterialId);
        }
    }

    static _fillTerrainDepth(mapData, x, surfaceY, surfaceMaterial, palette) {
        for (let y = surfaceY; y < mapData.height; y++) {
            const depth = y - surfaceY;
            const materialId = this._getDepthMaterial(depth, surfaceMaterial, mapData.height, palette);
            setCell2D(mapData, x, y, materialId);
        }
    }


static _getDepthMaterial(
    depth,
    surfaceMaterial,
    mapHeight,
    palette,
    earthDepth = mapHeight * 0.15,
    surfaceThickness = 2
) {
    if (depth < surfaceThickness) {
        return surfaceMaterial;
    }

    if (depth < earthDepth) {
        return palette.earth;
    }

    if (
        palette.darkRock !== null &&
        depth >= mapHeight * 0.50
    ) {
        return palette.darkRock;
    }

    return palette.rock;
}

    /**
     * Genera y aplica las cavernas.
     */
    static _carveSideCaves(mapData, surfaceYs, caveOptions) {
        const mask = CellularAutomata.generateCaveMask2D(
            mapData.width,
            mapData.height,
            mapData.seedHash,
            caveOptions
        );

        for (let y = 0; y < mapData.height; y++) {
            for (let x = 0; x < mapData.width; x++) {
                const index = y * mapData.width + x;
                const belowSurface = y > surfaceYs[x] + 6;

                if (belowSurface && mask[index] === 0) {
                    setCell2D(mapData, x, y, AIR_MATERIAL_ID);
                }
            }
        }
    }

    /**
     * Convierte el ruido a un rango entre 0 y 1.
     */
    static _normalizeNoise(value) {
        return Math.max(0, Math.min(1, (value + 1) / 2));
    }

    static _normalizeNoiseRange(value, min, max) {
    if (max <= min) return 0.5;

    return Math.max(
        0,
        Math.min(0.999999, (value - min) / (max - min))
    );
}


    /**
     * Genera un terreno procedural tridimensional.
     */
    static generate3D(mapData, options = {}) {
        if (!mapData || !mapData.voxels) {
            throw new TypeError("MapData3D inválido.");
        }

        options = { ...options, preset: this._normalizePreset(options.preset, '3d', null) };
        const palette = this._createMaterialPalette(mapData, options);
        options = this._attachGenerationPalette(options, palette);
        mapData.generation = this._createGenerationMetadata(options, palette, '3d', mapData.seed);
        const noise = new NoiseGenerator(mapData.seed);

        // Limpiamos el volumen antes de generar.
        mapData.voxels.fill(AIR_MATERIAL_ID);

        const heightmap = this._generate3DHeightmap(
            mapData,
            noise,
            options
        );

        // Convertimos el mapa de alturas en un volumen sólido.
        applyHeightmapToMapData3D(mapData, heightmap, 3);
        this._apply3DMaterials(mapData, heightmap, options, noise);
        this._generateOptionalCaves(mapData, noise, heightmap, options);
        return mapData;
    }

    static _generateOptionalCaves(mapData, noise, heightmap, options) {
        if (options.caves !== true && options.preset !== 'caverns') return;
        this._carve3DCaves(mapData, noise, heightmap, options.caveOptions ?? {});
    }

    /**
     * Calcula la altura de cada columna del terreno.
     */
    static _generate3DHeightmap(mapData, noise, options) {
        const context = this._create3DHeightmapContext(mapData, options);
        const heightmap = new Uint16Array(mapData.sizeX * mapData.sizeZ);
        for (let z = 0; z < mapData.sizeZ; z++) this._generate3DHeightmapRow(mapData, noise, options, context, heightmap, z);
        return heightmap;
    }

    static _create3DHeightmapContext(mapData, options) {
        const presetContext = this._createPresetContext(mapData, options, true);
        return {
            frequency: options.frequency ?? 0.045,
            minHeight: Math.max(1, Math.floor(mapData.sizeY * (options.minHeightRatio ?? 0.20))),
            maxHeight: Math.min(mapData.sizeY, Math.floor(mapData.sizeY * (options.maxHeightRatio ?? 0.85))),
            waterLevel: options.materialPalette?.water === null
                ? 0
                : Math.floor(mapData.sizeY * this._getWaterLevelRatio(options, '3d')),
            presetContext,
        };
    }

    static _generate3DHeightmapRow(mapData, noise, options, context, heightmap, z) {
        for (let x = 0; x < mapData.sizeX; x++) {
            const index = z * mapData.sizeX + x;
            heightmap[index] = this._calculate3DHeight(mapData, noise, x, z, context);
        }
    }

    static _calculate3DHeight(mapData, noise, x, z, context) {
        const preset = context.presetContext.preset;
        const elevation = this._getPresetElevation(noise, x, z, context.frequency, preset);
        if (preset === 'islands' || preset === 'archipelago') {
            return this._calculateIslandHeight(mapData, noise, x, z, elevation, context);
        }
        const curve = this._applyPresetHeightCurve(elevation, preset);
        return this._clampHeight(context.minHeight + curve * (context.maxHeight - context.minHeight), mapData.sizeY);
    }

    static _calculateIslandHeight(mapData, noise, x, z, elevation, context) {
        const landness = this._sampleIslandLandness(x, z, context.presetContext, noise, context.frequency);
        if (landness <= 0.02) return this._getIslandSeaFloorHeight(mapData, x, z, elevation, context);
        const islandRise = Math.max(0.04, Math.min(1, landness));
        const baseHeight = context.waterLevel || 0;
        const rise = mapData.sizeY * (0.08 + islandRise * 0.52 + elevation * 0.12);
        return this._clampHeight(baseHeight + rise, mapData.sizeY);
    }

    static _getIslandSeaFloorHeight(mapData, x, z, elevation, context) {
        if (!context.presetContext.waterEnabled) return 0;
        const depth = mapData.sizeY * (0.08 + elevation * 0.08);
        return Math.max(1, Math.floor(context.waterLevel - depth));
    }

    static _applyPresetHeightCurve(value, preset) {
        if (preset === 'mountains' || preset === 'snowy') return Math.pow(value, 0.78);
        if (preset === 'desert') return 0.35 + value * 0.34;
        return value;
    }

    static _clampHeight(value, maximum) {
        return Math.max(1, Math.min(maximum, Math.round(value)));
    }

    /**
     * Distribuye los materiales y genera las zonas de agua.
     */
   
static _apply3DMaterials(mapData, heightmap, options, noise) {
    const palette = options.materialPalette;
    const voronoi = this._createOptionalVoronoi(mapData, options);
    const voronoiBlend = this._getVoronoiBlend(options);
    const voronoiCellSize = this._getVoronoiCellSize(options);
    const frequency = options.frequency ?? 0.045;

    const waterLevel = palette.water === null ? 0 : Math.max(
        0,
        Math.min(
            mapData.sizeY,
            Math.floor(
                mapData.sizeY * this._getWaterLevelRatio(options, '3d')
            )
        )
    );

    const surfaceValues = new Float32Array(
        mapData.sizeX * mapData.sizeZ
    );

    let minNoise = Infinity;
    let maxNoise = -Infinity;

    // Primera pasada: obtener el rango real del ruido.
    for (let z = 0; z < mapData.sizeZ; z++) {
        for (let x = 0; x < mapData.sizeX; x++) {
            const index = z * mapData.sizeX + x;

            const value = this._getPresetElevation(
                noise,
                x,
                z,
                frequency,
                options.preset || 'continent'
            );

            surfaceValues[index] = value;
            minNoise = Math.min(minNoise, value);
            maxNoise = Math.max(maxNoise, value);
        }
    }

    // Segunda pasada: asignar materiales.
    for (let z = 0; z < mapData.sizeZ; z++) {
        for (let x = 0; x < mapData.sizeX; x++) {
            const index = z * mapData.sizeX + x;
            const columnHeight = heightmap[index];

            const voronoiSurfaceValue = this._getVoronoiSurfaceValue(
                voronoi,
                x,
                z,
                voronoiCellSize,
                voronoiBlend
            );

            const surfaceNoise = this._normalizeNoiseRange(
                surfaceValues[index],
                minNoise,
                maxNoise
            );

            const voronoiValue = this._sampleVoronoi(
                voronoi,
                x,
                z,
                voronoiCellSize
            );

            const surfaceDistributionValue = voronoi
                ? surfaceNoise * (1 - voronoiBlend) +
                  voronoiValue * voronoiBlend
                : surfaceNoise;

            this._apply3DColumnMaterials(
                mapData,
                x,
                z,
                columnHeight,
                waterLevel,
                voronoiSurfaceValue,
                palette,
                surfaceDistributionValue,
                options.preset || 'continent'
            );
        }
    }
}

    /**
     * Asigna los materiales de una columna individual.
     */
  
static _apply3DColumnMaterials(
    mapData,
    x,
    z,
    columnHeight,
    waterLevel,
    voronoiSurfaceValue = 0.5,
    palette,
    surfaceDistributionValue = voronoiSurfaceValue,
    preset = 'continent'
) {
    const surfaceY = columnHeight - 1;
    const isLowland = columnHeight <= waterLevel + 2;

    const surfaceMaterial = this._getSurfaceMaterial(
        isLowland,
        voronoiSurfaceValue,
        palette,
        surfaceDistributionValue,
        preset
    );

    for (let y = 0; y < columnHeight; y++) {
        const depth = surfaceY - y;

        const materialId = this._getDepthMaterial(
            depth,
            surfaceMaterial,
            mapData.sizeY,
            palette,
            4,
            1
        );

        setVoxel3D(
            mapData,
            x,
            y,
            z,
            materialId
        );
    }

    // Rellenamos con agua las zonas por debajo del nivel del agua.
    for (let y = columnHeight; y < waterLevel; y++) {
        setVoxel3D(mapData, x, y, z, palette.water);
    }
}

    /**
     * Genera cavernas tridimensionales dentro del terreno.
     */
    static _carve3DCaves(mapData, noise, heightmap, options = {}) {
        const frequency = options.frequency ?? 0.085;
        const threshold = options.threshold ?? 0.35;
        const roofThickness = options.roofThickness ?? 4;
        const boundary = options.boundary ?? 2;

        for (let z = boundary; z < mapData.sizeZ - boundary; z++) {
            for (let x = boundary; x < mapData.sizeX - boundary; x++) {
                const index = z * mapData.sizeX + x;
                const surfaceY = heightmap[index] - 1;

                const maxCaveY = surfaceY - roofThickness;

                for (let y = 2; y <= maxCaveY; y++) {
                    this._tryCarve3DVoxel(
                        mapData,
                        noise,
                        x,
                        y,
                        z,
                        frequency,
                        threshold
                    );
                }
            }
        }
    }

    /**
     * Comprueba si un vóxel debe convertirse en aire.
     */
    static _tryCarve3DVoxel(
        mapData,
        noise,
        x,
        y,
        z,
        frequency,
        threshold
    ) {
        const materialId = getVoxel3D(mapData, x, y, z);

        // No modificamos el aire ni el agua.
        if (materialId === AIR_MATERIAL_ID || materialId === 4) {
            return;
        }

        const caveNoise = noise.fbm3D(
            x * frequency,
            y * frequency,
            z * frequency,
            4,
            0.5,
            2.0
        );

        if (caveNoise > threshold) {
            setVoxel3D(mapData, x, y, z, AIR_MATERIAL_ID);
        }
    }


}

