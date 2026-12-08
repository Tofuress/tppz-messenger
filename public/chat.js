const content = document.querySelector('#chat-content');
let previousMarkup;

async function refreshChat() {
  try {
    const response = await fetch(content.dataset.updates);
    if (response.redirected) {
      window.location.assign('/');
      return;
    }
    if (!response.ok) return;

    const markup = await response.text();
    if (markup === previousMarkup || content.contains(document.activeElement) &&
        !document.activeElement.matches('.messages')) return;

    const previousMessages = content.querySelector('.messages');
    const scrollTop = previousMessages.scrollTop;
    const atBottom = previousMessages.scrollHeight - previousMessages.clientHeight - scrollTop < 30;
    const restoreFocus = previousMessages === document.activeElement;

    content.innerHTML = markup;
    previousMarkup = markup;
    const messages = content.querySelector('.messages');
    if (restoreFocus) messages.focus({ preventScroll: true });
    messages.scrollTop = atBottom ? messages.scrollHeight : scrollTop;
  } catch {
    // 
  } finally {
    window.setTimeout(refreshChat, 3_000);
  }
}

const messages = content.querySelector('.messages');
messages.scrollTop = messages.scrollHeight;
refreshChat();
