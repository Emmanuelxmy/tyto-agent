import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./app/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: '#0A0A0F',
        canvasHigh: '#1A1A2E',
        cyan: '#00F5FF',
        textPrimary: '#F0F0F5',
        textSecondary: '#8888A8',
      },
      fontFamily: {
        outfit: ['Outfit', 'sans-serif'],
      },
    },
  },
  plugins: [],
};

export default config;
