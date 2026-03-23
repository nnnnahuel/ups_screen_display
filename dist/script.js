// Duración total en segundos (50 minutos)
const totalSeconds = 50 * 60;
let remaining = totalSeconds;

const timerEl = document.getElementById('timer');
const progressEl = document.querySelector('.progress');

function updateScreen() {
  // Calcula minutos y segundos
  const mins = String(Math.floor(remaining / 60)).padStart(2, '0');
  const secs = String(remaining % 60).padStart(2, '0');
  timerEl.textContent = ${mins}:${secs};
  // Actualiza porcentaje de progreso (va de 0 → 100%)
  const elapsed = totalSeconds - remaining;
  const percent = (elapsed / totalSeconds) * 100;
  progressEl.style.width = ${percent}%;

  // Decrementa tiempo restante
  if (remaining > 0) {
    remaining--;
  } else {
    clearInterval(interval);
    // Aquí podrías disparar una alerta o acción al terminar
  }
}

// Primera ejecución y luego cada segundo
updateScreen();
const interval = setInterval(updateScreen, 1000);