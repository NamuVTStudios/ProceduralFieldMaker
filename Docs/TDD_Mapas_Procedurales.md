# Documento de Diseño Técnico (TDD)
## App Web de Generación de Mapas Procedurales 2D/3D con Terreno Destructible

**Versión:** 1.1 | **Tipo:** Herramienta para desarrolladores | **Alcance:** Paralelo 2D y 3D

---

## 1. Resumen Técnico

La aplicación es un editor web interactivo que permite:
- Generar mapas procedimentales sólidos y estratificados en 2D (grilla densa) y 3D (volumétrico basado en vóxels/heightmaps).
- Editar y destruir terreno en tiempo real mediante adición y sustracción geométrica local, con resistencia distinta según el material.
- Componer el mapa en capas, aplicar filtros y modelar con primitivas, booleanas y extrusión por curvas.
- Exportar los entornos generados a formatos optimizados compatibles con motores externos (Unity, Godot, Unreal o soluciones propietarias).

El diseño prioriza el rendimiento estricto en el navegador, el determinismo matemático por semilla (seed), la extensibilidad modular y una arquitectura limpia donde el núcleo lógico comparte los datos sin depender directamente del pipeline gráfico.

**Aclaración de alcance (2D):** el terreno es sólido y destructible tipo *Worms*. El autómata celular se usa únicamente como algoritmo de *generación* (crear cuevas y formas orgánicas al inicio), no como simulación continua por frame.

**Fuera de alcance:** el proyecto **no incluye motor de físicas**. No hay gravedad sobre el terreno, colapso de islas flotantes, escombros ni cuerpos rígidos, ni simulación de fluidos. Lo que se esculpe o se destruye permanece exactamente donde quedó hasta la próxima edición del usuario.

---

## 2. Stack Tecnológico

| Capa | Tecnología | Justificación |
|---|---|---|
| Renderizado 2D | **Pixi.js (WebGL)** | Dibujo por sprites y texturas dinámicas de alto rendimiento. Optimizado mediante regiones sucias (dirty regions). |
| Renderizado 3D | **Babylon.js** | Distribución UMD/global oficial y mantenida (Three.js discontinuó su build global desde r161). Incluye exportación GLTF/GLB nativa y controles de cámara sin depender de módulos ES, lo que encaja con la arquitectura de `<script>` globales del proyecto. |
| Cómputo pesado | **Web Workers** | Aislamiento de generación, flood-fill, filtros, CSG y extrusión fuera del hilo de render. |
| Generación Procedural | **Módulos propios de ruido** | Perlin/FBM determinista por semilla, autómatas celulares para cavernas y Voronoi determinista opcional para regiones/biomas. No hay un algoritmo Simplex/Worley independiente en el código revisado. |
| Arquitectura | **AppManager + AppObject** | Patrón estructural propietario. El manager central orquesta el ciclo de vida unificado de todos los componentes. |
| Exportación | **Plugins desacoplados** | Arquitectura limpia basada en contratos (Exporter) para añadir nuevos formatos sin alterar el núcleo. |
| Lenguaje | **JavaScript (ES2022+)** | Tipado simulado por documentación JSDoc para garantizar legibilidad y autocompletado, sin build de tipado. |
| Carga de scripts | **`<script>` globales, sin bundler ni módulos ES** | Todas las clases y librerías cuelgan de `window`; el orden de carga en `index.html` define las dependencias. |

---

## 3. Arquitectura General

### 3.1 AppManager y AppObject

Toda la aplicación se organiza alrededor de estas dos piezas centrales:

- **`AppManager`**: orquestador único del software. Gobierna el ciclo de vida global (init, update, destroy), administra el registro de entidades activas, conmuta el estado de visualización (2D/3D), retiene los datos mutables del mapa (`MapData`) y expone los submotores transversales (generador, motor de modificación de terreno, registro de exportación).
- **`AppObject`**: clase base. Cualquier entidad interactiva o lógica hereda de esta estructura, exponiendo ganchos unificados de actualización (`onInit`, `onUpdate`, `onDestroy`).

```js
class AppObject {
    constructor(appManager) {
        this.appManager = appManager;
        this.active = true;
    }
    onInit() { }
    onUpdate(dt) { }
    onDestroy() { }
}
class AppManager {
    constructor() {
        this.objects = [];
        this.mode = '2d'; // '2d' | '3d'
        this.mapData = null;
        this.generator = null;
        this.destructionEngine = null; // TerrainModificationEngine
        this.exportRegistry = null;
    }
    register(appObject) {
        this.objects.push(appObject);
        appObject.onInit();
        return appObject;
    }
    unregister(appObject) {
        appObject.onDestroy();
        this.objects = this.objects.filter(o => o !== appObject);
    }
    update(dt) {
        for (const obj of this.objects) {
            if (obj.active)
                obj.onUpdate(dt);
        }
    }
}
```

**Principio clave:** los sistemas gráficos (`Renderer2D` y `Renderer3D`) actúan como simples `AppObject` intercambiables. El núcleo computacional muta la información numérica pura; las vistas web simplemente reaccionan a los cambios.

**Nota sobre `Tools` y `Windows`:** ambas clases base heredan de `AppObject` (comparten el mismo ciclo de vida). `ToolsManager` y `WindowsManager` **no** heredan de `AppManager`: se componen dentro de él (cada uno recibe una referencia al `AppManager` por constructor), evitando múltiples instancias con forma de orquestador central.

**Gizmos 3D:** son métodos de la clase base `Tools` (no una clase aparte), disponibles para cualquier herramienta que necesite manipulación gizmo (traslación/rotación/escala) antes de aplicarse al buffer.

### 3.2 Diagrama de capas

```
┌─────────────────────────────────────────────────────────┐
│                        UI Layer                          │
│   (Panel de parámetros, seed, herramientas, selector     │
│    2D/3D, capas, botón de exportación)                   │
└───────────────────────┬───────────────────────────────────┘
                         │ (llamadas al AppManager)
┌───────────────────────▼───────────────────────────────────┐
│                       AppManager                            │
│  - Registro y ciclo de vida de AppObject                    │
│  - Modo activo (2D / 3D)                                    │
│  - MapData, Generator, TerrainModificationEngine,            │
│    MapLayerManager, ExportRegistry                           │
└───────┬───────────────────────────────────┬────────────────┘
        │  Renderer2D + CameraController2D    │  Renderer3D + CameraController3D
┌───────▼────────────┐           ┌──────────▼───────────┐
│   Renderer 2D        │           │   Renderer 3D          │
│   (Pixi.js)          │           │   (Babylon.js)         │
└───────────────────────┘           └────────────────────────┘
```

### 3.3 Sistemas de Cámara (CameraController2D / CameraController3D)

Ambos son `AppObject` registrados por `Renderer2D`/`Renderer3D` según el modo activo.

**CameraController2D (estilo Photoshop):**
- Paneo: arrastre con botón secundario o central del mouse, traduce el delta de movimiento a un offset de cámara sobre el `PIXI.Container` del mundo.
- Zoom: rueda del mouse, focalizado hacia la posición del cursor (no hacia el centro de pantalla). Se recalcula el offset de cámara para que el punto bajo el cursor permanezca fijo tras aplicar el nuevo nivel de zoom.

```js
class CameraController2D extends AppObject {
    onZoom(delta, cursorX, cursorY) {
        const zoomFactor = delta > 0 ? 0.9 : 1.1;
        const worldPosBeforeZoom = this.screenToWorld(cursorX, cursorY);
        this.zoomLevel *= zoomFactor;
        const worldPosAfterZoom = this.screenToWorld(cursorX, cursorY);
        this.offsetX += (worldPosBeforeZoom.x - worldPosAfterZoom.x);
        this.offsetY += (worldPosBeforeZoom.y - worldPosAfterZoom.y);
    }
}
```

**CameraController3D (estilo Blender):** dos modos intercambiables:
- **Órbita/Inspección:** rotación alrededor de un punto de pivote (el centro del mapa o el último punto clickeado), similar al middle-mouse-orbit de Blender. Usa coordenadas esféricas (radio, azimut, elevación) alrededor del pivote.
- **Vuelo Libre:** desplazamiento con WASD (adelante/atrás/strafe) y orientación con el movimiento del mouse (look-around), sin punto de pivote fijo, para recorrer el interior de cuevas.

