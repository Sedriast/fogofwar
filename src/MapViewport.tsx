import React, { useMemo, useRef, useState } from 'react';
import { useVttEngine } from './vtt/useVttEngine';
import { useVttEngineBridge } from './vtt/VttEngineContext';

const layerStyle: React.CSSProperties = {
  position: 'absolute',
  top: 0,
  left: 0,
  width: '100%',
  height: '100%',
  pointerEvents: 'none',
};

export default function MapViewport() {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapLayerRef = useRef<HTMLCanvasElement>(null);
  const gridLayerRef = useRef<HTMLCanvasElement>(null);
  const fogLayerRef = useRef<HTMLCanvasElement>(null);
  const tokenLayerRef = useRef<HTMLCanvasElement>(null);

  const { tokenMetaRef, tokenWorldRef, patchTokenMeta, patchTokenWorld } = useVttEngineBridge();

  // Datos estáticos de colisión memorizados: React no recrea el buffer en cada render.
  const walls = useMemo(
    () =>
      new Float32Array([
        120, 120, 620, 120,
        620, 120, 620, 420,
        620, 420, 120, 420,
        120, 420, 120, 120,
        300, 120, 300, 280,
        300, 280, 450, 280,
      ]),
    []
  );
  const wallsRef = useRef(walls);

  const { api } = useVttEngine({
    containerRef,
    layerRefs: {
      map: mapLayerRef,
      grid: gridLayerRef,
      fog: fogLayerRef,
      tokens: tokenLayerRef,
    },
    wallsRef,
    tokenMetaRef,
    tokenWorldRef,
  });

  // UI React (baja frecuencia) separada del estado interno de render (alta frecuencia).
  const [heroHpUi, setHeroHpUi] = useState(tokenMetaRef.current.hero?.hp ?? 0);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    api.onPointerDown({
      clientX: event.clientX,
      clientY: event.clientY,
      button: event.button,
    });
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    api.onPointerMove({
      clientX: event.clientX,
      clientY: event.clientY,
      button: event.button,
    });
  };

  const onPointerUp = () => {
    api.onPointerUp();
  };

  const onWheel = (event: React.WheelEvent<HTMLDivElement>) => {
    event.preventDefault();
    api.onWheel({
      clientX: event.clientX,
      clientY: event.clientY,
      deltaY: event.deltaY,
    });
  };

  const reduceHeroHp = () => {
    const current = tokenMetaRef.current.hero;
    if (!current) {
      return;
    }
    const nextHp = Math.max(0, current.hp - 1);
    patchTokenMeta('hero', { hp: nextHp });
    setHeroHpUi(nextHp);
    api.requestFrame();
  };

  const nudgeHero = () => {
    const current = tokenWorldRef.current.hero;
    if (!current) {
      return;
    }
    patchTokenWorld('hero', { x: current.x + 16, y: current.y });
    api.requestFrame();
  };

  return (
    <section className="vtt-shell">
      <header className="vtt-toolbar">
        <strong>VTT Map Engine</strong>
        <span>Hero HP: {heroHpUi}</span>
        <button type="button" onClick={reduceHeroHp}>
          Hero -1 HP
        </button>
        <button type="button" onClick={nudgeHero}>
          Move Hero +16x
        </button>
      </header>

      <div
        ref={containerRef}
        className="vtt-viewport"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerLeave={onPointerUp}
        onWheel={onWheel}
        onContextMenu={(event) => event.preventDefault()}
      >
        <canvas ref={mapLayerRef} style={layerStyle} />
        <canvas ref={gridLayerRef} style={layerStyle} />
        <canvas ref={fogLayerRef} style={layerStyle} />
        <canvas ref={tokenLayerRef} style={layerStyle} />
      </div>
    </section>
  );
}
