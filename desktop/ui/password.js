// Sends the password when the form is submitted; Cancel or Escape sends nothing.
const form = document.getElementById("form");
const field = document.getElementById("password");
form.addEventListener("submit", (event) => {
  event.preventDefault();
  if (!field.value) return field.focus();
  window.assetflow.answer(field.value);
});
document.getElementById("cancel").addEventListener("click", () => window.assetflow.answer(""));
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") window.assetflow.answer("");
});
field.focus();