```js
class CameraController3D extends AppObject {
    constructor(appManager) {
        super(appManager);
        this.mode = 'orbit'; // 'orbit' | 'flythrough'
    }
    onUpdate(dt) {
        if (this.mode === 'orbit')
            this._updateOrbit(dt);
        else
            this._updateFlythrough(dt);
    }
}
```

Un atajo de teclado o botón de UI alterna entre ambos modos (a definir en Fase 3 con la clase `UI`).

---

## 4. Estructura de Datos del Mapa (MapData)

Los datos lógicos se procesan como buffers planos de memoria directa para permitir transferencias ultrarrápidas a los hilos de los Web Workers (evitando la penalización por copia profunda).

### 4.1 Modo 2D (Matriz de Terreno Sólido)

```js
/**
 * @typedef {Object} MapData2D
 * @property {string} seed - Cadena alfanumérica visible al usuario (ej. "MONTANA-7X2")
 * @property {number} seedHash - Entero derivado de `seed` vía hash determinístico (uso interno de los generadores de ruido)
 * @property {number} width
 * @property {number} height
 * @property {number} cellSize
 * @property {Uint8Array} cells - 1 byte por celda = identificador de material (0 = Aire/Vacío)
 * @property {MaterialDef[]} materials - Catálogo estático de propiedades estructurales
 */
```

### 4.2 Modo 3D (Volumetría de Vóxels)

```js
/**
 * @typedef {Object} MapData3D
 * @property {string} seed - Cadena alfanumérica visible al usuario (ej. "MONTANA-7X2")
 * @property {number} seedHash - Entero derivado de `seed` vía hash determinístico
 * @property {number} sizeX
 * @property {number} sizeY
 * @property {number} sizeZ
 * @property {Uint8Array} voxels - Array unidimensional plano (X + sizeX * (Y + sizeY * Z))
 * @property {number} chunkSize - Dimensiones cúbicas de subdivisión (ej. 16x16x16)
 * @property {MaterialDef[]} materials
 */
```

### 4.3 Definición Estructural de Materiales

```js
/**
 * @typedef {Object} MaterialDef
 * @property {number} id
 * @property {string} name
 * @property {boolean} destructible
 * @property {number} hardness - Resistencia ante impactos/borrado
 * @property {string} color - Valor RGB directo utilizado en texturizado por color de vértices
 * @property {string} [textureId]
 */
```

El Agua es un `MaterialDef` más, sin estructura especial en `MapData`. Se distingue de los sólidos por su propio perfil de propiedades:

```js
{ id: 4, name: 'Agua', destructible: true, hardness: 0, color: '#3a7bd5', textureId: 'water_tex' }
```

**Nota de diseño:** al no haber simulación de físicas ni de fluidos, el Agua se comporta como un material estático más: no se derrama ni busca su nivel. Con `hardness: 0`, es el material más fácil de remover.

---

## 5. Generación Procedural y Determinismo

El usuario siempre ve/edita el seed como string; internamente, `seedHash = hashSeedToInt(seed)` es lo que se le pasa a `NoiseGenerator`/`createSeededRandom`. Mismo string → mismo hash → mismo mapa, siempre.

```js
// utils.js — hash determinístico string -> entero de 32 bits
function hashSeedToInt(seedString) {
    let hash = 0;
    for (let i = 0; i < seedString.length; i++) {
        hash = (Math.imul(31, hash) + seedString.charCodeAt(i)) | 0;
    }
    return hash >>> 0;
}
```

1. **Pipeline determinista:** Semilla (Seed) → Evaluación de ruido coherente → Asignación por cotas geológicas / umbrales de cavidad → Escritura binaria en `MapData`.
2. **Ejecución en Web Workers:** las dimensiones masivas se procesan de forma asíncrona. Al concluir, el `ArrayBuffer` del terreno se transfiere instantáneamente al hilo visual principal empleando referencias Transferable.

---

## 6. Motor de Modificación de Terreno

La manipulación del entorno se modela como una mutación local directa sobre los arrays binarios de `MapData` (`Uint8Array`), garantizando que no exista desincronización entre la lógica de datos y la representación gráfica. El submotor encargado se denomina `TerrainModificationEngine`.

Tras cada mutación, el motor devuelve la región afectada (dirty rect en 2D, conjunto de chunks en 3D) para que el renderer redibuje o remalle únicamente lo modificado.

### 6.1 Operaciones sobre la Matriz de Datos (Pincel y Varita Mágica)

- **Sustracción (Goma de Borrar):** calcula todas las coordenadas (celdas en 2D / vóxels en 3D) dentro del radio circular o esférico del cursor y sobrescribe sus valores con `AIR_MATERIAL_ID` (Aire/Vacío).

- **Resistencia por Dureza (`hardness`):** cada material define cuánta "energía de impacto" resiste antes de destruirse. La Goma de Borrar aplica una energía de impacto fija por trazo/tick; una celda solo se destruye si esa energía supera su `hardness`.

```js
// TerrainModificationEngine.js
function tryDestroyCell(mapData, index, impactEnergy) {
    const materialId = mapData.cells[index] ?? mapData.voxels[index];
    const material = mapData.materials.find(m => m.id === materialId);
    if (!material || !material.destructible)
        return false;
    if (impactEnergy < material.hardness)
        return false; // Roca resiste impactos débiles
    setCellOrVoxel(mapData, index, AIR_MATERIAL_ID);
    return true;
}
```

Valores de referencia sugeridos: Arena `hardness: 1`, Tierra `hardness: 3`, Roca `hardness: 6` (la Roca requiere el doble de energía que la Tierra). El modo "Detonación" aplica una energía alta que perfora todo en un golpe; el modo "Continuo" aplica una energía baja por tick, por lo que la Roca tarda visiblemente más en perforarse.

- **Adición (Pincel de Escultura):** valida las coordenadas seleccionadas en el buffer y, si su valor actual es 0, sobrescribe la celda con el byte correspondiente al ID del material seleccionado (Tierra, Roca, Arena). El material depositado queda estático donde se dibujó, incluso si no está conectado al terreno existente.

- **Operaciones Masivas (Varita Mágica):** al activar la Purga o la Transmutación, se dispara un algoritmo de inundación asíncrono (Flood-Fill) desde el punto de origen del clic. Para evitar congelar el hilo principal de renderizado (UI), esta búsqueda de celdas conexas del mismo material se delega a un Web Worker. El Worker devuelve la lista de índices modificados y el `AppManager` actualiza el buffer de una sola pasada.
  - **Purga Masiva:** sobrescribe con aire todas las celdas de la región seleccionada.
  - **Transmutación Litológica:** reemplaza el `materialId` de todas las celdas de la región seleccionada por el de otro material (ej. Roca → Agua o Arena).

### 6.2 Operaciones Estilo Photoshop en MapData (Composición por Máscaras de Bits)

Para el Layer Manager, el buffer `cells`/`voxels` de `MapData2D`/`MapData3D` pasa a ser una composición lineal de múltiples buffers virtuales antes de renderizarse en Pixi.js o Babylon.js:

```
FinalBuffer[i] = Layer1[i] ⊕ Layer2[i]
```

Donde `⊕` representa una operación lógica o matemática parametrizada por el tipo de mezcla seleccionado.

- **Filtro GaussianBlur en Web Workers:** para evitar ralentizar el hilo de la interfaz de usuario, el suavizado del mapa se calcula convolucionando una matriz de vecindad de núcleo 3×3 o 5×5. Las regiones afectadas se marcan como dirty regions en 2D o se fuerza el re-mallado del chunk afectado en 3D.

- **Filtro Threshold (Binarización):** convierte la matriz de materiales a solo dos estados posibles a partir de un valor de corte, sin escala de grises intermedia.

```js
// Pseudo-lógica en ThresholdFilter.js
function applyThreshold(mapData2D, thresholdValue, solidMaterialId) {
    for (let i = 0; i < mapData2D.cells.length; i++) {
        const materialWeight = getMaterialWeight(mapData2D.cells[i]); // ej. hardness o densidad
        mapData2D.cells[i] = materialWeight >= thresholdValue ? solidMaterialId : AIR_MATERIAL_ID;
    }
}
```

