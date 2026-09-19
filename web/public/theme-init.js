// Sets the theme class before first paint (external so the CSP needs no inline script).
try {
  var t = localStorage.getItem("buhtig-theme");
  var dark = t === "dark" || ((t === "system" || !t) && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.classList.toggle("dark", dark);
} catch (e) {}
