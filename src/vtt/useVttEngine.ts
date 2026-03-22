import { useCallback, useEffect, useRef } from 'react';
import type { TokenMetaStore, TokenWorldStore } from './VttEngineContext';

type LayerKind = 'map' | 'grid' | 'fog' | 'tokens';

type LayerRefs = Record<LayerKind, React.RefObject<HTMLCanvasElement | null>>;

export type CameraState = {
  x: number;
  y: number;
  zoom: number;
};

export type PointerPayload = {
  clientX: number;
  clientY: number;
  button?: number;
};

export type WheelPayload = {
  clientX: number;
  clientY: number;
  deltaY: number;
};

type EngineOptions = {
  containerRef: React.RefObject<HTMLDivElement | null>;
  layerRefs: LayerRefs;
  wallsRef: React.MutableRefObject<Float32Array>;
  tokenMetaRef: React.MutableRefObject<TokenMetaStore>;
  tokenWorldRef: React.MutableRefObject<TokenWorldStore>;
};

type VttEngineApi = {
  onPointerDown: (event: PointerPayload) => void;
  onPointerMove: (event: PointerPayload) => void;
  onPointerUp: () => void;
  onWheel: (event: WheelPayload) => void;
  worldFromScreen: (x: number, y: number) => { x: number; y: number };
  requestFrame: () => void;
};

type RayHit = {
  x: Float32Array;
  y: Float32Array;
  angle: Float32Array;
  order: Uint32Array;
  count: number;
};

class VttEngine {
  private readonly containerRef: React.RefObject<HTMLDivElement | null>;
  private readonly layerRefs: LayerRefs;
  private readonly wallsRef: React.MutableRefObject<Float32Array>;
  private readonly tokenMetaRef: React.MutableRefObject<TokenMetaStore>;
  private readonly tokenWorldRef: React.MutableRefObject<TokenWorldStore>;

  private mapCtx: CanvasRenderingContext2D | null = null;
  private gridCtx: CanvasRenderingContext2D | null = null;
  private fogCtx: CanvasRenderingContext2D | null = null;
  private tokenCtx: CanvasRenderingContext2D | null = null;

  private width = 1;
  private height = 1;
  private dpr = 1;
  private frameId = 0;
  private running = false;
  private needsRender = true;

  private readonly camera: CameraState = { x: 0, y: 0, zoom: 1 };
  private dragging = false;
  private dragLastX = 0;
  private dragLastY = 0;

  private readonly light = { x: 280, y: 220 };
  private readonly viewportWorld = {
    minX: 0,
    minY: 0,
    maxX: 0,
    maxY: 0,
  };

  private readonly rayHits: RayHit = {
    x: new Float32Array(8192),
    y: new Float32Array(8192),
    angle: new Float32Array(8192),
    order: new Uint32Array(8192),
    count: 0,
  };

  // Buffers reutilizados para no alocar por frame.
  private readonly math = {
    ax: 0,
    ay: 0,
    bx: 0,
    by: 0,
    cx: 0,
    cy: 0,
    dx: 0,
    dy: 0,
    denominator: 0,
    t: 0,
    u: 0,
    bestT: 0,
    bestX: 0,
    bestY: 0,
    rayX: 0,
    rayY: 0,
    baseAngle: 0,
  };

  constructor(options: EngineOptions) {
    this.containerRef = options.containerRef;
    this.layerRefs = options.layerRefs;
    this.wallsRef = options.wallsRef;
    this.tokenMetaRef = options.tokenMetaRef;
    this.tokenWorldRef = options.tokenWorldRef;
  }

  public start() {
    if (this.running) {
      return;
    }

    this.bindContexts();
    this.resize();
    this.running = true;
    this.tick();
  }

  public stop() {
    this.running = false;
    if (this.frameId) {
      cancelAnimationFrame(this.frameId);
      this.frameId = 0;
    }
  }