Aplica sobre todo el buffer activo (o la selección de Varita Mágica, si hay una activa). Corre en Web Worker como el Blur y marca dirty regions/re-mallado igual que cualquier mutación masiva.

### 6.3 Modificadores de Vóxeles de Blender (Dynamic Topology & Noise Injection)

**Clase NoiseBrush:** la presión reportada por Pointer Events (`event.pressure`, 0 a 1) modula la **amplitud del ruido** inyectado, no el radio del trazo. Un lápiz táctil con soporte de presión es el input recomendado para esta herramienta (mouse/touch sin presión usan un valor fijo de amplitud por defecto).

```js
// Pseudo-lógica en NoiseBrush.js
function onPointerMove(event) {
    const pressure = event.pressure > 0 ? event.pressure : DEFAULT_PRESSURE_FALLBACK; // ej. 0.5
    const modulatedAmplitude = baseAmplitude * pressure;
    const noiseVal = NoiseGenerator.evaluate(x * freq, y * freq, z * freq) * modulatedAmplitude;
    if (noiseVal > umbralResistencia) {
        cells[index] = materialSelected;
    }
}
```

### 6.4 Rasterización de Primitivas Vectoriales a Vóxels Binarios

Dado que `MapData3D` almacena los datos en un buffer plano unidimensional de tipo `Uint8Array`, las herramientas de modelado deben trabajar mediante Rasterización por Funciones de Distancia Signada (SDF - Signed Distance Fields). Esto evita la costosa computación poligonal tradicional y permite una inyección asíncrona a través de los Web Workers:

```js
// Ejemplo matemático de SDF para una esfera en 3D — PrimitiveGenerator.js
function sdfEsfera(x, y, z, cx, cy, cz, radio) {
    let dx = x - cx, dy = y - cy, dz = z - cz;
    return Math.sqrt(dx * dx + dy * dy + dz * dz) - radio;
}
// Si sdfEsfera <= 0, la coordenada está DENTRO de la figura y se inyecta en el Uint8Array
```

### 6.5 Operaciones Booleanas CSG (Constructive Solid Geometry)

Las operaciones booleanas de modelado estructural se resuelven mediante lógica booleana a nivel de bits directamente en los buffers de memoria, antes de forzar el re-mallado de los chunks:

```js
// Lógica interna de BooleanProcessor.js ejecutada en Web Worker
for (let i = 0; i < localBoundingBox.length; i++) {
    let index = localBoundingBox[i];
    let esPrimitiva = primitivaBuffer[index] > 0;
    if (operacion === 'DIFFERENCE' && esPrimitiva) {
        cells[index] = 0; // Se vuelve Aire/Vacío (excavación geométrica)
    }
    else if (operacion === 'UNION' && esPrimitiva) {
        cells[index] = primitivaMaterialId; // Absorción de masa
    }
}
```

La operación `INTERSECT` conserva únicamente las celdas donde el mapa y la primitiva coinciden.

### 6.6 Extrusión por Curvas

La herramienta **Curve Extrude** (única herramienta de extrusión del proyecto) calcula una secuencia de matrices de transformación (Posición, Rotación, Escala) a lo largo de la curva generada en `BezierPath3D.js`. A medida que avanza el cálculo en el sub-hilo, se marcan todos los bloques colindantes como regiones modificadas, y al finalizar se aplican al buffer de una sola pasada. La extrusión puede vaciar o rellenar el terreno a su paso.

### 6.7 Tampón de Clonación Procedural (Clone Stamp, 2D/3D)

El usuario activa **Clonar**, marca un punto de origen con Alt + clic sobre la capa activa y luego realiza clic + arrastre en el destino. La herramienta copia los IDs desde una instantánea inmutable del buffer de la capa activa, aplicando el desplazamiento relativo entre el origen y el inicio del trazo. En 2D utiliza un disco; en 3D utiliza una esfera. La instantánea evita contaminación cuando origen y destino se superponen. Alt + clic vuelve a fijar el origen. Cada trazo se registra como una única acción de historial. La guía de navegación muestra cómo usar la herramienta y las coordenadas del origen seleccionado.

**Secuencia de uso:** activar `Clonar` → mantener `Alt` y hacer clic sobre el origen → soltar `Alt` → hacer clic y arrastrar sobre el destino. La barra de ayuda muestra las coordenadas del origen. No se requiere un modo separado para 2D o 3D. 

- Compatible con los modos 2D y 3D.
- El offset origen→destino se recalcula si el usuario vuelve a fijar un nuevo punto de origen.

### 6.8 Sistema de Capas (MapLayerManager)

`MapLayerManager` administra hasta **20 capas máximo por proyecto**, tanto en modo 2D como 3D. Cada capa es un buffer independiente y completo del mismo tamaño que el mapa activo:
`MapLayerManager` permite duplicar una capa o todas las capas seleccionadas. La duplicación crea IDs nuevos, copia buffers y máscaras de forma independiente, conserva metadatos y coloca cada copia inmediatamente por encima de su capa de origen. La operación completa se registra en el historial. La selección de materiales reutiliza la capa asociada al material existente (por ejemplo, volver a Roca reactiva la capa Roca en vez de crear Roca 2 o Roca 3), mientras que el usuario todavía puede crear capas de pintura normales desde el panel.


```js
/**
 * @typedef {Object} MapLayer
 * @property {string} id
 * @property {string} name
 * @property {Uint8Array} buffer - mismo tamaño que cells (2D) o voxels (3D) del proyecto activo
 * @property {'multiply'|'add'|'subtract'|'normal'} blendMode
 * @property {boolean} visible
 * @property {number} opacity - 0 a 1, para mezclas ponderadas
 */
```

`MapLayerManager` mantiene un array de hasta 20 `MapLayer` y es responsable de:
- Crear/eliminar/reordenar capas (límite duro de 20; rechaza la creación de una 21ª).
- Recalcular el `FinalBuffer` (fórmula de 6.2) cuando cualquier capa cambia.
- Determinar sobre qué capa está pintando activamente cada `Tool` (el usuario selecciona la capa activa en la UI; las herramientas escriben sobre `layer.buffer`, no directamente sobre un buffer único).

El `Renderer2D`/`Renderer3D` siempre consume el `FinalBuffer` compuesto, nunca las capas individuales por separado.

### 6.9 Historial de Operaciones (implementado)

`HistoryManager` registra snapshots reversibles de capas 2D/3D. Los trazos iniciados por Pointer Events forman una única transacción hasta soltar el puntero; las operaciones asíncronas de la Varita Mágica y los filtros mantienen su transacción hasta confirmar o cancelar el resultado. Las operaciones de capa y máscara también son reversibles.

El historial ofrece `undo()` y `redo()`, botones de interfaz y atajos `Ctrl/Cmd+Z`, `Ctrl/Cmd+Y` y `Ctrl/Cmd+Shift+Z`. Mantiene hasta 30 acciones y un presupuesto aproximado de 64 MiB para snapshots. Al crear o cerrar un proyecto se descarta el historial para impedir restauraciones entre mapas distintos. Un nuevo cambio después de Deshacer elimina la rama de Rehacer.

---

## 7. Sistema de Exportación

El `ExportManager` unifica las rutinas de empaquetado bajo una firma única. Los exportadores actúan como módulos desacoplados encargados de mapear las matrices a estructuras externas.

| Formato | Uso Destino | Contenido del Payload | Modo |
|---|---|---|---|
| JSON Propio | Editor / Debug | Volcado completo binario y paramétrico del editor para futuras cargas, con metadatos de semilla. | 2D/3D |
| PNG | Motores / Alturas | Imagen rasterizada donde los canales RGBA codifican los materiales o la elevación (heightmap en escala de grises). | 2D/3D |
| GLB | Motores Generales | Malla optimizada consolidada post-remallado con colores por vértice embebidos. Sustituye al formato OBJ por optimización de tamaño; Babylon.js lo genera vía su exportador GLTF2Export. | 3D |
| Unity Pack | Motor Unity | Archivo contenedor: GLB (3D) o PNG (2D) + JSON con convención de ejes Y-up. | 2D/3D |
| Godot Pack | Motor Godot | Estructuras adaptadas a nodos TileMap o mallas con inversión de escala nativa y orientación de ejes. | 2D/3D |

