/// <reference types="vite/client" />

declare global {
  interface Window {
    __VCORE_PILOT_WINDOW__?: 'bar' | 'overlay' | 'review';
  }
}

export {};
