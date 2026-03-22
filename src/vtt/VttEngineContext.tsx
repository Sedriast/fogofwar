import React, { createContext, useCallback, useContext, useMemo, useRef } from 'react';

export type TokenMeta = {
  hp: number;
  maxHp: number;
};

export type TokenMetaStore = Record<string, TokenMeta>;

export type TokenWorldStore = Record<string, { x: number; y: number }>;

type VttEngineBridgeValue = {
  tokenMetaRef: React.MutableRefObject<TokenMetaStore>;
  tokenWorldRef: React.MutableRefObject<TokenWorldStore>;
  patchTokenMeta: (tokenId: string, patch: Partial<TokenMeta>) => void;
  patchTokenWorld: (tokenId: string, patch: { x?: number; y?: number }) => void;
};

const VttEngineBridgeContext = createContext<VttEngineBridgeValue | null>(null);

export function VttEngineBridgeProvider({ children }: { children: React.ReactNode }) {
  const tokenMetaRef = useRef<TokenMetaStore>({
    hero: { hp: 18, maxHp: 24 },
    rogue: { hp: 12, maxHp: 16 },
  });

  const tokenWorldRef = useRef<TokenWorldStore>({
    hero: { x: 220, y: 180 },
    rogue: { x: 360, y: 260 },
  });

  const patchTokenMeta = useCallback((tokenId: string, patch: Partial<TokenMeta>) => {
    const current = tokenMetaRef.current[tokenId];
    if (!current) {
      tokenMetaRef.current[tokenId] = {
        hp: patch.hp ?? 1,
        maxHp: patch.maxHp ?? patch.hp ?? 1,
      };
      return;
    }

    if (typeof patch.hp === 'number') {
      current.hp = patch.hp;
    }
    if (typeof patch.maxHp === 'number') {
      current.maxHp = patch.maxHp;
    }
  }, []);

  const patchTokenWorld = useCallback((tokenId: string, patch: { x?: number; y?: number }) => {
    const current = tokenWorldRef.current[tokenId];
    if (!current) {
      tokenWorldRef.current[tokenId] = {
        x: patch.x ?? 0,
        y: patch.y ?? 0,
      };
      return;
    }

    if (typeof patch.x === 'number') {
      current.x = patch.x;
    }
    if (typeof patch.y === 'number') {
      current.y = patch.y;
    }
  }, []);

  const value = useMemo(
    () => ({ tokenMetaRef, tokenWorldRef, patchTokenMeta, patchTokenWorld }),
    [patchTokenMeta, patchTokenWorld]
  );

  return <VttEngineBridgeContext.Provider value={value}>{children}</VttEngineBridgeContext.Provider>;
}

export function useVttEngineBridge() {
  const context = useContext(VttEngineBridgeContext);
  if (!context) {
    throw new Error('useVttEngineBridge must be used inside VttEngineBridgeProvider');
  }
  return context;
}