---

## 8. Rendimiento y Escalabilidad

- **Chunking en 3D:** obligatorio desde el día uno para evitar remallar mapas completos en cada edición.
- **Dirty rectangles en 2D:** solo redibujar regiones modificadas.
- **Web Workers:** generación, flood-fill, filtros, CSG y extrusión fuera del hilo principal.
- **Transferable objects / SharedArrayBuffer:** para mover datos de voxel/celdas entre worker y UI sin serialización costosa.
- **Límites de tamaño de mapa:** definir un tamaño máximo recomendado por modo (ej. 2D hasta 4096x4096 celdas, 3D hasta N chunks) para mantener framerate interactivo; estos límites deben ser configurables, no hardcodeados.
- **LOD (Level of Detail) en 3D:** opcional en fases posteriores, para mapas grandes vistos de lejos.

---

## 9. Estructura de Carpetas

Estructura real del proyecto (`ProceduralFieldMaker/`), extendida con las carpetas necesarias para los sistemas definidos en este TDD que todavía no existen.

```
ProceduralFieldMaker/
├── Assets/                     # Textures, fonts, icons, static resources
├── Classes/
│   ├── Base/
│   │   ├── AppObject.js
│   │   ├── Tools.js
│   │   ├── ToolSettingsWindow.js
│   │   └── Windows.js
│   ├── Export/                 # (new) ExportRegistry + individual exporters
│   │   ├── Exporters/
│   │   │   ├── GLBExporter.js
│   │   │   ├── GodotExporter.js
│   │   │   ├── JSONExporter.js
│   │   │   ├── PNGExporter.js
│   │   │   └── UnityExporter.js
│   │   └── ExportRegistry.js
│   ├── Managers/
│   │   ├── AppManager.js
│   │   ├── MapLayerManager.js
│   │   ├── ToolsManager.js
│   │   ├── WindowsManager.js
│   │   └── PointerInputController.js
│   ├── Map/                    # (new) MapData, generation, modification
│   │   ├── Curves/
│   │   │   └── BezierPath3D.js
│   │   ├── Filters/
│   │   │   ├── GaussianBlurFilter.js
│   │   │   ├── ThresholdFilter.js
│   │   │   ├── MapFilterWorkerClient.js
│   │   │   └── MagicWandWorkerClient.js
│   │   ├── Generators/
│   │   │   ├── NoiseGenerator.js
│   │   │   └── CellularAutomata.js
│   │   ├── Modeling/
│   │   │   ├── BooleanProcessor.js
│   │   │   └── PrimitiveGenerator.js
│   │   ├── MapData2D.js
│   │   ├── MapData3D.js
│   │   └── TerrainModificationEngine.js
│   ├── Render/                 # (new) Renderer2D/Renderer3D as AppObject
│   │   ├── CameraController2D.js
│   │   ├── CameraController3D.js
│   │   ├── Renderer2D.js
│   │   └── Renderer3D.js
│   ├── Tools/
│   │   ├── Brush.js
│   │   ├── CloneStamp.js
│   │   ├── Eraser.js
│   │   ├── MagicWand.js
│   │   └── NoiseBrush.js
│   ├── Windows/
│   │   ├── BrushSettings.js
│   │   ├── CloneStampSettings.js
│   │   ├── EraserSettings.js
│   │   ├── MagicWandSettings.js
│   │   └── NoiseBrushSettings.js
│   ├── App.js
│   └── UI.js
├── Workers/
│   ├── MapFilterWorker.js
│   └── MagicWandWorker.js
├── Libraries/
│   ├── pixi.js
│   └── babylon.js
├── utils.js
├── index.html
├── styles.css
└── README.md
```

---

## 10. Plan de Implementación por Fases

**Fase 0 — Bootstrap del proyecto (completada):**
- Estructura de carpetas y archivos del proyecto, con naming conventions documentadas.
- Clases base: `AppObject`, `Tools`, `Windows`.
- Managers: `AppManager` como orquestador único, `ToolsManager` y `WindowsManager` compuestos dentro de él.
- Clase `App` como punto de arranque único.
- Esqueletos de `Tools` y `Windows`, sin lógica interna todavía.
- CSS responsive base para el canvas (full-viewport, `touch-action: none`, safe-area insets).
- `utils.js` con funciones sueltas de propósito general.

**Fase 1 — Core + Destrucción:**
- `MapData2D` y `MapData3D` (factory functions, accesores de celdas/voxels), con `seed` string + `seedHash`.
- Generación procedural: ruido, autómata celular para cuevas, heightmap para 3D, estratificación por profundidad.
- `Renderer2D` (Pixi.js) y `Renderer3D` (Babylon.js) como `AppObject`, con render estático del mapa generado.
- Meshing de voxels por chunk (face-culling) para poder ver el terreno 3D.
- `TerrainModificationEngine`: adición, sustracción con modelo de dureza (`hardness`/`impactEnergy`), dirty regions (2D) y remallado por chunk afectado (3D).

**Fase 2 — Ventanas y Herramientas:**
- Lógica funcional completa de las herramientas (`Brush`, `Eraser`, `MagicWand`, `NoiseBrush`, `CloneStamp`) sobre el `MapData`.
- Ventanas de configuración por herramienta.
- Input unificado con Pointer Events (mouse + touch), incluyendo presión de lápiz para `NoiseBrush`.
- `ToolsManager`/`WindowsManager` gestionando cuál tool está activa y qué ventana está abierta.
- `MapLayerManager` con buffers de mezcla intermedios (hasta 20 capas).
- Filtros (Blur/Threshold) en Web Workers.
- Funciones SDF para primitivas (Toro, Cubos, Esferas, Cilindros) en `PrimitiveGenerator.js`, y operaciones booleanas en `BooleanProcessor.js`.
- Gizmos 3D como métodos de la clase `Tools`, para traslación/rotación/escala de herramientas de modelado antes del aplicado binario.
- Curve Extrude con `BezierPath3D.js` y envío por objetos transferibles.
- Flood-fill de la Varita Mágica (Purga y Transmutación) en Web Worker.

**Estado de las tareas Jira implementadas — 1 de noviembre de 2026:**
- [x] Lógica funcional de Brush, Eraser, MagicWand, NoiseBrush y CloneStamp sobre el buffer de la capa activa.
- [x] Ventanas de configuración específicas para las cinco herramientas registradas.
- [x] Entrada unificada mediante Pointer Events en los viewports 2D y 3D; captura/liberación del puntero, cancelación de trazo y presión para NoiseBrush.
- [x] ToolsManager mantiene una única herramienta activa y centraliza el despacho de eventos.
- [x] WindowsManager mantiene una única ventana de configuración abierta y la asocia a cada herramienta.
- [x] MapLayerManager compone hasta 20 capas mediante dos buffers intermedios alternados, con visibilidad, opacidad y modos normal/multiply/add/subtract.
- [x] Gaussian Blur y Threshold migrados a Web Workers, con fallback local cuando Worker no está disponible o falla.
- [x] Flood-fill 2D/3D ejecutado en Web Worker, con cola de operaciones, límite configurable y remallado selectivo de chunks en 3D.

**Fase 3 — UI y Exportación:**
- Clase `UI`: construcción dinámica de los botones de `#controles` a partir de las tools registradas, layout distinto para mobile/desktop.
- `ExportRegistry` + exportadores concretos: `JSONExporter`, `PNGExporter`, `GLBExporter`.
- `UnityExporter` y `GodotExporter`, componiendo los exportadores anteriores + JSON de metadata con las convenciones de cada motor (ejes, escala de unidades).

**Fase 4 — Pulido y rendimiento:**
- Cola de prioridad entre jobs de Web Workers (generación, flood-fill, filtros, CSG, extrusión).
- Transferable objects para mover `Uint8Array` entre worker y UI sin costo de serialización.
- Límites de tamaño de mapa configurables (2D y 3D) para mantener framerate interactivo.
- Lazy allocation de capas vacías en `MapLayerManager`.
- Mitigación de aliasing en primitivas SDF y curvas (smooth voxels o normal-smoothing en el meshing).
- LOD en 3D para mapas grandes vistos de lejos (si aplica).

