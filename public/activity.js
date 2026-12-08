async function keepOnline() {
  try {
    const response = await fetch('/activity', { method: 'POST' });
    if (response.redirected) window.location.assign('/');
  } catch {
    // 
  }
}

keepOnline();
window.setInterval(keepOnline, 10_000);
