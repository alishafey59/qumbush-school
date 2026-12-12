/** @type {import('tailwindcss').Config} */
export default {
  content: ['./web/index.html', './web/src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#0B1F19',
        paper: '#F8F7F3',
        line: '#E4E2DA',
        brand: {
          50: '#EDF4F0',
          100: '#D6E7DE',
          200: '#A9CBB9',
          300: '#7BAF94',
          400: '#4E9273',
          500: '#2C7557',
          600: '#0E4A38',
          700: '#0B3B2C',
          800: '#092D22',
          900: '#062018'
        },
        gold: { 100: '#F6EEDC', 200: '#EBD9B4', 300: '#DCC185', 400: '#C6A15B', 500: '#A98342' }
      },
      fontFamily: {
        sans: ['Tajawal', 'Cairo', 'Noto Kufi Arabic', 'Segoe UI', 'Tahoma', 'system-ui', 'sans-serif']
      },
      boxShadow: {
        card: '0 1px 2px rgba(11,31,25,0.04), 0 8px 24px -12px rgba(11,31,25,0.18)',
        pop: '0 20px 60px -20px rgba(11,31,25,0.35)'
      },
      borderRadius: { xl2: '1.25rem' }
    }
  },
  plugins: []
};