---

## 11. Editing UI — First Delivery

- [x] Responsive top toolbar split into spaced groups: tools, active material, and actions/view; narrow layouts can scroll horizontally.
- [x] Global material selector with a dropdown and color swatches. It updates `selectedMaterialId` on Brush/NoiseBrush and `replacementMaterialId` on MagicWand; tool settings synchronize the shared selector.
- [x] Contextual navigation guide describing pan, orbit, zoom, and fly-camera controls.
- [x] Visible orbit/fly camera toggle in 3D mode; `Tab` remains available when focus is not inside an interactive UI control.
- [x] Layer panel with selection, visibility, creation, renaming, deletion, reordering, opacity, and blend modes.
- [x] Procedural Field Maker square icon and horizontal wordmark assets in SVG and PNG. Release ZIPs exclude `Assets/CURRENT LOGO.png`; `package-release.sh` keeps that exclusion for future packages.

**Navigation controls:**
- 2D: left mouse button edits; middle or right button + drag pans; mouse wheel zooms.
- 3D: left mouse button edits; right button + drag orbits; middle button + drag pans; mouse wheel zooms; the camera button or `Tab` switches between orbit and fly modes.

## 12. Riesgos Técnicos a Validar

- **Marching cubes en tiempo real:** puede ser costoso; validar con prototipo antes de comprometerse como opción por defecto.
- **Sincronización 2D↔3D:** si se quiere ver un mismo mapa en ambos modos, hay que definir la regla de conversión heightmap↔voxel.
- **Tamaño de exportación GLB:** al ser binario y con colores por vértice nativos, ya resuelve el problema de peso que tendría OBJ; si más adelante los mapas 3D crecen mucho, evaluar compresión Draco.
- **Convenciones Unity vs Godot:** difieren en sistema de ejes, escala de unidades y orientación de UV; `UnityExporter` y `GodotExporter` deben normalizar esto explícitamente.
- **CSG a nivel de bits sobre un `Uint8Array`** sin resolución fraccionaria puede producir bordes "de bloque" (aliasing) en las primitivas SDF y las curvas; evaluar smooth voxels o normal-smoothing en el meshing.
- **Costo combinado de Web Workers:** generación, flood-fill, blur, CSG y extrusión por curvas compiten por Web Workers; falta definir una cola de prioridad entre esos jobs (Fase 4).
- **Layer Manager + rendimiento:** hasta 20 buffers `Uint8Array` completos multiplica el uso de memoria y el costo de recomponerlos en cada edición; evaluar lazy allocation para capas vacías.
- **Dependencia de Babylon.js:** el equipo del `Renderer3D` debe consumir los buffers planos (`positions`/`normals`/`colors`/`indices`) del meshing y construir la geometría con la API de Babylon; validar temprano que la reconstrucción de mallas por chunk mantiene framerate interactivo.


## 13. Composición por material 2D y modos de filtrado

- [x] En 2D y 3D, Brush y NoiseBrush solicitan una capa de pintura asociada al material seleccionado antes de modificar el buffer. La primera pintura puede reclamar la capa base vacía; al cambiar de material se crea una capa nueva encima, sin modificar las capas anteriores.
- [x] La capa de pintura conserva `materialId` y usa el nombre del material. Al volver a seleccionar un material diferente del de la capa activa se crea una nueva capa cronológica; no se reutiliza una capa inferior y se evita que un trazo nuevo quede detrás de trazos más recientes.
- [x] La composición normal de materiales es categórica: el material de la capa superior reemplaza al inferior en las celdas ocupadas. Los IDs de material no se interpolan numéricamente porque no representan valores continuos.
- [x] Los filtros ofrecen dos modos: **Destructivo** reemplaza el buffer de la capa activa; **No destructivo** conserva el buffer original y almacena el resultado como una máscara de filtro dentro de esa misma capa.
- [x] Cada máscara almacena su nombre, tipo, opciones, estado enabled y buffer de salida. La composición aplica la última máscara de filtro habilitada como resultado visual de la capa, sin alterar su buffer de pintura original.
- [x] Las máscaras se muestran anidadas dentro de su capa en el panel. Se pueden activar/desactivar o eliminar; al desactivarlas o eliminarlas se recupera inmediatamente la pintura original.
- [x] La creación de efectos respeta el límite máximo de capas y la cola asíncrona de filtros continúa descartando resultados obsoletos si cambian el proyecto, la capa activa o su revisión.

**Alcance del modo no destructivo:** el resultado se conserva como una máscara de filtro rasterizada dentro de la capa fuente, junto con metadata del filtro. El buffer de pintura original no se modifica. La máscara puede desactivarse o eliminarse desde el panel de capas. Si se edita posteriormente la capa, la máscara conserva la instantánea calculada; para incluir las nuevas ediciones se debe volver a aplicar el filtro.

**Opacidad en mapas categóricos:** los materiales se almacenan como IDs enteros, no como RGBA. Para las capas de pintura y de filtro, la mezcla normal selecciona el material de origen cuando la opacidad es igual o superior al 50%; por debajo conserva el material inferior. Para transparencia alfa continua haría falta ampliar el modelo de datos y los renderizadores para transportar color/alpha por celda o vóxel.


## 14. Máscaras de filtro y materiales 3D

- [x] Los filtros no destructivos se almacenan como máscaras internas (`layer.masks`) y no como capas FX independientes. El panel permite activar/desactivar y eliminar cada máscara.
- [x] `Renderer3D` resuelve el color de cada vóxel desde `mapData3D.materials[].color` y convierte el color hexadecimal a RGB para los vertex colors de Babylon.js.
- [x] `Tools.prepareMaterialLayer()` se aplica en ambos modos, de modo que al cambiar de material en 3D también se crea una capa de material superior y se conserva la geometría/material anterior.


## Correcciones de renderizado y filtrado 3D (actualización 2026-11-01)

- El renderizador 3D activa los vertex colors en la malla (no solamente en el material) y establece un material neutro para que el color por vóxel no resulte negro.
- Los cambios de una capa 3D detectan los vóxeles modificados y reconstruyen únicamente los chunks afectados, incluyendo chunks vecinos cuando la modificación coincide con un límite. Esto evita vaciar y reconstruir toda la escena durante cada movimiento del puntero.
- El filtro Gaussiano conserva los voxels sólidos al seleccionar materiales no vacíos para centros ocupados y permite que la mayoría local cierre cavidades cuando el centro es aire; así evita borrar capas dispersas y sigue produciendo suavizado volumétrico.
- El filtro Umbral selecciona por defecto el material de la capa de pintura activa cuando está disponible.
- Los filtros destructivos y no destructivos siguen operando sobre buffers 3D; la salida no destructiva se conserva como máscara de la capa activa.
- El filtro Umbral obtiene por defecto el umbral y el material de salida de la capa de pintura activa cuando esa capa tiene un material asignado.
- Al aplicar un filtro destructivo, el resultado se hornea en el buffer de pintura y se eliminan las máscaras de filtro anteriores para evitar que una máscara antigua oculte el nuevo resultado.


## 15. Historial de edición 2D/3D (actualización 2026-11-01)

- [x] Historial común para mapas 2D y 3D basado en snapshots de las capas, buffers de pintura, máscaras, metadata y capa activa.
- [x] Cada trazo Pointer Events se registra como una única acción al soltar el puntero; los movimientos intermedios no generan entradas independientes.
- [x] La Varita Mágica mantiene la transacción abierta hasta que termina el Web Worker o su fallback local, de modo que una operación asíncrona se deshace como una sola acción.
- [x] Los filtros destructivos y no destructivos se registran como acciones completas, incluyendo los buffers y las máscaras internas.
- [x] Crear, eliminar, renombrar, reordenar, cambiar visibilidad/opacidad/modo de mezcla y activar/eliminar máscaras también se registra en el historial.
- [x] La restauración recompone el mapa y actualiza el renderer completo, para que Undo/Redo funcione en el viewport 2D Pixi y en la escena 3D Babylon.
- [x] Controles de interfaz `Deshacer` y `Rehacer`, además de `Ctrl+Z`, `Ctrl+Y` y `Ctrl+Shift+Z` (también `Cmd` en macOS).
- [x] Historial limitado a 30 acciones y 64 MiB aproximados de snapshots retenidos para acotar el consumo de memoria. Un nuevo cambio después de Undo descarta la rama Redo.
- [x] Los cambios de proyecto vacían el historial para impedir restaurar datos de un mapa anterior.

