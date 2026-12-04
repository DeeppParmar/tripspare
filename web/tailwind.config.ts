import type { Config } from 'tailwindcss';

const config: Config = {
  content: ['./src/**/*.{js,ts,jsx,tsx,mdx}'],
  theme: {
    extend: {
      fontFamily: {
        sans: ['var(--font-sans)', 'system-ui', 'sans-serif'],
        mono: ['var(--font-mono)', 'ui-monospace', 'monospace'],
      },
      colors: {
        linen: '#f7f4ee',
        paper: '#fdfbf7',
        sand: '#efe9df',
        ink: '#1f1b16',
        inkSecondary: '#5e554a',
        inkMuted: '#7b7266',
        coastal: '#0f5c6e',
        coastalHover: '#0c4a59',
      },
    },
  },
  plugins: [],
};

export default config;
