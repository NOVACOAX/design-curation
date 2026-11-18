/** The sign-in page served at `/login` when a token is configured. Paper Archive colours. */
export const LOGIN_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Design Curation</title>
<style>
  :root { color-scheme: light; }
  * { box-sizing: border-box; }
  body {
    margin: 0; min-height: 100vh; display: grid; place-items: center;
    background: #F3EEE6; color: #1B1712;
    font: 16px/1.5 ui-sans-serif, system-ui, sans-serif;
  }
  form { width: min(22rem, calc(100vw - 3rem)); display: grid; gap: 0.75rem; }
  label {
    font: 12px/1.2 ui-monospace, SFMono-Regular, Menlo, monospace;
    letter-spacing: 0.08em; text-transform: uppercase;
  }
  input {
    width: 100%; padding: 0.7rem 0.8rem; font: inherit; color: inherit;
    background: transparent; border: 1px solid #1B1712; border-radius: 0;
  }
  input:focus-visible, button:focus-visible { outline: 2px solid #C2512E; outline-offset: 2px; }
  button {
    padding: 0.7rem 0.8rem; font: inherit; cursor: pointer;
    background: #C2512E; color: #F3EEE6; border: 1px solid #C2512E; border-radius: 0;
  }
  button:disabled { opacity: 0.6; cursor: default; }
  #error { min-height: 1.5em; margin: 0; color: #C2512E; font-size: 14px; }
</style>
</head>
<body>
<form id="form">
  <label for="token">Token</label>
  <input id="token" name="token" type="password" autocomplete="current-password" autofocus required>
  <button id="submit" type="submit">Sign in</button>
  <p id="error" role="alert"></p>
</form>
<script>
  const form = document.getElementById('form');
  const error = document.getElementById('error');
  const submit = document.getElementById('submit');
  form.addEventListener('submit', async event => {
    event.preventDefault();
    error.textContent = '';
    submit.disabled = true;
    try {
      const res = await fetch('/api/session', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: document.getElementById('token').value }),
      });
      if (res.ok) { location.href = '/'; return; }
      error.textContent = res.status === 401 ? 'Wrong token.' : 'Could not sign in (' + res.status + ').';
    } catch {
      error.textContent = 'Could not reach the server.';
    }
    submit.disabled = false;
  });
</script>
</body>
</html>
`;