**Empaquetado:** los ZIP de distribución no deben incluir `Assets/CURRENT LOGO.png`. La regla está en `.zipignore` y en el script `package-release.sh`.


## 18. Revisión de generación procedural y cierre funcional (2026-11-17)

### Generación confirmada en el código entregado
- Seed determinista: `NoiseGenerator` deriva `seedHash` y construye una tabla de permutación estable.
- 2D: Perlin/FBM para vistas superior y lateral; cavernas laterales por autómata celular.
- 3D: heightmap Perlin/FBM, distribución de materiales por profundidad, agua estática y cavernas con FBM 3D.
- La versión recibida no incluía Voronoi; se agregó `VoronoiGenerator` determinista por semilla y su integración opcional en superficies 2D superior/lateral y en la superficie 3D. La mezcla se controla mediante `voronoiBlend` y la escala regional con `voronoiCellSize`.

### Cambios de terreno destructible
La Goma opera ahora contra la composición visible de capas. Busca el material superior visible, comprueba `destructible` y `hardness`, vacía el voxel/celda de esa capa y actualiza los buffers de máscaras para conservar el corte. En 3D calcula chunks afectados y vecinos de frontera antes del remallado.

### Iluminación Babylon.js
La escena 3D crea una luz hemisférica y una direccional. Los materiales de los chunks reciben iluminación (`disableLighting = false`); el atributo `useVertexColors` se activa en cada malla y los materiales neutros se iluminan con `StandardMaterial`. La escena libera ambas luces al destruir el renderer.

### Semilla reproducible
`AppManager.newProject(mode, options)` acepta `options.seed`; si no se envía, continúa usando una semilla aleatoria. Los parámetros de generación se pasan al generador del modo correspondiente.

### Estado de exportadores revisado
JSON cubre 2D/3D; PNG cubre mapa 2D y heightmap 3D; GLB cubre mallas 3D. Los exportadores llamados Unity y Godot producen OBJ+MTL importables, no paquetes nativos de escena/proyecto. La UI expone estos formatos mediante el panel Exportar del espacio de trabajo, filtrado según el modo del proyecto.



## 19. Integración final: Voronoi configurable y verificación (2026-11-17)

- [x] Semilla opcional configurable desde el menú de creación; vacío significa semilla aleatoria y una misma semilla reproduce el mismo mapa.
- [x] Voronoi determinista y opcional disponible para vista superior, vista lateral y superficie 3D. Control de tamaño de celda e influencia desde el menú.
- [x] Voronoi queda desactivado si el usuario lo deja sin marcar, incluso si el control de influencia conserva su valor inicial.
- [x] PNG busca el material por su ID explícito (no asume que el ID coincide con el índice del array) y admite HEX de 3 o 6 dígitos.
- [x] `Renderer3D` libera las luces de escena al destruirse; luz hemisférica y direccional verificadas con `BABYLON.NullEngine` 9.28.0.
- [x] Terreno destructible verificado sobre capas visibles 2D/3D, respetando dureza/destructibilidad y conservando la capa inferior al romper una capa superior.
- [x] Tests deterministas para 2D/3D, distintos seeds, Voronoi, eraser 2D/3D, undo/redo 3D, JSON y construcción de geometría OBJ/MTL.

### Estado de exportación (revisión del ZIP)
JSON tiene serialización de mapa 2D/3D; PNG exporta raster 2D y heightmap 3D; GLB utiliza `BABYLON.GLTF2Export` y `VoxelMeshBuilder`, pero su descarga binaria extremo a extremo continúa pendiente de validación en navegador. Unity y Godot generan OBJ+MTL importables, no aún escenas/proyectos nativos. Los formatos se registran en `ExportRegistry`, `AppManager.exportProject()` los expone y el panel Exportar los presenta al usuario según el modo activo.


## 20. Material palette, workspace export UI and excavation controls (2026-11-17)

### Generation menu
- [x] The material palette is configurable before project creation. `Recomendados` restores the material palette associated with the current preset; `Todos` and `Ninguno` are explicit overrides; custom selection remains available through the checkboxes.
- [x] `materialIds` is treated as an allow-list by `ProceduralMapGenerator`. A non-empty selection never produces a material ID outside that selection. Empty explicit selection raises a descriptive error at the generator layer and is blocked by the UI.
- [x] Terrain-role fallback excludes Water (ID 4) when at least one solid terrain material is selected, preventing Water from being used as the fallback Rock material.
- [x] Empty seed means a fresh random seed for each new project. Reusing the same seed and options reproduces the same map. JSON metadata records seed, view, selected IDs, Voronoi settings and water level.
- [x] Water-level ratio is configurable. It is measured from the base of the terrain; the 2D side view converts it to its top-origin Y coordinate, while 3D uses it as the vertical water table. Top-down 2D uses its noise-based water distribution.
- [x] Fixed side-view water rasterization to pass the current X column explicitly to the water fill helper; no implicit/shared mutable column state is used.

### Export UI
- [x] A fixed lower-right project dock exposes Importar and Exportar, separated from the main tool/action toolbar.
- [x] JSON and PNG are available in 2D; JSON, PNG heightmap, GLB, Unity OBJ+MTL and Godot OBJ+MTL are available in 3D. The menu filters formats according to the active project mode.
- [x] The user can enter an output file name. The UI sanitizes filesystem-invalid characters and appends the appropriate extension. The lower-right Exportar panel opens upward from its dock.
- [x] PNG download now returns a Promise from `canvas.toBlob`; the Export panel only reports success after the file blob is available and reports encoding failures through its status element.
- Unity/Godot exports remain OBJ+MTL interchange files and are not native engine project/scene exporters. GLB uses the Babylon.js GLTF2 serializer and requires the serializer script to be available in the browser.

### Destructible terrain workflow
- [x] The `Excavar` toolbar tool is the terrain destruction workflow in both 2D and 3D. It removes the topmost visible non-air material in the brush footprint, respecting the material `destructible` flag and configured hardness/impact-energy threshold.
- [x] Pointer positions are interpolated to produce continuous excavation strokes instead of disconnected circles when pointer events are sparse.
- [x] 3D excavation marks affected chunks and neighboring boundary chunks for selective remeshing. 2D excavation recomposes the layered cell buffer.
- [x] A complete excavation stroke is grouped as a single Pointer Events history transaction and can be undone/redone.

### Verification notes
- Tested all 126 non-empty seven-material subsets except the invalid Water-only palette against 2D top-down generation; no unselected material ID was emitted.
- Tested basic three-material preset with Voronoi enabled, all-material generation including water in side/3D modes, deterministic same-seed output and changed-seed variation.
- Tested excavation on 2D and 3D layers and verified Undo/Redo restores the exact composed buffer.
- Tested exporter registry formats, JSON metadata serialization and PNG asynchronous download completion with a mocked canvas.
- JavaScript syntax check passed for all project `.js` files. An end-to-end browser session could not be kept alive in this environment, so visual browser validation remains outstanding.


## 21. Gameplay terrain destruction and runtime canvas dimensions (2026-11-17)

