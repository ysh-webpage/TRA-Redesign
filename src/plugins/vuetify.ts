import "vuetify/styles";
import { createVuetify, type IconSet } from "vuetify";
import { aliases as mdiAliases, mdi } from "vuetify/iconsets/mdi";
import UseAnimationIcon from "@/components/UseAnimationIcon.vue";

export default createVuetify({
  icons: {
    defaultSet: "mdi",
    sets: {
      mdi,
      ua: {
        component: UseAnimationIcon as unknown as IconSet["component"],
      },
    },
    aliases: {
      ...mdiAliases,
      complete: "ua:checkCircle",
      cancel: "ua:xOctagon",
      close: "ua:error",
      delete: "ua:trash2",
      clear: "ua:xOctagon",
      success: "ua:checkCircle",
      info: "ua:info",
      warning: "ua:alertTriangle",
      error: "ua:alertOctagon",
      prev: "ua:chevronLeft",
      next: "ua:chevronRight",
      first: "ua:chevronsLeft",
      last: "ua:chevronsRight",
      expand: "ua:chevronDown",
      collapse: "ua:chevronUp",
      menu: "ua:menu",
      calendar: "ua:calendar",
      edit: "ua:edit",
      sortAsc: "ua:arrowUp",
      sortDesc: "ua:arrowDown",
      dropdown: "ua:chevronDown",
      plus: "ua:plusCircle",
      minus: "ua:minusCircle",
      upload: "ua:uploadCloud",
      checkboxOn: "ua:checkBox@end",
      checkboxOff: "ua:square",
      checkboxIndeterminate: "ua:minusSquare",
      radioOn: "ua:radioButton@end",
      radioOff: "ua:circle",
    },
  },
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
