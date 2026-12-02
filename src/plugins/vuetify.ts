import "vuetify/styles";
import { createVuetify } from "vuetify";

export default createVuetify({
  theme: {
    defaultTheme: "traLight",
    themes: {
      traLight: {
        dark: false,
        colors: {
          primary: "#0D3B66",
          secondary: "#1D6FA5",
          accent: "#D97706",
          info: "#0284C7",
          success: "#15803D",
          warning: "#D97706",
          error: "#B91C1C",
          background: "#F4F6F9",
          surface: "#FFFFFF",
        },
      },
      traDark: {
        dark: true,
        colors: {
          primary: "#60A5FA",
          secondary: "#38BDF8",
          accent: "#F59E0B",
          info: "#38BDF8",
          success: "#4ADE80",
          warning: "#FBBF24",
          error: "#F87171",
          background: "#0F172A",
          surface: "#1E293B",
        },
      },
    },
  },
  defaults: {
    VCard: {
      rounded: "lg",
      elevation: 1,
    },
    VTextField: {
      variant: "outlined",
      density: "comfortable",
      hideDetails: "auto",
    },
    VSelect: {
      variant: "outlined",
      density: "comfortable",
      hideDetails: "auto",
    },
    VAutocomplete: {
      variant: "outlined",
      density: "comfortable",
      hideDetails: "auto",
    },
    VCombobox: {
      variant: "outlined",
      density: "comfortable",
      hideDetails: "auto",
    },
    VBtn: {
      rounded: "lg",
    },
  },
});