### Runtime destruction API
- [x] `AppManager.explodeTerrain(center, options)` removes a radial region (circle in 2D, sphere in 3D) with configurable radius, energy, and distance falloff.
- [x] `AppManager.applyProjectileImpact(center, options)` provides a smaller point-impact preset for projectile or rigid-body collision callbacks.
- [x] `AppManager.drillTerrain(start, end, options)` removes a capsule along a segment for drills, beams, and tunnels in 2D/3D.
- [x] `AppManager.damageTerrain(center, options)` is a general explosion-style alias. `MapLayerManager` exposes the same operations and records each call as one history transaction.
- [x] Damage targets the topmost visible non-air layer at each cell/voxel. It checks `destructible` and material `hardness`, clears the impacted material, reveals lower layers, updates masks, and selectively remeshes touched 3D chunks plus boundary neighbors.
- [x] The manual **Excavar** tool remains unchanged and continues to provide continuous pointer strokes.
- [x] Gameplay methods return `{ changedCount, dirtyChunks }` so callers can detect whether terrain changed and inspect affected 3D chunks. Coordinates are cell/voxel grid coordinates.
- [ ] Dynamic debris, rigid-body fragments, and physical collapse are outside this terrain-data API and require a physics/gameplay subsystem.

### Runtime canvas resizing
- [x] A workspace **Tamaño** panel exposes 2D width/height and 3D X/Y/Z dimensions. It changes map storage dimensions, not camera zoom.
- [x] The resize preserves all overlapping cell/voxel data across paint layers and filter masks; areas added by growth are initialized as air and areas removed by shrink are clipped.
- [x] Resize is a HistoryManager action and supports Undo/Redo, including dimension metadata and typed-array buffers.
- [x] 2D re-renders and fits the world after resize. 3D recreates the grid, pick plane, bounds and axes, refits the camera, and rebuilds chunks.
- [x] 2D limits: 16-4096 cells per axis, maximum 4,194,304 cells. 3D limits: 8-512 voxels per axis, maximum 4,194,304 voxels. Non-numeric and excessive dimensions are rejected.
- [x] Package-release script continues excluding `Assets/CURRENT LOGO.png`.

### Verification
- 2D explosion removes top-layer cells and reveals the underlying material; Undo restores the layer exactly.
- 3D capsule drilling and projectile impact remove voxels; Undo restores exact voxel data.
- 2D and 3D resize preserve overlapping data and pass Undo/Redo for dimension and buffer state.
- Excessive 3D volume is rejected before allocation.
- Browser visual validation remains necessary for final viewport inspection; automated runtime checks cover the data and manager layers.


## 22. Workspace layout and native map import (2026-11-17)

- [x] The workspace **Tamaño** shortcut is docked at the lower-left corner; its dimension panel opens upward from that corner.
- [x] **Importar** and **Exportar** are docked at the lower-right corner, independently of the editing toolbar. The export panel opens upward from its dock. Import is also available directly from the initial project menu.
- [x] The initial menu uses a wider two-column layout (mode selection and procedural settings) and removes the menu card's vertical scrollbar. Responsive compact layouts are provided for smaller viewports.
- [x] Import accepts native Procedural Field Maker JSON maps (2D and 3D, version 1). It restores dimensions, cell size/chunk size, materials, seed, generation metadata and cell/voxel contents.
- [x] Import validates the format, version, dimensions, payload length, material IDs and 4,194,304-element limit before replacing an open project. Invalid imports leave the current project intact.
- [x] JSON import restores the flattened composed map as a single editable base layer. It does not reconstruct the original editing layer stack or masks because the current JSON exporter serializes the composed map rather than layer history.
- [x] JSON export now includes the 2D cell size so a re-import preserves the world scale.
- [x] Import is currently limited to native `.json` project files. PNG remains an image/heightmap interchange export and is not treated as a complete editable project format.

### Verification
- Tested native JSON round-trip import for 2D and 3D maps, including dimensions, cellSize/chunkSize, material definitions and seed values.
- Tested rejection of invalid buffer sizes and dimensions, and confirmed an invalid import does not close or replace the current project.
- JavaScript syntax and HTML local script references were checked after UI changes. Browser visual validation is still required for final layout confirmation.

## 21. Selección múltiple, traslación de capas y herramientas de destrucción en el editor (2026-11-17)

- [x] `MapLayerManager` mantiene una selección de varias capas sin cambiar la semántica de capa activa para las herramientas de pintura.
- [x] El panel de capas permite seleccionar por casillas, usar Ctrl/Cmd + clic para agregar/quitar capas y Shift + clic para seleccionar un rango; incluye acciones para seleccionar todas o volver a una sola.
- [x] `MoveTool` traslada el contenido de las capas seleccionadas en 2D y 3D, incluyendo buffers de máscaras, con recorte en los límites del lienzo e historial Undo/Redo.
- [x] El movimiento trabaja sobre celdas/vóxeles y no sobre la cámara. Un arrastre acumula una única transacción de historial mediante el controlador Pointer Events.
- [x] Se agregan `TerrainBlastTool` (clic para explosión/cráter) y `TerrainDrillTool` (arrastrar para crear un túnel), con ventanas de configuración para radio, energía y caída de energía.
- [x] La herramienta `Eraser`/`Excavar` continúa disponible para excavación manual continua.
- [x] La guía de navegación del editor explica cómo usar Mover, Explosión, Taladro y Excavar; las operaciones de destrucción siguen respetando `destructible` y `hardness` de los materiales.
- [x] Pruebas de regresión en buffers 2D/3D: selección múltiple, traslación de capas y máscaras, recorte de límites, Undo/Redo y despacho de Move/Blast/Drill.


## 23. Pipeline de terreno híbrido 2D de producción (2026-11-17)

Este apartado reemplaza las iteraciones experimentales anteriores de triangulación Delaunay/alpha y Earcut como relleno del terreno.

### Fuente de verdad y contornos
- [x] `MapData2D.cells` sigue siendo la fuente de verdad para materiales, colisiones, edición, destrucción e historial.
- [x] `MarchingSquares2D` extrae contornos cerrados por material desde la grilla canónica.
- [x] `PolylineSimplifier2D` aplica prefiltrado radial y Ramer-Douglas-Peucker para reducir puntos de contorno sin cambiar los datos originales.
- [x] Los contornos son geometría derivada; nunca reemplazan los datos de las celdas.

### Malla de relleno exacta
- [x] `TerrainMeshBuilder2D` genera tramos horizontales contiguos de un solo material y combina verticalmente los tramos idénticos en rectángulos.
- [x] Cada rectángulo homogéneo se triangula en dos triángulos. Los triángulos se mantienen dentro del rectángulo que contiene únicamente el mismo material.
- [x] La estrategia no puede cubrir aire, cráteres, túneles ni celdas de otro material, porque sus rectángulos se construyen directamente desde las celdas sólidas contiguas.
- [x] Los cambios de terreno reconstruyen la malla derivada a partir del buffer compuesto actualizado; el buffer de grilla permanece canónico.
- [x] Para mapas de más de 262.144 celdas o más de 60.000 rectángulos, el builder cambia al renderer directo de grilla para limitar memoria y cantidad de primitivas.

### Algoritmos excluidos del camino de renderizado
- Delaunay/Alpha Shapes no se utilizan para rellenar el terreno de producción: una triangulación de nube de puntos no garantiza por sí sola el respeto exacto de cada isla, hueco y frontera de material de la grilla.
- Earcut no se utiliza porque la malla de rectángulos homogéneos evita la necesidad de puentear huecos de polígonos para el relleno rasterizado.
- Quadtree no se utiliza todavía para reconstrucción local; mantener una estructura espacial sin un flujo de dirty-region correcto añadiría complejidad sin beneficio demostrado.
- El Voronoi procedural de la generación de mapas se mantiene separado: sigue siendo útil para distribuir regiones/materiales, pero no participa en la triangulación del relleno.

### Límites de alcance
- El pipeline híbrido se aplica a terreno 2D.
- El terreno 3D mantiene vóxeles y mallas por chunks en Babylon.js; no se marca Marching Cubes ni Alpha Shapes 3D como implementado.
- No se incorpora simulación de escombros, rigid bodies ni colapso físico.

### Verificación de esta revisión
- Se probaron 61 mapas sintéticos: 20 semillas para cada patrón de superficie, ruido mult material y checkerboard, más un mapa de superficie de 128×80.
- Para cada mapa se verificó que cada rectángulo contiene celdas del mismo material, que no existen rectángulos solapados y que la unión de rectángulos cubre exactamente las celdas no aire.
- Se verificó que el número de triángulos es exactamente dos por rectángulo y que la malla no introduce cobertura sobre aire ni mezcla materiales.
- Se verificó el caso de un bloque sólido, material multicolor, islas, huecos y patrones de alta frecuencia.
- La inspección visual integral en Chromium sigue pendiente; la captura compartida motivó esta sustitución del relleno experimental.

