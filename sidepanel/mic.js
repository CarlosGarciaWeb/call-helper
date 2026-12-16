// Call Helper — grant the microphone once, from a normal tab.
document.querySelector('#allow').addEventListener('click', async () => {
  const msg = document.querySelector('#msg');
  try {
    const s = await navigator.mediaDevices.getUserMedia({ audio: true });
    s.getTracks().forEach((t) => t.stop());
    msg.textContent = 'Done. You can close this tab and start a session from the side panel.';
    setTimeout(() => window.close(), 1500);
  } catch (e) {
    msg.textContent = `Chrome said no (${e.name}). Click the icon at the left of the address bar to allow the microphone for this page, then try again.`;
  }
});