  public resize() {
    const container = this.containerRef.current;
    if (!container) {
      return;
    }

    const rect = container.getBoundingClientRect();
    this.dpr = window.devicePixelRatio || 1;

    this.width = Math.max(1, Math.floor(rect.width));
    this.height = Math.max(1, Math.floor(rect.height));

    const refs = this.layerRefs;
    const canvases = [refs.map.current, refs.grid.current, refs.fog.current, refs.tokens.current];
    for (let i = 0; i < canvases.length; i += 1) {
      const canvas = canvases[i];
      if (!canvas) {
        continue;
      }
      canvas.width = this.width * this.dpr;
      canvas.height = this.height * this.dpr;
      canvas.style.width = `${this.width}px`;
      canvas.style.height = `${this.height}px`;

      const ctx = canvas.getContext('2d');
      if (!ctx) {
        continue;
      }
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.imageSmoothingEnabled = false;
    }

    this.needsRender = true;
  }

  public requestFrame() {
    this.needsRender = true;
  }

  public onPointerDown(event: PointerPayload) {
    if (event.button === 1 || event.button === 2) {
      this.dragging = true;
      this.dragLastX = event.clientX;
      this.dragLastY = event.clientY;
      return;
    }

    const local = this.localPoint(event.clientX, event.clientY);
    const world = this.worldFromScreen(local.x, local.y);
    this.light.x = world.x;
    this.light.y = world.y;
    this.needsRender = true;
  }

  public onPointerMove(event: PointerPayload) {
    if (this.dragging) {
      const dx = event.clientX - this.dragLastX;
      const dy = event.clientY - this.dragLastY;
      this.dragLastX = event.clientX;
      this.dragLastY = event.clientY;
      this.camera.x += dx;
      this.camera.y += dy;
      this.needsRender = true;
      return;
    }

    const local = this.localPoint(event.clientX, event.clientY);
    const world = this.worldFromScreen(local.x, local.y);
    this.light.x = world.x;
    this.light.y = world.y;
    this.needsRender = true;
  }

  public onPointerUp() {
    this.dragging = false;
  }

  public onWheel(event: WheelPayload) {
    const local = this.localPoint(event.clientX, event.clientY);
    const oldZoom = this.camera.zoom;
    const nextZoom = Math.max(0.2, Math.min(3.4, oldZoom - event.deltaY * 0.001));
    if (nextZoom === oldZoom) {
      return;
    }

    this.camera.x = local.x - (local.x - this.camera.x) * (nextZoom / oldZoom);
    this.camera.y = local.y - (local.y - this.camera.y) * (nextZoom / oldZoom);
    this.camera.zoom = nextZoom;
    this.needsRender = true;
  }

  public worldFromScreen(x: number, y: number) {
    return {
      x: (x - this.camera.x) / this.camera.zoom,
      y: (y - this.camera.y) / this.camera.zoom,
    };
  }

  private bindContexts() {
    this.mapCtx = this.layerRefs.map.current?.getContext('2d') ?? null;
    this.gridCtx = this.layerRefs.grid.current?.getContext('2d') ?? null;
    this.fogCtx = this.layerRefs.fog.current?.getContext('2d') ?? null;
    this.tokenCtx = this.layerRefs.tokens.current?.getContext('2d') ?? null;
  }

  private tick = () => {
    if (!this.running) {
      return;
    }

    if (this.needsRender) {
      this.draw();
      this.needsRender = false;
    }

    this.frameId = requestAnimationFrame(this.tick);
  };

  private applyWorldTransform(ctx: CanvasRenderingContext2D) {
    ctx.setTransform(
      this.dpr * this.camera.zoom,
      0,
      0,
      this.dpr * this.camera.zoom,
      this.dpr * this.camera.x,
      this.dpr * this.camera.y
    );
  }

