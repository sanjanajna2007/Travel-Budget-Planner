const form = document.getElementById("authForm");
const message = document.getElementById("message");

document.querySelectorAll("[data-toggle-password]").forEach(button => {
  button.addEventListener("click", () => {
    const input = document.getElementById(button.dataset.togglePassword);
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    button.textContent = show ? "Hide" : "Show";
    button.setAttribute("aria-label", `${show ? "Hide" : "Show"} password`);
    button.setAttribute("aria-pressed", String(show));
  });
});

form.addEventListener("submit", async event => {
  event.preventDefault();
  message.textContent = "";
  message.className = "auth-message";

  const mode = form.dataset.mode;
  const email = document.getElementById("email").value.trim();
  const password = document.getElementById("password").value;
  const payload = { email, password };

  if (mode === "register") {
    const name = document.getElementById("name").value.trim();
    const confirmPassword = document.getElementById("confirmPassword").value;
    if (!name) {
      message.textContent = "Enter your full name.";
      return;
    }
    if (password !== confirmPassword) {
      message.textContent = "The passwords do not match.";
      return;
    }
    payload.name = name;
    payload.confirmPassword = confirmPassword;
  } else {
    payload.rememberMe = document.getElementById("rememberMe").checked;
  }

  const submit = form.querySelector('[type="submit"]');
  submit.disabled = true;
  try {
    const response = await fetch(`/api/auth/${mode}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || "Unable to complete your request.");

    message.classList.add("success");
    message.textContent = result.message;
    if (mode === "login") {
      window.location.replace("/");
    } else {
      submit.disabled = false;
      window.setTimeout(() => window.location.assign("/login.html"), 1200);
    }
  } catch (error) {
    message.textContent = error.message || "Unable to reach the server. Please try again.";
    submit.disabled = false;
  }
});
