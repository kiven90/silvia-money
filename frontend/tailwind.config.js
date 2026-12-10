/** Design system Silvia Money: palette calda e neutra, petrolio/salvia come colore principale. */
export default {
  content: ["./index.html", "./src/**/*.{ts,tsx}"],
  darkMode: "class",
  theme: {
    extend: {
      colors: {
        sand: { 50: "#FBF8F3", 100: "#F5F0E8", 200: "#EAE2D5", 300: "#D9CDBA", 400: "#B9AA92" },
        ink: { 900: "#1D2827", 800: "#2A3836", 700: "#3D4C4A", 600: "#55635F", 500: "#6E7A76", 400: "#8F9893" },
        petrol: { 50: "#EFF6F3", 100: "#DCEBE5", 200: "#B9D6CB", 300: "#8DBBAA", 500: "#3F7F72", 600: "#2F6B60", 700: "#24574E", 800: "#1C463F", 900: "#163832" },
        ok: { 50: "#EDF7F0", 600: "#2E7D4F", 700: "#256640" },
        warn: { 50: "#FBF3E4", 600: "#A8661A", 700: "#8A5214" },
        danger: { 50: "#FBEDEB", 600: "#B4443A", 700: "#963329" },
        night: { 950: "#0F1514", 900: "#151C1B", 800: "#1D2625", 700: "#273331", 600: "#34423F" },
      },
      fontFamily: {
        sans: ["Inter", "system-ui", "-apple-system", "Segoe UI", "Roboto", "Helvetica Neue", "Arial", "sans-serif"],
      },
      borderRadius: { xl2: "1.25rem" },
      boxShadow: { card: "0 1px 2px rgba(29,40,39,.06), 0 4px 16px rgba(29,40,39,.05)" },
    },
  },
  plugins: [],
};