  private clearScreen(ctx: CanvasRenderingContext2D) {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, this.width * this.dpr, this.height * this.dpr);
  }

  private draw() {
    if (!this.mapCtx || !this.gridCtx || !this.fogCtx || !this.tokenCtx) {
      return;
    }

    const mapCtx = this.mapCtx;
    const gridCtx = this.gridCtx;
    const fogCtx = this.fogCtx;
    const tokenCtx = this.tokenCtx;

    this.clearScreen(mapCtx);
    this.clearScreen(gridCtx);
    this.clearScreen(fogCtx);
    this.clearScreen(tokenCtx);

    this.applyWorldTransform(mapCtx);
    this.applyWorldTransform(gridCtx);
    this.applyWorldTransform(fogCtx);
    this.applyWorldTransform(tokenCtx);

    this.computeViewportWorldBounds();
    this.drawMap(mapCtx);
    this.drawGrid(gridCtx);
    this.drawTokens(tokenCtx);
    this.drawFog(fogCtx);
  }

  private computeViewportWorldBounds() {
    const worldA = this.worldFromScreen(0, 0);
    const worldB = this.worldFromScreen(this.width, this.height);
    this.viewportWorld.minX = Math.min(worldA.x, worldB.x);
    this.viewportWorld.maxX = Math.max(worldA.x, worldB.x);
    this.viewportWorld.minY = Math.min(worldA.y, worldB.y);
    this.viewportWorld.maxY = Math.max(worldA.y, worldB.y);
  }

  private drawMap(ctx: CanvasRenderingContext2D) {
    const width = this.viewportWorld.maxX - this.viewportWorld.minX;
    const height = this.viewportWorld.maxY - this.viewportWorld.minY;

    ctx.fillStyle = '#0f1524';
    ctx.fillRect(this.viewportWorld.minX - 200, this.viewportWorld.minY - 200, width + 400, height + 400);

    const gradient = ctx.createLinearGradient(0, this.viewportWorld.minY, 0, this.viewportWorld.maxY);
    gradient.addColorStop(0, 'rgba(38, 64, 88, 0.35)');
    gradient.addColorStop(1, 'rgba(18, 31, 45, 0.15)');
    ctx.fillStyle = gradient;
    ctx.fillRect(this.viewportWorld.minX - 200, this.viewportWorld.minY - 200, width + 400, height + 400);
  }

  private drawGrid(ctx: CanvasRenderingContext2D) {
    const spacing = 64;
    const startX = Math.floor(this.viewportWorld.minX / spacing) * spacing;
    const endX = Math.ceil(this.viewportWorld.maxX / spacing) * spacing;
    const startY = Math.floor(this.viewportWorld.minY / spacing) * spacing;
    const endY = Math.ceil(this.viewportWorld.maxY / spacing) * spacing;

    ctx.beginPath();
    ctx.strokeStyle = 'rgba(190, 220, 245, 0.18)';
    ctx.lineWidth = 1 / this.camera.zoom;

    for (let x = startX; x <= endX; x += spacing) {
      ctx.moveTo(x, startY);
      ctx.lineTo(x, endY);
    }

    for (let y = startY; y <= endY; y += spacing) {
      ctx.moveTo(startX, y);
      ctx.lineTo(endX, y);
    }

    ctx.stroke();
  }

  private drawTokens(ctx: CanvasRenderingContext2D) {
    const tokenWorld = this.tokenWorldRef.current;
    const tokenMeta = this.tokenMetaRef.current;
    const tokenIds = Object.keys(tokenWorld);

    for (let i = 0; i < tokenIds.length; i += 1) {
      const tokenId = tokenIds[i];
      const world = tokenWorld[tokenId];
      const meta = tokenMeta[tokenId];
      if (!world || !meta) {
        continue;
      }

      ctx.fillStyle = tokenId === 'hero' ? '#f7d36f' : '#7ad7ff';
      ctx.strokeStyle = '#0f1524';
      ctx.lineWidth = 2 / this.camera.zoom;
      ctx.beginPath();
      ctx.arc(world.x, world.y, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Barra de vida anclada en espacio mundo sin depender de React por frame.
      const hpRatio = meta.maxHp <= 0 ? 0 : Math.max(0, Math.min(1, meta.hp / meta.maxHp));
      ctx.fillStyle = 'rgba(0,0,0,0.55)';
      ctx.fillRect(world.x - 18, world.y - 26, 36, 4);
      ctx.fillStyle = '#67d17c';
      ctx.fillRect(world.x - 18, world.y - 26, 36 * hpRatio, 4);
    }

    const walls = this.wallsRef.current;
    ctx.strokeStyle = '#b4d8ff';
    ctx.lineWidth = 2 / this.camera.zoom;
    ctx.beginPath();
    for (let i = 0; i < walls.length; i += 4) {
      ctx.moveTo(walls[i], walls[i + 1]);
      ctx.lineTo(walls[i + 2], walls[i + 3]);
    }
    ctx.stroke();
  }

  private drawFog(ctx: CanvasRenderingContext2D) {
    const width = this.viewportWorld.maxX - this.viewportWorld.minX;
    const height = this.viewportWorld.maxY - this.viewportWorld.minY;

    ctx.fillStyle = 'rgba(5, 8, 14, 0.92)';
    ctx.fillRect(this.viewportWorld.minX - 100, this.viewportWorld.minY - 100, width + 200, height + 200);

    this.computeVisibilityPolygon();
    if (this.rayHits.count <= 0) {
      return;
    }

    ctx.save();
    ctx.globalCompositeOperation = 'destination-out';

    ctx.beginPath();
    const firstIndex = this.rayHits.order[0];
    ctx.moveTo(this.rayHits.x[firstIndex], this.rayHits.y[firstIndex]);
    for (let i = 1; i < this.rayHits.count; i += 1) {
      const index = this.rayHits.order[i];
      ctx.lineTo(this.rayHits.x[index], this.rayHits.y[index]);
    }
    ctx.closePath();
    ctx.fill();

    ctx.restore();
  }

  private computeVisibilityPolygon() {
    const walls = this.wallsRef.current;
    const wallCount = (walls.length / 4) | 0;
    const maxRays = this.rayHits.angle.length;

    this.rayHits.count = 0;

    for (let i = 0; i < wallCount; i += 1) {
      const p1x = walls[i * 4];
      const p1y = walls[i * 4 + 1];
      const p2x = walls[i * 4 + 2];
      const p2y = walls[i * 4 + 3];

      this.math.baseAngle = Math.atan2(p1y - this.light.y, p1x - this.light.x);
      if (this.rayHits.count + 3 < maxRays) {
        this.castRay(this.math.baseAngle - 0.0001);
        this.castRay(this.math.baseAngle);
        this.castRay(this.math.baseAngle + 0.0001);
      }

      this.math.baseAngle = Math.atan2(p2y - this.light.y, p2x - this.light.x);
      if (this.rayHits.count + 3 < maxRays) {
        this.castRay(this.math.baseAngle - 0.0001);
        this.castRay(this.math.baseAngle);
        this.castRay(this.math.baseAngle + 0.0001);
      }
    }

    this.sortHitsByAngle();
  }

  private castRay(angle: number) {
    const walls = this.wallsRef.current;
    const wallCount = (walls.length / 4) | 0;

    this.math.rayX = this.light.x + Math.cos(angle) * 4000;
    this.math.rayY = this.light.y + Math.sin(angle) * 4000;

    this.math.bestT = Infinity;
    this.math.bestX = this.math.rayX;
    this.math.bestY = this.math.rayY;

    for (let i = 0; i < wallCount; i += 1) {
      this.math.ax = walls[i * 4];
      this.math.ay = walls[i * 4 + 1];
      this.math.bx = walls[i * 4 + 2];
      this.math.by = walls[i * 4 + 3];

      this.math.cx = this.light.x;
      this.math.cy = this.light.y;
      this.math.dx = this.math.rayX;
      this.math.dy = this.math.rayY;

      this.math.denominator =
        (this.math.ax - this.math.bx) * (this.math.cy - this.math.dy) -
        (this.math.ay - this.math.by) * (this.math.cx - this.math.dx);

      if (Math.abs(this.math.denominator) < 0.000001) {
        continue;
      }

      this.math.t =
        ((this.math.ax - this.math.cx) * (this.math.cy - this.math.dy) -
          (this.math.ay - this.math.cy) * (this.math.cx - this.math.dx)) /
        this.math.denominator;

      this.math.u =
        -(
          (this.math.ax - this.math.bx) * (this.math.ay - this.math.cy) -
          (this.math.ay - this.math.by) * (this.math.ax - this.math.cx)
        ) / this.math.denominator;

      if (this.math.t >= 0 && this.math.t <= 1 && this.math.u >= 0 && this.math.u < this.math.bestT) {
        this.math.bestT = this.math.u;
        this.math.bestX = this.math.ax + this.math.t * (this.math.bx - this.math.ax);
        this.math.bestY = this.math.ay + this.math.t * (this.math.by - this.math.ay);
      }
    }

    const index = this.rayHits.count;
    this.rayHits.x[index] = this.math.bestX;
    this.rayHits.y[index] = this.math.bestY;
    this.rayHits.angle[index] = angle;
    this.rayHits.order[index] = index;
    this.rayHits.count += 1;
  }

  private sortHitsByAngle() {
    const order = this.rayHits.order;
    const angle = this.rayHits.angle;
    const count = this.rayHits.count;

    for (let i = 1; i < count; i += 1) {
      const keyIndex = order[i];
      const keyAngle = angle[keyIndex];
      let j = i - 1;
      while (j >= 0 && angle[order[j]] > keyAngle) {
        order[j + 1] = order[j];
        j -= 1;
      }
      order[j + 1] = keyIndex;
    }
  }

  private localPoint(clientX: number, clientY: number) {
    const rect = this.containerRef.current?.getBoundingClientRect();
    if (!rect) {
      return { x: 0, y: 0 };
    }
    return {
      x: clientX - rect.left,
      y: clientY - rect.top,
    };
  }
}

