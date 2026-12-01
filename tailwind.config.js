/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: ['Inter', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['Manrope', 'Inter', 'system-ui', 'sans-serif'],
      },
      colors: {
        canvas: {
          DEFAULT: 'var(--bg-canvas)',
          subtle: 'var(--bg-subtle)',
          surface: 'var(--bg-surface)',
          elevated: 'var(--bg-elevated)',
        },
        navy: {
          DEFAULT: '#142C45',
          secondary: '#203D58',
          deep: '#0E1F31',
        },
        teal: {
          healthcare: '#159D98',
          hover: '#11837F',
          mint: '#E7F5F2',
        },
        ink: {
          primary: 'var(--text-primary)',
          secondary: 'var(--text-secondary)',
          muted: 'var(--text-muted)',
        },
        line: {
          DEFAULT: 'var(--border-default)',
          strong: 'var(--border-strong)',
        },
        emergency: {
          DEFAULT: '#D94848',
          soft: 'var(--emergency-soft)',
        },
        amber: {
          warning: '#E8A23A',
          soft: 'var(--amber-soft)',
        },
      },
      boxShadow: {
        'subtle': '0 1px 2px 0 rgba(20, 44, 69, 0.04)',
        'card': '0 1px 3px 0 rgba(20, 44, 69, 0.05), 0 1px 2px -1px rgba(20, 44, 69, 0.03)',
        'elevated': '0 10px 30px -10px rgba(20, 44, 69, 0.12), 0 4px 10px -4px rgba(20, 44, 69, 0.05)',
        'glass': '0 8px 32px rgba(20, 44, 69, 0.08)',
      },
    },
  },
  plugins: [],
}
