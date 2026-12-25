// In the tile's frame: done once its fonts and pictures are there and nothing in it has changed for a moment. Answers
// whether it came to that: not when it still changes after some seconds.
(async () => {
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));
  const until = performance.now() + 3000;
  let changed = performance.now();
  new MutationObserver(() => { changed = performance.now(); }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
  const isLoading = () => document.readyState !== 'complete' || document.fonts.status === 'loading' || [...document.images].some((image) => image.loading !== 'lazy' && !image.complete);
  while (performance.now() < until && (isLoading() || performance.now() - changed < 80)) await wait(20);
  // What moves in is where it ends, and what never ends stands still.
  for (const animation of document.getAnimations()) {
    if (animation.effect?.getComputedTiming().endTime === Infinity) animation.pause();
    else animation.finish();
  }
  await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  return isLoading() || performance.now() < until;
})()
