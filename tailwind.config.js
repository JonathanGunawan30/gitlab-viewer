/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './web/src/**/*.{ts,tsx}'],
  darkMode: 'class',
  theme: {
    extend: {
      colors: {
        canvas: '#090d13',
        panel: '#0d1117',
        card: '#161b22',
        hover: '#21262d',
        border: {
          DEFAULT: '#30363d',
          subtle: '#21262d'
        },
        accent: {
          blue: '#58a6ff',
          blueHover: '#1f6feb',
          green: '#3fb950',
          red: '#f85149',
          purple: '#8957e5',
          yellow: '#d29922'
        }
      }
    }
  },
  plugins: []
};
