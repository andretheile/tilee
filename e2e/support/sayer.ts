// A tile that says what its data tells it to in Today (board.setNow), and, with `raw`, also sends
// board:now by hand with fields of its own choosing, as a hostile tile could, in its place.

export const SAYER_HTML = `<!doctype html><html lang="en"><head><meta charset="utf-8"></head><body>
<p id="said">pending</p>
<script>
  board.onData(function (data) {
    if (data && data.raw) {
      window.parent.postMessage({ type: 'board:now', id: 'raw', widget: data.raw.widget, owner: data.raw.owner, lines: data.raw.lines }, '*');
      return;
    }
    if (!data || !data.lines) return;
    board.setNow(data.lines).then(
      function () { document.getElementById('said').textContent = 'said'; },
      function (e) { document.getElementById('said').textContent = 'refused: ' + e.code; }
    );
  });
</script>
</body></html>`;

export const SAYER_MANIFEST = JSON.stringify({ version: 1, title: 'Sayer', size: { w: 4, h: 2 } });

/** An ISO time `ms` from now. */
export const fromNow = (ms: number) => new Date(Date.now() + ms).toISOString();
