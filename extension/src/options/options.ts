import { checkConnection } from '../shared/api.ts';
import { LOCAL_SERVER, getSettings, normaliseSettings, saveSettings } from '../shared/settings.ts';
import type { Settings } from '../shared/settings.ts';

const form = document.querySelector<HTMLFormElement>('#settings')!;
const server = document.querySelector<HTMLInputElement>('#server')!;
const token = document.querySelector<HTMLInputElement>('#token')!;
const reveal = document.querySelector<HTMLButtonElement>('#reveal')!;
const save = document.querySelector<HTMLButtonElement>('#save')!;
const status = document.querySelector<HTMLParagraphElement>('#status')!;

function show(message: string, tone: 'ok' | 'error' | '') {
  status.textContent = message;
  status.className = `status ${tone}`.trim();
}

reveal.addEventListener('click', () => {
  const hidden = token.type === 'password';
  token.type = hidden ? 'text' : 'password';
  reveal.textContent = hidden ? 'Hide' : 'Show';
  reveal.setAttribute('aria-pressed', String(hidden));
});

form.addEventListener('submit', async event => {
  event.preventDefault();
  let settings: Settings;
  try {
    settings = normaliseSettings({ server: server.value, token: token.value });
  } catch (error) {
    show((error as Error).message, 'error');
    return;
  }
  save.disabled = true;
  show('Checking…', '');
  try {
    await saveSettings(settings);
    server.value = settings.server;
    const result = await checkConnection(settings);
    if (result.ok) show(`Connected · ${result.total} refs`, 'ok');
    else show(result.message, 'error');
  } finally {
    save.disabled = false;
  }
});

const saved = await getSettings();
if (saved) {
  server.value = saved.server;
  token.value = saved.token;
} else {
  // Most people run the library on their own computer, which needs no token.
  server.value = LOCAL_SERVER;
}
