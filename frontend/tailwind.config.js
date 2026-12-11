/** @type {import('tailwindcss').Config} */
export default {
  content: ["./index.html", "./src/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        ecopetrol: { green: "#007A33", yellow: "#FFD100", dark: "#0B3D2E" }
      }
    },
  },
  plugins: [],
}
