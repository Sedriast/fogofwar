const DEFAULT_LAYERS = ['map', 'grid', 'fog', 'tokens'];

const IDENTITY_MATRIX = Object.freeze({
  a: 1,
  b: 0,
  c: 0,
  d: 1,
  e: 0,
  f: 0,
});

function clamp(value, min, max) {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

export class MapEngine {
  constructor(options) {
    const {
      container,
      layers = DEFAULT_LAYERS,
      camera = {},
      pixelRatioCap = 2,
      clearColor = 'transparent',
    } = options || {};

    if (!container || !(container instanceof HTMLElement)) {
      throw new Error('MapEngine requires a valid container HTMLElement.');
    }

    this.container = container;
    this.pixelRatioCap = pixelRatioCap;
    this.clearColor = clearColor;

    this.camera = {
      x: camera.x ?? 0,
      y: camera.y ?? 0,
      zoom: camera.zoom ?? 1,
      minZoom: camera.minZoom ?? 0.2,
      maxZoom: camera.maxZoom ?? 4,
    };

    this.cssWidth = 1;
    this.cssHeight = 1;
    this.dpr = 1;

    this.layers = new Map();
    this.layerOrder = layers.slice();

    this.running = false;
    this.framePending = false;
    this.renderRequested = true;

    this._scratchWorld = { x: 0, y: 0 };
    this._scratchScreen = { x: 0, y: 0 };
    this._scratchDeviceRect = { x: 0, y: 0, w: 0, h: 0 };

    this._onResizeObserved = () => {
      this.resize();
    };

    this._tick = () => {
      this.framePending = false;
      if (!this.running) return;

      if (this.renderRequested) {
        this.renderRequested = false;
        this.render();
      }

      if (this.running && this._hasDirtyLayers()) {
        this._requestFrame();
      }
    };

    this._buildLayerStack();
    this.resize();

    this.resizeObserver = new ResizeObserver(this._onResizeObserved);
    this.resizeObserver.observe(this.container);
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.requestRender();
  }

  stop() {
    this.running = false;
  }

  destroy() {
    this.stop();

    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }

    const iterator = this.layers.values();
    let next = iterator.next();
    while (!next.done) {
      const layer = next.value;
      if (layer.canvas.parentElement === this.container) {
        this.container.removeChild(layer.canvas);
      }
      next = iterator.next();
    }

    this.layers.clear();
  }

  resize() {
    const rect = this.container.getBoundingClientRect();
    this.cssWidth = Math.max(1, Math.floor(rect.width));
    this.cssHeight = Math.max(1, Math.floor(rect.height));
    this.dpr = Math.min(window.devicePixelRatio || 1, this.pixelRatioCap);

    const iterator = this.layers.values();
    let next = iterator.next();
    while (!next.done) {
      const layer = next.value;
      const buffer = layer.buffer;
      const canvas = layer.canvas;

      canvas.width = this.cssWidth * this.dpr;
      canvas.height = this.cssHeight * this.dpr;
      canvas.style.width = `${this.cssWidth}px`;
      canvas.style.height = `${this.cssHeight}px`;

      buffer.width = this.cssWidth * this.dpr;
      buffer.height = this.cssHeight * this.dpr;

      layer.dirty = true;
      layer.dirtyRect = null;

      next = iterator.next();
    }

    this.requestRender();
  }

  setRenderer(layerName, renderer, options = {}) {
    const layer = this.layers.get(layerName);
    if (!layer) {
      throw new Error(`Layer '${layerName}' is not registered.`);
    }

    layer.renderer = renderer;
    layer.cameraSensitive = options.cameraSensitive ?? true;
    layer.cacheEnabled = options.cacheEnabled ?? true;
    layer.dirty = true;
    layer.dirtyRect = null;

    this.requestRender();
  }

  setLayerVisibility(layerName, visible) {
    const layer = this.layers.get(layerName);
    if (!layer) return;

    layer.visible = visible;
    layer.canvas.style.display = visible ? 'block' : 'none';

    if (visible) {
      layer.dirty = true;
      this.requestRender();
    }
  }

  setCamera(nextCamera) {
    const oldX = this.camera.x;
    const oldY = this.camera.y;
    const oldZoom = this.camera.zoom;

    if (typeof nextCamera.x === 'number') this.camera.x = nextCamera.x;
    if (typeof nextCamera.y === 'number') this.camera.y = nextCamera.y;
    if (typeof nextCamera.zoom === 'number') {
      this.camera.zoom = clamp(nextCamera.zoom, this.camera.minZoom, this.camera.maxZoom);
    }

    if (oldX !== this.camera.x || oldY !== this.camera.y || oldZoom !== this.camera.zoom) {
      this._markCameraSensitiveDirty();
      this.requestRender();
    }
  }

  panBy(dx, dy) {
    this.setCamera({
      x: this.camera.x + dx,
      y: this.camera.y + dy,
    });
  }

  zoomAt(screenX, screenY, deltaZoom) {
    const oldZoom = this.camera.zoom;
    const nextZoom = clamp(oldZoom + deltaZoom, this.camera.minZoom, this.camera.maxZoom);
    if (nextZoom === oldZoom) return;

    const local = this._screenToLocal(screenX, screenY, true);

    this.camera.x = local.x - (local.x - this.camera.x) * (nextZoom / oldZoom);
    this.camera.y = local.y - (local.y - this.camera.y) * (nextZoom / oldZoom);
    this.camera.zoom = nextZoom;

    this._markCameraSensitiveDirty();
    this.requestRender();
  }

  markLayerDirty(layerName, dirtyWorldRect = null) {
    const layer = this.layers.get(layerName);
    if (!layer) return;

    layer.dirty = true;
    layer.dirtyRect = dirtyWorldRect;
    this.requestRender();
  }

  markAllDirty() {
    const iterator = this.layers.values();
    let next = iterator.next();
    while (!next.done) {
      next.value.dirty = true;
      next.value.dirtyRect = null;
      next = iterator.next();
    }
    this.requestRender();
  }

  requestRender() {
    this.renderRequested = true;
    this._requestFrame();
  }

  screenToWorld(screenX, screenY, isClientCoordinates = true) {
    const local = this._screenToLocal(screenX, screenY, isClientCoordinates);
    this._scratchWorld.x = (local.x - this.camera.x) / this.camera.zoom;
    this._scratchWorld.y = (local.y - this.camera.y) / this.camera.zoom;
    return this._scratchWorld;
  }

  worldToScreen(worldX, worldY) {
    this._scratchScreen.x = worldX * this.camera.zoom + this.camera.x;
    this._scratchScreen.y = worldY * this.camera.zoom + this.camera.y;
    return this._scratchScreen;
  }

  getWorldMatrix() {
    return {
      a: this.camera.zoom,
      b: 0,
      c: 0,
      d: this.camera.zoom,
      e: this.camera.x,
      f: this.camera.y,
    };
  }

  render() {
    let orderIndex = 0;
    while (orderIndex < this.layerOrder.length) {
      const name = this.layerOrder[orderIndex];
      const layer = this.layers.get(name);
      if (!layer || !layer.visible) {
        orderIndex += 1;
        continue;
      }

      if (!layer.dirty) {
        orderIndex += 1;
        continue;
      }

      this._renderLayer(layer);
      layer.dirty = false;
      layer.dirtyRect = null;
      orderIndex += 1;
    }
  }

  _requestFrame() {
    if (!this.running || this.framePending) return;

    this.framePending = true;
    requestAnimationFrame(this._tick);
  }

  _buildLayerStack() {
    const containerStyle = this.container.style;
    if (containerStyle.position === '') {
      containerStyle.position = 'relative';
    }
    if (containerStyle.overflow === '') {
      containerStyle.overflow = 'hidden';
    }

    let z = 0;
    while (z < this.layerOrder.length) {
      const layerName = this.layerOrder[z];
      const canvas = document.createElement('canvas');
      canvas.style.position = 'absolute';
      canvas.style.top = '0';
      canvas.style.left = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.zIndex = `${z}`;
      canvas.style.pointerEvents = 'none';

      const ctx = canvas.getContext('2d', {
        alpha: true,
        desynchronized: true,
      });

      if (!ctx) {
        throw new Error(`Layer '${layerName}' cannot get a 2D rendering context.`);
      }

      const buffer = document.createElement('canvas');
      const bufferCtx = buffer.getContext('2d', {
        alpha: true,
        desynchronized: true,
      });

      if (!bufferCtx) {
        throw new Error(`Layer '${layerName}' cannot get a 2D buffer context.`);
      }

      this.container.appendChild(canvas);

      this.layers.set(layerName, {
        name: layerName,
        canvas,
        ctx,
        buffer,
        bufferCtx,
        renderer: null,
        dirty: true,
        dirtyRect: null,
        cacheEnabled: true,
        cameraSensitive: true,
        visible: true,
      });

      z += 1;
    }
  }

  _renderLayer(layer) {
    const targetCtx = layer.cacheEnabled ? layer.bufferCtx : layer.ctx;
    const matrix = layer.cameraSensitive ? this.getWorldMatrix() : IDENTITY_MATRIX;

    // Clear only the required region when a dirty rectangle is provided.
    if (layer.dirtyRect) {
      this._clearDirtyRect(targetCtx, matrix, layer.dirtyRect);
    } else {
      this._clearAll(targetCtx);
    }

    targetCtx.setTransform(
      matrix.a * this.dpr,
      matrix.b,
      matrix.c,
      matrix.d * this.dpr,
      matrix.e * this.dpr,
      matrix.f * this.dpr
    );

    if (typeof layer.renderer === 'function') {
      layer.renderer({
        ctx: targetCtx,
        camera: this.camera,
        worldMatrix: matrix,
        dirtyRect: layer.dirtyRect,
        engine: this,
        layerName: layer.name,
      });
    }

    if (layer.cacheEnabled) {
      this._clearAll(layer.ctx);
      layer.ctx.drawImage(layer.buffer, 0, 0);
    }
  }

  _clearAll(ctx) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (this.clearColor !== 'transparent') {
      ctx.fillStyle = this.clearColor;
      ctx.fillRect(0, 0, this.cssWidth * this.dpr, this.cssHeight * this.dpr);
      return;
    }

    ctx.clearRect(0, 0, this.cssWidth * this.dpr, this.cssHeight * this.dpr);
  }

  _clearDirtyRect(ctx, matrix, worldRect) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    if (!matrix || matrix === IDENTITY_MATRIX) {
      this._scratchDeviceRect.x = worldRect.x * this.dpr;
      this._scratchDeviceRect.y = worldRect.y * this.dpr;
      this._scratchDeviceRect.w = worldRect.w * this.dpr;
      this._scratchDeviceRect.h = worldRect.h * this.dpr;
    } else {
      const x = (worldRect.x * matrix.a + matrix.e) * this.dpr;
      const y = (worldRect.y * matrix.d + matrix.f) * this.dpr;
      const w = worldRect.w * matrix.a * this.dpr;
      const h = worldRect.h * matrix.d * this.dpr;

      this._scratchDeviceRect.x = x - 2;
      this._scratchDeviceRect.y = y - 2;
      this._scratchDeviceRect.w = w + 4;
      this._scratchDeviceRect.h = h + 4;
    }

    ctx.clearRect(
      this._scratchDeviceRect.x,
      this._scratchDeviceRect.y,
      this._scratchDeviceRect.w,
      this._scratchDeviceRect.h
    );
  }

  _screenToLocal(screenX, screenY, isClientCoordinates) {
    if (!isClientCoordinates) {
      return { x: screenX, y: screenY };
    }

    const rect = this.container.getBoundingClientRect();
    return {
      x: screenX - rect.left,
      y: screenY - rect.top,
    };
  }

  _markCameraSensitiveDirty() {
    const iterator = this.layers.values();
    let next = iterator.next();
    while (!next.done) {
      if (next.value.cameraSensitive) {
        next.value.dirty = true;
        next.value.dirtyRect = null;
      }
      next = iterator.next();
    }
  }

  _hasDirtyLayers() {
    if (this.renderRequested) return true;

    const iterator = this.layers.values();
    let next = iterator.next();
    while (!next.done) {
      if (next.value.dirty) return true;
      next = iterator.next();
    }

    return false;
  }
}

export function createMapEngine(options) {
  return new MapEngine(options);
}