export function useVttEngine(options: EngineOptions) {
  const engineRef = useRef<VttEngine | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  if (engineRef.current === null) {
    engineRef.current = new VttEngine(options);
  }

  useEffect(() => {
    const engine = engineRef.current;
    if (!engine) {
      return;
    }

    engine.start();

    const container = options.containerRef.current;
    if (container) {
      resizeObserverRef.current = new ResizeObserver(() => {
        engine.resize();
      });
      resizeObserverRef.current.observe(container);
    }

    return () => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      engine.stop();
    };
  }, [options]);

  const onPointerDown = useCallback((payload: PointerPayload) => {
    engineRef.current?.onPointerDown(payload);
  }, []);

  const onPointerMove = useCallback((payload: PointerPayload) => {
    engineRef.current?.onPointerMove(payload);
  }, []);

  const onPointerUp = useCallback(() => {
    engineRef.current?.onPointerUp();
  }, []);

  const onWheel = useCallback((payload: WheelPayload) => {
    engineRef.current?.onWheel(payload);
  }, []);

  const worldFromScreen = useCallback((x: number, y: number) => {
    return engineRef.current?.worldFromScreen(x, y) ?? { x: 0, y: 0 };
  }, []);

  const requestFrame = useCallback(() => {
    engineRef.current?.requestFrame();
  }, []);

  return {
    api: {
      onPointerDown,
      onPointerMove,
      onPointerUp,
      onWheel,
      worldFromScreen,
      requestFrame,
    } as VttEngineApi,
  };
}