### Referencias de diseño aportadas
- Marching Squares: reconstrucción de contornos desde la grilla binaria/material.
- Simplify.js: https://mourner.github.io/simplify-js/ (se usa el enfoque radial + Ramer-Douglas-Peucker, con implementación interna propia).
- Earcut: https://github.com/mapbox/earcut (evaluado, no usado por el relleno de producción).
- Delaunator: https://mapbox.github.io/delaunator/ (evaluado, no usado por el relleno de producción).
- Demostración de terreno destructible/quadtree: https://brotochola.github.io/destructible_terrain_2d/ (referencia arquitectónica; la subdivisión quadtree no se activó porque no aporta todavía a la ruta de render validada).
- Voronoi/Delaunay/Alpha Shapes: https://www.youtube.com/watch?v=-XCVn73p3xs (Voronoi permanece como técnica de generación procedural; Delaunay y Alpha Shapes no se usan en el relleno del terreno).


## 24. Generation presets, expanded materials and tool-path optimization (2026-11-28)

### Procedural presets
- [x] `ProceduralMapGenerator` exposes `continent`, `mountains`, `islands`, `archipelago`, `desert`, `snowy`, and `caverns` presets through the project-creation UI and the regeneration panel.
- [x] Islands and Archipelago are supported in 2D top-down and 3D. Island centers and coast variation are derived from the map seed; Water is emitted only when Water is selected, otherwise off-island regions remain air.
- [x] Caverns is supported in 2D side-view and 3D and explicitly enables the cave-generation pass. Other presets leave caves disabled unless the caller explicitly requests them.
- [x] Mountains, Desert and Snowy use distinct elevation/material distributions. The top-down Desert preset is calibrated to the sampled FBM value range so it visibly distributes sand, earth, rock and dark stone rather than collapsing to a single sand material.
- [x] Preset compatibility is validated before project creation and terrain regeneration: Islands/Archipelago require 2D top-down or 3D; Caverns requires 2D side-view or 3D.

### Material palette
- [x] Stable material IDs are preserved: Sand 1, Earth 2, Rock 3, Water 4, Pasto 5, Snow 6, Dark Stone 7. Existing IDs are not renumbered.
- [x] Top-down and surface distribution use the expanded material roles; the palette retains a deterministic fallback when a selected preset excludes optional materials.
- [x] Explicit generation palettes are treated as an allow-list. Water-only palettes are rejected by the generator and UI because at least one solid material is required.
- [x] Generation metadata preserves preset, seed, view, material IDs, Voronoi settings, water level and cave state for native JSON export/reproduction.

### Tool performance
- [x] `NoiseBrush` caches its noise generator by seed and reuses precomputed 2D disk/3D sphere offsets for recent brush radii. The cache is bounded to eight entries.
- [x] Brush and NoiseBrush avoid committing/recomposing/rendering when the current sample produces no changed cells.
- [x] Brush returns changed-cell counts and touched 3D chunks. `MapLayerManager.commitChanges()` accepts the known dirty set and refreshes the layer render snapshot without scanning every voxel to rediscover changes.
- [x] The Magic Wand worker passes its dirty-chunk set to the layer manager, avoiding a full-volume diff scan before selective remeshing.
- [x] Uniform radius edits skip per-cell square-root distance calculations. Falloff operations calculate normalized distance only when requested.
- [x] Capsule edits precompute the segment vector and squared length once; per-cell evaluation uses scalar projection and squared distance without allocating temporary vectors.
- [x] Material lookup is cached in `TerrainModificationEngine` and `MapLayerManager`. Top-visible layer selection uses reverse iteration; filter-mask lookup scans from the end without allocating temporary arrays for each voxel.
- [x] Renderer3D accepts both comma-separated worker/tool chunk keys and underscore-separated MapLayerManager keys.
- [x] MoveTool closes its pointer history transaction on pointer-up, ensuring one complete drag is one Undo/Redo action.

### Verification
- Generated every compatible preset in 2D top-down, 2D side-view and 3D; incompatible view/preset combinations were skipped or rejected by the validator.
- Verified same-seed determinism in 2D and 3D for all seven presets.
- Tested 126 non-empty subsets of the seven material IDs, excluding Water-only; no unselected material ID was emitted. Tested Water-only rejection.
- Verified Desert top-down distributes at least three distinct solid material roles; Snowy uses Snow and Dark Stone.
- Compared radius and capsule iterators against brute-force 2D/3D references and confirmed exact cell coverage and distance ratios.
- Verified Brush's changed-count prevents a duplicate write from triggering another commit.
- Browser visual validation remains necessary; the generated maps and tool algorithms were tested through deterministic runtime harnesses.


## 25. Preset and tool optimization regression verification (2026-11-28)

- [x] The seven procedural presets were regenerated with deterministic seeds in every compatible view: Continent, Mountains, Islands, Archipelago, Desert, Snowy and Caverns.
- [x] Same-seed buffers match and different seeds change terrain in both 2D and 3D. Islands/Archipelago are constrained to 2D top-down and 3D; Caverns are constrained to 2D side-view and 3D.
- [x] All 126 valid non-empty material allow-lists were exercised (all seven IDs, excluding the invalid Water-only selection). No generated cell/voxel used an unselected material ID.
- [x] Desert top-down visibly distributes Sand, Earth, Rock and Dark Stone; Snowy top-down includes Snow and Dark Stone.
- [x] Radius and capsule iteration match brute-force 2D/3D reference implementations, including distance ratios.
- [x] NoiseBrush reuses its NoiseGenerator for an unchanged seed, reuses precomputed disk/sphere offsets, and keeps its offset cache bounded to eight entries.
- [x] Repeated Brush application over already-painted cells reports zero changes, avoiding redundant commit/recomposition/render work.
- [x] 2D and 3D layered destruction reveals the material below and supports exact Undo/Redo restoration. 3D destruction sends dirty chunk keys to the selective renderer.
- [x] Renderer3D accepts both comma-separated and underscore-separated dirty chunk keys. MoveTool completes its history transaction on pointer-up.
- [x] JavaScript syntax passed for all 61 source scripts; all 59 local script references in `index.html` resolve.
- [x] `package-release.sh` excludes `Assets/CURRENT LOGO.png` and nested copies.
- Browser visual validation remains necessary; this verification used deterministic Node runtime harnesses and static checks.


## 26. Preset-specific material palettes (2026-11-28)

- [x] Each procedural preset defines a recommended material allow-list; changing the preset checks only those materials and unchecks materials unrelated to that preset.
- [x] Continent recommends Sand, Earth, Rock, Water and Pasto (IDs 1, 2, 3, 4, 5).
- [x] Mountains recommends Earth, Rock, Pasto, Snow and Dark Stone (IDs 2, 3, 5, 6, 7).
- [x] Islands and Archipelago recommend Sand, Earth, Rock, Water and Pasto (IDs 1, 2, 3, 4, 5).
- [x] Desert recommends Sand, Earth, Rock and Dark Stone (IDs 1, 2, 3, 7).
- [x] Snowy recommends Earth, Rock, Pasto, Snow and Dark Stone (IDs 2, 3, 5, 6, 7).
- [x] Caverns recommends Earth, Rock and Dark Stone (IDs 2, 3, 7).
- [x] The creation menu and regeneration panel use the same palette rules. Reopening regeneration restores the palette saved in map generation metadata.
- [x] Users can customize the recommended selection after changing the preset. The `Recomendados` control restores the palette for the currently selected preset; `Todos` and `Ninguno` remain explicit overrides.
- [x] Generator output is checked against the user-selected material allow-list in every compatible preset/view; unselected materials are never emitted.

### Verification
- Verified all seven preset selections in both creation and regeneration UI logic.
- Generated 18 compatible preset/view combinations (2D top, 2D side and 3D as applicable) and confirmed every non-air material ID belongs to the selected palette.
- Confirmed that the preset defaults no longer select all seven materials and that manual checkbox customization is preserved until the preset changes or `Recomendados` is selected.
